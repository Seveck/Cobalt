//! Custom graphs (contract v1.25.0, `docs/GRAPH_SPEC.md`): resolve a spec, and manage the saved
//! graphs of "Mis gráficos" (list, save, delete, export, import).

use cobalt_core::CobaltError;
use cobalt_core::graph::{GraphSpec, ResolvedGraph, SavedGraph};
use cobalt_core::ipc::{ExportGraphArgs, GraphIdArgs, PathArgs, ResolveGraphArgs, SaveGraphArgs};
use tauri::State;

use crate::state::AppState;

type CmdResult<T> = Result<T, CobaltError>;

/// Largest `.cobalt-graph` file accepted on import.
const MAX_GRAPH_FILE_BYTES: u64 = 64 * 1024;

#[tauri::command]
pub async fn resolve_graph(
    state: State<'_, AppState>,
    args: ResolveGraphArgs,
) -> CmdResult<ResolvedGraph> {
    state
        .daemon
        .resolve_graph(args.spec, args.utc_offset_minutes)
        .await
}

/// Same as [`resolve_graph`], with the nodes as binary columns (v1.34.0,
/// `cobalt_core::graph_pack`): the UI's path, so big graphs skip JSON for every node.
#[tauri::command]
pub async fn resolve_graph_packed(
    state: State<'_, AppState>,
    args: ResolveGraphArgs,
) -> CmdResult<tauri::ipc::Response> {
    let resolved = state
        .daemon
        .resolve_graph(args.spec, args.utc_offset_minutes)
        .await?;
    let bytes = tauri::async_runtime::spawn_blocking(move || {
        cobalt_core::graph_pack::pack_resolved_graph(resolved)
    })
    .await
    .map_err(|e| CobaltError::Internal(e.to_string()))??;
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
pub async fn list_saved_graphs(state: State<'_, AppState>) -> CmdResult<Vec<SavedGraph>> {
    state.store().list_saved_graphs().await
}

/// Saving from the app itself (import, rename). AIs use `create_graph`.
#[tauri::command]
pub async fn save_graph(state: State<'_, AppState>, args: SaveGraphArgs) -> CmdResult<SavedGraph> {
    Ok(state
        .daemon
        .save_graph(args.spec, args.replace, "cobalt-ui")
        .await?
        .0)
}

#[tauri::command]
pub async fn delete_saved_graph(state: State<'_, AppState>, args: GraphIdArgs) -> CmdResult<bool> {
    state.store().delete_saved_graph(args.id).await
}

/// Writes the spec of a saved graph to a user-chosen `.cobalt-graph` file (JSON).
#[tauri::command]
pub async fn export_saved_graph(
    state: State<'_, AppState>,
    args: ExportGraphArgs,
) -> CmdResult<()> {
    let saved = state
        .store()
        .get_saved_graph(args.id.clone())
        .await?
        .ok_or_else(|| CobaltError::NotFound(format!("saved graph {}", args.id)))?;
    let json = serde_json::to_string_pretty(&saved.spec)?;
    std::fs::write(&args.path, json + "\n")?;
    Ok(())
}

/// Reads a `.cobalt-graph` file, validates it like an AI-made spec and saves it (never
/// overwriting: an existing id is a readable conflict).
#[tauri::command]
pub async fn import_saved_graph(
    state: State<'_, AppState>,
    args: PathArgs,
) -> CmdResult<SavedGraph> {
    let meta = std::fs::metadata(&args.path)?;
    if meta.len() > MAX_GRAPH_FILE_BYTES {
        return Err(CobaltError::InvalidInput(
            "this file is too large to be a Cobalt graph".into(),
        ));
    }
    let spec: GraphSpec =
        serde_json::from_str(&std::fs::read_to_string(&args.path)?).map_err(|e| {
            CobaltError::InvalidInput(format!("this file is not a valid Cobalt graph: {e}"))
        })?;
    Ok(state.daemon.save_graph(spec, false, "cobalt-ui").await?.0)
}
