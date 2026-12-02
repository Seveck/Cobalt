use cobalt_core::error::{CobaltError, Result};
use cobalt_core::ids::{Id, Timestamp, id_from_str, now, timestamp_from_sql, timestamp_to_sql};
use cobalt_store::SqliteStore;
use cobalt_store::assistant::{AssistantDocumentSort, AssistantProjectScope};
use serde::Deserialize;
use serde_json::{Value, json};

use super::Effect;
use crate::provider::Provider;

#[derive(Deserialize)]
pub(super) struct ActivityArgs {
    project: Option<String>,
    since: Option<String>,
    limit: Option<u32>,
}

#[derive(Default, Deserialize)]
#[serde(rename_all = "snake_case")]
enum DocumentSort {
    #[default]
    Updated,
    Created,
    Name,
}

#[derive(Deserialize)]
pub(super) struct DocumentsArgs {
    project: Option<String>,
    query: Option<String>,
    #[serde(default)]
    sort: DocumentSort,
    limit: Option<u32>,
}

fn scope(project: Option<&str>, selected: Option<Id>) -> Result<AssistantProjectScope> {
    use AssistantProjectScope::{All, Global, Project};
    match project {
        Some("all") => Ok(All),
        Some("global") => Ok(Global),
        Some(project) => Ok(Project(id_from_str(project)?)),
        None => Ok(selected.map_or(All, Project)),
    }
}

fn limit(requested: Option<u32>) -> u32 {
    requested.unwrap_or(10).clamp(1, 50)
}

fn relative(value: Timestamp, today: Timestamp) -> String {
    let delta = today.signed_duration_since(value);
    let seconds = delta.num_seconds().unsigned_abs();
    let (count, unit) = match seconds {
        0..60 => return "just now".into(),
        60..3600 => (seconds / 60, "minute"),
        3600..86400 => (seconds / 3600, "hour"),
        _ => (seconds / 86400, "day"),
    };
    let plural = if count == 1 { "" } else { "s" };
    if delta.num_seconds() < 0 {
        format!("in {count} {unit}{plural}")
    } else {
        format!("{count} {unit}{plural} ago")
    }
}

fn parse_date(value: &str) -> Result<Timestamp> {
    if value.len() == 10 {
        timestamp_from_sql(&format!("{value}T00:00:00Z"))
    } else {
        timestamp_from_sql(value)
    }
}

/// Most graph selections stay far below this; it bounds the event and the UI work.
const GRAPH_RANGE_LIMIT: u32 = 5_000;

/// Memory IDs created or updated in `[since, until)`, newest first.
pub(super) async fn memory_ids_in_range(
    store: &SqliteStore,
    project: Option<Id>,
    since: Option<&str>,
    until: Option<&str>,
) -> Result<Vec<Id>> {
    let since = since.map(parse_date).transpose()?;
    let until = until.map(parse_date).transpose()?;
    if let (Some(since), Some(until)) = (since, until)
        && since >= until
    {
        return Err(CobaltError::InvalidInput("since must precede until".into()));
    }
    let scope = project.map_or(AssistantProjectScope::All, AssistantProjectScope::Project);
    let rows = store
        .assistant_recent_activity(scope, since, GRAPH_RANGE_LIMIT)
        .await?;
    Ok(rows
        .into_iter()
        .filter(|row| {
            // Touched inside the range: the earliest of its dates precedes `until`.
            let first = row
                .created_at
                .map_or(row.updated_at, |c| c.min(row.updated_at));
            until.is_none_or(|until| first < until)
        })
        .filter_map(|row| row.memory_id)
        .collect())
}

pub(super) async fn recent_activity(
    args: ActivityArgs,
    store: &SqliteStore,
    provider: &dyn Provider,
    project: Option<Id>,
) -> Result<Effect> {
    let since = args.since.as_deref().map(parse_date).transpose()?;
    let rows = store
        .assistant_recent_activity(
            scope(args.project.as_deref(), project)?,
            since,
            limit(args.limit),
        )
        .await?;
    let ids = rows.iter().filter_map(|row| row.memory_id).collect();
    let today = now();
    let activity: Vec<_> = rows
        .into_iter()
        .map(|row| {
            json!({
                "kind": if row.memory_id.is_some() { "memory" } else { "document" },
                "memory_id": row.memory_id,
                "source_doc_id": row.source_doc_id,
                "project_id": row.project_id,
                "file_path": row.file_path.map(|path| provider.scrub(&path)),
                "source_client": row.source_client.map(|client| provider.scrub(&client)),
                "created_at": row.created_at.map(|at| timestamp_to_sql(&at)),
                "created_relative": row.created_at.map(|at| relative(at, today)),
                "updated_at": timestamp_to_sql(&row.updated_at),
                "updated_relative": relative(row.updated_at, today),
            })
        })
        .collect();
    Ok(Effect::Activity {
        data: json!({"activity": activity}),
        ids,
    })
}

pub(super) async fn list_documents(
    args: DocumentsArgs,
    store: &SqliteStore,
    provider: &dyn Provider,
    project: Option<Id>,
) -> Result<Effect> {
    let query = args
        .query
        .as_deref()
        .map(str::trim)
        .filter(|query| !query.is_empty());
    if query.is_some_and(|query| query.chars().count() > 2000) {
        return Err(CobaltError::InvalidInput(
            "document query must contain at most 2000 characters".into(),
        ));
    }
    let sort = match args.sort {
        DocumentSort::Updated => AssistantDocumentSort::Updated,
        DocumentSort::Created => AssistantDocumentSort::Created,
        DocumentSort::Name => AssistantDocumentSort::Name,
    };
    let rows = store
        .assistant_list_documents(
            scope(args.project.as_deref(), project)?,
            query.map(str::to_owned),
            sort,
            limit(args.limit),
        )
        .await?;
    let today = now();
    let documents: Vec<Value> = rows
        .into_iter()
        .map(|row| {
            json!({
                "source_doc_id": row.id,
                "project_id": row.project_id,
                "file_path": provider.scrub(&row.file_path),
                "is_dir": row.is_dir,
                "created_at": row.created_at.map(|at| timestamp_to_sql(&at)),
                "created_relative": row.created_at.map(|at| relative(at, today)),
                "updated_at": timestamp_to_sql(&row.updated_at),
                "updated_relative": relative(row.updated_at, today),
                "file_modified_at": row.file_modified_at.map(|at| timestamp_to_sql(&at)),
                "file_modified_relative": row.file_modified_at.map(|at| relative(at, today)),
                "total_tokens": row.total_tokens,
                "availability": row.availability,
                "memory_count": row.memory_count,
            })
        })
        .collect();
    Ok(Effect::Data(json!({"documents": documents})))
}
