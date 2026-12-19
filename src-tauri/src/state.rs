//! Process-wide application state: the single daemon plus Phase 1 services.

use std::path::PathBuf;
use std::sync::{Arc, LazyLock, Mutex as StdMutex, Weak};
use std::time::{Duration, Instant};

use cobalt_core::catalog::Catalog;
use cobalt_core::config_manager::ConfigManager;
use cobalt_core::engines::EngineManager;
use cobalt_core::enums::{EngineKind, EngineState};
use cobalt_core::error::{CobaltError, Result};
use cobalt_core::hardware::HardwareProfile;
use cobalt_core::model::GraphQuery;
use cobalt_core::paths::{DATABASE_FILE, cobalt_home};
use cobalt_core::traits::{CobaltStore, ConfigRepository, Embedder, TokenCounter};
use cobalt_core::vault::Vault;
use cobalt_embeddings::{FastembedEmbedder, TiktokenCounter};
use cobalt_ingest::IngestService;
use cobalt_mcp::http::HttpServer;
use cobalt_mcp::socket::SocketServer;
use cobalt_mcp::{Daemon, EventSink};
use cobalt_store::SqliteStore;
use tokio::sync::{Mutex, OnceCell};

/// `app_config` key holding the endpoint of a remote vector engine (Qdrant remote / Chroma).
pub const EXTERNAL_ENDPOINT_KEY: &str = "external_vector_endpoint";

// v2: v1 only checked chunks starting lowercase and missed camelCase and number cuts.
const RECHUNK_MIGRATION_KEY: &str = "document_word_boundaries_v2";

pub struct AppState {
    pub home: PathBuf,
    pub catalog: &'static Catalog,
    pub config: Arc<ConfigManager>,
    pub engines: Arc<EngineManager>,
    pub vault: Arc<Vault>,
    pub daemon: Arc<Daemon>,
    pub assistant: cobalt_assistant::Assistant,
    pub assistant_providers: cobalt_assistant::Providers,
    base_store: SqliteStore,
    /// `(engine, model)` the live store was built with, if retrieval is active.
    active_engine: Mutex<Option<(EngineKind, String)>>,
    /// Concrete retrieval store (engine swaps and identity-preserving imports need it).
    active_sqlite: std::sync::RwLock<Option<Arc<SqliteStore>>>,
    ingest: std::sync::RwLock<Option<Arc<IngestService>>>,
    hardware: OnceCell<HardwareProfile>,
    servers: Mutex<Servers>,
    /// Forwards watcher/ingest progress to the UI.
    ingest_progress: cobalt_core::traits::ProgressSink<cobalt_core::transfer::IngestProgress>,
}

#[derive(Default)]
struct Servers {
    socket: Option<SocketServer>,
    http: Option<HttpServer>,
}

impl AppState {
    /// With `defer_engine`, retrieval (index, ingest service, file watcher) is left for
    /// [`AppState::activate_engine`] so the window can open first; until then the daemon answers
    /// from the plain store, which already serves the map, history and vector map.
    pub async fn init(
        sink: Arc<dyn EventSink>,
        ingest_progress: cobalt_core::traits::ProgressSink<cobalt_core::transfer::IngestProgress>,
        defer_engine: bool,
    ) -> Result<Self> {
        Self::open(cobalt_home()?, sink, ingest_progress, defer_engine).await
    }

    #[cfg(test)]
    pub async fn init_at(
        home: PathBuf,
        sink: Arc<dyn EventSink>,
        ingest_progress: cobalt_core::traits::ProgressSink<cobalt_core::transfer::IngestProgress>,
    ) -> Result<Self> {
        Self::open(home, sink, ingest_progress, false).await
    }

    async fn open(
        home: PathBuf,
        sink: Arc<dyn EventSink>,
        ingest_progress: cobalt_core::traits::ProgressSink<cobalt_core::transfer::IngestProgress>,
        defer_engine: bool,
    ) -> Result<Self> {
        let started = std::time::Instant::now();
        tokio::fs::create_dir_all(&home).await?;
        let existing_database = tokio::fs::try_exists(home.join(DATABASE_FILE))
            .await
            .unwrap_or(true);
        let base_store = SqliteStore::open_at(home.join(DATABASE_FILE)).await?;
        tracing::info!(
            ms = started.elapsed().as_millis() as u64,
            "startup: database open"
        );
        base_store.assistant_interrupt_streams().await?;
        // Before v1.50.0 the default model was E5 Small. A database that never saved its model
        // keeps it, so its vectors stay searchable; the app offers the upgrade instead. Checked
        // before loading: repairing invalid settings saves every key, the new default included.
        let keeps_old_default =
            existing_database && base_store.get_raw("embedding_model_id").await?.is_none();
        let config = Arc::new(ConfigManager::load(Arc::new(base_store.clone())).await?);
        if !existing_database {
            // Saves every key now: a new database must never look like a pre-v1.50.0 one on its
            // next start (closing before onboarding would otherwise pin E5 Small).
            config.modify(|_| {}).await?;
        }
        if keeps_old_default {
            config
                .modify(|s| {
                    s.embedding_model_id =
                        cobalt_core::engine::MODEL_MULTILINGUAL_E5_SMALL.to_owned();
                })
                .await?;
        }
        // v1.50.0: 1600 tokens per search answered more questions than 1200 at about the same
        // total cost (fewer files read after a miss). Moves the old default once; a budget the
        // user chose afterwards is kept.
        const SEARCH_BUDGET_1600: &str = "migrated_search_budget_1600";
        if base_store.get_raw(SEARCH_BUDGET_1600).await?.is_none() {
            if config.get().search.response_token_budget == 1200 {
                config
                    .modify(|s| s.search.response_token_budget = 1600)
                    .await?;
            }
            base_store
                .set_raw(SEARCH_BUDGET_1600, serde_json::Value::Bool(true))
                .await?;
        }
        // v1.52.0: coordination between AIs is on by default; turned on once for installs from
        // before, after which the user's own choice in Conectores is kept.
        const COORDINATE_ON: &str = "migrated_coordinate_on";
        if base_store.get_raw(COORDINATE_ON).await?.is_none() {
            let tool = cobalt_core::mcp::TOOL_COORDINATE.to_owned();
            if !config.get().mcp.optional_tools.contains(&tool) {
                config.modify(|s| s.mcp.optional_tools.push(tool)).await?;
            }
            base_store
                .set_raw(COORDINATE_ON, serde_json::Value::Bool(true))
                .await?;
        }
        let engines = Arc::new(EngineManager::new(home.clone())?);
        let settings = config.get();
        let vault = Arc::new(Vault::open(&home, settings.vault.auto_lock_minutes));
        let tokens: Arc<dyn TokenCounter> = Arc::new(TiktokenCounter::new(settings.token_encoding));
        let daemon = Daemon::new(
            Arc::new(base_store.clone()),
            config.clone(),
            tokens,
            home.clone(),
            sink,
        );
        // AIs that connect themselves get the rest of their setup (v1.48.0). Development
        // builds opt in, so a dev binary never lands in the user's AI configs.
        if !cfg!(debug_assertions) || std::env::var_os("COBALT_DEV_AUTO_SETUP").is_some() {
            daemon.set_launcher_exe(crate::launcher_exe().ok());
        }
        let state = Self {
            catalog: Catalog::builtin()?,
            home,
            config,
            engines,
            assistant: cobalt_assistant::Assistant::new(base_store.clone()),
            assistant_providers: cobalt_assistant::Providers::new(
                base_store.clone(),
                vault.clone(),
            ),
            vault,
            daemon,
            base_store,
            active_engine: Mutex::new(None),
            active_sqlite: std::sync::RwLock::new(None),
            ingest: std::sync::RwLock::new(None),
            hardware: OnceCell::new(),
            servers: Mutex::new(Servers::default()),
            ingest_progress,
        };
        tracing::info!(
            ms = started.elapsed().as_millis() as u64,
            "startup: settings loaded"
        );
        if !defer_engine {
            state.activate_engine_or_warn().await;
        }
        Ok(state)
    }

    pub async fn activate_engine_or_warn(&self) {
        if let Err(err) = self.activate_engine().await {
            tracing::warn!(%err, "retrieval engine not active yet");
        }
    }

    /// The database store, available from startup (before the engine is active).
    pub fn assistant_store(&self) -> &SqliteStore {
        &self.base_store
    }

    /// Current store (with retrieval once the embedding model is installed).
    pub fn store(&self) -> Arc<dyn CobaltStore> {
        self.daemon.store()
    }

    /// Builds the retrieval store for the configured engine/model if the model is installed,
    /// swaps it into the daemon, (re)creates the ingest service and starts the file watcher.
    /// Returns `true` when retrieval is active afterwards.
    pub async fn activate_engine(&self) -> Result<bool> {
        let settings = self.config.get();
        let wanted = (settings.vector_engine, settings.embedding_model_id.clone());
        let mut active = self.active_engine.lock().await;
        if active.as_ref() == Some(&wanted) {
            return Ok(true);
        }
        if self.engines.model_state(&wanted.1) != EngineState::Installed {
            return Ok(false);
        }
        let started = std::time::Instant::now();
        let embedder: Arc<dyn Embedder> = Arc::new(FastembedEmbedder::from_catalog(&wanted.1)?);
        tracing::info!(
            ms = started.elapsed().as_millis() as u64,
            "startup: embedding model loaded"
        );
        let tokens: Arc<dyn TokenCounter> = Arc::new(TiktokenCounter::new(settings.token_encoding));
        let base = self.base_store.clone();
        let store = match wanted.0 {
            EngineKind::SqliteVec => base.with_sqlite_vec(embedder, tokens.clone()).await?,
            EngineKind::Usearch => base.with_usearch(embedder, tokens.clone()).await?,
            EngineKind::QdrantSidecar => {
                let (endpoint, api_key) = self.engines.ensure_sidecar().await?;
                base.with_external_index(&endpoint, Some(&api_key), embedder, tokens.clone())
                    .await?
            }
            EngineKind::QdrantRemote | EngineKind::ChromaDb => {
                let endpoint = self.external_endpoint().await?;
                base.with_external_index(&endpoint, None, embedder, tokens.clone())
                    .await?
            }
            EngineKind::LanceDb => {
                return Err(CobaltError::Unsupported(
                    "LanceDB is available in builds with the `lancedb` feature".into(),
                ));
            }
        };
        tracing::info!(
            ms = started.elapsed().as_millis() as u64,
            "startup: vector index ready"
        );
        let store = Arc::new(store);
        self.daemon.replace_store(store.clone()).await;
        let daemon = self.daemon.clone();
        let changed: cobalt_core::traits::ProgressSink<cobalt_core::model::MemoryChanged> =
            Arc::new(move |c| daemon.emit_memory_changed(c));
        let mut service = IngestService::with_sqlite_store(store.clone(), tokens)
            .with_watcher_callbacks(self.ingest_progress.clone(), changed);
        // Local OCR (images, scanned PDFs) once its catalog-verified models are installed.
        let ocr_model = self.config.get().capture.ocr_model_id;
        if let Some(files) = self.engines.ocr_model_files(&ocr_model) {
            service = service.with_ocr(LazyOcr::shared(files));
        }
        let ingest = Arc::new(service);
        let previous = self
            .ingest
            .write()
            .unwrap_or_else(|p| p.into_inner())
            .replace(ingest.clone());
        if let Some(old) = previous {
            let _ = cobalt_core::traits::IngestService::stop_watcher(old.as_ref()).await;
        }
        if !settings.read_only && !settings.capture.indexing_paused {
            // Runs in the background so the window opens at once; progress is reported through
            // the ingest watcher callbacks like any background job. Resumable: only documents
            // that still have broken chunks are processed on the next start.
            let base_store = self.base_store.clone();
            let ingest = ingest.clone();
            tauri::async_runtime::spawn(async move {
                if let Err(err) = repair_document_chunks_on_startup(&base_store, &ingest).await {
                    tracing::warn!(%err, "legacy document chunk repair remains pending");
                }
            });
        }
        if !self.config.get().capture.indexing_paused
            && let Err(err) =
                cobalt_core::traits::IngestService::start_watcher(ingest.as_ref()).await
        {
            tracing::warn!(%err, "file watcher not started");
        }
        *self
            .active_sqlite
            .write()
            .unwrap_or_else(|p| p.into_inner()) = Some(store);
        tracing::info!(
            engine = %wanted.0,
            model = %wanted.1,
            ms = started.elapsed().as_millis() as u64,
            "retrieval engine active"
        );
        *active = Some(wanted);
        Ok(true)
    }

    /// Stops and (unless indexing is paused) restarts the file watcher so it picks up the
    /// current set of watched documents.
    pub async fn restart_watcher(&self) {
        use cobalt_core::traits::IngestService as _;
        let Ok(ingest) = self.ingest() else { return };
        let _ = ingest.stop_watcher().await;
        if !self.config.get().capture.indexing_paused
            && let Err(err) = ingest.start_watcher().await
        {
            tracing::warn!(%err, "file watcher not restarted");
        }
    }

    /// Forces the next `activate_engine` to rebuild (after an engine swap).
    pub async fn invalidate_engine(&self) {
        *self.active_engine.lock().await = None;
    }

    /// Rebuilds the retrieval store + ingest service so a newly installed OCR model is used.
    pub async fn refresh_ocr(&self) {
        self.invalidate_engine().await;
        if let Err(err) = self.activate_engine().await {
            tracing::warn!(%err, "OCR installed but ingest not rebuilt");
        }
    }

    /// Endpoint of a remote engine (Qdrant remote / Chroma), stored in `app_config`.
    pub async fn external_endpoint(&self) -> Result<String> {
        use cobalt_core::traits::ConfigRepository;
        self.base_store
            .get_raw(EXTERNAL_ENDPOINT_KEY)
            .await?
            .and_then(|v| v.as_str().map(str::to_owned))
            .ok_or_else(|| {
                CobaltError::InvalidInput("no endpoint configured for the external engine".into())
            })
    }

    pub async fn set_external_endpoint(&self, endpoint: &str) -> Result<()> {
        use cobalt_core::traits::ConfigRepository;
        self.base_store
            .set_raw(
                EXTERNAL_ENDPOINT_KEY,
                serde_json::Value::String(endpoint.into()),
            )
            .await
    }

    pub fn active_sqlite(&self) -> Result<Arc<SqliteStore>> {
        self.active_sqlite
            .read()
            .unwrap_or_else(|p| p.into_inner())
            .clone()
            .ok_or_else(|| CobaltError::Engine("install the embedding model first".into()))
    }

    pub fn ingest(&self) -> Result<Arc<IngestService>> {
        self.ingest
            .read()
            .unwrap_or_else(|p| p.into_inner())
            .clone()
            .ok_or_else(|| {
                let model = self.config.get().embedding_model_id;
                CobaltError::Engine(
                    if self.engines.model_state(&model) == EngineState::Installed {
                        "Cobalt is still starting; try again in a moment".into()
                    } else {
                        "install the embedding model first".into()
                    },
                )
            })
    }

    /// Starts the local socket (stdio bridges) and, if enabled, the HTTP server.
    pub async fn start_servers(&self) -> Result<()> {
        let mut servers = self.servers.lock().await;
        if servers.socket.is_none() {
            servers.socket = Some(SocketServer::start(self.daemon.clone()).await?);
        }
        let settings = self.config.get();
        if settings.mcp.http_enabled && servers.http.is_none() {
            let token = servers
                .socket
                .as_ref()
                .map(|s| s.token.clone())
                .unwrap_or_default();
            match HttpServer::start(self.daemon.clone(), token, settings.mcp.http_port).await {
                Ok(http) => {
                    tracing::info!(addr = %http.addr, "MCP/REST http server listening");
                    servers.http = Some(http);
                }
                Err(err) => tracing::warn!(%err, "http server not started"),
            }
        }
        Ok(())
    }

    /// Hardware detection runs once per process; the recommendation's `download_bytes` is
    /// recomputed on every call so it reflects what is already installed.
    pub async fn hardware_profile(&self) -> Result<HardwareProfile> {
        let engines = self.engines.clone();
        let mut profile = self
            .hardware
            .get_or_try_init(|| async move {
                cobalt_core::profiler::detect_hardware(engines.catalog(), |p| {
                    engines.is_relative_dest_installed(p)
                })
                .await
            })
            .await?
            .clone();
        let rec = &profile.recommendation;
        profile.recommendation = cobalt_core::profiler::build_recommendation(
            self.catalog,
            rec.tier,
            &rec.reason_key,
            |p| self.engines.is_relative_dest_installed(p),
        )?;
        Ok(profile)
    }

    /// `(indexed active memories, encrypted memories)` of the active branch.
    pub async fn memory_counts(&self) -> Result<(u64, u64)> {
        let graph = self
            .store()
            .graph(GraphQuery {
                include_archived: true,
                include_superseded: true,
                ..GraphQuery::default()
            })
            .await?;
        let indexed = graph
            .nodes
            .iter()
            .filter(|n| !n.is_encrypted && n.status == cobalt_core::enums::MemoryStatus::Active)
            .count() as u64;
        let encrypted = graph.nodes.iter().filter(|n| n.is_encrypted).count() as u64;
        Ok((indexed, encrypted))
    }
}

/// Runs CPU-heavy work (Argon2id, hashing) off the async executor.
pub async fn blocking<T: Send + 'static>(
    f: impl FnOnce() -> Result<T> + Send + 'static,
) -> Result<T> {
    tokio::task::spawn_blocking(f)
        .await
        .map_err(|e| CobaltError::Internal(format!("blocking task: {e}")))?
}

const OCR_IDLE: Duration = Duration::from_secs(5 * 60);
type OcrFiles = cobalt_core::engine::OcrModelFiles;
type OcrInstance = Arc<dyn cobalt_core::traits::OcrEngine>;
type ResidentOcr = StdMutex<Option<(OcrInstance, Instant)>>;
static OCR_MODELS: LazyLock<StdMutex<Vec<Weak<LazyOcr>>>> = LazyLock::new(StdMutex::default);

struct LazyOcr {
    files: OcrFiles,
    resident: Arc<ResidentOcr>,
}

impl LazyOcr {
    fn shared(files: OcrFiles) -> Arc<Self> {
        let mut models = OCR_MODELS
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        models.retain(|model| model.strong_count() > 0);
        if let Some(model) = models
            .iter()
            .filter_map(Weak::upgrade)
            .find(|model| model.files == files)
        {
            return model;
        }
        let model = Arc::new(Self {
            files,
            resident: Arc::default(),
        });
        models.push(Arc::downgrade(&model));
        model
    }
}

async fn evict_idle_ocr(state: Weak<ResidentOcr>) {
    let mut delay = OCR_IDLE;
    loop {
        tokio::time::sleep(delay).await;
        let Some(state) = state.upgrade() else { return };
        let remaining = tokio::task::spawn_blocking(move || {
            let mut resident = state.lock().ok()?;
            let (_, last_used) = resident.as_ref()?;
            let remaining = OCR_IDLE.saturating_sub(last_used.elapsed());
            if remaining.is_zero() {
                resident.take();
                None
            } else {
                Some(remaining)
            }
        })
        .await;
        let Ok(Some(remaining)) = remaining else {
            return;
        };
        delay = remaining;
    }
}

impl cobalt_core::traits::OcrEngine for LazyOcr {
    fn recognize(&self, encoded: &[u8]) -> Result<String> {
        let mut resident = self
            .resident
            .lock()
            .map_err(|_| CobaltError::Internal("OCR model lock poisoned".into()))?;
        let (engine, last_used) = match resident.as_mut() {
            Some(model) => model,
            None => {
                let engine = load_ocr_engine(&self.files)?;
                tauri::async_runtime::spawn(evict_idle_ocr(Arc::downgrade(&self.resident)));
                resident.insert((engine, Instant::now()))
            }
        };
        let result = engine.recognize(encoded);
        *last_used = Instant::now();
        result
    }
}

/// Builds the OCR engine for the user's chosen model (contract v1.8.0).
fn load_ocr_engine(
    files: &cobalt_core::engine::OcrModelFiles,
) -> Result<Arc<dyn cobalt_core::traits::OcrEngine>> {
    match files.engine {
        cobalt_core::enums::OcrEngineKind::Ocrs => Ok(Arc::new(
            cobalt_ingest::OcrsEngine::from_paths(&files.detection, &files.recognition)?,
        )),
        cobalt_core::enums::OcrEngineKind::PaddleOcr => {
            let dictionary = files.dictionary.as_ref().ok_or_else(|| {
                cobalt_core::CobaltError::Integrity("PaddleOCR dictionary missing".into())
            })?;
            Ok(Arc::new(cobalt_ingest::PaddleOcrEngine::from_files(
                &files.detection,
                &files.recognition,
                dictionary,
            )?))
        }
    }
}

/// One-time repair of document chunks cut mid-word (v1.22.1; rerun once for camelCase cuts).
async fn repair_document_chunks_on_startup(
    base_store: &SqliteStore,
    ingest: &IngestService,
) -> Result<()> {
    if base_store.get_raw(RECHUNK_MIGRATION_KEY).await? == Some(serde_json::Value::Bool(true)) {
        return Ok(());
    }
    let report = ingest.rechunk_documents().await?;
    tracing::info!(
        documents = report.documents_updated,
        chunks_superseded = report.memories_superseded,
        skipped = report.skipped_ignored,
        failures = report.errors.len(),
        "legacy document chunk repair finished",
    );
    if report.errors.is_empty() {
        base_store
            .set_raw(RECHUNK_MIGRATION_KEY, serde_json::Value::Bool(true))
            .await?;
    }
    Ok(())
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;
    use cobalt_core::enums::Language;
    use cobalt_mcp::NullSink;

    #[tokio::test]
    async fn init_persists_settings_and_reports_real_state() {
        let home = tempfile::tempdir().unwrap();
        let state = AppState::init_at(
            home.path().to_path_buf(),
            Arc::new(NullSink),
            Arc::new(|_| {}),
        )
        .await
        .unwrap();
        assert!(home.path().join(DATABASE_FILE).is_file());
        assert_eq!(state.memory_counts().await.unwrap(), (0, 0));
        assert!(!state.vault.is_initialized());
        // Model not installed in a fresh home: retrieval stays inactive, no error.
        assert!(!state.activate_engine().await.unwrap());

        let profile = state.hardware_profile().await.unwrap();
        assert!(profile.total_ram_bytes > 0);

        state
            .config
            .modify(|s| s.language = Language::En)
            .await
            .unwrap();
        drop(state);
        let reopened = AppState::init_at(
            home.path().to_path_buf(),
            Arc::new(NullSink),
            Arc::new(|_| {}),
        )
        .await
        .unwrap();
        assert_eq!(reopened.config.get().language, Language::En);
    }
}
