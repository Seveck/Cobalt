use super::*;

use cobalt_core::model::ProjectPatch;

use crate::WatcherStats;

type Updates = mpsc::UnboundedReceiver<IngestProgress>;

/// Starts the watcher with a progress channel and waits for its first (full) reconciliation.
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

async fn wait_for_stats(ingest: &IngestService, done: impl Fn(&WatcherStats) -> bool) {
    tokio::time::timeout(Duration::from_secs(30), async {
        while !done(&ingest.watcher_stats()) {
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn idle_watcher_neither_rereads_the_watched_set_nor_rebuilds_its_filter() {
    let dir = tempfile::tempdir().unwrap();
    let (_, ingest, _) = setup(dir.path(), "test").await;
    let root = dunce::canonicalize(dir.path()).unwrap().join("project");
    std::fs::create_dir_all(root.join("docs")).unwrap();
    std::fs::write(root.join("notes.md"), "Idle notes").unwrap();
    std::fs::write(root.join("docs").join("guide.md"), "Idle guide").unwrap();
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
    let (ingest, _updates) = start_watching(ingest, Duration::from_secs(30)).await;
    // The first reconciliation's own writes may be reread once.
    tokio::time::sleep(Duration::from_millis(2500)).await;

    let before = ingest.watcher_stats();
    tokio::time::sleep(Duration::from_secs(5)).await;
    let idle = ingest.watcher_stats().since(&before);
    ingest.stop_watcher().await.unwrap();
    assert_eq!(idle.watched_list_loads, 0, "{idle:?}");
    assert_eq!(idle.filter_rebuilds, 0, "{idle:?}");
}

#[tokio::test]
async fn watcher_picks_up_a_folder_added_while_it_runs() {
    let dir = tempfile::tempdir().unwrap();
    let (store, ingest, _) = setup(dir.path(), "test").await;
    let base = dunce::canonicalize(dir.path()).unwrap();
    let (first, second) = (base.join("first"), base.join("second"));
    for folder in [&first, &second] {
        std::fs::create_dir(folder).unwrap();
    }
    std::fs::write(first.join("notes.md"), "First folder").unwrap();
    let added = second.join("notes.md");
    std::fs::write(&added, "Second folder").unwrap();
    let watch = |folder: &Path| IngestRequest {
        watch: true,
        ..req(folder)
    };
    ingest
        .ingest_paths(watch(&first), quiet_progress())
        .await
        .unwrap();
    let (ingest, _updates) = start_watching(ingest, Duration::from_secs(30)).await;

    let before = ingest.watcher_stats();
    ingest
        .ingest_paths(watch(&second), quiet_progress())
        .await
        .unwrap();
    // The new folder reaches the filter (and then the OS watcher) without a restart.
    wait_for_stats(&ingest, |stats| {
        stats.filter_rebuilds > before.filter_rebuilds
    })
    .await;
    tokio::time::sleep(Duration::from_millis(200)).await;
    std::fs::write(&added, "Second folder, edited").unwrap();
    wait_for_hash(&store, &added, Some(digest(b"Second folder, edited"))).await;
    ingest.stop_watcher().await.unwrap();
}

#[tokio::test]
async fn watcher_applies_an_edited_gitignore_to_later_events() {
    let dir = tempfile::tempdir().unwrap();
    let (store, ingest, _) = setup(dir.path(), "test").await;
    let root = dunce::canonicalize(dir.path()).unwrap().join("project");
    std::fs::create_dir_all(root.join("excluded")).unwrap();
    let rules = root.join(".gitignore");
    std::fs::write(&rules, "/excluded/\n").unwrap();
    std::fs::write(root.join("notes.md"), "Kept notes").unwrap();
    let project = store
        .create_project(NewProject {
            name: "Git rules".into(),
            root_path: Some(path(&root)),
            color_hex: None,
        })
        .await
        .unwrap();
    ingest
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
    let (ingest, _updates) = start_watching(ingest, Duration::from_secs(30)).await;

    let excluded = root.join("excluded").join("notes.md");
    std::fs::write(&excluded, "Excluded notes").unwrap();
    tokio::time::sleep(Duration::from_millis(1250)).await;
    assert_eq!(source_at(&store, &excluded).await, None);

    std::fs::write(&rules, "").unwrap();
    wait_for_hash(&store, &excluded, Some(digest(b"Excluded notes"))).await;
    // The compiled rules were dropped with the old file, so later edits pass the filter.
    std::fs::write(&excluded, "Included notes").unwrap();
    wait_for_hash(&store, &excluded, Some(digest(b"Included notes"))).await;
    ingest.stop_watcher().await.unwrap();
}

#[tokio::test]
async fn watcher_follows_a_project_root_change() {
    let dir = tempfile::tempdir().unwrap();
    let (store, ingest, _) = setup(dir.path(), "test").await;
    let outer = dunce::canonicalize(dir.path()).unwrap().join("project");
    let inner = outer.join("app");
    std::fs::create_dir_all(&inner).unwrap();
    // Ignored only while the project root is the outer folder.
    std::fs::write(outer.join(".gitignore"), "skipped.md\n").unwrap();
    std::fs::write(inner.join("notes.md"), "App notes").unwrap();
    let project = store
        .create_project(NewProject {
            name: "Moving root".into(),
            root_path: Some(path(&outer)),
            color_hex: None,
        })
        .await
        .unwrap();
    ingest
        .ingest_paths(
            IngestRequest {
                watch: true,
                project_id: Some(project.id),
                ..req(&inner)
            },
            quiet_progress(),
        )
        .await
        .unwrap();
    let (ingest, _updates) = start_watching(ingest, Duration::from_secs(30)).await;

    let before = ingest.watcher_stats();
    store
        .update_project(
            project.id,
            ProjectPatch {
                root_path: Some(Some(path(&inner))),
                ..Default::default()
            },
        )
        .await
        .unwrap();
    wait_for_stats(&ingest, |stats| {
        stats.filter_rebuilds > before.filter_rebuilds
    })
    .await;
    let skipped = inner.join("skipped.md");
    std::fs::write(&skipped, "No longer ignored").unwrap();
    wait_for_hash(&store, &skipped, Some(digest(b"No longer ignored"))).await;
    ingest.stop_watcher().await.unwrap();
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
