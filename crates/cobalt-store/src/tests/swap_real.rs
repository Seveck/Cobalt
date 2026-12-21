//! Real-model engine swap audit: E5 Small <-> Granite on a corpus built from Cobalt's own docs.
//! Checks that a swap never adds, loses or duplicates memories, vectors or edges.
//!
//! COBALT_HOME=<home with both models under models/> \
//!   cargo test -p cobalt-store swap_between_real_models_keeps_everything_once -- --ignored --nocapture

use super::*;
use cobalt_core::engine::{EngineSwapRequest, MODEL_GRANITE_97M_R2};
use cobalt_core::enums::EngineKind;
use cobalt_core::ids::Id;
use cobalt_core::traits::{EngineMigrator, VectorStore};

const E5_SMALL: &str = "multilingual-e5-small";

/// Paragraphs of the repository docs, deduplicated: a realistic, mixed ES/EN corpus.
fn corpus() -> Vec<String> {
    let docs = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../docs");
    let mut paragraphs = std::collections::BTreeSet::new();
    let mut files: Vec<_> = std::fs::read_dir(&docs)
        .unwrap()
        .filter_map(|entry| entry.ok().map(|entry| entry.path()))
        .filter(|path| path.extension().is_some_and(|ext| ext == "md"))
        .collect();
    files.sort();
    for file in files {
        let text = std::fs::read_to_string(&file).unwrap();
        for paragraph in text.split("\n\n") {
            let paragraph = paragraph.trim();
            if (60..1500).contains(&paragraph.len()) {
                paragraphs.insert(paragraph.to_owned());
            }
        }
    }
    paragraphs.into_iter().take(1500).collect()
}

#[derive(Debug, PartialEq)]
struct Audit {
    memories: i64,
    distinct_contents: i64,
    encrypted: i64,
    semantic_edges: i64,
    distinct_semantic_edges: i64,
    positioned: i64,
}

async fn audit(store: &SqliteStore) -> Audit {
    store
        .db
        .read(|conn| {
            let one = |sql: &str| conn.query_row(sql, [], |row| row.get::<_, i64>(0)).unwrap();
            Ok(Audit {
                memories: one("SELECT count(*) FROM memories"),
                distinct_contents: one(
                    "SELECT count(DISTINCT content) FROM memories WHERE is_encrypted = 0",
                ),
                encrypted: one("SELECT count(*) FROM memories WHERE is_encrypted = 1"),
                semantic_edges: one(
                    "SELECT count(*) FROM memory_edges WHERE edge_type = 'semantic'",
                ),
                distinct_semantic_edges: one(
                    "SELECT count(*) FROM (SELECT DISTINCT source_id, target_id \
                     FROM memory_edges WHERE edge_type = 'semantic')",
                ),
                positioned: one("SELECT count(*) FROM memories WHERE pos_x IS NOT NULL"),
            })
        })
        .await
        .unwrap()
}

async fn swap_to(store: &SqliteStore, model: &str) -> cobalt_core::engine::EngineSwapReport {
    let started = std::time::Instant::now();
    let report = store
        .swap_engine(
            EngineSwapRequest {
                target_engine: EngineKind::Usearch,
                target_model_id: model.into(),
                external_endpoint: None,
            },
            Arc::new(|_| {}),
        )
        .await
        .unwrap();
    println!(
        "swap {} -> {}: reembedded {} verified {} in {:.1}s",
        report.from_model_id,
        report.to_model_id,
        report.reembedded,
        report.verified_count,
        started.elapsed().as_secs_f64()
    );
    report
}

/// Every non-encrypted memory has exactly one vector, and searching a memory's own text
/// finds that memory first.
async fn check_index(store: &SqliteStore, model: &str, sample: &[(Id, String)], expected: u64) {
    let index = Usearch::open(store, model, 384).await.unwrap();
    assert_eq!(
        index.count().await.unwrap(),
        expected,
        "{model}: one vector per memory"
    );
    let mut first = 0;
    for (id, text) in sample {
        let hits = store.search(search_request(text)).await.unwrap().hits;
        if hits.first().is_some_and(|hit| hit.memory.id == *id) {
            first += 1;
        }
    }
    println!(
        "{model}: {first}/{} memories found first by their own text",
        sample.len()
    );
    assert!(
        first * 100 >= sample.len() * 95,
        "{model}: search lost memories"
    );
}

#[tokio::test]
#[ignore = "requires COBALT_HOME with the E5 Small and Granite models installed"]
async fn swap_between_real_models_keeps_everything_once() {
    let dir = tempfile::tempdir().unwrap();
    let store = sqlite_store(&dir).await;
    let texts = corpus();
    let mut saved = Vec::new();
    for text in &texts {
        saved.push((
            store.save_memory(new_memory(text)).await.unwrap().memory.id,
            text.clone(),
        ));
    }
    // Two encrypted memories: they must survive every swap and never get a vector.
    for (id, _) in saved.iter().take(2) {
        store
            .set_encrypted_payload(*id, vec![1], vec![2])
            .await
            .unwrap();
    }
    let sample: Vec<_> = saved.iter().skip(2).step_by(15).cloned().collect();
    let before = audit(&store).await;
    println!("corpus: {} paragraphs, {before:?}", texts.len());
    assert_eq!(
        before.memories - before.encrypted,
        before.distinct_contents,
        "corpus has no duplicates"
    );
    let indexed = (before.memories - before.encrypted) as u64;

    for model in [
        E5_SMALL,
        MODEL_GRANITE_97M_R2,
        E5_SMALL,
        MODEL_GRANITE_97M_R2,
        MODEL_GRANITE_97M_R2,
    ] {
        let report = swap_to(&store, model).await;
        assert_eq!(report.verified_count, indexed);
        let after = audit(&store).await;
        println!("{model}: {after:?}");
        assert_eq!(after.memories, before.memories, "no memory added or lost");
        assert_eq!(
            after.distinct_contents, before.distinct_contents,
            "no duplicated memory"
        );
        assert_eq!(after.encrypted, before.encrypted, "encrypted memories kept");
        assert_eq!(
            after.semantic_edges, after.distinct_semantic_edges,
            "no duplicated edge"
        );
        assert!(
            after.positioned >= indexed as i64,
            "every indexed memory placed in 3D"
        );
        assert_eq!(
            store.load_settings().await.unwrap().embedding_model_id,
            model
        );
        check_index(&store, model, &sample, indexed).await;
    }
}
