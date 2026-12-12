use async_trait::async_trait;
use chrono::TimeDelta;
use cobalt_core::coordination::{
    BOARD_RETENTION_DAYS, BoardEntry, BoardFilter, BoardKind, BoardPage, Claim, ClaimOutcome,
    ClaimScope, CoordinationRepository, MAX_BOARD_PAGE, MAX_BOARD_TEXT_CHARS, MAX_CLAIM_TTL_SECS,
    NewBoardEntry, NewClaim,
};
use cobalt_core::error::{CobaltError, Result};
use cobalt_core::ids::{Id, Timestamp, new_id, now, timestamp_to_sql};
use rusqlite::{
    Connection, OptionalExtension, Params, Row, Transaction, TransactionBehavior, params,
};

use crate::SqliteStore;
use crate::db::sql_error;
use crate::repositories::{conversion, id, load_settings, optional_id, timestamp};

impl SqliteStore {
    async fn write_coordination<T: Send + 'static>(
        &self,
        write: impl FnOnce(&Transaction<'_>, Timestamp) -> Result<T> + Send + 'static,
    ) -> Result<T> {
        self.db
            .write(move |conn| {
                // Acquire the database writer before reading claims or sampling the clock.
                let tx = conn
                    .transaction_with_behavior(TransactionBehavior::Immediate)
                    .map_err(sql_error)?;
                if load_settings(&tx)?.read_only {
                    return Err(CobaltError::ReadOnly);
                }
                let result = write(&tx, now())?;
                tx.commit().map_err(sql_error)?;
                Ok(result)
            })
            .await
    }
}

#[async_trait]
impl CoordinationRepository for SqliteStore {
    async fn claim(&self, new: NewClaim) -> Result<ClaimOutcome> {
        self.write_coordination(move |tx, current| {
            let created_at = timestamp_to_sql(&current);
            let expires_at = claim_expiry(current, new.ttl_secs);
            let project_id = new.project_id.map(|id| id.to_string());
            tx.execute("DELETE FROM claims WHERE expires_at <= ?1", [&created_at])
                .map_err(sql_error)?;

            let mut same_claim = None;
            for claim in active_claims(tx, project_id.as_deref(), &created_at)? {
                if claim.holder != new.holder && claim.scope.overlaps(&new.scope) {
                    return Ok(ClaimOutcome::Conflict { held_by: claim });
                }
                if claim.holder == new.holder && claim.scope == new.scope {
                    same_claim = Some(claim.id);
                }
            }

            let claim = if let Some(claim_id) = same_claim {
                tx.query_row(
                    "UPDATE claims SET expires_at = max(expires_at, ?1) WHERE id = ?2 RETURNING *",
                    params![expires_at, claim_id.to_string()],
                    claim_with_token,
                )
            } else {
                tx.query_row(
                    "INSERT INTO claims (id, project_id, scope, holder, note, created_at, expires_at, token)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8) RETURNING *",
                    params![
                        new_id().to_string(), project_id, new.scope.to_string(), new.holder,
                        new.note, created_at, expires_at, Id::new_v4().to_string(),
                    ],
                    claim_with_token,
                )
            }
            .map_err(sql_error)?;
            Ok(ClaimOutcome::Granted { claim })
        })
        .await
    }

    async fn renew_claim(&self, token: Id, ttl_secs: u32) -> Result<Claim> {
        self.write_coordination(move |tx, current| {
            tx.query_row(
                "UPDATE claims SET expires_at = max(expires_at, ?1)
                 WHERE token = ?2 AND expires_at > ?3 RETURNING *",
                params![
                    claim_expiry(current, ttl_secs),
                    token.to_string(),
                    timestamp_to_sql(&current),
                ],
                claim_with_token,
            )
            .optional()
            .map_err(sql_error)?
            .ok_or_else(|| CobaltError::NotFound("active claim".into()))
        })
        .await
    }

    async fn release_claim(&self, token: Id) -> Result<bool> {
        self.write_coordination(move |tx, current| {
            let removed = tx
                .execute(
                    "DELETE FROM claims WHERE token = ?1 AND expires_at > ?2",
                    params![token.to_string(), timestamp_to_sql(&current)],
                )
                .map_err(sql_error)?;
            Ok(removed == 1)
        })
        .await
    }

    async fn list_claims(&self, project_id: Option<Id>) -> Result<Vec<Claim>> {
        self.db
            .read(move |conn| {
                let project_id = project_id.map(|id| id.to_string());
                active_claims(conn, project_id.as_deref(), &timestamp_to_sql(&now()))
            })
            .await
    }

    async fn post_board(&self, new: NewBoardEntry) -> Result<BoardEntry> {
        self.write_coordination(move |tx, current| {
            if new.text.chars().count() > MAX_BOARD_TEXT_CHARS {
                return Err(CobaltError::InvalidInput(format!(
                    "board text exceeds {MAX_BOARD_TEXT_CHARS} characters"
                )));
            }
            let kind = match new.kind {
                BoardKind::Decision => "decision",
                BoardKind::Blocker => "blocker",
                BoardKind::Next => "next",
                BoardKind::Done => "done",
                BoardKind::Note => "note",
            };
            let refs = serde_json::to_string(&new.refs)?;
            let cutoff = timestamp_to_sql(&(current - TimeDelta::days(BOARD_RETENTION_DAYS)));
            tx.execute("DELETE FROM board_entries WHERE created_at < ?1", [cutoff])
                .map_err(sql_error)?;
            tx.query_row(
                "INSERT INTO board_entries (project_id, kind, author, text, task, refs, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7) RETURNING *",
                params![
                    new.project_id.map(|id| id.to_string()),
                    kind,
                    new.author,
                    new.text,
                    new.task,
                    refs,
                    timestamp_to_sql(&current),
                ],
                board_entry,
            )
            .map_err(sql_error)
        })
        .await
    }

    async fn read_board(
        &self,
        project_id: Option<Id>,
        after: i64,
        limit: u32,
    ) -> Result<BoardPage> {
        let limit = limit.clamp(1, MAX_BOARD_PAGE);
        self.db
            .read(move |conn| {
                read_board_page(
                    conn,
                    "SELECT * FROM board_entries WHERE project_id IS ?1 AND seq > ?2
                     ORDER BY seq LIMIT ?3",
                    params![project_id.map(|id| id.to_string()), after, limit + 1],
                    after,
                    limit,
                )
            })
            .await
    }

    async fn list_all_claims(&self) -> Result<Vec<Claim>> {
        self.db
            .read(|conn| {
                let current = timestamp_to_sql(&now());
                let mut statement = conn
                    .prepare(
                        "SELECT id, project_id, scope, holder, note, created_at, expires_at
                         FROM claims WHERE expires_at > ?1 ORDER BY created_at, id",
                    )
                    .map_err(sql_error)?;
                statement
                    .query_map([current], claim_row)
                    .map_err(sql_error)?
                    .collect::<rusqlite::Result<_>>()
                    .map_err(sql_error)
            })
            .await
    }

    async fn read_board_all(&self, after: i64, limit: u32) -> Result<BoardPage> {
        let limit = limit.clamp(1, MAX_BOARD_PAGE);
        self.db
            .read(move |conn| {
                read_board_page(
                    conn,
                    "SELECT * FROM board_entries WHERE seq > ?1 ORDER BY seq LIMIT ?2",
                    params![after, limit + 1],
                    after,
                    limit,
                )
            })
            .await
    }

    async fn read_board_latest(&self, filter: BoardFilter, limit: u32) -> Result<BoardPage> {
        let limit = limit.clamp(1, MAX_BOARD_PAGE);
        self.db
            .read(move |conn| {
                let mut statement = conn
                    .prepare(match filter {
                        BoardFilter::All => {
                            "SELECT * FROM board_entries ORDER BY seq DESC LIMIT ?1"
                        }
                        BoardFilter::Project(_) => {
                            "SELECT * FROM board_entries WHERE project_id IS ?2
                             ORDER BY seq DESC LIMIT ?1"
                        }
                    })
                    .map_err(sql_error)?;
                let rows = match filter {
                    BoardFilter::All => statement.query_map([limit], board_entry),
                    BoardFilter::Project(project) => statement.query_map(
                        params![limit, project.map(|id| id.to_string())],
                        board_entry,
                    ),
                }
                .map_err(sql_error)?;
                let mut entries = rows
                    .collect::<rusqlite::Result<Vec<_>>>()
                    .map_err(sql_error)?;
                let next_cursor = entries.first().map_or(0, |entry| entry.seq);
                entries.reverse();
                Ok(BoardPage {
                    entries,
                    next_cursor,
                    more: false,
                })
            })
            .await
    }

    async fn force_release_claim(&self, id: Id) -> Result<bool> {
        self.write_coordination(move |tx, current| {
            let removed = tx
                .execute(
                    "DELETE FROM claims WHERE id = ?1 AND expires_at > ?2",
                    params![id.to_string(), timestamp_to_sql(&current)],
                )
                .map_err(sql_error)?;
            Ok(removed == 1)
        })
        .await
    }
}

fn claim_expiry(current: Timestamp, ttl_secs: u32) -> String {
    let ttl = TimeDelta::seconds(i64::from(ttl_secs.clamp(1, MAX_CLAIM_TTL_SECS)));
    timestamp_to_sql(&(current + ttl))
}

fn active_claims(conn: &Connection, project_id: Option<&str>, current: &str) -> Result<Vec<Claim>> {
    let mut statement = conn
        .prepare(
            "SELECT id, project_id, scope, holder, note, created_at, expires_at
             FROM claims WHERE project_id IS ?1 AND expires_at > ?2 ORDER BY created_at, id",
        )
        .map_err(sql_error)?;
    statement
        .query_map(params![project_id, current], claim_row)
        .map_err(sql_error)?
        .collect::<rusqlite::Result<_>>()
        .map_err(sql_error)
}

fn claim_row(row: &Row<'_>) -> rusqlite::Result<Claim> {
    let raw: String = row.get("scope")?;
    // Scopes are supplied in canonical form. Preserve the value exactly on read.
    let scope = match raw.split_once(':') {
        Some(("task", name)) => ClaimScope::Task(name.to_owned()),
        Some(("path", path)) => ClaimScope::Path(path.to_owned()),
        _ => {
            return Err(conversion(
                row,
                "scope",
                CobaltError::Integrity("invalid stored claim scope".into()),
            ));
        }
    };
    Ok(Claim {
        id: id(row, "id")?,
        project_id: optional_id(row, "project_id")?,
        scope,
        holder: row.get("holder")?,
        note: row.get("note")?,
        created_at: timestamp(row, "created_at")?,
        expires_at: timestamp(row, "expires_at")?,
        token: None,
    })
}

fn claim_with_token(row: &Row<'_>) -> rusqlite::Result<Claim> {
    let mut claim = claim_row(row)?;
    claim.token = Some(id(row, "token")?);
    Ok(claim)
}

fn read_board_page(
    conn: &Connection,
    sql: &str,
    params: impl Params,
    after: i64,
    limit: u32,
) -> Result<BoardPage> {
    let mut statement = conn.prepare(sql).map_err(sql_error)?;
    let mut entries = statement
        .query_map(params, board_entry)
        .map_err(sql_error)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(sql_error)?;
    let more = entries.len() > limit as usize;
    entries.truncate(limit as usize);
    let next_cursor = entries.last().map_or(after, |entry| entry.seq);
    Ok(BoardPage {
        entries,
        next_cursor,
        more,
    })
}

fn board_entry(row: &Row<'_>) -> rusqlite::Result<BoardEntry> {
    let kind = row.get::<_, String>("kind")?;
    let refs = row.get::<_, String>("refs")?;
    Ok(BoardEntry {
        seq: row.get("seq")?,
        project_id: optional_id(row, "project_id")?,
        kind: serde_json::from_value(serde_json::Value::String(kind))
            .map_err(|error| conversion(row, "kind", error.into()))?,
        author: row.get("author")?,
        text: row.get("text")?,
        task: row.get("task")?,
        refs: serde_json::from_str(&refs).map_err(|error| conversion(row, "refs", error.into()))?,
        created_at: timestamp(row, "created_at")?,
    })
}
