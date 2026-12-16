//! Well-known locations and local endpoints. Everything lives under `~/.cobalt/`
//! (overridable with the `COBALT_HOME` environment variable, used by tests).

use std::path::{Path, PathBuf};

use crate::error::{CobaltError, Result};

pub const COBALT_HOME_ENV: &str = "COBALT_HOME";
pub const DATABASE_FILE: &str = "cobalt.db";
pub const MODELS_DIR: &str = "models";
pub const ENGINES_DIR: &str = "engines";
pub const THEMES_DIR: &str = "themes";
pub const SNAPSHOTS_DIR: &str = "snapshots";
pub const BACKUPS_DIR: &str = "backups";
pub const LOGS_DIR: &str = "logs";
pub const VECTOR_INDEX_DIR: &str = "index";
/// Ephemeral token authenticating `cobalt --mcp-stdio` bridges against the daemon.
pub const DAEMON_TOKEN_FILE: &str = "daemon.token";
/// Persistent token for MCP over HTTP (`/mcp`, `/sse`, `/messages`), owner-only (v1.32.0).
pub const MCP_HTTP_TOKEN_FILE: &str = "mcp-http.token";
/// Present while `McpSettings.allow_background_start` is off: the stdio bridge then never
/// starts `cobalt --headless` (it cannot read the settings database itself). v1.33.0.
pub const BACKGROUND_START_OFF_FILE: &str = "background-start.off";
/// Left next to the Cobalt home (`~/.cobalt-uninstalled`) by the in-app uninstaller, so AIs that
/// were still open cannot bring a background Cobalt back (their bridges stop relaunching it and a
/// `--headless` start exits at once). It lives outside the home because the uninstaller may delete
/// the home itself. Opening the desktop app again removes it. v1.49.0.
pub fn uninstalled_marker(home: &Path) -> PathBuf {
    let name = home
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| ".cobalt".into());
    home.with_file_name(format!("{name}-uninstalled"))
}

/// `true` while the in-app uninstaller's marker is present ([`uninstalled_marker`]).
pub fn uninstalled(home: &Path) -> bool {
    uninstalled_marker(home).exists()
}

/// Unix domain socket file name (Linux / macOS), created inside the Cobalt home.
pub const DAEMON_SOCKET_FILE: &str = "daemon.sock";
/// Windows named pipe.
pub const DAEMON_PIPE_NAME: &str = r"\\.\pipe\cobalt-daemon";
/// `.gitignore`-style rules honored by MCP and the file watcher.
pub const MEMORY_IGNORE_FILE: &str = ".memoryignore";
/// Default local MCP HTTP/SSE + REST/WS port (bound to 127.0.0.1 only).
pub const DEFAULT_HTTP_PORT: u16 = 7437;
/// CLI flag that turns the binary into a stdio <-> daemon MCP bridge.
pub const MCP_STDIO_FLAG: &str = "--mcp-stdio";
/// CLI flag that starts the daemon without showing the main window (tray only).
pub const HEADLESS_FLAG: &str = "--headless";
/// CLI flag used by client hooks: `cobalt --hook <source>` (event JSON on stdin or as last arg).
pub const HOOK_FLAG: &str = "--hook";
/// `cobalt --connect <ai>`: connects an AI to Cobalt in one step (its MCP entry, global
/// instructions and session hooks, whatever it supports) and prints what it did (v1.48.0).
pub const CONNECT_FLAG: &str = "--connect";
/// CLI flag run by the Windows uninstaller before it deletes the program (never on updates):
/// takes Cobalt out of every AI and leaves the uninstalled marker; the data stays. v1.49.0.
pub const REMOVE_INTEGRATIONS_FLAG: &str = "--remove-integrations";
/// `cobalt --help` / `cobalt --version`: print and exit, never open the window (v1.48.0).
pub const HELP_FLAG: &str = "--help";
pub const VERSION_FLAG: &str = "--version";
/// Hook events received while the daemon was down, replayed at the next start.
pub const HOOK_QUEUE_FILE: &str = "hook-queue.jsonl";

/// Resolves the Cobalt home directory (`$COBALT_HOME` or `~/.cobalt`). Does not create it.
pub fn cobalt_home() -> Result<PathBuf> {
    if let Some(custom) = std::env::var_os(COBALT_HOME_ENV).filter(|v| !v.is_empty()) {
        return Ok(PathBuf::from(custom));
    }
    user_home()
        .map(|home| home.join(".cobalt"))
        .ok_or_else(|| CobaltError::Internal("cannot resolve the user home directory".into()))
}

fn user_home() -> Option<PathBuf> {
    #[cfg(windows)]
    let var = std::env::var_os("USERPROFILE");
    #[cfg(not(windows))]
    let var = std::env::var_os("HOME");
    var.filter(|v| !v.is_empty()).map(PathBuf::from)
}

/// Absolute path of a well-known entry inside the Cobalt home.
pub fn home_path(entry: &str) -> Result<PathBuf> {
    cobalt_home().map(|home| home.join(entry))
}
