//! Files the user imported on purpose although a folder walk would skip them ("Import anyway").
//!
//! Folder walks skip files over the folder limits or that look generated. A file imported on its
//! own keeps the larger per-file limit when its folder is checked again, so it stays up to date.
//! A file that merely outgrew the limits after it was indexed (a log, a dump, a build database)
//! does not: it would be read, split and embedded whole on every change.

use std::path::Path;

use cobalt_core::Id;
use cobalt_core::error::Result;
use cobalt_core::model::SourceDocument;

use crate::Context;
use crate::documents::MAX_FOLDER_FILE_BYTES;

/// `app_config` key of the mark of one document, followed by its id.
const MARK: &str = "ingest.on_purpose.";
/// Set once the documents indexed before the marks existed were checked.
const SEEDED: &str = "ingest.on_purpose_seeded";
/// Fewest tokens a file over the smallest folder limit can hold in practice (text averages 3-5
/// bytes per token). Before the marks existed, only an import on purpose, or growth, got there.
const SEED_TOKENS: i64 = MAX_FOLDER_FILE_BYTES as i64 / 10;

fn key(id: Id) -> String {
    format!("{MARK}{id}")
}

impl Context {
    pub(crate) async fn is_on_purpose(&self, id: Id) -> Result<bool> {
        Ok(self.store.get_raw(&key(id)).await?.is_some())
    }

    /// Marks the document at `path`, just imported on its own although folder walks skip it.
    pub(crate) async fn mark_on_purpose(&self, path: &Path) -> Result<()> {
        let path = crate::documents::path_string(path)?;
        if let Some(doc) = self.store.find_source_document_by_path(&path).await?
            && !self.is_on_purpose(doc.id).await?
        {
            self.store.set_raw(&key(doc.id), true.into()).await?;
        }
        Ok(())
    }

    /// Marks, once, the watched files earlier versions indexed over the folder limits. They
    /// cannot be told apart from files that outgrew the limits, and forgetting something the
    /// user asked to keep is worse than reading one large file again.
    pub(crate) async fn seed_on_purpose(&self, watched: &[SourceDocument]) -> Result<()> {
        if self.store.get_raw(SEEDED).await?.is_some() {
            return Ok(());
        }
        for doc in watched {
            if !doc.is_dir && doc.total_tokens >= SEED_TOKENS {
                self.store.set_raw(&key(doc.id), true.into()).await?;
            }
        }
        self.store.set_raw(SEEDED, true.into()).await
    }
}
