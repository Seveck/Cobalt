//! Read-only catalog queries for the in-app assistant.

use std::path::Path;

use cobalt_core::enums::FileAvailability;
use cobalt_core::error::Result;
use cobalt_core::ids::{Id, Timestamp, timestamp_to_sql};
use rusqlite::params;

use crate::SqliteStore;
use crate::db::{blocking, sql_error};
use crate::repositories::{
    optional_id, optional_timestamp, source, source_availability, timestamp,
};

#[derive(Clone, Copy)]
pub enum AssistantProjectScope {
    All,
    Global,
    Project(Id),
}

impl AssistantProjectScope {
    fn filter(self) -> (bool, Option<String>) {
        match self {
            Self::All => (false, None),
            Self::Global => (true, None),
            Self::Project(id) => (true, Some(id.to_string())),
        }
    }
}

#[derive(Clone, Copy)]
pub enum AssistantDocumentSort {
    Updated,
    Created,
    Name,
}

pub struct AssistantDocument {
    pub id: Id,
    pub project_id: Option<Id>,
    pub file_path: String,
    pub is_dir: bool,
    pub created_at: Option<Timestamp>,
    pub updated_at: Timestamp,
    pub file_modified_at: Option<Timestamp>,
    pub total_tokens: i64,
    pub availability: Option<FileAvailability>,
    pub memory_count: u64,
}

pub struct AssistantActivity {
    pub memory_id: Option<Id>,
    pub source_doc_id: Option<Id>,
    pub project_id: Option<Id>,
    pub file_path: Option<String>,
    pub source_client: Option<String>,
    pub created_at: Option<Timestamp>,
    pub updated_at: Timestamp,
}

// Keep catalog entries with no linked memories, but don't expose entries backed
// exclusively by memories outside the assistant's readable scope.
const DOCUMENTS: &str = "
    WITH readable AS (
        SELECT id, source_doc_id, project_id, source_client, created_at, updated_at,
               CASE WHEN is_reusable = 1 AND reusable_snippet <> '' THEN 1 ELSE 0 END AS has_snippet
        FROM memories
        WHERE branch_id = (SELECT id FROM branches WHERE is_active = 1)
            AND status = 'active' AND is_encrypted = 0
    ), documents AS (
        SELECT d.*, min(m.created_at) AS created_at, count(m.id) AS memory_count,
               coalesce(max(m.has_snippet), 0) AS has_snippet
        FROM source_documents d
        LEFT JOIN readable m ON m.source_doc_id = d.id
        WHERE (?1 = 0 OR d.project_id IS ?2)
        GROUP BY d.id
        HAVING count(m.id) > 0
            OR NOT EXISTS (SELECT 1 FROM memories WHERE source_doc_id = d.id)
    )";

impl SqliteStore {
    pub async fn assistant_recent_activity(
        &self,
        scope: AssistantProjectScope,
        since: Option<Timestamp>,
        limit: u32,
    ) -> Result<Vec<AssistantActivity>> {
        let (filter, project) = scope.filter();
        self.db.read(move |conn| {
            let mut stmt = conn.prepare(&format!(
                "{DOCUMENTS}
                 SELECT * FROM (
                     SELECT m.id AS memory_id, m.source_doc_id, m.project_id, d.file_path,
                            m.source_client, m.created_at, m.updated_at
                     FROM readable m LEFT JOIN source_documents d ON d.id = m.source_doc_id
                     WHERE (?1 = 0 OR m.project_id IS ?2)
                     UNION ALL
                     SELECT NULL, id, project_id, file_path, NULL, created_at, updated_at
                     FROM documents
                 )
                 WHERE (?3 IS NULL OR updated_at >= ?3 OR created_at >= ?3)
                 ORDER BY max(updated_at, coalesce(created_at, updated_at)) DESC, memory_id, source_doc_id
                 LIMIT ?4"
            )).map_err(sql_error)?;
            stmt.query_map(
                params![filter, project, since.as_ref().map(timestamp_to_sql), limit],
                |row| Ok(AssistantActivity {
                    memory_id: optional_id(row, "memory_id")?,
                    source_doc_id: optional_id(row, "source_doc_id")?,
                    project_id: optional_id(row, "project_id")?,
                    file_path: row.get("file_path")?,
                    source_client: row.get("source_client")?,
                    created_at: optional_timestamp(row, "created_at")?,
                    updated_at: timestamp(row, "updated_at")?,
                }),
            ).map_err(sql_error)?.collect::<rusqlite::Result<Vec<_>>>().map_err(sql_error)
        }).await
    }

    pub async fn assistant_list_documents(
        &self,
        scope: AssistantProjectScope,
        query: Option<String>,
        sort: AssistantDocumentSort,
        limit: u32,
    ) -> Result<Vec<AssistantDocument>> {
        let (filter, project) = scope.filter();
        let order = match sort {
            AssistantDocumentSort::Updated => "updated_at DESC",
            AssistantDocumentSort::Created => "created_at DESC NULLS LAST",
            AssistantDocumentSort::Name => {
                // Quote the path before splitting so names with quotes still sort correctly.
                r#"json_extract('[' || replace(json_quote(trim(replace(file_path, char(92), '/'), '/')),
                         '/', '","') || ']', '$[#-1]') COLLATE NOCASE"#
            }
        };
        let documents = self
            .db
            .read(move |conn| {
                let mut stmt = conn
                    .prepare(&format!(
                        "{DOCUMENTS}
                 SELECT * FROM documents
                 WHERE (?3 IS NULL OR instr(lower(file_path), lower(?3)) > 0)
                 ORDER BY {order}, file_path LIMIT ?4"
                    ))
                    .map_err(sql_error)?;
                stmt.query_map(params![filter, project, query, limit], |row| {
                    let created_at = optional_timestamp(row, "created_at")?;
                    Ok((
                        source(row)?,
                        created_at,
                        row.get::<_, i64>("memory_count")? as u64,
                        row.get("has_snippet")?,
                    ))
                })
                .map_err(sql_error)?
                .collect::<rusqlite::Result<Vec<_>>>()
                .map_err(sql_error)
            })
            .await?;

        blocking(move || {
            Ok(documents
                .into_iter()
                .map(|(doc, created_at, memory_count, has_snippet)| {
                    let availability = source_availability(&doc, has_snippet).ok();
                    let file_modified_at = std::fs::metadata(Path::new(&doc.file_path))
                        .ok()
                        .filter(std::fs::Metadata::is_file)
                        .and_then(|metadata| metadata.modified().ok())
                        .map(Timestamp::from);
                    AssistantDocument {
                        id: doc.id,
                        project_id: doc.project_id,
                        file_path: doc.file_path,
                        is_dir: doc.is_dir,
                        created_at,
                        updated_at: doc.updated_at,
                        file_modified_at,
                        total_tokens: doc.total_tokens,
                        availability,
                        memory_count,
                    }
                })
                .collect())
        })
        .await
    }
}
