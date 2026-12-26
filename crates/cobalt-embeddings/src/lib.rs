//! Local ONNX and Ollama embedding providers and exact BPE token accounting.

/// Maximum number of documents sent to a CPU embedding batch.
pub const DOCUMENT_EMBED_BATCH: usize = 24;

use std::sync::LazyLock;
use tokio::sync::{Semaphore, SemaphorePermit};

static INDEX_CPU: LazyLock<Semaphore> =
    LazyLock::new(|| Semaphore::new(index_cpu_threads() as usize));

/// CPU slots shared by local indexing stages and ONNX queries.
pub fn index_cpu_threads() -> u32 {
    static THREADS: LazyLock<u32> = LazyLock::new(|| {
        let cores = std::thread::available_parallelism().map_or(1, std::num::NonZeroUsize::get);
        cores.saturating_sub(1).clamp(1, u32::MAX as usize) as u32
    });
    *THREADS
}

/// Keep the permit through completion of synchronous work, even if its waiter is cancelled.
pub async fn index_cpu(threads: u32) -> Result<SemaphorePermit<'static>> {
    INDEX_CPU
        .acquire_many(threads)
        .await
        .map_err(|error| CobaltError::Internal(error.to_string()))
}

mod ollama;
mod onnx;
mod priority;
mod tokens;

use cobalt_core::engine::EmbeddingModelSpec;
use cobalt_core::error::{CobaltError, Result};

pub use cobalt_core;
pub use fastembed::{Pooling, QuantizationMode};
pub use ollama::OllamaEmbedder;
pub use onnx::{FastembedEmbedder, OnnxFiles, configure_onnx, default_model_spec};
pub use priority::{BackgroundThread, as_background, is_background};
pub use tokens::TiktokenCounter;

fn prefixed(text: &str, prefix: Option<&str>) -> String {
    match prefix {
        Some(prefix) => format!("{prefix}{text}"),
        None => text.to_owned(),
    }
}

fn normalize(
    mut vectors: Vec<Vec<f32>>,
    expected_count: usize,
    spec: &EmbeddingModelSpec,
) -> Result<Vec<Vec<f32>>> {
    if vectors.len() != expected_count {
        return Err(CobaltError::Embedding(format!(
            "{} returned {} embeddings for {expected_count} inputs",
            spec.id,
            vectors.len()
        )));
    }
    for vector in &mut vectors {
        let norm = vector
            .iter()
            .map(|&v| f64::from(v).powi(2))
            .sum::<f64>()
            .sqrt();
        if vector.len() != spec.dimensions as usize || !norm.is_finite() || norm == 0.0 {
            return Err(CobaltError::Embedding(format!(
                "{} must produce {} finite dimensions with nonzero norm",
                spec.id, spec.dimensions
            )));
        }
        for component in vector {
            *component = (f64::from(*component) / norm) as f32;
        }
    }
    Ok(vectors)
}

fn one_vector(mut vectors: Vec<Vec<f32>>) -> Result<Vec<f32>> {
    vectors
        .pop()
        .ok_or_else(|| CobaltError::Embedding("provider returned no embedding".into()))
}
