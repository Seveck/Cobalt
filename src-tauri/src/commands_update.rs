//! Update check (contract v1.26.0): on startup (if enabled) and from Ajustes, ask the public
//! GitHub release page for the latest version. Only a version number is fetched; the request
//! carries a generic client name and no user data.
//!
//! Phase 4 replaces "open the download page" with the signed Tauri updater (one click: download,
//! verify the signature, install).

use std::time::Duration;

use cobalt_core::CobaltError;
use cobalt_core::events::{EVENT_UPDATE_AVAILABLE, UpdateInfo};
use serde::Deserialize;
use tauri::{AppHandle, Emitter, Manager, State};

use crate::state::AppState;

type CmdResult<T> = Result<T, CobaltError>;

const LATEST_RELEASE_API: &str = "https://api.github.com/repos/Seveck/Cobalt/releases/latest";
const RELEASES_PAGE: &str = "https://github.com/Seveck/Cobalt/releases";
const STARTUP_DELAY: Duration = Duration::from_secs(12);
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

async fn fetch_update() -> CmdResult<UpdateInfo> {
    let current = env!("CARGO_PKG_VERSION").to_owned();
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(8))
        .user_agent("Cobalt-Desktop")
        .build()
        .map_err(|e| CobaltError::Internal(e.to_string()))?;
    let response = client
        .get(LATEST_RELEASE_API)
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
    })
}

/// "Buscar ahora" in Ajustes.
#[tauri::command]
pub async fn check_for_update() -> CmdResult<UpdateInfo> {
    fetch_update().await
}

/// "Más tarde": this version is not announced again.
#[tauri::command]
pub async fn dismiss_update(state: State<'_, AppState>, version: String) -> CmdResult<()> {
    state
        .config
        .modify(|s| s.updates.dismissed_version = Some(version))
        .await?;
    Ok(())
}

/// "Actualizar": opens the release page in the system browser (Phase 4: signed in-app update).
#[tauri::command]
pub async fn open_update_page(url: Option<String>) -> CmdResult<()> {
    let url = url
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
        let mut c = Command::new("cmd");
        c.args(["/C", "start", "", url]);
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

/// On startup: check once (if enabled) and announce a newer, not-dismissed version.
pub fn spawn_startup_check(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(STARTUP_DELAY).await;
        let state = app.state::<AppState>();
        let Ok(settings) = state.store().load_settings().await else {
            return;
        };
        if !settings.updates.check_on_start {
            return;
        }
        match fetch_update().await {
            Ok(info) if info.newer && info.latest != settings.updates.dismissed_version => {
                let _ = app.emit(EVENT_UPDATE_AVAILABLE, info);
            }
            Ok(_) => {}
            Err(err) => tracing::debug!(%err, "update check skipped"),
        }
    });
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
