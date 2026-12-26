use super::*;

const MIB: usize = 1024 * 1024;

/// Repeated rows, so its passages repeat too and few of them need indexing.
fn rows(bytes: usize) -> String {
    const ROW: &str = "  { \"kind\": \"row\", \"name\": \"item\" },\n";
    format!(
        "[\n  {{ \"first\": 1 }},\n{}  {{}}\n]\n",
        ROW.repeat(bytes / ROW.len() + 1)
    )
}

#[tokio::test]
async fn a_file_that_outgrows_the_folder_limits_is_skipped_until_imported_on_purpose() {
    let dir = tempfile::tempdir().unwrap();
    let (store, ingest, _) = setup(dir.path(), "test").await;
    let root = dunce::canonicalize(dir.path()).unwrap().join("folder");
    std::fs::create_dir(&root).unwrap();
    let file = root.join("records.json");
    std::fs::write(&file, rows(2000)).unwrap();
    let folder = || IngestRequest {
        watch: true,
        ..req(&root)
    };
    let report = ingest
        .ingest_paths(folder(), quiet_progress())
        .await
        .unwrap();
    assert!(report.errors.is_empty(), "{:?}", report.errors);
    let small = source_at(&store, &file).await.unwrap().file_hash;

    let grown = rows(2 * MIB + 1);
    std::fs::write(&file, &grown).unwrap();
    let report = ingest
        .ingest_paths(folder(), quiet_progress())
        .await
        .unwrap();
    assert_eq!(report.errors.len(), 1, "{:?}", report.errors);
    assert!(report.errors[0].message.contains("2 MiB"));
    assert_eq!(source_at(&store, &file).await.unwrap().file_hash, small);

    // "Import anyway" leaves this mark: from then on the folder keeps it up to date.
    ingest.inner.mark_on_purpose(&file).await.unwrap();
    let changed = grown.replacen("first", "changed", 1);
    std::fs::write(&file, &changed).unwrap();
    let report = ingest
        .ingest_paths(folder(), quiet_progress())
        .await
        .unwrap();
    assert!(report.errors.is_empty(), "{:?}", report.errors);
    assert_eq!(
        source_at(&store, &file).await.unwrap().file_hash,
        Some(digest(changed.as_bytes()))
    );
}

#[tokio::test]
async fn large_files_indexed_before_the_marks_existed_are_marked_once() {
    let dir = tempfile::tempdir().unwrap();
    let (store, ingest, _) = setup(dir.path(), "test").await;
    let root = dunce::canonicalize(dir.path()).unwrap();
    let document = async |name: &str, total_tokens: i64| {
        let file = root.join(name);
        std::fs::write(&file, name).unwrap();
        let doc = store
            .upsert_source_document(NewSourceDocument {
                project_id: None,
                file_path: path(&file),
                is_dir: false,
                source_type: Some(SourceType::Json),
                file_hash: None,
                total_tokens,
                is_watched: true,
            })
            .await
            .unwrap();
        doc.id
    };
    let large = document("large.json", 600_000).await;
    let small = document("small.json", 600).await;
    let seed = async || {
        let watched = store.list_watched().await.unwrap();
        ingest.inner.seed_on_purpose(&watched).await.unwrap();
    };
    seed().await;
    assert!(ingest.inner.is_on_purpose(large).await.unwrap());
    assert!(!ingest.inner.is_on_purpose(small).await.unwrap());
    // Later growth does not count as an import on purpose.
    let grown = document("grown.json", 600_000).await;
    seed().await;
    assert!(!ingest.inner.is_on_purpose(grown).await.unwrap());
}
