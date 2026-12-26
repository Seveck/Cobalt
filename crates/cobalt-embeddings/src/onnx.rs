use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, LazyLock, Mutex, Weak};
use std::time::{Duration, Instant};

use async_trait::async_trait;
use cobalt_core::catalog::{Catalog, ModelEntry};
use cobalt_core::engine::{EmbeddingModelSpec, MODEL_BGE_M3, default_model_for_tier};
use cobalt_core::enums::{HardwareTier, Quantization};
use cobalt_core::error::{CobaltError, Result};
use cobalt_core::paths::home_path;
use cobalt_core::traits::Embedder;
use fastembed::{
    InitOptionsUserDefined, Pooling, QuantizationMode, TextEmbedding, TokenizerFiles,
    UserDefinedEmbeddingModel,
};

use ort::environment::{GlobalThreadPoolOptions, ThreadManager};
#[cfg(all(target_os = "linux", target_env = "gnu"))]
use ort::ep::CPU;

use crate::priority::Foreground;
use crate::{
    BackgroundThread, index_cpu, index_cpu_threads, is_background, normalize, one_vector, prefixed,
};

/// Returns the catalog specification for the built-in default of this tier.
pub fn default_model_spec(tier: HardwareTier) -> EmbeddingModelSpec {
    // The tier mapping and validated catalog are compiled together.
    catalog_entry(default_model_for_tier(tier))
        .expect("built-in catalog must contain the default model for every tier")
        .spec
        .clone()
}

fn catalog_entry(id: &str) -> Result<&'static ModelEntry> {
    Catalog::builtin()?
        .model(id)
        .ok_or_else(|| CobaltError::NotFound(format!("catalog model {id}")))
}

/// Local ONNX paths accepted by the compatibility constructor.
pub struct OnnxFiles {
    pub model: PathBuf,
    pub tokenizer_dir: PathBuf,
    pub external_initializers: Vec<(String, PathBuf)>,
    pub pooling: Pooling,
    pub quantization: QuantizationMode,
    pub max_length: usize,
}

struct CatalogFiles {
    model: PathBuf,
    tokenizer: PathBuf,
    config: PathBuf,
    special_tokens: PathBuf,
    tokenizer_config: PathBuf,
    external_initializers: Vec<(String, PathBuf)>,
    pooling: Pooling,
    quantization: QuantizationMode,
    max_length: usize,
}

const MODEL_IDLE: Duration = Duration::from_secs(5 * 60);

type ModelKey = (PathBuf, usize);
static MODELS: LazyLock<Mutex<HashMap<ModelKey, Weak<SharedModel>>>> =
    LazyLock::new(Mutex::default);

type Resident = Option<(TextEmbedding, Instant)>;

struct SharedModel {
    resident: Mutex<Resident>,
    slot: Arc<tokio::sync::Semaphore>,
    /// Runs this model's background embeddings at background priority, so they yield the CPU to
    /// the user's own programs. Each model has its own thread: work for one model never queues
    /// behind another's while it holds its slot.
    documents: BackgroundThread,
}

impl SharedModel {
    fn for_source(source: &CatalogFiles) -> Result<Arc<Self>> {
        let mut models = MODELS.lock().map_err(embedding_error)?;
        models.retain(|_, model| model.strong_count() > 0);
        let entry = models
            .entry((source.model.clone(), source.max_length))
            .or_default();
        if let Some(model) = entry.upgrade() {
            return Ok(model);
        }
        let model = Arc::new(Self {
            resident: Mutex::default(),
            slot: Arc::new(tokio::sync::Semaphore::new(1)),
            documents: BackgroundThread::new("cobalt-embed"),
        });
        *entry = Arc::downgrade(&model);
        Ok(model)
    }

    fn lock(&self) -> Result<std::sync::MutexGuard<'_, Resident>> {
        self.resident
            .lock()
            .map_err(|_| CobaltError::Internal("ONNX model lock poisoned".into()))
    }

    fn is_resident(&self) -> Result<bool> {
        Ok(self.lock()?.is_some())
    }

    /// Returns the resident model, loading it first after an idle eviction.
    fn resident<'a>(
        self: &Arc<Self>,
        resident: &'a mut Resident,
        source: &CatalogFiles,
        runtime: &tokio::runtime::Handle,
    ) -> Result<&'a mut (TextEmbedding, Instant)> {
        if resident.is_none() {
            let model = source.load()?;
            release_cpu_heap(true);
            runtime.spawn(Self::evict_when_idle(Arc::downgrade(self)));
            *resident = Some((model, Instant::now()));
        }
        resident
            .as_mut()
            .ok_or_else(|| CobaltError::Internal("ONNX model is not loaded".into()))
    }

    async fn evict_when_idle(state: Weak<Self>) {
        let mut delay = MODEL_IDLE;
        loop {
            tokio::time::sleep(delay).await;
            let Some(state) = state.upgrade() else { return };
            let remaining = tokio::task::spawn_blocking(move || {
                let mut resident = state.resident.lock().ok()?;
                let (_, last_used) = resident.as_ref()?;
                let remaining = MODEL_IDLE.saturating_sub(last_used.elapsed());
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
}

struct Activity<'a>(&'a mut Instant);

impl Drop for Activity<'_> {
    fn drop(&mut self) {
        *self.0 = Instant::now();
    }
}

/// Loads a fastembed model on the first nonempty embedding request.
pub struct FastembedEmbedder {
    spec: EmbeddingModelSpec,
    source: Arc<CatalogFiles>,
    model: Arc<SharedModel>,
}

impl FastembedEmbedder {
    pub fn for_tier(tier: HardwareTier) -> Result<Self> {
        Self::from_catalog(default_model_for_tier(tier))
    }

    pub fn new(spec: EmbeddingModelSpec) -> Result<Self> {
        let entry = catalog_entry(&spec.id)?;
        if spec != entry.spec {
            return Err(CobaltError::InvalidInput(format!(
                "model specification differs from catalog: {}",
                spec.id
            )));
        }
        Self::from_catalog(&spec.id)
    }

    /// Accepts the engine manager's existing paths after checking them against the catalog.
    /// Pooling and quantization always come from the catalog specification.
    pub fn from_onnx(spec: EmbeddingModelSpec, files: OnnxFiles) -> Result<Self> {
        let entry = catalog_entry(&spec.id)?;
        if spec != entry.spec {
            return Err(CobaltError::InvalidInput(format!(
                "model specification differs from catalog: {}",
                spec.id
            )));
        }
        let mut source = CatalogFiles::from_catalog(entry)?;
        let tokenizer_matches = [
            &source.tokenizer,
            &source.config,
            &source.special_tokens,
            &source.tokenizer_config,
        ]
        .into_iter()
        .all(|path| path.parent() == Some(files.tokenizer_dir.as_path()));
        let initializers_match = source.external_initializers.len()
            == files.external_initializers.len()
            && source
                .external_initializers
                .iter()
                .all(|file| files.external_initializers.contains(file));
        if source.model != files.model
            || !tokenizer_matches
            || !initializers_match
            || files.max_length == 0
        {
            return Err(CobaltError::InvalidInput(
                "ONNX files must match the installed catalog artifacts".into(),
            ));
        }
        source.max_length = source.max_length.min(files.max_length);
        Self::from_source(spec, source)
    }

    pub fn from_catalog(id: &str) -> Result<Self> {
        let entry = catalog_entry(id)?;
        Self::from_source(entry.spec.clone(), CatalogFiles::from_catalog(entry)?)
    }

    fn from_source(spec: EmbeddingModelSpec, source: CatalogFiles) -> Result<Self> {
        let model = SharedModel::for_source(&source)?;
        Ok(Self {
            spec,
            source: Arc::new(source),
            model,
        })
    }

    /// Embeds one text. The model slot is held for a single text at a time, so a search or
    /// save waiting for it runs after the current text, never after a whole batch.
    async fn embed_one(&self, text: String, background: bool) -> Result<Vec<f32>> {
        let permit = self
            .model
            .slot
            .clone()
            .acquire_owned()
            .await
            .map_err(|err| CobaltError::Internal(err.to_string()))?;
        let cpu = index_cpu(embedding_threads()).await?;
        // Keep the permits through completion of synchronous work, even if the caller stops waiting.
        let mut held = (permit, cpu);
        let state = self.model.clone();
        let source = self.source.clone();
        let runtime = tokio::runtime::Handle::current();
        if background && !state.is_resident()? {
            // Searches wait for the same model, so it always loads at normal priority.
            let (state, source, runtime) = (state.clone(), source.clone(), runtime.clone());
            held = tokio::task::spawn_blocking(move || {
                state.resident(&mut *state.lock()?, &source, &runtime)?;
                Ok::<_, CobaltError>(held)
            })
            .await
            .map_err(|err| CobaltError::Internal(err.to_string()))??;
        }
        let spec = self.spec.clone();
        let run = move || {
            let _held = held;
            let mut resident = state.lock()?;
            let (model, last_used) = state.resident(&mut resident, &source, &runtime)?;
            let activity = Activity(last_used);
            let vectors = model.embed(vec![text], None).map_err(embedding_error)?;
            release_cpu_heap(false);
            drop(activity);
            one_vector(normalize(vectors, 1, &spec)?)
        };
        if background {
            self.model.documents.run(run).await?
        } else {
            tokio::task::spawn_blocking(run)
                .await
                .map_err(|err| CobaltError::Internal(err.to_string()))?
        }
    }
}

#[async_trait]
impl Embedder for FastembedEmbedder {
    fn spec(&self) -> &EmbeddingModelSpec {
        &self.spec
    }

    async fn embed_documents(&self, texts: &[String]) -> Result<Vec<Vec<f32>>> {
        if texts.is_empty() {
            return Ok(Vec::new());
        }
        let background = is_background();
        let _foreground = (!background).then(Foreground::enter);
        // One text per inference also suits dynamic quantization, whose scale depends on the batch.
        let mut vectors = Vec::with_capacity(texts.len());
        for text in texts {
            let text = prefixed(text, self.spec.document_prefix.as_deref());
            vectors.push(self.embed_one(text, background).await?);
        }
        Ok(vectors)
    }

    async fn embed_query(&self, text: &str) -> Result<Vec<f32>> {
        let background = is_background();
        let _foreground = (!background).then(Foreground::enter);
        let text = prefixed(text, self.spec.query_prefix.as_deref());
        self.embed_one(text, background).await
    }
}

fn embedding_error(err: impl std::fmt::Display) -> CobaltError {
    CobaltError::Embedding(err.to_string())
}

impl CatalogFiles {
    fn from_catalog(entry: &ModelEntry) -> Result<Self> {
        let artifacts = entry
            .files
            .iter()
            .map(|artifact| {
                let path = std::path::Path::new(&artifact.relative_dest);
                let name = path
                    .file_name()
                    .and_then(|name| name.to_str())
                    .ok_or_else(|| {
                        CobaltError::Integrity(format!("invalid artifact path {}", path.display()))
                    })?;
                Ok((name.to_owned(), home_path(&artifact.relative_dest)?))
            })
            .collect::<Result<std::collections::BTreeMap<_, _>>>()?;
        let file = |name: &str| {
            artifacts.get(name).cloned().ok_or_else(|| {
                CobaltError::Integrity(format!(
                    "missing catalog artifact {name} for {}",
                    entry.spec.id
                ))
            })
        };
        Ok(Self {
            model: file("model.onnx")?,
            tokenizer: file("tokenizer.json")?,
            config: file("config.json")?,
            special_tokens: file("special_tokens_map.json")?,
            tokenizer_config: file("tokenizer_config.json")?,
            external_initializers: artifacts
                .iter()
                .filter(|(name, _)| name.starts_with("model.onnx_"))
                .map(|(name, path)| (name.clone(), path.clone()))
                .collect(),
            pooling: match entry.spec.pooling {
                cobalt_core::enums::Pooling::Mean => Pooling::Mean,
                cobalt_core::enums::Pooling::Cls => Pooling::Cls,
            },
            quantization: match entry.spec.quantization {
                Quantization::Int8 => QuantizationMode::Dynamic,
                _ => QuantizationMode::None,
            },
            max_length: if entry.spec.id == MODEL_BGE_M3 {
                8192
            } else {
                512
            },
        })
    }

    fn load(&self) -> Result<TextEmbedding> {
        configure_onnx()?;
        let tokenizer = TokenizerFiles {
            tokenizer_file: read_model_file(&self.tokenizer)?,
            config_file: read_model_file(&self.config)?,
            special_tokens_map_file: read_model_file(&self.special_tokens)?,
            tokenizer_config_file: read_model_file(&self.tokenizer_config)?,
        };
        let mut model = UserDefinedEmbeddingModel::new(read_model_file(&self.model)?, tokenizer)
            .with_pooling(self.pooling.clone())
            .with_quantization(self.quantization);
        for (name, path) in &self.external_initializers {
            model = model.with_external_initializer(name.clone(), read_model_file(path)?);
        }
        let options = InitOptionsUserDefined::new()
            .with_max_length(self.max_length)
            .with_intra_threads(embedding_threads() as usize);
        // Use the platform allocator where it can return free pages between runs.
        #[cfg(all(target_os = "linux", target_env = "gnu"))]
        let options = options.with_execution_providers(vec![
            CPU::default()
                .with_arena_allocator(false)
                .build()
                .error_on_failure(),
        ]);
        TextEmbedding::try_new_from_user_defined(model, options).map_err(embedding_error)
    }
}

// The remaining slot is available to document preparation or SQLite/usearch.
fn embedding_threads() -> u32 {
    index_cpu_threads().saturating_sub(1).clamp(1, 8)
}

/// Installs the shared ONNX worker pool before creating a session.
pub fn configure_onnx() -> Result<()> {
    static CONFIGURED: LazyLock<std::result::Result<(), String>> = LazyLock::new(|| {
        // Fastembed calls encode_batch even for a single dynamically quantized input.
        // Keep both batch encoding and nested tokenizer operations on the calling thread.
        tokenizers::utils::parallelism::set_parallelism(false);
        let pool = GlobalThreadPoolOptions::default()
            .with_intra_threads(embedding_threads() as usize)
            .and_then(|pool| pool.with_inter_threads(1))
            .and_then(|pool| pool.with_spin_control(false))
            .and_then(|pool| pool.with_thread_manager(BackgroundWorkers))
            .map_err(|error| error.to_string())?;
        ort::init().with_global_thread_pool(pool).commit();
        Ok(())
    });
    CONFIGURED.as_ref().map_err(embedding_error).copied()
}

/// Starts the shared ONNX worker threads at background priority, so indexing yields the CPU to
/// the user's own work. A search or save also runs its operations on these workers, and its
/// calling thread waits for every block a worker has taken, so `Foreground` raises them while
/// one is in progress.
struct BackgroundWorkers;

impl ThreadManager for BackgroundWorkers {
    type Thread = std::thread::JoinHandle<()>;

    fn create(&self, work: impl FnOnce() + Send + 'static) -> ort::Result<Self::Thread> {
        std::thread::Builder::new()
            .name("cobalt-onnx".into())
            .spawn(move || {
                let _background = crate::priority::lower_current_thread();
                work();
            })
            .map_err(|error| ort::Error::new(error.to_string()))
    }

    fn join(thread: Self::Thread) -> ort::Result<()> {
        thread
            .join()
            .map_err(|_| ort::Error::new("ONNX worker thread panicked"))
    }
}

// Model construction and changing sequence lengths both leave unused glibc heap pages.
#[cfg(all(target_os = "linux", target_env = "gnu"))]
fn release_cpu_heap(after_load: bool) {
    unsafe extern "C" {
        fn malloc_trim(pad: usize) -> std::ffi::c_int;
    }
    static LAST_TRIM: Mutex<Option<Instant>> = Mutex::new(None);
    if let Ok(mut last_trim) = LAST_TRIM.try_lock()
        && (after_load || last_trim.is_none_or(|time| time.elapsed() >= Duration::from_secs(2)))
    {
        // SAFETY: glibc supports concurrent calls to malloc_trim and its allocators.
        unsafe { malloc_trim(0) };
        *last_trim = Some(Instant::now());
    }
}

#[cfg(not(all(target_os = "linux", target_env = "gnu")))]
fn release_cpu_heap(_: bool) {}

fn read_model_file(path: &std::path::Path) -> Result<Vec<u8>> {
    std::fs::read(path).map_err(|err| match err.kind() {
        std::io::ErrorKind::NotFound => {
            CobaltError::NotFound(format!("installed ONNX artifact {}", path.display()))
        }
        _ => CobaltError::Io(err),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use cobalt_core::engine::MODEL_GRANITE_97M_R2;

    #[test]
    fn compatibility_constructor_validates_paths_and_uses_catalog_pooling() {
        let spec = default_model_spec(HardwareTier::Ultra);
        let catalog = FastembedEmbedder::from_catalog(&spec.id).unwrap();
        let catalog_paths = || OnnxFiles {
            model: catalog.source.model.clone(),
            tokenizer_dir: catalog.source.tokenizer.parent().unwrap().to_path_buf(),
            external_initializers: catalog.source.external_initializers.clone(),
            pooling: Pooling::Mean,
            quantization: QuantizationMode::Dynamic,
            max_length: 512,
        };
        let attached = FastembedEmbedder::from_onnx(spec.clone(), catalog_paths()).unwrap();
        assert!(matches!(attached.source.pooling, Pooling::Cls));
        assert_eq!(attached.source.quantization, QuantizationMode::None);
        assert_eq!(attached.source.max_length, 512);
        let mut wrong_paths = catalog_paths();
        wrong_paths.external_initializers.clear();
        assert!(FastembedEmbedder::from_onnx(spec, wrong_paths).is_err());
    }

    #[test]
    fn catalog_supplies_specs_artifacts_pooling_and_prefixes() {
        for tier in [
            HardwareTier::Eco,
            HardwareTier::Balanced,
            HardwareTier::Ultra,
        ] {
            let model = FastembedEmbedder::for_tier(tier).unwrap();
            assert_eq!(*model.spec(), default_model_spec(tier));
            match tier {
                HardwareTier::Eco => {
                    assert_eq!(model.spec().id, MODEL_GRANITE_97M_R2);
                    assert!(matches!(model.source.pooling, Pooling::Cls));
                    assert_eq!(model.source.quantization, QuantizationMode::Dynamic);
                    assert_eq!(
                        prefixed("texto", model.spec().query_prefix.as_deref()),
                        "texto"
                    );
                    assert_eq!(
                        prefixed("texto", model.spec().document_prefix.as_deref()),
                        "texto"
                    );
                }
                HardwareTier::Balanced => {
                    assert_eq!(model.spec().id, "multilingual-e5-base");
                    assert!(matches!(model.source.pooling, Pooling::Mean));
                    assert_eq!(model.source.quantization, QuantizationMode::Dynamic);
                    assert_eq!(
                        prefixed("texto", model.spec().query_prefix.as_deref()),
                        "query: texto"
                    );
                    assert_eq!(
                        prefixed("texto", model.spec().document_prefix.as_deref()),
                        "passage: texto"
                    );
                }
                HardwareTier::Ultra => {
                    assert!(matches!(model.source.pooling, Pooling::Cls));
                    assert_eq!(model.source.external_initializers[0].0, "model.onnx_data");
                }
            }
            assert!(
                model
                    .source
                    .model
                    .ends_with(format!("models/{}/model.onnx", model.spec().id))
            );
        }
        assert!(FastembedEmbedder::from_catalog("unknown-model").is_err());
        let model = FastembedEmbedder::for_tier(HardwareTier::Eco).unwrap();
        let rt = tokio::runtime::Builder::new_current_thread()
            .build()
            .unwrap();
        assert!(rt.block_on(model.embed_documents(&[])).unwrap().is_empty());
    }

    #[test]
    fn granite_catalog_uses_cls_pooling_without_prefixes_and_512_tokens() {
        let entry = catalog_entry(MODEL_GRANITE_97M_R2).unwrap();
        assert!(matches!(
            entry.spec.pooling,
            cobalt_core::enums::Pooling::Cls
        ));
        assert_eq!(entry.spec.query_prefix, None);
        assert_eq!(entry.spec.document_prefix, None);

        let source = CatalogFiles::from_catalog(entry).unwrap();
        assert!(matches!(source.pooling, Pooling::Cls));
        assert_eq!(source.max_length, 512);
    }
}
