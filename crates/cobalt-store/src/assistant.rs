//! Assistant persistence on the shared SQLite writer and maintenance gate.

use std::collections::BTreeMap;

use cobalt_core::assistant::*;
use cobalt_core::error::{CobaltError, Result};
use cobalt_core::ids::{Id, new_id, timestamp_to_sql};
use rusqlite::{Connection, OptionalExtension, Row, params};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::Value;

use crate::SqliteStore;
use crate::db::sql_error;
use crate::repositories::{id, optional_id, stamp, timestamp};

mod actions;
mod citations;
mod reads;

pub use citations::{document_title, memory_title};
pub use reads::*;

#[derive(Clone)]
pub enum AssistantCredential {
    Keyring(Id),
    Vault { ciphertext: Vec<u8>, nonce: Vec<u8> },
}

fn json<T: DeserializeOwned>(row: &Row<'_>, column: &str) -> rusqlite::Result<T> {
    serde_json::from_str(&row.get::<_, String>(column)?).map_err(|e| {
        rusqlite::Error::FromSqlConversionFailure(0, rusqlite::types::Type::Text, Box::new(e))
    })
}

fn atom<T: DeserializeOwned>(row: &Row<'_>, column: &str) -> rusqlite::Result<T> {
    let value = row.get::<_, String>(column)?;
    serde_json::from_value(serde_json::Value::String(value)).map_err(|e| {
        rusqlite::Error::FromSqlConversionFailure(0, rusqlite::types::Type::Text, Box::new(e))
    })
}

fn name(value: impl Serialize) -> Result<String> {
    serde_json::to_value(value)?
        .as_str()
        .map(str::to_owned)
        .ok_or_else(|| CobaltError::Internal("expected assistant enum string".into()))
}

fn provider(row: &Row<'_>) -> rusqlite::Result<(AssistantProvider, bool)> {
    Ok((
        AssistantProvider {
            id: id(row, "id")?,
            config: json(row, "config")?,
            has_key: row.get("has_key")?,
        },
        row.get("is_active")?,
    ))
}

fn conversation(row: &Row<'_>) -> rusqlite::Result<AssistantConversation> {
    Ok(AssistantConversation {
        id: id(row, "id")?,
        title: row.get("title")?,
        project_id: optional_id(row, "project_id")?,
        created_at: timestamp(row, "created_at")?,
        updated_at: timestamp(row, "updated_at")?,
    })
}

fn message(row: &Row<'_>) -> rusqlite::Result<AssistantMessage> {
    let error = row
        .get::<_, Option<String>>("error")?
        .map(|text| serde_json::from_str(&text))
        .transpose()
        .map_err(|e| {
            rusqlite::Error::FromSqlConversionFailure(0, rusqlite::types::Type::Text, Box::new(e))
        })?;
    Ok(AssistantMessage {
        id: id(row, "id")?,
        conversation_id: id(row, "conversation_id")?,
        provider_id: optional_id(row, "provider_id")?,
        role: atom(row, "role")?,
        content: row.get("content")?,
        status: atom(row, "status")?,
        citations: json(row, "citations")?,
        sent_memory_ids: json(row, "sent_memory_ids")?,
        sent_board_items: row.get("sent_board_items")?,
        error,
        created_at: timestamp(row, "created_at")?,
    })
}

fn backfill_citation_titles(
    conn: &Connection,
    message: &mut AssistantMessage,
    raw: &str,
) -> Result<()> {
    if message
        .citations
        .iter()
        .all(|c| c.title != "Memory" && !c.title.trim().is_empty())
    {
        return Ok(());
    }
    let mut stored: Vec<Value> = serde_json::from_str(raw)?;
    let mut changed = false;
    for (citation, entry) in message.citations.iter_mut().zip(&mut stored) {
        if citation.title != "Memory" && !citation.title.trim().is_empty() {
            continue;
        }
        let source: Option<(String, Option<String>)> = conn
            .query_row(
                "SELECT m.content, d.file_path FROM memories m
                 LEFT JOIN source_documents d ON d.id = m.source_doc_id
                 WHERE m.id = ?1 AND m.is_encrypted = 0",
                [citation.memory_id.to_string()],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()
            .map_err(sql_error)?;
        let clean_title = |text: &str| memory_title(&cobalt_core::scrubber::scrub(text).text);
        let title = source
            .map(|(content, path)| {
                path.and_then(|path| document_title(&cobalt_core::scrubber::scrub(&path).text))
                    .unwrap_or_else(|| clean_title(&content))
            })
            .filter(|title| title != "Memory")
            .unwrap_or_else(|| clean_title(&citation.excerpt));
        if entry.get("title").and_then(Value::as_str) != Some(title.as_str()) {
            entry["title"] = Value::String(title.clone());
            changed = true;
        }
        citation.title = title;
    }
    if changed {
        conn.execute(
            "UPDATE assistant_messages SET citations = ?2 WHERE id = ?1",
            params![message.id.to_string(), serde_json::to_string(&stored)?],
        )
        .map_err(sql_error)?;
    }
    Ok(())
}

fn required_conversation(conn: &Connection, id: Id) -> Result<AssistantConversation> {
    conn.query_row(
        "SELECT * FROM assistant_conversations WHERE id = ?1",
        [id.to_string()],
        conversation,
    )
    .optional()
    .map_err(sql_error)?
    .ok_or_else(|| CobaltError::NotFound(format!("assistant conversation {id}")))
}

fn changed(rows: usize, what: &str) -> Result<()> {
    if rows == 0 {
        return Err(CobaltError::NotFound(what.into()));
    }
    Ok(())
}

const PROVIDERS: &str = "SELECT id, config, is_active,
    (credential_id IS NOT NULL OR ciphertext IS NOT NULL) AS has_key
    FROM assistant_providers";

fn credential(conn: &Connection, id: Id) -> Result<Option<AssistantCredential>> {
    conn.query_row(
        "SELECT credential_id, ciphertext, nonce FROM assistant_providers WHERE id = ?1",
        [id.to_string()],
        |row| {
            if let Some(id) = optional_id(row, "credential_id")? {
                return Ok(Some(AssistantCredential::Keyring(id)));
            }
            if let Some(ciphertext) = row.get("ciphertext")? {
                return Ok(Some(AssistantCredential::Vault {
                    ciphertext,
                    nonce: row.get("nonce")?,
                }));
            }
            Ok(None)
        },
    )
    .optional()
    .map_err(sql_error)?
    .ok_or_else(|| CobaltError::NotFound(format!("assistant provider {id}")))
}

impl SqliteStore {
    pub async fn assistant_list_providers(&self) -> Result<AssistantProviders> {
        self.db
            .read(|conn| {
                let mut stmt = conn
                    .prepare(&format!("{PROVIDERS} ORDER BY id"))
                    .map_err(sql_error)?;
                let mut providers = Vec::new();
                let mut active_provider_id = None;
                for row in stmt.query_map([], provider).map_err(sql_error)? {
                    let (provider, active) = row.map_err(sql_error)?;
                    if active {
                        active_provider_id = Some(provider.id);
                    }
                    providers.push(provider);
                }
                Ok(AssistantProviders {
                    providers,
                    active_provider_id,
                })
            })
            .await
    }

    pub async fn assistant_provider(
        &self,
        requested: Option<Id>,
    ) -> Result<(AssistantProvider, Option<AssistantCredential>)> {
        self.db
            .read(move |conn| {
                let tx = conn.unchecked_transaction().map_err(sql_error)?;
                let (provider, _) = tx
                    .query_row(
                        &format!("{PROVIDERS} WHERE (?1 IS NULL AND is_active = 1) OR id = ?1"),
                        [requested.map(|id| id.to_string())],
                        provider,
                    )
                    .optional()
                    .map_err(sql_error)?
                    .ok_or_else(|| CobaltError::NotFound("assistant provider selection".into()))?;
                let credential = credential(&tx, provider.id)?;
                Ok((provider, credential))
            })
            .await
    }

    pub async fn assistant_save_provider(
        &self,
        requested: Option<Id>,
        config: ProviderConfig,
        activate: bool,
    ) -> Result<(AssistantProvider, Option<AssistantCredential>)> {
        self.db
            .write(move |conn| {
                let tx = conn.transaction().map_err(sql_error)?;
                let id = requested.unwrap_or_else(new_id);
                let mut detached = None;
                if requested.is_some() {
                    let (existing, _) = tx
                        .query_row(
                            &format!("{PROVIDERS} WHERE id = ?1"),
                            [id.to_string()],
                            provider,
                        )
                        .optional()
                        .map_err(sql_error)?
                        .ok_or_else(|| CobaltError::NotFound(format!("assistant provider {id}")))?;
                    let reset = existing.config.kind != config.kind
                        || existing.config.base_url != config.base_url;
                    if reset {
                        detached = credential(&tx, id)?;
                    }
                    tx.execute(
                        "UPDATE assistant_providers SET config = ?2,
                     credential_id = CASE WHEN ?3 THEN NULL ELSE credential_id END,
                     ciphertext = CASE WHEN ?3 THEN NULL ELSE ciphertext END,
                     nonce = CASE WHEN ?3 THEN NULL ELSE nonce END WHERE id = ?1",
                        params![id.to_string(), serde_json::to_string(&config)?, reset],
                    )
                    .map_err(sql_error)?;
                } else {
                    tx.execute(
                        "INSERT INTO assistant_providers(id, config) VALUES (?1, ?2)",
                        params![id.to_string(), serde_json::to_string(&config)?],
                    )
                    .map_err(sql_error)?;
                }
                let is_first = requested.is_none()
                    && tx
                        .query_row("SELECT count(*) = 1 FROM assistant_providers", [], |row| {
                            row.get::<_, bool>(0)
                        })
                        .map_err(sql_error)?;
                if activate || is_first {
                    tx.execute(
                        "UPDATE assistant_providers SET is_active = 0 WHERE is_active = 1",
                        [],
                    )
                    .map_err(sql_error)?;
                    tx.execute(
                        "UPDATE assistant_providers SET is_active = 1 WHERE id = ?1",
                        [id.to_string()],
                    )
                    .map_err(sql_error)?;
                }
                let has_key = credential(&tx, id)?.is_some();
                tx.commit().map_err(sql_error)?;
                Ok((
                    AssistantProvider {
                        id,
                        config,
                        has_key,
                    },
                    detached,
                ))
            })
            .await
    }

    pub async fn assistant_delete_provider(&self, id: Id) -> Result<Option<AssistantCredential>> {
        self.db
            .write(move |conn| {
                let tx = conn.transaction().map_err(sql_error)?;
                let credential = credential(&tx, id)?;
                tx.execute(
                    "DELETE FROM assistant_providers WHERE id = ?1",
                    [id.to_string()],
                )
                .map_err(sql_error)?;
                tx.commit().map_err(sql_error)?;
                Ok(credential)
            })
            .await
    }

    pub async fn assistant_set_credential(
        &self,
        id: Id,
        value: Option<AssistantCredential>,
    ) -> Result<Option<AssistantCredential>> {
        self.db.write(move |conn| {
            let tx = conn.transaction().map_err(sql_error)?;
            let previous = credential(&tx, id)?;
            let (keyring, ciphertext, nonce) = match value {
                Some(AssistantCredential::Keyring(key)) => (Some(key.to_string()), None, None),
                Some(AssistantCredential::Vault { ciphertext, nonce }) => (None, Some(ciphertext), Some(nonce)),
                None => (None, None, None),
            };
            tx.execute("UPDATE assistant_providers SET credential_id = ?2, ciphertext = ?3, nonce = ?4 WHERE id = ?1",
                params![id.to_string(), keyring, ciphertext, nonce]).map_err(sql_error)?;
            tx.commit().map_err(sql_error)?;
            Ok(previous)
        }).await
    }

    pub async fn assistant_list_conversations(&self) -> Result<Vec<AssistantConversation>> {
        self.db
            .read(|conn| {
                let mut stmt = conn
                    .prepare(
                        "SELECT * FROM assistant_conversations ORDER BY updated_at DESC, id DESC",
                    )
                    .map_err(sql_error)?;
                stmt.query_map([], conversation)
                    .map_err(sql_error)?
                    .collect::<rusqlite::Result<_>>()
                    .map_err(sql_error)
            })
            .await
    }

    pub async fn assistant_get_conversation(&self, id: Id) -> Result<AssistantHistory> {
        self.db
            .write(move |conn| {
                let tx = conn.transaction().map_err(sql_error)?;
                let conversation = required_conversation(&tx, id)?;
                let rows = {
                    let mut stmt = tx
                        .prepare(
                            "SELECT * FROM assistant_messages WHERE conversation_id = ?1 ORDER BY id",
                        )
                        .map_err(sql_error)?;
                    stmt.query_map([id.to_string()], |row| {
                        Ok((message(row)?, row.get::<_, String>("citations")?))
                    })
                    .map_err(sql_error)?
                    .collect::<rusqlite::Result<Vec<_>>>()
                    .map_err(sql_error)?
                };
                let mut messages = Vec::with_capacity(rows.len());
                for (mut message, raw) in rows {
                    backfill_citation_titles(&tx, &mut message, &raw)?;
                    messages.push(message);
                }
                let actions = actions::list(&tx, id)?;
                tx.commit().map_err(sql_error)?;
                Ok(AssistantHistory {
                    conversation,
                    messages,
                    actions,
                })
            })
            .await
    }

    pub async fn assistant_rename_conversation(
        &self,
        id: Id,
        title: String,
    ) -> Result<AssistantConversation> {
        self.db.write(move |conn| {
            changed(conn.execute("UPDATE assistant_conversations SET title = ?2, updated_at = ?3 WHERE id = ?1",
                params![id.to_string(), title, stamp()]).map_err(sql_error)?, "assistant conversation")?;
            required_conversation(conn, id)
        }).await
    }

    pub async fn assistant_delete_conversation(&self, id: Id) -> Result<()> {
        self.db
            .write(move |conn| {
                changed(
                    conn.execute(
                        "DELETE FROM assistant_conversations WHERE id = ?1",
                        [id.to_string()],
                    )
                    .map_err(sql_error)?,
                    "assistant conversation",
                )
            })
            .await
    }

    pub async fn assistant_begin_turn(
        &self,
        id: Id,
        new: bool,
        project_id: Option<Id>,
        content: String,
        provider_id: Id,
    ) -> Result<AssistantMessage> {
        self.db.write(move |conn| {
            let tx = conn.transaction().map_err(sql_error)?;
            let time = stamp();
            if new {
                let title: String = content.trim().chars().take(80).collect();
                tx.execute(
                    "INSERT INTO assistant_conversations(id, title, project_id, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?4)",
                    params![id.to_string(), title, project_id.map(|id| id.to_string()), time],
                ).map_err(sql_error)?;
            } else {
                required_conversation(&tx, id)?;
                tx.execute("UPDATE assistant_conversations SET updated_at = ?2 WHERE id = ?1", params![id.to_string(), time]).map_err(sql_error)?;
            }
            tx.execute(
                "INSERT INTO assistant_messages(id, conversation_id, role, content, status, created_at, sent_board_items)
                    VALUES (?1, ?2, 'user', ?3, 'done', ?4, 0)",
                params![new_id().to_string(), id.to_string(), content, time],
            ).map_err(sql_error)?;
            let result = tx.query_row(
                "INSERT INTO assistant_messages(id, conversation_id, provider_id, role, content, status, created_at, sent_board_items)
                    VALUES (?1, ?2, ?3, 'assistant', '', 'streaming', ?4, 0) RETURNING *",
                params![new_id().to_string(), id.to_string(), provider_id.to_string(), time], message,
            ).map_err(sql_error)?;
            tx.commit().map_err(sql_error)?;
            Ok(result)
        }).await
    }

    pub async fn assistant_gemini_history(
        &self,
        conversation_id: Id,
        provider_id: Id,
        endpoint: String,
        limit: u32,
    ) -> Result<BTreeMap<Id, Vec<Value>>> {
        self.db
            .read(move |conn| {
                let mut stmt = conn
                    .prepare(
                        "SELECT m.id, h.contents FROM assistant_gemini_history h
                 JOIN assistant_messages m ON m.id = h.message_id
                 WHERE m.conversation_id = ?1 AND m.provider_id = ?2 AND h.endpoint = ?3
                   AND m.status = 'done'
                 ORDER BY m.id DESC LIMIT ?4",
                    )
                    .map_err(sql_error)?;
                stmt.query_map(
                    params![
                        conversation_id.to_string(),
                        provider_id.to_string(),
                        endpoint,
                        limit
                    ],
                    |row| Ok((id(row, "id")?, json(row, "contents")?)),
                )
                .map_err(sql_error)?
                .collect::<rusqlite::Result<_>>()
                .map_err(sql_error)
            })
            .await
    }

    pub async fn assistant_update_message(&self, message: AssistantMessage) -> Result<()> {
        self.assistant_update_message_with_history(message, None)
            .await
    }

    pub async fn assistant_update_message_with_history(
        &self,
        message: AssistantMessage,
        history: Option<(String, Vec<Value>)>,
    ) -> Result<()> {
        self.db.write(move |conn| {
            let tx = conn.transaction().map_err(sql_error)?;
            let id = message.id.to_string();
            changed(tx.execute(
                "UPDATE assistant_messages SET content = ?2, status = ?3, citations = ?4,
                     sent_memory_ids = ?5, sent_board_items = ?6, error = ?7
                 WHERE id = ?1 AND status = 'streaming'",
                params![id, message.content, name(message.status)?,
                    serde_json::to_string(&message.citations)?, serde_json::to_string(&message.sent_memory_ids)?,
                    message.sent_board_items, message.error.as_ref().map(serde_json::to_string).transpose()?],
            ).map_err(sql_error)?, "streaming assistant message")?;
            if let Some((endpoint, contents)) = history {
                tx.execute(
                    "INSERT INTO assistant_gemini_history (message_id, endpoint, contents) VALUES (?1, ?2, ?3)",
                    params![id, endpoint, serde_json::to_string(&contents)?],
                ).map_err(sql_error)?;
            }
            tx.commit().map_err(sql_error)
        }).await
    }

    pub async fn assistant_interrupt_streams(&self) -> Result<()> {
        self.db.write(|conn| {
            conn.execute(
                "UPDATE assistant_messages SET status = 'cancelled', error = ?1 WHERE status = 'streaming'",
                [serde_json::to_string(&CobaltError::Cancelled.payload())?],
            ).map_err(sql_error)?;
            Ok(())
        }).await
    }

    pub async fn assistant_stats(
        &self,
        filter: AssistantStatsFilter,
    ) -> Result<Vec<AssistantCount>> {
        self.db.read(move |conn| {
            let mut stmt = conn.prepare(
                "SELECT project_id, substr(created_at, 1, 7) AS period, category, count(*) AS total
                 FROM memories WHERE branch_id = (SELECT id FROM branches WHERE is_active = 1)
                 AND status = 'active' AND is_encrypted = 0
                 AND (?1 IS NULL OR project_id = ?1) AND (?2 IS NULL OR created_at >= ?2)
                 AND (?3 IS NULL OR created_at < ?3) AND (?4 IS NULL OR category = ?4)
                 GROUP BY project_id, period, category ORDER BY period DESC, project_id, category LIMIT 501",
            ).map_err(sql_error)?;
            let rows = stmt.query_map(params![
                filter.project_id.map(|id| id.to_string()),
                filter.from.as_ref().map(timestamp_to_sql), filter.to.as_ref().map(timestamp_to_sql),
                filter.category.map(|category| category.as_str()),
            ], |row| Ok(AssistantCount {
                project_id: optional_id(row, "project_id")?, period: row.get("period")?,
                category: atom(row, "category")?, count: row.get::<_, i64>("total")? as u64,
            })).map_err(sql_error)?.collect::<rusqlite::Result<Vec<_>>>().map_err(sql_error)?;
            if rows.len() > 500 {
                return Err(CobaltError::InvalidInput("select a narrower stats period".into()));
            }
            Ok(rows)
        }).await
    }
}
