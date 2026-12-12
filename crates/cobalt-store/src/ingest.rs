use std::collections::{BTreeMap, BTreeSet};
use std::path::{MAIN_SEPARATOR_STR, Path};

use cobalt_core::enums::{MemoryStatus, WriteAction};
use cobalt_core::error::{CobaltError, Result};
use cobalt_core::ids::Id;
use cobalt_core::model::{Memory, NewMemory, NewSourceDocument, SourceDocument, SourceLocation};
use rusqlite::{Connection, OptionalExtension, params};

use crate::db::sql_error;
use crate::memory::{
    WriteMode, clear_semantic_edges, configured, content_hash, embed_document_chunks,
    mark_superseded, memory, remove_vectors, token_count, write_memory,
};
use crate::migration::edit_transaction;
use crate::repositories::{branch, id, load_settings, source, stamp, text, upsert_source};
use crate::vector::Index;
use crate::{DOCUMENT_EMBED_BATCH, SqliteStore};

const INGEST_CLIENT: &str = "cobalt-ingest";
const RECHUNK_REASON: &str = "Source document re-chunked at word boundaries";

enum Replacement {
    Watched {
        branch: Id,
        inherit_watch: bool,
    },
    Repair {
        source: SourceDocument,
        witnesses: BTreeMap<Id, Id>,
    },
}

/// Identifies the rows affected by a committed file reconciliation.
pub struct WatchedFileUpdate {
    pub previous: Option<SourceDocument>,
    pub deleted: Vec<Id>,
    pub created: Vec<Id>,
    pub superseded: Vec<Id>,
}

impl SqliteStore {
    pub async fn rechunk_candidates(&self) -> Result<Vec<SourceDocument>> {
        self.db
            .read(|conn| {
                let mut stmt = conn
                    .prepare(
                        "SELECT d.* FROM source_documents d
                         WHERE d.is_dir = 0 AND d.file_hash IS NOT NULL AND EXISTS (
                           SELECT 1 FROM memories m WHERE m.source_doc_id = d.id
                             AND m.source_client = ?1 AND m.status = 'active'
                             AND m.is_core_pin = 0 AND m.is_encrypted = 0
                         ) ORDER BY d.id",
                    )
                    .map_err(sql_error)?;
                stmt.query_map([INGEST_CLIENT], source)
                    .map_err(sql_error)?
                    .collect::<rusqlite::Result<_>>()
                    .map_err(sql_error)
            })
            .await
    }

    pub async fn rechunk_candidate_memories(&self, source_id: Id) -> Result<Vec<Memory>> {
        self.db
            .read(move |conn| rechunk_memories(conn, source_id, None))
            .await
    }

    /// Finds one source with active legacy chunks, in stable cursor order.
    pub async fn next_location_source(&self, after: Option<Id>) -> Result<Option<SourceDocument>> {
        self.db
            .read(move |conn| {
                conn.query_row(
                    "SELECT d.* FROM source_documents d
                 WHERE d.id > ?1 AND d.is_dir = 0 AND d.file_hash IS NOT NULL
                 AND d.source_type <> 'image' AND EXISTS (
                     SELECT 1 FROM memories m WHERE m.source_doc_id = d.id
                     AND m.source_client = ?2 AND m.status = 'active' AND m.is_encrypted = 0
                     AND m.line_start IS NULL AND m.page_start IS NULL
                 ) ORDER BY d.id LIMIT 1",
                    params![
                        after.map_or_else(String::new, |id| id.to_string()),
                        INGEST_CLIENT
                    ],
                    source,
                )
                .optional()
                .map_err(sql_error)
            })
            .await
    }

    /// Loads only the text needed to locate legacy chunks from this source.
    pub async fn location_candidates(&self, source_id: Id) -> Result<Vec<(Id, String, String)>> {
        self.db
            .read(move |conn| {
                let mut stmt = conn
                    .prepare(
                        "SELECT id, content_hash, content FROM memories WHERE source_doc_id = ?1
                 AND source_client = ?2 AND status = 'active' AND is_encrypted = 0
                 AND line_start IS NULL AND page_start IS NULL",
                    )
                    .map_err(sql_error)?;
                stmt.query_map(params![source_id.to_string(), INGEST_CLIENT], |row| {
                    Ok((id(row, "id")?, row.get(1)?, row.get(2)?))
                })
                .map_err(sql_error)?
                .collect::<rusqlite::Result<_>>()
                .map_err(sql_error)
            })
            .await
    }

    /// Publishes recovered positions only while the source and chunks still match.
    pub async fn backfill_locations(
        &self,
        doc: SourceDocument,
        positions: Vec<(Id, String, SourceLocation)>,
        verify_file: impl FnOnce() -> Result<()> + Send + 'static,
    ) -> Result<()> {
        if positions.is_empty() {
            return Ok(());
        }
        self.db
            .write(move |conn| {
                let tx = conn.transaction().map_err(sql_error)?;
                check_writable(&tx)?;
                if source_at(&tx, &doc.file_path)?.as_ref() != Some(&doc) {
                    return Ok(());
                }
                verify_file()?;
                for (id, hash, location) in positions {
                    update_chunk_location(&tx, doc.id, id, &hash, Some(location), true)?;
                }
                tx.commit().map_err(sql_error)
            })
            .await
    }

    /// Updates reused chunk positions with the reconciled source hash.
    pub async fn publish_located_source(
        &self,
        doc: NewSourceDocument,
        source_id: Id,
        positions: Vec<(Id, String, Option<SourceLocation>)>,
    ) -> Result<SourceDocument> {
        self.db
            .write(move |conn| {
                let tx = conn.transaction().map_err(sql_error)?;
                check_writable(&tx)?;
                let doc = upsert_source(&tx, doc)?;
                if doc.id != source_id {
                    return Err(CobaltError::Conflict(
                        "source changed during indexing".into(),
                    ));
                }
                for (id, hash, location) in positions {
                    update_chunk_location(&tx, doc.id, id, &hash, location, false)?;
                }
                tx.commit().map_err(sql_error)?;
                Ok(doc)
            })
            .await
    }

    /// Whether this branch already has an active watcher or ingest mirror for the source.
    pub async fn has_ingested_chunks(&self, branch_id: Id, source_id: Id) -> Result<bool> {
        self.db
            .read(move |conn| {
                conn.query_row(
                    "SELECT EXISTS(
                    SELECT 1 FROM memories WHERE branch_id = ?1 AND source_doc_id = ?2
                      AND source_client = ?3 AND status = 'active'
                )",
                    params![branch_id.to_string(), source_id.to_string(), INGEST_CLIENT],
                    |row| row.get(0),
                )
                .map_err(sql_error)
            })
            .await
    }

    /// Compact keys for checking a cached file revision against the active chunks.
    pub async fn ingested_chunk_keys(
        &self,
        branch_id: Id,
        source_id: Id,
        client: &str,
    ) -> Result<Vec<(String, Option<Id>, bool)>> {
        let client = client.to_owned();
        self.db
            .read(move |conn| {
                let mut stmt = conn.prepare(
                "SELECT content_hash, project_id, is_reusable AND reusable_snippet IS NOT NULL
                 FROM memories WHERE branch_id = ?1 AND source_doc_id = ?2
                   AND source_client = ?3 AND status = 'active'",
            ).map_err(sql_error)?;
                stmt.query_map(
                    params![branch_id.to_string(), source_id.to_string(), client],
                    |row| {
                        Ok((
                            row.get(0)?,
                            crate::repositories::optional_id(row, "project_id")?,
                            row.get(2)?,
                        ))
                    },
                )
                .map_err(sql_error)?
                .collect::<rusqlite::Result<_>>()
                .map_err(sql_error)
            })
            .await
    }

    /// Replaces a file mirror, publishing its source metadata, chunks and vectors together.
    /// Checks the disk snapshot again after embedding, before publishing.
    /// Returns the previous source state and committed IDs, or None for an unchanged mirror.
    pub async fn replace_watched_file(
        &self,
        doc: NewSourceDocument,
        branch_id: Id,
        chunks: Vec<NewMemory>,
        inherit_watch: bool,
        check_cancelled: impl Fn() -> Result<()> + Send + 'static,
        verify_snapshot: impl FnOnce() -> Result<()> + Send + 'static,
    ) -> Result<Option<WatchedFileUpdate>> {
        self.replace_watched_file_with_progress(
            doc,
            branch_id,
            chunks,
            inherit_watch,
            move |_| check_cancelled(),
            move || Ok(verify_snapshot),
        )
        .await
    }

    /// Calls `on_batch` after each embedding batch and with zero at cancellation checkpoints.
    pub async fn replace_watched_file_with_progress<Check>(
        &self,
        doc: NewSourceDocument,
        branch_id: Id,
        chunks: Vec<NewMemory>,
        inherit_watch: bool,
        on_batch: impl Fn(usize) -> Result<()> + Send + 'static,
        verify_snapshot: impl FnOnce() -> Result<Check> + Send + 'static,
    ) -> Result<Option<WatchedFileUpdate>>
    where
        Check: FnOnce() -> Result<()> + Send + 'static,
    {
        self.replace_located_watched_file(
            doc,
            branch_id,
            chunks.into_iter().map(|chunk| (chunk, None)).collect(),
            inherit_watch,
            on_batch,
            verify_snapshot,
        )
        .await
    }

    pub async fn replace_located_watched_file<Check>(
        &self,
        doc: NewSourceDocument,
        branch_id: Id,
        chunks: Vec<(NewMemory, Option<SourceLocation>)>,
        inherit_watch: bool,
        on_batch: impl Fn(usize) -> Result<()> + Send + 'static,
        verify_snapshot: impl FnOnce() -> Result<Check> + Send + 'static,
    ) -> Result<Option<WatchedFileUpdate>>
    where
        Check: FnOnce() -> Result<()> + Send + 'static,
    {
        self.replace_file(
            doc,
            chunks,
            Replacement::Watched {
                branch: branch_id,
                inherit_watch,
            },
            on_batch,
            verify_snapshot,
        )
        .await
    }

    /// Reuses atomic file publication, preserving historical rows and touching only affected branches.
    pub async fn replace_damaged_chunks<Check>(
        &self,
        source: SourceDocument,
        doc: NewSourceDocument,
        chunks: Vec<NewMemory>,
        witnesses: BTreeMap<Id, Id>,
        on_batch: impl Fn(usize) -> Result<()> + Send + 'static,
        verify_snapshot: impl FnOnce() -> Result<Check> + Send + 'static,
    ) -> Result<Option<WatchedFileUpdate>>
    where
        Check: FnOnce() -> Result<()> + Send + 'static,
    {
        self.replace_located_damaged_chunks(
            source,
            doc,
            chunks.into_iter().map(|chunk| (chunk, None)).collect(),
            witnesses,
            on_batch,
            verify_snapshot,
        )
        .await
    }

    /// Publishes repaired chunks and their source coordinates in the same transaction.
    pub async fn replace_located_damaged_chunks<Check>(
        &self,
        source: SourceDocument,
        doc: NewSourceDocument,
        chunks: Vec<(NewMemory, Option<SourceLocation>)>,
        witnesses: BTreeMap<Id, Id>,
        on_batch: impl Fn(usize) -> Result<()> + Send + 'static,
        verify_snapshot: impl FnOnce() -> Result<Check> + Send + 'static,
    ) -> Result<Option<WatchedFileUpdate>>
    where
        Check: FnOnce() -> Result<()> + Send + 'static,
    {
        if witnesses.is_empty() {
            return Ok(None);
        }
        self.replace_file(
            doc,
            chunks,
            Replacement::Repair { source, witnesses },
            on_batch,
            verify_snapshot,
        )
        .await
    }

    async fn replace_file<Check>(
        &self,
        doc: NewSourceDocument,
        chunks: Vec<(NewMemory, Option<SourceLocation>)>,
        replacement: Replacement,
        on_batch: impl Fn(usize) -> Result<()> + Send + 'static,
        verify_snapshot: impl FnOnce() -> Result<Check> + Send + 'static,
    ) -> Result<Option<WatchedFileUpdate>>
    where
        Check: FnOnce() -> Result<()> + Send + 'static,
    {
        on_batch(0)?;
        let (chunks, locations): (Vec<_>, Vec<_>) = chunks.into_iter().unzip();
        let path = doc.file_path.clone();
        let prior = self.db.read(move |conn| source_at(conn, &path)).await?;
        if let Replacement::Repair { source, .. } = &replacement
            && Some(source) != prior.as_ref()
        {
            return Err(CobaltError::Conflict(
                "source changed during re-chunking".into(),
            ));
        }
        if let Replacement::Watched {
            branch,
            inherit_watch,
        } = &replacement
            && let Some(prior) = &prior
        {
            if !prior.is_watched && !inherit_watch {
                return Ok(None);
            }
            if prior.is_watched
                && prior.file_hash == doc.file_hash
                && prior.project_id == doc.project_id
                && prior.total_tokens == doc.total_tokens
                && !prior.is_dir
            {
                let old = self
                    .ingested_memories(*branch, prior.id, INGEST_CLIENT)
                    .await?;
                let expected: BTreeSet<_> = chunks
                    .iter()
                    .map(|chunk| content_hash(&chunk.content))
                    .collect();
                let reusable = chunks.iter().any(|chunk| chunk.is_reusable);
                if old.len() == expected.len()
                    && old.iter().all(|row| {
                        expected.contains(&row.content_hash)
                            && (!reusable || (row.is_reusable && row.reusable_snippet.is_some()))
                    })
                {
                    return Ok(None);
                }
            }
        }
        let retrieval = self.configured_retrieval()?;
        let mut vectors = Vec::with_capacity(chunks.len());
        for batch in chunks.chunks(DOCUMENT_EMBED_BATCH) {
            on_batch(0)?;
            vectors.extend(embed_document_chunks(configured(retrieval.as_deref())?, batch).await?);
            on_batch(batch.len())?;
        }
        let retrieval_for_counts = retrieval.clone();
        let (chunks, counts, publish_check) = crate::db::blocking(move || {
            let counts = chunks
                .iter()
                .map(|chunk| {
                    token_count(configured(retrieval_for_counts.as_deref())?, &chunk.content)
                })
                .collect::<Result<Vec<_>>>()?;
            Ok((chunks, counts, verify_snapshot()?))
        })
        .await?;
        let mut chunks = chunks;
        let gate = self.document_write(retrieval.as_ref()).await?;
        on_batch(0)?;
        self.db
            .write(move |conn| {
                let _gate = gate;
                on_batch(0)?;
                publish_check()?;
                edit_transaction(conn, retrieval.as_deref(), |tx, retrieval| {
                    check_writable(tx)?;
                    if source_at(tx, &doc.file_path)? != prior {
                        return Err(CobaltError::Conflict(
                            "watched source changed during indexing".into(),
                        ));
                    }
                    let mut branches = BTreeMap::new();
                    let mut deleted = Vec::new();
                    if let Replacement::Watched {
                        branch: requested, ..
                    } = &replacement
                    {
                        branches.insert(branch(tx, Some(*requested))?.id, None);
                    }
                    if let Replacement::Watched { .. } = &replacement
                        && let Some(prior) = &prior
                    {
                        let mut stmt = tx
                            .prepare(
                                "SELECT id, branch_id, status FROM memories
                             WHERE source_doc_id = ?1 AND source_client = ?2
                               AND NOT (status = 'archived' AND version_reason IS 'file deleted')
                               AND NOT (status = 'superseded' AND version_reason IS ?3)",
                            )
                            .map_err(sql_error)?;
                        for row in stmt
                            .query_map(
                                params![prior.id.to_string(), INGEST_CLIENT, RECHUNK_REASON],
                                |row| {
                                    Ok((
                                        id(row, "id")?,
                                        id(row, "branch_id")?,
                                        text::<MemoryStatus>(row, "status")?,
                                    ))
                                },
                            )
                            .map_err(sql_error)?
                        {
                            let (id, branch_id, status) = row.map_err(sql_error)?;
                            if status == MemoryStatus::Active {
                                branches.insert(branch_id, None);
                            }
                            deleted.push(id);
                        }
                        delete_chunks(tx, retrieval.map(|r| &r.index), &deleted)?;
                    }
                    let doc = upsert_source(tx, doc)?;
                    let mut created = Vec::new();
                    for chunk in &mut chunks {
                        chunk.source_doc_id = Some(doc.id);
                        chunk.source_client = Some(INGEST_CLIENT.into());
                        chunk.project_id = doc.project_id;
                    }
                    if let Replacement::Repair { witnesses, .. } = replacement {
                        for (branch_id, witness) in witnesses {
                            let old = rechunk_memories(tx, doc.id, Some(branch_id))?;
                            if !old.iter().any(|row| row.id == witness) {
                                return Err(CobaltError::Conflict(
                                    "legacy chunk changed during re-chunking".into(),
                                ));
                            }
                            branches.insert(branch_id, Some(old));
                        }
                    }
                    let mut superseded = Vec::new();
                    for (branch_id, old) in branches {
                        let reusable = old
                            .as_ref()
                            .is_none_or(|rows| rows.iter().any(|row| row.is_reusable));
                        let mut published = Vec::new();
                        for (((chunk, embedding), count), location) in
                            chunks.iter().zip(&vectors).zip(&counts).zip(&locations)
                        {
                            let mut chunk = chunk.clone();
                            if !reusable {
                                chunk.is_reusable = false;
                                chunk.reusable_snippet = None;
                            }
                            let outcome = write_memory(
                                tx,
                                configured(retrieval)?,
                                branch_id,
                                chunk,
                                embedding,
                                WriteMode::Document(*location, Some(*count)),
                            )?;
                            if outcome.action == WriteAction::Inserted {
                                created.push(outcome.memory.id);
                            }
                            if old.is_some() {
                                published.push(outcome.memory);
                            }
                        }
                        if let Some(old) = old {
                            for row in old {
                                if published.iter().any(|next| next.id == row.id) {
                                    continue;
                                }
                                let next = replacement_for(&row, &published).ok_or_else(|| {
                                    CobaltError::Conflict(
                                        "no corrected chunks were produced".into(),
                                    )
                                })?;
                                mark_superseded(tx, row.id, next, RECHUNK_REASON, 1.0)?;
                                superseded.push(row.id);
                            }
                        }
                    }
                    Ok(Some(WatchedFileUpdate {
                        previous: prior,
                        deleted,
                        created,
                        superseded,
                    }))
                })
            })
            .await
    }

    /// Lists indexed sources at or beneath the given directory.
    pub async fn source_documents_under(&self, directory: String) -> Result<Vec<SourceDocument>> {
        let prefix = format!(
            "{}{MAIN_SEPARATOR_STR}",
            directory.trim_end_matches(MAIN_SEPARATOR_STR),
        );
        self.db
            .read(move |conn| {
                let mut stmt = conn
                    .prepare(
                        "SELECT * FROM source_documents
                     WHERE file_path = ?1 OR instr(file_path, ?2) = 1",
                    )
                    .map_err(sql_error)?;
                stmt.query_map(params![directory, prefix], source)
                    .map_err(sql_error)?
                    .collect::<rusqlite::Result<Vec<_>>>()
                    .map_err(sql_error)
            })
            .await
    }

    /// Removes ignored sources and their ingest mirrors in one store/index edit.
    /// The source foreign key detaches any remaining memories from the removed documents.
    pub async fn prune_ingested_sources(
        &self,
        sources: Vec<SourceDocument>,
        check_cancelled: impl Fn() -> Result<()> + Send + 'static,
    ) -> Result<(Vec<String>, Vec<Id>)> {
        if sources.is_empty() {
            return Ok((Vec::new(), Vec::new()));
        }
        let gate = self.engine_write().await;
        let retrieval = self.configured_retrieval()?;
        self.db
            .write(move |conn| {
                let _gate = gate;
                check_cancelled()?;
                edit_transaction(conn, retrieval.as_deref(), |tx, retrieval| {
                    check_writable(tx)?;
                    let mut removed = Vec::new();
                    let mut deleted = Vec::new();
                    let mut source_ids = Vec::new();
                    {
                        let mut chunks = tx.prepare(
                            "SELECT id FROM memories WHERE source_doc_id = ?1 AND source_client = ?2",
                        ).map_err(sql_error)?;
                        for doc in sources {
                            if !source_at(tx, &doc.file_path)?.is_some_and(|current| current.id == doc.id) {
                                continue;
                            }
                            let source_id = doc.id.to_string();
                            for row in chunks
                                .query_map(params![source_id, INGEST_CLIENT], |row| id(row, "id"))
                                .map_err(sql_error)?
                            {
                                deleted.push(row.map_err(sql_error)?);
                            }
                            source_ids.push(source_id);
                            removed.push(doc.file_path);
                        }
                    }
                    delete_chunks(tx, retrieval.map(|r| &r.index), &deleted)?;
                    let mut delete_source = tx
                        .prepare("DELETE FROM source_documents WHERE id = ?1")
                        .map_err(sql_error)?;
                    for id in source_ids {
                        delete_source.execute([id]).map_err(sql_error)?;
                    }
                    Ok((removed, deleted))
                })
            })
            .await
    }

    /// Archives active ingest mirrors for a missing or excluded file under direct or folder watch.
    /// Keeps its source ID and watch registration so the path can be indexed again.
    pub async fn archive_watched_file(
        &self,
        path: String,
        reason: &'static str,
    ) -> Result<Vec<Id>> {
        self.db
            .write(move |conn| {
                let tx = conn.transaction().map_err(sql_error)?;
                let Some(doc) = source_at(&tx, &path)?.filter(|doc| !doc.is_dir) else {
                    return Ok(Vec::new());
                };
                if !doc.is_watched && !has_watched_parent(&tx, Path::new(&path))? {
                    return Ok(Vec::new());
                }
                check_writable(&tx)?;
                let ids = {
                    let mut stmt = tx.prepare(
                    "UPDATE memories SET status = 'archived', version_reason = ?3, updated_at = ?4
                     WHERE source_doc_id = ?1 AND source_client = ?2 AND status = 'active'
                     RETURNING id",
                ).map_err(sql_error)?;
                    stmt.query_map(
                        params![doc.id.to_string(), INGEST_CLIENT, reason, stamp()],
                        |row| id(row, "id"),
                    )
                    .map_err(sql_error)?
                    .collect::<rusqlite::Result<Vec<Id>>>()
                    .map_err(sql_error)?
                };
                for &id in &ids {
                    clear_semantic_edges(&tx, id)?;
                }
                if doc.file_hash.is_some() || doc.total_tokens != 0 {
                    tx.execute(
                    "UPDATE source_documents SET file_hash = NULL, total_tokens = 0, updated_at = ?2
                     WHERE id = ?1",
                    params![doc.id.to_string(), stamp()],
                ).map_err(sql_error)?;
                }
                tx.commit().map_err(sql_error)?;
                Ok(ids)
            })
            .await
    }
}

fn has_watched_parent(conn: &Connection, path: &Path) -> Result<bool> {
    let mut stmt = conn
        .prepare_cached(
            "SELECT EXISTS(SELECT 1 FROM source_documents
             WHERE file_path = ?1 AND is_dir = 1 AND is_watched = 1)",
        )
        .map_err(sql_error)?;
    for parent in path.ancestors().skip(1) {
        if stmt
            .query_row([parent.to_str()], |row| row.get(0))
            .map_err(sql_error)?
        {
            return Ok(true);
        }
    }
    Ok(false)
}

fn rechunk_memories(conn: &Connection, source_id: Id, branch: Option<Id>) -> Result<Vec<Memory>> {
    let mut stmt = conn
        .prepare(
            "SELECT * FROM memories
         WHERE source_doc_id = ?1 AND source_client = ?2 AND status = 'active'
           AND is_core_pin = 0 AND is_encrypted = 0 AND (?3 IS NULL OR branch_id = ?3)
         ORDER BY id",
        )
        .map_err(sql_error)?;
    stmt.query_map(
        params![
            source_id.to_string(),
            INGEST_CLIENT,
            branch.map(|id| id.to_string())
        ],
        memory,
    )
    .map_err(sql_error)?
    .collect::<rusqlite::Result<_>>()
    .map_err(sql_error)
}

// Pick the replacement containing the start of the old chunk, if it survived the new split.
fn replacement_for(old: &Memory, published: &[Memory]) -> Option<Id> {
    let anchor: String = old.content.chars().take(24).collect();
    published
        .iter()
        .find(|next| next.content.contains(&anchor))
        .or_else(|| published.first())
        .map(|next| next.id)
}

fn delete_chunks(conn: &Connection, index: Option<&Index>, ids: &[Id]) -> Result<()> {
    if !ids.is_empty() {
        remove_vectors(conn, index, ids)?;
        let mut delete = conn
            .prepare("DELETE FROM memories WHERE id = ?1")
            .map_err(sql_error)?;
        for id in ids {
            delete.execute([id.to_string()]).map_err(sql_error)?;
        }
    }
    Ok(())
}

fn source_at(conn: &Connection, path: &str) -> Result<Option<SourceDocument>> {
    conn.query_row(
        "SELECT * FROM source_documents WHERE file_path = ?1",
        [path],
        source,
    )
    .optional()
    .map_err(sql_error)
}

fn update_chunk_location(
    conn: &Connection,
    source: Id,
    id: Id,
    hash: &str,
    location: Option<SourceLocation>,
    missing_only: bool,
) -> Result<()> {
    let location = location.unwrap_or_default();
    conn.execute(
        "UPDATE memories SET line_start = ?1, line_end = ?2, page_start = ?3, page_end = ?4
         WHERE source_doc_id = ?5 AND id = ?6 AND content_hash = ?7 AND status = 'active'
         AND is_encrypted = 0 AND (NOT ?8 OR (line_start IS NULL AND page_start IS NULL))",
        params![
            location.line_start,
            location.line_end,
            location.page_start,
            location.page_end,
            source.to_string(),
            id.to_string(),
            hash,
            missing_only
        ],
    )
    .map_err(sql_error)?;
    Ok(())
}

fn check_writable(conn: &Connection) -> Result<()> {
    if load_settings(conn)?.read_only {
        return Err(CobaltError::ReadOnly);
    }
    Ok(())
}
