use cobalt_core::enums::{ProposalKind, ProposalStatus, TelemetryOperation};
use cobalt_core::ids::{Id, timestamp_from_sql};
use cobalt_core::model::{DeleteSourceReport, Memory, MemorySource, NewBranch, NewMemoryProposal};
use cobalt_core::telemetry::{NewTelemetryEvent, ReturnedItem};
use cobalt_core::traits::{
    BranchRepository, GovernanceService, HandoffRepository, TelemetryRepository,
};

use super::*;

async fn document(store: &SqliteStore, name: &str) -> Id {
    store
        .upsert_source_document(NewSourceDocument {
            project_id: None,
            file_path: name.into(),
            is_dir: false,
            source_type: None,
            file_hash: None,
            total_tokens: 100,
            is_watched: false,
        })
        .await
        .unwrap()
        .id
}

async fn chunk(
    store: &SqliteStore,
    content: &str,
    doc: Id,
    client: Option<&str>,
    branch_id: Option<Id>,
    pin: bool,
) -> Memory {
    store
        .insert_document_chunk(NewMemory {
            source_doc_id: Some(doc),
            source_client: client.map(str::to_owned),
            branch_id,
            is_core_pin: pin,
            ..new_memory(content)
        })
        .await
        .unwrap()
        .memory
}

async fn indexed(store: &SqliteStore, ids: Vec<Id>) -> Vec<bool> {
    let retrieval = store.retrieval().unwrap();
    store
        .db
        .read(move |conn| {
            Ok(retrieval
                .index
                .vectors(conn, &ids)?
                .iter()
                .map(Option::is_some)
                .collect())
        })
        .await
        .unwrap()
}

fn report(memories_deleted: u64, documents_deleted: u64) -> DeleteSourceReport {
    DeleteSourceReport {
        memories_deleted,
        documents_deleted,
        snapshot_id: None,
    }
}

#[tokio::test]
async fn lists_and_deletes_by_source_across_branches_and_statuses() {
    let directory = tempfile::tempdir().unwrap();
    let store = sqlite_store(&directory).await;
    assert!(store.list_memory_sources().await.unwrap().is_empty());
    let branch = store
        .create_branch(NewBranch {
            name: "secondary".into(),
            parent_branch_id: None,
        })
        .await
        .unwrap();
    let known_doc = document(&store, "known.md").await;
    let unknown_doc = document(&store, "unknown.md").await;
    let shared_doc = document(&store, "shared.md").await;
    let empty_doc = document(&store, "empty.md").await;
    let pinned = chunk(
        &store,
        "alpha purgekeyword",
        known_doc,
        Some("codex"),
        None,
        true,
    )
    .await;
    let archived = chunk(
        &store,
        "beta old",
        known_doc,
        Some("codex"),
        Some(branch.id),
        false,
    )
    .await;
    let superseded = chunk(
        &store,
        "shared version",
        shared_doc,
        Some("codex"),
        None,
        false,
    )
    .await;
    let unknown = chunk(&store, "unknown single", unknown_doc, None, None, false).await;
    let unknown_shared = chunk(&store, "unknown shared", shared_doc, None, None, false).await;
    let keeper = chunk(
        &store,
        "alpha keeper",
        shared_doc,
        Some("other"),
        None,
        true,
    )
    .await;
    store.archive_memories(&[archived.id]).await.unwrap();
    let removed = [pinned.id, archived.id, superseded.id];
    let keeper_id = keeper.id;
    store
        .db
        .write(move |conn| {
            conn.execute(
                "UPDATE memories SET status = 'superseded', superseded_by = ?2,
                created_at = '2026-01-03T00:00:00.000Z' WHERE id = ?1",
                params![removed[2].to_string(), keeper_id.to_string()],
            )
            .unwrap();
            conn.execute(
                "UPDATE memories SET created_at = '2026-01-01T00:00:00.000Z' WHERE id IN (?1, ?2)",
                params![removed[0].to_string(), removed[1].to_string()],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO memory_edges (source_id, target_id, edge_type)
             VALUES (?1, ?2, 'same_project'), (?2, ?1, 'same_project')",
                params![removed[0].to_string(), keeper_id.to_string()],
            )
            .unwrap();
            Ok(())
        })
        .await
        .unwrap();

    let sources = store.list_memory_sources().await.unwrap();
    assert_eq!(
        sources[0],
        MemorySource {
            source_client: Some("codex".into()),
            memories: 3,
            documents: 1,
            first_at: Some(timestamp_from_sql("2026-01-01T00:00:00.000Z").unwrap()),
            last_at: Some(timestamp_from_sql("2026-01-03T00:00:00.000Z").unwrap()),
        }
    );
    assert_eq!(
        sources
            .iter()
            .map(|s| (s.source_client.as_deref(), s.memories, s.documents))
            .collect::<Vec<_>>(),
        [(Some("codex"), 3, 1), (None, 2, 1), (Some("other"), 1, 0)]
    );

    let mut proposals = Vec::new();
    for memory in [&pinned, &keeper] {
        let proposal = store
            .add_proposal(NewMemoryProposal {
                project_id: None,
                client_name: "test".into(),
                kind: ProposalKind::Decision,
                content: memory.content.clone(),
                evidence: None,
            })
            .await
            .unwrap()
            .unwrap();
        store
            .set_proposal_status(proposal.id, ProposalStatus::Accepted, Some(memory.id))
            .await
            .unwrap();
        proposals.push(proposal.id);
    }
    let event = store
        .record_event(NewTelemetryEvent {
            client_name: "test".into(),
            operation: TelemetryOperation::Read,
            query_text: Some("alpha".into()),
            returned_items: [&pinned, &keeper, &unknown]
                .into_iter()
                .map(|memory| ReturnedItem {
                    memory_id: memory.id,
                    source_doc_id: memory.source_doc_id,
                    similarity_score: 0.9,
                    chunk_tokens: memory.chunk_tokens,
                    content_snapshot: Some(memory.content.clone()),
                })
                .collect(),
            injected_tokens: 10,
            output_tokens_saved: 0,
            latency_ms: 25,
            project_id: None,
        })
        .await
        .unwrap();

    let ids = [
        pinned.id,
        archived.id,
        superseded.id,
        keeper.id,
        unknown.id,
        unknown_shared.id,
    ];
    assert_eq!(indexed(&store, ids.to_vec()).await, [true; 6]);
    assert_eq!(
        store
            .delete_memory_source(Some("codex".into()))
            .await
            .unwrap(),
        report(3, 1)
    );
    for id in removed {
        assert!(store.get_memory(id).await.unwrap().is_none());
    }
    assert_eq!(
        store.get_memory(keeper.id).await.unwrap(),
        Some(keeper.clone())
    );
    assert_eq!(
        indexed(&store, ids.to_vec()).await,
        [false, false, false, true, true, true]
    );
    assert!(
        store
            .get_source_document(known_doc)
            .await
            .unwrap()
            .is_none()
    );
    for id in [shared_doc, unknown_doc, empty_doc] {
        assert!(store.get_source_document(id).await.unwrap().is_some());
    }
    assert!(store.get_proposal(proposals[0]).await.unwrap().is_none());
    assert_eq!(
        store
            .get_proposal(proposals[1])
            .await
            .unwrap()
            .unwrap()
            .memory_id,
        Some(keeper.id)
    );
    store
        .db
        .read(|conn| {
            for sql in [
                "SELECT count(*) FROM memory_edges WHERE edge_type = 'same_project'",
                "SELECT count(*) FROM memories_fts WHERE memories_fts MATCH 'purgekeyword'",
            ] {
                assert_eq!(
                    conn.query_row(sql, [], |row| row.get::<_, i64>(0)).unwrap(),
                    0
                );
            }
            Ok(())
        })
        .await
        .unwrap();

    assert_eq!(
        store.delete_memory_source(None).await.unwrap(),
        report(2, 1)
    );
    assert_eq!(
        store.delete_memory_source(None).await.unwrap(),
        report(0, 0)
    );
    assert!(
        store
            .get_source_document(unknown_doc)
            .await
            .unwrap()
            .is_none()
    );
    assert!(
        store
            .get_source_document(shared_doc)
            .await
            .unwrap()
            .is_some()
    );
    assert_eq!(
        indexed(&store, ids.to_vec()).await,
        [false, false, false, true, false, false]
    );
    let mut expected_event = event;
    expected_event
        .returned_items
        .retain(|item| item.memory_id == keeper.id);
    assert_eq!(
        store.get_telemetry_log(expected_event.id).await.unwrap(),
        Some(expected_event)
    );
    let search = store
        .search(search_request("alpha purgekeyword"))
        .await
        .unwrap();
    assert_eq!(
        search
            .hits
            .iter()
            .map(|hit| hit.memory.id)
            .collect::<Vec<_>>(),
        [keeper.id]
    );
    assert!(search.core_rules.iter().all(|rule| rule.id == keeper.id));
}

#[tokio::test]
async fn usearch_source_delete_rolls_back_and_removes_persisted_vectors_on_retry() {
    let directory = tempfile::tempdir().unwrap();
    let store = SqliteStore::open_at(directory.path().join("cobalt.db"))
        .await
        .unwrap()
        .with_usearch(
            Arc::new(DeterministicEmbedderMock::new()),
            Arc::new(TiktokenCounter::new(TokenEncoding::Cl100kBase)),
        )
        .await
        .unwrap();
    let doc = document(&store, "usearch.md").await;
    let kept = store
        .save_memory(new_memory("alpha keeper"))
        .await
        .unwrap()
        .memory;
    let removed = chunk(&store, "alpha source", doc, Some("codex"), None, false).await;
    let ids = vec![removed.id, kept.id];
    store
        .db
        .write(|conn| {
            conn.execute_batch(
                "CREATE TRIGGER reject_source_delete BEFORE DELETE ON source_documents
             BEGIN SELECT RAISE(ABORT, 'source deletion rejected'); END;",
            )
            .unwrap();
            Ok(())
        })
        .await
        .unwrap();

    assert!(
        store
            .delete_memory_source(Some("codex".into()))
            .await
            .is_err()
    );
    assert!(store.get_memory(removed.id).await.unwrap().is_some());
    assert_eq!(indexed(&store, ids.clone()).await, [true, true]);
    store
        .db
        .write(|conn| {
            conn.execute_batch("DROP TRIGGER reject_source_delete")
                .unwrap();
            Ok(())
        })
        .await
        .unwrap();

    assert_eq!(
        store
            .delete_memory_source(Some("codex".into()))
            .await
            .unwrap(),
        report(1, 1)
    );
    assert_eq!(indexed(&store, ids).await, [false, true]);
    let search = store.search(search_request("alpha source")).await.unwrap();
    assert_eq!(
        search
            .hits
            .iter()
            .map(|hit| hit.memory.id)
            .collect::<Vec<_>>(),
        [kept.id]
    );
}
