//! Discover and remove Cobalt's per-user integrations and data.

use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};

use cobalt_core::Id;
use cobalt_core::enums::{AiClient, CaptureIntegration, ConfigFormat};
use cobalt_core::error::{CobaltError, Result};
use cobalt_core::paths::HOOK_FLAG;
use serde::Serialize;
use serde_json::Value;

use crate::capture_install;
use crate::connectors::{self, CONFIG_EDIT, PlatformDirs, SERVER_KEY, write_backup};

const RULE_MARKERS: (&str, &str) = ("<!-- cobalt:begin -->", "<!-- cobalt:end -->");
const GIT_MARKERS: (&str, &str) = ("# cobalt:begin", "# cobalt:end");

#[derive(Debug, Serialize)]
pub struct UninstallPlan {
    items: Vec<UninstallItem>,
    #[serde(skip)]
    dirs: PlatformDirs,
    #[serde(skip)]
    exe: PathBuf,
    /// Where the "uninstalled" marker goes ([`cobalt_core::paths::uninstalled_marker`]).
    #[serde(skip)]
    data_dir: PathBuf,
}

impl UninstallPlan {
    pub fn items(&self) -> &[UninstallItem] {
        &self.items
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct UninstallItem {
    pub kind: UninstallKind,
    pub path: PathBuf,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum UninstallKind {
    Connector {
        client: AiClient,
    },
    GlobalInstructions {
        client: AiClient,
    },
    SessionHooks {
        client: AiClient,
    },
    GitHook {
        project_id: Id,
    },
    Autostart,
    #[cfg(windows)]
    AutostartRegistry,
    DesktopLauncher,
    DataDirectory,
}

#[derive(Debug, Serialize)]
pub struct UninstallReport {
    pub items: Vec<UninstallResult>,
}

#[derive(Debug, Serialize)]
pub struct UninstallResult {
    pub item: UninstallItem,
    pub outcome: UninstallOutcome,
}

#[derive(Debug, Serialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum UninstallOutcome {
    Removed,
    AlreadyAbsent,
    Kept,
    Failed { error: String },
}

/// Inspects installation locations without modifying them. The data directory comes last.
/// `data_dir` is Cobalt's resolved home (`cobalt_core::paths::cobalt_home()`, honoring
/// `COBALT_HOME`), never guessed from the user's home.
pub fn plan(
    dirs: &PlatformDirs,
    exe: &Path,
    data_dir: &Path,
    git_repos: &[(Id, PathBuf)],
) -> UninstallPlan {
    let dirs = PlatformDirs {
        home: resolved_root(&dirs.home),
        app_config: resolved_root(&dirs.app_config),
    };
    let mut items = Vec::new();
    for &client in AiClient::ALL {
        let status = connectors::status(client, &dirs, exe);
        let config = connectors::client_config(client, &dirs);
        if status.connected
            || status.broken
            || fs::read_to_string(&config.path)
                .is_ok_and(|raw| has_connector_entry(&raw, config.format).unwrap_or(false))
        {
            items.push(UninstallItem {
                kind: UninstallKind::Connector { client },
                path: config.path,
            });
        }
    }

    for status in capture_install::client_statuses(&dirs, exe) {
        let (Some(client), Some(path)) = (status.client, status.path) else {
            continue;
        };
        // CaptureStatus exposes display paths. Recover the original home directory bytes.
        let Ok(relative) = Path::new(&path).strip_prefix(dirs.home.to_string_lossy().as_ref())
        else {
            continue;
        };
        let path = dirs.home.join(relative);
        let raw = fs::read_to_string(&path).unwrap_or_default();
        let (kind, present) = match status.integration {
            CaptureIntegration::GlobalInstructions => (
                UninstallKind::GlobalInstructions { client },
                block_range(&raw, RULE_MARKERS).is_some(),
            ),
            CaptureIntegration::SessionHooks => (
                UninstallKind::SessionHooks { client },
                status.enabled || has_session_hooks(client, &raw, exe),
            ),
            CaptureIntegration::GitHooks => continue,
        };
        if kind
            == (UninstallKind::GlobalInstructions {
                client: AiClient::Antigravity,
            })
        {
            if let Some(plugin) = path.parent().and_then(Path::parent)
                && (present || owned_plugin_manifest(&plugin.join("plugin.json")))
            {
                items.push(UninstallItem {
                    kind,
                    path: plugin.to_owned(),
                });
            }
        } else if present {
            items.push(UninstallItem { kind, path });
        }
    }

    for (project_id, repo) in git_repos {
        let repo = resolved_root(repo);
        let status = capture_install::git_status(*project_id, Some(&repo));
        let path = repo.join(".git").join("hooks").join("post-commit");
        if status.enabled
            && fs::read_to_string(&path).is_ok_and(|raw| block_range(&raw, GIT_MARKERS).is_some())
            && !items.iter().any(|item| item.path == path)
        {
            items.push(UninstallItem {
                kind: UninstallKind::GitHook {
                    project_id: *project_id,
                },
                path,
            });
        }
    }

    items.extend(platform_items(&dirs).into_iter().filter(|item| {
        #[cfg(windows)]
        if item.kind == UninstallKind::AutostartRegistry {
            // A synthetic home must never expose the real user's registry.
            return PlatformDirs::detect().is_ok_and(|current| {
                resolved_root(&current.home) == dirs.home
                    && resolved_root(&current.app_config) == dirs.app_config
                    && registry_entry_exists().unwrap_or(false)
            });
        }
        fs::symlink_metadata(&item.path)
            .is_ok_and(|metadata| metadata.is_file() || is_redirect(&metadata))
    }));
    let path = data_dir.to_path_buf();
    if fs::symlink_metadata(&path).is_ok_and(|m| m.is_dir() || is_redirect(&m)) {
        items.push(UninstallItem {
            kind: UninstallKind::DataDirectory,
            path,
        });
    }

    UninstallPlan {
        items,
        dirs,
        exe: exe.to_owned(),
        data_dir: data_dir.to_owned(),
    }
}

/// Applies each planned removal independently, including on a retry of the same plan.
pub fn execute(plan: &UninstallPlan, keep_data: bool) -> UninstallReport {
    // First, so an AI that is still open cannot start a background Cobalt again once the app
    // quits (and, with the data removed, recreate an empty home).
    let marker = cobalt_core::paths::uninstalled_marker(&plan.data_dir);
    if let Err(err) = fs::write(&marker, b"") {
        tracing::warn!(%err, path = %marker.display(), "could not write the uninstalled marker");
    }
    let items = plan
        .items
        .iter()
        .map(|item| {
            let outcome = if keep_data && item.kind == UninstallKind::DataDirectory {
                UninstallOutcome::Kept
            } else {
                match remove(plan, item) {
                    Ok(removed) => {
                        // The file no longer has anything of Cobalt: its backups only hold old
                        // Cobalt entries and instructions, so they go too.
                        if item.kind != UninstallKind::DataDirectory {
                            connectors::remove_backups(&item.path);
                        }
                        if removed {
                            UninstallOutcome::Removed
                        } else {
                            UninstallOutcome::AlreadyAbsent
                        }
                    }
                    Err(error) => UninstallOutcome::Failed {
                        error: error.to_string(),
                    },
                }
            };
            UninstallResult {
                item: item.clone(),
                outcome,
            }
        })
        .collect();
    UninstallReport { items }
}

fn remove(plan: &UninstallPlan, item: &UninstallItem) -> Result<bool> {
    use UninstallKind::*;

    #[cfg(windows)]
    if item.kind == AutostartRegistry {
        return remove_registry_entry();
    }

    let path = &item.path;
    let Some(metadata) = checked_metadata(path)? else {
        return Ok(false);
    };
    match item.kind {
        DataDirectory => remove_data_directory(path, &metadata)?,
        Autostart | DesktopLauncher => {
            if !metadata.is_file() && !is_redirect(&metadata) {
                return Err(unexpected_path(path));
            }
            remove_file_or_link(path, &metadata)?;
        }
        GlobalInstructions {
            client: AiClient::Antigravity,
        } => {
            return remove_antigravity_plugin(plan, path, &metadata);
        }
        kind => {
            if !metadata.is_file() || is_redirect(&metadata) {
                return Err(unexpected_path(path));
            }
            let raw = fs::read_to_string(path)?;
            ensure_unused_temp(path)?;
            match kind {
                Connector { client } => {
                    let format = connectors::client_config(client, &plan.dirs).format;
                    if !has_connector_entry(&raw, format)? {
                        return Ok(false);
                    }
                    connectors::toggle(client, false, &plan.dirs, &plan.exe)?;
                }
                GlobalInstructions { client } => {
                    if block_range(&raw, RULE_MARKERS).is_none() {
                        return Ok(false);
                    }
                    capture_install::toggle_client(
                        CaptureIntegration::GlobalInstructions,
                        client,
                        false,
                        &plan.dirs,
                        &plan.exe,
                    )?;
                }
                SessionHooks { client } => {
                    return remove_session_hooks(plan, client, path, &raw);
                }
                GitHook { project_id } => {
                    if block_range(&raw, GIT_MARKERS).is_none() {
                        return Ok(false);
                    }
                    let repo = path
                        .ancestors()
                        .nth(3)
                        .ok_or_else(|| unexpected_path(path))?;
                    capture_install::toggle_git(project_id, repo, false, &plan.exe)?;
                }
                _ => return Err(unexpected_path(path)),
            }
        }
    }
    Ok(true)
}

fn resolved_root(path: &Path) -> PathBuf {
    dunce::canonicalize(path)
        .or_else(|_| std::path::absolute(path))
        .unwrap_or_else(|_| path.to_owned())
}

fn unexpected_path(path: &Path) -> CobaltError {
    CobaltError::InvalidInput(format!(
        "unexpected file type or redirected path: {}",
        path.display()
    ))
}

fn checked_metadata(path: &Path) -> Result<Option<fs::Metadata>> {
    let metadata = match fs::symlink_metadata(path) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error.into()),
    };
    let parent = path.parent().ok_or_else(|| unexpected_path(path))?;
    if dunce::canonicalize(parent)? != parent {
        return Err(unexpected_path(path));
    }
    Ok(Some(metadata))
}

fn is_redirect(metadata: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const REPARSE_POINT: u32 = 0x400;
        metadata.file_attributes() & REPARSE_POINT != 0
    }
    #[cfg(not(windows))]
    metadata.file_type().is_symlink()
}

fn remove_file_or_link(path: &Path, _metadata: &fs::Metadata) -> io::Result<()> {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const DIRECTORY: u32 = 0x10;
        if _metadata.file_attributes() & DIRECTORY != 0 {
            return fs::remove_dir(path);
        }
    }
    fs::remove_file(path)
}

fn remove_data_directory(path: &Path, metadata: &fs::Metadata) -> Result<()> {
    if is_redirect(metadata) {
        remove_file_or_link(path, metadata)?;
    } else if metadata.is_dir() {
        // remove_dir_all unlinks symlinks inside the tree without traversing them.
        fs::remove_dir_all(path)?;
    } else {
        return Err(unexpected_path(path));
    }
    Ok(())
}

fn temp_path(path: &Path) -> PathBuf {
    let mut name = path.as_os_str().to_owned();
    name.push(".cobalt-tmp");
    PathBuf::from(name)
}

fn ensure_unused_temp(path: &Path) -> Result<()> {
    let temp = temp_path(path);
    match fs::symlink_metadata(&temp) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(error.into()),
        Ok(_) => Err(unexpected_path(&temp)),
    }
}

fn has_connector_entry(raw: &str, format: ConfigFormat) -> Result<bool> {
    if raw.trim().is_empty() {
        return Ok(false);
    }
    let exists = match format {
        ConfigFormat::Json => serde_json::from_str::<Value>(raw)?
            .get("mcpServers")
            .and_then(|servers| servers.get(SERVER_KEY))
            .is_some(),
        ConfigFormat::Toml => parse_toml(raw)?
            .get("mcp_servers")
            .and_then(|servers| servers.get(SERVER_KEY))
            .is_some(),
    };
    Ok(exists)
}

fn parse_toml(raw: &str) -> Result<toml_edit::DocumentMut> {
    raw.parse()
        .map_err(|error| CobaltError::InvalidInput(format!("invalid TOML: {error}")))
}

fn block_range(raw: &str, (begin, end): (&str, &str)) -> Option<std::ops::Range<usize>> {
    let start = raw.find(begin)?;
    let first_end = raw.find(end)?;
    (first_end >= start + begin.len()).then_some(start..first_end + end.len())
}

fn owned_plugin_manifest(path: &Path) -> bool {
    fs::read_to_string(path)
        .ok()
        .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
        .is_some_and(|doc| doc == serde_json::json!({"name": "cobalt"}))
}

fn contains_only(dir: &Path, allowed: &[&str]) -> io::Result<bool> {
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        if !allowed.iter().any(|name| entry.file_name() == *name) {
            return Ok(false);
        }
    }
    Ok(true)
}

fn remove_antigravity_plugin(
    plan: &UninstallPlan,
    plugin: &Path,
    metadata: &fs::Metadata,
) -> Result<bool> {
    if !metadata.is_dir() || is_redirect(metadata) {
        return Err(unexpected_path(plugin));
    }
    let rules = plugin.join("rules");
    let path = rules.join("AGENTS.md");
    let manifest = plugin.join("plugin.json");
    let manifest_metadata = checked_metadata(&manifest)?;
    let rule_metadata = checked_metadata(&path)?;
    for (file, metadata) in [(&manifest, &manifest_metadata), (&path, &rule_metadata)] {
        if metadata
            .as_ref()
            .is_some_and(|m| !m.is_file() || is_redirect(m))
        {
            return Err(unexpected_path(file));
        }
    }

    let raw = if rule_metadata.is_some() {
        fs::read_to_string(&path)?
    } else {
        String::new()
    };
    let block = block_range(&raw, RULE_MARKERS);
    let remainder = block.clone().map_or_else(
        || raw.clone(),
        |range| format!("{}{}", &raw[..range.start], &raw[range.end..]),
    );
    let standard_layout = owned_plugin_manifest(&manifest)
        && remainder.trim().is_empty()
        && contains_only(plugin, &["plugin.json", "rules"])?
        && match fs::symlink_metadata(&rules) {
            Ok(m) if m.is_dir() && !is_redirect(&m) => contains_only(&rules, &["AGENTS.md"])?,
            Ok(_) => false,
            Err(error) if error.kind() == io::ErrorKind::NotFound => true,
            Err(error) => return Err(error.into()),
        };
    if standard_layout {
        capture_install::toggle_client(
            CaptureIntegration::GlobalInstructions,
            AiClient::Antigravity,
            false,
            &plan.dirs,
            &plan.exe,
        )?;
    } else if block.is_some() {
        let _edit = CONFIG_EDIT.lock().unwrap_or_else(|p| p.into_inner());
        replace_config(&path, &raw, &remainder)?;
    } else {
        return Ok(false);
    }
    Ok(true)
}

fn json_hook_layout(client: AiClient) -> Option<(&'static str, &'static [&'static str])> {
    match client {
        AiClient::ClaudeCode => Some((
            "claude",
            &["SessionStart", "PostToolUse", "Stop", "SessionEnd"],
        )),
        AiClient::GeminiCli => Some((
            "gemini",
            &["SessionStart", "AfterTool", "AfterAgent", "SessionEnd"],
        )),
        _ => None,
    }
}

fn is_cobalt_hook(hook: &Value, source: &str) -> bool {
    hook.get("command")
        .and_then(Value::as_str)
        .is_some_and(|command| command.contains(HOOK_FLAG) && command.ends_with(source))
}

fn has_session_hooks(client: AiClient, raw: &str, exe: &Path) -> bool {
    if client == AiClient::CodexCli {
        return parse_toml(raw).is_ok_and(|doc| codex_hook_exe(&doc, exe).is_some());
    }
    let Ok(doc) = serde_json::from_str::<Value>(raw) else {
        return false;
    };
    if client == AiClient::Antigravity {
        return doc.get(SERVER_KEY).is_some();
    }
    let Some((source, events)) = json_hook_layout(client) else {
        return false;
    };
    events.iter().any(|event| {
        doc.get("hooks")
            .and_then(|hooks| hooks.get(event))
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(|group| group.get("hooks").and_then(Value::as_array))
            .flatten()
            .any(|hook| is_cobalt_hook(hook, source))
    })
}

fn codex_hook_exe<'a>(doc: &'a toml_edit::DocumentMut, exe: &Path) -> Option<&'a Path> {
    let args = doc.get("notify")?.as_array()?;
    let command = Path::new(args.get(0)?.as_str()?);
    if command == exe && args.iter().any(|arg| arg.as_str() == Some(HOOK_FLAG)) {
        return Some(command);
    }
    // A moved installation leaves its original command in notify.
    (args.len() == 3
        && args.get(1)?.as_str() == Some(HOOK_FLAG)
        && args.get(2)?.as_str() == Some("codex")
        && command.file_name().is_some()
        && command.file_name() == exe.file_name())
    .then_some(command)
}

fn remove_session_hooks(
    plan: &UninstallPlan,
    client: AiClient,
    path: &Path,
    raw: &str,
) -> Result<bool> {
    if client == AiClient::CodexCli {
        let doc = parse_toml(raw)?;
        let Some(exe) = codex_hook_exe(&doc, &plan.exe) else {
            return Ok(false);
        };
        capture_install::toggle_client(
            CaptureIntegration::SessionHooks,
            client,
            false,
            &plan.dirs,
            exe,
        )?;
        return Ok(true);
    }

    if !raw.trim().is_empty() {
        serde_json::from_str::<Value>(raw)?;
    }
    if !has_session_hooks(client, raw, &plan.exe) {
        return Ok(false);
    }
    if let Some((source, events)) = json_hook_layout(client) {
        let _edit = CONFIG_EDIT.lock().unwrap_or_else(|p| p.into_inner());
        let raw = fs::read_to_string(path)?;
        if remove_mixed_hooks(path, &raw, source, events)? {
            return Ok(true);
        }
    }
    capture_install::toggle_client(
        CaptureIntegration::SessionHooks,
        client,
        false,
        &plan.dirs,
        &plan.exe,
    )?;
    Ok(true)
}

/// The installer removes whole hook groups. Edit individual handlers when a group mixes owners.
fn remove_mixed_hooks(path: &Path, raw: &str, source: &str, events: &[&str]) -> Result<bool> {
    let mut doc: Value = serde_json::from_str(raw)?;
    let Some(hooks) = doc.get_mut("hooks").and_then(Value::as_object_mut) else {
        return Ok(false);
    };
    let mut precise_edit = hooks
        .values()
        .any(|event| event.as_array().is_some_and(Vec::is_empty));
    let mut removed = false;
    for &event in events {
        let Some(groups) = hooks.get_mut(event).and_then(Value::as_array_mut) else {
            continue;
        };
        let was_empty = groups.is_empty();
        groups.retain_mut(|group| {
            let Some(handlers) = group.get_mut("hooks").and_then(Value::as_array_mut) else {
                return true;
            };
            let before = handlers.len();
            handlers.retain(|handler| !is_cobalt_hook(handler, source));
            let changed = before != handlers.len();
            removed |= changed;
            precise_edit |= changed && !handlers.is_empty();
            !changed || !handlers.is_empty()
        });
        if !was_empty && groups.is_empty() {
            hooks.remove(event);
        }
    }
    if precise_edit && removed {
        replace_config(path, raw, &(serde_json::to_string_pretty(&doc)? + "\n"))?;
        return Ok(true);
    }
    Ok(false)
}

fn replace_config(path: &Path, original: &str, updated: &str) -> Result<()> {
    let temp = temp_path(path);
    let permissions = fs::symlink_metadata(path)?.permissions();
    write_backup(path, original.as_bytes())?;
    let mut file = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&temp)?;
    let result = (|| {
        file.set_permissions(permissions)?;
        file.write_all(updated.as_bytes())?;
        drop(file);
        fs::rename(&temp, path)
    })();
    if result.is_err() {
        let _ = fs::remove_file(&temp);
    }
    result.map_err(Into::into)
}

fn platform_items(dirs: &PlatformDirs) -> Vec<UninstallItem> {
    use UninstallKind::{Autostart, DesktopLauncher};

    #[cfg(target_os = "linux")]
    let (autostart, launchers) = (
        vec![
            dirs.app_config.join("autostart/cobalt.desktop"),
            dirs.app_config.join("autostart/Cobalt.desktop"),
        ],
        vec![
            dirs.home.join(".local/share/applications/cobalt.desktop"),
            dirs.home.join(".local/share/applications/Cobalt.desktop"),
            dirs.home.join("Desktop/cobalt.desktop"),
            dirs.home.join("Desktop/Cobalt.desktop"),
        ],
    );
    #[cfg(target_os = "macos")]
    let (autostart, launchers) = (
        vec![
            dirs.home.join("Library/LaunchAgents/com.cobalt.app.plist"),
            dirs.home.join("Library/LaunchAgents/Cobalt.plist"),
        ],
        vec![dirs.home.join("Desktop/Cobalt.app")],
    );
    #[cfg(windows)]
    let (autostart, launchers) = (
        vec![
            dirs.app_config
                .join("Microsoft/Windows/Start Menu/Programs/Startup/Cobalt.lnk"),
        ],
        vec![
            dirs.app_config
                .join("Microsoft/Windows/Start Menu/Programs/Cobalt.lnk"),
            dirs.home.join("Desktop/Cobalt.lnk"),
        ],
    );
    #[cfg(not(any(target_os = "linux", target_os = "macos", windows)))]
    let (autostart, launchers): (Vec<PathBuf>, Vec<PathBuf>) = {
        let _ = dirs;
        (Vec::new(), Vec::new())
    };

    #[cfg(windows)]
    let registry = [UninstallItem {
        kind: UninstallKind::AutostartRegistry,
        path: PathBuf::from(RUN_REGISTRY_KEY).join("Cobalt"),
    }];
    #[cfg(not(windows))]
    let registry = [];

    autostart
        .into_iter()
        .map(|path| UninstallItem {
            kind: Autostart,
            path,
        })
        .chain(registry)
        .chain(launchers.into_iter().map(|path| UninstallItem {
            kind: DesktopLauncher,
            path,
        }))
        .collect()
}

#[cfg(windows)]
const RUN_REGISTRY_KEY: &str = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run";

#[cfg(windows)]
fn registry_command() -> std::process::Command {
    let root = std::env::var_os("SystemRoot").unwrap_or_else(|| r"C:\Windows".into());
    std::process::Command::new(PathBuf::from(root).join("System32/reg.exe"))
}

#[cfg(windows)]
fn registry_entry_exists() -> Result<bool> {
    let output = registry_command()
        .args(["query", RUN_REGISTRY_KEY])
        .output()?;
    if !output.status.success() {
        return Err(CobaltError::Internal(
            String::from_utf8_lossy(&output.stderr).trim().to_owned(),
        ));
    }
    Ok(String::from_utf8_lossy(&output.stdout).lines().any(|line| {
        let mut fields = line.split_ascii_whitespace();
        fields
            .next()
            .is_some_and(|name| name.eq_ignore_ascii_case("Cobalt"))
            && fields.next().is_some_and(|kind| kind.starts_with("REG_"))
    }))
}

#[cfg(windows)]
fn remove_registry_entry() -> Result<bool> {
    if !registry_entry_exists()? {
        return Ok(false);
    }
    let output = registry_command()
        .args(["delete", RUN_REGISTRY_KEY, "/v", "Cobalt", "/f"])
        .output()?;
    if !output.status.success() {
        return Err(CobaltError::Internal(
            String::from_utf8_lossy(&output.stderr).trim().to_owned(),
        ));
    }
    Ok(true)
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;
    use serde_json::json;
    use tempfile::TempDir;

    struct Fixture {
        _temp: TempDir,
        dirs: PlatformDirs,
        exe: PathBuf,
    }

    impl Fixture {
        fn new() -> Self {
            let temp = tempfile::tempdir().unwrap();
            let home = resolved_root(temp.path());
            let dirs = PlatformDirs {
                app_config: home.join("config"),
                home,
            };
            let exe = dirs.home.join("cobalt");
            fs::write(&exe, "").unwrap();
            Self {
                _temp: temp,
                dirs,
                exe,
            }
        }

        fn plan(&self, repos: &[(Id, PathBuf)]) -> UninstallPlan {
            plan(
                &self.dirs,
                &self.exe,
                &self.dirs.home.join(".cobalt"),
                repos,
            )
        }

        fn install_connector(&self, client: AiClient) -> PathBuf {
            connectors::toggle(client, true, &self.dirs, &self.exe).unwrap();
            connectors::client_config(client, &self.dirs).path
        }

        fn install_capture(&self, client: AiClient, integration: CaptureIntegration) {
            capture_install::toggle_client(integration, client, true, &self.dirs, &self.exe)
                .unwrap();
        }
    }

    fn write(path: &Path, contents: &str) {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, contents).unwrap();
    }

    #[test]
    fn plan_includes_only_installed_items_and_leaves_files_untouched() {
        let f = Fixture::new();
        assert!(f.plan(&[]).items().is_empty());
        let unused = connectors::client_config(AiClient::Cursor, &f.dirs).path;
        let foreign = r#"{"mcpServers":{"other":{"command":"other-mcp"}}}"#;
        write(&unused, foreign);
        let connected = f.install_connector(AiClient::ClaudeCode);
        let before = fs::read(&connected).unwrap();
        f.install_capture(AiClient::CodexCli, CaptureIntegration::GlobalInstructions);
        let data = f.dirs.home.join(".cobalt");
        fs::create_dir(&data).unwrap();

        let planned = f.plan(&[]);
        assert_eq!(
            planned
                .items()
                .iter()
                .map(|item| item.kind)
                .collect::<Vec<_>>(),
            [
                UninstallKind::Connector {
                    client: AiClient::ClaudeCode
                },
                UninstallKind::GlobalInstructions {
                    client: AiClient::CodexCli
                },
                UninstallKind::DataDirectory,
            ]
        );
        assert_eq!(planned.items()[0].path, connected);
        assert_eq!(planned.items()[2].path, data);
        assert_eq!(fs::read(&connected).unwrap(), before);
        assert_eq!(fs::read_to_string(&unused).unwrap(), foreign);
    }

    #[test]
    fn execute_removes_integrations_and_preserves_foreign_config() {
        let f = Fixture::new();
        let claude = connectors::client_config(AiClient::ClaudeCode, &f.dirs).path;
        write(
            &claude,
            r#"{"mcpServers":{"other":{"command":"other-mcp"}},"unrelated":true}"#,
        );
        f.install_connector(AiClient::ClaudeCode);
        f.install_connector(AiClient::CodexCli);

        let instructions = f.dirs.home.join(".claude/CLAUDE.md");
        write(&instructions, "My instructions\n");
        f.install_capture(AiClient::ClaudeCode, CaptureIntegration::GlobalInstructions);
        let old_exe = f.dirs.home.join("old").join(f.exe.file_name().unwrap());
        capture_install::toggle_client(
            CaptureIntegration::SessionHooks,
            AiClient::CodexCli,
            true,
            &f.dirs,
            &old_exe,
        )
        .unwrap();
        f.install_capture(
            AiClient::Antigravity,
            CaptureIntegration::GlobalInstructions,
        );

        let repo = f.dirs.home.join("repo");
        let git_hook = repo.join(".git/hooks/post-commit");
        write(&git_hook, "#!/bin/sh\necho foreign\n");
        let project_id = Id::new_v4();
        capture_install::toggle_git(project_id, &repo, true, &f.exe).unwrap();
        let repos = [(project_id, repo)];

        let platform: Vec<_> = platform_items(&f.dirs)
            .into_iter()
            .filter(|item| {
                matches!(
                    item.kind,
                    UninstallKind::Autostart | UninstallKind::DesktopLauncher
                )
            })
            .collect();
        for item in &platform {
            write(&item.path, "Cobalt");
        }
        let data = f.dirs.home.join(".cobalt");
        write(&data.join("cobalt.db"), "data");

        let plan = f.plan(&repos);
        assert_eq!(plan.items().len(), 7 + platform.len());
        let report = execute(&plan, false);
        assert!(
            report
                .items
                .iter()
                .all(|item| matches!(item.outcome, UninstallOutcome::Removed)),
            "{report:?}"
        );
        assert!(!data.exists());
        assert!(platform.iter().all(|item| !item.path.exists()));
        assert_eq!(
            fs::read_to_string(&instructions).unwrap(),
            "My instructions\n"
        );
        assert_eq!(
            fs::read_to_string(&git_hook).unwrap(),
            "#!/bin/sh\necho foreign\n"
        );
        let config: Value = serde_json::from_str(&fs::read_to_string(&claude).unwrap()).unwrap();
        assert_eq!(
            config,
            json!({"mcpServers":{"other":{"command":"other-mcp"}},"unrelated":true})
        );
        assert!(f.plan(&repos).items().is_empty());
        assert!(
            execute(&plan, false)
                .items
                .iter()
                .all(|item| matches!(item.outcome, UninstallOutcome::AlreadyAbsent))
        );
    }

    #[test]
    fn removes_partial_and_disabled_hooks_without_losing_shared_handlers() {
        let f = Fixture::new();
        let claude = f.dirs.home.join(".claude/settings.json");
        let foreign = json!({"type":"command","command":"do-something"});
        let raw = json!({"hooks":{"SessionStart":[{
            "matcher": "*",
            "hooks": [{"type":"command","command":"cobalt --hook claude"}, foreign]
        }]}});
        write(&claude, &raw.to_string());

        let antigravity = f.dirs.home.join(".gemini/config/hooks.json");
        write(
            &antigravity,
            r#"{"cobalt":{"enabled":false},"other":{"enabled":true}}"#,
        );
        let planned = f.plan(&[]);
        assert_eq!(planned.items().len(), 2);
        assert!(
            execute(&planned, false)
                .items
                .iter()
                .all(|item| matches!(item.outcome, UninstallOutcome::Removed))
        );
        let remaining: Value = serde_json::from_str(&fs::read_to_string(claude).unwrap()).unwrap();
        assert_eq!(
            remaining,
            json!({"hooks":{"SessionStart":[{"matcher":"*","hooks":[foreign]}]}})
        );
        let remaining: Value =
            serde_json::from_str(&fs::read_to_string(antigravity).unwrap()).unwrap();
        assert_eq!(remaining, json!({"other":{"enabled":true}}));
    }

    #[test]
    fn preserves_custom_files_in_antigravity_plugin() {
        let f = Fixture::new();
        f.install_capture(
            AiClient::Antigravity,
            CaptureIntegration::GlobalInstructions,
        );
        let planned = f.plan(&[]);
        let plugin = &planned.items()[0].path;
        let custom = plugin.join("rules/custom.md");
        write(&custom, "Custom instructions");

        let report = execute(&planned, false);
        assert!(matches!(report.items[0].outcome, UninstallOutcome::Removed));
        assert_eq!(fs::read_to_string(custom).unwrap(), "Custom instructions");
        assert_eq!(
            fs::read_to_string(plugin.join("rules/AGENTS.md")).unwrap(),
            "\n"
        );
    }

    #[test]
    fn keep_data_only_skips_data_removal() {
        let f = Fixture::new();
        f.install_connector(AiClient::ClaudeCode);
        let database = f.dirs.home.join(".cobalt/cobalt.db");
        write(&database, "data");

        let report = execute(&f.plan(&[]), true);
        assert!(matches!(report.items[0].outcome, UninstallOutcome::Removed));
        assert!(matches!(report.items[1].outcome, UninstallOutcome::Kept));
        assert_eq!(fs::read_to_string(database).unwrap(), "data");
    }

    #[test]
    fn uninstalling_leaves_a_marker_outside_the_data_folder() {
        for keep_data in [false, true] {
            let f = Fixture::new();
            let data = f.dirs.home.join(".cobalt");
            write(&data.join("cobalt.db"), "data");
            execute(&f.plan(&[]), keep_data);
            // Next to the data folder, so it survives the data being removed.
            assert!(
                cobalt_core::paths::uninstalled(&data),
                "keep_data={keep_data}"
            );
            assert_eq!(data.exists(), keep_data);
        }
    }

    #[test]
    fn failure_does_not_stop_later_removals() {
        let f = Fixture::new();
        let first = f.install_connector(AiClient::ClaudeCode);
        f.install_connector(AiClient::Cursor);
        let data = f.dirs.home.join(".cobalt");
        fs::create_dir(&data).unwrap();
        let planned = f.plan(&[]);
        fs::remove_file(&first).unwrap();
        fs::create_dir(&first).unwrap();

        let report = execute(&planned, false);
        assert!(matches!(
            report.items[0].outcome,
            UninstallOutcome::Failed { .. }
        ));
        assert!(matches!(report.items[1].outcome, UninstallOutcome::Removed));
        assert!(matches!(report.items[2].outcome, UninstallOutcome::Removed));
        assert!(first.is_dir());
        assert!(!data.exists());
    }

    #[cfg(unix)]
    #[test]
    fn preserves_targets_of_symlinks_inside_and_replacing_data_dir() {
        use std::os::unix::fs::symlink;

        let f = Fixture::new();
        let outside = f.dirs.home.join("outside");
        write(&outside.join("keep"), "outside");
        let data = f.dirs.home.join(".cobalt");
        fs::create_dir(&data).unwrap();
        symlink(&outside, data.join("link")).unwrap();
        let report = execute(&f.plan(&[]), false);
        assert!(matches!(report.items[0].outcome, UninstallOutcome::Removed));
        assert!(!data.exists());
        assert!(outside.join("keep").exists());

        symlink(&outside, &data).unwrap();
        let report = execute(&f.plan(&[]), false);
        assert!(matches!(report.items[0].outcome, UninstallOutcome::Removed));
        assert!(fs::symlink_metadata(&data).is_err());
        assert!(outside.join("keep").exists());
    }

    #[cfg(unix)]
    #[test]
    fn refuses_config_redirected_after_planning() {
        use std::os::unix::fs::symlink;

        let f = Fixture::new();
        let config = f.install_connector(AiClient::Cursor);
        let planned = f.plan(&[]);
        let outside = f.dirs.home.join("outside");
        fs::rename(config.parent().unwrap(), &outside).unwrap();
        symlink(&outside, config.parent().unwrap()).unwrap();
        let original = fs::read(&config).unwrap();

        let report = execute(&planned, false);
        assert!(matches!(
            report.items[0].outcome,
            UninstallOutcome::Failed { .. }
        ));
        assert_eq!(fs::read(&config).unwrap(), original);
        assert_eq!(fs::read_dir(outside).unwrap().count(), 1);
    }
}
