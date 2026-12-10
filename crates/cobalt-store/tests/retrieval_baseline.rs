use std::collections::BTreeMap;
use std::sync::Arc;

use async_trait::async_trait;
use cobalt_core::engine::EmbeddingModelSpec;
use cobalt_core::enums::{HardwareTier, MemoryCategory, MemoryStatus, TokenEncoding};
use cobalt_core::error::Result;
use cobalt_core::ids::Id;
use cobalt_core::model::{NewMemory, NewProject, UpdateMemoryRequest};
use cobalt_core::search::{ProjectScope, SearchRequest, SearchResponse};
use cobalt_core::traits::{Embedder, MemoryRepository, ProjectRepository, SearchService};
use cobalt_embeddings::{TiktokenCounter, default_model_spec};
use cobalt_store::SqliteStore;
use serde::Serialize;
use serde_json::json;

const DIMENSIONS: usize = 2048;

struct HashEmbedderMock(EmbeddingModelSpec);

impl HashEmbedderMock {
    fn new() -> Self {
        let mut spec = default_model_spec(HardwareTier::Eco);
        spec.id = "retrieval-baseline-mock".into();
        spec.dimensions = DIMENSIONS as u32;
        Self(spec)
    }

    fn embedding(text: &str) -> Vec<f32> {
        let mut embedding = vec![0.0; DIMENSIONS];
        let text = text.to_lowercase();
        for word in text.split(|c: char| !c.is_alphanumeric() && c != '_') {
            if !word.is_empty() {
                // FNV-1a gives the same buckets across runs and platforms.
                let hash = word.bytes().fold(0x811c9dc5_u32, |hash, byte| {
                    (hash ^ u32::from(byte)).wrapping_mul(0x01000193)
                });
                embedding[hash as usize % DIMENSIONS] += 1.0;
            }
        }
        let norm = embedding
            .iter()
            .map(|weight| weight * weight)
            .sum::<f32>()
            .sqrt();
        if norm > 0.0 {
            for weight in &mut embedding {
                *weight /= norm;
            }
        }
        embedding
    }
}

#[async_trait]
impl Embedder for HashEmbedderMock {
    fn spec(&self) -> &EmbeddingModelSpec {
        &self.0
    }

    async fn embed_documents(&self, texts: &[String]) -> Result<Vec<Vec<f32>>> {
        Ok(texts.iter().map(|text| Self::embedding(text)).collect())
    }

    async fn embed_query(&self, text: &str) -> Result<Vec<f32>> {
        Ok(Self::embedding(text))
    }
}

async fn save_note(store: &SqliteStore, content: &str, project_id: Option<Id>) -> Result<Id> {
    Ok(store
        .save_memory(NewMemory {
            content: content.into(),
            category: MemoryCategory::Note,
            project_id,
            branch_id: None,
            source_doc_id: None,
            source_type: None,
            confidence: None,
            is_core_pin: false,
            is_reusable: false,
            reusable_snippet: None,
            source_client: None,
        })
        .await?
        .memory
        .id)
}

async fn create_project(store: &SqliteStore, name: &str) -> Result<Id> {
    Ok(store
        .create_project(NewProject {
            name: name.into(),
            root_path: None,
            color_hex: None,
        })
        .await?
        .id)
}

async fn search(
    service: &impl SearchService,
    query: &str,
    scope: ProjectScope,
) -> Result<SearchResponse> {
    service
        .search(SearchRequest {
            query: query.into(),
            scope,
            branch_id: None,
            top_k: Some(5),
            include_archived: false,
            filter: Default::default(),
            rrf_override: None,
            record_hits: false,
            expand_graph: false,
        })
        .await
}

struct Case<'a> {
    name: &'static str,
    query: &'static str,
    scope: ProjectScope,
    relevant: &'a [Id],
    forbidden: &'a [Id],
}

#[derive(Serialize)]
struct CaseResult {
    pass: bool,
    status: &'static str,
}

#[tokio::test]
async fn retrieval_baseline() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let store = SqliteStore::open_at(dir.path().join("cobalt.db"))
        .await?
        .with_sqlite_vec(
            Arc::new(HashEmbedderMock::new()),
            Arc::new(TiktokenCounter::new(TokenEncoding::Cl100kBase)),
        )
        .await?;

    let retry = save_note(
        &store,
        "SYNC_RETRY_LIMIT controls how many attempts a failed upload can make.",
        None,
    )
    .await?;
    let index = save_note(
        &store,
        "El índice de búsqueda se reconstruye desde los documentos originales si se corrompe.",
        None,
    )
    .await?;
    let older = save_note(
        &store,
        "BACKUP_RETENTION conserva copias nocturnas durante siete días.",
        None,
    )
    .await?;
    let updated = store
        .update_memory(UpdateMemoryRequest {
            memory_id: older,
            new_content: "BACKUP_RETENTION conserva copias nocturnas durante treinta días.".into(),
            reason: "Retention policy changed".into(),
            confidence: None,
            source_client: None,
        })
        .await?;
    assert_eq!(updated.previous_id, Some(older));
    let newer = updated.memory.id;
    let enable = save_note(
        &store,
        "Enable compression for nightly telemetry exports.",
        None,
    )
    .await?;
    let disable = save_note(
        &store,
        "Disable compression for nightly telemetry exports.",
        None,
    )
    .await?;

    let project = create_project(&store, "Synthetic project").await?;
    let other_project = create_project(&store, "Other synthetic project").await?;
    let global = save_note(
        &store,
        "Sync diagnostics record checksum mismatches in the global activity log.",
        None,
    )
    .await?;
    let scoped = save_note(
        &store,
        "Sync diagnostics record checksum mismatches in the local export report.",
        Some(project),
    )
    .await?;
    let other = save_note(
        &store,
        "Sync diagnostics record checksum mismatches for the staging dashboard.",
        Some(other_project),
    )
    .await?;
    let archive_query = "LEGACY_IMPORT";
    let archived_id = save_note(
        &store,
        "LEGACY_IMPORT opens the retired fixed-width import wizard.",
        None,
    )
    .await?;
    let before_archive = search(&store, archive_query, ProjectScope::Global).await?;
    assert!(
        before_archive
            .hits
            .iter()
            .any(|hit| hit.memory.id == archived_id)
    );
    let archived = store.archive_memory(archived_id, "Wizard retired").await?;
    assert_eq!(archived.status, MemoryStatus::Archived);

    let scope_query = "Sync diagnostics checksum mismatches";
    let cases = [
        Case {
            name: "exact_identifier",
            query: "SYNC_RETRY_LIMIT",
            scope: ProjectScope::Global,
            relevant: &[retry],
            forbidden: &[],
        },
        Case {
            name: "natural_es",
            query: "¿Cómo se reconstruye el índice de búsqueda?",
            scope: ProjectScope::Global,
            relevant: &[index],
            forbidden: &[],
        },
        Case {
            name: "natural_en",
            query: "How many attempts can a failed upload make?",
            scope: ProjectScope::Global,
            relevant: &[retry],
            forbidden: &[],
        },
        Case {
            name: "natural_en_paraphrase",
            query: "What caps repeated transfer attempts?",
            scope: ProjectScope::Global,
            relevant: &[retry],
            forbidden: &[],
        },
        Case {
            name: "off_topic_en",
            query: "How do migratory whales navigate across oceans?",
            scope: ProjectScope::Global,
            relevant: &[],
            forbidden: &[],
        },
        Case {
            name: "off_topic_es",
            query: "¿Reconstruye museos abandonados la fundación?",
            scope: ProjectScope::Global,
            relevant: &[],
            forbidden: &[],
        },
        Case {
            name: "superseded",
            query: "BACKUP_RETENTION",
            scope: ProjectScope::Global,
            relevant: &[newer],
            forbidden: &[older],
        },
        Case {
            name: "contradiction",
            query: "nightly telemetry exports compression",
            scope: ProjectScope::Global,
            relevant: &[enable, disable],
            forbidden: &[],
        },
        Case {
            name: "project_only",
            query: scope_query,
            scope: ProjectScope::Project(project),
            relevant: &[scoped],
            forbidden: &[global, other],
        },
        Case {
            name: "global_only",
            query: scope_query,
            scope: ProjectScope::Global,
            relevant: &[global],
            forbidden: &[scoped, other],
        },
        Case {
            name: "project_and_global",
            query: scope_query,
            scope: ProjectScope::ProjectAndGlobal(project),
            relevant: &[scoped, global],
            forbidden: &[other],
        },
        Case {
            name: "archived_hidden",
            query: archive_query,
            scope: ProjectScope::Global,
            relevant: &[],
            forbidden: &[archived.id],
        },
    ];

    let mut results = BTreeMap::new();
    let mut failures = Vec::new();
    let (mut recall_at_one, mut recall_at_five, mut positive_cases) = (0.0, 0.0, 0.0);
    for case in cases {
        let response = search(&store, case.query, case.scope).await?;
        let first_is_relevant = response
            .hits
            .first()
            .is_some_and(|hit| case.relevant.contains(&hit.memory.id));
        let found = case
            .relevant
            .iter()
            .filter(|id| {
                response
                    .hits
                    .iter()
                    .take(5)
                    .any(|hit| hit.memory.id == **id)
            })
            .count();
        let relevant_count = case.relevant.len();
        if relevant_count > 0 {
            // Macro-average the fraction of labeled notes recovered from the same ranking.
            recall_at_one += f64::from(u8::from(first_is_relevant)) / relevant_count as f64;
            recall_at_five += found as f64 / relevant_count as f64;
            positive_cases += 1.0;
        }
        let recovered = match relevant_count {
            0 => response.hits.is_empty(),
            1 => first_is_relevant,
            _ => found == relevant_count,
        };
        let pass = recovered
            && response
                .hits
                .iter()
                .all(|hit| !case.forbidden.contains(&hit.memory.id));
        let status = if pass {
            "pass"
        } else if case.name == "natural_en_paraphrase" {
            // This paraphrase shares only one meaningful term with the labeled note.
            "known_gap"
        } else {
            failures.push(case.name);
            "fail"
        };
        results.insert(case.name, CaseResult { pass, status });
    }

    let off_topic_rejection = ["off_topic_en", "off_topic_es"]
        .iter()
        .filter(|&&name| results[name].pass)
        .count() as f64
        / 2.0;
    let report = json!({
        "recall@1": recall_at_one / positive_cases,
        "recall@5": recall_at_five / positive_cases,
        "off_topic_rejection": off_topic_rejection,
        "superseded_ok": results["superseded"].pass,
        "contradiction_both_found": results["contradiction"].pass,
        "cases": results,
    });
    println!("RETRIEVAL_BASELINE {report}");
    assert!(failures.is_empty(), "retrieval regressions: {failures:?}");
    Ok(())
}
