//! Assistant IPC and persistence contracts.

use serde::{Deserialize, Serialize};

use crate::enums::MemoryCategory;
use crate::error::ErrorPayload;
use crate::ids::{Id, Timestamp};

pub const EVENT_ASSISTANT_DELTA: &str = "cobalt://assistant-delta";
pub const EVENT_PROVIDER_TEST_STATUS: &str = "cobalt://provider-test-status";
pub const DEFAULT_GEMINI_MODEL: &str = "gemini-3.5-flash-lite";
pub const EVENT_ASSISTANT_GRAPH_ACTION: &str = "cobalt://assistant-graph-action";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ProviderKind {
    Ollama,
    Anthropic,
    OpenAi,
    OpenAiCompatible,
    Gemini,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProviderConfig {
    pub name: String,
    pub kind: ProviderKind,
    pub base_url: Option<String>,
    pub model: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AssistantProvider {
    pub id: Id,
    #[serde(flatten)]
    pub config: ProviderConfig,
    pub has_key: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AssistantProviders {
    pub providers: Vec<AssistantProvider>,
    pub active_provider_id: Option<Id>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AssistantConversation {
    pub id: Id,
    pub title: String,
    pub project_id: Option<Id>,
    pub created_at: Timestamp,
    pub updated_at: Timestamp,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AssistantRole {
    User,
    Assistant,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AssistantMessageStatus {
    Streaming,
    Done,
    Error,
    Cancelled,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AssistantCitation {
    pub memory_id: Id,
    pub excerpt: String,
    #[serde(default = "default_citation_title")]
    pub title: String,
}

fn default_citation_title() -> String {
    "Memory".into()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AssistantMessage {
    pub id: Id,
    pub conversation_id: Id,
    pub provider_id: Option<Id>,
    pub role: AssistantRole,
    pub content: String,
    pub status: AssistantMessageStatus,
    pub citations: Vec<AssistantCitation>,
    pub sent_memory_ids: Vec<Id>,
    /// Agent claims and shared-board entries sent to the provider in this answer, so the
    /// disclosure footer counts them next to the memories (v1.46.0).
    #[serde(default)]
    pub sent_board_items: u32,
    pub error: Option<ErrorPayload>,
    pub created_at: Timestamp,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AssistantHistory {
    pub conversation: AssistantConversation,
    pub messages: Vec<AssistantMessage>,
    pub actions: Vec<AssistantAction>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum AssistantMutation {
    CreateGroup {
        name: String,
        #[serde(default)]
        memory_ids: Vec<Id>,
        query: Option<String>,
        project_id: Option<Id>,
    },
    MoveToFolder {
        memory_ids: Vec<Id>,
        project_id: Option<Id>,
    },
    ArchiveMemory {
        memory_id: Id,
        reason: String,
    },
}

impl AssistantMutation {
    pub fn memory_ids(&self) -> &[Id] {
        match self {
            Self::CreateGroup { memory_ids, .. } | Self::MoveToFolder { memory_ids, .. } => {
                memory_ids
            }
            Self::ArchiveMemory { memory_id, .. } => std::slice::from_ref(memory_id),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AssistantActionStatus {
    Pending,
    Executed,
    Rejected,
    Undone,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AssistantAction {
    pub id: Id,
    pub message_id: Id,
    pub mutation: AssistantMutation,
    pub status: AssistantActionStatus,
    pub version: u32,
    pub snapshot_id: Option<Id>,
    pub created_at: Timestamp,
    pub updated_at: Timestamp,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AssistantGroup {
    pub id: Id,
    pub name: String,
    pub memory_ids: Vec<Id>,
    pub query: Option<String>,
    pub project_id: Option<Id>,
    pub created_at: Timestamp,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AssistantGraphMode {
    Focus,
    Highlight,
    Filter,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AssistantGraphSelection {
    pub mode: AssistantGraphMode,
    #[serde(default)]
    pub memory_ids: Vec<Id>,
    pub query: Option<String>,
    pub project_id: Option<Id>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AssistantGraphAction {
    pub conversation_id: Id,
    pub message_id: Id,
    #[serde(flatten)]
    pub selection: AssistantGraphSelection,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AssistantDelta {
    pub conversation_id: Id,
    pub message_id: Id,
    #[serde(flatten)]
    pub event: AssistantDeltaKind,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum AssistantDeltaKind {
    Text {
        text: String,
    },
    Retrying {
        attempt: u8,
    },
    ToolCall {
        id: String,
        name: String,
        arguments: serde_json::Value,
    },
    Citations {
        citations: Vec<AssistantCitation>,
    },
    PendingAction {
        action: AssistantAction,
    },
    Done {
        message: AssistantMessage,
    },
    Error {
        message: AssistantMessage,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProviderTestStatus {
    pub provider_id: Id,
    #[serde(flatten)]
    pub event: ProviderTestStatusKind,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ProviderTestStatusKind {
    Retrying { attempt: u8 },
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct AssistantStatsFilter {
    pub project_id: Option<Id>,
    pub from: Option<Timestamp>,
    pub to: Option<Timestamp>,
    pub category: Option<MemoryCategory>,
}

#[derive(Debug, Clone, Serialize)]
pub struct AssistantCount {
    pub project_id: Option<Id>,
    pub period: String,
    pub category: MemoryCategory,
    pub count: u64,
}
