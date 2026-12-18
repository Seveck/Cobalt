//! End-to-end check of the Eco model pipeline against the real network:
//! catalog -> EngineManager (HTTPS, SHA-256, progress) -> cobalt-embeddings ONNX loader.
//! Each test downloads 124-135 MB into its own throwaway home, so they are ignored by default:
//! `cargo test -p cobalt-app --test e2e_models -- --ignored --nocapture`

use std::sync::{Arc, Mutex};

use cobalt_core::engine::{DownloadProgress, EngineInstallRequest, MODEL_GRANITE_97M_R2};
use cobalt_core::engines::EngineManager;
use cobalt_core::enums::{DownloadPhase, EngineKind, EngineState, Pooling};
use cobalt_core::paths::COBALT_HOME_ENV;
use cobalt_core::traits::{Embedder, ProgressSink};
use cobalt_embeddings::FastembedEmbedder;

/// The loader resolves catalog files through `COBALT_HOME`: one test at a time owns it.
static HOME_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

fn cosine(a: &[f32], b: &[f32]) -> f32 {
    a.iter().zip(b).map(|(x, y)| x * y).sum()
}

#[tokio::test]
#[ignore = "downloads the real Granite Embedding 97M model (~124 MB)"]
async fn eco_model_downloads_verifies_and_embeds_spanish() {
    downloads_verifies_and_embeds_spanish(MODEL_GRANITE_97M_R2, Pooling::Cls).await;
}

#[tokio::test]
#[ignore = "downloads the real multilingual-e5-small model (~135 MB)"]
async fn previous_eco_model_downloads_verifies_and_embeds_spanish() {
    downloads_verifies_and_embeds_spanish("multilingual-e5-small", Pooling::Mean).await;
}

async fn downloads_verifies_and_embeds_spanish(model_id: &str, pooling: Pooling) {
    let _home_guard = HOME_LOCK.lock().await;
    let home = tempfile::tempdir().expect("tempdir");
    // SAFETY: HOME_LOCK serializes every test in this binary that reads or writes it.
    unsafe { std::env::set_var(COBALT_HOME_ENV, home.path()) };
    let manager = EngineManager::new(home.path().to_path_buf()).expect("manager");

    let phases = Arc::new(Mutex::new(Vec::<DownloadPhase>::new()));
    let seen = phases.clone();
    let sink: ProgressSink<DownloadProgress> = Arc::new(move |p: DownloadProgress| {
        seen.lock().expect("lock").push(p.phase);
    });
    let req = EngineInstallRequest {
        engine: EngineKind::SqliteVec,
        model_id: model_id.into(),
    };
    manager.install(&req, sink).await.expect("install");

    assert_eq!(manager.model_state(model_id), EngineState::Installed);
    assert_eq!(
        manager
            .missing_bytes(EngineKind::SqliteVec, model_id)
            .expect("missing"),
        0
    );
    let phases = phases.lock().expect("lock").clone();
    assert!(
        phases.contains(&DownloadPhase::Verifying),
        "SHA-256 verification must run"
    );

    // The same loader the app uses: catalog pooling, quantization and prefixes.
    let embedder = FastembedEmbedder::from_catalog(model_id).expect("embedder");
    assert_eq!(embedder.spec().pooling, pooling);

    let docs = embedder
        .embed_documents(&[
            "Decidimos usar SQLite en modo WAL para evitar bloqueos con varios lectores.".into(),
            "La receta de arepas lleva harina de maíz precocida y sal.".into(),
        ])
        .await
        .expect("embed documents");
    let query = embedder
        .embed_query("¿Qué base de datos elegimos y por qué?")
        .await
        .expect("query");
    assert_eq!(query.len(), 384);
    let relevant = cosine(&query, &docs[0]);
    let unrelated = cosine(&query, &docs[1]);
    println!("{model_id}: cosine relevant={relevant:.3} unrelated={unrelated:.3}");
    assert!(
        relevant > unrelated,
        "multilingual retrieval must rank the SQLite note first"
    );
    unsafe { std::env::remove_var(COBALT_HOME_ENV) };
}
