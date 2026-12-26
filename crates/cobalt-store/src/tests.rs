use std::process::Command;
use std::sync::Arc;

use async_trait::async_trait;
use cobalt_core::assistant::AssistantMessageStatus;
use cobalt_core::catalog::Catalog;
use cobalt_core::config::{AppSettings, RrfWeights};
use cobalt_core::engine::{EmbeddingModelSpec, MODEL_MULTILINGUAL_E5_SMALL};
use cobalt_core::enums::{FileAvailability, HardwareTier, MemoryCategory, TokenEncoding};
use cobalt_core::error::{CobaltError, Result};
use cobalt_core::ids::{MAIN_BRANCH_ID, new_id};
use cobalt_core::model::{
    GraphQuery, NewHandoff, NewMemory, NewProject, NewSourceDocument, ProjectPatch,
    UpdateMemoryRequest,
};
use cobalt_core::paths::COBALT_HOME_ENV;
use cobalt_core::search::{ProjectScope, SearchFilter, SearchRequest, VectorFilter, VectorRecord};
use cobalt_core::traits::{
    ConfigRepository, Embedder, HandoffRepository, MemoryRepository, ProjectRepository,
    SearchService, SnapshotRepository, SourceDocumentRepository, VectorStore,
};
use cobalt_embeddings::{TiktokenCounter, default_model_spec};
use rusqlite::params;
use sha2::{Digest, Sha256};

use super::*;

struct DeterministicEmbedderMock(EmbeddingModelSpec);

impl DeterministicEmbedderMock {
    fn new() -> Self {
        let mut spec = default_model_spec(HardwareTier::Eco);
        spec.id = "phase-one-test".into();
        spec.dimensions = 3;
        Self(spec)
    }

    fn embedding(text: &str) -> Vec<f32> {
        if text == "bad embedding" {
            vec![0.0; 3]
        } else if text == "alpha other" {
            vec![0.8, 0.0, 0.6]
        } else if text.contains("alpha") {
            vec![1.0, 0.0, 0.0]
        } else if text.contains("beta") {
            vec![0.0, 1.0, 0.0]
        } else {
            vec![0.0, 0.0, 1.0]
        }
    }
}

#[async_trait]
impl Embedder for DeterministicEmbedderMock {
    fn spec(&self) -> &EmbeddingModelSpec {
        &self.0
    }

    async fn embed_documents(&self, texts: &[String]) -> Result<Vec<Vec<f32>>> {
        Ok(texts.iter().map(|text| Self::embedding(text)).collect())
    }

    async fn embed_query(&self, text: &str) -> Result<Vec<f32>> {
        Ok(Self::embedding(text))
    }
}

async fn sqlite_store(directory: &tempfile::TempDir) -> SqliteStore {
    SqliteStore::open_at(directory.path().join("cobalt.db"))
        .await
        .unwrap()
        .with_sqlite_vec(
            Arc::new(DeterministicEmbedderMock::new()),
            Arc::new(TiktokenCounter::new(TokenEncoding::Cl100kBase)),
        )
        .await
        .unwrap()
}

fn e5_small_model_spec() -> EmbeddingModelSpec {
    Catalog::builtin()
        .unwrap()
        .model(MODEL_MULTILINGUAL_E5_SMALL)
        .unwrap()
        .spec
        .clone()
}

fn new_memory(content: &str) -> NewMemory {
    NewMemory {
        content: content.into(),
        category: MemoryCategory::Note,
        project_id: None,
        branch_id: None,
        source_doc_id: None,
        source_type: None,
        confidence: None,
        is_core_pin: false,
        is_reusable: false,
        reusable_snippet: None,
        source_client: None,
    }
}

fn search_request(query: &str) -> SearchRequest {
    SearchRequest {
        query: query.into(),
        scope: ProjectScope::Global,
        branch_id: None,
        top_k: None,
        include_archived: false,
        filter: SearchFilter::default(),
        rrf_override: None,
        record_hits: false,
        expand_graph: false,
    }
}

#[tokio::test]
async fn conversation_read_backfills_and_persists_clean_citation_titles() {
    let directory = tempfile::tempdir().unwrap();
    let store = sqlite_store(&directory).await;
    let doc = store
        .upsert_source_document(NewSourceDocument {
            project_id: None,
            file_path: r"C:\library\estudio\Notas.md".into(),
            is_dir: false,
            source_type: None,
            file_hash: None,
            total_tokens: 10,
            is_watched: false,
        })
        .await
        .unwrap();
    let chunk = store
        .insert_document_chunk(NewMemory {
            source_doc_id: Some(doc.id),
            ..new_memory("Contenido del documento")
        })
        .await
        .unwrap()
        .memory;
    let conversation = new_id();
    let message = new_id();
    let missing_memory = new_id();
    let legacy = serde_json::json!([
        { "memory_id": chunk.id, "excerpt": "Contenido" },
        { "memory_id": missing_memory, "excerpt": "```rust\ncode\n```\n## **Práctica rápida**", "title": "Memory" },
        { "memory_id": chunk.id, "excerpt": "Contenido", "title": "Título existente" }
    ]);
    store.db.write(move |conn| {
        let time = crate::repositories::stamp();
        conn.execute(
            "INSERT INTO assistant_conversations VALUES (?1, 'Test', NULL, ?2, ?2)",
            params![conversation.to_string(), time],
        ).map_err(crate::db::sql_error)?;
        conn.execute(
            "INSERT INTO assistant_messages (id, conversation_id, role, content, status, citations, created_at)
             VALUES (?1, ?2, 'assistant', 'Answer', 'done', ?3, ?4)",
            params![message.to_string(), conversation.to_string(), legacy.to_string(), time],
        ).map_err(crate::db::sql_error)?;
        Ok(())
    }).await.unwrap();

    let history = store
        .assistant_get_conversation(conversation)
        .await
        .unwrap();
    let expected = ["Notas.md · estudio", "Práctica rápida", "Título existente"];
    assert_eq!(
        history.messages[0]
            .citations
            .iter()
            .map(|c| c.title.as_str())
            .collect::<Vec<_>>(),
        expected,
    );
    let persisted: String = store
        .db
        .read(move |conn| {
            conn.query_row(
                "SELECT citations FROM assistant_messages WHERE id = ?1",
                [message.to_string()],
                |row| row.get(0),
            )
            .map_err(crate::db::sql_error)
        })
        .await
        .unwrap();
    let persisted: serde_json::Value = serde_json::from_str(&persisted).unwrap();
    for (entry, title) in persisted.as_array().unwrap().iter().zip(expected) {
        assert_eq!(entry["title"], title);
    }
}

#[tokio::test]
async fn list_project_notes_filters_scope_sources_and_status_and_respects_limit() {
    let directory = tempfile::tempdir().unwrap();
    let store = sqlite_store(&directory).await;
    let project = store
        .create_project(NewProject {
            name: "Notes project".into(),
            root_path: None,
            color_hex: None,
        })
        .await
        .unwrap();
    let other_project = store
        .create_project(NewProject {
            name: "Other notes project".into(),
            root_path: None,
            color_hex: None,
        })
        .await
        .unwrap();

    let document = store
        .upsert_source_document(NewSourceDocument {
            project_id: Some(project.id),
            file_path: "project-notes.md".into(),
            is_dir: false,
            source_type: None,
            file_hash: None,
            total_tokens: 10,
            is_watched: false,
        })
        .await
        .unwrap();
    let older_id = new_id();
    let newer_id = new_id();
    let global_id = new_id();
    let other_project_id = new_id();
    let preference_id = new_id();
    let archived_id = new_id();
    let encrypted_id = new_id();
    let file_chunk_id = new_id();
    let linked_decision_id = new_id();
    let rows = [
        (
            older_id,
            Some(project.id),
            None,
            "note",
            "active",
            false,
            "Older note",
            "2026-01-01T00:00:00Z",
            None,
        ),
        (
            newer_id,
            Some(project.id),
            None,
            "decision",
            "active",
            false,
            "Newer decision",
            "2026-01-02T00:00:00Z",
            None,
        ),
        (
            global_id,
            None,
            None,
            "note",
            "active",
            false,
            "Global note",
            "2026-01-03T00:00:00Z",
            None,
        ),
        (
            other_project_id,
            Some(other_project.id),
            None,
            "note",
            "active",
            false,
            "Other project note",
            "2026-01-04T00:00:00Z",
            None,
        ),
        (
            preference_id,
            Some(project.id),
            None,
            "preference",
            "active",
            false,
            "Project preference",
            "2026-01-05T00:00:00Z",
            None,
        ),
        (
            archived_id,
            Some(project.id),
            None,
            "note",
            "archived",
            false,
            "Archived note",
            "2026-01-06T00:00:00Z",
            None,
        ),
        (
            encrypted_id,
            Some(project.id),
            None,
            "decision",
            "active",
            true,
            "",
            "2026-01-07T00:00:00Z",
            None,
        ),
        (
            file_chunk_id,
            Some(project.id),
            Some(document.id),
            "note",
            "active",
            false,
            "File chunk",
            "2026-01-08T00:00:00Z",
            Some("cobalt-ingest"),
        ),
        (
            linked_decision_id,
            Some(project.id),
            Some(document.id),
            "decision",
            "active",
            false,
            "AI decision linked to file",
            "2026-01-09T00:00:00Z",
            Some("claude-code"),
        ),
    ];
    store
        .db
        .write(move |conn| {
            for (
                id,
                project_id,
                source_doc_id,
                category,
                status,
                is_encrypted,
                content,
                updated_at,
                source_client,
            ) in rows
            {
                conn.execute(
                    "INSERT INTO memories (id, branch_id, project_id, source_doc_id, content,
                         content_hash, source_type, category, status, confidence, is_encrypted,
                         ciphertext, nonce, chunk_tokens, created_at, updated_at, source_client)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'note', ?7, ?8, 1.0, ?9,
                         CASE WHEN ?9 = 1 THEN X'01' END, CASE WHEN ?9 = 1 THEN X'02' END,
                         0, '2026-01-01T00:00:00Z', ?10, ?11)",
                    params![
                        id.to_string(),
                        MAIN_BRANCH_ID.to_string(),
                        project_id.map(|project_id| project_id.to_string()),
                        source_doc_id.map(|source_doc_id| source_doc_id.to_string()),
                        content,
                        format!("hash-{id}"),
                        category,
                        status,
                        is_encrypted,
                        updated_at,
                        source_client,
                    ],
                )
                .map_err(crate::db::sql_error)?;
            }
            Ok(())
        })
        .await
        .unwrap();

    let notes = store.list_project_notes(project.id, 10).await.unwrap();
    assert_eq!(
        notes.iter().map(|memory| memory.id).collect::<Vec<_>>(),
        [linked_decision_id, newer_id, older_id]
    );
    assert_eq!(
        store
            .list_project_notes(project.id, 1)
            .await
            .unwrap()
            .iter()
            .map(|memory| memory.id)
            .collect::<Vec<_>>(),
        [linked_decision_id]
    );
    assert_eq!(
        store.list_project_notes(project.id, 0).await.unwrap().len(),
        1
    );
    assert_eq!(
        store
            .list_project_notes(project.id, 500)
            .await
            .unwrap()
            .len(),
        3
    );
}

#[tokio::test]
async fn v9_database_and_snapshot_migrate_without_losing_assistant_messages() {
    fn downgrade(conn: &rusqlite::Connection) {
        conn.execute_batch(
            "ALTER TABLE assistant_messages DROP COLUMN sent_board_items;
             ALTER TABLE memories DROP COLUMN source_hash;
             ALTER TABLE handoffs DROP COLUMN is_auto;
             PRAGMA user_version = 9;",
        )
        .unwrap();
    }

    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("cobalt.db");
    let store = SqliteStore::open_at(path.clone()).await.unwrap();
    let conversation = new_id();
    let provider = new_id();
    for (is_new, prompt) in [(true, "First question"), (false, "Second question")] {
        let mut message = store
            .assistant_begin_turn(conversation, is_new, None, prompt.into(), provider)
            .await
            .unwrap();
        message.content = format!("Answer to: {prompt}");
        message.status = AssistantMessageStatus::Done;
        message.sent_memory_ids = vec![new_id()];
        store.assistant_update_message(message).await.unwrap();
    }
    let history = store
        .assistant_get_conversation(conversation)
        .await
        .unwrap();
    assert_eq!(history.messages.len(), 4);
    assert!(
        history
            .messages
            .iter()
            .all(|message| message.sent_board_items == 0)
    );
    let expected = serde_json::to_value(history.messages).unwrap();

    let snapshot = store.create_snapshot("Schema v9").await.unwrap();
    crate::snapshots::edit_snapshot_for_tests(&snapshot.file_path, downgrade);
    store
        .db
        .write(|conn| {
            downgrade(conn);
            Ok(())
        })
        .await
        .unwrap();
    drop(store);

    let store = SqliteStore::open_at(path).await.unwrap();
    for restore in [false, true] {
        if restore {
            store
                .assistant_delete_conversation(conversation)
                .await
                .unwrap();
            store.restore_snapshot(snapshot.id).await.unwrap();
        }
        let version = store
            .db
            .read(|conn| {
                conn.pragma_query_value(None, "user_version", |row| row.get::<_, u32>(0))
                    .map_err(crate::db::sql_error)
            })
            .await
            .unwrap();
        assert_eq!(version, SCHEMA_VERSION);
        let history = store
            .assistant_get_conversation(conversation)
            .await
            .unwrap();
        assert_eq!(serde_json::to_value(history.messages).unwrap(), expected);
    }
}

#[tokio::test]
async fn assistant_update_message_round_trips_sent_board_items_through_current_snapshot() {
    let dir = tempfile::tempdir().unwrap();
    let store = SqliteStore::open_at(dir.path().join("cobalt.db"))
        .await
        .unwrap();
    let conversation = new_id();
    let mut message = store
        .assistant_begin_turn(conversation, true, None, "Question".into(), new_id())
        .await
        .unwrap();
    assert_eq!(message.sent_board_items, 0);
    let answer_id = message.id;
    message.status = AssistantMessageStatus::Done;
    message.sent_board_items = u32::MAX;
    store.assistant_update_message(message).await.unwrap();

    let history = store
        .assistant_get_conversation(conversation)
        .await
        .unwrap();
    let answer = history
        .messages
        .iter()
        .find(|message| message.id == answer_id)
        .unwrap();
    assert_eq!(answer.sent_board_items, u32::MAX);
    let expected = serde_json::to_value(history.messages).unwrap();

    let snapshot = store.create_snapshot("Current schema").await.unwrap();
    store
        .assistant_delete_conversation(conversation)
        .await
        .unwrap();
    store.restore_snapshot(snapshot.id).await.unwrap();
    let history = store
        .assistant_get_conversation(conversation)
        .await
        .unwrap();
    assert_eq!(serde_json::to_value(history.messages).unwrap(), expected);
}

#[tokio::test]
async fn v10_database_and_snapshot_migrate_handoffs_and_preserve_memories() {
    fn downgrade(conn: &rusqlite::Connection) {
        conn.execute_batch(
            "ALTER TABLE memories DROP COLUMN source_hash;
             ALTER TABLE handoffs DROP COLUMN is_auto;
             PRAGMA user_version = 10;",
        )
        .unwrap();
    }

    let dir = tempfile::tempdir().unwrap();
    let store = sqlite_store(&dir).await;
    let memory = store
        .save_memory(new_memory("Local note"))
        .await
        .unwrap()
        .memory;
    let manual = NewHandoff {
        project_id: None,
        source_client: "test".into(),
        summary: "[auto]ish manual handoff".into(),
        last_error: None,
        open_files: vec![],
        ttl_hours: None,
        is_auto: false,
    };
    let mut automatic = store
        .create_handoff(NewHandoff {
            summary: "[auto] Legacy handoff".into(),
            ..manual.clone()
        })
        .await
        .unwrap();
    let manual = store.create_handoff(manual).await.unwrap();
    let snapshot = store.create_snapshot("Schema v10").await.unwrap();
    crate::snapshots::edit_snapshot_for_tests(&snapshot.file_path, downgrade);
    store
        .db
        .write(|conn| {
            downgrade(conn);
            Ok(())
        })
        .await
        .unwrap();
    drop(store);

    automatic.is_auto = true;
    let store = sqlite_store(&dir).await;
    let mut expected = vec![manual, automatic];
    expected.sort_unstable_by_key(|row| row.id);
    for restore in [false, true] {
        if restore {
            store.delete_memory(memory.id).await.unwrap();
            store.restore_snapshot(snapshot.id).await.unwrap();
        }
        let version: u32 = store
            .db
            .read(|conn| {
                conn.pragma_query_value(None, "user_version", |row| row.get(0))
                    .map_err(crate::db::sql_error)
            })
            .await
            .unwrap();
        assert_eq!(version, 11);
        assert_eq!(store.get_memory(memory.id).await.unwrap().unwrap(), memory);
        assert_eq!(store.portable_handoffs().await.unwrap(), expected);
    }
}

#[tokio::test]
async fn source_hash_is_set_in_place_and_carried_to_the_next_memory_version() {
    let dir = tempfile::tempdir().unwrap();
    let store = sqlite_store(&dir).await;
    let doc = store
        .upsert_source_document(NewSourceDocument {
            project_id: None,
            file_path: "source.md".into(),
            is_dir: false,
            source_type: None,
            file_hash: Some("newer document hash".into()),
            total_tokens: 10,
            is_watched: false,
        })
        .await
        .unwrap();
    let mut original = store
        .save_memory(NewMemory {
            source_doc_id: Some(doc.id),
            ..new_memory("alpha")
        })
        .await
        .unwrap()
        .memory;
    assert_eq!(original.source_hash, None);
    original.source_hash = Some("original document hash".into());
    store
        .set_memory_source_hash(original.id, original.source_hash.clone())
        .await
        .unwrap();
    assert_eq!(
        store.memory_history(original.id).await.unwrap(),
        vec![original.clone()]
    );

    let updated = store
        .update_memory(UpdateMemoryRequest {
            memory_id: original.id,
            new_content: "beta".into(),
            reason: "Revised the note".into(),
            source_client: None,
            confidence: None,
        })
        .await
        .unwrap()
        .memory;
    assert_ne!(updated.id, original.id);
    assert_eq!(updated.source_hash, original.source_hash);
    assert_eq!(
        store.get_memory(updated.id).await.unwrap().unwrap(),
        updated
    );

    store
        .set_memory_source_hash(updated.id, None)
        .await
        .unwrap();
    let history = store.memory_history(updated.id).await.unwrap();
    assert_eq!(history.len(), 2);
    assert_eq!(history[0].id, original.id);
    assert_eq!(history[0].source_hash, original.source_hash);
    assert_eq!(history[1].id, updated.id);
    assert_eq!(history[1].source_hash, None);
}

#[tokio::test]
async fn v6_migration_adds_nullable_locations_without_snapshot() {
    let dir = tempfile::tempdir().unwrap();
    let store = sqlite_store(&dir).await;
    let memory = store
        .save_memory(new_memory("A legacy memory"))
        .await
        .unwrap()
        .memory;
    store
        .db
        .write(|conn| {
            conn.execute_batch(
                "ALTER TABLE memories DROP COLUMN line_start;
             ALTER TABLE memories DROP COLUMN line_end;
             ALTER TABLE memories DROP COLUMN page_start;
             ALTER TABLE memories DROP COLUMN page_end;
             PRAGMA user_version = 6;",
            )
            .unwrap();
            Ok(())
        })
        .await
        .unwrap();
    drop(store);
    let store = SqliteStore::open_at(dir.path().join("cobalt.db"))
        .await
        .unwrap();
    let restored = store.get_memory(memory.id).await.unwrap().unwrap();
    assert_eq!(restored, memory);
    assert!(
        cobalt_core::traits::SnapshotRepository::list_snapshots(&store)
            .await
            .unwrap()
            .is_empty()
    );
}

#[tokio::test]
async fn migration_sets_canonical_schema_and_connection_pragmas() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("cobalt.db");
    let store = SqliteStore::open_at(path.clone()).await.unwrap();
    store.db.read(|conn| {
        for (pragma, expected) in [
            ("journal_mode", "wal"), ("foreign_keys", "1"), ("synchronous", "1"),
            ("busy_timeout", "5000"), ("temp_store", "2"),
            ("user_version", &SCHEMA_VERSION.to_string()),
        ] {
            let actual = conn.pragma_query_value(None, pragma, |row| {
                Ok(match row.get_ref(0)? {
                    rusqlite::types::ValueRef::Integer(value) => value.to_string(),
                    value => value.as_str()?.to_owned(),
                })
            }).unwrap();
            assert_eq!(actual, expected, "{pragma}");
        }
        let mut stmt = conn.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT GLOB 'memories_fts_*' ORDER BY name").unwrap();
        let tables = stmt.query_map([], |row| row.get(0)).unwrap().collect::<rusqlite::Result<Vec<String>>>().unwrap();
        assert_eq!(tables, [
            "app_config", "assistant_actions", "assistant_conversations", "assistant_gemini_history", "assistant_groups",
            "assistant_messages", "assistant_providers", "board_entries", "branches", "claims", "graph_changes", "handoffs", "installed_themes",
            "memories", "memories_fts", "memory_edges", "memory_proposals", "projects",
            "saved_graphs", "snapshots", "source_documents", "sqlite_sequence", "telemetry_logs", "usage_hourly",
        ]);
        let main = crate::repositories::branch(conn, None)?;
        assert_eq!(main.id, MAIN_BRANCH_ID);
        assert_eq!(main.name, "main");
        assert!(main.parent_branch_id.is_none());
        assert!(conn.execute("DELETE FROM branches", []).is_err());
        Ok(())
    }).await.unwrap();
    let reopened = SqliteStore::open_at(path).await.unwrap();
    assert_eq!(
        reopened
            .graph(GraphQuery::default())
            .await
            .unwrap()
            .branch
            .id,
        MAIN_BRANCH_ID
    );
}

#[tokio::test]
async fn settings_projects_and_source_documents_round_trip() {
    let dir = tempfile::tempdir().unwrap();
    let store = SqliteStore::open_at(dir.path().join("cobalt.db"))
        .await
        .unwrap();
    assert_eq!(store.load_settings().await.unwrap(), AppSettings::default());
    let mut settings = AppSettings::default();
    settings.search.top_k = 2;
    store.save_settings(&settings).await.unwrap();
    assert_eq!(store.get_raw("search").await.unwrap().unwrap()["top_k"], 2);
    assert_eq!(store.load_settings().await.unwrap(), settings);
    store
        .set_raw("search", serde_json::json!({ "top_k": 13 }))
        .await
        .unwrap();
    assert_eq!(store.load_settings().await.unwrap().search.top_k, 13);

    let root = dir.path().join("project");
    let child = root.join("nested");
    std::fs::create_dir_all(&child).unwrap();
    let outer = store
        .resolve_project_by_path(root.to_str().unwrap(), true)
        .await
        .unwrap()
        .unwrap();
    let inner = store
        .create_project(NewProject {
            name: "nested".into(),
            root_path: Some(child.to_string_lossy().into_owned()),
            color_hex: None,
        })
        .await
        .unwrap();
    assert_eq!(
        store.get_project(outer.id).await.unwrap(),
        Some(outer.clone())
    );
    assert_eq!(
        store.find_project_by_name("nested").await.unwrap(),
        Some(inner.clone())
    );
    assert_eq!(
        store
            .resolve_project_by_path(child.join("file.md").to_str().unwrap(), false)
            .await
            .unwrap(),
        Some(inner)
    );
    assert_eq!(
        store
            .resolve_project_by_path(dir.path().join("project2/file.md").to_str().unwrap(), false)
            .await
            .unwrap(),
        None
    );
    // The same folder written another way (a symlink here; a Windows short name or macOS
    // /private/var elsewhere) still finds its project.
    #[cfg(unix)]
    {
        let alias = dir.path().join("alias");
        std::os::unix::fs::symlink(&root, &alias).unwrap();
        let found = store
            .resolve_project_by_path(alias.join("README.md").to_str().unwrap(), false)
            .await
            .unwrap();
        assert_eq!(found.map(|p| p.id), Some(outer.id));
    }
    assert!(
        store
            .update_project(
                outer.id,
                ProjectPatch {
                    root_path: Some(None),
                    is_archived: Some(true),
                    ..Default::default()
                }
            )
            .await
            .unwrap()
            .root_path
            .is_none()
    );
    assert_eq!(store.list_projects(false).await.unwrap().len(), 1);
    assert_eq!(store.list_projects(true).await.unwrap().len(), 2);

    let file = child.join("note.md");
    std::fs::write(&file, b"original").unwrap();
    let new = NewSourceDocument {
        project_id: Some(outer.id),
        file_path: file.to_string_lossy().into_owned(),
        is_dir: false,
        source_type: None,
        file_hash: Some(hex::encode(Sha256::digest(b"original"))),
        total_tokens: 100,
        is_watched: false,
    };
    let doc = store.upsert_source_document(new.clone()).await.unwrap();
    assert_eq!(doc.source_type.as_str(), "md");
    let upserted = store
        .upsert_source_document(NewSourceDocument {
            total_tokens: 120,
            ..new
        })
        .await
        .unwrap();
    assert_eq!(upserted.id, doc.id);
    assert_eq!(
        store
            .get_source_document(doc.id)
            .await
            .unwrap()
            .unwrap()
            .total_tokens,
        120
    );
    assert_eq!(
        store.verify_source_document(doc.id).await.unwrap(),
        FileAvailability::Available
    );
    std::fs::write(&file, b"changed").unwrap();
    assert_eq!(
        store.verify_source_document(doc.id).await.unwrap(),
        FileAvailability::Modified
    );
    let moved = child.join("moved.md");
    std::fs::rename(&file, &moved).unwrap();
    assert_eq!(
        store.verify_source_document(doc.id).await.unwrap(),
        FileAvailability::Missing
    );
    let linked = store
        .relink_source_document(doc.id, moved.to_str().unwrap())
        .await
        .unwrap();
    assert_eq!(
        store
            .find_source_document_by_path(moved.to_str().unwrap())
            .await
            .unwrap(),
        Some(linked)
    );
    assert_eq!(
        store.verify_source_document(doc.id).await.unwrap(),
        FileAvailability::Available
    );
    let watched = store.set_watched(doc.id, true).await.unwrap();
    assert_eq!(store.list_watched().await.unwrap(), vec![watched]);
}

#[tokio::test]
async fn hybrid_search_fuses_filters_counts_sources_and_records_unique_hits() {
    let dir = tempfile::tempdir().unwrap();
    let store = sqlite_store(&dir).await;
    let project = store
        .create_project(NewProject {
            name: "search".into(),
            root_path: None,
            color_hex: None,
        })
        .await
        .unwrap();
    let doc = store
        .upsert_source_document(NewSourceDocument {
            project_id: Some(project.id),
            file_path: dir.path().join("doc.md").to_string_lossy().into_owned(),
            is_dir: false,
            source_type: None,
            file_hash: None,
            total_tokens: 200,
            is_watched: false,
        })
        .await
        .unwrap();
    let a = store
        .save_memory(NewMemory {
            source_doc_id: Some(doc.id),
            project_id: Some(project.id),
            is_reusable: true,
            ..new_memory("alpha shared eso")
        })
        .await
        .unwrap()
        .memory;
    let b = store
        .save_memory(NewMemory {
            source_doc_id: Some(doc.id),
            project_id: Some(project.id),
            ..new_memory("beta shared él")
        })
        .await
        .unwrap()
        .memory;
    let pin = store
        .save_memory(NewMemory {
            is_core_pin: true,
            ..new_memory("alpha rule")
        })
        .await
        .unwrap()
        .memory;
    let _elsewhere = store
        .save_memory(NewMemory {
            project_id: Some(project.id),
            ..new_memory("alpha other")
        })
        .await
        .unwrap();
    let mut request = search_request("alpha shared");
    request.scope = ProjectScope::ProjectAndGlobal(project.id);
    request.filter.min_confidence = Some(0.5);
    request.record_hits = true;
    let response = store.search(request).await.unwrap();

    assert_eq!(response.core_rules[0].id, pin.id);
    assert_eq!(response.hits[0].memory.id, pin.id);
    let hit = response
        .hits
        .iter()
        .find(|hit| hit.memory.id == a.id)
        .unwrap();
    let vector_rank = hit.vector_rank.unwrap();
    let fts_rank = hit.fts_rank.unwrap();
    let expected = 1.0 / (60.0 + f64::from(vector_rank)) + 1.0 / (60.0 + f64::from(fts_rank));
    assert!((hit.rrf_score - expected).abs() < 1e-12);
    assert_eq!(hit.similarity_score, 1.0);
    assert!(hit.bm25.unwrap() < 0.0);
    let hit = response
        .hits
        .iter()
        .find(|hit| hit.memory.id == b.id)
        .unwrap();
    assert!(hit.vector_rank.is_none());
    assert!(hit.fts_rank.is_some());
    let injected: i64 = response
        .hits
        .iter()
        .map(|hit| hit.memory.chunk_tokens)
        .sum();
    let standalone: i64 = response
        .hits
        .iter()
        .filter(|hit| hit.memory.source_doc_id.is_none())
        .map(|hit| hit.memory.chunk_tokens)
        .sum();
    assert_eq!(response.savings.injected_tokens, injected);
    assert_eq!(response.savings.avoided_full_tokens, 200 + standalone);
    assert_eq!(response.savings.saved_tokens, 200 + standalone - injected);
    assert_eq!(
        store.get_memory(pin.id).await.unwrap().unwrap().hit_count,
        1
    );
    assert_eq!(store.get_memory(a.id).await.unwrap().unwrap().hit_count, 1);
    assert!(
        store
            .get_memory(a.id)
            .await
            .unwrap()
            .unwrap()
            .last_accessed_at
            .is_some()
    );

    let mut filtered = search_request("alpha shared");
    filtered.scope = ProjectScope::ProjectAndGlobal(project.id);
    filtered.filter.only_reusable = true;
    filtered.filter.source_types = vec![cobalt_core::enums::SourceType::Md];
    let filtered = store.search(filtered).await.unwrap();
    assert_eq!(filtered.hits.len(), 1);
    assert_eq!(filtered.hits[0].memory.id, a.id);
    assert_eq!(store.get_memory(a.id).await.unwrap().unwrap().hit_count, 1);

    let graph = store.graph(GraphQuery::default()).await.unwrap();
    assert_eq!(graph.nodes[0].id, pin.id);
    let position = graph
        .nodes
        .iter()
        .find(|node| node.id == a.id)
        .unwrap()
        .position
        .unwrap();
    assert_eq!(position, project_embedding(&[1.0, 0.0, 0.0]));
    assert!(
        position
            .iter()
            .map(|coordinate| coordinate * coordinate)
            .sum::<f64>()
            .sqrt()
            <= 100.0
    );
    assert_eq!(graph.projects[0].vector_count, 3);
    assert!(
        store
            .save_memory(new_memory("bad embedding"))
            .await
            .is_err()
    );
    assert_eq!(
        store
            .graph(GraphQuery::default())
            .await
            .unwrap()
            .nodes
            .len(),
        graph.nodes.len()
    );
}

#[tokio::test]
async fn hybrid_search_requires_relevance_in_a_bilingual_dev_corpus() {
    let dir = tempfile::tempdir().unwrap();
    let store = sqlite_store(&dir).await;
    let doc = store
        .upsert_source_document(NewSourceDocument {
            project_id: None,
            file_path: dir.path().join("release.md").to_string_lossy().into_owned(),
            is_dir: false,
            source_type: None,
            file_hash: None,
            total_tokens: 43_000,
            is_watched: false,
        })
        .await
        .unwrap();
    let release = store
        .save_memory(NewMemory {
            source_doc_id: Some(doc.id),
            ..new_memory(
                "The alpha release build failed with E0063 in the pizza fixture. Initialize the write slot field.",
            )
        })
        .await
        .unwrap()
        .memory;
    let database = store
        .save_memory(new_memory(
            "En beta, write_slot agrupa las escrituras en una transacción de SQLite.",
        ))
        .await
        .unwrap()
        .memory;
    let ci = store
        .save_memory(new_memory(
            "En CI, use the x cache key for the Linux runner and rebuild the Rust toolchain on a cache miss.",
        ))
        .await
        .unwrap()
        .memory;
    // Keep the fixture distinct from the test embedder's default query vector.
    SqliteVec::open(&store, 3)
        .await
        .unwrap()
        .upsert(&[VectorRecord {
            memory_id: ci.id,
            vector: vec![0.6, 0.8, 0.0],
            project_id: ci.project_id,
            branch_id: ci.branch_id,
            is_reusable: ci.is_reusable,
            status: ci.status,
        }])
        .await
        .unwrap();

    for query in [
        "receta de pizza margarita",
        "how do I cook the pizza with basil",
        "the de la x",
        "pizza PIZZA pizza receta margarita",
        "transacción transaccion galaxia satélite",
    ] {
        let response = store
            .search(SearchRequest {
                record_hits: true,
                expand_graph: false,
                ..search_request(query)
            })
            .await
            .unwrap();
        assert!(response.hits.is_empty(), "{query}: {:?}", response.hits);
        assert!(response.core_rules.is_empty(), "{query}");
        assert_eq!(response.savings, Default::default(), "{query}");
    }
    for id in [release.id, database.id, ci.id] {
        let memory = store.get_memory(id).await.unwrap().unwrap();
        assert_eq!(memory.hit_count, 0);
        assert!(memory.last_accessed_at.is_none());
    }

    for (query, expected) in [
        ("the alpha release build", release.id),
        ("la transacción de beta", database.id),
        ("alpha packet galaxy", release.id),
    ] {
        let result = store.search(search_request(query)).await.unwrap();
        assert_eq!(result.hits[0].memory.id, expected, "{query}");
        assert!(result.hits[0].vector_rank.is_some(), "{query}");
    }
    let fts_only = |query: &str| SearchRequest {
        rrf_override: Some(RrfWeights {
            vector_weight: 0.0,
            ..RrfWeights::default()
        }),
        ..search_request(query)
    };
    for (query, expected) in [
        ("e0063", release.id),
        ("WRITE_SLOT", database.id),
        ("transaccion write_slot pan", database.id),
    ] {
        let result = store.search(fts_only(query)).await.unwrap();
        assert_eq!(result.hits.len(), 1, "{query}");
        assert_eq!(result.hits[0].memory.id, expected, "{query}");
        assert!(result.hits[0].fts_rank.is_some(), "{query}");
        assert!(result.hits[0].vector_rank.is_none(), "{query}");
    }

    let pin = store
        .save_memory(NewMemory {
            is_core_pin: true,
            ..new_memory("Always rotate deployment credentials after a release.")
        })
        .await
        .unwrap()
        .memory;
    let result = store
        .search(fts_only("credentials receta margarita"))
        .await
        .unwrap();
    assert_eq!(result.core_rules[0].id, pin.id);
    assert_eq!(result.hits[0].memory.id, pin.id);
    assert_eq!(result.savings.injected_tokens, pin.chunk_tokens);
}

#[tokio::test]
async fn exact_identifiers_rank_after_pins_and_before_vector_only_hits() {
    let dir = tempfile::tempdir().unwrap();
    let store = sqlite_store(&dir).await;
    let pin = store
        .save_memory(NewMemory {
            is_core_pin: true,
            ..new_memory("alpha: validate write_slot before launch.")
        })
        .await
        .unwrap()
        .memory;
    let decision = store
        .save_memory(new_memory(
            "beta: write_slot returns error -32000 on interruption.",
        ))
        .await
        .unwrap()
        .memory;
    let markup = store
        .save_memory(NewMemory {
            source_type: Some(cobalt_core::enums::SourceType::Ts),
            ..new_memory(r#"<input id="name" className="grid" value={name} onChange={edit} />"#)
        })
        .await
        .unwrap()
        .memory;
    SqliteVec::open(&store, 3)
        .await
        .unwrap()
        .upsert(&[VectorRecord {
            memory_id: markup.id,
            vector: vec![0.898, 0.0, 0.44],
            project_id: markup.project_id,
            branch_id: markup.branch_id,
            is_reusable: markup.is_reusable,
            status: markup.status,
        }])
        .await
        .unwrap();

    let off_topic = store
        .search(search_request("glacier scenery"))
        .await
        .unwrap();
    assert!(off_topic.hits.is_empty());
    assert_eq!(off_topic.core_rules[0].id, pin.id);

    let rival = store
        .save_memory(new_memory(
            "The fallback example mentions positive code 32000.",
        ))
        .await
        .unwrap()
        .memory;
    let search = |query| SearchRequest {
        rrf_override: Some(RrfWeights {
            vector_weight: 5.0,
            ..RrfWeights::default()
        }),
        ..search_request(query)
    };
    let identified = store.search(search("`WRITE_SLOT`")).await.unwrap();
    assert_eq!(identified.hits[0].memory.id, pin.id);
    assert_eq!(identified.hits[1].memory.id, decision.id);
    assert!(identified.hits[1].vector_rank.is_none());
    assert_eq!(identified.hits[2].memory.id, rival.id);

    let signed = store.search(search("-32000")).await.unwrap();
    assert_eq!(signed.hits[0].memory.id, decision.id);
    assert_eq!(signed.hits[1].memory.id, rival.id);
}

#[tokio::test]
async fn fts_triggers_remove_old_encrypted_and_deleted_rows() {
    let dir = tempfile::tempdir().unwrap();
    let store = sqlite_store(&dir).await;
    let memory = store
        .save_memory(new_memory("alpha before"))
        .await
        .unwrap()
        .memory;
    let fts_only = |text: &str| SearchRequest {
        rrf_override: Some(RrfWeights {
            vector_weight: 0.0,
            ..RrfWeights::default()
        }),
        ..search_request(text)
    };
    assert_eq!(
        store.search(fts_only("before")).await.unwrap().hits.len(),
        1
    );
    let id = memory.id.to_string();
    store
        .db
        .write(move |conn| {
            conn.execute(
                "UPDATE memories SET content = 'after punct_name' WHERE id = ?1",
                [&id],
            )
            .unwrap();
            Ok(())
        })
        .await
        .unwrap();
    assert!(
        store
            .search(fts_only("before"))
            .await
            .unwrap()
            .hits
            .is_empty()
    );
    assert_eq!(
        store
            .search(fts_only("\"punct_name\" : (OR) *"))
            .await
            .unwrap()
            .hits
            .len(),
        1
    );
    let id = memory.id.to_string();
    store.db.write(move |conn| {
        conn.execute("UPDATE memories SET content = '', is_encrypted = 1, ciphertext = X'00', nonce = X'00' WHERE id = ?1", [&id]).unwrap();
        let count: i64 = conn.query_row("SELECT count(*) FROM memories_fts WHERE memories_fts MATCH 'note'", [], |row| row.get(0)).unwrap();
        assert_eq!(count, 0);
        Ok(())
    }).await.unwrap();
    assert!(
        store
            .search(search_request("alpha"))
            .await
            .unwrap()
            .hits
            .is_empty()
    );
    let second = store
        .save_memory(new_memory("delete this alpha"))
        .await
        .unwrap()
        .memory;
    store
        .db
        .write(move |conn| {
            conn.execute(
                "DELETE FROM memories WHERE id = ?1",
                [second.id.to_string()],
            )
            .unwrap();
            Ok(())
        })
        .await
        .unwrap();
    assert!(
        store
            .search(fts_only("delete"))
            .await
            .unwrap()
            .hits
            .is_empty()
    );
}

#[tokio::test]
async fn sqlite_vec_batch_rollback_and_branch_scope() {
    let dir = tempfile::tempdir().unwrap();
    let store = sqlite_store(&dir).await;
    let vectors = SqliteVec::open(&store, 3).await.unwrap();
    assert!(SqliteVec::open(&store, 4).await.is_err());
    let primary = store
        .save_memory(new_memory("alpha primary"))
        .await
        .unwrap()
        .memory;
    let branch_id = new_id();
    store
        .db
        .write(move |conn| {
            conn.execute(
                "INSERT INTO branches (id, name, created_at) VALUES (?1, 'scratch', ?2)",
                params![branch_id.to_string(), crate::repositories::stamp()],
            )
            .unwrap();
            Ok(())
        })
        .await
        .unwrap();
    let other = store
        .save_memory(NewMemory {
            branch_id: Some(branch_id),
            ..new_memory("alpha scratch")
        })
        .await
        .unwrap()
        .memory;
    let record = VectorRecord {
        memory_id: primary.id,
        vector: vec![0.0, 0.0, 1.0],
        project_id: None,
        branch_id: primary.branch_id,
        is_reusable: false,
        status: primary.status,
    };
    let invalid = VectorRecord {
        memory_id: new_id(),
        ..record.clone()
    };
    assert!(vectors.upsert(&[record, invalid]).await.is_err());
    assert_eq!(vectors.count().await.unwrap(), 2);
    let global = vectors
        .search(&[1.0, 0.0, 0.0], 10, &VectorFilter::default())
        .await
        .unwrap();
    assert_eq!(
        (global[0].memory_id, global[0].similarity),
        (primary.id, 1.0)
    );
    let scratch = vectors
        .search(
            &[1.0, 0.0, 0.0],
            10,
            &VectorFilter {
                branch_id: Some(branch_id),
                ..Default::default()
            },
        )
        .await
        .unwrap();
    assert_eq!(scratch[0].memory_id, other.id);
    assert_eq!(scratch.len(), 1);
    vectors.delete(&[primary.id]).await.unwrap();
    assert_eq!(vectors.count().await.unwrap(), 1);
}

const TEST_HOME_CHILD: &str = "COBALT_STORE_TEST_HOME_CHILD";

#[test]
fn usearch_persists_in_cobalt_home() {
    let dir = tempfile::tempdir().unwrap();
    let output = Command::new(std::env::current_exe().unwrap())
        .args(["--ignored", "--exact", "tests::usearch_home_child"])
        .env(COBALT_HOME_ENV, dir.path())
        .env(TEST_HOME_CHILD, "1")
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}\n{}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
    assert!(dir.path().join("cobalt.db").is_file());
    assert!(
        dir.path()
            .join("index/usearch-phase-one-test/index.usearch")
            .is_file()
    );
}

#[tokio::test]
#[ignore = "launched by usearch_persists_in_cobalt_home with an isolated COBALT_HOME"]
async fn usearch_home_child() {
    if std::env::var_os(TEST_HOME_CHILD).is_none() || std::env::var_os(COBALT_HOME_ENV).is_none() {
        return;
    }
    let store = SqliteStore::open()
        .await
        .unwrap()
        .with_usearch(
            Arc::new(DeterministicEmbedderMock::new()),
            Arc::new(TiktokenCounter::new(TokenEncoding::Cl100kBase)),
        )
        .await
        .unwrap();
    let a = store
        .save_memory(new_memory("alpha usearch"))
        .await
        .unwrap()
        .memory;
    let _b = store
        .save_memory(new_memory("beta usearch"))
        .await
        .unwrap()
        .memory;
    let result = store.search(search_request("alpha")).await.unwrap();
    assert_eq!(result.hits[0].memory.id, a.id);
    drop(store);

    let store = SqliteStore::open().await.unwrap();
    let vectors = Usearch::open(&store, "phase-one-test", 3).await.unwrap();
    vectors.health_check().await.unwrap();
    vectors.flush().await.unwrap();
    assert_eq!(vectors.count().await.unwrap(), 2);
    let result = vectors
        .search(&[1.0, 0.0, 0.0], 1, &VectorFilter::default())
        .await
        .unwrap();
    assert_eq!(result[0].memory_id, a.id);
    assert!((result[0].similarity - 1.0).abs() < 1e-6);
    vectors.delete(&[a.id]).await.unwrap();
    assert_eq!(vectors.count().await.unwrap(), 1);
    assert!(matches!(
        Usearch::open(&store, "phase-one-test", 4).await,
        Err(CobaltError::Engine(_))
    ));
}

mod phase2;
mod token_savings;
mod usage_stats;

#[tokio::test]
async fn watched_file_replacement_rolls_back_metadata_chunks_and_vectors_on_write_error() {
    let dir = tempfile::tempdir().unwrap();
    let store = sqlite_store(&dir).await;
    let original = NewSourceDocument {
        project_id: None,
        file_path: "watched.md".into(),
        is_dir: false,
        source_type: None,
        file_hash: Some("original".into()),
        total_tokens: 2,
        is_watched: true,
    };
    let first = store
        .replace_watched_file(
            original.clone(),
            MAIN_BRANCH_ID,
            vec![new_memory("alpha before")],
            false,
            || Ok(()),
            || Ok(()),
        )
        .await
        .unwrap()
        .unwrap()
        .created[0];
    let invalid = NewMemory {
        confidence: Some(2.0),
        ..new_memory("invalid chunk")
    };
    assert!(
        store
            .replace_watched_file(
                NewSourceDocument {
                    file_hash: Some("changed".into()),
                    total_tokens: 6,
                    ..original
                },
                MAIN_BRANCH_ID,
                vec![new_memory("beta after"), invalid],
                false,
                || Ok(()),
                || Ok(()),
            )
            .await
            .is_err()
    );
    let source = store
        .find_source_document_by_path("watched.md")
        .await
        .unwrap()
        .unwrap();
    assert_eq!(source.file_hash.as_deref(), Some("original"));
    assert_eq!(source.total_tokens, 2);
    let hits = store
        .search(search_request("alpha before"))
        .await
        .unwrap()
        .hits;
    assert_eq!(hits.len(), 1);
    assert_eq!(hits[0].memory.id, first);
    store
        .db
        .read(move |conn| {
            let mut stmt = conn.prepare("SELECT memory_id FROM vec_memories").unwrap();
            let ids: Vec<String> = stmt
                .query_map([], |row| row.get(0))
                .unwrap()
                .collect::<rusqlite::Result<_>>()
                .unwrap();
            assert_eq!(ids, vec![first.to_string()]);
            Ok(())
        })
        .await
        .unwrap();
}

#[tokio::test]
async fn pruning_removes_archived_ingest_vectors_and_keeps_linked_vectors() {
    let dir = tempfile::tempdir().unwrap();
    let store = sqlite_store(&dir).await;
    let file_path = dir.path().join("ignored.md").to_str().unwrap().to_owned();
    let change = store
        .replace_watched_file(
            NewSourceDocument {
                project_id: None,
                file_path: file_path.clone(),
                is_dir: false,
                source_type: None,
                file_hash: Some("original".into()),
                total_tokens: 2,
                is_watched: true,
            },
            MAIN_BRANCH_ID,
            vec![new_memory("alpha mirror")],
            false,
            || Ok(()),
            || Ok(()),
        )
        .await
        .unwrap()
        .unwrap();
    let chunk = change.created[0];
    let source = store
        .find_source_document_by_path(&file_path)
        .await
        .unwrap()
        .unwrap();
    let linked = store
        .insert_document_chunk(NewMemory {
            source_doc_id: Some(source.id),
            source_client: Some("claude-code".into()),
            ..new_memory("beta linked decision")
        })
        .await
        .unwrap()
        .memory;
    assert_eq!(
        store
            .archive_watched_file(file_path.clone(), "file deleted")
            .await
            .unwrap(),
        vec![chunk]
    );
    let (removed, deleted) = store
        .prune_ingested_sources(vec![source], || Ok(()))
        .await
        .unwrap();
    assert_eq!(removed, vec![file_path]);
    assert_eq!(deleted, vec![chunk]);
    store
        .db
        .read(move |conn| {
            let ids: Vec<String> = conn
                .prepare("SELECT memory_id FROM vec_memories")
                .unwrap()
                .query_map([], |row| row.get(0))
                .unwrap()
                .collect::<rusqlite::Result<_>>()
                .unwrap();
            assert_eq!(ids, vec![linked.id.to_string()]);
            Ok(())
        })
        .await
        .unwrap();
}

mod proposals;
mod similarity;
mod swap_real;

mod coordination;
mod custom_graphs;
mod governance_timing;
mod memory_sources;
mod project_move;
mod semantic_clusters;
mod stage4;
mod vector_map;
mod watch_generation;

#[tokio::test]
async fn sqlite_vec_bulk_reads_match_point_reads_across_chunks() {
    let dir = tempfile::tempdir().unwrap();
    let store = sqlite_store(&dir).await;
    let index = store.retrieval().unwrap().index.clone();

    store
        .db
        .write(move |conn| {
            let tx = conn.transaction().unwrap();
            let mut ids = Vec::new();
            for i in 0..1_030 {
                let id = new_id();
                SqliteVec::replace(&tx, id, &[i as f32, 1.0, 2.0])?;
                ids.push(id);
            }
            ids.reverse();
            SqliteVec::remove(&tx, ids[500])?;
            ids.extend([new_id(), ids[0]]);
            let expected: Vec<_> = ids
                .chunks(127)
                .map(|batch| index.vectors(&tx, batch))
                .collect::<Result<Vec<_>>>()?
                .into_iter()
                .flatten()
                .collect();
            assert_eq!(index.vectors(&tx, &ids)?, expected);
            tx.commit().unwrap();
            Ok(())
        })
        .await
        .unwrap();
}

#[tokio::test]
async fn graph_delta_tracks_edges_removals_and_snapshot_restore() {
    use cobalt_core::traits::SnapshotRepository;

    let dir = tempfile::tempdir().unwrap();
    let store = sqlite_store(&dir).await;
    let first = store
        .save_memory(new_memory("alpha graph"))
        .await
        .unwrap()
        .memory
        .id;
    let second = store
        .save_memory(new_memory("beta graph"))
        .await
        .unwrap()
        .memory
        .id;
    let baseline = store.graph(GraphQuery::default()).await.unwrap();
    let snapshot = store.create_snapshot("Graph baseline").await.unwrap();
    let query = |since| GraphQuery {
        since: Some(since),
        ..Default::default()
    };

    store.db.write(move |conn| {
        conn.execute(
            "INSERT INTO memory_edges (source_id, target_id, edge_type) VALUES (?1, ?2, 'same_project')",
            params![first.to_string(), second.to_string()],
        ).unwrap();
        Ok(())
    }).await.unwrap();
    let delta = store.graph(query(baseline.as_of)).await.unwrap();
    assert_eq!(
        delta.nodes.iter().map(|node| node.id).collect::<Vec<_>>(),
        [first]
    );
    assert_eq!(delta.edges.len(), 1);
    assert_eq!(
        (delta.edges[0].source_id, delta.edges[0].target_id),
        (first, second)
    );

    store.archive_memory(first, "test archive").await.unwrap();
    store.delete_memory(second).await.unwrap();
    let removed = store.graph(query(delta.as_of)).await.unwrap();
    assert!(removed.nodes.is_empty());
    assert!(removed.edges.is_empty());
    assert!(removed.as_of > delta.as_of);
    assert_eq!(
        removed
            .removed_ids
            .iter()
            .copied()
            .collect::<std::collections::HashSet<_>>(),
        [first, second].into()
    );
    let archived = store
        .graph(GraphQuery {
            include_archived: true,
            ..query(delta.as_of)
        })
        .await
        .unwrap();
    assert_eq!(archived.nodes[0].id, first);
    assert_eq!(archived.removed_ids, [second]);
    let quiet = store.graph(query(removed.as_of)).await.unwrap();
    assert!(quiet.nodes.is_empty() && quiet.removed_ids.is_empty());
    assert_eq!(quiet.as_of, removed.as_of);

    let third = store
        .save_memory(new_memory("gamma graph"))
        .await
        .unwrap()
        .memory
        .id;
    let before_restore = store.graph(GraphQuery::default()).await.unwrap();
    store.restore_snapshot(snapshot.id).await.unwrap();
    let restored = store.graph(query(before_restore.as_of)).await.unwrap();
    assert!(restored.as_of > before_restore.as_of);
    assert_eq!(restored.removed_ids, [third]);
    assert_eq!(restored.nodes, baseline.nodes);
    assert_eq!(restored.edges, baseline.edges);
}

#[tokio::test]
async fn restore_points_are_compressed_and_legacy_ones_get_compressed() {
    use cobalt_core::traits::SnapshotRepository as _;
    let dir = tempfile::tempdir().unwrap();
    let store = sqlite_store(&dir).await;
    for i in 0..40 {
        store
            .save_memory(new_memory(&format!("Memory number {i} about compression")))
            .await
            .unwrap();
    }
    let snapshot = store.create_snapshot("compressed").await.unwrap();
    assert!(
        snapshot.file_path.ends_with(".db.zst"),
        "{}",
        snapshot.file_path
    );
    let compressed_len = std::fs::metadata(&snapshot.file_path).unwrap().len();

    // A restore point saved before compression: plain SQLite file, catalog pointing at it.
    let legacy = snapshot.file_path.trim_end_matches(".zst").to_owned();
    {
        let mut input = std::fs::File::open(&snapshot.file_path).unwrap();
        let mut output = std::fs::File::create(&legacy).unwrap();
        std::io::copy(&mut zstd::Decoder::new(&mut input).unwrap(), &mut output).unwrap();
    }
    std::fs::remove_file(&snapshot.file_path).unwrap();
    let plain_len = std::fs::metadata(&legacy).unwrap().len();
    assert!(
        compressed_len < plain_len / 2,
        "{compressed_len} vs {plain_len}"
    );
    let (id, legacy_path) = (snapshot.id, legacy.clone());
    store
        .db
        .write(move |conn| {
            conn.execute(
                "UPDATE snapshots SET file_path = ?1 WHERE id = ?2",
                params![legacy_path, id.to_string()],
            )
            .map_err(crate::db::sql_error)?;
            Ok(())
        })
        .await
        .unwrap();

    let saved = store.compress_legacy_snapshots().await.unwrap();
    assert!(saved > 0);
    assert!(!std::path::Path::new(&legacy).exists());
    let listed = store.list_snapshots().await.unwrap();
    assert!(listed[0].file_path.ends_with(".db.zst"));
    // Idempotent, and the compressed point still restores.
    assert_eq!(store.compress_legacy_snapshots().await.unwrap(), 0);
    store
        .save_memory(new_memory("Written after the restore point"))
        .await
        .unwrap();
    store.restore_snapshot(snapshot.id).await.unwrap();
    let names: Vec<_> = std::fs::read_dir(dir.path().join("snapshots"))
        .unwrap()
        .map(|e| e.unwrap().file_name().into_string().unwrap())
        .collect();
    assert!(
        names.iter().all(|n| n.ends_with(".db.zst")),
        "no expanded leftovers: {names:?}"
    );
}
