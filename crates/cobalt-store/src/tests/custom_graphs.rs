use cobalt_core::enums::{MemoryCategory, MemoryStatus, SourceType};
use cobalt_core::error::CobaltError;
use cobalt_core::graph::{GraphLink, GraphRowQuery, SavedGraph};
use cobalt_core::ids::{Id, MAIN_BRANCH_ID, Timestamp, new_id, timestamp_from_sql};
use cobalt_core::traits::{GraphRepository, SnapshotRepository};
use rusqlite::params;

use super::SqliteStore;
use crate::SCHEMA_VERSION;

fn day(day: u8) -> Timestamp {
    timestamp_from_sql(&format!("2026-11-{day:02}T00:00:00.000Z")).unwrap()
}

fn query() -> GraphRowQuery {
    GraphRowQuery {
        limit: 100,
        ..Default::default()
    }
}

async fn row_ids(store: &SqliteStore, query: GraphRowQuery) -> Vec<Id> {
    store
        .graph_rows(query)
        .await
        .unwrap()
        .into_iter()
        .map(|row| row.id)
        .collect()
}

#[tokio::test]
async fn graph_rows_filter_scope_metadata_and_activity() {
    let dir = tempfile::tempdir().unwrap();
    let store = SqliteStore::open_at(dir.path().join("cobalt.db"))
        .await
        .unwrap();
    let [
        a,
        b,
        global,
        archived,
        superseded,
        encrypted,
        side,
        split_range,
    ] = std::array::from_fn(|_| new_id());
    let [project, other_project, branch, doc] = std::array::from_fn(|_| new_id());

    store
        .db
        .write(move |conn| {
            let main = MAIN_BRANCH_ID.to_string();
            let stamp = "2026-11-01T00:00:00.000Z";
            conn.execute(
                "INSERT INTO branches (id, name, created_at) VALUES (?1, 'side', ?2)",
                params![branch.to_string(), stamp],
            )
            .unwrap();
            for (id, name) in [(project, "Project"), (other_project, "Other")] {
                conn.execute(
                    "INSERT INTO projects (id, name, color_hex, created_at, updated_at)
                 VALUES (?1, ?2, '#123456', ?3, ?3)",
                    params![id.to_string(), name, stamp],
                )
                .unwrap();
            }
            conn.execute(
                "INSERT INTO source_documents (id, project_id, file_path, source_type, updated_at)
             VALUES (?1, ?2, '/project/lib.rs', 'rs', ?3)",
                params![doc.to_string(), project.to_string(), stamp],
            )
            .unwrap();
            for (id, scope, status, created, updated) in [
                (a, Some(project), "active", 2, 4),
                (b, Some(other_project), "active", 1, 2),
                (global, None, "active", 1, 3),
                (archived, Some(project), "archived", 2, 2),
                (superseded, Some(project), "superseded", 5, 5),
                (encrypted, Some(project), "active", 6, 6),
                (side, Some(project), "active", 7, 7),
                (split_range, Some(project), "active", 1, 4),
            ] {
                let protected = id == encrypted;
                conn.execute(
                    "INSERT INTO memories (
                    id, branch_id, project_id, source_doc_id, content, content_hash,
                    source_type, category, source_client, status, is_encrypted, ciphertext, nonce,
                    hit_count, reuse_count, relevance_score, chunk_tokens, created_at, updated_at
                 ) VALUES (?1, ?2, ?3, ?4, ?5, 'hash', ?6, ?7, ?8, ?9, ?10, ?11, ?11,
                           3, 2, 0.5, 1, ?12, ?13)",
                    params![
                        id.to_string(),
                        if id == side {
                            branch.to_string()
                        } else {
                            main.clone()
                        },
                        scope.map(|id| id.to_string()),
                        (id == a).then(|| doc.to_string()),
                        if protected { "" } else { "test" },
                        if [a, b].contains(&id) { "rs" } else { "note" },
                        if [a, global].contains(&id) {
                            "code"
                        } else {
                            "note"
                        },
                        (id != split_range).then_some(if id == global {
                            "gemini-cli"
                        } else {
                            "claude-code"
                        }),
                        status,
                        protected,
                        protected.then_some(&[0_u8][..]),
                        cobalt_core::ids::timestamp_to_sql(&day(created)),
                        cobalt_core::ids::timestamp_to_sql(&day(updated)),
                    ],
                )
                .unwrap();
            }
            Ok(())
        })
        .await
        .unwrap();

    assert_eq!(row_ids(&store, query()).await, [a, split_range, global, b]);
    assert_eq!(
        row_ids(
            &store,
            GraphRowQuery {
                include_archived: true,
                ..query()
            }
        )
        .await,
        [a, split_range, global, b, archived]
    );
    assert_eq!(
        row_ids(
            &store,
            GraphRowQuery {
                branch_id: Some(branch),
                ..query()
            }
        )
        .await,
        [side]
    );
    assert_eq!(
        row_ids(
            &store,
            GraphRowQuery {
                limit: 1,
                ..query()
            }
        )
        .await,
        [a]
    );
    assert!(
        row_ids(
            &store,
            GraphRowQuery {
                limit: 0,
                ..query()
            }
        )
        .await
        .is_empty()
    );
    assert_eq!(
        row_ids(
            &store,
            GraphRowQuery {
                include_global: true,
                ..query()
            }
        )
        .await,
        [global]
    );
    assert_eq!(
        row_ids(
            &store,
            GraphRowQuery {
                project_ids: vec![project],
                ..query()
            }
        )
        .await,
        [a, split_range]
    );
    assert_eq!(
        row_ids(
            &store,
            GraphRowQuery {
                project_ids: vec![project],
                include_global: true,
                ..query()
            }
        )
        .await,
        [a, split_range, global]
    );

    for (filter, expected) in [
        (
            GraphRowQuery {
                categories: vec![MemoryCategory::Code],
                ..query()
            },
            [a, global],
        ),
        (
            GraphRowQuery {
                source_types: vec![SourceType::Rs],
                ..query()
            },
            [a, b],
        ),
        (
            GraphRowQuery {
                clients: vec!["claude-code".into()],
                ..query()
            },
            [a, b],
        ),
    ] {
        assert_eq!(row_ids(&store, filter).await, expected);
    }

    let rows = store
        .graph_rows(GraphRowQuery {
            categories: vec![MemoryCategory::Code],
            source_types: vec![SourceType::Rs],
            clients: vec!["claude-code".into(), "a client with 'quotes'".into()],
            ..query()
        })
        .await
        .unwrap();
    assert_eq!(rows.len(), 1);
    let row = &rows[0];
    assert_eq!(row.id, a);
    assert_eq!(row.project_id, Some(project));
    assert_eq!(row.source_doc_id, Some(doc));
    assert_eq!(row.file_path.as_deref(), Some("/project/lib.rs"));
    assert_eq!(row.category, MemoryCategory::Code);
    assert_eq!(row.source_type, SourceType::Rs);
    assert_eq!(row.source_client.as_deref(), Some("claude-code"));
    assert_eq!(row.status, MemoryStatus::Active);
    assert_eq!((row.created_at, row.updated_at), (day(2), day(4)));
    assert_eq!(
        (
            row.hit_count,
            row.reuse_count,
            row.relevance_score,
            row.chunk_tokens
        ),
        (3, 2, 0.5, 1)
    );

    assert_eq!(
        row_ids(
            &store,
            GraphRowQuery {
                since: Some(day(2)),
                until: Some(day(3)),
                ..query()
            }
        )
        .await,
        [a, b]
    );
    assert_eq!(
        row_ids(
            &store,
            GraphRowQuery {
                since: Some(day(2) + chrono::TimeDelta::nanoseconds(1)),
                until: Some(day(3)),
                ..query()
            }
        )
        .await,
        Vec::<Id>::new()
    );
    assert_eq!(
        row_ids(
            &store,
            GraphRowQuery {
                since: Some(day(3)),
                ..query()
            }
        )
        .await,
        [a, split_range, global]
    );
    assert_eq!(
        row_ids(
            &store,
            GraphRowQuery {
                until: Some(day(2)),
                ..query()
            }
        )
        .await,
        [split_range, global, b]
    );
    assert!(
        row_ids(
            &store,
            GraphRowQuery {
                memory_ids: Some(vec![]),
                ..query()
            }
        )
        .await
        .is_empty()
    );
    let mut ids = vec![a, a, global, side];
    ids.extend((0..49_996).map(|_| new_id()));
    assert_eq!(
        row_ids(
            &store,
            GraphRowQuery {
                memory_ids: Some(ids),
                ..query()
            }
        )
        .await,
        [a, global]
    );

    store
        .db
        .write(move |conn| {
            conn.execute("UPDATE branches SET is_active = 0 WHERE is_active = 1", [])
                .unwrap();
            conn.execute(
                "UPDATE branches SET is_active = 1 WHERE id = ?1",
                [branch.to_string()],
            )
            .unwrap();
            Ok(())
        })
        .await
        .unwrap();
    assert_eq!(row_ids(&store, query()).await, [side]);
}

#[tokio::test]
async fn graph_links_cap_both_ends_in_strength_order() {
    let dir = tempfile::tempdir().unwrap();
    let store = SqliteStore::open_at(dir.path().join("cobalt.db"))
        .await
        .unwrap();
    let [a, b, c, d, outside] = std::array::from_fn(|_| new_id());
    store.db.write(move |conn| {
        for id in [a, b, c, d, outside] {
            conn.execute(
                "INSERT INTO memories (id, branch_id, content, content_hash, category, chunk_tokens, created_at, updated_at)
                 VALUES (?1, ?2, 'link', 'hash', 'note', 1, ?3, ?3)",
                params![id.to_string(), MAIN_BRANCH_ID.to_string(), "2026-11-01T00:00:00.000Z"],
            ).unwrap();
        }
        for (source, target, kind, weight) in [
            (outside, c, "semantic", 1.0),
            (a, outside, "semantic", 1.0),
            (a, d, "same_project", 1.0),
            (a, b, "semantic", 0.9),
            (c, b, "semantic", 0.8),
            (a, d, "semantic", 0.7),
            (c, d, "semantic", 0.6),
        ] {
            conn.execute("INSERT INTO memory_edges VALUES (?1, ?2, ?3, ?4)",
                params![source.to_string(), target.to_string(), kind, weight]).unwrap();
        }
        Ok(())
    }).await.unwrap();

    let ids = vec![a, b, c, d, b];
    let links = store.graph_links(ids.clone(), 1).await.unwrap();
    assert_eq!(links.len(), 2);
    assert_eq!(
        links
            .into_iter()
            .map(|GraphLink { a, b, weight }| (a, b, weight))
            .collect::<Vec<_>>(),
        [(a, b, 0.9), (c, d, 0.6)],
    );
    assert_eq!(store.graph_links(ids.clone(), 2).await.unwrap().len(), 4);
    assert!(store.graph_links(ids, 0).await.unwrap().is_empty());
    assert!(store.graph_links(vec![a], 1).await.unwrap().is_empty());
}

fn graph() -> SavedGraph {
    SavedGraph {
        spec: serde_json::from_value(serde_json::json!({
            "version": 1, "id": "project-tree", "title": "Project tree",
            "arrange": { "kind": "tree" }
        }))
        .unwrap(),
        created_by: "claude-code".into(),
        created_at: day(1),
        updated_at: day(1),
    }
}

#[tokio::test]
async fn saved_graph_crud_and_snapshot_restore() {
    let dir = tempfile::tempdir().unwrap();
    let store = SqliteStore::open_at(dir.path().join("cobalt.db"))
        .await
        .unwrap();
    let original = graph();
    let id = original.spec.id.clone();
    assert_eq!(
        store.save_graph(original.clone(), false).await.unwrap(),
        original
    );
    assert_eq!(
        store.list_saved_graphs().await.unwrap(),
        std::slice::from_ref(&original)
    );
    let snapshot = store.create_snapshot("With saved graph").await.unwrap();

    let mut replacement = original.clone();
    replacement.spec.title = "Updated project tree".into();
    replacement.created_by = "gemini-cli".into();
    replacement.created_at = day(2);
    replacement.updated_at = day(2);
    assert!(matches!(
        store.save_graph(replacement.clone(), false).await,
        Err(CobaltError::Conflict(_))
    ));
    assert_eq!(
        store.get_saved_graph(id.clone()).await.unwrap(),
        Some(original.clone())
    );
    let replaced = store.save_graph(replacement.clone(), true).await.unwrap();
    assert_eq!(replaced.spec, replacement.spec);
    assert_eq!(replaced.updated_at, replacement.updated_at);
    assert_eq!(replaced.created_by, original.created_by);
    assert_eq!(replaced.created_at, original.created_at);
    assert_eq!(
        store.get_saved_graph(id.clone()).await.unwrap(),
        Some(replaced)
    );
    assert!(store.delete_saved_graph(id.clone()).await.unwrap());
    assert!(!store.delete_saved_graph(id.clone()).await.unwrap());
    assert!(store.get_saved_graph(id).await.unwrap().is_none());
    assert!(store.list_saved_graphs().await.unwrap().is_empty());

    store.restore_snapshot(snapshot.id).await.unwrap();
    assert_eq!(store.list_saved_graphs().await.unwrap(), [original]);
}

#[tokio::test]
async fn version_seven_migrates_without_a_snapshot() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("cobalt.db");
    let store = SqliteStore::open_at(path.clone()).await.unwrap();
    let memory = new_id();
    store
        .db
        .write(move |conn| {
            conn.execute_batch(
                "DROP TABLE saved_graphs;
             DROP TABLE claims;
             DROP TABLE board_entries;
             DROP INDEX idx_memories_graph_activity;
             DROP INDEX idx_memories_graph_created;
             DROP INDEX idx_memories_graph_updated;
             PRAGMA user_version = 7;",
            )
            .unwrap();
            conn.execute(
                "INSERT INTO memories (id, branch_id, content, content_hash, category, chunk_tokens, created_at, updated_at)
                 VALUES (?1, ?2, 'existing', 'hash', 'note', 1, ?3, ?3)",
                params![memory.to_string(), MAIN_BRANCH_ID.to_string(), "2026-11-01T00:00:00.000Z"],
            ).unwrap();
            Ok(())
        })
        .await
        .unwrap();
    drop(store);

    let store = SqliteStore::open_at(path.clone()).await.unwrap();
    store.db.write(|conn| {
        assert_eq!(conn.pragma_query_value(None, "user_version", |row| row.get::<_, u32>(0)).unwrap(), SCHEMA_VERSION);
        let error = conn.execute(
            "INSERT INTO saved_graphs VALUES ('bad', 'invalid json', 'claude-code', 'now', 'now')", []
        ).unwrap_err();
        assert!(matches!(error, rusqlite::Error::SqliteFailure(failure, _)
            if failure.extended_code.get() == rusqlite::ffi::SQLITE_CONSTRAINT_CHECK));
        Ok(())
    }).await.unwrap();
    assert!(store.list_snapshots().await.unwrap().is_empty());
    assert!(!path.with_extension("db.pre-v8").exists());
    assert_eq!(row_ids(&store, query()).await, [memory]);
    let graph = graph();
    assert_eq!(store.save_graph(graph.clone(), false).await.unwrap(), graph);
}
