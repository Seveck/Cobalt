//! Release timing on a generated text corpus with local e5-small artifacts.
//! cargo test --release -p cobalt-ingest --test release_indexing -- --ignored --nocapture
use std::sync::Arc;
use std::time::{Duration, Instant};

use cobalt_core::engine::MODEL_MULTILINGUAL_E5_SMALL;
use cobalt_core::enums::TokenEncoding;
use cobalt_core::traits::{Embedder, IngestService as _, SearchService};
use cobalt_core::transfer::IngestRequest;
use cobalt_embeddings::{FastembedEmbedder, TiktokenCounter};
use cobalt_ingest::IngestService;
use cobalt_store::SqliteStore;

fn rss(field: &str) -> Option<u64> {
    let status = std::fs::read_to_string("/proc/self/status").ok()?;
    status.lines().find_map(|line| {
        line.strip_prefix(field)?
            .split_whitespace()
            .next()?
            .parse()
            .ok()
    })
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "measures release indexing with installed multilingual-e5-small"]
async fn release_indexing() -> Result<(), Box<dyn std::error::Error>> {
    let temp = match std::env::var_os("COBALT_PERF_TMP") {
        Some(path) => tempfile::tempdir_in(path)?,
        None => tempfile::tempdir()?,
    };
    let docs = temp.path().join("docs");
    std::fs::create_dir(&docs)?;
    let paths: Vec<_> = (0..12)
        .map(|index| docs.join(format!("{index}.txt")))
        .collect();
    let corpus = |revision| -> std::io::Result<()> {
        for (index, path) in paths.iter().enumerate() {
            let paragraph = "El manual describe los pasos para configurar permisos de acceso. \
                The operator records each change before checking the database connection. ";
            let text: String = (0..64)
                .map(|section| {
                    format!("Record {index}, section {section}, version {revision}. {paragraph}\n")
                })
                .collect();
            std::fs::write(path, text)?;
        }
        Ok(())
    };
    let request = IngestRequest {
        paths: paths
            .iter()
            .map(|path| path.to_string_lossy().into_owned())
            .collect(),
        project_id: None,
        watch: true,
        mark_reusable: false,
        ocr: false,
    };
    let db = temp.path().join("cobalt.db");
    let tokens = Arc::new(TiktokenCounter::new(TokenEncoding::Cl100kBase));
    let embedder = Arc::new(FastembedEmbedder::from_catalog(
        MODEL_MULTILINGUAL_E5_SMALL,
    )?);
    let store = Arc::new(
        SqliteStore::open_at(db.clone())
            .await?
            .with_usearch(embedder.clone(), tokens.clone())
            .await?,
    );
    let ingest = Arc::new(IngestService::with_sqlite_store(store.clone(), tokens));
    let events = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let progress: cobalt_core::traits::ProgressSink<_> = {
        let events = events.clone();
        Arc::new(move |_| {
            events.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        })
    };
    eprintln!("before_indexing_rss_kib={:?}", rss("VmRSS:"));
    for (pass, version) in [1, 2, 2].into_iter().enumerate() {
        if pass < 2 {
            corpus(version)?;
        }
        let started = Instant::now();
        let mut latencies = Vec::new();
        let mut ingest_job = tokio::spawn({
            let (ingest, request, progress) = (ingest.clone(), request.clone(), progress.clone());
            async move { ingest.ingest_paths(request, progress).await }
        });
        let report = loop {
            tokio::select! {
                result = &mut ingest_job => break result??,
                () = tokio::time::sleep(Duration::from_millis(80)) => {
                    let start = Instant::now();
                    let _ = store.search(cobalt_core::search::SearchRequest {
                        query: "database connection permissions".into(),
                        scope: Default::default(),
                        branch_id: None,
                        top_k: Some(5),
                        include_archived: false,
                        filter: Default::default(),
                        rrf_override: None,
                        record_hits: false,
                        expand_graph: false,
                    }).await?;
                    latencies.push(start.elapsed().as_secs_f64() * 1000.0);
                }
            }
        };
        assert!(report.errors.is_empty(), "{:?}", report.errors);
        if pass < 2 {
            assert!(report.memories_created > 0, "{report:?}");
        } else {
            assert_eq!(report.documents_unchanged, 12);
        }
        latencies.sort_by(f64::total_cmp);
        let p95 = latencies.get((latencies.len() * 95).div_ceil(100).saturating_sub(1));
        eprintln!(
            "pass={pass} indexing_ms={:.1} chunks={} progress={} searches={} p95_ms={p95:?} wal_bytes={} rss_kib={:?} peak_rss_kib={:?}",
            started.elapsed().as_secs_f64() * 1000.0,
            report.memories_created,
            events.swap(0, std::sync::atomic::Ordering::Relaxed),
            latencies.len(),
            db.with_extension("db-wal")
                .metadata()
                .map_or(0, |meta| meta.len()),
            rss("VmRSS:"),
            rss("VmHWM:"),
        );
    }
    let second = FastembedEmbedder::from_catalog(MODEL_MULTILINGUAL_E5_SMALL)?;
    let a = embedder.embed_query("Hola world").await?;
    let b = second.embed_query("Hola world").await?;
    assert_eq!(a, b);
    eprintln!(
        "second_handle_rss_kib={:?} peak_rss_kib={:?}",
        rss("VmRSS:"),
        rss("VmHWM:")
    );
    Ok(())
}
