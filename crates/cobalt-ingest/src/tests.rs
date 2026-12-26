use std::io::{Cursor, Read};
use std::path::Path;
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::{Duration, Instant};

use async_trait::async_trait;
use cobalt_core::engine::EmbeddingModelSpec;
use cobalt_core::enums::{
    HardwareTier, MemoryCategory, MemoryChangeKind, MemoryStatus, PastLifeSource, ProposalKind,
    ProposalStatus, SourceType, TelemetryOperation, TokenEncoding,
};
use cobalt_core::error::{CobaltError, Result};
use cobalt_core::model::{
    GraphQuery, NewHandoff, NewMemory, NewProject, NewSourceDocument, SourceDocument,
    SourceLocation, UpdateMemoryRequest,
};
use cobalt_core::search::{LibraryFilter, VectorFilter};
use cobalt_core::telemetry::{NewTelemetryEvent, ReturnedItem, TelemetryQuery};
use cobalt_core::traits::{
    BranchRepository, ConfigRepository, Embedder, HandoffRepository, IngestService as _,
    MemoryRepository, ProjectRepository, SearchService, SnapshotRepository,
    SourceDocumentRepository, TelemetryRepository, TokenCounter, VectorStore,
};
use cobalt_core::transfer::*;
use cobalt_embeddings::{TiktokenCounter, default_model_spec};
use cobalt_store::{SqliteStore, SqliteVec};
use serde_json::json;
use tokio::sync::{mpsc, oneshot};

use crate::IngestService;
use crate::documents::{
    FileRead, chunks, digest, looks_generated, quiet_progress, read_file, read_text_document,
};
use crate::jobs::Cancellation;

type EmbeddingCall = (usize, oneshot::Sender<()>);

struct IngestEmbedderMock {
    spec: EmbeddingModelSpec,
    calls: Option<mpsc::UnboundedSender<EmbeddingCall>>,
    /// Receives, for each document embedding, whether it ran as background work.
    priorities: Option<mpsc::UnboundedSender<bool>>,
}

#[async_trait]
impl Embedder for IngestEmbedderMock {
    fn spec(&self) -> &EmbeddingModelSpec {
        &self.spec
    }
    async fn embed_documents(&self, texts: &[String]) -> Result<Vec<Vec<f32>>> {
        if let Some(priorities) = &self.priorities {
            priorities.send(cobalt_embeddings::is_background()).unwrap();
        }
        if let Some(calls) = &self.calls {
            let (release, wait) = oneshot::channel();
            calls.send((texts.len(), release)).unwrap();
            wait.await.unwrap();
        }
        Ok(vec![vec![1.0, 0.0]; texts.len()])
    }
    async fn embed_query(&self, _: &str) -> Result<Vec<f32>> {
        Ok(vec![1.0, 0.0])
    }
}

async fn setup(
    dir: &Path,
    model: &str,
) -> (Arc<SqliteStore>, IngestService, Arc<dyn TokenCounter>) {
    setup_with_embedder_gate(dir, model, None).await
}

async fn setup_with_embedder_gate(
    dir: &Path,
    model: &str,
    calls: Option<mpsc::UnboundedSender<EmbeddingCall>>,
) -> (Arc<SqliteStore>, IngestService, Arc<dyn TokenCounter>) {
    setup_with_embedder(dir, model, |spec| IngestEmbedderMock {
        spec,
        calls,
        priorities: None,
    })
    .await
}

async fn setup_with_embedder(
    dir: &Path,
    model: &str,
    embedder: impl FnOnce(EmbeddingModelSpec) -> IngestEmbedderMock,
) -> (Arc<SqliteStore>, IngestService, Arc<dyn TokenCounter>) {
    let mut spec = default_model_spec(HardwareTier::Eco);
    spec.id = model.into();
    spec.dimensions = 2;
    let tokens: Arc<dyn TokenCounter> = Arc::new(TiktokenCounter::new(TokenEncoding::Cl100kBase));
    let store = Arc::new(
        SqliteStore::open_at(dir.join("cobalt.db"))
            .await
            .unwrap()
            .with_sqlite_vec(Arc::new(embedder(spec)), tokens.clone())
            .await
            .unwrap(),
    );
    let mut settings = store.load_settings().await.unwrap();
    settings.embedding_model_id = model.into();
    settings.chunking.max_chunk_tokens = 16;
    settings.chunking.overlap_tokens = 4;
    store.save_settings(&settings).await.unwrap();
    let mut ingest = IngestService::with_sqlite_store(store.clone(), tokens.clone());
    Arc::get_mut(&mut ingest.inner).unwrap().global_ignore = Some(dir.join("ignore-config"));
    (store, ingest, tokens)
}

fn path(path: &Path) -> String {
    path.to_str().unwrap().into()
}

fn req(pathname: &Path) -> IngestRequest {
    IngestRequest {
        paths: vec![path(pathname)],
        project_id: None,
        watch: false,
        mark_reusable: false,
        ocr: true,
    }
}

fn memory(content: &str) -> NewMemory {
    NewMemory {
        content: content.into(),
        category: MemoryCategory::Decision,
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

#[test]
fn chunking_stays_bounded_with_unicode_and_overlap() {
    let tokens = TiktokenCounter::new(TokenEncoding::Cl100kBase);
    let text = "alpha beta gamma delta epsilon zeta eta theta iota kappa 🦊 おはようございます";
    let chunks = chunks(&tokens, text, 8, 3, &Cancellation::default()).unwrap();
    assert!(chunks.len() >= 3);
    assert!(chunks.iter().all(|chunk| tokens.count(chunk) <= 8));
    assert!(chunks.windows(2).any(|pair| {
        pair[0]
            .split_whitespace()
            .last()
            .is_some_and(|word| pair[1].contains(word))
    }));
    assert!(chunks.last().unwrap().ends_with("ございます"));
}

#[test]
fn chunking_preserves_word_boundaries_in_spanish_markdown_and_code() {
    let text = concat!(
        "Captura base temporal para revisión. Toma rápida en salón.\r\n \r\n",
        "🦊 Estructura del proyecto y configuración adicional.\n",
        "├── módulos\n",
        "└── documentación\n\n",
        "```rust\n",
        "let configuración = preparar(\"ámbito\");\n",
        "assert_eq!(configuración, opción);\n",
        "```",
    );
    for &encoding in TokenEncoding::ALL {
        let tokens = TiktokenCounter::new(encoding);
        for overlap in [0, 6] {
            let result = chunks(&tokens, text, 18, overlap, &Cancellation::default()).unwrap();
            assert!(result.len() >= 3);
            let mut previous = 0;
            for chunk in result {
                assert!(tokens.count(&chunk) <= 18, "{chunk:?}");
                let (start, _) = text
                    .match_indices(&chunk)
                    .find(|&(start, _)| start == 0 || text[..start].ends_with(char::is_whitespace))
                    .unwrap_or_else(|| panic!("chunk begins inside a word: {chunk:?}"));
                let end = start + chunk.len();
                assert!(end == text.len() || text[end..].starts_with(char::is_whitespace));
                assert!(end > previous);
                if start < previous {
                    assert!(tokens.count(&text[start..previous]) <= overlap);
                } else {
                    assert!(text[previous..start].trim().is_empty());
                }
                previous = end;
            }
            assert_eq!(previous, text.len());
        }
    }
}

#[test]
fn chunking_prefers_paragraphs_then_lines_then_sentences() {
    let tokens = TiktokenCounter::new(TokenEncoding::Cl100kBase);
    for (separator, preferred) in [
        ("\r\n \r\n", "Primera sección."),
        ("\n", "Primera sección."),
        (" ", "Primera sección."),
    ] {
        let text = format!("Primera sección.{separator}segunda parte con más palabras");
        let max = tokens.count(&format!("Primera sección.{separator}segunda parte"));
        let result = chunks(&tokens, &text, max, 0, &Cancellation::default()).unwrap();
        assert_eq!(result[0], preferred, "{separator:?}");
    }
    let word = "electroencefalografista";
    let error = chunks(&tokens, word, 1, 0, &Cancellation::default()).unwrap_err();
    assert!(matches!(error, CobaltError::InvalidInput(_)));
}

#[tokio::test]
async fn code_and_markdown_keep_original_lines_and_reusable_locations() {
    let dir = tempfile::tempdir().unwrap();
    let (store, ingest, _) = setup(dir.path(), "test").await;
    let code = dir.path().join("status.rs");
    let markdown = dir.path().join("guide.md");
    std::fs::write(
        &code,
        "\u{feff}\r\n\r\nfn status() -> bool {\r\n    true\r\n}\r\n",
    )
    .unwrap();
    std::fs::write(
        &markdown,
        "\n# Setup\n\nContact team@cobalt.invalid.\n\nRestart service after configuration.\n",
    )
    .unwrap();
    let assets = |id| LibraryFilter {
        limit: Some(20),
        source_types: vec![id],
        ..Default::default()
    };
    for (file, kind) in [(&code, SourceType::Rs), (&markdown, SourceType::Md)] {
        let report = ingest
            .ingest_paths(
                IngestRequest {
                    mark_reusable: true,
                    ..req(file)
                },
                quiet_progress(),
            )
            .await
            .unwrap();
        assert!(report.errors.is_empty(), "{report:?}");
        for asset in store.list_library(assets(kind)).await.unwrap() {
            let row = store.get_memory(asset.memory_id).await.unwrap().unwrap();
            let location = row.location.unwrap();
            assert_eq!(asset.location, Some(location));
            assert_eq!(location.page_start, None);
            let lines = match row.content.as_str() {
                "fn status() -> bool {\r\n    true\r\n}" => (3, 5),
                "# Setup" => (2, 2),
                "# Setup\n\nContact [REDACTED:email]." => (2, 4),
                "# Setup\n\nContact [REDACTED:email].\n\nRestart service after configuration." => {
                    (2, 6)
                }
                "Contact [REDACTED:email].\n\nRestart service after configuration." => (4, 6),
                "Contact [REDACTED:email]." => (4, 4),
                "Restart service after configuration." => (6, 6),
                content => panic!("unexpected chunk: {content:?}"),
            };
            assert_eq!(
                (location.line_start, location.line_end),
                (Some(lines.0), Some(lines.1))
            );
        }
    }

    let prior = store
        .list_library(assets(SourceType::Rs))
        .await
        .unwrap()
        .pop()
        .unwrap();
    assert_eq!(prior.location.unwrap().line_start, Some(3));
    std::fs::write(&code, "\nfn status() -> bool {\r\n    true\r\n}\r\n").unwrap();
    let report = ingest
        .ingest_paths(req(&code), quiet_progress())
        .await
        .unwrap();
    assert!(report.errors.is_empty(), "{report:?}");
    assert_eq!(report.memories_created, 0);
    let moved = store
        .get_memory(prior.memory_id)
        .await
        .unwrap()
        .unwrap()
        .location
        .unwrap();
    assert_eq!((moved.line_start, moved.line_end), (Some(2), Some(4)));
}

#[tokio::test]
async fn watcher_backfills_matching_legacy_source_without_embedding_or_snapshot() {
    let dir = tempfile::tempdir().unwrap();
    let (store, ingest, tokens) = setup(dir.path(), "test").await;
    let root = dunce::canonicalize(dir.path()).unwrap();
    let legacy = "Guide title\n\nLegacy chunk text.\n";
    let mut ids = Vec::new();
    for (name, disk) in [
        ("match.md", legacy),
        ("changed.md", "\nLegacy chunk text.\n"),
    ] {
        let filename = root.join(name);
        std::fs::write(&filename, disk).unwrap();
        let doc = store
            .upsert_source_document(NewSourceDocument {
                project_id: None,
                file_path: path(&filename),
                is_dir: false,
                source_type: Some(SourceType::Md),
                file_hash: Some(digest(legacy.as_bytes())),
                total_tokens: tokens.count(legacy) as i64,
                is_watched: false,
            })
            .await
            .unwrap();
        let chunk = store
            .insert_document_chunk(NewMemory {
                source_doc_id: Some(doc.id),
                source_client: Some("cobalt-ingest".into()),
                ..memory("Legacy chunk text.")
            })
            .await
            .unwrap()
            .memory;
        assert_eq!(chunk.location, None);
        ids.push(chunk.id);
    }
    // Open without a retrieval engine so any attempt to re-embed fails.
    drop(ingest);
    drop(store);
    let store = Arc::new(SqliteStore::open_at(root.join("cobalt.db")).await.unwrap());
    let ingest = IngestService::with_sqlite_store(store.clone(), tokens);
    let cancelled = Cancellation::default();
    cancelled.cancel();
    ingest.inner.backfill_locations(&cancelled).await.unwrap();
    assert_eq!(
        store.get_memory(ids[0]).await.unwrap().unwrap().location,
        None
    );
    ingest.start_watcher().await.unwrap();
    tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            if store
                .get_memory(ids[0])
                .await
                .unwrap()
                .unwrap()
                .location
                .is_some()
            {
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
    ingest.stop_watcher().await.unwrap();
    assert_eq!(
        store.get_memory(ids[0]).await.unwrap().unwrap().location,
        Some(SourceLocation {
            line_start: Some(3),
            line_end: Some(3),
            ..Default::default()
        })
    );
    ingest
        .inner
        .backfill_locations(&Cancellation::default())
        .await
        .unwrap();
    assert_eq!(
        store.get_memory(ids[1]).await.unwrap().unwrap().location,
        None
    );
    assert!(store.list_snapshots().await.unwrap().is_empty());
}

#[tokio::test]
async fn rechunk_requires_source_evidence_and_keeps_history_and_backup() {
    let dir = tempfile::tempdir().unwrap();
    let (store, ingest, tokens) = setup(dir.path(), "test").await;
    let root = dunce::canonicalize(dir.path()).unwrap();
    let text = "Captura base temporal para hoy.\n\nToma rápida en salón.";
    let file = root.join("legacy.md");
    std::fs::write(&file, text).unwrap();
    let doc = store
        .upsert_source_document(NewSourceDocument {
            project_id: None,
            file_path: path(&file),
            is_dir: false,
            source_type: Some(SourceType::Md),
            file_hash: Some(digest(text.as_bytes())),
            total_tokens: tokens.count(text) as i64,
            is_watched: true,
        })
        .await
        .unwrap();
    let fragment = "ura base temporal para hoy.";
    let old = store
        .insert_document_chunk(NewMemory {
            source_doc_id: Some(doc.id),
            source_client: Some("cobalt-ingest".into()),
            is_reusable: true,
            reusable_snippet: Some(fragment.into()),
            ..memory(fragment)
        })
        .await
        .unwrap()
        .memory;
    let linked = store
        .insert_document_chunk(NewMemory {
            source_doc_id: Some(doc.id),
            source_client: Some("claude-code".into()),
            ..memory("Keep this linked note.")
        })
        .await
        .unwrap()
        .memory;

    std::fs::write(&file, format!("{text} Changed on disk.")).unwrap();
    let skipped = ingest.rechunk_documents().await.unwrap();
    assert_eq!(skipped.documents_updated, 0);
    assert_eq!(skipped.skipped_ignored, 1);
    assert!(skipped.errors.is_empty());
    assert!(store.list_snapshots().await.unwrap().is_empty());
    assert_eq!(
        store.get_memory(old.id).await.unwrap().unwrap().status,
        MemoryStatus::Active
    );

    std::fs::write(&file, text).unwrap();
    let repaired = ingest.rechunk_documents().await.unwrap();
    assert!(repaired.errors.is_empty(), "{:?}", repaired.errors);
    assert_eq!(repaired.documents_updated, 1);
    assert_eq!(repaired.memories_superseded, 1);
    let history = store.get_memory(old.id).await.unwrap().unwrap();
    assert_eq!(history.status, MemoryStatus::Superseded);
    let corrected = store
        .get_memory(history.superseded_by.unwrap())
        .await
        .unwrap()
        .unwrap();
    assert!(corrected.content.starts_with("Captura"));
    assert!(corrected.is_reusable);
    assert_eq!(corrected.source_doc_id, Some(doc.id));
    assert!(source_at(&store, &file).await.unwrap().is_watched);
    assert_eq!(store.get_memory(linked.id).await.unwrap().unwrap(), linked);

    let backups = store.list_snapshots().await.unwrap();
    assert_eq!(backups.len(), 1);
    // Restore points are stored compressed (zstd).
    let copy = dir.path().join("pre-repair.db");
    std::io::copy(
        &mut zstd::Decoder::new(std::fs::File::open(&backups[0].file_path).unwrap()).unwrap(),
        &mut std::fs::File::create(&copy).unwrap(),
    )
    .unwrap();
    let backup = SqliteStore::open_at(copy).await.unwrap();
    assert_eq!(
        backup.get_memory(old.id).await.unwrap().unwrap().status,
        MemoryStatus::Active
    );
    assert_eq!(
        ingest.rechunk_documents().await.unwrap().documents_updated,
        0
    );
    assert_eq!(store.list_snapshots().await.unwrap().len(), 1);
}

#[tokio::test]
async fn rechunk_repairs_cuts_inside_camel_case_names_and_numbers() {
    let dir = tempfile::tempdir().unwrap();
    let (store, ingest, tokens) = setup(dir.path(), "test").await;
    let root = dunce::canonicalize(dir.path()).unwrap();
    let text = "const isWordMatched = confirmText.trim() === expected;\nconst ratio = 0.941722347;";
    let file = root.join("legacy.ts");
    std::fs::write(&file, text).unwrap();
    let doc = store
        .upsert_source_document(NewSourceDocument {
            project_id: None,
            file_path: path(&file),
            is_dir: false,
            source_type: Some(SourceType::Ts),
            file_hash: Some(digest(text.as_bytes())),
            total_tokens: tokens.count(text) as i64,
            is_watched: true,
        })
        .await
        .unwrap();
    let mut olds = Vec::new();
    for fragment in ["WordMatched = confirmText.trim() === expected;", "347;"] {
        let row = store
            .insert_document_chunk(NewMemory {
                source_doc_id: Some(doc.id),
                source_client: Some("cobalt-ingest".into()),
                ..memory(fragment)
            })
            .await
            .unwrap()
            .memory;
        olds.push(row);
    }
    // The first repair's restore point must not stand in for this one.
    store
        .create_snapshot("Before repairing document chunks")
        .await
        .unwrap();
    let repaired = ingest.rechunk_documents().await.unwrap();
    assert!(repaired.errors.is_empty(), "{:?}", repaired.errors);
    assert_eq!(repaired.documents_updated, 1);
    for old in olds {
        let history = store.get_memory(old.id).await.unwrap().unwrap();
        assert_eq!(history.status, MemoryStatus::Superseded, "{}", old.content);
    }
    let graph = store.graph(GraphQuery::default()).await.unwrap();
    assert!(graph.nodes.iter().all(
        |node| node.status != MemoryStatus::Active || !node.preview.starts_with("WordMatched")
    ));
    assert_eq!(store.list_snapshots().await.unwrap().len(), 2);
    assert_eq!(
        ingest.rechunk_documents().await.unwrap().documents_updated,
        0
    );
}

struct PrefixOnlyReaderMock(Cursor<Vec<u8>>);

impl Read for PrefixOnlyReaderMock {
    fn read(&mut self, buffer: &mut [u8]) -> std::io::Result<usize> {
        let read = self.0.read(buffer)?;
        assert!(
            read > 0 || buffer.is_empty(),
            "read beyond the sniff prefix"
        );
        Ok(read)
    }
}

#[test]
fn rejects_binary_prefix_without_reading_the_rest() {
    const PREFIX: usize = 8 * 1024;
    for (binary_byte, reason) in [(0, "NUL byte"), (0xff, "UTF-8")] {
        let mut bytes = vec![b'x'; PREFIX];
        bytes[PREFIX - 1] = binary_byte;
        let mut input = PrefixOnlyReaderMock(Cursor::new(bytes));
        let result = read_text_document(&mut input, 128 * 1024 * 1024).unwrap();
        assert!(matches!(result, FileRead::Skipped(error) if error.to_string().contains(reason)));
        assert_eq!(input.0.position(), PREFIX as u64);
    }

    let text = format!("{}é", "x".repeat(PREFIX - 1));
    assert!(matches!(
        read_text_document(text.as_bytes(), 2 * 1024 * 1024).unwrap(),
        FileRead::Bytes(bytes) if bytes == text.as_bytes()
    ));
}

#[test]
fn folder_limits_keep_large_hand_written_text_and_skip_generated_text() {
    const MIB: usize = 1024 * 1024;
    let dir = tempfile::tempdir().unwrap();
    // A long hand-written document (≈ a long book) passes the folder checks.
    let notes: String = (0..90_000)
        .map(|i| format!("Line {i}: notes about topic {i}.\n"))
        .collect();
    assert!(notes.len() > 2 * MIB && notes.len() < 4 * MIB);
    assert!(!looks_generated(&notes));
    let path = dir.path().join("notes.md");
    std::fs::write(&path, &notes).unwrap();
    assert!(matches!(
        read_file(&path, SourceType::Md, false, false, false).unwrap(),
        FileRead::Bytes(_)
    ));
    // Minified (very long lines) and repeated dumps look generated.
    assert!(looks_generated(&"a".repeat(MIB)));
    assert!(looks_generated(&"same line\n".repeat(10_000)));
    // Data formats keep the 2 MiB limit; PDFs are read in folders without OCR.
    let csv = dir.path().join("data.csv");
    std::fs::write(&csv, "a,b\n".repeat(2 * MIB / 4 + 1)).unwrap();
    assert!(matches!(
        read_file(&csv, SourceType::Other, false, false, false).unwrap(),
        FileRead::Skipped(error) if error.to_string().contains("2 MiB")
    ));
    let pdf = dir.path().join("paper.pdf");
    std::fs::write(&pdf, b"%PDF-1.4").unwrap();
    assert!(matches!(
        read_file(&pdf, SourceType::Pdf, false, false, false).unwrap(),
        FileRead::Bytes(_)
    ));
    let image = dir.path().join("photo.png");
    std::fs::write(&image, b"png").unwrap();
    assert!(matches!(
        read_file(&image, SourceType::Image, false, false, false).unwrap(),
        FileRead::Skipped(_)
    ));
}

#[tokio::test]
async fn reports_large_and_binary_folder_skips() {
    let dir = tempfile::tempdir().unwrap();
    let (store, ingest, _) = setup(dir.path(), "test").await;
    let root = dir.path().join("folder");
    std::fs::create_dir(&root).unwrap();
    const MIB: usize = 1024 * 1024;
    // Data formats keep the 2 MiB folder limit.
    let large = root.join("large.csv");
    let initial = "id,value\n".repeat(2 * MIB / 9 + 1);
    std::fs::write(&large, &initial).unwrap();
    // Prose and code may reach 4 MiB…
    std::fs::write(root.join("huge.txt"), "x\n".repeat(2 * MIB + 1)).unwrap();
    // …unless it looks generated: one minified line.
    std::fs::write(root.join("bundle.md"), "a".repeat(3 * MIB)).unwrap();
    std::fs::write(root.join("model.BIN"), "looks like text").unwrap();
    std::fs::write(root.join("unknown"), b"prefix\x00data").unwrap();
    let report = ingest
        .ingest_paths(req(&root), quiet_progress())
        .await
        .unwrap();
    assert_eq!(report.errors.len(), 5, "{:?}", report.errors);
    assert_eq!(report.skipped_ignored, 5);
    assert_eq!(report.documents_created, 1, "the folder itself");
    for (name, reason) in [
        ("large.csv", "2 MiB"),
        ("huge.txt", "4 MiB"),
        ("bundle.md", "generated"),
        ("model.BIN", "file extension"),
        ("unknown", "NUL byte"),
    ] {
        assert!(report.errors.iter().any(|issue| {
            Path::new(&issue.path).ends_with(name) && issue.message.contains(reason)
        }));
    }

    // "Import anyway": once imported on its own, a walk of its folder keeps it up to date.
    let report = ingest
        .ingest_paths(req(&large), quiet_progress())
        .await
        .unwrap();
    assert!(report.errors.is_empty(), "{:?}", report.errors);
    assert_eq!(report.documents_created, 1);
    std::fs::write(&large, format!("{initial}id,changed\n")).unwrap();
    let report = ingest
        .ingest_paths(req(&root), quiet_progress())
        .await
        .unwrap();
    assert!(
        !report
            .errors
            .iter()
            .any(|issue| Path::new(&issue.path).ends_with("large.csv")),
        "{:?}",
        report.errors
    );
    assert_eq!(report.documents_updated, 1);

    // An explicit file reaches the sniff stage instead of the folder size check.
    let file = std::fs::OpenOptions::new()
        .write(true)
        .open(&large)
        .unwrap();
    std::io::Write::write_all(&mut &file, &[0]).unwrap();
    let report = ingest
        .ingest_paths(req(&large), quiet_progress())
        .await
        .unwrap();
    assert_eq!(report.skipped_ignored, 1);
    assert!(report.errors[0].message.contains("NUL byte"));
    file.set_len(128 * 1024 * 1024 + 1).unwrap();
    let report = ingest
        .ingest_paths(req(&large), quiet_progress())
        .await
        .unwrap();
    assert_eq!(report.skipped_ignored, 1);
    assert!(report.errors[0].message.contains("128 MiB"));
    // The revision imported anyway earlier stays; only the oversized one is skipped.
    assert!(
        store
            .find_source_document_by_path(&path(&dunce::canonicalize(&large).unwrap()))
            .await
            .unwrap()
            .is_some()
    );
}

#[tokio::test]
async fn cancels_mid_folder_between_embedding_batches() {
    let dir = tempfile::tempdir().unwrap();
    let (calls, mut embeddings) = mpsc::unbounded_channel();
    let (store, ingest, _) = setup_with_embedder_gate(dir.path(), "test", Some(calls)).await;
    let root = dir.path().join("folder");
    std::fs::create_dir(&root).unwrap();
    let first = root.join("a.md");
    let second = root.join("b.md");
    let third = root.join("c.md");
    std::fs::write(&first, "Use atomic releases.").unwrap();
    std::fs::write(&second, "astronomy apple bronze cactus diamond eagle forest guitar harp iron jelly kitten lemon moon nest ocean piano quartz ribbon star tulip umbrella violet wolf xylophone yarn zebra").unwrap();
    std::fs::write(&third, "Keep the data local.").unwrap();
    let (send, mut progress) = mpsc::unbounded_channel();
    let request = IngestRequest {
        watch: true,
        ..req(&root)
    };

    tokio::time::timeout(Duration::from_secs(10), async {
        let (report, id) = tokio::join!(
            ingest.ingest_paths(
                request,
                Arc::new(move |event| {
                    send.send((Instant::now(), event)).unwrap();
                })
            ),
            async {
                let (initial_time, initial) = progress.recv().await.unwrap();
                assert_eq!(initial.stage, "scanning");
                assert_eq!(initial.processed, 0);

                embeddings.recv().await.unwrap().1.send(()).unwrap();
                let (_, in_flight) = embeddings.recv().await.unwrap();
                let mut last_time = initial_time;
                loop {
                    let (time, event) = progress.recv().await.unwrap();
                    assert!(time.duration_since(last_time) >= Duration::from_millis(95));
                    assert_eq!(event.job_id, initial.job_id);
                    last_time = time;
                    if event.stage == "embedding" && event.processed == 2 {
                        assert_eq!(event.total, 4);
                        assert_eq!(
                            event.current_path,
                            Some(path(&dunce::canonicalize(&second).unwrap()))
                        );
                        break;
                    }
                }

                assert!(ingest.cancel_job(initial.job_id).await.unwrap());
                in_flight.send(()).unwrap();
                initial.job_id
            }
        );
        let report = report.unwrap();
        assert!(report.errors.is_empty(), "{:?}", report.errors);
        assert_eq!(report.documents_created, 2);
        assert_eq!(report.memories_created, 1);
        let events: Vec<_> = std::iter::from_fn(|| progress.try_recv().ok())
            .map(|(_, event)| event)
            .collect();
        let terminal = events.last().unwrap();
        assert_eq!(terminal.job_id, id);
        assert_eq!(terminal.stage, INGEST_STAGE_CANCELLED);
        assert!(!terminal.background);
        assert_eq!(events.iter().filter(|event| is_terminal(event)).count(), 1);
        assert!(!ingest.cancel_job(id).await.unwrap());
        assert!(embeddings.try_recv().is_err());
        assert!(store.list_watched().await.unwrap().is_empty());

        let find = |file: &Path| {
            let path = path(&dunce::canonicalize(file).unwrap());
            let store = store.clone();
            async move { store.find_source_document_by_path(&path).await.unwrap() }
        };
        assert!(find(&first).await.unwrap().file_hash.is_some());
        assert!(find(&second).await.unwrap().file_hash.is_none());
        assert!(find(&third).await.is_none());
    })
    .await
    .unwrap();
}

fn is_terminal(event: &IngestProgress) -> bool {
    matches!(
        event.stage.as_str(),
        INGEST_STAGE_COMPLETED | INGEST_STAGE_CANCELLED | INGEST_STAGE_FAILED
    )
}

#[tokio::test]
async fn ingest_and_past_life_emit_one_terminal_event_with_the_project() {
    let dir = tempfile::tempdir().unwrap();
    let (store, ingest, _) = setup(dir.path(), "test").await;
    let file = dir.path().join("CLAUDE.md");
    std::fs::write(
        &file,
        "# Instructions\n- Always keep user data on the local machine.",
    )
    .unwrap();
    let project = store
        .create_project(NewProject {
            name: "Progress".into(),
            root_path: None,
            color_hex: None,
        })
        .await
        .unwrap();
    let (send, mut updates) = mpsc::unbounded_channel();
    let progress: cobalt_core::traits::ProgressSink<IngestProgress> =
        Arc::new(move |event| send.send(event).unwrap());
    let request = IngestRequest {
        project_id: Some(project.id),
        ..req(&file)
    };
    let report = ingest
        .ingest_paths(request.clone(), progress.clone())
        .await
        .unwrap();
    assert!(report.errors.is_empty());
    let events: Vec<_> = std::iter::from_fn(|| updates.try_recv().ok()).collect();
    assert_job_terminal(&events, INGEST_STAGE_COMPLETED, Some(project.id));

    let report = ingest
        .import_past_life(
            PastLifeImportRequest {
                source: PastLifeSource::ClaudeMd,
                path: path(&file),
                project_id: Some(project.id),
            },
            progress.clone(),
        )
        .await
        .unwrap();
    assert!(report.errors.is_empty());
    let events: Vec<_> = std::iter::from_fn(|| updates.try_recv().ok()).collect();
    assert_job_terminal(&events, INGEST_STAGE_COMPLETED, Some(project.id));
    let mut settings = store.load_settings().await.unwrap();
    settings.read_only = true;
    store.save_settings(&settings).await.unwrap();
    assert!(matches!(
        ingest.ingest_paths(request, progress).await,
        Err(CobaltError::ReadOnly)
    ));
    let events: Vec<_> = std::iter::from_fn(|| updates.try_recv().ok()).collect();
    assert_job_terminal(&events, INGEST_STAGE_FAILED, Some(project.id));
}

fn assert_job_terminal(
    events: &[IngestProgress],
    stage: &str,
    project: Option<cobalt_core::ids::Id>,
) {
    assert_eq!(events[0].stage, INGEST_STAGE_SCANNING);
    assert_eq!(events.last().unwrap().stage, stage);
    assert_eq!(events.iter().filter(|event| is_terminal(event)).count(), 1);
    assert!(events.iter().all(|event| event.job_id == events[0].job_id
        && !event.background
        && event.project_id == project));
}

#[tokio::test]
async fn reports_each_chunk_of_the_current_file_before_eta_is_available() {
    let dir = tempfile::tempdir().unwrap();
    let (calls, mut embeddings) = mpsc::unbounded_channel();
    let (store, _, tokens) = setup_with_embedder_gate(dir.path(), "test", Some(calls)).await;
    let mut ingest = IngestService::new(store, tokens.clone());
    Arc::get_mut(&mut ingest.inner).unwrap().global_ignore = Some(dir.path().join("ignore-config"));
    let file = dir.path().join("notes.md");
    let text = "astronomy apple bronze cactus diamond eagle forest guitar harp iron jelly kitten lemon moon nest ocean piano quartz ribbon star tulip umbrella violet wolf xylophone yarn zebra autumn baker coffee dragon elbow flower glass horse island";
    std::fs::write(&file, text).unwrap();
    let total = chunks(tokens.as_ref(), text, 16, 4, &Cancellation::default())
        .unwrap()
        .len() as u64;
    assert!((3..5).contains(&total));
    let (send, mut progress) = mpsc::unbounded_channel();

    tokio::time::timeout(Duration::from_secs(10), async {
        let (result, ()) = tokio::join!(
            ingest.ingest_paths(req(&file), Arc::new(move |event| send.send(event).unwrap())),
            async {
                let initial = progress.recv().await.unwrap();
                assert_eq!(initial.stage, INGEST_STAGE_SCANNING);
                assert_eq!(
                    (initial.file_chunks_done, initial.file_chunks_total),
                    (None, None)
                );

                for done in 0..=total {
                    let event = loop {
                        let event = progress.recv().await.unwrap();
                        assert!(!is_terminal(&event));
                        if event.file_chunks_done == Some(done) {
                            break event;
                        }
                    };
                    assert_eq!(event.file_chunks_total, Some(total));
                    assert_eq!(event.eta_seconds, None);
                    if done < total {
                        let (count, release) = embeddings.recv().await.unwrap();
                        assert_eq!(count, 1);
                        if done == 0 {
                            let heartbeat = progress.recv().await.unwrap();
                            assert_eq!(heartbeat, event);
                        }
                        release.send(()).unwrap();
                    }
                }

                let terminal = loop {
                    let event = progress.recv().await.unwrap();
                    if is_terminal(&event) {
                        break event;
                    }
                };
                assert_eq!(terminal.stage, INGEST_STAGE_COMPLETED);
                assert_eq!(
                    (terminal.file_chunks_done, terminal.file_chunks_total),
                    (None, None)
                );
            }
        );
        assert!(result.unwrap().errors.is_empty());
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn batches_embeddings_and_emits_eta_before_the_job_finishes() {
    let dir = tempfile::tempdir().unwrap();
    let (calls, mut embeddings) = mpsc::unbounded_channel();
    let (_, ingest, _) = setup_with_embedder_gate(dir.path(), "test", Some(calls)).await;
    let root = dir.path().join("folder");
    std::fs::create_dir(&root).unwrap();
    let code = root.join("a.rs");
    let docs = root.join("z.md");
    std::fs::write(&code, "fn main() {}").unwrap();
    let text = (0..240)
        .map(|i| format!("paragraph {i}"))
        .collect::<Vec<_>>()
        .join("\n");
    std::fs::write(&docs, text).unwrap();
    let (send, mut progress) = mpsc::unbounded_channel();
    tokio::time::timeout(Duration::from_secs(10), async {
        let (result, ()) = tokio::join!(
            ingest.ingest_paths(req(&root), Arc::new(move |event| send.send(event).unwrap())),
            async {
                let (count, first) = embeddings.recv().await.unwrap();
                assert_eq!(count, 24);
                first.send(()).unwrap();
                let (count, second) = embeddings.recv().await.unwrap();
                assert_eq!(count, 24);
                loop {
                    let event = progress.recv().await.unwrap();
                    if let Some(eta) = event.eta_seconds {
                        assert_eq!(
                            event.current_path.as_deref(),
                            Some(path(&dunce::canonicalize(&docs).unwrap()).as_str())
                        );
                        assert!(eta > 0);
                        break;
                    }
                }
                second.send(()).unwrap();
                loop {
                    tokio::select! {
                        Some((_, call)) = embeddings.recv() => call.send(()).unwrap(),
                        Some(event) = progress.recv() => {
                            if is_terminal(&event) {
                                assert_eq!(event.stage, INGEST_STAGE_COMPLETED);
                                break;
                            }
                        }
                    }
                }
            }
        );
        assert!(result.unwrap().errors.is_empty());
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn ingests_files_with_privacy_metadata_reuse_and_incremental_updates() {
    let dir = tempfile::tempdir().unwrap();
    let (store, ingest, tokens) = setup(dir.path(), "test").await;
    let root = dir.path().join("documents");
    std::fs::create_dir(&root).unwrap();
    let file = root.join("a.md");
    let original = "# Release\nUse atomic commits and verify staged data.\nContact hello@cobalt.invalid for details.\n";
    std::fs::write(&file, original).unwrap();
    std::fs::write(root.join(".memoryignore"), "hidden.md\n").unwrap();
    std::fs::write(root.join("hidden.md"), "Private note").unwrap();
    std::fs::write(root.join(".env"), "API_KEY=secret").unwrap();
    let image = root.join("scan.png");
    std::fs::write(&image, b"placeholder").unwrap();
    let report = ingest
        .ingest_paths(req(&root), quiet_progress())
        .await
        .unwrap();
    assert_eq!(report.documents_created, 2);
    assert!(report.memories_created > 1);
    assert_eq!(report.redacted_secrets, 1);
    assert_eq!(report.skipped_ignored, 3);
    assert_eq!(report.errors.len(), 1);
    assert!(
        report.errors[0]
            .message
            .contains("excluded by file extension")
    );
    let doc = store
        .find_source_document_by_path(&path(&dunce::canonicalize(&file).unwrap()))
        .await
        .unwrap()
        .unwrap();
    assert_eq!(doc.source_type, SourceType::Md);
    assert_eq!(doc.total_tokens, tokens.count(original) as i64);
    assert_eq!(doc.file_hash, Some(digest(original.as_bytes())));
    let changes = ingest
        .ingest_paths(req(&file), quiet_progress())
        .await
        .unwrap();
    assert_eq!(changes.documents_unchanged, 1);
    let before = store.graph(GraphQuery::default()).await.unwrap();
    assert!(
        before
            .nodes
            .iter()
            .all(|node| !node.preview.contains("hello@cobalt.invalid"))
    );
    std::fs::write(&file, "Use stateless jobs.").unwrap();
    let changes = ingest
        .ingest_paths(req(&file), quiet_progress())
        .await
        .unwrap();
    assert_eq!(changes.documents_updated, 1);
    let graph = store
        .graph(GraphQuery {
            include_archived: true,
            ..Default::default()
        })
        .await
        .unwrap();
    assert_eq!(
        graph
            .nodes
            .iter()
            .filter(|node| node.status == MemoryStatus::Archived)
            .count(),
        before.nodes.len()
    );
    let saved = ingest
        .promote_file_to_reusable(PromoteFileRequest {
            path: path(&file),
            project_id: None,
            summary: Some("Call us at mail@cobalt.invalid for the interface.".into()),
        })
        .await
        .unwrap();
    assert!(saved.is_reusable);
    assert_eq!(saved.source_doc_id, Some(doc.id));
    assert!(
        !saved
            .reusable_snippet
            .unwrap()
            .contains("mail@cobalt.invalid")
    );
}

#[tokio::test]
async fn past_life_accepts_each_supported_source_and_omits_assistant_speculation() {
    let dir = tempfile::tempdir().unwrap();
    let (store, ingest, _) = setup(dir.path(), "test").await;
    let chatgpt = dir.path().join("chatgpt.json");
    let claude = dir.path().join("claude.zip");
    // The built-in ignores exclude archives unless the user opts in.
    let global = dir.path().join("ignore-config");
    std::fs::create_dir(&global).unwrap();
    std::fs::write(global.join(".memoryignore"), "!claude.zip\n").unwrap();

    let cursor = dir.path().join(".cursorrules");
    let instructions = dir.path().join("CLAUDE.md");
    let folder = dir.path().join("notes");
    std::fs::create_dir(&folder).unwrap();
    std::fs::write(&chatgpt, json!([{"current_node":"b","mapping":{
        "a":{"message":{"author":{"role":"user"},"content":{"parts":["We decided to use SQLite."]}}},
        "b":{"parent":"a","message":{"author":{"role":"assistant"},"content":{"parts":["We decided to print private speculation."]}}}
    }}]).to_string()).unwrap();
    let mut archive = zip::ZipWriter::new(std::fs::File::create(&claude).unwrap());
    archive
        .start_file(
            "export/conversations.json",
            zip::write::SimpleFileOptions::default()
                .compression_method(zip::CompressionMethod::Deflated),
        )
        .unwrap();
    std::io::Write::write_all(&mut archive, json!([{"chat_messages":[{"sender":"human","content":[{"type":"text","text":"I prefer local search."}]}]}]).to_string().as_bytes()).unwrap();
    archive.finish().unwrap();
    let long_preference = format!("Always include {} in fixtures.", "é".repeat(340));
    std::fs::write(
        &cursor,
        format!("- We decided to use atomic releases.\n- {long_preference}\n"),
    )
    .unwrap();
    std::fs::write(
        &instructions,
        "# Testing\n- Always test recovery.\n- We agreed to keep fixtures small.\n",
    )
    .unwrap();
    std::fs::write(folder.join("design.md"), "# API\n- Keep IDs stable.\n").unwrap();
    for (kind, input, expected_memories) in [
        (PastLifeSource::ChatgptExport, chatgpt, 1),
        (PastLifeSource::ClaudeExport, claude, 0),
        (PastLifeSource::CursorRules, cursor, 0),
        (PastLifeSource::ClaudeMd, instructions, 0),
        (PastLifeSource::MarkdownFolder, folder, 1),
    ] {
        let request = PastLifeImportRequest {
            source: kind,
            path: path(&input),
            project_id: None,
        };
        let report = ingest
            .import_past_life(request.clone(), quiet_progress())
            .await
            .unwrap();
        assert!(report.errors.is_empty(), "{:?}", report.errors);
        assert_eq!(report.memories_created, expected_memories);
        let repeated = ingest
            .import_past_life(request, quiet_progress())
            .await
            .unwrap();
        assert!(repeated.errors.is_empty(), "{:?}", repeated.errors);
        assert_eq!(repeated.memories_created, 0);
    }
    let nodes = store.graph(GraphQuery::default()).await.unwrap().nodes;
    assert_eq!(nodes.len(), 2);
    assert!(
        nodes.iter().any(
            |node| node.category == MemoryCategory::Decision && node.preview.contains("SQLite")
        )
    );
    assert!(nodes.iter().any(|node| {
        node.category == MemoryCategory::Doc && node.preview.contains("Keep IDs stable")
    }));
    let proposals = store
        .list_proposals(Some(ProposalStatus::Pending), 20)
        .await
        .unwrap();
    assert_eq!(proposals.len(), 5);
    let truncated: String = long_preference.chars().take(320).collect();
    for (content, evidence) in [
        ("I prefer local search.", "claude.zip"),
        ("We decided to use atomic releases.", ".cursorrules"),
        (truncated.as_str(), ".cursorrules"),
        ("Testing: Always test recovery.", "CLAUDE.md"),
        ("Testing: We agreed to keep fixtures small.", "CLAUDE.md"),
    ] {
        assert!(proposals.iter().any(|proposal| {
            proposal.content == content
                && proposal.evidence.as_deref() == Some(evidence)
                && proposal.client_name == "cobalt-past-life"
                && proposal.kind == ProposalKind::Preference
        }));
    }
}

fn build_pdf(path: &Path, page_text: &[&str]) {
    use lopdf::content::{Content, Operation};
    use lopdf::{Document, Object, Stream, dictionary};
    let mut pdf = Document::with_version("1.5");
    let pages = pdf.new_object_id();
    let font = pdf.add_object(
        dictionary! { "Type" => "Font", "Subtype" => "Type1", "BaseFont" => "Helvetica" },
    );
    let resources = pdf.add_object(dictionary! { "Font" => dictionary! { "F1" => font } });
    let kids: Vec<Object> = page_text
        .iter()
        .map(|text| {
            let content = Content {
                operations: if text.is_empty() {
                    Vec::new()
                } else {
                    vec![
                        Operation::new("BT", vec![]),
                        Operation::new("Tf", vec!["F1".into(), 16.into()]),
                        Operation::new("Td", vec![20.into(), 20.into()]),
                        Operation::new("Tj", vec![Object::string_literal(*text)]),
                        Operation::new("ET", vec![]),
                    ]
                },
            };
            let content = pdf.add_object(Stream::new(dictionary! {}, content.encode().unwrap()));
            pdf.add_object(
                dictionary! { "Type" => "Page", "Parent" => pages, "Contents" => content },
            )
            .into()
        })
        .collect();
    pdf.objects.insert(
        pages,
        Object::Dictionary(dictionary! { "Type" => "Pages", "Kids" => kids,
        "Count" => page_text.len() as i64, "Resources" => resources,
        "MediaBox" => vec![0.into(), 0.into(), 300.into(), 300.into()] }),
    );
    let root = pdf.add_object(dictionary! { "Type" => "Catalog", "Pages" => pages });
    pdf.trailer.set("Root", root);
    pdf.save(path).unwrap();
}

#[tokio::test]
async fn reads_pdf_text_without_ocr_models() {
    let dir = tempfile::tempdir().unwrap();
    let (store, ingest, _) = setup(dir.path(), "test").await;
    let pdf = dir.path().join("note.pdf");
    build_pdf(&pdf, &["A searchable PDF note"]);
    let report = ingest
        .ingest_paths(req(&pdf), quiet_progress())
        .await
        .unwrap();
    assert!(report.errors.is_empty(), "{:?}", report.errors);
    assert_eq!(report.memories_created, 1);
    assert!(
        store.graph(GraphQuery::default()).await.unwrap().nodes[0]
            .preview
            .contains("searchable PDF note")
    );
}

async fn source_at(store: &SqliteStore, file: &Path) -> Option<SourceDocument> {
    store
        .find_source_document_by_path(&path(file))
        .await
        .unwrap()
}

async fn wait_for_hash(store: &SqliteStore, file: &Path, hash: Option<String>) {
    tokio::time::timeout(Duration::from_secs(30), async {
        loop {
            if source_at(store, file)
                .await
                .is_some_and(|doc| doc.file_hash == hash)
            {
                return;
            }
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn directory_ingest_prunes_ignored_mirrors_and_detaches_linked_memories() {
    let dir = tempfile::tempdir().unwrap();
    let (store, ingest, _) = setup(dir.path(), "test").await;
    let root = dunce::canonicalize(dir.path()).unwrap().join("project");
    let generated = root.join("generated");
    std::fs::create_dir_all(&generated).unwrap();
    let first = generated.join("first.json");
    let second = generated.join("second.json");
    let keep = root.join("keep.md");
    std::fs::write(&first, r#"{"name":"first schema"}"#).unwrap();
    std::fs::write(&second, r#"{"name":"second schema"}"#).unwrap();
    std::fs::write(&keep, "Handwritten notes to keep.").unwrap();
    let request = IngestRequest {
        watch: true,
        ..req(&root)
    };
    let initial = ingest
        .ingest_paths(request.clone(), quiet_progress())
        .await
        .unwrap();
    assert!(initial.errors.is_empty(), "{:?}", initial.errors);
    assert_eq!(initial.memories_created, 3);
    let ignored_docs = [
        source_at(&store, &first).await.unwrap().id,
        source_at(&store, &second).await.unwrap().id,
    ];
    let kept_doc = source_at(&store, &keep).await.unwrap();
    let branch = store.active_branch().await.unwrap().id;
    let mut removed_chunks = Vec::new();
    for doc in ignored_docs {
        removed_chunks.extend(
            store
                .ingested_memories(branch, doc, "cobalt-ingest")
                .await
                .unwrap(),
        );
    }
    let mut linked = store
        .insert_document_chunk(NewMemory {
            source_doc_id: Some(ignored_docs[0]),
            source_client: Some("claude-code".into()),
            ..memory("Keep the schema compatibility decision.")
        })
        .await
        .unwrap()
        .memory;
    let index = SqliteVec::open(&store, 2).await.unwrap();
    assert_eq!(index.count().await.unwrap(), 4);

    std::fs::write(root.join(".gitignore"), "/generated/\n/.gitignore\n").unwrap();
    let (progress, mut updates) = mpsc::unbounded_channel();
    let report = ingest
        .ingest_paths(
            request.clone(),
            Arc::new(move |update| progress.send(update).unwrap()),
        )
        .await
        .unwrap();
    assert!(report.errors.is_empty(), "{:?}", report.errors);
    assert_eq!(report.skipped_ignored, 4); // The directory, its two source docs and .gitignore.
    assert_eq!(report.memories_superseded, 2);
    let terminal = std::iter::from_fn(|| updates.try_recv().ok())
        .last()
        .unwrap();
    assert_eq!(terminal.stage, INGEST_STAGE_COMPLETED);
    assert_eq!((terminal.processed, terminal.total), (4, 4));
    assert!(source_at(&store, &first).await.is_none());
    assert!(source_at(&store, &second).await.is_none());
    assert_eq!(source_at(&store, &keep).await.unwrap(), kept_doc);
    for chunk in removed_chunks {
        assert!(store.get_memory(chunk.id).await.unwrap().is_none());
    }
    linked.source_doc_id = None;
    assert_eq!(store.get_memory(linked.id).await.unwrap().unwrap(), linked);
    assert_eq!(index.count().await.unwrap(), 2);
    let hits = index
        .search(&[1.0, 0.0], 10, &VectorFilter::default())
        .await
        .unwrap();
    assert_eq!(hits.len(), 2);
    assert!(hits.iter().any(|hit| hit.memory_id == linked.id));

    let repeated = ingest
        .ingest_paths(request, quiet_progress())
        .await
        .unwrap();
    assert_eq!(repeated.memories_superseded, 0);
    assert_eq!(repeated.skipped_ignored, 2);
}

#[tokio::test]
async fn watcher_prunes_sources_on_start_and_on_git_exclude_changes() {
    let dir = tempfile::tempdir().unwrap();
    let (store, ingest, _) = setup(dir.path(), "test").await;
    let root = dunce::canonicalize(dir.path()).unwrap().join("project");
    std::fs::create_dir_all(root.join(".git/info")).unwrap();
    let first = root.join("first.md");
    let second = root.join("second.md");
    let keep = root.join("keep.md");
    for (file, content) in [
        (&first, "Excluded before startup."),
        (&second, "Excluded while watching."),
        (&keep, "Still indexed."),
    ] {
        std::fs::write(file, content).unwrap();
    }
    let initial = ingest
        .ingest_paths(
            IngestRequest {
                watch: true,
                ..req(&root)
            },
            quiet_progress(),
        )
        .await
        .unwrap();
    assert_eq!(initial.memories_created, 3);
    std::fs::write(root.join(".gitignore"), "/first.md\n/.gitignore\n").unwrap();
    let (progress, mut updates) = mpsc::unbounded_channel();
    let (changes, mut activity) = mpsc::unbounded_channel();
    let ingest = ingest.with_watcher_callbacks(
        Arc::new(move |update| progress.send(update).unwrap()),
        Arc::new(move |event| changes.send(event).unwrap()),
    );
    ingest.start_watcher().await.unwrap();
    assert_eq!(
        watcher_job(&mut updates).await.last().unwrap().stage,
        INGEST_STAGE_COMPLETED
    );
    assert!(source_at(&store, &first).await.is_none());
    assert!(source_at(&store, &second).await.is_some());
    let deleted = activity.try_recv().unwrap();
    assert_eq!(deleted.kind, MemoryChangeKind::Deleted);
    assert_eq!(deleted.memory_ids.len(), 1);

    std::fs::write(root.join(".git/info/exclude"), "/second.md\n").unwrap();
    assert_eq!(
        watcher_job(&mut updates).await.last().unwrap().stage,
        INGEST_STAGE_COMPLETED
    );
    ingest.stop_watcher().await.unwrap();
    assert!(source_at(&store, &second).await.is_none());
    assert!(source_at(&store, &keep).await.is_some());
    let deleted = activity.try_recv().unwrap();
    assert_eq!(deleted.kind, MemoryChangeKind::Deleted);
    assert_eq!(deleted.memory_ids.len(), 1);
}

#[tokio::test]
async fn watcher_retires_files_indexed_before_a_default_ignore_covered_them() {
    let dir = tempfile::tempdir().unwrap();
    let (store, ingest, _) = setup(dir.path(), "test").await;
    let root = dunce::canonicalize(dir.path()).unwrap().join("android");
    // One component per join: a `/` inside a joined segment is kept as-is on Windows, so the
    // path would not match the backslash-separated one the scan stores.
    let cxx = root.join(".cxx");
    let native = root
        .join("app")
        .join(".cxx")
        .join("Debug")
        .join("4x1q")
        .join("arm64-v8a");
    let sources = root.join("app").join("src");
    std::fs::create_dir_all(&native).unwrap();
    std::fs::create_dir_all(&sources).unwrap();
    std::fs::create_dir_all(&cxx).unwrap();
    let generated = [cxx.join("a.json"), native.join("compile_commands.json")];
    std::fs::write(&generated[0], r#"{"abi":"arm64-v8a"}"#).unwrap();
    std::fs::write(&generated[1], r#"[{"file":"native-lib.cpp"}]"#).unwrap();
    let kept = sources.join("notes.md");
    std::fs::write(&kept, "Native bridge notes.").unwrap();
    // Re-including `.cxx/` reproduces the rules of a version whose defaults did not list it.
    let rules = root.join(".memoryignore");
    std::fs::write(&rules, "!.cxx/\n").unwrap();
    let project = store
        .create_project(NewProject {
            name: "Android".into(),
            root_path: Some(path(&root)),
            color_hex: None,
        })
        .await
        .unwrap();
    let initial = ingest
        .ingest_paths(
            IngestRequest {
                watch: true,
                project_id: Some(project.id),
                ..req(&root)
            },
            quiet_progress(),
        )
        .await
        .unwrap();
    assert!(initial.errors.is_empty(), "{:?}", initial.errors);
    let branch = store.active_branch().await.unwrap().id;
    let mut stale = Vec::new();
    for file in &generated {
        let doc = source_at(&store, file)
            .await
            .expect("indexed by the old rules");
        stale.extend(
            store
                .ingested_memories(branch, doc.id, "cobalt-ingest")
                .await
                .unwrap(),
        );
    }
    assert!(!stale.is_empty());

    // The upgrade: with the current defaults `.cxx/` is ignored again when Cobalt starts.
    std::fs::remove_file(&rules).unwrap();
    let (progress, mut updates) = mpsc::unbounded_channel();
    let (changes, mut activity) = mpsc::unbounded_channel();
    let ingest = ingest.with_watcher_callbacks(
        Arc::new(move |update| progress.send(update).unwrap()),
        Arc::new(move |event| changes.send(event).unwrap()),
    );
    ingest.start_watcher().await.unwrap();
    assert_eq!(
        watcher_job(&mut updates).await.last().unwrap().stage,
        INGEST_STAGE_COMPLETED
    );
    for file in &generated {
        assert!(
            source_at(&store, file).await.is_none(),
            "{}",
            file.display()
        );
    }
    for chunk in &stale {
        assert!(store.get_memory(chunk.id).await.unwrap().is_none());
    }
    assert!(source_at(&store, &kept).await.is_some());
    let deleted = activity.try_recv().unwrap();
    assert_eq!(deleted.kind, MemoryChangeKind::Deleted);
    assert_eq!(deleted.memory_ids.len(), stale.len());

    // A native build writing new files under `.cxx/` starts no watcher job.
    let objects = native.join("CMakeFiles").join("native.dir");
    std::fs::create_dir_all(&objects).unwrap();
    std::fs::write(objects.join("native-lib.cpp.o"), [0u8; 64]).unwrap();
    std::fs::write(native.join("build.ninja"), "rule cc").unwrap();
    let late = cxx.join("b.json");
    std::fs::write(&late, r#"{"abi":"x86_64"}"#).unwrap();
    assert!(
        tokio::time::timeout(Duration::from_millis(1250), updates.recv())
            .await
            .is_err()
    );
    ingest.stop_watcher().await.unwrap();
    assert!(source_at(&store, &late).await.is_none());
}

#[tokio::test]
async fn watcher_prunes_a_standalone_file_on_its_next_event() {
    let dir = tempfile::tempdir().unwrap();
    let (store, ingest, _) = setup(dir.path(), "test").await;
    let root = dunce::canonicalize(dir.path()).unwrap().join("project");
    let subdir = root.join("subdir");
    std::fs::create_dir_all(&subdir).unwrap();
    let file = subdir.join("only.md");
    std::fs::write(&file, "Standalone watched notes.").unwrap();
    let request = IngestRequest {
        watch: true,
        ..req(&file)
    };
    assert_eq!(
        ingest
            .ingest_paths(request, quiet_progress())
            .await
            .unwrap()
            .memories_created,
        1
    );
    let (progress, mut updates) = mpsc::unbounded_channel();
    let ingest = ingest.with_watcher_callbacks(
        Arc::new(move |update| progress.send(update).unwrap()),
        Arc::new(|_| {}),
    );
    ingest.start_watcher().await.unwrap();
    assert_eq!(
        watcher_job(&mut updates).await.last().unwrap().stage,
        INGEST_STAGE_COMPLETED
    );
    // The rule lives outside the standalone file's watched parent.
    std::fs::write(root.join(".gitignore"), "/subdir/only.md\n").unwrap();
    std::fs::write(&file, "Changed standalone notes.").unwrap();
    let job = watcher_job(&mut updates).await;
    let terminal = job.last().unwrap();
    assert_eq!(terminal.stage, INGEST_STAGE_COMPLETED);
    assert_eq!((terminal.processed, terminal.total), (1, 1));
    ingest.stop_watcher().await.unwrap();
    assert!(source_at(&store, &file).await.is_none());
    assert!(
        store
            .graph(GraphQuery::default())
            .await
            .unwrap()
            .nodes
            .is_empty()
    );
}

#[tokio::test]
async fn only_watched_changes_embed_as_background_work() {
    let dir = tempfile::tempdir().unwrap();
    let (priorities, mut received) = mpsc::unbounded_channel();
    let (store, ingest, _) = setup_with_embedder(dir.path(), "test", |spec| IngestEmbedderMock {
        spec,
        calls: None,
        priorities: Some(priorities),
    })
    .await;
    let mut drain = || std::iter::from_fn(|| received.try_recv().ok()).collect::<Vec<_>>();
    let root = dunce::canonicalize(dir.path()).unwrap().join("project");
    std::fs::create_dir_all(&root).unwrap();
    let file = root.join("notes.md");
    std::fs::write(&file, "Watched notes about the build cache.").unwrap();
    let request = IngestRequest {
        watch: true,
        ..req(&file)
    };
    ingest
        .ingest_paths(request, quiet_progress())
        .await
        .unwrap();
    // An import the user asked for, and a saved note, keep normal priority.
    store
        .save_memory(memory("A note saved by hand."))
        .await
        .unwrap();
    assert_eq!(drain(), [false, false]);

    let (progress, mut updates) = mpsc::unbounded_channel();
    let ingest = ingest.with_watcher_callbacks(
        Arc::new(move |update| progress.send(update).unwrap()),
        Arc::new(|_| {}),
    );
    ingest.start_watcher().await.unwrap();
    watcher_job(&mut updates).await;
    std::fs::write(&file, "Changed watched notes about the build cache.").unwrap();
    let job = watcher_job(&mut updates).await;
    assert_eq!(job.last().unwrap().stage, INGEST_STAGE_COMPLETED);
    ingest.stop_watcher().await.unwrap();
    let watched = drain();
    assert!(!watched.is_empty() && watched.iter().all(|&background| background));
}

#[tokio::test]
async fn watcher_replaces_chunks_and_vectors_without_rewriting_linked_memory() {
    let dir = tempfile::tempdir().unwrap();
    let (store, ingest, tokens) = setup(dir.path(), "test").await;
    let file = dunce::canonicalize(dir.path()).unwrap().join("watched.md");
    std::fs::write(&file, "Original astronomy notes.").unwrap();
    let watch = IngestRequest {
        watch: true,
        ..req(&file)
    };
    assert!(
        ingest
            .ingest_paths(watch, quiet_progress())
            .await
            .unwrap()
            .errors
            .is_empty()
    );
    let doc = source_at(&store, &file).await.unwrap();
    let old = store.graph(GraphQuery::default()).await.unwrap().nodes[0].id;
    let written = store
        .insert_document_chunk(NewMemory {
            source_doc_id: Some(doc.id),
            source_client: Some("claude-code".into()),
            ..memory("Keep the telescope aligned to the north.")
        })
        .await
        .unwrap()
        .memory;
    let (changes, mut activity) = mpsc::unbounded_channel();
    let ingest = ingest.with_watcher_callbacks(
        quiet_progress(),
        Arc::new(move |event| {
            changes.send(event).unwrap();
        }),
    );
    ingest.start_watcher().await.unwrap();
    let new_text = "Revised telescope alignment notes.";
    let mut replacement = tempfile::NamedTempFile::new_in(dir.path()).unwrap();
    std::io::Write::write_all(&mut replacement, new_text.as_bytes()).unwrap();
    replacement.persist(&file).unwrap();
    wait_for_hash(&store, &file, Some(digest(new_text.as_bytes()))).await;
    ingest.stop_watcher().await.unwrap();

    let deleted = activity.try_recv().unwrap();
    let created = activity.try_recv().unwrap();
    assert_eq!(deleted.kind, MemoryChangeKind::Deleted);
    assert_eq!(deleted.memory_ids, vec![old]);
    assert_eq!(created.kind, MemoryChangeKind::Created);
    assert_eq!(created.source_client.as_deref(), Some("cobalt-ingest"));
    assert_eq!(created.memory_ids.len(), 1);
    assert!(activity.try_recv().is_err());
    let fresh = created.memory_ids[0];
    assert!(store.get_memory(old).await.unwrap().is_none());
    assert_eq!(
        store.get_memory(fresh).await.unwrap().unwrap().content,
        new_text
    );
    assert_eq!(
        store.get_memory(written.id).await.unwrap().unwrap(),
        written
    );
    let updated = source_at(&store, &file).await.unwrap();
    assert_eq!(updated.id, doc.id);
    assert_eq!(updated.total_tokens, tokens.count(new_text) as i64);
    let index = SqliteVec::open(&store, 2).await.unwrap();
    let hits = index
        .search(&[1.0, 0.0], 10, &VectorFilter::default())
        .await
        .unwrap();
    assert_eq!(hits.len(), 2);
    assert!(hits.iter().any(|hit| hit.memory_id == fresh));

    std::fs::remove_file(&file).unwrap();
    ingest.start_watcher().await.unwrap();
    wait_for_hash(&store, &file, None).await;
    ingest.stop_watcher().await.unwrap();
    let archived = store.get_memory(fresh).await.unwrap().unwrap();
    assert_eq!(archived.status, MemoryStatus::Archived);
    assert_eq!(archived.version_reason.as_deref(), Some("file deleted"));
    assert_eq!(
        store.get_memory(written.id).await.unwrap().unwrap(),
        written
    );
    assert_eq!(
        activity.try_recv().unwrap().kind,
        MemoryChangeKind::Archived
    );
}

#[tokio::test]
async fn watched_directory_discovers_and_retires_files_under_moved_or_deleted_subtrees() {
    let dir = tempfile::tempdir().unwrap();
    let (store, ingest, _) = setup(dir.path(), "test").await;
    let root = dunce::canonicalize(dir.path()).unwrap().join("documents");
    std::fs::create_dir(&root).unwrap();
    std::fs::write(
        root.join(".memoryignore"),
        "/hidden.md
",
    )
    .unwrap();
    let watch = IngestRequest {
        watch: true,
        ..req(&root)
    };
    assert!(
        ingest
            .ingest_paths(watch, quiet_progress())
            .await
            .unwrap()
            .errors
            .is_empty()
    );
    ingest.start_watcher().await.unwrap();
    let nested = root.join("nested");
    std::fs::create_dir(&nested).unwrap();
    let first = nested.join("first.md");
    let second = root.join("second.md");
    let text = b"New field notes";
    std::fs::write(&first, text).unwrap();
    std::fs::write(&second, b"Root notes").unwrap();
    let excluded = [
        root.join("hidden.md"),
        root.join(".env"),
        nested.join("oversized.txt"),
    ];
    std::fs::write(&excluded[0], text).unwrap();
    std::fs::write(&excluded[1], text).unwrap();
    std::fs::write(&excluded[2], vec![b'x'; 2 * 1024 * 1024 + 1]).unwrap();
    wait_for_hash(&store, &first, Some(digest(text))).await;
    wait_for_hash(&store, &second, Some(digest(b"Root notes"))).await;
    let before = store.graph(GraphQuery::default()).await.unwrap();
    assert_eq!(before.nodes.len(), 2);
    let moved = dir.path().join("moved");
    std::fs::rename(&nested, &moved).unwrap();
    wait_for_hash(&store, &first, None).await;
    std::fs::remove_dir_all(&root).unwrap();
    wait_for_hash(&store, &second, None).await;
    ingest.stop_watcher().await.unwrap();
    for file in excluded {
        assert!(
            source_at(&store, &file).await.is_none(),
            "{}",
            file.display()
        );
    }
    for node in before.nodes {
        let row = store.get_memory(node.id).await.unwrap().unwrap();
        assert_eq!(row.status, MemoryStatus::Archived);
        assert_eq!(row.version_reason.as_deref(), Some("file deleted"));
    }
}

#[tokio::test]
async fn a_nested_project_keeps_its_files_when_the_outer_folder_is_walked() {
    let dir = tempfile::tempdir().unwrap();
    let (store, ingest, _) = setup(dir.path(), "test").await;
    let app = dunce::canonicalize(dir.path()).unwrap().join("app");
    let api = app.join("api");
    std::fs::create_dir_all(&api).unwrap();
    let outer_file = app.join("readme.md");
    let inner_file = api.join("service.md");
    std::fs::write(&outer_file, b"App overview notes").unwrap();
    std::fs::write(&inner_file, b"API service notes").unwrap();
    let project = |name: &str, root: &Path| NewProject {
        name: name.into(),
        root_path: Some(path(root)),
        color_hex: None,
    };
    let app_project = store.create_project(project("App", &app)).await.unwrap();
    let walk = |root: &Path, id| IngestRequest {
        watch: true,
        project_id: Some(id),
        ..req(root)
    };
    // The outer folder first: the inner file starts in "App".
    ingest
        .ingest_paths(walk(&app, app_project.id), quiet_progress())
        .await
        .unwrap();
    let owner = |doc: Option<SourceDocument>| doc.unwrap().project_id;
    assert_eq!(
        owner(source_at(&store, &inner_file).await),
        Some(app_project.id)
    );
    // "api" becomes its own project and takes its files.
    let api_project = store.create_project(project("Api", &api)).await.unwrap();
    ingest
        .ingest_paths(walk(&api, api_project.id), quiet_progress())
        .await
        .unwrap();
    assert_eq!(
        owner(source_at(&store, &inner_file).await),
        Some(api_project.id)
    );
    // Walking the outer folder again must not pull them back.
    ingest
        .ingest_paths(walk(&app, app_project.id), quiet_progress())
        .await
        .unwrap();
    assert_eq!(
        owner(source_at(&store, &inner_file).await),
        Some(api_project.id)
    );
    assert_eq!(
        owner(source_at(&store, &outer_file).await),
        Some(app_project.id)
    );
    // Nor does the watcher when the file changes.
    ingest.start_watcher().await.unwrap();
    std::fs::write(&inner_file, b"API service notes, edited").unwrap();
    wait_for_hash(
        &store,
        &inner_file,
        Some(digest(b"API service notes, edited")),
    )
    .await;
    ingest.stop_watcher().await.unwrap();
    assert_eq!(
        owner(source_at(&store, &inner_file).await),
        Some(api_project.id)
    );
    assert_eq!(
        owner(source_at(&store, &outer_file).await),
        Some(app_project.id)
    );
}

#[tokio::test]
async fn watcher_completes_one_scan_for_a_directory_larger_than_its_event_queue() {
    let dir = tempfile::tempdir().unwrap();
    let (_, ingest, _) = setup(dir.path(), "test").await;
    let root = dunce::canonicalize(dir.path()).unwrap().join("project");
    std::fs::create_dir(&root).unwrap();
    for index in 0..1101 {
        std::fs::write(root.join(format!("notes-{index}.md")), "").unwrap();
    }
    let initial = ingest
        .ingest_paths(
            IngestRequest {
                watch: true,
                ..req(&root)
            },
            quiet_progress(),
        )
        .await
        .unwrap();
    assert!(initial.errors.is_empty(), "{:?}", initial.errors);

    let (progress, mut updates) = mpsc::unbounded_channel();
    let ingest = ingest.with_watcher_callbacks(
        Arc::new(move |update| progress.send(update).unwrap()),
        Arc::new(|_| {}),
    );
    ingest.start_watcher().await.unwrap();
    let job = watcher_job(&mut updates).await;
    assert_eq!(job.last().unwrap().stage, INGEST_STAGE_COMPLETED);
    let next = tokio::time::timeout(Duration::from_secs(3), updates.recv()).await;
    ingest.stop_watcher().await.unwrap();
    assert!(next.is_err(), "unexpected watcher update: {next:?}");
}

#[tokio::test]
async fn watcher_filters_ignored_events_and_reloads_rules_when_they_change() {
    let dir = tempfile::tempdir().unwrap();
    let (store, ingest, _) = setup(dir.path(), "test").await;
    let root = dunce::canonicalize(dir.path()).unwrap().join("project");
    std::fs::create_dir(&root).unwrap();
    let rules = root.join(".memoryignore");
    std::fs::write(&rules, "/excluded/\n").unwrap();
    let ignored = [".git", "target", "node_modules", "excluded"].map(|name| root.join(name));
    for folder in &ignored {
        std::fs::create_dir(folder).unwrap();
    }
    let project = store
        .create_project(NewProject {
            name: "Ignored events".into(),
            root_path: Some(path(&root)),
            color_hex: None,
        })
        .await
        .unwrap();
    let initial = ingest
        .ingest_paths(
            IngestRequest {
                watch: true,
                project_id: Some(project.id),
                ..req(&root)
            },
            quiet_progress(),
        )
        .await
        .unwrap();
    assert!(initial.errors.is_empty(), "{:?}", initial.errors);

    let (progress, mut updates) = mpsc::unbounded_channel();
    let ingest = ingest.with_watcher_callbacks(
        Arc::new(move |update| progress.send(update).unwrap()),
        Arc::new(|_| {}),
    );
    ingest.start_watcher().await.unwrap();
    assert_eq!(
        watcher_job(&mut updates).await.last().unwrap().stage,
        INGEST_STAGE_COMPLETED
    );
    let content = b"Previously excluded notes";
    for folder in &ignored {
        std::fs::write(folder.join("notes.md"), content).unwrap();
    }
    assert!(
        tokio::time::timeout(Duration::from_millis(1250), updates.recv())
            .await
            .is_err()
    );

    std::fs::write(&rules, "").unwrap();
    let included = ignored[3].join("notes.md");
    wait_for_hash(&store, &included, Some(digest(content))).await;
    assert_eq!(
        watcher_job(&mut updates).await.last().unwrap().stage,
        INGEST_STAGE_COMPLETED
    );
    ingest.stop_watcher().await.unwrap();
}

#[tokio::test]
async fn watcher_coalesces_a_multi_file_burst_and_skips_unchanged_hashes() {
    let dir = tempfile::tempdir().unwrap();
    let (store, mut ingest, tokens) = setup(dir.path(), "test").await;
    let root = dunce::canonicalize(dir.path()).unwrap().join("project");
    std::fs::create_dir(&root).unwrap();
    let project = store
        .create_project(NewProject {
            name: "Burst".into(),
            root_path: Some(path(&root)),
            color_hex: None,
        })
        .await
        .unwrap();
    let files: Vec<_> = (0..12)
        .map(|i| root.join(format!("notes-{i}.md")))
        .collect();
    for file in &files {
        std::fs::write(file, "Initial notes").unwrap();
    }
    let watch = IngestRequest {
        watch: true,
        project_id: Some(project.id),
        ..req(&root)
    };
    ingest.ingest_paths(watch, quiet_progress()).await.unwrap();
    let counts = Arc::new(AtomicUsize::new(0));
    Arc::get_mut(&mut ingest.inner).unwrap().tokens = Arc::new(CountingTokenCounterMock {
        inner: tokens,
        counts: counts.clone(),
    });
    let (progress, mut updates) = mpsc::unbounded_channel();
    let (changes, mut activity) = mpsc::unbounded_channel();
    let ingest = ingest.with_watcher_callbacks(
        Arc::new(move |update| progress.send(update).unwrap()),
        Arc::new(move |event| changes.send(event).unwrap()),
    );
    ingest.start_watcher().await.unwrap();
    let initial = watcher_job(&mut updates).await;
    assert_eq!(initial.last().unwrap().stage, INGEST_STAGE_COMPLETED);
    assert_eq!(counts.load(Ordering::Relaxed), 0);

    // Change only the metadata, preserving the SHA-256.
    for file in &files {
        std::fs::File::options()
            .write(true)
            .open(file)
            .unwrap()
            .set_modified(std::time::SystemTime::now() - Duration::from_secs(60))
            .unwrap();
    }
    let unchanged = watcher_job(&mut updates).await;
    assert_eq!(unchanged.last().unwrap().stage, INGEST_STAGE_COMPLETED);
    assert_eq!(counts.load(Ordering::Relaxed), 0);
    assert!(activity.try_recv().is_err());

    for file in &files {
        std::fs::write(file, "Draft notes").unwrap();
        std::fs::write(file, "Final notes").unwrap();
    }
    let burst = watcher_job(&mut updates).await;
    assert_eq!(burst.last().unwrap().stage, INGEST_STAGE_COMPLETED);
    assert_eq!(burst.last().unwrap().total, files.len() as u64);
    assert!(
        burst
            .iter()
            .all(|event| event.project_id == Some(project.id))
    );
    for file in &files {
        wait_for_hash(&store, file, Some(digest(b"Final notes"))).await;
    }
    assert!(
        tokio::time::timeout(Duration::from_millis(750), updates.recv())
            .await
            .is_err()
    );
    ingest.stop_watcher().await.unwrap();
    assert_eq!(
        std::iter::from_fn(|| activity.try_recv().ok()).count(),
        files.len() * 2
    );
}

async fn watcher_job(updates: &mut mpsc::UnboundedReceiver<IngestProgress>) -> Vec<IngestProgress> {
    // Long enough for a machine busy with other work; only a failure waits this long.
    tokio::time::timeout(Duration::from_secs(30), async {
        let mut events = vec![updates.recv().await.unwrap()];
        assert_eq!(events[0].stage, INGEST_STAGE_SCANNING);
        while !is_terminal(events.last().unwrap()) {
            events.push(updates.recv().await.unwrap());
        }
        assert!(
            events
                .iter()
                .all(|event| event.background && event.job_id == events[0].job_id)
        );
        events
    })
    .await
    .unwrap()
}

struct CountingTokenCounterMock {
    counts: Arc<AtomicUsize>,
    inner: Arc<dyn TokenCounter>,
}

impl TokenCounter for CountingTokenCounterMock {
    fn encoding(&self) -> TokenEncoding {
        self.inner.encoding()
    }

    fn count(&self, text: &str) -> usize {
        self.counts.fetch_add(1, Ordering::Relaxed);
        self.inner.count(text)
    }

    fn truncate(&self, text: &str, max_tokens: usize) -> String {
        self.counts.fetch_add(1, Ordering::Relaxed);
        self.inner.truncate(text, max_tokens)
    }
}

#[tokio::test]
async fn stopping_watcher_stops_active_reconciliation_between_chunks() {
    let dir = tempfile::tempdir().unwrap();
    let (calls, mut embeddings) = mpsc::unbounded_channel();
    let (store, ingest, _) = setup_with_embedder_gate(dir.path(), "test", Some(calls)).await;
    let file = dir.path().join("watched.md");
    std::fs::write(&file, "").unwrap();
    let watch = IngestRequest {
        watch: true,
        ..req(&file)
    };
    let initial = ingest.ingest_paths(watch, quiet_progress()).await.unwrap();
    assert!(initial.errors.is_empty());
    let (progress, mut updates) = mpsc::unbounded_channel();
    let ingest = ingest.with_watcher_callbacks(
        Arc::new(move |event| progress.send(event).unwrap()),
        Arc::new(|_| {}),
    );
    ingest.start_watcher().await.unwrap();
    assert_eq!(
        watcher_job(&mut updates).await.last().unwrap().stage,
        INGEST_STAGE_COMPLETED
    );
    std::fs::write(&file, "astronomy apple bronze cactus diamond eagle forest guitar harp iron jelly kitten lemon moon nest ocean piano quartz ribbon star tulip umbrella violet wolf xylophone yarn zebra").unwrap();

    tokio::time::timeout(Duration::from_secs(10), async {
        let (_, in_flight) = embeddings.recv().await.unwrap();
        let initial = updates.recv().await.unwrap();
        assert_eq!(initial.stage, INGEST_STAGE_SCANNING);
        let embedding = loop {
            let event = updates.recv().await.unwrap();
            assert!(!is_terminal(&event));
            if event.stage == INGEST_STAGE_EMBEDDING {
                break event;
            }
        };
        assert!(embedding.background);
        assert_eq!(embedding.job_id, initial.job_id);
        assert_eq!((embedding.processed, embedding.total), (0, 1));
        assert_eq!(embedding.file_chunks_done, Some(0));
        assert!(embedding.file_chunks_total.is_some_and(|total| total > 0));
        let (stopped, ()) = tokio::join!(
            biased;
            ingest.stop_watcher(),
            async { in_flight.send(()).unwrap() },
        );
        stopped.unwrap();
        let terminal = loop {
            let event = updates.recv().await.unwrap();
            assert_eq!(event.job_id, initial.job_id);
            if is_terminal(&event) {
                break event;
            }
        };
        assert_eq!(terminal.stage, INGEST_STAGE_CANCELLED);
        assert_eq!(
            (terminal.file_chunks_done, terminal.file_chunks_total),
            (None, None)
        );
    })
    .await
    .unwrap();

    assert!(updates.try_recv().is_err());
    assert!(embeddings.try_recv().is_err());
    let doc = store
        .find_source_document_by_path(&path(&dunce::canonicalize(&file).unwrap()))
        .await
        .unwrap()
        .unwrap();
    assert_eq!(doc.file_hash, Some(digest(b"")));
    assert!(doc.is_watched);
}

#[tokio::test]
async fn portable_roundtrip_preserves_identity_isolates_collisions_and_reembeds() {
    let source = tempfile::tempdir().unwrap();
    let target = tempfile::tempdir().unwrap();
    let (origin, exporter, _) = setup(source.path(), "model-a").await;
    let (dest, importer, _) = setup(target.path(), "model-b").await;
    let project = origin
        .create_project(NewProject {
            name: "Recipes".into(),
            root_path: None,
            color_hex: None,
        })
        .await
        .unwrap();
    let project_note = origin
        .save_memory(NewMemory {
            project_id: Some(project.id),
            ..memory("Decide on schema validation.")
        })
        .await
        .unwrap()
        .memory;
    let imported_note = origin
        .save_memory(memory("We decided to use a narrow API."))
        .await
        .unwrap()
        .memory;
    let unrelated_local = dest
        .save_memory(memory("Keep existing external API."))
        .await
        .unwrap()
        .memory;
    let capsule = source.path().join("selected.cbrain");
    let manifest = exporter
        .export_capsule(CapsuleExportRequest {
            project_id: Some(project.id),
            memory_ids: vec![],
            dest_path: path(&capsule),
        })
        .await
        .unwrap();
    assert_eq!(manifest.memory_count, 1);
    assert_eq!(manifest.dimensions, 2);
    assert_eq!(manifest.checksums.len(), 1);
    let report = importer.import_capsule(&path(&capsule)).await.unwrap();
    assert_eq!(
        (report.inserted, report.projects_created, report.reembedded),
        (1, 1, 1)
    );
    assert_eq!(
        dest.get_memory(project_note.id)
            .await
            .unwrap()
            .unwrap()
            .content,
        project_note.content
    );
    assert_eq!(
        importer
            .import_capsule(&path(&capsule))
            .await
            .unwrap()
            .skipped_identical,
        1
    );

    let backup = source.path().join("all.cobalt-backup");
    let manifest = exporter
        .export_backup(BackupExportRequest {
            dest_path: path(&backup),
            password: Some("portable passphrase".into()),
            include_history: true,
        })
        .await
        .unwrap();
    assert!(manifest.encrypted);
    assert_eq!(manifest.counts.memories, 2);
    assert!(matches!(
        importer
            .import_backup(BackupImportRequest {
                path: path(&backup),
                password: None
            })
            .await,
        Err(CobaltError::InvalidInput(_))
    ));
    let report = importer
        .import_backup(BackupImportRequest {
            path: path(&backup),
            password: Some("portable passphrase".into()),
        })
        .await
        .unwrap();
    assert_eq!(
        (
            report.inserted,
            report.skipped_identical,
            report.isolated,
            report.reembedded
        ),
        (1, 1, 1, 1)
    );
    assert!(report.review_branch.unwrap().starts_with("import-"));
    let local = dest.get_memory(unrelated_local.id).await.unwrap().unwrap();
    assert_eq!(local.status, MemoryStatus::Active);
    assert_ne!(
        dest.get_memory(imported_note.id)
            .await
            .unwrap()
            .unwrap()
            .branch_id,
        local.branch_id
    );
}

#[tokio::test]
async fn capsule_drops_trusted_metadata_and_handoffs_preserved_by_backup() {
    let source = tempfile::tempdir().unwrap();
    let target = tempfile::tempdir().unwrap();
    let (origin, exporter, _) = setup(source.path(), "test").await;
    let (dest, importer, _) = setup(target.path(), "test").await;
    let original = origin
        .save_memory(NewMemory {
            category: MemoryCategory::Preference,
            is_core_pin: true,
            source_client: Some("local-client".into()),
            ..memory("Prefer local search.")
        })
        .await
        .unwrap()
        .memory;
    let handoff = origin
        .create_handoff(NewHandoff {
            project_id: None,
            source_client: "local-client".into(),
            summary: "Review the search design.".into(),
            last_error: None,
            open_files: vec![],
            ttl_hours: None,
            is_auto: false,
        })
        .await
        .unwrap();

    let backup = source.path().join("history.cobalt-backup");
    exporter
        .export_backup(BackupExportRequest {
            dest_path: path(&backup),
            password: None,
            include_history: true,
        })
        .await
        .unwrap();
    let capsule = source.path().join("shared.cbrain");
    let mut manifest = exporter
        .export_capsule(CapsuleExportRequest {
            project_id: None,
            memory_ids: vec![original.id],
            dest_path: path(&capsule),
        })
        .await
        .unwrap();
    // Use the same data in both archives to cover capsules that include handoffs.
    let mut backup_zip = zip::ZipArchive::new(std::fs::File::open(&backup).unwrap()).unwrap();
    let mut data = Vec::new();
    backup_zip
        .by_name("data.json")
        .unwrap()
        .read_to_end(&mut data)
        .unwrap();
    manifest.checksums.insert("data.json".into(), digest(&data));
    let mut archive = zip::ZipWriter::new(std::fs::File::create(&capsule).unwrap());
    let options = zip::write::SimpleFileOptions::default();
    archive.start_file("manifest.json", options).unwrap();
    serde_json::to_writer(&mut archive, &manifest).unwrap();
    archive.start_file("data.json", options).unwrap();
    std::io::Write::write_all(&mut archive, &data).unwrap();
    archive.finish().unwrap();

    assert_eq!(
        importer
            .import_capsule(&path(&capsule))
            .await
            .unwrap()
            .inserted,
        1
    );
    let shared = dest.get_memory(original.id).await.unwrap().unwrap();
    assert_eq!(shared.category, MemoryCategory::Note);
    assert!(!shared.is_core_pin);
    assert_eq!(shared.source_client.as_deref(), Some("cobalt-import"));
    assert!(dest.portable_handoffs().await.unwrap().is_empty());

    let restored = tempfile::tempdir().unwrap();
    let (dest, importer, _) = setup(restored.path(), "test").await;
    importer
        .import_backup(BackupImportRequest {
            path: path(&backup),
            password: None,
        })
        .await
        .unwrap();
    let restored = dest.get_memory(original.id).await.unwrap().unwrap();
    assert_eq!(restored.category, MemoryCategory::Preference);
    assert!(restored.is_core_pin);
    assert_eq!(restored.source_client.as_deref(), Some("local-client"));
    assert_eq!(dest.portable_handoffs().await.unwrap(), vec![handoff]);

    let collision = tempfile::tempdir().unwrap();
    let (dest, importer, _) = setup(collision.path(), "test").await;
    let mut older = original.clone();
    older.content = "Prefer the existing search configuration.".into();
    older.content_hash = digest(older.content.as_bytes());
    older.updated_at -= Duration::from_secs(2);
    dest.insert_portable_memory(older, None).await.unwrap();

    let report = importer.import_capsule(&path(&capsule)).await.unwrap();
    assert_eq!(
        (report.inserted, report.isolated, report.superseded),
        (1, 1, 0)
    );
    let local = dest.get_memory(original.id).await.unwrap().unwrap();
    assert_eq!(local.content, "Prefer the existing search configuration.");
    assert_eq!(local.status, MemoryStatus::Active);
    assert!(local.is_core_pin);
    let review = dest
        .list_branches()
        .await
        .unwrap()
        .into_iter()
        .find(|branch| Some(&branch.name) == report.review_branch.as_ref())
        .unwrap();
    let nodes = dest
        .graph(GraphQuery {
            branch_id: Some(review.id),
            ..Default::default()
        })
        .await
        .unwrap()
        .nodes;
    assert_eq!(nodes.len(), 1);
    assert_eq!(nodes[0].category, MemoryCategory::Note);
    assert!(!nodes[0].is_core_pin);
}

#[tokio::test]
async fn imports_backups_with_schema_specific_metadata_and_telemetry() {
    let source = tempfile::tempdir().unwrap();
    let (origin, exporter, _) = setup(source.path(), "test").await;
    let doc = origin
        .upsert_source_document(NewSourceDocument {
            project_id: None,
            file_path: path(&source.path().join("source.md")),
            is_dir: false,
            source_type: None,
            file_hash: Some(digest(b"The latest document version.")),
            total_tokens: 10,
            is_watched: false,
        })
        .await
        .unwrap();
    let row = origin
        .save_memory(NewMemory {
            source_doc_id: Some(doc.id),
            ..memory("A note from a portable backup.")
        })
        .await
        .unwrap()
        .memory;
    let source_hash = digest(b"The document version linked to this note.");
    origin
        .set_memory_source_hash(row.id, Some(source_hash.clone()))
        .await
        .unwrap();
    let legacy = NewHandoff {
        project_id: None,
        source_client: "local-client".into(),
        summary: "[auto] Legacy marker".into(),
        last_error: None,
        open_files: vec![],
        ttl_hours: None,
        is_auto: false,
    };
    let marked = origin.create_handoff(legacy.clone()).await.unwrap();
    let automatic = origin
        .create_handoff(NewHandoff {
            summary: "Automatic handoff without a marker".into(),
            is_auto: true,
            ..legacy
        })
        .await
        .unwrap();
    let reuse = origin
        .record_event(NewTelemetryEvent {
            client_name: "local-client".into(),
            operation: TelemetryOperation::Reuse,
            query_text: None,
            returned_items: vec![ReturnedItem {
                memory_id: row.id,
                source_doc_id: None,
                similarity_score: 1.0,
                chunk_tokens: 10,
                content_snapshot: None,
            }],
            injected_tokens: 4,
            output_tokens_saved: 10,
            latency_ms: 1,
            project_id: None,
        })
        .await
        .unwrap();
    let current = source.path().join("current.cobalt-backup");
    let mut manifest = exporter
        .export_backup(BackupExportRequest {
            dest_path: path(&current),
            password: None,
            include_history: true,
        })
        .await
        .unwrap();
    assert_eq!(manifest.schema_version, cobalt_store::SCHEMA_VERSION);

    let mut current = zip::ZipArchive::new(std::fs::File::open(current).unwrap()).unwrap();
    let current_data: serde_json::Value =
        serde_json::from_reader(current.by_name("data.json").unwrap()).unwrap();
    // The same 10 avoided and 6 saved tokens encode zero extra reuse output in v1/v2.
    for (version, expected_saved) in [(1, 0), (2, 0), (10, 6), (11, 6)] {
        let mut data = current_data.clone();
        if version < 11 {
            for memory in data["memories"].as_array_mut().unwrap() {
                memory.as_object_mut().unwrap().remove("source_hash");
            }
            for handoff in data["handoffs"].as_array_mut().unwrap() {
                handoff.as_object_mut().unwrap().remove("is_auto");
            }
        }
        let data = serde_json::to_vec(&data).unwrap();
        manifest.schema_version = version;
        manifest.checksums.insert("data.json".into(), digest(&data));
        let backup = source
            .path()
            .join(format!("schema-{version}.cobalt-backup"));
        let mut archive = zip::ZipWriter::new(std::fs::File::create(&backup).unwrap());
        let options = zip::write::SimpleFileOptions::default();
        archive.start_file("manifest.json", options).unwrap();
        serde_json::to_writer(&mut archive, &manifest).unwrap();
        archive.start_file("data.json", options).unwrap();
        std::io::Write::write_all(&mut archive, &data).unwrap();
        archive.finish().unwrap();

        let target = tempfile::tempdir().unwrap();
        let (dest, importer, _) = setup(target.path(), "test").await;
        let report = importer
            .import_backup(BackupImportRequest {
                path: path(&backup),
                password: None,
            })
            .await
            .unwrap();
        assert_eq!(report.inserted, 1);
        let restored = dest.get_memory(row.id).await.unwrap().unwrap();
        assert_eq!(restored.content, row.content);
        assert_eq!(
            restored.source_hash,
            (version == 11).then(|| source_hash.clone())
        );
        let handoffs = dest.portable_handoffs().await.unwrap();
        assert_eq!(handoffs.len(), 2);
        assert_eq!(
            handoffs
                .iter()
                .find(|entry| entry.id == marked.id)
                .unwrap()
                .is_auto,
            version < 11
        );
        assert_eq!(
            handoffs
                .iter()
                .find(|entry| entry.id == automatic.id)
                .unwrap()
                .is_auto,
            version == 11
        );
        let restored = dest.get_telemetry_log(reuse.id).await.unwrap().unwrap();
        assert_eq!(restored.saved_tokens, expected_saved, "schema {version}");
    }
}

#[tokio::test]
async fn newer_same_uuid_supersedes_once_and_corrupt_archive_writes_nothing() {
    let source = tempfile::tempdir().unwrap();
    let target = tempfile::tempdir().unwrap();
    let (origin, exporter, _) = setup(source.path(), "test").await;
    let (dest, importer, _) = setup(target.path(), "test").await;
    let row = origin
        .save_memory(memory("First imported text."))
        .await
        .unwrap()
        .memory;
    let backup = source.path().join("all.cobalt-backup");
    exporter
        .export_backup(BackupExportRequest {
            dest_path: path(&backup),
            password: None,
            include_history: false,
        })
        .await
        .unwrap();
    let arg = BackupImportRequest {
        path: path(&backup),
        password: None,
    };
    let mut older = row.clone();
    older.content = "Older local text.".into();
    older.content_hash = digest(older.content.as_bytes());
    older.updated_at -= std::time::Duration::from_secs(2);
    dest.insert_portable_memory(older, None).await.unwrap();
    assert_eq!(
        importer
            .import_backup(arg.clone())
            .await
            .unwrap()
            .superseded,
        1
    );
    let older = dest.get_memory(row.id).await.unwrap().unwrap();
    assert_eq!(older.status, MemoryStatus::Superseded);
    assert_eq!(
        older.version_reason.as_deref(),
        Some("Superseded by newer imported memory")
    );
    let next = dest
        .get_memory(older.superseded_by.unwrap())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(next.content, row.content);
    assert_eq!(
        importer
            .import_backup(arg.clone())
            .await
            .unwrap()
            .skipped_identical,
        1
    );
    let mut corrupted = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    let mut original = zip::ZipArchive::new(std::fs::File::open(&backup).unwrap()).unwrap();
    let mut archived_manifest = original.by_name("manifest.json").unwrap();
    let mut manifest = Vec::new();
    std::io::Read::read_to_end(&mut archived_manifest, &mut manifest).unwrap();
    drop(archived_manifest);
    drop(original);
    corrupted
        .start_file("manifest.json", zip::write::SimpleFileOptions::default())
        .unwrap();
    std::io::Write::write_all(&mut corrupted, &manifest).unwrap();
    corrupted
        .start_file("data.json", zip::write::SimpleFileOptions::default())
        .unwrap();
    std::io::Write::write_all(&mut corrupted, b"{}").unwrap();
    std::fs::write(&backup, corrupted.finish().unwrap().into_inner()).unwrap();
    assert!(matches!(
        importer.import_backup(arg).await,
        Err(CobaltError::Integrity(message)) if message.contains("checksum")
    ));
    assert_eq!(dest.get_memory(next.id).await.unwrap().unwrap(), next);
}

#[tokio::test]
async fn backup_retains_version_links_handoff_and_scrubbed_telemetry_history() {
    let source = tempfile::tempdir().unwrap();
    let target = tempfile::tempdir().unwrap();
    let (origin, exporter, _) = setup(source.path(), "test").await;
    let (dest, importer, _) = setup(target.path(), "test").await;
    let first = origin
        .save_memory(memory("First version."))
        .await
        .unwrap()
        .memory;
    let last = origin
        .update_memory(UpdateMemoryRequest {
            memory_id: first.id,
            new_content: "New version.".into(),
            reason: "Decision revised".into(),
            source_client: None,
            confidence: None,
        })
        .await
        .unwrap()
        .memory;
    let handoff = origin
        .create_handoff(NewHandoff {
            project_id: None,
            source_client: "local-client".into(),
            summary: "Review the change.".into(),
            last_error: None,
            open_files: vec![".env".into(), "README.md".into()],
            ttl_hours: None,
            is_auto: false,
        })
        .await
        .unwrap();
    origin
        .record_event(NewTelemetryEvent {
            client_name: "local-client".into(),
            operation: TelemetryOperation::Read,
            query_text: Some("Ask support at team@cobalt.invalid".into()),
            returned_items: vec![ReturnedItem {
                memory_id: last.id,
                source_doc_id: None,
                similarity_score: 1.0,
                chunk_tokens: 10,
                content_snapshot: Some("Contact team@cobalt.invalid".into()),
            }],
            injected_tokens: 4,
            output_tokens_saved: 2,
            latency_ms: 1,
            project_id: None,
        })
        .await
        .unwrap();
    let archive = source.path().join("history.cobalt-backup");
    let manifest = exporter
        .export_backup(BackupExportRequest {
            dest_path: path(&archive),
            password: None,
            include_history: true,
        })
        .await
        .unwrap();
    assert_eq!(
        (
            manifest.counts.memories,
            manifest.counts.handoffs,
            manifest.counts.telemetry_logs
        ),
        (2, 1, 1)
    );
    let args = BackupImportRequest {
        path: path(&archive),
        password: None,
    };
    assert_eq!(
        importer.import_backup(args.clone()).await.unwrap().inserted,
        2
    );
    assert_eq!(
        importer
            .import_backup(args)
            .await
            .unwrap()
            .skipped_identical,
        2
    );
    let chain = dest.memory_history(first.id).await.unwrap();
    assert_eq!(chain.len(), 2);
    assert_eq!(chain[0].superseded_by, Some(last.id));
    assert_eq!(chain[0].version_reason.as_deref(), Some("Decision revised"));
    let logs = dest
        .query_telemetry(TelemetryQuery::default())
        .await
        .unwrap();
    assert_eq!(logs.total, 1);
    // Reads credit 10 avoided tokens minus 4 injected tokens. Output savings apply only to reuse.
    assert_eq!(logs.items[0].saved_tokens, 6);
    assert_eq!(
        logs.items[0].query_text.as_deref(),
        Some("Ask support at [REDACTED:email]")
    );
    let restored = dest.portable_handoffs().await.unwrap();
    assert_eq!(restored[0].id, handoff.id);
    assert_eq!(restored[0].open_files, vec!["README.md"]);
}

mod ocr;
mod on_purpose;
mod watched_folders;
mod watcher_refresh;

#[test]
fn only_real_credentials_block_a_path() {
    use crate::documents::{display_path, path_has_credential};
    // macOS temp folder, Google Drive on macOS and a UUID folder: ordinary paths.
    let temp = "/private/var/folders/jn/h2s6tv791h76hrvb66f711gm0000gn/T/.tmp6xNo2Y/folder/z.md";
    let drive = "/Users/ana/Library/CloudStorage/GoogleDrive-ana.lopez@gmail.com/My Drive/plan.md";
    let uuid = "/home/ana/exports/3f2b8c1e-9d4a-4b7e-a1c2-5e6f7a8b9c0d/notes.md";
    for path in [temp, drive, uuid] {
        assert!(!path_has_credential(path), "{path}");
        assert_eq!(display_path(path), path);
    }
    let key = "/home/ana/keys/sk-ant-api03-AbCdEfGhIjKlMnOpQrStUvWxYz012345/notes.md";
    assert!(path_has_credential(key));
    assert!(!display_path(key).contains("sk-ant-api03"));
}
