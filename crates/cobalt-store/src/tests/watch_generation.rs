use super::*;

#[tokio::test]
async fn watch_generation_changes_only_after_writes_the_file_watcher_reads() {
    let dir = tempfile::tempdir().unwrap();
    let store = SqliteStore::open_at(dir.path().join("cobalt.db"))
        .await
        .unwrap();
    let mut seen = store.watch_generation();
    let mut changed = |store: &SqliteStore| {
        let current = store.watch_generation();
        let moved = current != seen;
        seen = current;
        moved
    };

    let project = store
        .create_project(NewProject {
            name: "Watched".into(),
            root_path: Some(dir.path().join("project").to_string_lossy().into_owned()),
            color_hex: None,
        })
        .await
        .unwrap();
    assert!(changed(&store), "creating a project");
    let doc = store
        .upsert_source_document(NewSourceDocument {
            project_id: Some(project.id),
            file_path: dir.path().join("project/notes.md").to_string_lossy().into(),
            is_dir: false,
            source_type: None,
            file_hash: None,
            total_tokens: 0,
            is_watched: false,
        })
        .await
        .unwrap();
    assert!(changed(&store), "adding a source document");
    store.set_watched(doc.id, true).await.unwrap();
    assert!(changed(&store), "watching a source document");
    // A clone shares the writer, so it reports the same changes.
    let clone = store.clone();
    clone
        .update_project(
            project.id,
            ProjectPatch {
                root_path: Some(Some(dir.path().to_string_lossy().into_owned())),
                ..Default::default()
            },
        )
        .await
        .unwrap();
    assert!(changed(&store), "moving a project root");

    // Writes to other tables leave it alone.
    store
        .set_raw("unrelated", serde_json::json!(true))
        .await
        .unwrap();
    assert!(!changed(&store), "unrelated writes");
    // A failed write that touched nothing leaves it alone too.
    assert!(store.set_watched(new_id(), true).await.is_err());
    assert!(!changed(&store), "a write that matched no row");

    let snapshot = store.create_snapshot("Before unwatching").await.unwrap();
    assert!(!changed(&store), "saving a snapshot");
    store.set_watched(doc.id, false).await.unwrap();
    assert!(changed(&store), "unwatching a source document");
    store.restore_snapshot(snapshot.id).await.unwrap();
    assert!(changed(&store), "restoring a snapshot");
    assert_eq!(store.list_watched().await.unwrap().len(), 1);
}
