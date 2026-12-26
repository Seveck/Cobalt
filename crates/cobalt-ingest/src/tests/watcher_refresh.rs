use super::*;

use crate::WatcherStats;

type Updates = mpsc::UnboundedReceiver<IngestProgress>;

/// Starts the watcher with a progress channel and waits for its first (full) reconciliation.
#[cfg(target_os = "linux")]
async fn start_watching(ingest: IngestService, limit: Duration) -> (IngestService, Updates) {
    let (progress, mut updates) = mpsc::unbounded_channel();
    let ingest = ingest.with_watcher_callbacks(
        Arc::new(move |update| progress.send(update).unwrap()),
        Arc::new(|_| {}),
    );
    ingest.start_watcher().await.unwrap();
    tokio::time::timeout(limit, async {
        while !is_terminal(&updates.recv().await.unwrap()) {}
    })
    .await
    .unwrap();
    (ingest, updates)
}

/// User plus system CPU time of this process, from `/proc/self/stat` (in USER_HZ ticks, which
/// Linux exposes as 100 per second).
#[cfg(target_os = "linux")]
fn process_cpu() -> Duration {
    let stat = std::fs::read_to_string("/proc/self/stat").unwrap();
    // Fields after the parenthesized command name; utime and stime are fields 14 and 15.
    let fields: Vec<&str> = stat[stat.rfind(')').unwrap() + 2..].split(' ').collect();
    let ticks: u64 = fields[11].parse::<u64>().unwrap() + fields[12].parse::<u64>().unwrap();
    Duration::from_millis(ticks * 10)
}

/// Measures what an idle watcher costs on a folder with thousands of watched files.
/// Run with `cargo test -p cobalt-ingest idle_watcher_cost -- --ignored --nocapture`.
#[cfg(target_os = "linux")]
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "takes minutes; prints the idle CPU time and watched-set reloads"]
async fn idle_watcher_cost_with_thousands_of_watched_files() {
    let dir = tempfile::tempdir().unwrap();
    let (store, ingest, _) = setup(dir.path(), "test").await;
    let root = dunce::canonicalize(dir.path()).unwrap().join("project");
    for folder in 0..50 {
        let folder_path = root.join(format!("folder-{folder}"));
        std::fs::create_dir_all(&folder_path).unwrap();
        for file in 0..100 {
            let note = format!("Note {file} of folder {folder}.");
            std::fs::write(folder_path.join(format!("note-{file}.md")), note).unwrap();
        }
    }
    let started = Instant::now();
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
    let watched = store.list_watched().await.unwrap().len();
    println!(
        "initial ingest: {watched} watched rows in {:?}",
        started.elapsed()
    );

    let started = Instant::now();
    let (ingest, _updates) = start_watching(ingest, Duration::from_secs(900)).await;
    println!("first reconciliation: {:?}", started.elapsed());
    // Let the writes of the first reconciliation settle before measuring.
    tokio::time::sleep(Duration::from_secs(5)).await;

    let before: WatcherStats = ingest.watcher_stats();
    let cpu = process_cpu();
    let idle = Duration::from_secs(60);
    tokio::time::sleep(idle).await;
    let used = process_cpu() - cpu;
    let recent = ingest.watcher_stats().since(&before);
    ingest.stop_watcher().await.unwrap();
    println!(
        "idle {idle:?}: process CPU {used:?}, watched-set loads {}, filter rebuilds {}, \
         reconciliations {}, events {}",
        recent.watched_list_loads,
        recent.filter_rebuilds,
        recent.reconcile_runs,
        recent.events_received,
    );
}
