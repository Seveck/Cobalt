use std::path::{Path, PathBuf};
use std::time::Duration;

use crate::SCHEMA_VERSION;
use async_trait::async_trait;
use cobalt_core::enums::EngineKind;
use cobalt_core::error::{CobaltError, Result};
use cobalt_core::ids::{Id, new_id, now, timestamp_from_sql, timestamp_to_sql};
use cobalt_core::model::Snapshot;
use cobalt_core::traits::SnapshotRepository;
use rusqlite::backup::{Backup, StepResult};
use rusqlite::{Connection, OpenFlags, OptionalExtension, Row, params};

use crate::db::{blocking, migrate, sql_error};
use crate::migration::{StagedIndex, indexed_texts, prepare_vectors, save_engine_settings};
use crate::repositories::{id, load_settings, timestamp};
use crate::vector::Index;
use crate::{Retrieval, SqliteStore, SqliteVec};

fn snapshot(row: &Row<'_>) -> rusqlite::Result<Snapshot> {
    Ok(Snapshot {
        id: id(row, "id")?,
        label: row.get("label")?,
        created_at: timestamp(row, "created_at")?,
        memory_count: row.get("memory_count")?,
        file_path: row.get("file_path")?,
    })
}

fn list(conn: &Connection) -> Result<Vec<Snapshot>> {
    let mut stmt = conn
        .prepare("SELECT * FROM snapshots ORDER BY created_at DESC, id DESC")
        .map_err(sql_error)?;
    stmt.query_map([], snapshot)
        .map_err(sql_error)?
        .collect::<rusqlite::Result<_>>()
        .map_err(sql_error)
}

fn by_id(conn: &Connection, id: Id) -> Result<Snapshot> {
    conn.query_row(
        "SELECT * FROM snapshots WHERE id = ?1",
        [id.to_string()],
        snapshot,
    )
    .optional()
    .map_err(sql_error)?
    .ok_or_else(|| CobaltError::NotFound(format!("snapshot {id}")))
}

// A restored snapshot replaces the database, so carry forward invalidations for
// the previous timeline. Nodes absent from the snapshot become tombstones.
fn restore_graph_timeline(live: &Connection, staged: &mut Connection) -> Result<()> {
    let cursor = |conn: &Connection| {
        conn.query_row(
            "SELECT coalesce(max(changed_us), 0) FROM graph_changes",
            [],
            |row| row.get::<_, i64>(0),
        )
        .map_err(sql_error)
    };
    let invalidated_at = cobalt_core::ids::now()
        .timestamp_micros()
        .max(cursor(live)?.max(cursor(staged)?) + 1);
    let tx = staged.transaction().map_err(sql_error)?;
    tx.execute("UPDATE graph_changes SET changed_us = ?1", [invalidated_at])
        .map_err(sql_error)?;
    {
        let mut stmt = live
            .prepare("SELECT branch_id, memory_id FROM graph_changes")
            .map_err(sql_error)?;
        let mut rows = stmt.query([]).map_err(sql_error)?;
        let mut insert = tx
            .prepare("INSERT OR IGNORE INTO graph_changes VALUES (?1, ?2, ?3)")
            .map_err(sql_error)?;
        while let Some(row) = rows.next().map_err(sql_error)? {
            insert
                .execute(params![
                    row.get::<_, String>(0).map_err(sql_error)?,
                    row.get::<_, String>(1).map_err(sql_error)?,
                    invalidated_at
                ])
                .map_err(sql_error)?;
        }
    }
    tx.commit().map_err(sql_error)
}

fn backup(from: &Connection, to: &mut Connection) -> Result<()> {
    let backup = Backup::new(from, to).map_err(sql_error)?;
    finish_backup(&backup)
}

fn finish_backup(backup: &Backup<'_, '_>) -> Result<()> {
    while matches!(backup_step(backup, 256)?, StepResult::More) {}
    Ok(())
}

fn backup_step(backup: &Backup<'_, '_>, pages: i32) -> Result<StepResult> {
    for retries in 0..=100 {
        match backup.step(pages).map_err(sql_error)? {
            result @ (StepResult::Done | StepResult::More) => return Ok(result),
            StepResult::Busy | StepResult::Locked if retries < 100 => {
                std::thread::sleep(Duration::from_millis(50));
            }
            _ => break,
        }
    }
    Err(CobaltError::Storage(
        "SQLite backup could not acquire the database".into(),
    ))
}

fn restore_database(live: &mut Connection, staged: &Connection) -> Result<()> {
    let path = live
        .path()
        .ok_or_else(|| CobaltError::Internal("missing live database path".into()))?;
    staged
        .execute("ATTACH DATABASE ?1 AS live", [path])
        .map_err(sql_error)?;
    let backup = Backup::new(staged, live).map_err(sql_error)?;
    // Lock the destination before reading live coordination data, including against
    // writers on other connections. This first step copies zero pages.
    if !matches!(backup_step(&backup, 0)?, StepResult::More) {
        return Err(CobaltError::Integrity("empty staged snapshot".into()));
    }
    let tx = staged.unchecked_transaction().map_err(sql_error)?;
    tx.execute_batch(
        "DELETE FROM main.claims;
         DELETE FROM main.board_entries;

         INSERT INTO main.claims (id, project_id, scope, holder, note, created_at, expires_at, token)
         SELECT id, project_id, scope, holder, note, created_at, expires_at, token FROM live.claims
         WHERE project_id IS NULL OR project_id IN (SELECT id FROM main.projects);

         -- Preserve the cursor even when the entries that advanced it are gone.
         UPDATE main.sqlite_sequence AS snapshot_sequence
         SET seq = MAX(snapshot_sequence.seq, live_sequence.seq)
         FROM live.sqlite_sequence AS live_sequence
         WHERE snapshot_sequence.name = 'board_entries' AND live_sequence.name = snapshot_sequence.name;
         INSERT INTO main.sqlite_sequence (name, seq)
         SELECT name, seq FROM live.sqlite_sequence WHERE name = 'board_entries'
           AND NOT EXISTS (SELECT 1 FROM main.sqlite_sequence WHERE name = 'board_entries');

         INSERT INTO main.board_entries (seq, project_id, kind, author, text, task, refs, created_at)
         SELECT seq, project_id, kind, author, text, task, refs, created_at FROM live.board_entries
         WHERE project_id IS NULL OR project_id IN (SELECT id FROM main.projects);",
    )
    .map_err(sql_error)?;
    tx.commit().map_err(sql_error)?;
    staged
        .execute("DETACH DATABASE live", [])
        .map_err(sql_error)?;
    finish_backup(&backup)
}

/// Keep the original database (including committed WAL pages) before upgrading.
pub(crate) fn backup_before_v6(conn: &Connection, path: &Path) -> Result<()> {
    let mut name = path.as_os_str().to_os_string();
    name.push(".pre-v6");
    let destination = PathBuf::from(name);
    if destination.exists() {
        return Ok(());
    }
    let temporary = tempfile::NamedTempFile::new_in(path.parent().unwrap_or(Path::new(".")))?;
    {
        let mut copy = Connection::open(temporary.path()).map_err(sql_error)?;
        backup(conn, &mut copy)?;
    }
    temporary.as_file().sync_all()?;
    match temporary.persist_noclobber(destination) {
        Ok(_) => Ok(()),
        Err(error) if error.error.kind() == std::io::ErrorKind::AlreadyExists => Ok(()),
        Err(error) => Err(error.error.into()),
    }
}

/// Restore points are SQLite copies compressed with zstd (≈ 70 % smaller); level 3 compresses
/// a 80 MB database in about half a second.
const SNAPSHOT_EXTENSION: &str = "db.zst";
const SNAPSHOT_ZSTD_LEVEL: i32 = 3;

/// Compresses `source` into a new file `destination` (never overwrites).
fn compress_into(source: &Path, destination: &Path) -> Result<()> {
    let directory = destination.parent().unwrap_or(Path::new("."));
    let temporary = tempfile::NamedTempFile::new_in(directory)?;
    {
        let mut input = std::fs::File::open(source)?;
        let mut encoder = zstd::Encoder::new(temporary.as_file(), SNAPSHOT_ZSTD_LEVEL)?;
        std::io::copy(&mut input, &mut encoder)?;
        encoder.finish()?;
    }
    temporary.as_file().sync_all()?;
    temporary
        .into_temp_path()
        .persist_noclobber(destination)
        .map_err(|err| err.error)?;
    Ok(())
}

/// A readable SQLite file for a snapshot: compressed ones are expanded into a temporary
/// file next to them, deleted when the returned guard is dropped.
enum SnapshotFile {
    Plain(PathBuf),
    Expanded(tempfile::TempPath),
}

impl SnapshotFile {
    fn open(path: &str) -> Result<Self> {
        let path = Path::new(path);
        if !path.to_string_lossy().ends_with(".zst") {
            return Ok(Self::Plain(path.to_path_buf()));
        }
        let directory = path.parent().unwrap_or(Path::new("."));
        let temporary = tempfile::NamedTempFile::new_in(directory)?;
        {
            let mut decoder = zstd::Decoder::new(std::fs::File::open(path)?)?;
            std::io::copy(&mut decoder, &mut temporary.as_file())?;
        }
        Ok(Self::Expanded(temporary.into_temp_path()))
    }

    fn path(&self) -> &Path {
        match self {
            Self::Plain(path) => path,
            Self::Expanded(path) => path,
        }
    }
}

/// Compresses restore points saved before compression existed. Returns bytes saved.
/// Each file is compressed outside the database lock; only the catalog update takes it.
pub(crate) fn legacy_snapshots(conn: &Connection) -> Result<Vec<(Id, String)>> {
    Ok(list(conn)?
        .into_iter()
        .filter(|s| s.file_path.ends_with(".db"))
        .map(|s| (s.id, s.file_path))
        .collect())
}

pub(crate) fn compress_legacy(path: &str) -> Result<Option<String>> {
    let source = Path::new(path);
    if !source.exists() {
        return Ok(None);
    }
    let mut name = source.as_os_str().to_os_string();
    name.push(".zst");
    let destination = PathBuf::from(name);
    if !destination.exists() {
        compress_into(source, &destination)?;
    }
    destination
        .to_str()
        .map(|p| Some(p.to_owned()))
        .ok_or_else(|| CobaltError::InvalidInput("snapshot path is not UTF-8".into()))
}

/// Tests: edit a restore point's database in place (expand, run `edit`, compress back).
#[cfg(test)]
pub(crate) fn edit_snapshot_for_tests(path: &str, edit: impl FnOnce(&Connection)) {
    let file = SnapshotFile::open(path).unwrap();
    {
        let conn = Connection::open(file.path()).unwrap();
        edit(&conn);
    }
    if let SnapshotFile::Expanded(expanded) = &file {
        std::fs::remove_file(path).unwrap();
        compress_into(expanded, Path::new(path)).unwrap();
    }
}

fn insert(conn: &Connection, snapshot: &Snapshot) -> Result<()> {
    conn.execute(
        "INSERT INTO snapshots (id, label, created_at, memory_count, file_path)
                  VALUES (?1, ?2, ?3, ?4, ?5)",
        params![
            snapshot.id.to_string(),
            snapshot.label,
            timestamp_to_sql(&snapshot.created_at),
            snapshot.memory_count,
            snapshot.file_path,
        ],
    )
    .map_err(sql_error)?;
    Ok(())
}

pub(crate) fn create(
    conn: &Connection,
    directory: &Path,
    label: String,
    retrieval: Option<&Retrieval>,
) -> Result<Snapshot> {
    std::fs::create_dir_all(directory)?;
    let id = new_id();
    let file = directory.join(format!("{id}.{SNAPSHOT_EXTENSION}"));
    let snapshot = Snapshot {
        id,
        label,
        created_at: timestamp_from_sql(&timestamp_to_sql(&now()))?,
        memory_count: conn
            .query_row("SELECT count(*) FROM memories", [], |row| row.get(0))
            .map_err(sql_error)?,
        file_path: file
            .to_str()
            .ok_or_else(|| CobaltError::InvalidInput("snapshot path is not UTF-8".into()))?
            .into(),
    };
    let temporary = tempfile::NamedTempFile::new_in(directory)?;
    {
        let mut destination = Connection::open(temporary.path()).map_err(sql_error)?;
        backup(conn, &mut destination)?;
        if let Some(retrieval) = retrieval {
            save_engine_settings(&destination, retrieval)?;
            if retrieval.index.kind() == EngineKind::Usearch {
                destination
                    .execute("DROP TABLE IF EXISTS vec_memories", [])
                    .map_err(sql_error)?;
            }
        }
        destination
            .pragma_update(None, "journal_mode", "DELETE")
            .map_err(sql_error)?;
    }
    temporary.as_file().sync_all()?;
    // The uncompressed copy is dropped (deleted) after compressing it into place.
    compress_into(temporary.path(), &file)?;
    drop(temporary);
    if let Err(error) = insert(conn, &snapshot) {
        std::fs::remove_file(file)?;
        return Err(error);
    }
    Ok(snapshot)
}

struct Restore {
    target: Snapshot,
    staged_db: Connection,
    rows: Vec<(Id, String)>,
    use_saved_vectors: bool,
}

fn stage_restore(
    conn: &Connection,
    directory: PathBuf,
    requested: Id,
    retrieval: Option<&Retrieval>,
) -> Result<Restore> {
    let target = by_id(conn, requested)?;
    let file = SnapshotFile::open(&target.file_path)?;
    let source = Connection::open_with_flags(file.path(), OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(sql_error)?;
    let version: u32 = source
        .pragma_query_value(None, "user_version", |row| row.get(0))
        .map_err(sql_error)?;
    let check: String = source
        .pragma_query_value(None, "quick_check", |row| row.get(0))
        .map_err(sql_error)?;
    if !(1..=SCHEMA_VERSION).contains(&version) || check != "ok" {
        return Err(CobaltError::Integrity(
            "snapshot database failed schema or integrity check".into(),
        ));
    }
    let mut staged_db = Connection::open_in_memory().map_err(sql_error)?;
    backup(&source, &mut staged_db)?;
    drop(source);
    drop(file);
    migrate(&mut staged_db)?;
    let settings = load_settings(&staged_db)?;
    let current = load_settings(conn)?;
    if retrieval.is_none()
        && (settings.vector_engine != current.vector_engine
            || settings.embedding_model_id != current.embedding_model_id
            || settings.vector_engine == EngineKind::Usearch)
    {
        return Err(CobaltError::Engine(
            "configure retrieval before restoring this snapshot".into(),
        ));
    }
    create(
        conn,
        &directory,
        format!("Safety snapshot before restoring {}", target.label),
        retrieval,
    )?;
    staged_db
        .execute("DELETE FROM snapshots", [])
        .map_err(sql_error)?;
    for snapshot in list(conn)? {
        insert(&staged_db, &snapshot)?;
    }
    let rows = if retrieval.is_some() {
        indexed_texts(&staged_db)?
    } else {
        Vec::new()
    };
    let sqlite_index_exists: bool = staged_db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE name = 'vec_memories')",
            [],
            |row| row.get(0),
        )
        .map_err(sql_error)?;
    let use_saved_vectors = sqlite_index_exists
        && settings.vector_engine == EngineKind::SqliteVec
        && retrieval
            .is_some_and(|retrieval| retrieval.embedder.spec().id == settings.embedding_model_id);
    Ok(Restore {
        target,
        staged_db,
        rows,
        use_saved_vectors,
    })
}

impl SqliteStore {
    /// One-time upgrade: compresses restore points saved before v1.38.0. Returns bytes saved.
    pub async fn compress_legacy_snapshots(&self) -> Result<u64> {
        let mut saved = 0;
        for (id, path) in self.db.read(legacy_snapshots).await? {
            let before = std::fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
            let compressed = blocking({
                let path = path.clone();
                move || compress_legacy(&path)
            })
            .await?;
            let Some(compressed) = compressed else {
                continue;
            };
            let after = std::fs::metadata(&compressed).map(|m| m.len()).unwrap_or(0);
            let (new_path, old_path) = (compressed.clone(), path.clone());
            self.db
                .write(move |conn| {
                    conn.execute(
                        "UPDATE snapshots SET file_path = ?1 WHERE id = ?2 AND file_path = ?3",
                        params![new_path, id.to_string(), old_path],
                    )
                    .map_err(sql_error)?;
                    Ok(())
                })
                .await?;
            std::fs::remove_file(&path)?;
            saved += before.saturating_sub(after);
        }
        Ok(saved)
    }
}

#[async_trait]
impl SnapshotRepository for SqliteStore {
    async fn list_snapshots(&self) -> Result<Vec<Snapshot>> {
        self.db.read(list).await
    }

    async fn create_snapshot(&self, label: &str) -> Result<Snapshot> {
        if label.trim().is_empty() {
            return Err(CobaltError::InvalidInput("snapshot label is empty".into()));
        }
        let label = label.to_owned();
        let directory = self.data_path(cobalt_core::paths::SNAPSHOTS_DIR);
        let gate = self.engine_gate.clone().read_owned().await;
        let retrieval = self.configured_retrieval()?;
        self.db
            .write(move |conn| {
                let _gate = gate;
                create(conn, &directory, label, retrieval.as_deref())
            })
            .await
    }

    async fn restore_snapshot(&self, id: Id) -> Result<Snapshot> {
        let store = self.clone();
        tokio::spawn(async move {
            let _gate = store.engine_gate.clone().write_owned().await;
            let _maintenance = store.db.maintenance().await;
            let directory = store.data_path(cobalt_core::paths::SNAPSHOTS_DIR);
            let retrieval = store.configured_retrieval()?;
            let snapshot_retrieval = retrieval.clone();
            let Restore {
                target,
                staged_db,
                rows,
                use_saved_vectors,
            } = store
                .db
                .write_exclusive(move |conn| {
                    stage_restore(conn, directory, id, snapshot_retrieval.as_deref())
                })
                .await?;
            if let Some(retrieval) = retrieval {
                let dims = retrieval.index.dimensions();
                let (staged_db, rows, saved) = if use_saved_vectors {
                    let index = Index::from(SqliteVec::handle(&store, dims));
                    blocking(move || {
                        let ids = rows.iter().map(|(id, _)| *id).collect::<Vec<_>>();
                        let mut saved = index.vectors(&staged_db, &ids)?;
                        for vector in &mut saved {
                            if vector.as_ref().is_some_and(|vector| vector.len() != dims) {
                                *vector = None;
                            }
                        }
                        Ok((staged_db, rows, saved))
                    })
                    .await?
                } else {
                    let saved = vec![None; rows.len()];
                    (staged_db, rows, saved)
                };
                let (vectors, _) =
                    prepare_vectors(retrieval.embedder.as_ref(), rows, saved, |_| {}).await?;
                let probe = vectors.first().map_or_else(
                    || {
                        let mut probe = vec![0.0; dims];
                        if let Some(first) = probe.first_mut() {
                            *first = 1.0;
                        }
                        probe
                    },
                    |(_, vector)| vector.clone(),
                );
                let (stage, staged_db, retrieval) = blocking(move || {
                    let stage =
                        StagedIndex::new(retrieval.index.clone(), &vectors, &probe, &staged_db)?;
                    stage.populate(&staged_db, &retrieval, &vectors, &probe)?;
                    let retrieval = stage.installed_retrieval((*retrieval).clone());
                    save_engine_settings(&staged_db, &retrieval)?;
                    Ok((stage, staged_db, retrieval))
                })
                .await?;
                let restored_store = store.clone();
                store
                    .db
                    .write_exclusive(move |conn| {
                        let mut state = restored_store
                            .retrieval
                            .write()
                            .map_err(|_| CobaltError::Internal("retrieval lock poisoned".into()))?;
                        let mut staged_db = staged_db;
                        restore_graph_timeline(conn, &mut staged_db)?;
                        stage.commit(|| restore_database(conn, &staged_db))?;
                        *state = Some(std::sync::Arc::new(retrieval));
                        Ok(())
                    })
                    .await?;
            } else {
                store
                    .db
                    .write_exclusive(move |conn| {
                        let mut staged_db = staged_db;
                        restore_graph_timeline(conn, &mut staged_db)?;
                        restore_database(conn, &staged_db)
                    })
                    .await?;
            }
            // The backup API copies pages without row changes, so the update hook misses it.
            store.db.watch_inputs_changed();
            Ok(target)
        })
        .await
        .map_err(|err| CobaltError::Internal(err.to_string()))?
    }

    async fn delete_snapshot(&self, id: Id) -> Result<()> {
        self.db
            .write(move |conn| {
                let target = by_id(conn, id)?;
                let path = Path::new(&target.file_path);
                let parent = path
                    .parent()
                    .ok_or_else(|| CobaltError::Integrity("snapshot path has no parent".into()))?;
                let trash = tempfile::tempdir_in(parent)?;
                let moved = trash.path().join("snapshot.db");
                let exists = match std::fs::rename(path, &moved) {
                    Ok(()) => true,
                    Err(err) if err.kind() == std::io::ErrorKind::NotFound => false,
                    Err(err) => return Err(err.into()),
                };
                if let Err(error) = conn
                    .execute("DELETE FROM snapshots WHERE id = ?1", [id.to_string()])
                    .map_err(sql_error)
                {
                    if exists {
                        std::fs::rename(moved, path)?;
                    }
                    return Err(error);
                }
                Ok(())
            })
            .await
    }
}
