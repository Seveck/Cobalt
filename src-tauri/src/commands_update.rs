//! Update check (contract v1.26.0): on startup (if enabled) and from Ajustes, ask the public
//! GitHub release page for the latest version. Only a version number is fetched; the request
//! carries a generic client name and no user data.
//!
//! One-click update (v1.31.0): `install_update` uses the Tauri updater, which reads `latest.json`
//! from the latest release, verifies the package's minisign signature against the public key in
//! `tauri.conf.json` and installs it. `.deb`/`.rpm` installs and dev builds only open the page.
//!
//! Background runs (v1.45.0): the check also runs when an AI started Cobalt in the background.
//! A newer, not skipped version is kept for this run (`pending_update`, shown when the window
//! mounts), told to AIs through `list_project_rules`, and announced once per version with a
//! system notification when the window is not on screen.

use std::sync::Mutex;
use std::time::Duration;

use cobalt_core::CobaltError;
use cobalt_core::events::{
    EVENT_UPDATE_AVAILABLE, EVENT_UPDATE_PROGRESS, UpdateInfo, UpdateInstallMode, UpdatePhase,
    UpdateProgress,
};
use serde::Deserialize;
use tauri::{AppHandle, Emitter, Manager, State};

use crate::state::AppState;

type CmdResult<T> = Result<T, CobaltError>;

const LATEST_RELEASE_API: &str = "https://api.github.com/repos/Seveck/Cobalt/releases/latest";
const RELEASES_PAGE: &str = "https://github.com/Seveck/Cobalt/releases";
/// Short pause so the check never competes with the first paint; the request itself runs in the
/// background and does not slow startup.
const STARTUP_DELAY: Duration = Duration::from_secs(2);
/// Later checks while Cobalt keeps running.
const RECHECK_INTERVAL: Duration = Duration::from_secs(6 * 60 * 60);

/// Newer, not skipped version found by this run's automatic check.
static PENDING: Mutex<Option<UpdateInfo>> = Mutex::new(None);

fn set_pending(info: Option<UpdateInfo>) {
    *PENDING
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner) = info;
}
const NOTES_MAX_CHARS: usize = 1_200;

#[derive(Deserialize)]
struct Release {
    tag_name: String,
    html_url: Option<String>,
    body: Option<String>,
    published_at: Option<String>,
    #[serde(default)]
    draft: bool,
    #[serde(default)]
    prerelease: bool,
}

/// `1.2.10` > `1.2.9`; a leading `v` and any `-suffix` are ignored.
fn version_parts(v: &str) -> Vec<u64> {
    v.trim()
        .trim_start_matches(['v', 'V'])
        .split(['-', '+'])
        .next()
        .unwrap_or_default()
        .split('.')
        .map(|p| p.parse::<u64>().unwrap_or(0))
        .collect()
}

fn is_newer(latest: &str, current: &str) -> bool {
    let (a, b) = (version_parts(latest), version_parts(current));
    let n = a.len().max(b.len());
    for i in 0..n {
        let (x, y) = (
            a.get(i).copied().unwrap_or(0),
            b.get(i).copied().unwrap_or(0),
        );
        if x != y {
            return x > y;
        }
    }
    false
}

/// Version this build reports. Development builds can pretend to be older with
/// `COBALT_DEV_PRETEND_VERSION` to test the update notices end to end; release builds ignore it.
fn current_version() -> String {
    #[cfg(debug_assertions)]
    if let Ok(v) = std::env::var("COBALT_DEV_PRETEND_VERSION")
        && !v.trim().is_empty()
    {
        return v.trim().to_owned();
    }
    env!("CARGO_PKG_VERSION").to_owned()
}

/// Where the latest release is read. Development builds can point it at a local test server
/// with `COBALT_DEV_UPDATE_API` (end-to-end tests); release builds always ask GitHub.
fn latest_release_api() -> String {
    #[cfg(debug_assertions)]
    if let Ok(url) = std::env::var("COBALT_DEV_UPDATE_API")
        && !url.trim().is_empty()
    {
        return url.trim().to_owned();
    }
    LATEST_RELEASE_API.to_owned()
}

async fn fetch_update() -> CmdResult<UpdateInfo> {
    let current = current_version();
    let api = latest_release_api();
    let mut client = reqwest::Client::builder()
        .timeout(Duration::from_secs(8))
        .user_agent("Cobalt-Desktop");
    if api != LATEST_RELEASE_API {
        client = client.no_proxy();
    }
    let client = client
        .build()
        .map_err(|e| CobaltError::Internal(e.to_string()))?;
    let response = client
        .get(&api)
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
        .map_err(|_| {
            CobaltError::Download("could not reach the update server (offline?)".into())
        })?;
    if response.status() == reqwest::StatusCode::NOT_FOUND {
        // Nothing published yet.
        return Ok(UpdateInfo {
            current,
            latest: None,
            newer: false,
            url: None,
            notes: None,
            published_at: None,
            install_mode: install_mode(),
        });
    }
    if !response.status().is_success() {
        return Err(CobaltError::Download(format!(
            "the update server answered {}",
            response.status().as_u16()
        )));
    }
    let release: Release = response
        .json()
        .await
        .map_err(|_| CobaltError::Download("unexpected answer from the update server".into()))?;
    if release.draft || release.prerelease {
        return Ok(UpdateInfo {
            current,
            latest: None,
            newer: false,
            url: None,
            notes: None,
            published_at: None,
            install_mode: install_mode(),
        });
    }
    let latest = release
        .tag_name
        .trim()
        .trim_start_matches(['v', 'V'])
        .to_owned();
    let notes = release.body.map(|b| {
        let b = b.trim();
        if b.chars().count() > NOTES_MAX_CHARS {
            format!("{}…", b.chars().take(NOTES_MAX_CHARS).collect::<String>())
        } else {
            b.to_owned()
        }
    });
    Ok(UpdateInfo {
        newer: is_newer(&latest, &current),
        current,
        latest: Some(latest),
        url: Some(release.html_url.unwrap_or_else(|| RELEASES_PAGE.to_owned())),
        notes,
        published_at: release.published_at,
        install_mode: install_mode(),
    })
}

/// Windows installers, macOS and the AppImage can replace themselves; files owned by the system
/// package manager (`.deb`/`.rpm`) and development builds cannot.
fn install_mode() -> UpdateInstallMode {
    if cfg!(debug_assertions) {
        return UpdateInstallMode::DownloadPage;
    }
    if cfg!(target_os = "linux") && std::env::var_os("APPIMAGE").is_none() {
        return UpdateInstallMode::DownloadPage;
    }
    UpdateInstallMode::InApp
}

/// Progress events at most every ~1 % (or 512 KiB when the size is unknown).
struct ProgressThrottle {
    downloaded: u64,
    last_sent: u64,
}

impl ProgressThrottle {
    fn advance(&mut self, chunk: usize, total: Option<u64>) -> Option<UpdateProgress> {
        self.downloaded += chunk as u64;
        let step = total.map_or(512 * 1024, |t| (t / 100).max(64 * 1024));
        if self.downloaded - self.last_sent < step && Some(self.downloaded) != total {
            return None;
        }
        self.last_sent = self.downloaded;
        Some(UpdateProgress {
            phase: UpdatePhase::Downloading,
            downloaded: self.downloaded,
            total,
        })
    }
}

/// "Actualizar": download, verify and install the signed update (v1.31.0).
#[tauri::command]
pub async fn install_update(app: AppHandle) -> CmdResult<()> {
    use tauri_plugin_updater::UpdaterExt;
    if install_mode() != UpdateInstallMode::InApp {
        return Err(CobaltError::InvalidInput(
            "this installation is updated by downloading the new package".into(),
        ));
    }
    let updater = app
        .updater()
        .map_err(|e| CobaltError::Internal(format!("updater unavailable: {e}")))?;
    let update = updater
        .check()
        .await
        .map_err(|e| CobaltError::Download(format!("could not check for the update: {e}")))?
        .ok_or_else(|| CobaltError::Conflict("Cobalt is already up to date".into()))?;
    let mut throttle = ProgressThrottle {
        downloaded: 0,
        last_sent: 0,
    };
    let progress_app = app.clone();
    let finish_app = app.clone();
    update
        .download_and_install(
            move |chunk, total| {
                if let Some(p) = throttle.advance(chunk, total) {
                    let _ = progress_app.emit(EVENT_UPDATE_PROGRESS, p);
                }
            },
            move || {
                let _ = finish_app.emit(
                    EVENT_UPDATE_PROGRESS,
                    UpdateProgress {
                        phase: UpdatePhase::Installing,
                        downloaded: 0,
                        total: None,
                    },
                );
            },
        )
        .await
        .map_err(|e| CobaltError::Download(format!("the update could not be installed: {e}")))?;
    let _ = app.emit(
        EVENT_UPDATE_PROGRESS,
        UpdateProgress {
            phase: UpdatePhase::Installed,
            downloaded: 0,
            total: None,
        },
    );
    Ok(())
}

/// "Reiniciar ahora" after an update (v1.31.0).
#[tauri::command]
pub fn restart_app(app: AppHandle) {
    app.restart();
}

/// "Buscar ahora" in Ajustes.
#[tauri::command]
pub async fn check_for_update() -> CmdResult<UpdateInfo> {
    fetch_update().await
}

/// "Más tarde": this version is not announced again.
// Like every command, these take their arguments under `args` (the UI sends `{ args: {...} }`).
// They used to take loose parameters, so "Later" failed silently and every page opened as the
// releases page.
#[derive(serde::Deserialize)]
pub struct DismissUpdateArgs {
    version: String,
}

#[derive(serde::Deserialize)]
pub struct OpenPageArgs {
    url: Option<String>,
}

#[tauri::command]
pub async fn dismiss_update(state: State<'_, AppState>, args: DismissUpdateArgs) -> CmdResult<()> {
    state
        .config
        .modify(|s| s.updates.dismissed_version = Some(args.version))
        .await?;
    set_pending(None);
    state.daemon.set_update_notice(None);
    Ok(())
}

/// The window asks on mount for an update this run already found (v1.45.0), so it never misses
/// the `cobalt://update-available` event sent before it was listening.
#[tauri::command]
pub fn pending_update() -> Option<UpdateInfo> {
    PENDING
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .clone()
}

/// Opens a page of Cobalt's GitHub repository in the system browser: a release page
/// ("Actualizar" for system packages) or a pre-filled issue form (bug reports, suggestions).
#[tauri::command]
pub async fn open_update_page(args: OpenPageArgs) -> CmdResult<()> {
    let url = args
        .url
        .filter(|u| u.starts_with("https://github.com/Seveck/Cobalt/"))
        .unwrap_or_else(|| RELEASES_PAGE.to_owned());
    open_in_browser(&url)
        .map_err(|e| CobaltError::Internal(format!("could not open the browser: {e}")))?;
    Ok(())
}

/// Opens an https URL with the system's default browser (no extra dependency).
fn open_in_browser(url: &str) -> std::io::Result<()> {
    use std::process::{Command, Stdio};
    let mut cmd = if cfg!(target_os = "windows") {
        // Not `cmd /C start`: cmd splits the URL at every `&` of its query string.
        let mut c = Command::new("rundll32.exe");
        c.args(["url.dll,FileProtocolHandler", url]);
        c
    } else if cfg!(target_os = "macos") {
        let mut c = Command::new("open");
        c.arg(url);
        c
    } else {
        let mut c = Command::new("xdg-open");
        c.arg(url);
        c
    };
    cmd.stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()?;
    Ok(())
}

/// On startup, with or without a window: check once (if enabled) and announce a newer, not
/// skipped version to the window, to AIs and, when no window is on screen, with one system
/// notification per version.
pub fn spawn_startup_check(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(STARTUP_DELAY).await;
        // Cobalt often stays open for days in the tray: look again now and then, so a release
        // published after it started is still announced (the notification stays once per
        // version).
        loop {
            check_once(&app).await;
            tokio::time::sleep(RECHECK_INTERVAL).await;
        }
    });
}

async fn check_once(app: &AppHandle) {
    let state = app.state::<AppState>();
    let Ok(settings) = state.store().load_settings().await else {
        return;
    };
    if !settings.updates.check_on_start {
        return;
    }
    let info = match fetch_update().await {
        Ok(info) => info,
        Err(err) => {
            tracing::debug!(%err, "update check skipped");
            return;
        }
    };
    let Some(latest) = info.latest.clone() else {
        return;
    };
    if !info.newer || settings.updates.dismissed_version.as_deref() == Some(latest.as_str()) {
        return;
    }
    set_pending(Some(info.clone()));
    state
        .daemon
        .set_update_notice(Some(cobalt_core::mcp::CobaltUpdateNotice {
            current: info.current.clone(),
            latest: latest.clone(),
        }));
    let _ = app.emit(EVENT_UPDATE_AVAILABLE, info);
    let on_screen = app
        .get_webview_window(crate::MAIN_WINDOW)
        .and_then(|w| w.is_visible().ok())
        .unwrap_or(false);
    if on_screen || settings.updates.notified_version.as_deref() == Some(latest.as_str()) {
        return;
    }
    notify_update(app, &latest, settings.language);
    let _ = state
        .config
        .modify(|s| s.updates.notified_version = Some(latest.clone()))
        .await;
}

fn notify_update(app: &AppHandle, latest: &str, language: cobalt_core::enums::Language) {
    let body = match language {
        cobalt_core::enums::Language::Es => {
            format!("Cobalt {latest} está disponible. Abre Cobalt y pulsa «Actualizar ahora».")
        }
        cobalt_core::enums::Language::En => {
            format!("Cobalt {latest} is available. Open Cobalt and click \"Update now\".")
        }
    };
    crate::desktop::notify(app, "Cobalt", &body);
}

#[cfg(test)]
mod tests {
    use super::is_newer;

    #[test]
    fn compares_versions_numerically() {
        assert!(is_newer("0.2.0", "0.1.9"));
        assert!(is_newer("v1.10.0", "1.9.3"));
        assert!(!is_newer("1.0.0", "1.0.0"));
        assert!(!is_newer("0.9.9", "1.0.0"));
        assert!(is_newer("1.0.1-beta", "1.0.0"));
    }
}
