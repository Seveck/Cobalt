//! Typed application settings persisted in the `app_config` key-value table.
//!
//! Storage rule: each top-level field of [`AppSettings`] is one `app_config` row whose `key`
//! is the field name and whose `value_json` is the serialized field. Missing keys fall back
//! to defaults, so adding settings never requires a migration.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use crate::enums::{EngineKind, HardwareTier, Language, TokenEncoding};
use crate::error::Result;

/// Reciprocal Rank Fusion parameters: `score = Σ weight / (k + rank)`.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct RrfWeights {
    pub k: f64,
    pub vector_weight: f64,
    pub fts_weight: f64,
}

impl Default for RrfWeights {
    fn default() -> Self {
        Self {
            k: 60.0,
            vector_weight: 1.0,
            fts_weight: 1.0,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct SearchSettings {
    pub top_k: u32,
    /// Minimum cosine similarity for vector candidates.
    pub min_similarity: f64,
    /// Check-Before-Write threshold (same project + branch).
    pub dedup_threshold: f64,
    /// "Clean Brain" duplicate detector threshold.
    pub duplicate_threshold: f64,
    /// Backup import: semantic collisions above this go to an `import-<date>` branch.
    pub import_collision_threshold: f64,
    /// Minimum similarity to persist a `semantic` edge.
    pub semantic_edge_threshold: f64,
    pub rrf: RrfWeights,
    /// How much `confidence` modulates the fused score (0 = ignore).
    pub confidence_weight: f64,
    /// Additive boost for Nuclear Laws.
    pub core_pin_boost: f64,
    /// Max tokens of memory content one `search_memory` answer may carry (v1.13.0); AIs can ask
    /// for less or more with `max_tokens`.
    pub response_token_budget: u32,
}

impl Default for SearchSettings {
    fn default() -> Self {
        Self {
            top_k: 8,
            min_similarity: 0.30,
            dedup_threshold: 0.85,
            duplicate_threshold: 0.90,
            import_collision_threshold: 0.92,
            semantic_edge_threshold: 0.75,
            rrf: RrfWeights::default(),
            confidence_weight: 0.15,
            core_pin_boost: 0.5,
            response_token_budget: 1600,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct ChunkingSettings {
    pub max_chunk_tokens: u32,
    pub overlap_tokens: u32,
}

impl Default for ChunkingSettings {
    fn default() -> Self {
        Self {
            max_chunk_tokens: 400,
            overlap_tokens: 40,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct DecaySettings {
    pub enabled: bool,
    /// Days without access before `relevance_score` starts decaying.
    pub inactive_days: u32,
    /// Multiplicative decay applied per elapsed `inactive_days` period.
    pub decay_rate: f64,
    /// Below this `relevance_score` a memory becomes `archived` (never Nuclear Laws).
    pub archive_threshold: f64,
}

impl Default for DecaySettings {
    fn default() -> Self {
        Self {
            enabled: true,
            inactive_days: 60,
            decay_rate: 0.5,
            archive_threshold: 0.2,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct RetentionSettings {
    /// Keep `content_snapshot` / `query_text` for the latest N logs...
    pub detailed_log_limit: u32,
    /// ...and only if younger than N days. Aggregate metrics are never purged.
    pub detailed_log_days: u32,
}

impl Default for RetentionSettings {
    fn default() -> Self {
        Self {
            detailed_log_limit: 5_000,
            detailed_log_days: 90,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct FirewallSettings {
    pub max_tokens_per_memory: u32,
    pub max_writes_per_minute: u32,
    pub max_reads_per_minute: u32,
    /// Identical writes from the same client inside this window are treated as a loop.
    pub repeated_write_window_secs: u32,
    pub notify_on_block: bool,
}

impl Default for FirewallSettings {
    fn default() -> Self {
        Self {
            max_tokens_per_memory: 800,
            max_writes_per_minute: 30,
            max_reads_per_minute: 120,
            repeated_write_window_secs: 60,
            notify_on_block: true,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct VaultSettings {
    pub auto_lock_minutes: u32,
}

impl Default for VaultSettings {
    fn default() -> Self {
        Self {
            auto_lock_minutes: 10,
        }
    }
}

/// Global shortcuts in Tauri accelerator syntax.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct ShortcutSettings {
    pub quick_note: String,
    pub toggle_read_only: String,
}

impl Default for ShortcutSettings {
    fn default() -> Self {
        Self {
            quick_note: "Alt+Space".into(),
            toggle_read_only: "CommandOrControl+Shift+M".into(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct McpSettings {
    /// Streamable HTTP / SSE MCP endpoint on `127.0.0.1`.
    pub http_enabled: bool,
    pub http_port: u16,
    /// Local REST + WebSocket API with OpenAPI docs (same port, `/api/v1`).
    pub rest_enabled: bool,
    pub handoff_ttl_hours: u32,
    /// Pro mode: per-tool docstring overrides keyed by tool name.
    pub tool_docstring_overrides: BTreeMap<String, String>,
    /// Per-AI access keyed by client name (`claude-code`, `codex`, …); missing = read_write
    /// (contract v1.15.0).
    pub client_permissions: BTreeMap<String, ClientPermission>,
    /// Optional MCP tools the user turned on (`mcp::OPTIONAL_TOOLS`); the six core tools are
    /// always available (contract v1.17.0).
    pub optional_tools: Vec<String>,
    /// AIs may save and edit preferences directly instead of proposing them to the inbox.
    /// Off by default: preferences reach every AI at session start, so a poisoned one is
    /// dangerous. Turning it on requires an explicit risk acknowledgement (contract v1.30.0).
    pub ai_direct_preferences: bool,
    /// An AI may start Cobalt in the background (tray only) when it is closed. Off: AIs only
    /// reach the memory while the user has Cobalt open (contract v1.33.0).
    pub allow_background_start: bool,
    /// AIs (canonical keys, see [`canonical_client_key`]) whose missing global instructions and
    /// session hooks Cobalt completed on their first connection (v1.48.0). Done once per AI:
    /// whatever the user turns off afterwards stays off.
    pub auto_setup_done: Vec<String>,
}

/// What one AI client may do with the user's memory (contract v1.15.0).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ClientPermission {
    /// No access: every tool call is refused and its hooks are ignored.
    None,
    /// Search and rules only.
    Read,
    #[default]
    ReadWrite,
}

impl ClientPermission {
    /// Lower = more restrictive.
    fn rank(self) -> u8 {
        match self {
            Self::None => 0,
            Self::Read => 1,
            Self::ReadWrite => 2,
        }
    }
}

/// One key per AI, whatever name it reports (contract v1.35.0): lowercase, spaces and `-` as
/// `_`, without a trailing `_mcp_client` / `_client`, then known aliases mapped to the
/// connector key (`AiClient`). `codex-mcp-client`, `Codex` → `codex_cli`; `claude-code` →
/// `claude_code`; `claude-ai` → `claude_desktop`.
pub fn canonical_client_key(name: &str) -> String {
    let mut key: String = name
        .trim()
        .to_lowercase()
        .chars()
        .map(|c| {
            if c.is_whitespace() || c == '-' {
                '_'
            } else {
                c
            }
        })
        .collect();
    for suffix in ["_mcp_client", "_client"] {
        if let Some(stripped) = key.strip_suffix(suffix)
            && !stripped.is_empty()
        {
            key = stripped.to_owned();
            break;
        }
    }
    let alias = match key.as_str() {
        "claude_ai" | "claude_desktop_app" => "claude_desktop",
        "cursor_vscode" => "cursor",
        "codex" | "openai_codex" => "codex_cli",
        "gemini" => "gemini_cli",
        "agy" | "agy_cli" | "antigravity_cli" | "antigravity_ide" | "google_antigravity" => {
            "antigravity"
        }
        _ => return key,
    };
    alias.to_owned()
}

/// Short, stable name of an AI for people and for claim holders (v1.44.0): whatever it reports
/// (`codex-mcp-client`, `Codex`), Codex is `codex`; Claude Code is `claude-code`, Gemini CLI is
/// `gemini`. Unknown clients keep their canonical key with `-`.
pub fn client_slug(name: &str) -> String {
    match canonical_client_key(name).as_str() {
        "codex_cli" => "codex".to_owned(),
        "gemini_cli" => "gemini".to_owned(),
        key => key.replace('_', "-"),
    }
}

/// Name of an AI as Cobalt's screens show it (v1.46.0, same table as the desktop UI): `Codex`
/// for `codex-mcp-client`, `Claude Code` for `claude-code`… Unknown clients keep what they
/// reported.
pub fn ai_display_name(client: &str) -> String {
    let name = match canonical_client_key(client).as_str() {
        "claude_desktop" => "Claude Desktop",
        "claude_code" => "Claude Code",
        "claude" => "Claude",
        "cursor" => "Cursor",
        "windsurf" => "Windsurf",
        "cline" => "Cline",
        "gemini_cli" => "Gemini CLI",
        "codex_cli" => "Codex",
        "antigravity" => "Antigravity",
        _ => return client.trim().to_owned(),
    };
    name.to_owned()
}

/// Splits a claim holder or board author (`slug@place#tag`, v1.44.0) into the AI's display name
/// and the folder it works in. The per-session tag is internal and dropped; older values
/// without `@` are just a client name.
pub fn agent_identity(raw: &str) -> (String, Option<String>) {
    let without_tag = raw.split('#').next().unwrap_or(raw);
    match without_tag.split_once('@') {
        Some((client, place)) if !place.trim().is_empty() => {
            (ai_display_name(client), Some(place.trim().to_owned()))
        }
        Some((client, _)) => (ai_display_name(client), None),
        None => (ai_display_name(without_tag), None),
    }
}

/// The connectable AI behind a reported client name (`claude-code`, `codex-mcp-client`…), if
/// Cobalt knows it (v1.48.0).
pub fn ai_client_for(name: &str) -> Option<crate::enums::AiClient> {
    canonical_client_key(name).parse().ok()
}

/// The permission of the AI that reported `client` (contract v1.35.0): every entry for the
/// same AI (see [`canonical_client_key`]) counts and the most restrictive wins, so blocking
/// "Codex" in Connectors also blocks it when it connects as `codex-mcp-client`. Default:
/// read + write.
pub fn resolve_client_permission(
    permissions: &BTreeMap<String, ClientPermission>,
    client: &str,
) -> ClientPermission {
    let target = canonical_client_key(client);
    permissions
        .iter()
        .filter(|(key, _)| canonical_client_key(key) == target)
        .map(|(_, p)| *p)
        .min_by_key(|p| p.rank())
        .unwrap_or_default()
}

/// How saved tokens are shown as money and time (contract v1.15.0). Estimates.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct SavingsSettings {
    /// Price per million input tokens used when a client has no own price.
    pub usd_per_million_tokens: f64,
    /// Per-client price per million input tokens.
    pub client_prices: BTreeMap<String, f64>,
    /// Tokens an AI processes per second, to turn saved tokens into time.
    pub tokens_per_second: f64,
}

impl Default for SavingsSettings {
    fn default() -> Self {
        Self {
            usd_per_million_tokens: 3.0,
            client_prices: BTreeMap::new(),
            tokens_per_second: 1000.0,
        }
    }
}

impl Default for McpSettings {
    fn default() -> Self {
        Self {
            http_enabled: true,
            http_port: crate::paths::DEFAULT_HTTP_PORT,
            rest_enabled: true,
            handoff_ttl_hours: 48,
            tool_docstring_overrides: BTreeMap::new(),
            client_permissions: BTreeMap::new(),
            // v1.52.0: measured with three real AIs at once, coordination is what keeps them
            // from editing the same files blind, so it is on unless the user turns it off.
            optional_tools: vec![crate::mcp::TOOL_COORDINATE.to_owned()],
            ai_direct_preferences: false,
            allow_background_start: true,
            auto_setup_done: Vec::new(),
        }
    }
}

/// Automatic capture: keep Cobalt current even when an AI never calls it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct CaptureSettings {
    /// Projects are indexed and watched as soon as they are detected (respecting `.memoryignore`).
    pub auto_watch_projects: bool,
    /// Session hooks leave an automatic handoff when a CLI session ends.
    pub session_handoffs: bool,
    /// Git `post-commit` hooks record each commit as a project memory.
    pub git_commits: bool,
    /// Global pause: file watcher, auto-watch and hook re-indexing stop until resumed.
    pub indexing_paused: bool,
    /// OCR model used for images and scanned PDFs once installed (`ocrs-latin` or
    /// `paddleocr-latin`, contract v1.8.0).
    pub ocr_model_id: String,
    /// At session start, Claude Code / Gemini CLI receive the project's rules and the latest
    /// handoff automatically through their SessionStart hook (v1.13.0).
    pub session_context: bool,
    /// Decisions, fixes and preferences noticed in AI sessions are proposed for review
    /// (never saved without the user's approval, v1.14.0). Off by default since v1.36.0: the
    /// AIs ask before saving, and the heuristic mostly caught noise.
    pub proposals: bool,
}

impl Default for CaptureSettings {
    fn default() -> Self {
        Self {
            auto_watch_projects: true,
            session_handoffs: true,
            git_commits: true,
            indexing_paused: false,
            ocr_model_id: crate::catalog::DEFAULT_OCR_MODEL.to_owned(),
            session_context: true,
            proposals: false,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct OllamaSettings {
    pub base_url: String,
}

impl Default for OllamaSettings {
    fn default() -> Self {
        Self {
            base_url: "http://127.0.0.1:11434".into(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct AppSettings {
    pub onboarding_completed: bool,
    /// Name used to greet the user (asked in onboarding, prefilled from the OS account).
    pub user_display_name: Option<String>,
    pub hardware_tier: HardwareTier,
    pub vector_engine: EngineKind,
    pub embedding_model_id: String,
    pub token_encoding: TokenEncoding,
    pub language: Language,
    pub active_theme_id: String,
    pub read_only: bool,
    pub pro_mode: bool,
    pub search: SearchSettings,
    pub chunking: ChunkingSettings,
    pub decay: DecaySettings,
    pub retention: RetentionSettings,
    pub firewall: FirewallSettings,
    pub vault: VaultSettings,
    pub shortcuts: ShortcutSettings,
    pub mcp: McpSettings,
    pub ollama: OllamaSettings,
    pub capture: CaptureSettings,
    pub savings: SavingsSettings,
    /// v1.26.0
    pub updates: UpdateSettings,
    /// Embedding model whose upgrade offer the user turned down ("No cambiar"): that offer is
    /// not shown again. The model stays selectable in Ajustes (v1.50.0).
    pub dismissed_model_upgrade: Option<String>,
}

/// Update check at startup (v1.26.0). Only the latest version number is fetched from the
/// public release page; no user data leaves the computer.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct UpdateSettings {
    pub check_on_start: bool,
    /// Version the user chose to skip: not announced again.
    pub dismissed_version: Option<String>,
    /// Version already announced with a system notification (once per version, v1.45.0).
    pub notified_version: Option<String>,
}

impl Default for UpdateSettings {
    fn default() -> Self {
        Self {
            check_on_start: true,
            dismissed_version: None,
            notified_version: None,
        }
    }
}

/// Id of the only theme bundled with the base app.
pub const BUILTIN_THEME_ID: &str = "cobalt-minimal";

/// Themes bundled with Cobalt (THEME_SPEC v1.2): always installed, never uninstallable, ids
/// reserved. The first one is the default.
pub const BUILTIN_THEME_IDS: [&str; 5] =
    [BUILTIN_THEME_ID, "grafito", "porcelana", "abisal", "niebla"];

/// Default embedding model (Eco profile, multilingual ES/EN).
pub const DEFAULT_EMBEDDING_MODEL_ID: &str = crate::engine::MODEL_GRANITE_97M_R2;

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            onboarding_completed: false,
            user_display_name: None,
            hardware_tier: HardwareTier::Eco,
            vector_engine: EngineKind::SqliteVec,
            embedding_model_id: DEFAULT_EMBEDDING_MODEL_ID.into(),
            token_encoding: TokenEncoding::Cl100kBase,
            // English first; the welcome screen has the language picker at the top.
            language: Language::En,
            active_theme_id: BUILTIN_THEME_ID.into(),
            read_only: false,
            pro_mode: false,
            search: SearchSettings::default(),
            chunking: ChunkingSettings::default(),
            decay: DecaySettings::default(),
            retention: RetentionSettings::default(),
            firewall: FirewallSettings::default(),
            vault: VaultSettings::default(),
            shortcuts: ShortcutSettings::default(),
            mcp: McpSettings::default(),
            ollama: OllamaSettings::default(),
            capture: CaptureSettings::default(),
            savings: SavingsSettings::default(),
            updates: UpdateSettings::default(),
            dismissed_model_upgrade: None,
        }
    }
}

impl AppSettings {
    /// Splits the settings into `app_config` rows (`key`, `value_json`).
    pub fn to_entries(&self) -> Result<Vec<(String, serde_json::Value)>> {
        let value = serde_json::to_value(self)?;
        let entries = match value {
            serde_json::Value::Object(map) => map.into_iter().collect(),
            _ => Vec::new(),
        };
        Ok(entries)
    }

    /// Rebuilds settings from `app_config` rows; unknown keys are ignored and missing keys
    /// (or keys whose JSON no longer matches the schema) fall back to defaults.
    pub fn from_entries<I>(entries: I) -> Self
    where
        I: IntoIterator<Item = (String, serde_json::Value)>,
    {
        let mut base = match serde_json::to_value(Self::default()) {
            Ok(serde_json::Value::Object(map)) => map,
            _ => return Self::default(),
        };
        for (key, value) in entries {
            if base.contains_key(&key) {
                base.insert(key, value);
            }
        }
        let merged = serde_json::Value::Object(base);
        match serde_json::from_value::<Self>(merged.clone()) {
            Ok(settings) => settings,
            Err(_) => Self::from_entries_lenient(merged),
        }
    }

    /// Field-by-field fallback: keeps every key that still deserializes on its own.
    fn from_entries_lenient(merged: serde_json::Value) -> Self {
        let defaults = Self::default();
        let Ok(serde_json::Value::Object(mut good)) = serde_json::to_value(&defaults) else {
            return defaults;
        };
        if let serde_json::Value::Object(candidate) = merged {
            for (key, value) in candidate {
                let mut probe = good.clone();
                probe.insert(key.clone(), value.clone());
                if serde_json::from_value::<Self>(serde_json::Value::Object(probe)).is_ok() {
                    good.insert(key, value);
                }
            }
        }
        serde_json::from_value(serde_json::Value::Object(good)).unwrap_or(defaults)
    }
}

#[cfg(test)]
mod tests {

    #[test]
    fn reported_names_map_to_connectable_ais() {
        use crate::enums::AiClient;
        assert_eq!(ai_client_for("claude-code"), Some(AiClient::ClaudeCode));
        assert_eq!(ai_client_for("codex-mcp-client"), Some(AiClient::CodexCli));
        assert_eq!(ai_client_for("Gemini CLI"), Some(AiClient::GeminiCli));
        assert_eq!(ai_client_for("agy"), Some(AiClient::Antigravity));
        assert_eq!(ai_client_for("my-bot"), None);
    }

    #[test]
    fn agents_are_shown_by_their_name() {
        assert_eq!(
            agent_identity("codex-mcp-client@cobalt-codex#5fd3"),
            ("Codex".to_owned(), Some("cobalt-codex".to_owned()))
        );
        assert_eq!(
            agent_identity("claude-code@Cobalt"),
            ("Claude Code".to_owned(), Some("Cobalt".to_owned()))
        );
        assert_eq!(agent_identity("gemini"), ("Gemini CLI".to_owned(), None));
        assert_eq!(
            agent_identity("my-bot@x#1"),
            ("my-bot".to_owned(), Some("x".to_owned()))
        );
    }

    #[test]
    fn client_slugs_are_short_names() {
        assert_eq!(super::client_slug("codex-mcp-client"), "codex");
        assert_eq!(super::client_slug("Codex"), "codex");
        assert_eq!(super::client_slug("claude-code"), "claude-code");
        assert_eq!(super::client_slug("gemini-cli-mcp-client"), "gemini");
        assert_eq!(super::client_slug("Some Tool"), "some-tool");
    }

    #[test]
    fn every_name_of_an_ai_maps_to_its_connector_key() {
        for (name, key) in [
            ("codex-mcp-client", "codex_cli"),
            ("Codex", "codex_cli"),
            ("codex_cli", "codex_cli"),
            ("claude-code", "claude_code"),
            ("claude-code-mcp-client", "claude_code"),
            ("claude-ai", "claude_desktop"),
            ("cursor-vscode", "cursor"),
            ("gemini-cli-mcp-client", "gemini_cli"),
            ("antigravity-client", "antigravity"),
            ("agy", "antigravity"),
            ("Windsurf", "windsurf"),
            ("Cline", "cline"),
            ("some-new-ai", "some_new_ai"),
            ("_client", "_client"),
        ] {
            assert_eq!(canonical_client_key(name), key, "{name}");
        }
    }

    #[test]
    fn the_most_restrictive_permission_of_an_ai_wins() {
        let mut map = BTreeMap::new();
        map.insert("codex_cli".to_owned(), ClientPermission::Read);
        map.insert("codex-mcp-client".to_owned(), ClientPermission::ReadWrite);
        map.insert("Codex".to_owned(), ClientPermission::None);
        map.insert("cursor".to_owned(), ClientPermission::Read);
        assert_eq!(
            resolve_client_permission(&map, "codex-mcp-client"),
            ClientPermission::None
        );
        assert_eq!(
            resolve_client_permission(&map, "cursor-vscode"),
            ClientPermission::Read
        );
        assert_eq!(
            resolve_client_permission(&map, "claude-code"),
            ClientPermission::ReadWrite
        );
    }

    use super::*;

    #[test]
    fn entries_roundtrip() {
        let s = AppSettings {
            language: Language::En,
            search: SearchSettings {
                top_k: 12,
                ..SearchSettings::default()
            },
            ..AppSettings::default()
        };
        let entries = s.to_entries().unwrap();
        assert!(entries.iter().any(|(k, _)| k == "search"));
        assert_eq!(AppSettings::from_entries(entries), s);
    }

    #[test]
    fn missing_unknown_and_corrupt_keys_fall_back_to_defaults() {
        let entries = vec![
            ("language".to_string(), serde_json::json!("en")),
            ("unknown_key".to_string(), serde_json::json!(42)),
            ("hardware_tier".to_string(), serde_json::json!("not-a-tier")),
            ("search".to_string(), serde_json::json!({ "top_k": 3 })),
        ];
        let s = AppSettings::from_entries(entries);
        assert_eq!(s.language, Language::En);
        assert_eq!(s.hardware_tier, HardwareTier::Eco);
        assert_eq!(s.search.top_k, 3);
        assert_eq!(s.search.dedup_threshold, 0.85);
    }
}
