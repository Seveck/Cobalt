use std::fs;
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use async_trait::async_trait;
use cobalt_core::engine::EmbeddingModelSpec;
use cobalt_core::enums::{HardwareTier, MemoryStatus, TokenEncoding};
use cobalt_core::error::{CobaltError, Result};
use cobalt_core::ids::Id;
use cobalt_core::model::NewProject;
use cobalt_core::traits::{
    BranchRepository, Embedder, IngestService as _, MemoryRepository, ProjectRepository,
    SourceDocumentRepository,
};
use cobalt_core::transfer::{INGEST_STAGE_COMPLETED, IngestRequest};
use cobalt_embeddings::{TiktokenCounter, default_model_spec};
use cobalt_ingest::IngestService;
use cobalt_store::SqliteStore;
use tokio::sync::Notify;

type TestResult = std::result::Result<(), Box<dyn std::error::Error>>;

struct WatcherEmbedderMock(EmbeddingModelSpec);

#[async_trait]
impl Embedder for WatcherEmbedderMock {
    fn spec(&self) -> &EmbeddingModelSpec {
        &self.0
    }

    async fn embed_documents(&self, texts: &[String]) -> Result<Vec<Vec<f32>>> {
        Ok(vec![vec![1.0, 0.0]; texts.len()])
    }

    async fn embed_query(&self, _: &str) -> Result<Vec<f32>> {
        Ok(vec![1.0, 0.0])
    }
}

#[tokio::test]
async fn enabling_folder_watch_reconciles_unwatched_changes_without_restart() -> TestResult {
    check_folder_reconciliation(false).await
}

#[tokio::test]
async fn enabling_project_folder_watch_reconciles_unwatched_changes_after_restart() -> TestResult {
    check_folder_reconciliation(true).await
}

async fn check_folder_reconciliation(restart: bool) -> TestResult {
    let temp = tempfile::Builder::new().prefix("cobalt watch ").tempdir()?;
    let base = dunce::canonicalize(temp.path())?;
    let root = base.join("test files");
    let nested = root.join("nested");
    fs::create_dir_all(&nested)?;
    let edited = root.join("edited.txt");
    let deleted = nested.join("deleted.txt");
    let added = nested.join("added.txt");
    fs::write(&edited, "Original telescope notes.")?;
    fs::write(&deleted, "Old observatory record.")?;

    let mut spec = default_model_spec(HardwareTier::Eco);
    spec.dimensions = 2;
    let tokens = Arc::new(TiktokenCounter::new(TokenEncoding::Cl100kBase));
    let store = Arc::new(
        SqliteStore::open_at(base.join("cobalt.db"))
            .await?
            .with_sqlite_vec(Arc::new(WatcherEmbedderMock(spec)), tokens.clone())
            .await?,
    );
    let startup_scan = Arc::new(Notify::new());
    let ingest = IngestService::with_sqlite_store(store.clone(), tokens).with_watcher_callbacks(
        Arc::new({
            let startup_scan = startup_scan.clone();
            move |progress| {
                if progress.stage == INGEST_STAGE_COMPLETED {
                    startup_scan.notify_one();
                }
            }
        }),
        Arc::new(|_| {}),
    );
    let project_id = if restart {
        Some(
            store
                .create_project(NewProject {
                    name: "Watch re-enable".into(),
                    root_path: Some(root.to_string_lossy().into_owned()),
                    color_hex: None,
                })
                .await?
                .id,
        )
    } else {
        None
    };
    let request = |path: &Path, project_id, watch| IngestRequest {
        paths: vec![path.to_string_lossy().into_owned()],
        project_id,
        watch,
        mark_reusable: false,
        ocr: false,
    };
    let report = ingest
        .ingest_paths(request(&root, project_id, false), Arc::new(|_| {}))
        .await?;
    assert!(report.errors.is_empty(), "{report:?}");
    assert_eq!(report.memories_created, 2, "{report:?}");
    assert!(store.list_watched().await?.is_empty());
    let folder = store
        .find_source_document_by_path(&root.to_string_lossy())
        .await?
        .ok_or("missing folder source after import")?;
    assert!(folder.is_dir);
    let branch = store.active_branch().await?.id;
    let original = active_chunks(&store, branch, &edited).await?;
    assert_eq!(original.len(), 1);
    assert_eq!(original[0].1, "Original telescope notes.");
    let retired = active_chunks(&store, branch, &deleted).await?;
    assert_eq!(retired.len(), 1);
    assert_eq!(retired[0].1, "Old observatory record.");

    // Wait for the startup scan on a separate folder so the Library path has to use
    // the running watcher's refresh, even when the test import finishes quickly.
    let ready_folder = base.join("other").join("watch ready");
    fs::create_dir_all(&ready_folder)?;
    let report = ingest
        .ingest_paths(request(&ready_folder, None, true), Arc::new(|_| {}))
        .await?;
    assert!(report.errors.is_empty(), "{report:?}");
    assert_eq!(store.list_watched().await?.len(), 1);
    ingest.start_watcher().await?;
    tokio::time::timeout(Duration::from_secs(10), startup_scan.notified()).await?;

    let revised_text = "Revised telescope alignment.";
    let added_text = "New stargazing schedule.";
    fs::write(&edited, revised_text)?;
    fs::write(&added, added_text)?;
    fs::remove_file(&deleted)?;
    assert_eq!(active_chunks(&store, branch, &edited).await?, original);
    assert!(active_chunks(&store, branch, &added).await?.is_empty());
    assert_eq!(active_chunks(&store, branch, &deleted).await?, retired);

    store.set_watched(folder.id, true).await?;
    if restart {
        ingest.stop_watcher().await?;
        ingest.start_watcher().await?;
    }

    let mut observed = (false, false, false);
    let result = tokio::time::timeout(Duration::from_secs(10), async {
        loop {
            let edited = active_chunks(&store, branch, &edited).await?;
            let added = active_chunks(&store, branch, &added).await?;
            let deleted = store.get_memory(retired[0].0).await?;
            observed = (
                edited.len() == 1 && edited[0].1 == revised_text,
                added.len() == 1 && added[0].1 == added_text,
                deleted.is_some_and(|memory| {
                    memory.status == MemoryStatus::Archived
                        && memory.version_reason.as_deref() == Some("file deleted")
                }),
            );
            if observed == (true, true, true) {
                return Ok::<(), CobaltError>(());
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    })
    .await;
    ingest.stop_watcher().await?;
    assert!(
        result.is_ok(),
        "watcher timed out: (edited, added, archived) = {observed:?}, watcher issues: {:?}",
        ingest.take_watcher_issues()
    );
    result??;
    Ok(())
}

async fn active_chunks(store: &SqliteStore, branch: Id, path: &Path) -> Result<Vec<(Id, String)>> {
    let Some(doc) = store
        .find_source_document_by_path(&path.to_string_lossy())
        .await?
    else {
        return Ok(Vec::new());
    };
    Ok(store
        .ingested_memories(branch, doc.id, "cobalt-ingest")
        .await?
        .into_iter()
        .map(|memory| (memory.id, memory.content))
        .collect())
}
