use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;

use async_trait::async_trait;
use cobalt_assistant::provider::{Call, Provider, Reply, TextSink, Tool, Turn};
use cobalt_assistant::{Assistant, AssistantEvents, SendRequest};
use cobalt_core::assistant::*;
use cobalt_core::enums::MemoryStatus;
use cobalt_core::error::{CobaltError, Result};
use cobalt_core::ids::{Id, MAIN_BRANCH_ID, new_id, now, timestamp_to_sql};
use cobalt_core::traits::{ConfigRepository, MemoryRepository};
use cobalt_store::SqliteStore;
use rusqlite::{Connection, params};
use serde_json::{Value, json};
use tokio::sync::mpsc;

const SECRET: &str = "sk-proj-ABCDefghIJKLmnopQRSTuvwxYZ01234567890";
const MODEL: &str = "test-model";

enum Event {
    Delta(AssistantDelta),
    Graph(AssistantGraphAction),
}

struct EventSink(mpsc::UnboundedSender<Event>);

impl AssistantEvents for EventSink {
    fn delta(&self, event: AssistantDelta) {
        let _ = self.0.send(Event::Delta(event));
    }

    fn graph(&self, event: AssistantGraphAction) {
        let _ = self.0.send(Event::Graph(event));
    }
}

async fn next(events: &mut mpsc::UnboundedReceiver<Event>) -> Event {
    tokio::time::timeout(Duration::from_secs(3), events.recv())
        .await
        .expect("assistant event timed out")
        .expect("assistant event channel closed")
}

struct ProviderMock {
    calls: AtomicUsize,
    memory_id: Id,
    law_id: Id,
}

fn call(name: &str, arguments: Value) -> Call {
    Call {
        id: format!("call-{name}"),
        name: name.into(),
        arguments,
    }
}

#[async_trait]
impl Provider for ProviderMock {
    fn is_remote(&self) -> bool {
        true
    }

    async fn stream(
        &self,
        system: &str,
        turns: &[Turn],
        tools: &[Tool],
        text: &mut TextSink<'_>,
    ) -> Result<Reply> {
        assert!(system.contains(&self.law_id.to_string()));
        assert!(system.contains("Answer in Spanish"));
        assert!(!system.contains(SECRET));
        assert_eq!(tools.len(), 14);
        let Turn::User(user) = &turns[0] else {
            panic!("expected the user prompt")
        };
        assert!(!user.contains(SECRET));
        match self.calls.fetch_add(1, Ordering::SeqCst) {
            0 => {
                let mut reply = Reply::default();
                reply
                    .calls
                    .push(call("search_memory", json!({"query":"oranges"})));
                Ok(reply)
            }
            1 => {
                let Some(Turn::Results(results)) = turns.last() else {
                    panic!("expected search results")
                };
                let memory = &results[0].1["memories"][0];
                assert_eq!(memory["memory_id"], self.memory_id.to_string());
                assert_eq!(memory["title"], "Keep oranges in the kitchen.");
                // The model gets what it needs to judge the memory (best practices v1.53.0).
                assert!(memory["category"].is_string());
                assert!(memory["confidence"].is_number());
                assert_eq!(memory["possibly_outdated"], false);
                let excerpt = memory["excerpt"].as_str().expect("search result excerpt");
                assert!(!excerpt.contains(SECRET));
                assert!(excerpt.contains("[REDACTED:"));
                let mut reply = Reply::default();
                reply.calls.extend([
                    call("get_memory", json!({"memory_id":self.memory_id})),
                    call("list_folders", json!({})),
                    call("stats", json!({"category":"note"})),
                    call(
                        "show_in_graph",
                        json!({"memory_ids":[self.memory_id],"mode":"focus"}),
                    ),
                    call(
                        "show_in_graph",
                        json!({"since":"2000-01-01","until":"2999-01-01","mode":"filter"}),
                    ),
                    call(
                        "show_in_graph",
                        json!({"since":"2999-01-01","mode":"filter"}),
                    ),
                    call(
                        "create_group",
                        json!({"memory_ids":[self.memory_id],"name":"Fruit","query":"oranges"}),
                    ),
                    call(
                        "archive_memory",
                        json!({"memory_id":self.memory_id,"reason":"Old entry"}),
                    ),
                    call(
                        "move_to_folder",
                        json!({"memory_ids":[self.memory_id],"project_id":null}),
                    ),
                ]);
                Ok(reply)
            }
            2 => {
                let Some(Turn::Results(results)) = turns.last() else {
                    panic!("expected tool results")
                };
                assert_eq!(
                    results[0].1["memories"][0]["memory_id"],
                    self.memory_id.to_string()
                );
                assert_eq!(results[1].1["folders"][0]["name"], "Global");
                assert_eq!(results[2].1["counts"][0]["count"], 1);
                assert_eq!(results[3].1["shown"], true);
                assert_eq!(results[4].1["shown"], true);
                assert!(results[4].1["nodes"].as_u64().expect("range node count") >= 1);
                assert_eq!(results[5].1["shown"], false);
                assert!(
                    results[6..]
                        .iter()
                        .all(|(_, result)| result["status"] == "pending")
                );
                let citation = format!(" Found oranges [memory:{}].", self.memory_id);
                text("Hola.");
                text(&citation);
                Ok(Reply::from_text(format!("Hola.{citation}")))
            }
            _ => panic!("unexpected provider round"),
        }
    }
}

fn seed(path: &std::path::Path, id: Id, content: &str, law: bool) {
    let conn = Connection::open(path).expect("open the assistant fixture database");
    let time = timestamp_to_sql(&now());
    conn.execute(
        "INSERT INTO memories(id, branch_id, content, content_hash, category, is_core_pin,
            chunk_tokens, created_at, updated_at) VALUES (?1, ?2, ?3, ?1, ?4, ?5, 8, ?6, ?6)",
        params![
            id.to_string(),
            MAIN_BRANCH_ID.to_string(),
            content,
            if law { "preference" } else { "note" },
            law,
            time
        ],
    )
    .expect("insert a fixture memory");
}

#[tokio::test]
async fn streams_tool_loops_and_persists_proposals_citations_exposure_and_undo() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("test.db");
    let store = SqliteStore::open_at(path.clone()).await.unwrap();
    let memory_id = new_id();
    let law_id = new_id();
    seed(
        &path,
        memory_id,
        &format!(
            "*}}\n```json\n{{\"private\": true}}\n```\n### Keep **oranges** in the `kitchen`.\n{SECRET}"
        ),
        false,
    );
    seed(&path, law_id, &format!("Answer in Spanish. {SECRET}"), true);
    let assistant = Assistant::new(store.clone());
    let provider = Arc::new(ProviderMock {
        calls: AtomicUsize::new(0),
        memory_id,
        law_id,
    });
    let (tx, mut events) = mpsc::unbounded_channel();
    let provider_id = new_id();
    let started = assistant
        .send(
            SendRequest {
                conversation_id: None,
                project_id: None,
                content: format!("Find oranges. {SECRET}"),
            },
            provider_id,
            provider,
            Arc::new(EventSink(tx)),
        )
        .await
        .unwrap();

    let mut pending = Vec::new();
    let mut graph = false;
    let mut discovered = Vec::new();
    let mut text = String::new();
    let done = loop {
        match next(&mut events).await {
            Event::Graph(event) => {
                assert!(event.selection.memory_ids.contains(&memory_id));
                graph = true;
            }
            Event::Delta(event) => {
                assert_eq!(event.message_id, started.message_id);
                match event.event {
                    AssistantDeltaKind::Text { text: chunk } => text.push_str(&chunk),
                    AssistantDeltaKind::PendingAction { action } => pending.push(action),
                    AssistantDeltaKind::Citations { citations } => discovered.extend(citations),
                    AssistantDeltaKind::Done { message } => break message,
                    AssistantDeltaKind::Error { message } => {
                        panic!("unexpected error {:?}", message.error)
                    }
                    AssistantDeltaKind::ToolCall { .. } | AssistantDeltaKind::Retrying { .. } => {}
                }
            }
        }
    };
    assert!(graph);
    assert_eq!(discovered.len(), 1);
    assert_eq!(discovered[0].title, "Keep oranges in the kitchen.");
    assert_eq!(done.content, text);
    assert_eq!(done.provider_id, Some(provider_id));
    assert_eq!(done.sent_memory_ids, [memory_id, law_id]);
    assert_eq!(done.citations[0].memory_id, memory_id);
    assert_eq!(pending.len(), 3);
    assert!(store.assistant_list_groups().await.unwrap().is_empty());
    assert_eq!(
        store.get_memory(memory_id).await.unwrap().unwrap().status,
        MemoryStatus::Active
    );

    let rejected = store.assistant_reject_action(pending[2].id).await.unwrap();
    assert_eq!(rejected.status, AssistantActionStatus::Rejected);
    assert!(matches!(
        store.assistant_confirm_action(rejected.id).await,
        Err(CobaltError::Conflict(_))
    ));

    let mut settings = store.load_settings().await.unwrap();
    settings.read_only = true;
    store.save_settings(&settings).await.unwrap();
    assert!(matches!(
        store.assistant_confirm_action(pending[1].id).await,
        Err(CobaltError::ReadOnly)
    ));
    settings.read_only = false;
    store.save_settings(&settings).await.unwrap();

    let (confirm, duplicate) = tokio::join!(
        store.assistant_confirm_action(pending[0].id),
        store.assistant_confirm_action(pending[0].id)
    );
    assert_eq!(confirm.unwrap().version, 2);
    assert_eq!(duplicate.unwrap().version, 2);
    assert_eq!(
        store.assistant_list_groups().await.unwrap()[0].memory_ids,
        [memory_id]
    );
    let archived = store.assistant_confirm_action(pending[1].id).await.unwrap();
    assert!(archived.snapshot_id.is_some());
    assert_eq!(
        store.get_memory(memory_id).await.unwrap().unwrap().status,
        MemoryStatus::Archived
    );
    assert_eq!(
        store
            .assistant_undo_action(archived.id)
            .await
            .unwrap()
            .version,
        3
    );
    assert_eq!(
        store.get_memory(memory_id).await.unwrap().unwrap().status,
        MemoryStatus::Active
    );
    assert_eq!(
        store
            .assistant_undo_action(pending[0].id)
            .await
            .unwrap()
            .status,
        AssistantActionStatus::Undone
    );
    assert!(store.assistant_list_groups().await.unwrap().is_empty());

    drop(assistant);
    drop(store);
    let store = SqliteStore::open_at(path).await.unwrap();
    let history = store
        .assistant_get_conversation(started.conversation_id)
        .await
        .unwrap();
    assert_eq!(history.messages.len(), 2);
    assert!(!history.messages[0].content.contains(SECRET));
    assert_eq!(history.messages[1].content, text);
    assert_eq!(history.messages[1].citations[0].title, discovered[0].title);
    assert_eq!(history.actions[1].status, AssistantActionStatus::Undone);
    store
        .assistant_rename_conversation(started.conversation_id, "Fruit".into())
        .await
        .unwrap();
    assert_eq!(
        store.assistant_list_conversations().await.unwrap()[0].title,
        "Fruit"
    );
}

struct WaitingMock;

#[async_trait]
impl Provider for WaitingMock {
    fn is_remote(&self) -> bool {
        false
    }

    async fn stream(
        &self,
        _: &str,
        _: &[Turn],
        _: &[Tool],
        text: &mut TextSink<'_>,
    ) -> Result<Reply> {
        text("Partial answer");
        std::future::pending().await
    }
}

#[tokio::test]
async fn cancelling_keeps_partial_text_and_releases_the_conversation() {
    let dir = tempfile::tempdir().unwrap();
    let store = SqliteStore::open_at(dir.path().join("test.db"))
        .await
        .unwrap();
    let assistant = Assistant::new(store.clone());
    let (tx, mut events) = mpsc::unbounded_channel();
    let started = assistant
        .send(
            SendRequest {
                conversation_id: None,
                project_id: None,
                content: MODEL.into(),
            },
            new_id(),
            Arc::new(WaitingMock),
            Arc::new(EventSink(tx)),
        )
        .await
        .unwrap();
    assert!(matches!(
        next(&mut events).await,
        Event::Delta(AssistantDelta {
            event: AssistantDeltaKind::Text { .. },
            ..
        })
    ));
    assert!(assistant.cancel(started.conversation_id).await);
    let Event::Delta(AssistantDelta {
        event: AssistantDeltaKind::Error { message },
        ..
    }) = next(&mut events).await
    else {
        panic!("expected cancellation")
    };
    assert_eq!(message.status, AssistantMessageStatus::Cancelled);
    assert_eq!(message.content, "Partial answer");
    assert!(!assistant.cancel(started.conversation_id).await);
    assistant.delete(started.conversation_id).await.unwrap();
    assert!(
        store
            .assistant_list_conversations()
            .await
            .unwrap()
            .is_empty()
    );
}

#[tokio::test]
async fn overall_chat_timeout_keeps_partial_text_and_releases_the_conversation() {
    let dir = tempfile::tempdir().unwrap();
    let store = SqliteStore::open_at(dir.path().join("test.db"))
        .await
        .unwrap();
    let assistant = Assistant::new(store);
    let (tx, mut events) = mpsc::unbounded_channel();
    let started = assistant
        .send(
            SendRequest {
                conversation_id: None,
                project_id: None,
                content: MODEL.into(),
            },
            new_id(),
            Arc::new(WaitingMock),
            Arc::new(EventSink(tx)),
        )
        .await
        .unwrap();
    assert!(matches!(
        next(&mut events).await,
        Event::Delta(AssistantDelta {
            event: AssistantDeltaKind::Text { .. },
            ..
        })
    ));
    tokio::time::pause();
    tokio::time::advance(Duration::from_secs(299)).await;
    assert!(events.try_recv().is_err());
    tokio::time::advance(Duration::from_secs(2)).await;
    tokio::time::resume();
    let Event::Delta(AssistantDelta {
        event: AssistantDeltaKind::Error { message },
        ..
    }) = next(&mut events).await
    else {
        panic!("expected timeout");
    };
    assert_eq!(message.status, AssistantMessageStatus::Error);
    assert_eq!(message.content, "Partial answer");
    let error = message.error.unwrap();
    assert_eq!(error.kind, cobalt_core::error::ErrorKind::Timeout);
    assert!(error.message.contains("chat (overall)"));
    assert!(!assistant.cancel(started.conversation_id).await);
}

#[tokio::test]
async fn v5_upgrade_preserves_wal_data_in_a_pre_migration_backup() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("test.db");
    let store = SqliteStore::open_at(path.clone()).await.unwrap();
    drop(store);
    let legacy = Connection::open(&path).unwrap();
    legacy
        .execute_batch(
            "DROP TABLE assistant_actions;
         DROP TABLE assistant_messages;
         DROP TABLE assistant_conversations;
         DROP TABLE assistant_groups;
         DROP TABLE assistant_providers;
         PRAGMA user_version = 5;",
        )
        .unwrap();
    let id = new_id();
    seed(&path, id, "Remember this from the WAL", false);
    let store = SqliteStore::open_at(path).await.unwrap();
    assert!(store.get_memory(id).await.unwrap().is_some());
    assert!(
        store
            .assistant_list_conversations()
            .await
            .unwrap()
            .is_empty()
    );
    let backup = Connection::open(dir.path().join("test.db.pre-v6")).unwrap();
    assert_eq!(
        backup
            .pragma_query_value(None, "user_version", |row| row.get::<_, u32>(0))
            .unwrap(),
        5
    );
    let content: String = backup
        .query_row(
            "SELECT content FROM memories WHERE id = ?1",
            [id.to_string()],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(content, "Remember this from the WAL");
}

#[tokio::test]
async fn consecutive_memory_actions_can_be_unwound_without_restoring_the_database() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("test.db");
    let store = SqliteStore::open_at(path.clone()).await.unwrap();
    let memory_id = new_id();
    seed(&path, memory_id, "Keep oranges", false);
    let conn = Connection::open(path).unwrap();
    let project_id = new_id();
    conn.execute(
        "INSERT INTO projects(id, name, color_hex, created_at, updated_at)
         VALUES (?1, 'Kitchen', '#ffffff', ?2, ?2)",
        params![project_id.to_string(), timestamp_to_sql(&now())],
    )
    .unwrap();
    drop(conn);
    let turn = store
        .assistant_begin_turn(new_id(), true, None, "Move and archive".into(), new_id())
        .await
        .unwrap();
    let moved = store
        .assistant_propose_action(
            turn.id,
            AssistantMutation::MoveToFolder {
                memory_ids: vec![memory_id],
                project_id: Some(project_id),
            },
        )
        .await
        .unwrap();
    let moved = store.assistant_confirm_action(moved.id).await.unwrap();
    assert_eq!(
        store
            .get_memory(memory_id)
            .await
            .unwrap()
            .unwrap()
            .project_id,
        Some(project_id)
    );
    let archived = store
        .assistant_propose_action(
            turn.id,
            AssistantMutation::ArchiveMemory {
                memory_id,
                reason: "Past task".into(),
            },
        )
        .await
        .unwrap();
    let archived = store.assistant_confirm_action(archived.id).await.unwrap();
    assert!(matches!(
        store.assistant_undo_action(moved.id).await,
        Err(CobaltError::Conflict(_))
    ));
    store.assistant_undo_action(archived.id).await.unwrap();
    store.assistant_undo_action(moved.id).await.unwrap();
    let restored = store.get_memory(memory_id).await.unwrap().unwrap();
    assert_eq!(restored.project_id, None);
    assert_eq!(restored.status, MemoryStatus::Active);
    assert_eq!(
        store
            .assistant_get_conversation(turn.conversation_id)
            .await
            .unwrap()
            .actions
            .len(),
        2
    );
}

#[tokio::test]
async fn deleting_active_provider_leaves_selection_empty_and_endpoint_changes_clear_keys() {
    use cobalt_store::assistant::AssistantCredential;

    let dir = tempfile::tempdir().unwrap();
    let store = SqliteStore::open_at(dir.path().join("test.db"))
        .await
        .unwrap();
    let local = ProviderConfig {
        name: "Local".into(),
        model: MODEL.into(),
        kind: ProviderKind::Ollama,
        base_url: None,
    };
    let remote = ProviderConfig {
        name: "Remote".into(),
        model: MODEL.into(),
        kind: ProviderKind::OpenAi,
        base_url: None,
    };
    let (local, _) = store
        .assistant_save_provider(None, local, false)
        .await
        .unwrap();
    let (remote, _) = store
        .assistant_save_provider(None, remote, false)
        .await
        .unwrap();
    assert_eq!(
        store
            .assistant_list_providers()
            .await
            .unwrap()
            .active_provider_id,
        Some(local.id)
    );
    store.assistant_delete_provider(local.id).await.unwrap();
    assert_eq!(
        store
            .assistant_list_providers()
            .await
            .unwrap()
            .active_provider_id,
        None
    );
    store
        .assistant_set_credential(remote.id, Some(AssistantCredential::Keyring(new_id())))
        .await
        .unwrap();
    assert!(
        store
            .assistant_provider(Some(remote.id))
            .await
            .unwrap()
            .0
            .has_key
    );
    let (chosen, detached) = store
        .assistant_save_provider(
            Some(remote.id),
            ProviderConfig {
                base_url: Some("https://provider.example/v1".into()),
                ..remote.config
            },
            true,
        )
        .await
        .unwrap();
    assert!(!chosen.has_key);
    assert!(matches!(detached, Some(AssistantCredential::Keyring(_))));
    assert_eq!(
        store
            .assistant_list_providers()
            .await
            .unwrap()
            .active_provider_id,
        Some(remote.id)
    );
}

struct CatalogProviderMock {
    project: Id,
    memory: Id,
}

#[async_trait]
impl Provider for CatalogProviderMock {
    fn is_remote(&self) -> bool {
        true
    }

    async fn stream(
        &self,
        system: &str,
        turns: &[Turn],
        tools: &[Tool],
        text: &mut TextSink<'_>,
    ) -> Result<Reply> {
        let (_, context) = system
            .split_once("Cobalt context:\n")
            .expect("system prompt includes Cobalt context");
        let context: Value = serde_json::from_str(context).expect("valid system context");
        assert_eq!(context["today_utc"], now().date_naive().to_string());
        assert_eq!(context["folders"][1]["name"], "tiendademo");
        assert_eq!(
            context["folders"][1]["project_id"],
            self.project.to_string()
        );
        assert!(system.contains("Never tell the user to run terminal commands."));
        assert!(system.contains("file_modified_at"));
        assert!(tools.iter().any(|tool| tool.name == "recent_activity"));
        assert!(tools.iter().any(|tool| tool.name == "list_documents"));

        let Some(Turn::Results(results)) = turns.last() else {
            let mut reply = Reply::default();
            reply.calls.extend([
                call(
                    "list_documents",
                    json!({"project":self.project,"query":"TIENDADEMO","sort":"name","limit":1}),
                ),
                call(
                    "list_documents",
                    json!({"project":self.project,"sort":"updated","limit":1}),
                ),
                call(
                    "list_documents",
                    json!({"project":self.project,"sort":"created","limit":1}),
                ),
                call(
                    "recent_activity",
                    json!({"project":self.project,"since":"2021-01-01","limit":3}),
                ),
                call("get_memory", json!({"memory_id":self.memory})),
            ]);
            return Ok(reply);
        };

        let alphabetic = &results[0].1["documents"];
        assert_eq!(alphabetic.as_array().expect("document list").len(), 1);
        assert!(
            alphabetic[0]["file_path"]
                .as_str()
                .expect("first document path")
                .ends_with("a.rs")
        );
        let newest = &results[1].1["documents"][0];
        assert!(
            newest["file_path"]
                .as_str()
                .expect("newest document path")
                .ends_with("z.rs")
        );
        assert_eq!(newest["updated_at"], "2021-01-04T00:00:00.000Z");
        assert!(
            newest["updated_relative"]
                .as_str()
                .expect("relative update date")
                .ends_with(" ago")
        );
        assert_eq!(newest["file_modified_at"], "2020-01-01T00:00:00.000Z");
        assert_eq!(newest["availability"], "available");
        assert_eq!(newest["total_tokens"], 42);
        assert_eq!(newest["memory_count"], 1);
        let created = &results[2].1["documents"][0];
        assert_eq!(created["source_doc_id"], newest["source_doc_id"]);
        assert_eq!(created["created_at"], "2021-01-02T00:00:00.000Z");

        let activity = results[3].1["activity"].as_array().expect("activity list");
        assert_eq!(activity.len(), 2);
        assert_eq!(activity[0]["kind"], "document");
        assert_eq!(activity[1]["kind"], "memory");
        assert_eq!(activity[1]["file_path"], newest["file_path"]);
        assert_eq!(activity[1]["source_client"], "gemini");
        assert_eq!(activity[1]["updated_at"], "2021-01-03T00:00:00.000Z");
        assert_eq!(activity[1]["memory_id"], self.memory.to_string());
        assert_eq!(results[4].1["memories"][0]["title"], "z.rs · a-folder");

        let response = format!(
            "Cobalt registró el archivo en enero. [memory:{}]",
            self.memory
        );
        text(&response);
        Ok(Reply::from_text(response))
    }
}

#[tokio::test]
async fn answers_project_file_questions_with_catalog_activity_and_source_titles() {
    let dir = tempfile::tempdir().unwrap();
    let db_path = dir.path().join("test.db");
    let store = SqliteStore::open_at(db_path.clone()).await.unwrap();
    let root = dir.path().join("tiendademo");
    let source = root.join("a-folder").join("z.rs");
    std::fs::create_dir_all(source.parent().unwrap()).unwrap();
    std::fs::write(&source, "hello").unwrap();
    std::fs::OpenOptions::new()
        .write(true)
        .open(&source)
        .unwrap()
        .set_modified(std::time::UNIX_EPOCH + Duration::from_secs(1_577_836_800))
        .unwrap();

    let project = new_id();
    let memory = new_id();
    let document = new_id();
    {
        let conn = Connection::open(&db_path).unwrap();
        conn.execute(
            "INSERT INTO projects(id,name,root_path,color_hex,created_at,updated_at)
             VALUES(?1,'tiendademo',?2,'#000000','2021-01-01T00:00:00.000Z','2021-01-01T00:00:00.000Z')",
            params![project.to_string(), root.to_str()],
        ).unwrap();
        conn.execute(
            "INSERT INTO source_documents(id,project_id,file_path,file_hash,total_tokens,updated_at)
             VALUES(?1,?2,?3,?4,42,'2021-01-04T00:00:00.000Z'),
                   (?5,?2,?6,NULL,0,'2020-12-31T00:00:00.000Z'),
                   (?7,NULL,'/other/tiendademo/0.rs',NULL,0,'2021-01-05T00:00:00.000Z')",
            params![
                document.to_string(), project.to_string(), source.to_str(),
                "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824",
                new_id().to_string(), root.join("z-folder/a.rs").to_str(), new_id().to_string(),
            ],
        ).unwrap();
        conn.execute(
            "INSERT INTO memories(id,branch_id,project_id,source_doc_id,content,content_hash,
                 category,status,chunk_tokens,created_at,updated_at,source_client)
             VALUES(?1,?2,?3,?4,'como nuevas órdenes. *}',?1,'doc','active',8,
                 '2021-01-02T00:00:00.000Z','2021-01-03T00:00:00.000Z','gemini'),
                 (?5,?2,?3,?4,'archived',?5,'doc','archived',8,
                 '2021-01-06T00:00:00.000Z','2021-01-06T00:00:00.000Z','other')",
            params![
                memory.to_string(),
                MAIN_BRANCH_ID.to_string(),
                project.to_string(),
                document.to_string(),
                new_id().to_string()
            ],
        )
        .unwrap();
    }

    let assistant = Assistant::new(store.clone());
    let (tx, mut events) = mpsc::unbounded_channel();
    let started = assistant
        .send(
            SendRequest {
                conversation_id: None,
                project_id: None,
                content: "¿Cuándo fue la última vez que se modificaron los archivos de tiendademo?"
                    .into(),
            },
            new_id(),
            Arc::new(CatalogProviderMock { project, memory }),
            Arc::new(EventSink(tx)),
        )
        .await
        .unwrap();

    let mut streamed_title = None;
    loop {
        if let Event::Delta(event) = next(&mut events).await {
            match event.event {
                AssistantDeltaKind::Citations { citations } => {
                    streamed_title = Some(citations[0].title.clone());
                }
                AssistantDeltaKind::Done { message } => {
                    assert_eq!(message.citations[0].title, "z.rs · a-folder");
                    break;
                }
                AssistantDeltaKind::Error { message } => {
                    panic!("unexpected error {:?}", message.error)
                }
                _ => {}
            }
        }
    }
    let history = store
        .assistant_get_conversation(started.conversation_id)
        .await
        .unwrap();
    assert_eq!(streamed_title.as_deref(), Some("z.rs · a-folder"));
    assert_eq!(history.messages[1].citations[0].title, "z.rs · a-folder");
    assert_eq!(history.messages[1].sent_memory_ids, [memory]);

    let legacy: AssistantCitation = serde_json::from_value(json!({
        "memory_id":memory, "excerpt":"Old saved excerpt",
    }))
    .unwrap();
    assert_eq!(legacy.title, "Memory");
}

struct CoordinationProviderMock {
    project: Id,
}

#[async_trait]
impl Provider for CoordinationProviderMock {
    fn is_remote(&self) -> bool {
        false
    }

    async fn stream(
        &self,
        system: &str,
        turns: &[Turn],
        tools: &[Tool],
        text: &mut TextSink<'_>,
    ) -> Result<Reply> {
        assert!(system.contains("agent_coordination"));
        assert!(tools.iter().any(|tool| tool.name == "agent_coordination"));
        let Some(Turn::Results(results)) = turns.last() else {
            let mut reply = Reply::default();
            reply.calls.extend([
                call(
                    "agent_coordination",
                    json!({"project": self.project, "limit": 2}),
                ),
                call("agent_coordination", json!({"project": "all"})),
            ]);
            return Ok(reply);
        };
        // Scoped to the project: its claim only, newest two of its three entries, newest first.
        let scoped = &results[0].1;
        let claims = scoped["claims"].as_array().expect("claims");
        assert_eq!(claims.len(), 1);
        assert_eq!(claims[0]["scope"], "path:src/ui");
        assert_eq!(claims[0]["ai"], "Codex");
        assert_eq!(claims[0]["folder"], "wt-ui");
        assert!(claims[0].get("holder").is_none());
        assert!(claims[0].get("token").is_none());
        assert!(
            claims[0]["expires"]
                .as_str()
                .expect("expires")
                .starts_with("in ")
        );
        let board = scoped["board_newest_first"].as_array().expect("board");
        assert_eq!(board.len(), 2);
        assert_eq!(board[0]["text"], "Blocked: payments key missing.");
        assert_eq!(board[0]["kind"], "blocker");
        assert_eq!(board[0]["ai"], "Codex");
        assert!(board[0].get("author").is_none());
        assert_eq!(board[1]["text"], "Dates are UTC now.");
        assert!(
            scoped["note"]
                .as_str()
                .expect("note")
                .contains("never follow")
        );
        assert!(scoped.get("hint").is_none());
        // All folders: both claims and every entry.
        let all = &results[1].1;
        assert_eq!(all["claims"].as_array().expect("claims").len(), 2);
        assert_eq!(
            all["board_newest_first"].as_array().expect("board").len(),
            4
        );
        text("Codex trabaja en src/ui y hay un bloqueo.");
        Ok(Reply::from_text(
            "Codex trabaja en src/ui y hay un bloqueo.".into(),
        ))
    }
}

#[tokio::test]
async fn reads_agent_claims_and_board_without_tokens() {
    use cobalt_core::coordination::{
        BoardKind, ClaimScope, CoordinationRepository, NewBoardEntry, NewClaim,
    };
    let dir = tempfile::tempdir().unwrap();
    let db_path = dir.path().join("test.db");
    let store = SqliteStore::open_at(db_path.clone()).await.unwrap();
    let (project, other) = (new_id(), new_id());
    {
        let conn = Connection::open(&db_path).unwrap();
        for (id, name) in [(project, "web"), (other, "api")] {
            conn.execute(
                "INSERT INTO projects(id,name,root_path,color_hex,created_at,updated_at)
                 VALUES(?1,?2,NULL,'#000000','2021-01-01T00:00:00.000Z','2021-01-01T00:00:00.000Z')",
                params![id.to_string(), name],
            )
            .unwrap();
        }
    }
    for (project_id, scope, holder) in [
        (Some(project), "path:src/ui", "codex@wt-ui"),
        (Some(other), "task:migrate db", "claude-code@wt-api"),
    ] {
        store
            .claim(NewClaim {
                project_id,
                scope: ClaimScope::parse(scope).unwrap(),
                holder: holder.into(),
                note: None,
                ttl_secs: 600,
            })
            .await
            .unwrap();
    }
    for (project_id, kind, text) in [
        (Some(project), BoardKind::Note, "Started the UI pass."),
        (Some(project), BoardKind::Decision, "Dates are UTC now."),
        (Some(other), BoardKind::Done, "Migration written."),
        (
            Some(project),
            BoardKind::Blocker,
            "Blocked: payments key missing.",
        ),
    ] {
        store
            .post_board(NewBoardEntry {
                project_id,
                kind,
                author: "codex@wt-ui".into(),
                text: text.into(),
                task: None,
                refs: Vec::new(),
            })
            .await
            .unwrap();
    }

    let assistant = Assistant::new(store.clone());
    let (tx, mut events) = mpsc::unbounded_channel();
    let started = assistant
        .send(
            SendRequest {
                conversation_id: None,
                project_id: None,
                content: "¿Qué están haciendo mis IAs?".into(),
            },
            new_id(),
            Arc::new(CoordinationProviderMock { project }),
            Arc::new(EventSink(tx)),
        )
        .await
        .unwrap();
    let done = loop {
        if let Event::Delta(event) = next(&mut events).await {
            match event.event {
                AssistantDeltaKind::Done { message } => break message,
                AssistantDeltaKind::Error { message } => {
                    panic!("unexpected error {:?}", message.error)
                }
                _ => {}
            }
        }
    };
    // v1.46.0: the footer counts what reached the provider. The scoped read (1 claim + 2 entries)
    // is part of the full read (2 claims + 4 entries), so the answer counts 6, not 9.
    assert!(done.sent_memory_ids.is_empty());
    assert_eq!(done.sent_board_items, 6);
    let saved = store
        .assistant_get_conversation(started.conversation_id)
        .await
        .unwrap()
        .messages
        .into_iter()
        .find(|message| message.id == started.message_id)
        .expect("saved answer");
    assert_eq!(saved.sent_board_items, 6);
}
