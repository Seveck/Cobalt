use std::collections::HashMap;

use async_trait::async_trait;
use chrono::TimeDelta;
use cobalt_core::enums::{MemoryStatus, ProposalStatus};
use cobalt_core::error::{CobaltError, Result};
use cobalt_core::graph::{
    GraphLink, GraphRow, GraphRowQuery, SavedGraph, SemanticClusters, VectorMap,
};
use cobalt_core::ids::{Id, MAIN_BRANCH_ID, Timestamp, new_id, now, timestamp_to_sql};
use cobalt_core::model::{
    Branch, BranchMergeReport, Handoff, InstalledTheme, Memory, MemoryProposal, NewBranch,
    NewHandoff, NewMemory, NewMemoryProposal,
};
use cobalt_core::traits::{
    BranchRepository, GraphRepository, HandoffRepository, ThemeRepository, TokenCounter,
};
use cobalt_embeddings::TiktokenCounter;
use rusqlite::{
    Connection, OptionalExtension, Row, TransactionBehavior, params, params_from_iter, types::Value,
};
use unicode_categories::UnicodeCategories;

use crate::db::sql_error;
use crate::governance::branch_memories;
use crate::memory::{
    WriteMode, clear_semantic_edges, exact_match, mark_superseded, refresh_edges, remove_vectors,
    semantic_match, write_memory,
};
use crate::repositories::{
    branch, branch_row, id, json, load_settings, optional_id, stamp, text, timestamp,
};
use crate::{Retrieval, SqliteStore};

fn ensure_side_branch(id: Id) -> Result<()> {
    if id == MAIN_BRANCH_ID {
        return Err(CobaltError::InvalidInput(
            "main cannot be merged or discarded".into(),
        ));
    }
    Ok(())
}

fn activate(conn: &Connection, id: Id) -> Result<Branch> {
    branch(conn, Some(id))?;
    conn.execute("UPDATE branches SET is_active = 0 WHERE is_active = 1", [])
        .map_err(sql_error)?;
    conn.query_row(
        "UPDATE branches SET is_active = 1 WHERE id = ?1 RETURNING *",
        [id.to_string()],
        branch_row,
    )
    .map_err(sql_error)
}

fn remove_branch(conn: &Connection, source: &Branch) -> Result<()> {
    if source.is_active {
        activate(conn, MAIN_BRANCH_ID)?;
    }
    conn.execute(
        "DELETE FROM branches WHERE id = ?1",
        [source.id.to_string()],
    )
    .map_err(sql_error)?;
    Ok(())
}

fn move_to_main(conn: &Connection, row: &mut Memory) -> Result<()> {
    clear_semantic_edges(conn, row.id)?;
    conn.execute(
        "DELETE FROM memory_edges WHERE edge_type = 'same_project' AND
                  (source_id = ?1 OR target_id = ?1)",
        [row.id.to_string()],
    )
    .map_err(sql_error)?;
    row.branch_id = MAIN_BRANCH_ID;
    conn.execute(
        "UPDATE memories SET branch_id = ?2 WHERE id = ?1",
        params![row.id.to_string(), MAIN_BRANCH_ID.to_string()],
    )
    .map_err(sql_error)?;
    Ok(())
}

fn redirect_history(conn: &Connection, from: Id, to: Id) -> Result<()> {
    conn.execute(
        "INSERT OR IGNORE INTO memory_edges (source_id, target_id, edge_type, weight)
         SELECT ?2, target_id, edge_type, weight FROM memory_edges WHERE source_id = ?1
           AND edge_type = 'supersedes' AND target_id <> ?2",
        params![from.to_string(), to.to_string()],
    )
    .map_err(sql_error)?;
    conn.execute(
        "UPDATE memories SET superseded_by = ?2 WHERE superseded_by = ?1 AND id <> ?2",
        params![from.to_string(), to.to_string()],
    )
    .map_err(sql_error)?;
    Ok(())
}

fn merge_rows(
    conn: &Connection,
    retrieval: Option<&Retrieval>,
    source: &Branch,
) -> Result<BranchMergeReport> {
    let mut report = BranchMergeReport {
        source_branch_id: source.id,
        target_branch_id: MAIN_BRANCH_ID,
        merged: 0,
        superseded: 0,
        skipped_duplicates: 0,
    };
    let rows = branch_memories(conn, source.id)?;
    let settings = load_settings(conn)?.search;
    // Move history and archived rows before resolving the live branch heads.
    for mut row in rows
        .iter()
        .filter(|row| row.status != MemoryStatus::Active)
        .cloned()
    {
        move_to_main(conn, &mut row)?;
        report.merged += 1;
    }
    let active = rows
        .into_iter()
        .filter(|row| row.status == MemoryStatus::Active);
    let mut removed = Vec::new();
    for mut row in active {
        if let Some(existing) = exact_match(
            conn,
            MAIN_BRANCH_ID,
            row.project_id,
            &row.content_hash,
            None,
        )? {
            redirect_history(conn, row.id, existing.id)?;
            removed.push(row.id);
            report.skipped_duplicates += 1;
            continue;
        }
        if row.is_encrypted {
            move_to_main(conn, &mut row)?;
            report.merged += 1;
            continue;
        }
        let retrieval = retrieval.ok_or_else(|| {
            CobaltError::Engine("configure retrieval before merging branch memories".into())
        })?;
        let vector = retrieval
            .index
            .vectors(conn, &[row.id])?
            .into_iter()
            .next()
            .flatten()
            .ok_or_else(|| {
                CobaltError::Integrity(format!("missing branch vector for {}", row.id))
            })?;
        let matched = semantic_match(conn, retrieval, MAIN_BRANCH_ID, row.project_id, &vector)?;
        if let Some((previous, score)) =
            matched.filter(|(_, score)| *score > settings.dedup_threshold)
        {
            if score >= settings.duplicate_threshold {
                let new = NewMemory {
                    content: row.content,
                    category: row.category,
                    project_id: row.project_id,
                    branch_id: Some(MAIN_BRANCH_ID),
                    source_doc_id: row.source_doc_id,
                    source_type: Some(row.source_type),
                    confidence: Some(row.confidence),
                    is_core_pin: row.is_core_pin,
                    is_reusable: row.is_reusable,
                    reusable_snippet: row.reusable_snippet,
                    source_client: row.source_client,
                };
                let result = write_memory(
                    conn,
                    retrieval,
                    MAIN_BRANCH_ID,
                    new,
                    &vector,
                    WriteMode::Normal,
                )?;
                redirect_history(conn, row.id, result.memory.id)?;
                removed.push(row.id);
                report.merged += 1;
                continue;
            }
            mark_superseded(
                conn,
                previous.id,
                row.id,
                "Semantic match on branch merge",
                score,
            )?;
            if previous.is_core_pin && !row.is_core_pin {
                conn.execute(
                    "UPDATE memories SET is_core_pin = 1 WHERE id = ?1",
                    [row.id.to_string()],
                )
                .map_err(sql_error)?;
                row.is_core_pin = true;
            }
            report.superseded += 1;
        }
        move_to_main(conn, &mut row)?;
        refresh_edges(
            conn,
            retrieval,
            &row,
            &vector,
            settings.semantic_edge_threshold,
        )?;
        report.merged += 1;
    }
    if !removed.is_empty() {
        remove_vectors(conn, retrieval.map(|r| &r.index), &removed)?;
    }
    remove_branch(conn, source)?;
    Ok(report)
}

#[async_trait]
impl BranchRepository for SqliteStore {
    async fn list_branches(&self) -> Result<Vec<Branch>> {
        self.db
            .read(|conn| {
                let mut stmt = conn
                    .prepare("SELECT * FROM branches ORDER BY created_at, id")
                    .map_err(sql_error)?;
                stmt.query_map([], branch_row)
                    .map_err(sql_error)?
                    .collect::<rusqlite::Result<_>>()
                    .map_err(sql_error)
            })
            .await
    }

    async fn active_branch(&self) -> Result<Branch> {
        self.db.read(|conn| branch(conn, None)).await
    }

    async fn create_branch(&self, new: NewBranch) -> Result<Branch> {
        self.db
            .write(move |conn| {
                if new.name.trim().is_empty() {
                    return Err(CobaltError::InvalidInput("branch name is empty".into()));
                }
                let parent = branch(conn, new.parent_branch_id)?;
                conn.query_row(
                    "INSERT INTO branches (id, name, parent_branch_id, created_at)
                 VALUES (?1, ?2, ?3, ?4) RETURNING *",
                    params![
                        new_id().to_string(),
                        new.name.trim(),
                        parent.id.to_string(),
                        stamp()
                    ],
                    branch_row,
                )
                .map_err(sql_error)
            })
            .await
    }

    async fn switch_branch(&self, id: Id) -> Result<Branch> {
        self.db
            .write(move |conn| {
                let tx = conn.transaction().map_err(sql_error)?;
                let result = activate(&tx, id)?;
                tx.commit().map_err(sql_error)?;
                Ok(result)
            })
            .await
    }

    async fn merge_branch(&self, id: Id) -> Result<BranchMergeReport> {
        ensure_side_branch(id)?;
        let gate = self.engine_write().await;
        let retrieval = self.configured_retrieval()?;
        self.db
            .write(move |conn| {
                let _gate = gate;
                crate::migration::edit_transaction(conn, retrieval.as_deref(), |tx, retrieval| {
                    let source = branch(tx, Some(id))?;
                    merge_rows(tx, retrieval, &source)
                })
            })
            .await
    }

    async fn discard_branch(&self, id: Id) -> Result<()> {
        ensure_side_branch(id)?;
        let gate = self.engine_write().await;
        let retrieval = self.configured_retrieval()?;
        self.db
            .write(move |conn| {
                let _gate = gate;
                crate::migration::edit_transaction(conn, retrieval.as_deref(), |tx, retrieval| {
                    let source = branch(tx, Some(id))?;
                    let ids: Vec<_> = branch_memories(tx, source.id)?
                        .into_iter()
                        .map(|row| row.id)
                        .collect();
                    if !ids.is_empty() {
                        remove_vectors(tx, retrieval.map(|r| &r.index), &ids)?;
                    }
                    remove_branch(tx, &source)
                })
            })
            .await
    }
}

pub(crate) fn handoff(row: &Row<'_>) -> rusqlite::Result<Handoff> {
    Ok(Handoff {
        id: id(row, "id")?,
        project_id: optional_id(row, "project_id")?,
        source_client: row.get("source_client")?,
        summary: row.get("summary")?,
        last_error: row.get("last_error")?,
        open_files: json(row, "open_files_json")?.unwrap_or_default(),
        created_at: timestamp(row, "created_at")?,
        expires_at: timestamp(row, "expires_at")?,
        consumed_by: row.get("consumed_by")?,
        is_auto: row.get("is_auto")?,
    })
}

fn proposal(row: &Row<'_>) -> rusqlite::Result<MemoryProposal> {
    Ok(MemoryProposal {
        id: id(row, "id")?,
        project_id: optional_id(row, "project_id")?,
        client_name: row.get("client_name")?,
        kind: text(row, "kind")?,
        content: row.get("content")?,
        evidence: row.get("evidence")?,
        created_at: timestamp(row, "created_at")?,
        status: text(row, "status")?,
        memory_id: optional_id(row, "memory_id")?,
    })
}

// Shared by delivery and preview so both agree on expiry, precedence and ordering.
const NEXT_HANDOFF_ID: &str =
    "SELECT id FROM handoffs WHERE (project_id IS NULL OR project_id = ?1)
    AND expires_at > ?2 AND consumed_by IS NULL
    ORDER BY project_id IS NULL, is_auto, created_at DESC, id DESC LIMIT 1";

#[async_trait]
impl HandoffRepository for SqliteStore {
    async fn create_handoff(&self, new: NewHandoff) -> Result<Handoff> {
        let retrieval = self.configured_retrieval()?;
        self.db
            .write(move |conn| {
                let counter;
                let tokens: &dyn TokenCounter = if let Some(retrieval) = &retrieval {
                    retrieval.tokens.as_ref()
                } else {
                    counter = TiktokenCounter::new(load_settings(conn)?.token_encoding);
                    &counter
                };
                if new.source_client.trim().is_empty()
                    || new.summary.trim().is_empty()
                    || tokens.count(&new.summary) >= 250
                {
                    return Err(CobaltError::InvalidInput(
                        "handoff requires a client and a summary under 250 tokens".into(),
                    ));
                }
                let tx = conn
                    .transaction_with_behavior(TransactionBehavior::Immediate)
                    .map_err(sql_error)?;
                let created = now();
                let expires = created
                    .checked_add_signed(TimeDelta::hours(i64::from(new.ttl_hours.unwrap_or(48))))
                    .ok_or_else(|| {
                        CobaltError::InvalidInput("handoff expiry exceeds timestamp range".into())
                    })?;
                let project_id = new.project_id.map(|id| id.to_string());
                let created_at = timestamp_to_sql(&created);
                if new.is_auto {
                    tx.execute(
                        "DELETE FROM handoffs WHERE project_id IS ?1 AND source_client = ?2
                         AND is_auto = 1 AND consumed_by IS NULL AND created_at <= ?3",
                        params![project_id, new.source_client, created_at],
                    )
                    .map_err(sql_error)?;
                }
                let created = tx
                    .query_row(
                        "INSERT INTO handoffs (id, project_id, source_client, summary, last_error,
                        open_files_json, created_at, expires_at, is_auto)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9) RETURNING *",
                        params![
                            new_id().to_string(),
                            project_id,
                            new.source_client,
                            new.summary,
                            new.last_error,
                            serde_json::to_string(&new.open_files)?,
                            created_at,
                            timestamp_to_sql(&expires),
                            new.is_auto,
                        ],
                        handoff,
                    )
                    .map_err(sql_error)?;
                tx.commit().map_err(sql_error)?;
                Ok(created)
            })
            .await
    }

    async fn resume_handoff(
        &self,
        project_id: Option<Id>,
        consumer: &str,
    ) -> Result<Option<Handoff>> {
        let consumer = consumer.to_owned();
        if consumer.trim().is_empty() {
            return Err(CobaltError::InvalidInput(
                "handoff consumer is empty".into(),
            ));
        }
        self.db
            .write(move |conn| {
                conn.query_row(
                    &format!("UPDATE handoffs SET consumed_by = ?3 WHERE id = ({NEXT_HANDOFF_ID}) RETURNING *"),
                    params![project_id.map(|id| id.to_string()), stamp(), consumer],
                    handoff,
                )
                .optional()
                .map_err(sql_error)
            })
            .await
    }

    async fn peek_handoff(&self, project_id: Option<Id>) -> Result<Option<Handoff>> {
        self.db
            .read(move |conn| {
                conn.query_row(
                    &format!("SELECT * FROM handoffs WHERE id = ({NEXT_HANDOFF_ID})"),
                    params![project_id.map(|id| id.to_string()), stamp()],
                    handoff,
                )
                .optional()
                .map_err(sql_error)
            })
            .await
    }

    async fn add_proposal(&self, new: NewMemoryProposal) -> Result<Option<MemoryProposal>> {
        if new.content.chars().nth(320).is_some() {
            return Err(CobaltError::InvalidInput(
                "proposal content exceeds 320 characters".into(),
            ));
        }
        let content_key = new
            .content
            .trim_matches(|ch: char| ch.is_whitespace() || ch.is_punctuation())
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ")
            .to_lowercase();
        self.db
            .write(move |conn| {
                conn.query_row(
                    "INSERT INTO memory_proposals
                         (id, project_id, client_name, kind, content, content_key, evidence, created_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
                     ON CONFLICT (content_key, project_id) DO NOTHING
                     ON CONFLICT (content_key) WHERE project_id IS NULL DO NOTHING
                     RETURNING *",
                    params![
                        new_id().to_string(),
                        new.project_id.map(|id| id.to_string()),
                        new.client_name,
                        new.kind.as_str(),
                        new.content,
                        content_key,
                        new.evidence,
                        stamp(),
                    ],
                    proposal,
                )
                .optional()
                .map_err(sql_error)
            })
            .await
    }

    async fn list_proposals(
        &self,
        status: Option<ProposalStatus>,
        limit: u32,
    ) -> Result<Vec<MemoryProposal>> {
        self.db
            .read(move |conn| {
                let sql = if status.is_some() {
                    "SELECT * FROM memory_proposals WHERE status = ?2
                     ORDER BY created_at DESC, id DESC LIMIT ?1"
                } else {
                    "SELECT * FROM memory_proposals ORDER BY created_at DESC, id DESC LIMIT ?1"
                };
                let mut stmt = conn.prepare(sql).map_err(sql_error)?;
                match status {
                    Some(status) => stmt.query_map(params![limit, status.as_str()], proposal),
                    None => stmt.query_map(params![limit], proposal),
                }
                .map_err(sql_error)?
                .collect::<rusqlite::Result<_>>()
                .map_err(sql_error)
            })
            .await
    }

    async fn get_proposal(&self, id: Id) -> Result<Option<MemoryProposal>> {
        self.db
            .read(move |conn| {
                conn.query_row(
                    "SELECT * FROM memory_proposals WHERE id = ?1",
                    [id.to_string()],
                    proposal,
                )
                .optional()
                .map_err(sql_error)
            })
            .await
    }

    async fn set_proposal_status(
        &self,
        id: Id,
        status: ProposalStatus,
        memory_id: Option<Id>,
    ) -> Result<MemoryProposal> {
        self.db
            .write(move |conn| {
                conn.query_row(
                    "UPDATE memory_proposals SET status = ?2, reviewed_at = ?3, memory_id = ?4
                     WHERE id = ?1 RETURNING *",
                    params![
                        id.to_string(),
                        status.as_str(),
                        stamp(),
                        memory_id.map(|id| id.to_string()),
                    ],
                    proposal,
                )
                .optional()
                .map_err(sql_error)?
                .ok_or_else(|| CobaltError::NotFound(format!("memory proposal {id}")))
            })
            .await
    }
}

#[async_trait]
impl ThemeRepository for SqliteStore {
    async fn list_installed_themes(&self) -> Result<Vec<InstalledTheme>> {
        self.db
            .read(|conn| {
                let mut stmt = conn
                    .prepare("SELECT * FROM installed_themes ORDER BY name, id")
                    .map_err(sql_error)?;
                stmt.query_map([], |row| {
                    Ok(InstalledTheme {
                        id: row.get("id")?,
                        name: row.get("name")?,
                        author: row.get("author")?,
                        version: row.get("version")?,
                        size_bytes: row.get("size_bytes")?,
                        hardware_tier: text(row, "hardware_tier")?,
                        local_path: row.get("local_path")?,
                        installed_at: timestamp(row, "installed_at")?,
                    })
                })
                .map_err(sql_error)?
                .collect::<rusqlite::Result<_>>()
                .map_err(sql_error)
            })
            .await
    }

    async fn record_installed_theme(&self, theme: InstalledTheme) -> Result<()> {
        if theme.id.trim().is_empty() || theme.size_bytes < 0 {
            return Err(CobaltError::InvalidInput(
                "invalid installed theme id or size".into(),
            ));
        }
        self.db.write(move |conn| {
            conn.execute(
                "INSERT INTO installed_themes (id, name, author, version, size_bytes, hardware_tier, local_path, installed_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8) ON CONFLICT(id) DO UPDATE SET
                    name = excluded.name, author = excluded.author, version = excluded.version,
                    size_bytes = excluded.size_bytes, hardware_tier = excluded.hardware_tier,
                    local_path = excluded.local_path, installed_at = excluded.installed_at",
                params![theme.id, theme.name, theme.author, theme.version, theme.size_bytes,
                    theme.hardware_tier.as_str(), theme.local_path, timestamp_to_sql(&theme.installed_at)],
            ).map_err(sql_error)?;
            Ok(())
        }).await
    }

    async fn remove_installed_theme(&self, id: &str) -> Result<()> {
        let id = id.to_owned();
        self.db
            .write(move |conn| {
                conn.execute("DELETE FROM installed_themes WHERE id = ?1", [id])
                    .map_err(sql_error)?;
                Ok(())
            })
            .await
    }
}

const GRAPH_ROWS_SCOPE: &str =
    "branch_id = coalesce(?1, (SELECT id FROM branches WHERE is_active = 1))
    AND is_encrypted = 0 AND status IN ('active', 'archived')";

fn graph_row(row: &Row<'_>) -> rusqlite::Result<GraphRow> {
    Ok(GraphRow {
        id: id(row, "id")?,
        project_id: optional_id(row, "project_id")?,
        source_doc_id: optional_id(row, "source_doc_id")?,
        file_path: row.get("file_path")?,
        category: text(row, "category")?,
        source_type: text(row, "source_type")?,
        source_client: row.get("source_client")?,
        status: text(row, "status")?,
        created_at: timestamp(row, "created_at")?,
        updated_at: timestamp(row, "updated_at")?,
        hit_count: row.get("hit_count")?,
        reuse_count: row.get("reuse_count")?,
        relevance_score: row.get("relevance_score")?,
        chunk_tokens: row.get("chunk_tokens")?,
    })
}

fn graph_time_bound(at: &Timestamp) -> String {
    let mut bound = timestamp_to_sql(at);
    // Stored timestamps have millisecond precision. A suffix sorts immediately after
    // this stored millisecond, preserving comparisons with sub-millisecond bounds.
    if !at.timestamp_subsec_nanos().is_multiple_of(1_000_000) {
        bound.push('~');
    }
    bound
}

fn read_graph_rows(conn: &Connection, query: GraphRowQuery) -> Result<Vec<GraphRow>> {
    let mut sql = format!(
        "SELECT m.id, m.project_id, m.source_doc_id, d.file_path, m.category, m.source_type,
                m.source_client, m.status, m.created_at, m.updated_at, m.hit_count,
                m.reuse_count, m.relevance_score, m.chunk_tokens
         FROM memories m LEFT JOIN source_documents d ON d.id = m.source_doc_id
         WHERE {GRAPH_ROWS_SCOPE}"
    );
    let mut values = vec![
        query
            .branch_id
            .map_or(Value::Null, |id| id.to_string().into()),
    ];
    if !query.include_archived {
        sql.push_str(" AND m.status = 'active'");
    }
    match (query.project_ids.is_empty(), query.include_global) {
        (true, true) => sql.push_str(" AND m.project_id IS NULL"),
        (true, false) => {}
        (false, include_global) => {
            sql.push_str(" AND (m.project_id IN (SELECT value FROM json_each(?))");
            if include_global {
                sql.push_str(" OR m.project_id IS NULL");
            }
            sql.push(')');
            values.push(serde_json::to_string(&query.project_ids)?.into());
        }
    }
    for (column, filter) in [
        (
            "m.category",
            (!query.categories.is_empty()).then(|| serde_json::to_string(&query.categories)),
        ),
        (
            "m.source_type",
            (!query.source_types.is_empty()).then(|| serde_json::to_string(&query.source_types)),
        ),
        (
            "m.source_client",
            (!query.clients.is_empty()).then(|| serde_json::to_string(&query.clients)),
        ),
        ("m.id", query.memory_ids.as_ref().map(serde_json::to_string)),
    ]
    .into_iter()
    .filter_map(|(column, filter)| filter.map(|filter| (column, filter)))
    {
        sql.push_str(&format!(
            " AND {column} IN (SELECT value FROM json_each(?))"
        ));
        values.push(filter?.into());
    }
    if query.since.is_some() || query.until.is_some() {
        // Use each timestamp index independently. UNION deduplicates rows matching both.
        sql.push_str(" AND m.rowid IN (");
        for (index, column) in ["created_at", "updated_at"].into_iter().enumerate() {
            if index > 0 {
                sql.push_str(" UNION ");
            }
            sql.push_str(&format!(
                "SELECT rowid FROM memories WHERE {GRAPH_ROWS_SCOPE}"
            ));
            if let Some(since) = &query.since {
                sql.push_str(&format!(" AND {column} >= ?"));
                values.push(graph_time_bound(since).into());
            }
            if let Some(until) = &query.until {
                sql.push_str(&format!(" AND {column} < ?"));
                values.push(graph_time_bound(until).into());
            }
        }
        sql.push(')');
    }
    sql.push_str(" ORDER BY max(m.created_at, m.updated_at) DESC, m.id LIMIT ?");
    values.push(i64::from(query.limit).into());
    let mut stmt = conn.prepare_cached(&sql).map_err(sql_error)?;
    stmt.query_map(params_from_iter(values), graph_row)
        .map_err(sql_error)?
        .collect::<rusqlite::Result<_>>()
        .map_err(sql_error)
}

fn saved_graph(row: &Row<'_>) -> rusqlite::Result<SavedGraph> {
    Ok(SavedGraph {
        spec: json(row, "spec_json")?.ok_or(rusqlite::Error::InvalidQuery)?,
        created_by: row.get("created_by")?,
        created_at: timestamp(row, "created_at")?,
        updated_at: timestamp(row, "updated_at")?,
    })
}

#[async_trait]
impl GraphRepository for SqliteStore {
    async fn vector_map(&self, branch_id: Option<Id>) -> Result<VectorMap> {
        self.read_vector_map(branch_id).await
    }

    async fn semantic_clusters(&self, branch_id: Option<Id>) -> Result<SemanticClusters> {
        self.read_semantic_clusters(branch_id).await
    }

    async fn graph_rows(&self, query: GraphRowQuery) -> Result<Vec<GraphRow>> {
        if query.limit == 0 || query.memory_ids.as_ref().is_some_and(Vec::is_empty) {
            return Ok(Vec::new());
        }
        self.db.read(move |conn| read_graph_rows(conn, query)).await
    }

    async fn graph_links(&self, ids: Vec<Id>, max_per_node: u32) -> Result<Vec<GraphLink>> {
        if ids.len() < 2 || max_per_node == 0 {
            return Ok(Vec::new());
        }
        self.db
            .read(move |conn| {
                // Visit actual edges via the source index. Unary + keeps the target test
                // a membership check instead of probing the index for every pair of IDs.
                let mut stmt = conn
                    .prepare_cached(
                        "WITH selected AS MATERIALIZED (SELECT value AS id FROM json_each(?1))
                     SELECT source_id, target_id, weight FROM memory_edges
                     WHERE edge_type = 'semantic' AND source_id IN (SELECT id FROM selected)
                       AND +target_id IN (SELECT id FROM selected)
                     ORDER BY weight DESC, source_id, target_id",
                    )
                    .map_err(sql_error)?;
                let mut rows = stmt
                    .query([serde_json::to_string(&ids)?])
                    .map_err(sql_error)?;
                let mut degree = HashMap::<Id, u32>::new();
                let mut links = Vec::new();
                while let Some(row) = rows.next().map_err(sql_error)? {
                    let a = id(row, "source_id").map_err(sql_error)?;
                    let b = id(row, "target_id").map_err(sql_error)?;
                    if [a, b]
                        .iter()
                        .all(|id| degree.get(id).copied().unwrap_or(0) < max_per_node)
                    {
                        *degree.entry(a).or_default() += 1;
                        *degree.entry(b).or_default() += 1;
                        links.push(GraphLink {
                            a,
                            b,
                            weight: row.get("weight").map_err(sql_error)?,
                        });
                    }
                }
                Ok(links)
            })
            .await
    }

    async fn list_saved_graphs(&self) -> Result<Vec<SavedGraph>> {
        self.db
            .read(|conn| {
                let mut stmt = conn
                    .prepare_cached("SELECT * FROM saved_graphs ORDER BY updated_at DESC, id")
                    .map_err(sql_error)?;
                stmt.query_map([], saved_graph)
                    .map_err(sql_error)?
                    .collect::<rusqlite::Result<_>>()
                    .map_err(sql_error)
            })
            .await
    }

    async fn get_saved_graph(&self, id: String) -> Result<Option<SavedGraph>> {
        self.db
            .read(move |conn| {
                conn.query_row(
                    "SELECT * FROM saved_graphs WHERE id = ?1",
                    [id],
                    saved_graph,
                )
                .optional()
                .map_err(sql_error)
            })
            .await
    }

    async fn save_graph(&self, graph: SavedGraph, replace: bool) -> Result<SavedGraph> {
        graph.spec.validate()?;
        self.db
            .write(move |conn| {
                conn.query_row(
                    "INSERT INTO saved_graphs (id, spec_json, created_by, created_at, updated_at)
                     VALUES (?1, ?2, ?3, ?4, ?5)
                     ON CONFLICT(id) DO UPDATE SET
                         spec_json = excluded.spec_json, updated_at = excluded.updated_at
                     WHERE ?6
                     RETURNING *",
                    params![
                        graph.spec.id,
                        serde_json::to_string(&graph.spec)?,
                        graph.created_by,
                        timestamp_to_sql(&graph.created_at),
                        timestamp_to_sql(&graph.updated_at),
                        replace,
                    ],
                    saved_graph,
                )
                .optional()
                .map_err(sql_error)?
                .ok_or_else(|| CobaltError::Conflict(format!("saved graph {}", graph.spec.id)))
            })
            .await
    }

    async fn delete_saved_graph(&self, id: String) -> Result<bool> {
        self.db
            .write(move |conn| {
                conn.execute("DELETE FROM saved_graphs WHERE id = ?1", [id])
                    .map(|count| count != 0)
                    .map_err(sql_error)
            })
            .await
    }
}
