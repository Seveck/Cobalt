//! The single Cobalt daemon: the only writer of the canonical store. Every MCP transport
//! (stdio bridge over the local socket, streamable HTTP, legacy SSE) and the REST API go
//! through it, so writes are serialized, policies (read-only, Secret Scrubber, Token Firewall,
//! `.memoryignore`) apply uniformly and every operation produces telemetry + live events.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use cobalt_core::config_manager::ConfigManager;
use cobalt_core::enums::McpTransport;
use cobalt_core::error::Result;
use cobalt_core::events::{ConnectedClient, DaemonStatus};
use cobalt_core::firewall::TokenFirewall;
use cobalt_core::ids::{Timestamp, now};
use cobalt_core::model::MemoryChanged;
use cobalt_core::telemetry::McpActivity;
use cobalt_core::traits::{CobaltStore, TokenCounter};
use serde::Serialize;
use tokio::sync::{RwLock, RwLockReadGuard, RwLockWriteGuard, broadcast};

/// Receives live events (implemented by `src-tauri` to emit Tauri events).
pub trait EventSink: Send + Sync {
    fn mcp_activity(&self, activity: &McpActivity);
    fn memory_changed(&self, change: &MemoryChanged);
    fn read_only_changed(&self, read_only: bool);
    /// A write or read was blocked by the Token Firewall (for a discreet OS notification).
    fn firewall_blocked(&self, client_name: &str, detail: &str);
    /// An agent archived a memory (always notified: the user must be able to restore it).
    fn agent_archived(&self, client_name: &str, preview: &str, other_agents: usize);
    /// Something happened in an AI CLI (hooks). The sink re-indexes touched files.
    fn cli_activity(&self, _activity: &cobalt_core::events::CliActivity) {}
    /// A project with a root path is in use (first time per process): auto-watch it.
    fn project_active(&self, _project: &cobalt_core::model::Project) {}
    /// Pending memory proposals changed (v1.14.0).
    fn proposals_changed(&self, _pending: u64) {}
    /// Open a custom graph in the app (v1.25.0).
    fn graph_show(&self, _show: &cobalt_core::events::GraphShow) {}
    /// Cobalt finished connecting an AI that had connected itself only halfway (v1.48.0).
    fn ai_setup_completed(&self, _client_name: &str) {}
    /// An AI saved a preference because the user asked it to (v1.51.0): tell the user.
    fn preference_saved(&self, _client_name: &str, _preview: &str) {}
    /// The user's messages never contained that request: the preference went back to the
    /// proposals inbox (v1.51.0).
    fn preference_reverted(&self, _client_name: &str, _preview: &str) {}
}

/// Sink that ignores everything (tests, headless tooling).
pub struct NullSink;

impl EventSink for NullSink {
    fn mcp_activity(&self, _: &McpActivity) {}
    fn memory_changed(&self, _: &MemoryChanged) {}
    fn read_only_changed(&self, _: bool) {}
    fn firewall_blocked(&self, _: &str, _: &str) {}
    fn agent_archived(&self, _: &str, _: &str, _: usize) {}
}

/// Event broadcast to WebSocket subscribers (`/api/v1/ws`).
#[derive(Debug, Clone, Serialize)]
#[serde(tag = "event", content = "payload")]
pub enum DaemonEvent {
    #[serde(rename = "cobalt://mcp-activity")]
    McpActivity(McpActivity),
    #[serde(rename = "cobalt://memory-changed")]
    MemoryChanged(MemoryChanged),
    #[serde(rename = "cobalt://read-only-changed")]
    ReadOnlyChanged { read_only: bool },
    #[serde(rename = "cobalt://cli-activity")]
    CliActivity(cobalt_core::events::CliActivity),
}

pub struct Daemon {
    store: std::sync::RwLock<Arc<dyn CobaltStore>>,
    pub(crate) config: Arc<ConfigManager>,
    pub(crate) tokens: Arc<dyn TokenCounter>,
    pub(crate) firewall: TokenFirewall,
    pub(crate) home: PathBuf,
    pub(crate) sink: Arc<dyn EventSink>,
    events: broadcast::Sender<DaemonEvent>,
    read_only: AtomicBool,
    write_gate: RwLock<()>,
    queued_writes: AtomicU64,
    started_at: Timestamp,
    next_session: AtomicU64,
    clients: Mutex<HashMap<u64, ConnectedClient>>,
    http_port: Mutex<Option<u16>>,
    /// `(client, memory)` -> time of the last `archive_memory` dry run.
    archive_dry_runs: Mutex<HashMap<(String, cobalt_core::Id), std::time::Instant>>,
    pub(crate) sessions: Mutex<crate::capture::SessionTracker>,
    /// Feeds the hook worker, started by the first hook event (`capture.rs`).
    pub(crate) hooks: std::sync::OnceLock<tokio::sync::mpsc::Sender<crate::capture::HookJob>>,
    /// Connected AI sessions, to release the claims of those that went away (v1.52.0).
    pub(crate) live: Mutex<crate::liveness::LiveSessions>,
    seen_projects: crate::capture::SeenProjects,
    pub(crate) context_project: Mutex<Option<cobalt_core::Id>>,
    /// Saves AI-made themes (`create_theme`); set by the desktop app.
    themes: std::sync::OnceLock<Arc<dyn cobalt_core::traits::ThemeService>>,
    /// Imports files for `organize` action `import`; set by the desktop app.
    importer: std::sync::OnceLock<Arc<dyn cobalt_core::traits::FileImporter>>,
    /// When this process last announced a memory change (ms since `started_at`), so the
    /// database watcher can tell its own writes from another process's.
    last_change_announced: std::sync::Mutex<Option<std::time::Instant>>,
    /// Last MCP request or hook, so a background daemon can close itself when unused.
    last_activity: std::sync::Mutex<std::time::Instant>,
    /// Newer Cobalt found by the desktop app's update check, told to AIs (v1.45.0).
    update_notice: std::sync::Mutex<Option<cobalt_core::mcp::CobaltUpdateNotice>>,
    /// Executable AI configs must call (set by the desktop app). Unset: no automatic setup.
    launcher: std::sync::Mutex<Option<std::path::PathBuf>>,
    /// AIs already checked for a half-done setup in this process (v1.48.0).
    setup_checked: std::sync::Mutex<std::collections::HashSet<String>>,
}

impl Daemon {
    pub fn new(
        store: Arc<dyn CobaltStore>,
        config: Arc<ConfigManager>,
        tokens: Arc<dyn TokenCounter>,
        home: PathBuf,
        sink: Arc<dyn EventSink>,
    ) -> Arc<Self> {
        let settings = config.get();
        let (events, _) = broadcast::channel(256);
        Arc::new(Self {
            firewall: TokenFirewall::new(settings.firewall.clone(), tokens.clone()),
            read_only: AtomicBool::new(settings.read_only),
            store: std::sync::RwLock::new(store),
            config,
            tokens,
            home,
            sink,
            events,
            write_gate: RwLock::new(()),
            queued_writes: AtomicU64::new(0),
            started_at: now(),
            next_session: AtomicU64::new(1),
            clients: Mutex::new(HashMap::new()),
            http_port: Mutex::new(None),
            archive_dry_runs: Mutex::new(HashMap::new()),
            sessions: Mutex::new(crate::capture::SessionTracker::default()),
            hooks: std::sync::OnceLock::new(),
            live: Mutex::new(crate::liveness::LiveSessions::default()),
            seen_projects: crate::capture::SeenProjects::default(),
            context_project: Mutex::new(None),
            themes: std::sync::OnceLock::new(),
            importer: std::sync::OnceLock::new(),
            last_change_announced: std::sync::Mutex::new(None),
            last_activity: std::sync::Mutex::new(std::time::Instant::now()),
            update_notice: std::sync::Mutex::new(None),
            launcher: std::sync::Mutex::new(None),
            setup_checked: std::sync::Mutex::new(std::collections::HashSet::new()),
        })
    }

    /// Current store (cheap `Arc` clone).
    pub fn store(&self) -> Arc<dyn CobaltStore> {
        self.store.read().unwrap_or_else(|p| p.into_inner()).clone()
    }

    /// Swaps the store, e.g. once the embedding model has been installed. In-flight calls keep
    /// using the previous instance until they finish.
    pub async fn replace_store(&self, store: Arc<dyn CobaltStore>) {
        let _pause = self.pause_writes().await;
        *self.store.write().unwrap_or_else(|p| p.into_inner()) = store;
    }

    pub fn config(&self) -> &Arc<ConfigManager> {
        &self.config
    }

    pub fn subscribe(&self) -> broadcast::Receiver<DaemonEvent> {
        self.events.subscribe()
    }

    /// Re-applies settings that services cache (call after `update_settings`).
    pub fn reload_settings(&self) {
        let settings = self.config.get();
        self.firewall.update_settings(settings.firewall);
    }

    // ------------------------------------------------------------------ read-only mode

    pub fn is_read_only(&self) -> bool {
        self.read_only.load(Ordering::SeqCst)
    }

    /// Toggles Read-Only / Incognito mode, persists it and notifies every listener.
    pub async fn set_read_only(&self, read_only: bool) -> Result<bool> {
        self.config.modify(|s| s.read_only = read_only).await?;
        self.read_only.store(read_only, Ordering::SeqCst);
        self.sink.read_only_changed(read_only);
        let _ = self.events.send(DaemonEvent::ReadOnlyChanged { read_only });
        Ok(read_only)
    }

    // ------------------------------------------------------------------ permissions

    /// What the user allows this AI client to do (contract v1.15.0); default read + write.
    /// Every name the same AI reports shares its permission (contract v1.35.0).
    pub fn permission(&self, client: &str) -> cobalt_core::config::ClientPermission {
        cobalt_core::config::resolve_client_permission(
            &self.config.get().mcp.client_permissions,
            client,
        )
    }

    // ------------------------------------------------------------------ themes

    /// Installs the app's theme service (once); without it `create_theme` is unavailable.
    pub fn set_theme_service(&self, service: Arc<dyn cobalt_core::traits::ThemeService>) {
        let _ = self.themes.set(service);
    }

    pub(crate) fn theme_service(&self) -> Option<&Arc<dyn cobalt_core::traits::ThemeService>> {
        self.themes.get()
    }

    /// Installs the app's file importer (once); without it `organize` cannot import files.
    pub fn set_file_importer(&self, importer: Arc<dyn cobalt_core::traits::FileImporter>) {
        let _ = self.importer.set(importer);
    }

    pub(crate) fn file_importer(&self) -> Option<&Arc<dyn cobalt_core::traits::FileImporter>> {
        self.importer.get()
    }

    // ------------------------------------------------------------------ write queue

    /// Shared guard held by every write. Writes wait (queue) while an engine swap holds the
    /// exclusive guard.
    pub async fn write_slot(&self) -> RwLockReadGuard<'_, ()> {
        self.queued_writes.fetch_add(1, Ordering::SeqCst);
        let guard = self.write_gate.read().await;
        self.queued_writes.fetch_sub(1, Ordering::SeqCst);
        guard
    }

    /// Exclusive guard: pauses (queues) all incoming writes, e.g. during an engine swap.
    pub async fn pause_writes(&self) -> RwLockWriteGuard<'_, ()> {
        self.write_gate.write().await
    }

    pub fn queued_writes(&self) -> u64 {
        self.queued_writes.load(Ordering::SeqCst)
    }

    // ------------------------------------------------------------------ events

    pub(crate) fn emit_activity(&self, activity: McpActivity) {
        self.sink.mcp_activity(&activity);
        let _ = self.events.send(DaemonEvent::McpActivity(activity));
    }

    pub fn emit_memory_changed(&self, change: MemoryChanged) {
        *self
            .last_change_announced
            .lock()
            .unwrap_or_else(|p| p.into_inner()) = Some(std::time::Instant::now());
        self.sink.memory_changed(&change);
        let _ = self.events.send(DaemonEvent::MemoryChanged(change));
    }

    /// Time since this process last announced a memory change (`None` = never).
    pub fn since_last_change_announced(&self) -> Option<std::time::Duration> {
        self.last_change_announced
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .map(|t| t.elapsed())
    }

    pub(crate) fn emit_cli_activity(&self, activity: cobalt_core::events::CliActivity) {
        self.sink.cli_activity(&activity);
        let _ = self.events.send(DaemonEvent::CliActivity(activity));
    }

    /// Announces a project with a root path once per process (auto-watch / indexing).
    pub(crate) fn note_context_project(&self, id: cobalt_core::Id) {
        *self
            .context_project
            .lock()
            .unwrap_or_else(|p| p.into_inner()) = Some(id);
    }

    pub(crate) fn notify_project_active(&self, project: &cobalt_core::model::Project) {
        self.note_context_project(project.id);
        if project.root_path.is_none() {
            return;
        }
        let first = self
            .seen_projects
            .0
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .insert(project.id);
        if first {
            self.sink.project_active(project);
        }
    }

    pub(crate) fn emit_agent_archived(&self, client: &str, preview: &str, other_agents: usize) {
        self.sink.agent_archived(client, preview, other_agents);
    }

    pub(crate) fn record_archive_dry_run(&self, client: &str, id: cobalt_core::Id) {
        let mut runs = self
            .archive_dry_runs
            .lock()
            .unwrap_or_else(|p| p.into_inner());
        let window = std::time::Duration::from_secs(cobalt_core::mcp::ARCHIVE_CONFIRM_WINDOW_SECS);
        runs.retain(|_, t| t.elapsed() < window);
        runs.insert((client.to_owned(), id), std::time::Instant::now());
    }

    /// Consumes a recent dry run for `(client, id)`; `false` if none within the window.
    pub(crate) fn take_archive_dry_run(&self, client: &str, id: cobalt_core::Id) -> bool {
        let mut runs = self
            .archive_dry_runs
            .lock()
            .unwrap_or_else(|p| p.into_inner());
        let window = std::time::Duration::from_secs(cobalt_core::mcp::ARCHIVE_CONFIRM_WINDOW_SECS);
        runs.remove(&(client.to_owned(), id))
            .is_some_and(|t| t.elapsed() < window)
    }

    pub(crate) fn emit_firewall_blocked(&self, client: &str, detail: &str) {
        if self.config.get().firewall.notify_on_block {
            self.sink.firewall_blocked(client, detail);
        }
    }

    // ------------------------------------------------------------------ sessions & status

    pub(crate) fn register_client(&self, client_name: &str, transport: McpTransport) -> u64 {
        let id = self.next_session.fetch_add(1, Ordering::SeqCst);
        let mut clients = self.clients.lock().unwrap_or_else(|p| p.into_inner());
        clients.insert(
            id,
            ConnectedClient {
                client_name: client_name.to_owned(),
                transport,
                connected_at: now(),
            },
        );
        id
    }

    pub(crate) fn rename_client(&self, id: u64, client_name: &str) {
        let mut clients = self.clients.lock().unwrap_or_else(|p| p.into_inner());
        if let Some(c) = clients.get_mut(&id) {
            c.client_name = client_name.to_owned();
        }
    }

    pub(crate) fn unregister_client(&self, id: u64) {
        let mut clients = self.clients.lock().unwrap_or_else(|p| p.into_inner());
        clients.remove(&id);
    }

    /// Records AI activity (an MCP request or a hook).
    /// Set by the desktop app when it finds a newer, not skipped Cobalt; cleared on skip.
    /// `list_project_rules` (and so the session-start context) then asks the AI to tell the
    /// user once (v1.45.0).
    pub fn set_update_notice(&self, notice: Option<cobalt_core::mcp::CobaltUpdateNotice>) {
        *self
            .update_notice
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = notice;
    }

    /// Lets the daemon finish the setup of AIs that connect themselves (v1.48.0): their
    /// configs will call `exe`. Release builds set it; development builds only with
    /// `COBALT_DEV_AUTO_SETUP`, so a dev binary never lands in the user's AI configs.
    pub fn set_launcher_exe(&self, exe: Option<std::path::PathBuf>) {
        *self
            .launcher
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = exe;
    }

    /// First time an AI introduces itself (MCP `initialize`): if Cobalt never completed its
    /// setup and it has only the MCP entry (none of its parts on), turn on its global
    /// instructions and session hooks and tell the user (v1.48.0). Once per AI, ever, and never
    /// when some part is already on: what the user turned off stays off.
    pub(crate) fn client_introduced(self: &Arc<Self>, name: &str) {
        let Some(client) = cobalt_core::config::ai_client_for(name) else {
            return;
        };
        let key = client.as_str().to_owned();
        let Some(exe) = self
            .launcher
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone()
        else {
            return;
        };
        if !self
            .setup_checked
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .insert(key.clone())
        {
            return;
        }
        let settings = self.config.get();
        if settings.mcp.auto_setup_done.contains(&key)
            || self.permission(name) == cobalt_core::config::ClientPermission::None
        {
            return;
        }
        let daemon = self.clone();
        let display = cobalt_core::config::ai_display_name(name);
        tokio::spawn(async move {
            let done = tokio::task::spawn_blocking(move || {
                let dirs = crate::connectors::PlatformDirs::detect()?;
                if !crate::setup::only_connected(client, &dirs, &exe) {
                    return Ok(crate::setup::SetupReport::default());
                }
                crate::setup::complete_missing(client, &dirs, &exe)
            })
            .await;
            let report = match done {
                Ok(Ok(report)) => report,
                Ok(Err(err)) => {
                    tracing::warn!(%err, client = %key, "automatic AI setup failed");
                    return;
                }
                Err(_) => return,
            };
            let recorded = daemon
                .config
                .modify(|s| {
                    if !s.mcp.auto_setup_done.contains(&key) {
                        s.mcp.auto_setup_done.push(key.clone());
                    }
                })
                .await;
            if let Err(err) = recorded {
                tracing::warn!(%err, "automatic AI setup not recorded");
            }
            if report.changed() {
                daemon.sink.ai_setup_completed(&display);
            }
        });
    }

    pub(crate) fn update_notice(&self) -> Option<cobalt_core::mcp::CobaltUpdateNotice> {
        self.update_notice
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone()
    }

    pub fn touch_activity(&self) {
        *self.last_activity.lock().unwrap_or_else(|p| p.into_inner()) = std::time::Instant::now();
    }

    /// Time since the last MCP request or hook.
    pub fn idle_for(&self) -> std::time::Duration {
        self.last_activity
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .elapsed()
    }

    /// AI sessions connected through the stdio bridge (each open AI tool keeps one).
    pub fn bridge_sessions(&self) -> usize {
        self.clients
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .values()
            .filter(|c| c.transport == McpTransport::Stdio)
            .count()
    }

    pub(crate) fn set_http_port(&self, port: Option<u16>) {
        *self.http_port.lock().unwrap_or_else(|p| p.into_inner()) = port;
    }

    pub fn status(&self) -> DaemonStatus {
        let clients = self.clients.lock().unwrap_or_else(|p| p.into_inner());
        let mut list: Vec<ConnectedClient> = clients.values().cloned().collect();
        list.sort_by_key(|a| a.connected_at);
        DaemonStatus {
            running: true,
            started_at: self.started_at,
            read_only: self.is_read_only(),
            http_port: *self.http_port.lock().unwrap_or_else(|p| p.into_inner()),
            queued_writes: self.queued_writes(),
            clients: list,
        }
    }
}
