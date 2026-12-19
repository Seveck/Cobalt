//! Tauri event names (backend -> frontend) and their small payloads.
//! Payload types of the remaining events live next to their domain DTOs.

use serde::{Deserialize, Serialize};

use crate::enums::{AiClient, CliActivityKind, McpTransport};
use crate::ids::{Id, Timestamp};

/// Payload: [`crate::telemetry::McpActivity`].
pub const EVENT_MCP_ACTIVITY: &str = "cobalt://mcp-activity";
/// Payload: [`crate::model::MemoryChanged`].
pub const EVENT_MEMORY_CHANGED: &str = "cobalt://memory-changed";
/// Payload: [`crate::engine::DownloadProgress`].
pub const EVENT_DOWNLOAD_PROGRESS: &str = "cobalt://download-progress";
/// Payload: [`crate::engine::EngineSwapProgress`].
pub const EVENT_ENGINE_SWAP_PROGRESS: &str = "cobalt://engine-swap-progress";
/// Payload: [`crate::transfer::IngestProgress`].
pub const EVENT_INGEST_PROGRESS: &str = "cobalt://ingest-progress";
/// Payload: [`ReadOnlyChanged`].
pub const EVENT_READ_ONLY_CHANGED: &str = "cobalt://read-only-changed";
/// Payload: [`crate::model::VaultStatus`].
pub const EVENT_VAULT_STATUS: &str = "cobalt://vault-status";
/// Payload: [`DaemonStatus`].
pub const EVENT_DAEMON_STATUS: &str = "cobalt://daemon-status";
/// Payload: [`CliActivity`].
pub const EVENT_CLI_ACTIVITY: &str = "cobalt://cli-activity";
/// A theme was saved by the user or created by an AI (v1.12.0). Payload `ThemesChanged`.
pub const EVENT_THEMES_CHANGED: &str = "cobalt://themes-changed";
/// New or reviewed memory proposals (v1.14.0). Payload `ProposalsChanged`.
pub const EVENT_PROPOSALS_CHANGED: &str = "cobalt://proposals-changed";

/// A newer Cobalt version is published (v1.26.0). Payload `UpdateInfo`.
pub const EVENT_UPDATE_AVAILABLE: &str = "cobalt://update-available";

/// Result of `check_for_update` / payload of `cobalt://update-available` (v1.26.0).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct UpdateInfo {
    /// Version running now.
    pub current: String,
    /// Latest published version (`None` = nothing published yet, or offline).
    pub latest: Option<String>,
    pub newer: bool,
    /// Release page (download).
    pub url: Option<String>,
    /// Release notes (plain text, shortened).
    pub notes: Option<String>,
    pub published_at: Option<String>,
    /// How this installation can update (v1.31.0).
    pub install_mode: UpdateInstallMode,
}

/// How an installation updates (v1.31.0).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum UpdateInstallMode {
    /// Signed one-click update inside the app (Windows installers, macOS, Linux AppImage).
    InApp,
    /// The system package manager owns the files (`.deb`/`.rpm`) or this is a development
    /// build: the app only opens the download page.
    DownloadPage,
}

/// Progress of `install_update` (v1.31.0). Payload of `cobalt://update-progress`.
pub const EVENT_UPDATE_PROGRESS: &str = "cobalt://update-progress";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct UpdateProgress {
    pub phase: UpdatePhase,
    /// Bytes downloaded so far.
    pub downloaded: u64,
    /// Total size when the server reports it.
    pub total: Option<u64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum UpdatePhase {
    /// Downloading the signed package.
    Downloading,
    /// Signature verified; the new version is being installed.
    Installing,
    /// Installed: restart to use it (Windows installers restart by themselves).
    Installed,
}

/// Show a custom graph (v1.25.0). Payload `GraphShow`.
pub const EVENT_GRAPH_SHOW: &str = "cobalt://graph-show";

/// Payload of `cobalt://graph-show`: the UI resolves the spec and morphs into it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct GraphShow {
    pub spec: crate::graph::GraphSpec,
    /// `true` = a chat answer (never stored); `false` = a saved graph.
    pub temporary: bool,
    pub source_client: Option<String>,
}

/// Payload of `cobalt://proposals-changed`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProposalsChanged {
    pub pending: u64,
}

/// Payload of `cobalt://themes-changed`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ThemesChanged {
    pub theme_id: String,
    pub name: String,
    /// `cobalt-ui` for the editor, the AI client name for `create_theme`.
    pub source_client: String,
    pub applied: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct ReadOnlyChanged {
    pub read_only: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ConnectedClient {
    pub client_name: String,
    pub transport: McpTransport,
    pub connected_at: Timestamp,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DaemonStatus {
    pub running: bool,
    pub started_at: Timestamp,
    pub read_only: bool,
    pub http_port: Option<u16>,
    pub queued_writes: u64,
    pub clients: Vec<ConnectedClient>,
}

/// Something an AI CLI did, captured by hooks even if the AI never called Cobalt.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CliActivity {
    pub timestamp: Timestamp,
    /// `claude-code`, `codex`, `git`…
    pub client_name: String,
    pub kind: CliActivityKind,
    pub project_id: Option<Id>,
    pub project_name: Option<String>,
    pub cwd: Option<String>,
    pub files: Vec<String>,
    /// Short human description (command line, commit subject, last message excerpt).
    pub detail: Option<String>,
}

/// State of one capture integration (Connectors panel).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CaptureStatus {
    pub integration: crate::enums::CaptureIntegration,
    /// `None` for project-level integrations (git).
    pub client: Option<AiClient>,
    pub project_id: Option<Id>,
    /// The client/project supports this integration on this machine.
    pub supported: bool,
    pub enabled: bool,
    /// File Cobalt edits to install it.
    pub path: Option<String>,
    pub detail: Option<String>,
    /// v1.52.0: the client will not run Cobalt's hooks until the user trusts them in the client
    /// itself (Codex: type `/hooks` and trust them).
    #[serde(default)]
    pub needs_trust: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CaptureToggleRequest {
    pub integration: crate::enums::CaptureIntegration,
    pub client: Option<AiClient>,
    pub project_id: Option<Id>,
    pub enable: bool,
}
