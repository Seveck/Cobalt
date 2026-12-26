//! Cobalt desktop shell (Tauri v2): hosts the single daemon (MCP + REST/WS), the system
//! tray, global shortcuts and the IPC commands of `docs/CONTRACTS.md`.
//!
//! Process modes (see `main.rs`): normal GUI, `--headless` (tray only, started by MCP
//! bridges) and `--mcp-stdio` (thin bridge, no Tauri at all).

mod commands;
mod commands_admin;
mod commands_assistant;
mod commands_graphs;
mod commands_ingest;
mod commands_memory;
mod commands_update;
mod desktop;
mod doctor;
mod state;
mod themes;

/// The path other programs should launch Cobalt with (AI connectors, hooks, autostart).
/// Inside an AppImage `current_exe` is a temporary mount that disappears when the app exits;
/// the AppImage file itself (`$APPIMAGE`) is the stable path.
pub(crate) fn launcher_exe() -> std::io::Result<std::path::PathBuf> {
    let appimage = std::env::var_os("APPIMAGE")
        .map(std::path::PathBuf::from)
        .filter(|p| cfg!(target_os = "linux") && p.is_file());
    match appimage {
        Some(path) => Ok(path),
        None => std::env::current_exe().map(without_deleted_suffix),
    }
}

/// On Linux, when the binary is replaced while Cobalt runs (a package update, a rebuild),
/// `current_exe` reads `/proc/self/exe` and gets "<path> (deleted)". The new binary sits at
/// `<path>`: use it, so Connectors does not report "needs repair" and a repair never writes
/// the broken path into the AIs' configs.
fn without_deleted_suffix(path: std::path::PathBuf) -> std::path::PathBuf {
    const SUFFIX: &str = " (deleted)";
    if !cfg!(target_os = "linux") {
        return path;
    }
    match path.to_str().and_then(|s| s.strip_suffix(SUFFIX)) {
        Some(stripped) if std::path::Path::new(stripped).is_file() => stripped.into(),
        _ => path,
    }
}

/// Whether this start may bring the AIs' global rules and session hooks up to date. Those files
/// belong to the installed Cobalt: a development build, or one running on another data folder
/// (a test), would point every AI at itself. Connecting an AI by hand still works from both.
fn updates_ai_configs(development: bool, custom_home: Option<std::ffi::OsString>) -> bool {
    !development && custom_home.is_none_or(|home| home.is_empty())
}

use std::sync::Arc;
use std::time::Duration;

use cobalt_core::events::{
    EVENT_MCP_ACTIVITY, EVENT_MEMORY_CHANGED, EVENT_READ_ONLY_CHANGED, EVENT_VAULT_STATUS,
    ReadOnlyChanged,
};
use cobalt_core::model::MemoryChanged;
use cobalt_core::paths::{COBALT_HOME_ENV, HEADLESS_FLAG};
use cobalt_core::telemetry::McpActivity;
use cobalt_mcp::EventSink;
use tauri::{AppHandle, Emitter, Manager, WindowEvent};
use tracing_subscriber::EnvFilter;

use crate::state::AppState;

/// Window labels (must match `tauri.conf.json` and `capabilities/*.json`).
pub const MAIN_WINDOW: &str = "main";
pub const QUICKNOTE_WINDOW: &str = "quicknote";

/// Forwards daemon events to the webviews, tray and OS notifications.
struct TauriSink {
    app: AppHandle,
    /// Memory changes waiting to be sent, merged per (kind, client) — see `memory_changed`.
    pending_changes: Arc<std::sync::Mutex<Vec<MemoryChanged>>>,
}

/// Window over which memory-change events are merged before reaching the UI. Indexing emits up
/// to three events per document; each one used to trigger a full graph reload.
const MEMORY_CHANGE_COALESCE: Duration = Duration::from_millis(400);

fn merge_change(pending: &mut Vec<MemoryChanged>, change: &MemoryChanged) {
    if let Some(same) = pending
        .iter_mut()
        .find(|p| p.kind == change.kind && p.source_client == change.source_client)
    {
        for id in &change.memory_ids {
            if !same.memory_ids.contains(id) {
                same.memory_ids.push(*id);
            }
        }
    } else {
        pending.push(change.clone());
    }
}

impl TauriSink {
    fn language(&self) -> cobalt_core::enums::Language {
        self.app
            .try_state::<AppState>()
            .map(|s| s.config.get().language)
            .unwrap_or(cobalt_core::enums::Language::En)
    }
}

impl EventSink for TauriSink {
    fn mcp_activity(&self, activity: &McpActivity) {
        let _ = self.app.emit(EVENT_MCP_ACTIVITY, activity);
    }

    fn memory_changed(&self, change: &MemoryChanged) {
        let first = {
            let mut pending = self
                .pending_changes
                .lock()
                .unwrap_or_else(|p| p.into_inner());
            let first = pending.is_empty();
            merge_change(&mut pending, change);
            first
        };
        if first {
            let app = self.app.clone();
            let pending = self.pending_changes.clone();
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(MEMORY_CHANGE_COALESCE).await;
                let batch = std::mem::take(&mut *pending.lock().unwrap_or_else(|p| p.into_inner()));
                for change in batch {
                    let _ = app.emit(EVENT_MEMORY_CHANGED, &change);
                }
            });
        }
    }

    fn read_only_changed(&self, read_only: bool) {
        let _ = self
            .app
            .emit(EVENT_READ_ONLY_CHANGED, ReadOnlyChanged { read_only });
        let lang = self
            .app
            .try_state::<AppState>()
            .map(|s| s.config.get().language);
        desktop::set_tray_read_only(
            &self.app,
            read_only,
            lang.unwrap_or(cobalt_core::enums::Language::En),
        );
    }

    fn agent_archived(&self, client_name: &str, preview: &str, other_agents: usize) {
        let body = if other_agents > 0 {
            format!(
                "{client_name} archivó una memoria que usan {other_agents} IA(s) más. Puedes restaurarla en Cobalt.\n«{preview}»"
            )
        } else {
            format!("{client_name} archivó una memoria. Puedes restaurarla en Cobalt.\n«{preview}»")
        };
        desktop::notify(&self.app, "Cobalt", &body);
    }

    fn ai_setup_completed(&self, client_name: &str) {
        let lang = self
            .app
            .try_state::<AppState>()
            .map(|s| s.config.get().language)
            .unwrap_or(cobalt_core::enums::Language::En);
        let body = match lang {
            cobalt_core::enums::Language::Es => format!(
                "Cobalt terminó de conectar {client_name}: activó sus instrucciones y los relevos de sesión. Se aplican la próxima vez que lo abras. Puedes cambiarlo en Conectores."
            ),
            cobalt_core::enums::Language::En => format!(
                "Cobalt finished connecting {client_name}: its instructions and session handoffs are on. They apply the next time you open it. You can change this in Connectors."
            ),
        };
        desktop::notify(&self.app, "Cobalt", &body);
    }

    fn preference_saved(&self, client_name: &str, preview: &str) {
        let body = match self.language() {
            cobalt_core::enums::Language::Es => format!(
                "{client_name} guardó una preferencia que le pediste. Desde ahora la siguen todas tus IA.\n«{preview}»\nSi no la pediste, deshazla en Cobalt: Propuestas → Aceptadas."
            ),
            cobalt_core::enums::Language::En => format!(
                "{client_name} saved a preference you asked for. All your AIs follow it from now on.\n«{preview}»\nIf you did not ask for it, undo it in Cobalt: Proposals → Accepted."
            ),
        };
        desktop::notify(&self.app, "Cobalt", &body);
    }

    fn preference_reverted(&self, client_name: &str, preview: &str) {
        let body = match self.language() {
            cobalt_core::enums::Language::Es => format!(
                "{client_name} guardó una preferencia, pero tus mensajes no contenían ese pedido. La pasé a Propuestas para que la revises.\n«{preview}»"
            ),
            cobalt_core::enums::Language::En => format!(
                "{client_name} saved a preference, but your messages did not contain that request. It is back in Proposals for you to review.\n«{preview}»"
            ),
        };
        desktop::notify(&self.app, "Cobalt", &body);
    }

    fn cli_activity(&self, activity: &cobalt_core::events::CliActivity) {
        let _ = self
            .app
            .emit(cobalt_core::events::EVENT_CLI_ACTIVITY, activity);
        if activity.files.is_empty() {
            return;
        }
        // Files touched by an AI CLI are re-indexed right away (even if the AI never called us).
        let app = self.app.clone();
        let files = activity.files.clone();
        let project_id = activity.project_id;
        tauri::async_runtime::spawn(async move {
            let state = app.state::<AppState>();
            if let Err(err) = commands_ingest::reindex_files(&app, &state, files, project_id).await
            {
                tracing::debug!(%err, "re-index after CLI activity skipped");
            }
        });
    }

    fn graph_show(&self, show: &cobalt_core::events::GraphShow) {
        let _ = self.app.emit(cobalt_core::events::EVENT_GRAPH_SHOW, show);
    }

    fn proposals_changed(&self, pending: u64) {
        let _ = self.app.emit(
            cobalt_core::events::EVENT_PROPOSALS_CHANGED,
            cobalt_core::events::ProposalsChanged { pending },
        );
    }

    fn project_active(&self, project: &cobalt_core::model::Project) {
        let app = self.app.clone();
        let project = project.clone();
        tauri::async_runtime::spawn(async move {
            let state = app.state::<AppState>();
            if let Err(err) = commands_ingest::auto_watch_project(&app, &state, &project).await {
                tracing::debug!(%err, "auto-watch skipped");
            }
        });
    }

    fn firewall_blocked(&self, client_name: &str, detail: &str) {
        desktop::notify(
            &self.app,
            "Cobalt · Token Firewall",
            &format!("{client_name}: {detail}"),
        );
    }
}

/// Toggles Read-Only mode (tray menu and global shortcut).
pub fn toggle_read_only(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let state = app.state::<AppState>();
        let next = !state.daemon.is_read_only();
        if let Err(err) = state.daemon.set_read_only(next).await {
            tracing::warn!(%err, "could not toggle read-only mode");
        }
    });
}

pub fn run() {
    let _ = tracing_subscriber::fmt()
        .with_env_filter(
            EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| EnvFilter::new("info,wgpu_hal=off,wgpu_core=warn,naga=warn")),
        )
        .try_init();

    let headless = std::env::args().any(|a| a == HEADLESS_FLAG);
    tracing::info!(headless, "startup: launching");
    // Uninstalled from the app: an AI that was left open must not bring Cobalt back. Opening the
    // app on purpose (reinstalled or not) clears the mark.
    if let Ok(home) = cobalt_core::paths::cobalt_home()
        && cobalt_core::paths::uninstalled(&home)
    {
        if headless {
            tracing::warn!(
                "startup: Cobalt was uninstalled from the app; not starting in the background"
            );
            return;
        }
        let _ = std::fs::remove_file(cobalt_core::paths::uninstalled_marker(&home));
    }

    let builder = tauri::Builder::default()
        // Must be first: a second launch focuses the running instance instead.
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            if !argv.iter().any(|a| a == HEADLESS_FLAG) {
                desktop::show_main(app);
            }
        }))
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, shortcut, event| {
                    desktop::on_shortcut(app, shortcut, event.state())
                })
                .build(),
        )
        .manage(desktop::ShortcutBindings::default());

    let result = builder
        .setup(move |app| {
            let handle = app.handle().clone();
            let sink = Arc::new(TauriSink {
                app: handle.clone(),
                pending_changes: Arc::default(),
            });
            let progress_app = handle.clone();
            let ingest_progress: cobalt_core::traits::ProgressSink<
                cobalt_core::transfer::IngestProgress,
            > = Arc::new(move |p| {
                touch_ingest();
                let _ = progress_app.emit(cobalt_core::events::EVENT_INGEST_PROGRESS, &p);
            });
            // With a window, open it first and start retrieval right after (it may take seconds:
            // the file watcher registers every watched folder). A background daemon serves AIs
            // whose first request is usually a search, so it waits for retrieval.
            // Development builds can simulate a slow start (a first run on Windows with an
            // antivirus scanning) to test that the interface waits for it.
            #[cfg(debug_assertions)]
            if let Some(secs) = std::env::var("COBALT_DEV_SLOW_START")
                .ok()
                .and_then(|v| v.parse::<u64>().ok())
            {
                std::thread::sleep(std::time::Duration::from_secs(secs));
            }
            let state =
                tauri::async_runtime::block_on(AppState::init(sink, ingest_progress, !headless))
                    .map_err(|e| format!("failed to initialize Cobalt: {e}"))?;
            let settings = state.config.get();
            state
                .daemon
                .set_theme_service(Arc::new(commands_admin::AppThemeService {
                    app: handle.clone(),
                }));
            state
                .daemon
                .set_file_importer(Arc::new(commands_ingest::AppFileImporter {
                    app: handle.clone(),
                }));
            if let Err(err) = tauri::async_runtime::block_on(state.start_servers()) {
                tracing::error!(%err, "daemon servers not started");
            }
            // Hook events received while Cobalt was closed.
            let daemon = state.daemon.clone();
            tauri::async_runtime::spawn(async move { daemon.replay_hook_queue().await });
            app.manage(state);
            // The windows are created only now, with the state ready. Tauri creates configured
            // windows before this setup runs, and on Windows WebView2 runs the page in parallel:
            // its first commands failed with "state not managed" while the database opened.
            let windows: Vec<_> = app
                .config()
                .app
                .windows
                .iter()
                .filter(|w| [MAIN_WINDOW, QUICKNOTE_WINDOW].contains(&w.label.as_str()))
                .cloned()
                .collect();
            for window in &windows {
                tauri::WebviewWindowBuilder::from_config(&handle, window)?.build()?;
            }
            desktop::setup_tray(&handle, &settings)?;
            desktop::register_shortcuts(&handle, &settings);
            spawn_vault_auto_lock(handle.clone());
            spawn_snapshot_retention(handle.clone());
            spawn_database_watcher(handle.clone());
            spawn_background_start_sync(handle.clone());
            if updates_ai_configs(cfg!(debug_assertions), std::env::var_os(COBALT_HOME_ENV))
                && let Ok(dirs) = cobalt_mcp::connectors::PlatformDirs::detect()
            {
                let refreshed = cobalt_mcp::capture_install::refresh_global_rules(&dirs);
                if refreshed > 0 {
                    tracing::info!(refreshed, "global AI rules updated");
                }
                if let Ok(exe) = launcher_exe() {
                    let hooks = cobalt_mcp::capture_install::refresh_session_hooks(&dirs, &exe);
                    if hooks > 0 {
                        tracing::info!(hooks, "AI session hooks updated");
                    }
                }
            }
            if headless {
                spawn_idle_exit(handle.clone());
                // An AI started Cobalt: still look for updates, so the AI and a notification
                // can tell the user (v1.45.0).
                commands_update::spawn_startup_check(handle.clone());
            }
            if !headless {
                tracing::info!("startup: showing the window");
                desktop::show_main(&handle);
                let engine_app = handle.clone();
                tauri::async_runtime::spawn(async move {
                    engine_app
                        .state::<AppState>()
                        .activate_engine_or_warn()
                        .await;
                });
                commands_update::spawn_startup_check(handle.clone());
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            // Closing the main window keeps the daemon alive in the tray.
            if let WindowEvent::CloseRequested { api, .. } = event
                && (window.label() == MAIN_WINDOW || window.label() == QUICKNOTE_WINDOW)
            {
                api.prevent_close();
                let _ = window.hide();
            }
        })
        .invoke_handler(tauri::generate_handler![
            commands::app_info,
            commands_assistant::list_providers,
            commands_assistant::save_provider,
            commands_assistant::delete_provider,
            commands_assistant::set_provider_key,
            commands_assistant::test_provider,
            commands_assistant::list_provider_models,
            commands_assistant::assistant_send,
            commands_assistant::assistant_cancel,
            commands_assistant::assistant_list_conversations,
            commands_assistant::assistant_get_conversation,
            commands_assistant::assistant_delete_conversation,
            commands_assistant::assistant_rename_conversation,
            commands_assistant::assistant_confirm_action,
            commands_assistant::assistant_reject_action,
            commands_assistant::assistant_undo_action,
            commands_assistant::assistant_list_groups,
            commands::get_system_user_name,
            commands::get_hardware_profile,
            commands::get_settings,
            commands::update_settings,
            commands::list_embedding_models,
            commands::install_engine,
            commands::cancel_download,
            commands::get_engine_status,
            commands::get_ocr_status,
            commands::install_ocr,
            commands::list_ocr_models,
            commands::remove_ocr,
            commands::vault_status,
            commands::vault_setup,
            commands::vault_unlock,
            commands::vault_lock,
            commands_memory::get_graph,
            commands_memory::get_memory,
            commands_memory::get_memory_history,
            commands_memory::save_memory,
            commands_memory::update_memory,
            commands_memory::patch_memory,
            commands_memory::delete_memory,
            commands_memory::set_memory_encrypted,
            commands_memory::reveal_memory,
            commands_memory::search_memories,
            commands_memory::list_branches,
            commands_memory::create_branch,
            commands_memory::switch_branch,
            commands_memory::merge_branch,
            commands_memory::discard_branch,
            commands_memory::list_snapshots,
            commands_memory::create_snapshot,
            commands_memory::restore_snapshot,
            commands_memory::delete_snapshot,
            commands_memory::find_duplicates,
            commands_memory::merge_duplicates,
            commands_memory::find_conflicts,
            commands_memory::move_to_project,
            commands_memory::archive_memories,
            commands_memory::restore_memories,
            commands_memory::get_read_only,
            commands_memory::set_read_only,
            commands_memory::get_daemon_status,
            commands_memory::replay_activity,
            commands_memory::get_source_document,
            commands_memory::verify_source_document,
            commands_memory::get_archive_impact,
            commands_memory::get_deletion_impact,
            commands_admin::list_projects,
            commands_admin::create_project,
            commands_admin::delete_project,
            commands_admin::update_project,
            commands_admin::list_library,
            commands_admin::relink_source_document,
            commands_admin::set_watched,
            commands_admin::get_telemetry_summary,
            commands_admin::get_usage_stats,
            commands_admin::get_coordination,
            commands_admin::force_release_claim,
            commands_admin::save_custom_theme,
            commands_admin::export_theme,
            commands_memory::list_proposals,
            commands_memory::propose_from_text,
            commands_graphs::resolve_graph,
            commands_graphs::resolve_graph_packed,
            commands_graphs::list_saved_graphs,
            commands_graphs::save_graph,
            commands_graphs::delete_saved_graph,
            commands_graphs::export_saved_graph,
            commands_graphs::import_saved_graph,
            commands_admin::list_memory_sources,
            commands_admin::delete_memory_source,
            commands_update::check_for_update,
            commands_update::pending_update,
            commands_update::install_update,
            commands_update::restart_app,
            commands_update::dismiss_update,
            commands_update::open_update_page,
            commands_memory::accept_proposal,
            commands_memory::reject_proposal,
            commands_memory::undo_proposal,
            commands_admin::query_telemetry,
            commands_admin::list_connectors,
            commands_admin::toggle_connector,
            commands_admin::list_capture_integrations,
            commands_admin::toggle_capture_integration,
            commands_admin::run_doctor,
            commands_admin::doctor_fix,
            commands_admin::get_context_cost,
            commands_admin::get_mcp_tool_docs,
            commands_admin::get_mcp_http_token,
            commands_memory::get_vector_map,
            commands_admin::search_theme_registry,
            commands_admin::install_theme,
            commands_admin::install_theme_file,
            commands_admin::uninstall_theme,
            commands_admin::list_installed_themes,
            commands_admin::get_theme_manifest,
            commands_admin::swap_engine,
            commands_admin::remove_engine_artifacts,
            commands_admin::get_storage_usage,
            commands_admin::build_web_context,
            commands_admin::submit_quick_note,
            commands_admin::plan_uninstall,
            commands_admin::run_uninstall,
            commands_admin::quit_app,
            commands_admin::open_app_uninstaller,
            commands_ingest::ingest_paths,
            commands_ingest::cancel_ingest,
            commands_ingest::rechunk_documents,
            commands_ingest::set_project_watched,
            commands_ingest::import_past_life,
            commands_ingest::promote_file_to_reusable,
            commands_ingest::export_capsule,
            commands_ingest::import_capsule,
            commands_ingest::export_backup,
            commands_ingest::import_backup,
        ])
        .run(tauri::generate_context!());

    if let Err(err) = result {
        tracing::error!(error = %err, "cobalt failed to start");
        eprintln!("cobalt failed to start: {err}");
        std::process::exit(1);
    }
}

/// Locks the vault after inactivity and notifies the UI.
/// A background (`--headless`) Cobalt closes itself after this long without AI activity.
const IDLE_EXIT_AFTER: Duration = Duration::from_secs(15 * 60);
/// …and only when no indexing job reported progress for this long.
const INGEST_QUIET_FOR: Duration = Duration::from_secs(2 * 60);

/// Development builds can shorten the idle exit with `COBALT_DEV_IDLE_EXIT_SECS` (tests).
fn idle_exit_after() -> Duration {
    #[cfg(debug_assertions)]
    if let Some(secs) = std::env::var("COBALT_DEV_IDLE_EXIT_SECS")
        .ok()
        .and_then(|v| v.parse::<u64>().ok())
    {
        return Duration::from_secs(secs);
    }
    IDLE_EXIT_AFTER
}

static LAST_INGEST: std::sync::Mutex<Option<std::time::Instant>> = std::sync::Mutex::new(None);

/// Marks indexing as active: a background Cobalt never closes itself in the middle of a job.
/// Every progress sink calls it (the automatic indexing of a project folder too).
pub(crate) fn touch_ingest() {
    *LAST_INGEST.lock().unwrap_or_else(|p| p.into_inner()) = Some(std::time::Instant::now());
}

fn ingest_quiet() -> bool {
    LAST_INGEST
        .lock()
        .unwrap_or_else(|p| p.into_inner())
        .is_none_or(|t| t.elapsed() >= INGEST_QUIET_FOR)
}

/// A Cobalt that an AI started in the background closes itself once nobody uses it: no window
/// open, no AI session connected, no request or hook for 15 minutes and no indexing running.
/// The next AI that needs the memory starts it again (unless the user turned that off).
fn spawn_idle_exit(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let mut tick = tokio::time::interval(Duration::from_secs(60).min(idle_exit_after()));
        loop {
            tick.tick().await;
            let window_open = [MAIN_WINDOW, QUICKNOTE_WINDOW].iter().any(|label| {
                app.get_webview_window(label)
                    .and_then(|w| w.is_visible().ok())
                    .unwrap_or(false)
            });
            let state = app.state::<AppState>();
            if !window_open
                && state.daemon.bridge_sessions() == 0
                && state.daemon.idle_for() >= idle_exit_after()
                && ingest_quiet()
            {
                tracing::info!("background Cobalt unused for 15 minutes; closing");
                app.exit(0);
                return;
            }
        }
    });
}

/// Mirrors `mcp.allow_background_start` into the marker file the stdio bridge reads.
fn spawn_background_start_sync(app: AppHandle) {
    let state = app.state::<AppState>();
    let home = state.home.clone();
    let mut settings = state.config.subscribe();
    tauri::async_runtime::spawn(async move {
        loop {
            let allowed = settings.borrow_and_update().mcp.allow_background_start;
            if let Err(err) = cobalt_mcp::socket::sync_background_start_marker(&home, allowed) {
                tracing::warn!(%err, "background start marker");
            }
            if settings.changed().await.is_err() {
                return;
            }
        }
    });
}

fn spawn_vault_auto_lock(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let mut tick = tokio::time::interval(Duration::from_secs(30));
        loop {
            tick.tick().await;
            let state = app.state::<AppState>();
            if state.vault.tick() {
                match commands::vault_status_of(&state).await {
                    Ok(status) => {
                        let _ = app.emit(EVENT_VAULT_STATUS, &status);
                    }
                    Err(err) => tracing::warn!(%err, "vault status after auto-lock"),
                }
            }
        }
    });
}

/// Detects writes to the canonical database that did not announce themselves (bulk imports in
/// progress, restores, external tools) and asks the UI to refresh, so the brain always reflects
/// the real state within ~2 s. Writes made through the daemon already emit precise events.
/// Restore points kept: the newest [`SNAPSHOTS_KEEP`] always; older ones only while younger
/// than [`SNAPSHOTS_MAX_AGE_DAYS`]. Each snapshot is a compressed full database copy.
const SNAPSHOTS_KEEP: usize = 10;
const SNAPSHOTS_MAX_AGE_DAYS: i64 = 30;

fn spawn_snapshot_retention(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let state = app.state::<AppState>();
        // v1.38.0: restore points saved before compression are compressed once (≈ 70 % less).
        match state.assistant_store().compress_legacy_snapshots().await {
            Ok(0) => {}
            Ok(saved) => tracing::info!(saved, "restore points compressed"),
            Err(err) => tracing::warn!(%err, "restore points not compressed"),
        }
        let store = state.store();
        let Ok(mut snapshots) = store.list_snapshots().await else {
            return;
        };
        snapshots.sort_by_key(|s| std::cmp::Reverse(s.created_at));
        let cutoff = cobalt_core::ids::now() - chrono::TimeDelta::days(SNAPSHOTS_MAX_AGE_DAYS);
        for old in snapshots
            .into_iter()
            .skip(SNAPSHOTS_KEEP)
            .filter(|s| s.created_at < cutoff)
        {
            if let Err(err) = store.delete_snapshot(old.id).await {
                tracing::warn!(%err, id = %old.id, "old snapshot not pruned");
            }
        }
    });
}

/// Latest graph cursor and whether nodes or edges changed after `since` (first call: `false`).
async fn graph_cursor(
    app: &AppHandle,
    since: Option<cobalt_core::ids::Timestamp>,
) -> Option<(cobalt_core::ids::Timestamp, bool)> {
    let store = app.state::<AppState>().store();
    let query = cobalt_core::model::GraphQuery {
        since: Some(since.unwrap_or_else(cobalt_core::ids::now)),
        ..Default::default()
    };
    match store.graph(query).await {
        Ok(delta) => Some((
            delta.as_of,
            since.is_some()
                && !(delta.nodes.is_empty()
                    && delta.edges.is_empty()
                    && delta.removed_ids.is_empty()),
        )),
        Err(err) => {
            tracing::debug!(%err, "graph cursor unavailable");
            None
        }
    }
}

fn spawn_database_watcher(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let home = app.state::<AppState>().home.clone();
        let files = [
            home.join(cobalt_core::paths::DATABASE_FILE),
            home.join(format!("{}-wal", cobalt_core::paths::DATABASE_FILE)),
        ];
        let stamp = |files: &[std::path::PathBuf]| -> Vec<Option<(std::time::SystemTime, u64)>> {
            files
                .iter()
                .map(|f| {
                    std::fs::metadata(f)
                        .ok()
                        .and_then(|m| Some((m.modified().ok()?, m.len())))
                })
                .collect()
        };
        let mut last = stamp(&files);
        // Graph cursor: a file change only matters when memories or edges changed. Telemetry,
        // usage counters and WAL checkpoints also touch the files and must not reload the graph.
        let mut cursor = graph_cursor(&app, None).await.map(|(at, _)| at);
        let mut tick = tokio::time::interval(Duration::from_secs(2));
        loop {
            tick.tick().await;
            let now = stamp(&files);
            if now == last {
                continue;
            }
            last = now;
            let Some((at, changed)) = graph_cursor(&app, cursor).await else {
                continue;
            };
            cursor = Some(at);
            let state = app.state::<AppState>();
            // Our own writes are already announced (with their ids): only another process
            // writing memories needs this generic refresh.
            if !changed
                || state
                    .daemon
                    .since_last_change_announced()
                    .is_some_and(|d| d < Duration::from_secs(6))
            {
                continue;
            }
            state.daemon.emit_memory_changed(MemoryChanged {
                kind: cobalt_core::enums::MemoryChangeKind::Updated,
                memory_ids: Vec::new(),
                source_client: None,
            });
        }
    });
}

/// `cobalt --hook <source>`: forwards one client hook event to the daemon (or queues it).
/// Always exits 0 so a hook can never break the user's CLI.
pub fn run_hook(source: &str, last_arg: Option<String>) -> i32 {
    let result = (|| -> cobalt_core::Result<()> {
        let home = cobalt_core::paths::cobalt_home()?;
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()?;
        rt.block_on(cobalt_mcp::capture::run_hook(&home, source, last_arg))
    })();
    if let Err(err) = result {
        eprintln!("cobalt --hook: {err}");
    }
    0
}

/// What `cobalt --help` prints (v1.48.0). Plain text for people and for AIs setting Cobalt up.
pub fn help_text() -> String {
    let names = cobalt_core::enums::AiClient::ALL
        .iter()
        .map(|c| c.as_str().replace('_', "-"))
        .collect::<Vec<_>>()
        .join(", ");
    format!(
        "Cobalt {version}: a local memory shared by your AIs.\n\n\
         Usage:\n  cobalt                   open the app\n  \
         cobalt --connect <ai>    connect an AI in one step: its MCP entry plus, when it supports\n                           \
         them, Cobalt's instructions and session hooks (restart the AI afterwards)\n  \
         cobalt --headless        run in the background (tray only)\n  \
         cobalt --remove-integrations\n                           \
         remove Cobalt from every AI (connections, instructions, hooks), keeping your memories;\n                           \
         run it before deleting the program by hand\n  \
         cobalt --mcp-stdio       MCP server over stdio (what AI configs call)\n  \
         cobalt --version         print the version\n\n\
         AIs for --connect: {names}\n",
        version = env!("CARGO_PKG_VERSION"),
    )
}

/// `cobalt --remove-integrations` (v1.49.0): what the Windows uninstaller runs before it deletes
/// the program, never on updates. Removes Cobalt from every AI (MCP entries, global instructions,
/// session and git hooks), autostart and the launcher, and leaves the uninstalled marker so an AI
/// left open cannot start it again. Memories stay on disk.
pub fn run_remove_integrations() -> i32 {
    use cobalt_core::traits::ProjectRepository;
    let result = (|| -> cobalt_core::Result<cobalt_mcp::uninstall::UninstallReport> {
        let home = cobalt_core::paths::cobalt_home()?;
        let db = home.join(cobalt_core::paths::DATABASE_FILE);
        // Projects with a folder, for their git hooks. Never create a database here, and a
        // locked or damaged one must not stop the rest from being removed.
        let repos = if db.is_file() {
            let found: cobalt_core::Result<Vec<(cobalt_core::Id, std::path::PathBuf)>> =
                tauri::async_runtime::block_on(async {
                    let store = cobalt_store::SqliteStore::open_at(db).await?;
                    Ok(store
                        .list_projects(true)
                        .await?
                        .into_iter()
                        .filter_map(|p| {
                            p.project
                                .root_path
                                .map(|r| (p.project.id, std::path::PathBuf::from(r)))
                        })
                        .collect())
                });
            found.unwrap_or_default()
        } else {
            Vec::new()
        };
        let plan = cobalt_mcp::uninstall::plan(
            &cobalt_mcp::connectors::PlatformDirs::detect()?,
            &launcher_exe()?,
            &home,
            &repos,
        );
        Ok(cobalt_mcp::uninstall::execute(&plan, true))
    })();
    match result {
        Ok(report) => {
            for row in &report.items {
                println!("{:?}: {:?}", row.item.kind, row.outcome);
            }
            0
        }
        Err(err) => {
            eprintln!("cobalt --remove-integrations: {err}");
            1
        }
    }
}

/// `cobalt --connect <ai>` (v1.48.0): the MCP entry, global instructions and session hooks of
/// one AI in one step, the same as the switch in Connectors. Prints what it did.
pub fn run_connect(name: Option<&str>) -> i32 {
    let Some(client) = name.and_then(cobalt_core::config::ai_client_for) else {
        eprintln!(
            "cobalt --connect: unknown AI {:?}.\n\n{}",
            name.unwrap_or_default(),
            help_text()
        );
        return 2;
    };
    let result = (|| -> cobalt_core::Result<cobalt_mcp::setup::SetupReport> {
        let dirs = cobalt_mcp::connectors::PlatformDirs::detect()?;
        cobalt_mcp::setup::connect_fully(client, &dirs, &launcher_exe()?)
    })();
    let display = cobalt_core::config::ai_display_name(client.as_str());
    match result {
        Ok(report) => {
            if !report.changed() {
                println!("{display} was already fully connected to Cobalt. Nothing changed.");
                return 0;
            }
            println!("{display} is now connected to Cobalt:");
            if report.connected {
                println!("- MCP server entry added");
            }
            for part in &report.enabled {
                println!(
                    "- {}",
                    match part {
                        cobalt_core::enums::CaptureIntegration::GlobalInstructions =>
                            "global instructions added (how to use Cobalt's memory)",
                        cobalt_core::enums::CaptureIntegration::SessionHooks =>
                            "session hooks added (rules and the latest handoff at session start, live activity)",
                        cobalt_core::enums::CaptureIntegration::GitHooks => "git hooks added",
                    }
                );
            }
            println!(
                "Restart {display} so it loads Cobalt. Change this any time in Cobalt > Connectors."
            );
            0
        }
        Err(err) => {
            eprintln!("cobalt --connect: {err}");
            1
        }
    }
}

/// `cobalt --mcp-stdio`: stdio <-> daemon bridge (no GUI, nothing written to stdout but MCP).
pub fn run_mcp_stdio_bridge() -> i32 {
    let _ = tracing_subscriber::fmt()
        .with_writer(std::io::stderr)
        .with_env_filter(
            EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("warn")),
        )
        .try_init();
    let result = (|| -> cobalt_core::Result<()> {
        let home = cobalt_core::paths::cobalt_home()?;
        let exe = launcher_exe()?;
        let rt = tokio::runtime::Builder::new_multi_thread()
            .enable_all()
            .build()?;
        rt.block_on(cobalt_mcp::socket::run_stdio_bridge(&home, &exe))
    })();
    match result {
        Ok(()) => 0,
        Err(err) => {
            eprintln!("cobalt --mcp-stdio: {err}");
            1
        }
    }
}

#[cfg(test)]
mod launcher_tests {
    use super::{updates_ai_configs, without_deleted_suffix};

    #[test]
    fn only_the_installed_cobalt_updates_the_ai_configs() {
        assert!(updates_ai_configs(false, None));
        assert!(updates_ai_configs(false, Some("".into())));
        assert!(!updates_ai_configs(true, None), "development build");
        assert!(!updates_ai_configs(false, Some("/tmp/test-home".into())));
    }

    #[test]
    fn a_replaced_binary_resolves_to_its_new_file() {
        let dir = tempfile::tempdir().unwrap();
        let exe = dir.path().join("cobalt");
        std::fs::write(&exe, b"").unwrap();
        let deleted = std::path::PathBuf::from(format!("{} (deleted)", exe.display()));
        let expected = if cfg!(target_os = "linux") {
            exe.clone()
        } else {
            deleted.clone()
        };
        assert_eq!(without_deleted_suffix(deleted), expected);
        assert_eq!(without_deleted_suffix(exe.clone()), exe);
        let gone = dir.path().join("gone (deleted)");
        assert_eq!(without_deleted_suffix(gone.clone()), gone);
    }
}
