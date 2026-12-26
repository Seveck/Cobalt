//! Changes in folders that appear, move or stop being ignored while the watcher runs.

use super::*;

/// A watched project with one file, and a running watcher whose first scan is done.
async fn watched(dir: &Path, rules: &str) -> (Arc<SqliteStore>, IngestService, std::path::PathBuf) {
    let (store, ingest, _) = setup(dir, "test").await;
    let root = dunce::canonicalize(dir).unwrap().join("project");
    std::fs::create_dir(&root).unwrap();
    std::fs::write(root.join(".memoryignore"), rules).unwrap();
    std::fs::write(root.join("first.md"), "First notes").unwrap();
    let project = store
        .create_project(NewProject {
            name: "Watched".into(),
            root_path: Some(path(&root)),
            color_hex: None,
        })
        .await
        .unwrap();
    let folder = IngestRequest {
        watch: true,
        project_id: Some(project.id),
        ..req(&root)
    };
    ingest.ingest_paths(folder, quiet_progress()).await.unwrap();
    let (progress, mut updates) = mpsc::unbounded_channel();
    let ingest = ingest.with_watcher_callbacks(
        Arc::new(move |update| {
            let _ = progress.send(update);
        }),
        Arc::new(|_| {}),
    );
    ingest.start_watcher().await.unwrap();
    watcher_job(&mut updates).await;
    (store, ingest, root)
}

async fn write_and_wait(store: &SqliteStore, file: &Path, text: &str) {
    std::fs::write(file, text).unwrap();
    wait_for_hash(store, file, Some(digest(text.as_bytes()))).await;
}

#[tokio::test]
async fn files_in_new_nested_folders_are_followed() {
    let dir = tempfile::tempdir().unwrap();
    let (store, ingest, root) = watched(dir.path(), "").await;
    let inner = root.join("a").join("b").join("c");
    std::fs::create_dir_all(&inner).unwrap();
    let file = inner.join("notes.md");
    // Written before the watcher can know the folder, then edited once it does.
    write_and_wait(&store, &file, "Nested notes").await;
    write_and_wait(&store, &file, "Nested notes, edited").await;
    let later = root.join("a").join("b").join("later.md");
    write_and_wait(&store, &later, "Added next to it").await;
    ingest.stop_watcher().await.unwrap();
}

#[tokio::test]
async fn replaced_and_moved_folders_are_followed_again() {
    let dir = tempfile::tempdir().unwrap();
    let (store, ingest, root) = watched(dir.path(), "").await;
    let folder = root.join("docs");
    let file = folder.join("notes.md");
    std::fs::create_dir(&folder).unwrap();
    write_and_wait(&store, &file, "Original folder").await;

    std::fs::remove_dir_all(&folder).unwrap();
    std::fs::create_dir(&folder).unwrap();
    write_and_wait(&store, &file, "Replaced folder").await;
    write_and_wait(&store, &file, "Replaced folder, edited").await;

    let outside = dir.path().join("outside");
    std::fs::create_dir_all(outside.join("inner")).unwrap();
    let moved = root.join("moved");
    std::fs::rename(&outside, &moved).unwrap();
    let file = moved.join("inner").join("notes.md");
    write_and_wait(&store, &file, "Moved in").await;
    write_and_wait(&store, &file, "Moved in, edited").await;
    ingest.stop_watcher().await.unwrap();
}

#[tokio::test]
async fn a_folder_that_stops_being_ignored_is_followed() {
    let dir = tempfile::tempdir().unwrap();
    let (store, ingest, root) = watched(dir.path(), "private/\n").await;
    let inner = root.join("private").join("inner");
    std::fs::create_dir_all(&inner).unwrap();
    let file = inner.join("notes.md");
    std::fs::write(&file, "Private notes").unwrap();
    tokio::time::sleep(Duration::from_millis(1500)).await;
    assert_eq!(source_at(&store, &file).await, None);

    std::fs::write(root.join(".memoryignore"), "other/\n").unwrap();
    wait_for_hash(&store, &file, Some(digest(b"Private notes"))).await;
    write_and_wait(&store, &file, "Public notes").await;
    ingest.stop_watcher().await.unwrap();
}

/// The rules may skip a folder and still keep one of its files: imported on its own, it is
/// followed although the folder is not.
#[tokio::test]
async fn a_kept_file_in_an_ignored_folder_is_followed() {
    let dir = tempfile::tempdir().unwrap();
    let (store, ingest, root) = watched(dir.path(), "").await;
    let folder = root.join("build");
    std::fs::create_dir(&folder).unwrap();
    std::fs::write(root.join(".memoryignore"), "!build/notes.md\n").unwrap();
    let file = folder.join("notes.md");
    std::fs::write(&file, "Kept notes").unwrap();
    let project = store.find_project_by_name("Watched").await.unwrap();
    let single = IngestRequest {
        watch: true,
        project_id: project.map(|project| project.id),
        ..req(&file)
    };
    let report = ingest.ingest_paths(single, quiet_progress()).await.unwrap();
    assert!(report.errors.is_empty(), "{:?}", report.errors);
    assert_eq!(report.skipped_ignored, 0, "{report:?}");
    write_and_wait(&store, &file, "Kept notes, edited").await;
    ingest.stop_watcher().await.unwrap();
}

/// A linked worktree of the repository at `checkout`, as `git worktree add` leaves it.
fn link_worktree(checkout: &Path, folder: &Path) {
    let git = checkout.join(".git").join("worktrees").join("copy");
    std::fs::create_dir_all(&git).unwrap();
    std::fs::create_dir_all(folder).unwrap();
    std::fs::write(folder.join(".git"), format!("gitdir: {}\n", path(&git))).unwrap();
}

#[test]
fn a_worktree_inside_its_own_checkout_is_ignored() {
    let dir = tempfile::tempdir().unwrap();
    let base = dunce::canonicalize(dir.path()).unwrap();
    let checkout = base.join("app");
    std::fs::create_dir_all(checkout.join(".git")).unwrap();
    std::fs::write(checkout.join(".git").join("index"), "").unwrap();
    let inside = checkout.join(".agent").join("copy");
    link_worktree(&checkout, &inside);
    let ignored = |path: &Path, is_dir, root: &Path| {
        crate::documents::ignored(path, is_dir, Some(root), None).unwrap()
    };
    assert!(ignored(&inside, true, &checkout));
    assert!(ignored(&inside.join("src").join("a.md"), false, &checkout));
    assert!(!ignored(&checkout.join("src"), true, &checkout));
    // The project itself may be that worktree.
    assert!(!ignored(&inside.join("src").join("a.md"), false, &inside));

    // Next to the checkout, or without files in it (a bare repository), it is no copy.
    let beside = base.join("app-feature");
    link_worktree(&checkout, &beside);
    assert!(!ignored(&beside, true, &base));
    std::fs::remove_file(checkout.join(".git").join("index")).unwrap();
    assert!(!ignored(&inside, true, &checkout));

    // Submodules bring files of their own.
    let module = checkout.join("vendor").join("lib");
    let git = checkout.join(".git").join("modules").join("lib");
    std::fs::create_dir_all(&git).unwrap();
    std::fs::create_dir_all(&module).unwrap();
    std::fs::write(checkout.join(".git").join("index"), "").unwrap();
    std::fs::write(module.join(".git"), "gitdir: ../../.git/modules/lib\n").unwrap();
    assert!(!ignored(&module, true, &checkout));
}

#[tokio::test]
async fn a_worktree_added_while_watching_is_not_indexed() {
    let dir = tempfile::tempdir().unwrap();
    let (store, ingest, root) = watched(dir.path(), "").await;
    std::fs::create_dir_all(root.join(".git")).unwrap();
    std::fs::write(root.join(".git").join("index"), "").unwrap();
    let copy = root.join("worktrees").join("copy");
    link_worktree(&root, &copy);
    std::fs::write(copy.join("first.md"), "First notes").unwrap();
    let later = root.join("later.md");
    write_and_wait(&store, &later, "Later notes").await;
    std::fs::write(copy.join("second.md"), "Second notes").unwrap();
    write_and_wait(&store, &later, "Later notes, edited").await;
    for name in ["first.md", "second.md"] {
        assert_eq!(source_at(&store, &copy.join(name)).await, None, "{name}");
    }
    ingest.stop_watcher().await.unwrap();
}
