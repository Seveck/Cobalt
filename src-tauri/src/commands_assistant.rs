//! Assistant IPC. The model can propose a memory change; only these IPC handlers can apply it.

use std::sync::Arc;

use cobalt_assistant::{AssistantEvents, SendRequest, StartedTurn};
use cobalt_core::assistant::*;
use cobalt_core::enums::MemoryChangeKind;
use cobalt_core::error::{CobaltError, Result};
use cobalt_core::ids::Id;
use cobalt_core::ipc::IdArgs;
use cobalt_core::model::MemoryChanged;
use serde::Deserialize;
use tauri::{AppHandle, Emitter, State};
use zeroize::Zeroizing;

use crate::{MAIN_WINDOW, state::AppState};

struct WindowEvents(AppHandle);

impl AssistantEvents for WindowEvents {
    fn delta(&self, event: AssistantDelta) {
        let _ = self.0.emit_to(MAIN_WINDOW, EVENT_ASSISTANT_DELTA, event);
    }

    fn graph(&self, event: AssistantGraphAction) {
        let _ = self
            .0
            .emit_to(MAIN_WINDOW, EVENT_ASSISTANT_GRAPH_ACTION, event);
    }

    fn show_graph(&self, event: cobalt_core::events::GraphShow) {
        let _ = self
            .0
            .emit_to(MAIN_WINDOW, cobalt_core::events::EVENT_GRAPH_SHOW, event);
    }
}

#[derive(Deserialize)]
pub struct SaveProviderArgs {
    id: Option<Id>,
    #[serde(flatten)]
    config: ProviderConfig,
    #[serde(default)]
    activate: bool,
}

#[derive(Deserialize)]
pub struct ProviderKeyArgs {
    id: Id,
    key: Option<String>,
}

#[derive(Deserialize)]
pub struct RenameConversationArgs {
    id: Id,
    title: String,
}

#[tauri::command]
pub async fn list_providers(state: State<'_, AppState>) -> Result<AssistantProviders> {
    state.assistant_store().assistant_list_providers().await
}

#[tauri::command]
pub async fn save_provider(
    state: State<'_, AppState>,
    args: SaveProviderArgs,
) -> Result<AssistantProvider> {
    state
        .assistant_providers
        .save(args.id, args.config, args.activate)
        .await
}

#[tauri::command]
pub async fn delete_provider(state: State<'_, AppState>, args: IdArgs) -> Result<()> {
    state.assistant_providers.delete(args.id).await
}

#[tauri::command]
pub async fn set_provider_key(state: State<'_, AppState>, args: ProviderKeyArgs) -> Result<()> {
    state
        .assistant_providers
        .set_key(args.id, args.key.map(Zeroizing::new))
        .await
}

#[tauri::command]
pub async fn test_provider(app: AppHandle, state: State<'_, AppState>, args: IdArgs) -> Result<()> {
    state
        .assistant_providers
        .test_with_status(args.id, &mut |attempt| {
            let _ = app.emit_to(
                MAIN_WINDOW,
                EVENT_PROVIDER_TEST_STATUS,
                ProviderTestStatus {
                    provider_id: args.id,
                    event: ProviderTestStatusKind::Retrying { attempt },
                },
            );
        })
        .await
}

#[tauri::command]
pub async fn list_provider_models(state: State<'_, AppState>, args: IdArgs) -> Result<Vec<String>> {
    let (_, provider) = state.assistant_providers.model(Some(args.id)).await?;
    provider.list_models().await
}

#[tauri::command]
pub async fn assistant_send(
    app: AppHandle,
    state: State<'_, AppState>,
    args: SendRequest,
) -> Result<StartedTurn> {
    let (id, provider) = state.assistant_providers.model(None).await?;
    state
        .assistant
        .send(args, id, Arc::new(provider), Arc::new(WindowEvents(app)))
        .await
}

#[tauri::command]
pub async fn assistant_cancel(state: State<'_, AppState>, args: IdArgs) -> Result<bool> {
    Ok(state.assistant.cancel(args.id).await)
}

#[tauri::command]
pub async fn assistant_list_conversations(
    state: State<'_, AppState>,
) -> Result<Vec<AssistantConversation>> {
    state.assistant_store().assistant_list_conversations().await
}

#[tauri::command]
pub async fn assistant_get_conversation(
    state: State<'_, AppState>,
    args: IdArgs,
) -> Result<AssistantHistory> {
    state
        .assistant_store()
        .assistant_get_conversation(args.id)
        .await
}

#[tauri::command]
pub async fn assistant_delete_conversation(state: State<'_, AppState>, args: IdArgs) -> Result<()> {
    state.assistant.delete(args.id).await
}

#[tauri::command]
pub async fn assistant_rename_conversation(
    state: State<'_, AppState>,
    args: RenameConversationArgs,
) -> Result<AssistantConversation> {
    let title = args.title.trim();
    if title.is_empty() || title.chars().count() > 120 {
        return Err(CobaltError::InvalidInput(
            "conversation title must contain 1–120 characters".into(),
        ));
    }
    state
        .assistant_store()
        .assistant_rename_conversation(args.id, cobalt_core::scrubber::scrub(title).text)
        .await
}

#[tauri::command]
pub async fn assistant_confirm_action(
    state: State<'_, AppState>,
    args: IdArgs,
) -> Result<AssistantAction> {
    let _slot = state.daemon.write_slot().await;
    let action = state
        .assistant_store()
        .assistant_confirm_action(args.id)
        .await?;
    memory_changed(&state, &action);
    Ok(action)
}

#[tauri::command]
pub async fn assistant_reject_action(
    state: State<'_, AppState>,
    args: IdArgs,
) -> Result<AssistantAction> {
    state
        .assistant_store()
        .assistant_reject_action(args.id)
        .await
}

#[tauri::command]
pub async fn assistant_undo_action(
    state: State<'_, AppState>,
    args: IdArgs,
) -> Result<AssistantAction> {
    let _slot = state.daemon.write_slot().await;
    let action = state
        .assistant_store()
        .assistant_undo_action(args.id)
        .await?;
    memory_changed(&state, &action);
    Ok(action)
}

fn memory_changed(state: &AppState, action: &AssistantAction) {
    let kind = match (&action.mutation, action.status) {
        (AssistantMutation::ArchiveMemory { .. }, AssistantActionStatus::Executed) => {
            MemoryChangeKind::Archived
        }
        (AssistantMutation::ArchiveMemory { .. }, AssistantActionStatus::Undone) => {
            MemoryChangeKind::Restored
        }
        (AssistantMutation::MoveToFolder { .. }, _) => MemoryChangeKind::Updated,
        _ => return,
    };
    state.daemon.emit_memory_changed(MemoryChanged {
        kind,
        memory_ids: action.mutation.memory_ids().to_vec(),
        source_client: Some("cobalt-assistant".into()),
    });
}

#[tauri::command]
pub async fn assistant_list_groups(state: State<'_, AppState>) -> Result<Vec<AssistantGroup>> {
    state.assistant_store().assistant_list_groups().await
}
