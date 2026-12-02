use std::collections::{BTreeMap, BTreeSet};

use cobalt_core::enums::MemoryStatus;
use cobalt_core::ids::Timestamp;
use cobalt_core::model::Memory;

use super::*;
use crate::memory::{archive_memory_row, exact_match, required_memory};
use crate::migration::edit_transaction;
use crate::repositories::{
    branch, is_external, load_settings, move_project_memories, require_project,
};

fn action(row: &Row<'_>) -> rusqlite::Result<AssistantAction> {
    Ok(AssistantAction {
        id: id(row, "id")?,
        message_id: id(row, "message_id")?,
        mutation: json(row, "payload")?,
        status: atom(row, "status")?,
        version: row.get("version")?,
        snapshot_id: optional_id(row, "snapshot_id")?,
        created_at: timestamp(row, "created_at")?,
        updated_at: timestamp(row, "updated_at")?,
    })
}

pub(super) fn list(conn: &Connection, conversation: Id) -> Result<Vec<AssistantAction>> {
    let mut stmt = conn.prepare("SELECT a.* FROM assistant_actions a
        JOIN assistant_messages m ON m.id = a.message_id WHERE m.conversation_id = ?1 ORDER BY a.id")
        .map_err(sql_error)?;
    stmt.query_map([conversation.to_string()], action)
        .map_err(sql_error)?
        .collect::<rusqlite::Result<_>>()
        .map_err(sql_error)
}

fn get(conn: &Connection, id: Id) -> Result<AssistantAction> {
    conn.query_row(
        "SELECT * FROM assistant_actions WHERE id = ?1",
        [id.to_string()],
        action,
    )
    .optional()
    .map_err(sql_error)?
    .ok_or_else(|| CobaltError::NotFound(format!("assistant action {id}")))
}

fn group(row: &Row<'_>) -> rusqlite::Result<AssistantGroup> {
    Ok(AssistantGroup {
        id: id(row, "id")?,
        name: row.get("name")?,
        memory_ids: json(row, "memory_ids")?,
        query: row.get("query")?,
        project_id: optional_id(row, "project_id")?,
        created_at: timestamp(row, "created_at")?,
    })
}

fn writable(conn: &Connection) -> Result<()> {
    if load_settings(conn)?.read_only {
        return Err(CobaltError::ReadOnly);
    }
    Ok(())
}

fn validate(conn: &Connection, mutation: &AssistantMutation) -> Result<Vec<Memory>> {
    let invalid = |detail: &str| CobaltError::InvalidInput(detail.into());
    let project_id = match mutation {
        AssistantMutation::CreateGroup {
            name,
            query,
            project_id,
            memory_ids,
        } => {
            if name.trim().is_empty() || name.chars().count() > 120 {
                return Err(invalid("group name must contain 1–120 characters"));
            }
            if query
                .as_ref()
                .is_some_and(|q| q.trim().is_empty() || q.chars().count() > 2000)
                || (query.is_none() && memory_ids.is_empty())
            {
                return Err(invalid("a group requires memory IDs or a nonempty query"));
            }
            *project_id
        }
        AssistantMutation::MoveToFolder {
            memory_ids,
            project_id,
        } => {
            if memory_ids.is_empty() {
                return Err(invalid("select at least one memory to move"));
            }
            *project_id
        }
        AssistantMutation::ArchiveMemory { reason, .. } => {
            if reason.trim().is_empty() || reason.chars().count() > 1000 {
                return Err(invalid("archive reason must contain 1–1000 characters"));
            }
            None
        }
    };
    if let Some(id) = project_id {
        require_project(conn, &id.to_string())?;
    }

    let ids = mutation.memory_ids();
    if ids.len() > 100 {
        return Err(invalid("assistant actions support at most 100 memories"));
    }
    let active = branch(conn, None)?.id;
    ids.iter()
        .copied()
        .collect::<BTreeSet<_>>()
        .into_iter()
        .map(|id| {
            let memory = required_memory(conn, id)?;
            if memory.branch_id != active
                || memory.is_encrypted
                || memory.status != MemoryStatus::Active
            {
                return Err(CobaltError::Conflict(format!(
                    "memory {id} is unavailable in the active branch"
                )));
            }
            if memory.is_core_pin && !matches!(mutation, AssistantMutation::CreateGroup { .. }) {
                return Err(CobaltError::Conflict(
                    "assistant cannot change Nuclear Laws".into(),
                ));
            }
            Ok(memory)
        })
        .collect()
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
struct Placement {
    id: Id,
    project_id: Option<Id>,
    status: MemoryStatus,
    superseded_by: Option<Id>,
    version_reason: Option<String>,
    updated_at: Timestamp,
    content_hash: String,
    is_core_pin: bool,
    is_encrypted: bool,
}

impl From<&Memory> for Placement {
    fn from(memory: &Memory) -> Self {
        Self {
            id: memory.id,
            project_id: memory.project_id,
            status: memory.status,
            superseded_by: memory.superseded_by,
            version_reason: memory.version_reason.clone(),
            updated_at: memory.updated_at,
            content_hash: memory.content_hash.clone(),
            is_core_pin: memory.is_core_pin,
            is_encrypted: memory.is_encrypted,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Ord, PartialOrd, Serialize, Deserialize)]
struct Edge {
    source: String,
    target: String,
    kind: String,
}

fn edges(conn: &Connection, rows: &[Memory]) -> Result<BTreeMap<Edge, f64>> {
    let mut stmt = conn
        .prepare_cached(
            "SELECT source_id, target_id, edge_type, weight FROM memory_edges
         WHERE source_id = ?1 OR target_id = ?1",
        )
        .map_err(sql_error)?;
    let mut result = BTreeMap::new();
    for memory in rows {
        for row in stmt
            .query_map([memory.id.to_string()], |row| {
                Ok((
                    Edge {
                        source: row.get(0)?,
                        target: row.get(1)?,
                        kind: row.get(2)?,
                    },
                    row.get(3)?,
                ))
            })
            .map_err(sql_error)?
        {
            let (edge, weight) = row.map_err(sql_error)?;
            result.insert(edge, weight);
        }
    }
    Ok(result)
}

#[derive(Serialize, Deserialize)]
enum Undo {
    Group,
    Memories {
        before: Vec<Placement>,
        after: Vec<Placement>,
        removed: Vec<(Edge, f64)>,
        added: Vec<Edge>,
    },
}

fn set_status(
    conn: &Connection,
    id: Id,
    status: AssistantActionStatus,
    undo: Option<&Undo>,
    snapshot: Option<Id>,
) -> Result<AssistantAction> {
    conn.query_row(
        "UPDATE assistant_actions SET status = ?2, version = version + 1, updated_at = ?3,
            undo = coalesce(?4, undo), snapshot_id = coalesce(?5, snapshot_id) WHERE id = ?1 RETURNING *",
        params![id.to_string(), name(status)?, stamp(), undo.map(serde_json::to_string).transpose()?,
            snapshot.map(|id| id.to_string())], action,
    ).map_err(sql_error)
}

fn reindex(conn: &Connection, external: Option<&crate::Retrieval>, ids: &[Id]) -> Result<()> {
    if let Some(external) = external {
        let vectors = external.index.vectors(conn, ids)?;
        for (&id, vector) in ids.iter().zip(vectors) {
            if let Some(vector) = vector {
                external.index.insert(conn, id, &vector)?;
            }
        }
    }
    Ok(())
}

impl SqliteStore {
    pub async fn assistant_list_groups(&self) -> Result<Vec<AssistantGroup>> {
        self.db
            .read(|conn| {
                let mut stmt = conn
                    .prepare("SELECT * FROM assistant_groups ORDER BY id DESC")
                    .map_err(sql_error)?;
                stmt.query_map([], group)
                    .map_err(sql_error)?
                    .collect::<rusqlite::Result<_>>()
                    .map_err(sql_error)
            })
            .await
    }

    pub async fn assistant_propose_action(
        &self,
        message_id: Id,
        mutation: AssistantMutation,
    ) -> Result<AssistantAction> {
        self.db
            .write(move |conn| {
                writable(conn)?;
                validate(conn, &mutation)?;
                conn.query_row(
                    "INSERT INTO assistant_actions(id, message_id, payload, created_at, updated_at)
                 SELECT ?1, id, ?3, ?4, ?4 FROM assistant_messages
                 WHERE id = ?2 AND role = 'assistant' AND status = 'streaming' RETURNING *",
                    params![
                        new_id().to_string(),
                        message_id.to_string(),
                        serde_json::to_string(&mutation)?,
                        stamp()
                    ],
                    action,
                )
                .optional()
                .map_err(sql_error)?
                .ok_or_else(|| {
                    CobaltError::Conflict("assistant turn is no longer streaming".into())
                })
            })
            .await
    }

    pub async fn assistant_reject_action(&self, id: Id) -> Result<AssistantAction> {
        self.db
            .write(move |conn| {
                let action = get(conn, id)?;
                match action.status {
                    AssistantActionStatus::Pending => {
                        set_status(conn, id, AssistantActionStatus::Rejected, None, None)
                    }
                    AssistantActionStatus::Rejected => Ok(action),
                    _ => Err(CobaltError::Conflict(
                        "assistant action is no longer pending".into(),
                    )),
                }
            })
            .await
    }

    pub async fn assistant_confirm_action(&self, id: Id) -> Result<AssistantAction> {
        let gate = self.engine_write().await;
        let retrieval = self.configured_retrieval()?;
        let directory = self.data_path(cobalt_core::paths::SNAPSHOTS_DIR);
        self.db.write(move |conn| {
            let _gate = gate;
            let action = get(conn, id)?;
            match action.status {
                AssistantActionStatus::Executed => return Ok(action),
                AssistantActionStatus::Pending => {}
                _ => return Err(CobaltError::Conflict("assistant action is no longer pending".into())),
            }
            writable(conn)?;
            let rows = validate(conn, &action.mutation)?;
            if let AssistantMutation::CreateGroup { name, memory_ids, query, project_id } = action.mutation {
                return edit_transaction(conn, None, |tx, _| {
                    let ids: BTreeSet<_> = memory_ids.into_iter().collect();
                    tx.execute(
                        "INSERT INTO assistant_groups(id, name, memory_ids, query, project_id, created_at)
                         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                        params![id.to_string(), name.trim(), serde_json::to_string(&ids)?, query,
                            project_id.map(|id| id.to_string()), stamp()],
                    ).map_err(sql_error)?;
                    set_status(tx, id, AssistantActionStatus::Executed, Some(&Undo::Group), None)
                });
            }

            let snapshot = crate::snapshots::create(conn, &directory, "Assistant action".into(), retrieval.as_deref())?;
            let before = rows.iter().map(Placement::from).collect();
            let external = retrieval.as_deref().filter(|r| is_external(r));
            let result = edit_transaction(conn, external, |tx, external| {
                let old_edges = edges(tx, &rows)?;
                match action.mutation {
                    AssistantMutation::MoveToFolder { project_id, .. } => {
                        move_project_memories(tx, rows.iter().cloned(), project_id, &stamp(), external)?;
                    }
                    AssistantMutation::ArchiveMemory { memory_id, reason } => {
                        archive_memory_row(tx, memory_id, &reason)?;
                    }
                    AssistantMutation::CreateGroup { .. } => {
                        return Err(CobaltError::Internal("unexpected group action".into()));
                    }
                }
                let after = rows.iter().map(|row| required_memory(tx, row.id).map(|memory| Placement::from(&memory)))
                    .collect::<Result<_>>()?;
                let new_edges = edges(tx, &rows)?;
                let removed = old_edges.iter().filter(|(edge, _)| !new_edges.contains_key(*edge))
                    .map(|(edge, &weight)| (edge.clone(), weight)).collect();
                let added = new_edges.into_keys().filter(|edge| !old_edges.contains_key(edge)).collect();
                set_status(tx, id, AssistantActionStatus::Executed,
                    Some(&Undo::Memories { before, after, removed, added }), Some(snapshot.id))
            });
            if result.is_err() {
                // Failed mutations have no undo record. Drop the unused recovery snapshot.
                conn.execute("DELETE FROM snapshots WHERE id = ?1", [snapshot.id.to_string()]).map_err(sql_error)?;
                std::fs::remove_file(snapshot.file_path)?;
            }
            result
        }).await
    }

    pub async fn assistant_undo_action(&self, id: Id) -> Result<AssistantAction> {
        let gate = self.engine_write().await;
        let retrieval = self.configured_retrieval()?.filter(|r| is_external(r));
        self.db
            .write(move |conn| {
                let _gate = gate;
                edit_transaction(conn, retrieval.as_deref(), |tx, external| {
                    let action = get(tx, id)?;
                    match action.status {
                        AssistantActionStatus::Undone => return Ok(action),
                        AssistantActionStatus::Executed => {}
                        _ => {
                            return Err(CobaltError::Conflict(
                                "assistant action has not been executed".into(),
                            ));
                        }
                    }
                    writable(tx)?;
                    let undo = tx
                        .query_row(
                            "SELECT undo FROM assistant_actions WHERE id = ?1",
                            [id.to_string()],
                            |row| json(row, "undo"),
                        )
                        .map_err(sql_error)?;
                    match undo {
                        Undo::Group => {
                            tx.execute(
                                "DELETE FROM assistant_groups WHERE id = ?1",
                                [id.to_string()],
                            )
                            .map_err(sql_error)?;
                        }
                        Undo::Memories {
                            before,
                            after,
                            removed,
                            added,
                        } => {
                            undo_memories(tx, external, before, after, removed, added)?;
                        }
                    }
                    set_status(tx, id, AssistantActionStatus::Undone, None, None)
                })
            })
            .await
    }
}

fn undo_memories(
    conn: &Connection,
    external: Option<&crate::Retrieval>,
    before: Vec<Placement>,
    after: Vec<Placement>,
    removed: Vec<(Edge, f64)>,
    added: Vec<Edge>,
) -> Result<()> {
    for row in &after {
        if Placement::from(&required_memory(conn, row.id)?) != *row {
            return Err(CobaltError::Conflict(format!(
                "memory {} changed after this action",
                row.id
            )));
        }
    }
    let after_ids: BTreeSet<_> = after.iter().map(|row| row.id).collect();
    for old in &before {
        let current = required_memory(conn, old.id)?;
        if old.status == MemoryStatus::Active
            && let Some(duplicate) = exact_match(
                conn,
                current.branch_id,
                old.project_id,
                &current.content_hash,
                Some(old.id),
            )?
            && !after_ids.contains(&duplicate.id)
        {
            return Err(CobaltError::Conflict(format!(
                "memory {} now has an active copy in its original folder",
                old.id
            )));
        }
    }
    let mut moved = Vec::new();
    for (old, new) in before.into_iter().zip(after) {
        if old == new {
            continue;
        }
        if old.project_id != new.project_id {
            moved.push(old.id);
        }
        conn.execute(
            "UPDATE memories SET project_id = ?2, status = ?3, superseded_by = ?4,
                version_reason = ?5, updated_at = ?6 WHERE id = ?1",
            params![
                old.id.to_string(),
                old.project_id.map(|id| id.to_string()),
                old.status.as_str(),
                old.superseded_by.map(|id| id.to_string()),
                old.version_reason,
                timestamp_to_sql(&old.updated_at)
            ],
        )
        .map_err(sql_error)?;
    }
    for edge in added {
        conn.execute(
            "DELETE FROM memory_edges WHERE source_id = ?1 AND target_id = ?2 AND edge_type = ?3",
            params![edge.source, edge.target, edge.kind],
        )
        .map_err(sql_error)?;
    }
    for (edge, weight) in removed {
        conn.execute(
            "INSERT INTO memory_edges(source_id, target_id, edge_type, weight)
             SELECT a.id, b.id, ?3, ?4 FROM memories a, memories b WHERE a.id = ?1 AND b.id = ?2
               AND (?3 <> 'same_project' OR a.project_id IS b.project_id)
               AND (?3 <> 'semantic' OR (a.status = 'active' AND b.status = 'active'
                    AND a.is_encrypted = 0 AND b.is_encrypted = 0))
             ON CONFLICT DO NOTHING",
            params![edge.source, edge.target, edge.kind, weight],
        )
        .map_err(sql_error)?;
    }
    for id in &moved {
        conn.execute(
            "DELETE FROM memory_edges WHERE edge_type = 'same_project'
             AND (source_id = ?1 OR target_id = ?1)
             AND (SELECT project_id FROM memories WHERE id = source_id) IS NOT
                 (SELECT project_id FROM memories WHERE id = target_id)",
            [id.to_string()],
        )
        .map_err(sql_error)?;
    }
    reindex(conn, external, &moved)
}
