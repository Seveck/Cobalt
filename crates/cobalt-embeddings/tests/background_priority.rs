//! Background priority of local embedding threads. Needs an installed model:
//! COBALT_HOME=<model-home> cargo test -p cobalt-embeddings --test background_priority -- --ignored --nocapture
//! COBALT_TEST_MODEL=<catalog id> picks another installed model than the default granite.

#![cfg(target_os = "linux")]
#![allow(clippy::unwrap_used)]

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::{Duration, Instant};

use cobalt_embeddings::cobalt_core::engine::MODEL_GRANITE_97M_R2;
use cobalt_embeddings::cobalt_core::paths::COBALT_HOME_ENV;
use cobalt_embeddings::cobalt_core::traits::Embedder;
use cobalt_embeddings::{FastembedEmbedder, as_background};

// Tests share the process-wide ONNX runtime; the measurement must run alone.
static EXCLUSIVE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

fn embedder() -> FastembedEmbedder {
    assert!(
        std::env::var_os(COBALT_HOME_ENV).is_some(),
        "set COBALT_HOME to a home with installed models"
    );
    let model = std::env::var("COBALT_TEST_MODEL").unwrap_or_else(|_| MODEL_GRANITE_97M_R2.into());
    FastembedEmbedder::from_catalog(&model).unwrap()
}

/// Name and nice value of every thread of this process.
fn threads() -> Vec<(String, i32)> {
    std::fs::read_dir("/proc/self/task")
        .unwrap()
        .filter_map(|task| {
            let stat = std::fs::read_to_string(task.ok()?.path().join("stat")).ok()?;
            let (head, tail) = stat.rsplit_once(')')?;
            let name = head.split_once('(')?.1.to_owned();
            // Fields after the name start at field 3; nice is field 19.
            let nice = tail.split_whitespace().nth(16)?.parse().ok()?;
            Some((name, nice))
        })
        .collect()
}

fn nice_of(name: &str) -> Vec<i32> {
    threads()
        .into_iter()
        .filter(|(thread, _)| thread == name)
        .map(|(_, nice)| nice)
        .collect()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "requires an installed embedding ONNX model under COBALT_HOME"]
async fn embedding_threads_run_at_background_priority() {
    let _exclusive = EXCLUSIVE.lock().await;
    let embedder = embedder();
    let own = threads().iter().map(|(_, nice)| *nice).min().unwrap();
    embedder.embed_query("background priority").await.unwrap();
    as_background(embedder.embed_documents(&["background priority".to_owned()]))
        .await
        .unwrap();
    let documents = nice_of("cobalt-embed");
    assert!(!documents.is_empty(), "document embedding thread not found");
    assert!(documents.iter().all(|&nice| nice >= own.max(5)));
    let workers = nice_of("cobalt-onnx");
    eprintln!("ONNX worker nice values: {workers:?}");
    // Machines with fewer than four cores run ONNX on the calling thread only.
    if std::thread::available_parallelism().unwrap().get() >= 4 {
        assert!(!workers.is_empty(), "no ONNX worker threads found");
    }
    assert!(workers.iter().all(|&nice| nice >= own.max(5)));
    assert!(
        threads().iter().any(|(_, nice)| *nice == own),
        "normal-priority threads must keep their priority"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "requires an installed embedding ONNX model under COBALT_HOME"]
async fn search_runs_between_background_texts() {
    let _exclusive = EXCLUSIVE.lock().await;
    let embedder = Arc::new(embedder());
    embedder.embed_query("warm up").await.unwrap();
    let batch: Vec<String> = (0..200)
        .map(|i| format!("Note {i}: the build cache lives next to the workspace."))
        .collect();
    let indexing = tokio::spawn({
        let embedder = embedder.clone();
        async move {
            as_background(embedder.embed_documents(&batch))
                .await
                .unwrap();
            Instant::now()
        }
    });
    tokio::time::sleep(Duration::from_millis(50)).await;
    let start = Instant::now();
    embedder
        .embed_query("where is the build cache")
        .await
        .unwrap();
    let searched = Instant::now();
    let indexed = indexing.await.unwrap();
    eprintln!(
        "search {:?}, indexing finished {:?} later",
        searched - start,
        indexed.saturating_duration_since(searched)
    );
    assert!(
        searched < indexed,
        "the search waited for the whole background batch"
    );
}

/// Spinning normal-priority threads that stand in for the user's own work, such as a compile.
struct Hog {
    stop: Arc<AtomicBool>,
    work: Arc<AtomicU64>,
    threads: Vec<std::thread::JoinHandle<()>>,
}

impl Hog {
    fn start() -> Self {
        let stop = Arc::new(AtomicBool::new(false));
        let work = Arc::new(AtomicU64::new(0));
        let threads = (0..std::thread::available_parallelism().unwrap().get())
            .map(|_| {
                let (stop, work) = (stop.clone(), work.clone());
                std::thread::spawn(move || {
                    let mut value = 1_u64;
                    while !stop.load(Ordering::Relaxed) {
                        for _ in 0..100_000 {
                            value = std::hint::black_box(
                                value.wrapping_mul(6364136223846793005).wrapping_add(1),
                            );
                        }
                        work.fetch_add(1, Ordering::Relaxed);
                    }
                })
            })
            .collect();
        Self {
            stop,
            work,
            threads,
        }
    }

    fn rate(&self, during: impl FnOnce()) -> f64 {
        let (start, before) = (Instant::now(), self.work.load(Ordering::Relaxed));
        during();
        (self.work.load(Ordering::Relaxed) - before) as f64 / start.elapsed().as_secs_f64()
    }

    fn stop(self) {
        self.stop.store(true, Ordering::Relaxed);
        for thread in self.threads {
            thread.join().unwrap();
        }
    }
}

fn median(mut samples: Vec<Duration>) -> Duration {
    samples.sort();
    samples[samples.len() / 2]
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "requires an installed embedding ONNX model under COBALT_HOME; prints a measurement"]
async fn measure_embedding_under_cpu_contention() {
    let _exclusive = EXCLUSIVE.lock().await;
    let embedder = embedder();
    let runtime = tokio::runtime::Handle::current();
    tokio::task::spawn_blocking(move || measure(&embedder, &runtime))
        .await
        .unwrap();
}

fn measure(embedder: &FastembedEmbedder, runtime: &tokio::runtime::Handle) {
    let batch: Vec<String> = (0..48)
        .map(|i| {
            format!(
                "Note {i}: the build cache lives next to the workspace, and indexing should \
                 never slow down the compiler that the user is waiting for."
            )
        })
        .collect();
    runtime
        .block_on(embedder.embed_documents(&batch[..1]))
        .unwrap();
    // Background indexing, as the watcher runs it.
    let documents = || {
        let start = Instant::now();
        runtime
            .block_on(as_background(embedder.embed_documents(&batch)))
            .unwrap();
        start.elapsed()
    };
    let query = || {
        let start = Instant::now();
        runtime
            .block_on(embedder.embed_query("where is the build cache"))
            .unwrap();
        start.elapsed()
    };
    // An interactive search while indexing runs: queries share the model with document batches.
    let query_while_indexing = || {
        let stop = AtomicBool::new(false);
        std::thread::scope(|scope| {
            scope.spawn(|| {
                while !stop.load(Ordering::Relaxed) {
                    documents();
                }
            });
            let latency = median(
                (0..9)
                    .map(|_| {
                        std::thread::sleep(Duration::from_millis(100));
                        query()
                    })
                    .collect(),
            );
            stop.store(true, Ordering::Relaxed);
            latency
        })
    };
    let idle_documents = median((0..3).map(|_| documents()).collect());
    let idle_query = median((0..9).map(|_| query()).collect());
    let idle_query_indexing = query_while_indexing();
    let hog = Hog::start();
    let alone = hog.rate(|| std::thread::sleep(Duration::from_secs(3)));
    let mut busy_documents = Vec::new();
    let shared = hog.rate(|| busy_documents.extend((0..3).map(|_| documents())));
    let busy_query = median((0..9).map(|_| query()).collect());
    let busy_query_indexing = query_while_indexing();
    hog.stop();
    println!(
        "idle: documents (48) {idle_documents:?}, query {idle_query:?}, query while indexing {idle_query_indexing:?}"
    );
    println!(
        "with hog: documents (48) {:?}, query {busy_query:?}, query while indexing {busy_query_indexing:?}",
        median(busy_documents)
    );
    println!(
        "hog throughput while indexing: {:.1}% of hog alone",
        100.0 * shared / alone
    );
}
