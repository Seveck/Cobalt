use cobalt_core::assistant::AssistantCitation;
use cobalt_core::error::Result;
use cobalt_core::model::Memory;
use cobalt_core::traits::SourceDocumentRepository;
use cobalt_store::SqliteStore;
use cobalt_store::assistant::{document_title, memory_title};

use crate::provider::Provider;

pub(super) async fn citation(
    store: &SqliteStore,
    memory: &Memory,
    max_chars: usize,
    provider: &dyn Provider,
) -> Result<AssistantCitation> {
    // Scrub full strings first so truncation cannot split a credential.
    let content = provider.scrub(&memory.content);
    let mut title = None;
    if let Some(id) = memory.source_doc_id
        && let Some(document) = store.get_source_document(id).await?
    {
        title = document_title(&provider.scrub(&document.file_path));
    }
    Ok(AssistantCitation {
        memory_id: memory.id,
        title: title.unwrap_or_else(|| memory_title(&content)),
        excerpt: content.chars().take(max_chars).collect(),
    })
}
