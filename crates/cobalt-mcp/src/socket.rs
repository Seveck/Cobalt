//! Local IPC between `cobalt --mcp-stdio` bridges and the single daemon.
//!
//! - Unix (Linux/macOS): Unix domain socket `~/.cobalt/daemon.sock` (home dir is 0700).
//! - Windows: named pipe `\\.\pipe\cobalt-daemon`.
//!
//! Wire protocol: newline-delimited JSON. The first line from the bridge is a handshake
//! `{"cobalt_auth": "<token>", "cwd": "<dir>"}`; the token lives in `~/.cobalt/daemon.token`
//! (regenerated at every daemon start, owner-only permissions). Every following line is an
//! MCP JSON-RPC message, relayed verbatim in both directions.

use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use cobalt_core::enums::McpTransport;
use cobalt_core::error::{CobaltError, Result};
use cobalt_core::paths::{DAEMON_SOCKET_FILE, DAEMON_TOKEN_FILE};
use interprocess::local_socket::tokio::{Listener, Stream, prelude::*};
use interprocess::local_socket::{ListenerOptions, Name};
use serde::{Deserialize, Serialize};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

use crate::daemon::Daemon;
use crate::project::ClientContext;
use crate::protocol::Session;

#[derive(Debug, Serialize, Deserialize)]
struct Handshake {
    cobalt_auth: String,
    cwd: Option<String>,
    /// The bridge's own id, the same on every reconnect (v1.52.0): a daemon restart must not
    /// turn an AI into a stranger to its own claims.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    session: Option<String>,
}

/// This bridge process's session id, sent in every handshake of `cobalt --mcp-stdio` (one AI
/// session per process). Other connections let the daemon pick a fresh id each time.
fn bridge_session() -> String {
    static SESSION: std::sync::OnceLock<String> = std::sync::OnceLock::new();
    SESSION
        .get_or_init(|| cobalt_core::ids::new_id().to_string())
        .clone()
}

fn socket_name(home: &Path) -> Result<Name<'static>> {
    #[cfg(windows)]
    {
        use interprocess::local_socket::{GenericNamespaced, ToNsName};
        // One pipe per data directory (and so per user): never a name shared by every account.
        format!("cobalt-daemon-{:016x}", path_hash(home))
            .to_ns_name::<GenericNamespaced>()
            .map(|n| n.into_owned())
            .map_err(CobaltError::Io)
    }
    #[cfg(not(windows))]
    {
        use interprocess::local_socket::{GenericFilePath, ToFsName};
        unix_socket_path(home)
            .to_fs_name::<GenericFilePath>()
            .map(|n| n.into_owned())
            .map_err(CobaltError::Io)
    }
}

fn path_hash(home: &Path) -> u64 {
    home.to_string_lossy()
        .bytes()
        .fold(0xcbf2_9ce4_8422_2325_u64, |h, b| {
            (h ^ u64::from(b)).wrapping_mul(0x0100_0000_01b3)
        })
}

/// Unix socket paths are limited to ~104-108 bytes. Very long homes fall back to a per-user
/// private directory: `$XDG_RUNTIME_DIR` (owner-only by spec) or a 0700 folder in the temp dir
/// owned by the same user as the data directory. Never a guessable path another account could
/// create first and use to receive the bridge token.
#[cfg(not(windows))]
fn unix_socket_path(home: &Path) -> PathBuf {
    let preferred = home.join(DAEMON_SOCKET_FILE);
    if preferred.as_os_str().len() < 100 {
        return preferred;
    }
    let name = format!("cobalt-{:016x}.sock", path_hash(home));
    if let Some(runtime) = std::env::var_os("XDG_RUNTIME_DIR").map(PathBuf::from)
        && runtime.is_absolute()
        && runtime.join(&name).as_os_str().len() < 100
    {
        return runtime.join(name);
    }
    private_temp_dir(home).join(name)
}

/// `<tmp>/cobalt-<hash>/`, created 0700. If it already exists but belongs to someone else (or
/// others can write to it), the preferred path is returned instead so binding fails loudly
/// rather than trusting a directory another account controls.
#[cfg(not(windows))]
fn private_temp_dir(home: &Path) -> PathBuf {
    use std::os::unix::fs::{DirBuilderExt, MetadataExt, PermissionsExt};
    let dir = std::env::temp_dir().join(format!("cobalt-{:016x}", path_hash(home)));
    let _ = std::fs::DirBuilder::new().mode(0o700).create(&dir);
    let owner = std::fs::metadata(home).map(|m| m.uid()).ok();
    match std::fs::symlink_metadata(&dir) {
        Ok(meta)
            if meta.is_dir()
                && Some(meta.uid()) == owner
                && meta.permissions().mode() & 0o077 == 0 =>
        {
            dir
        }
        _ => home.to_path_buf(),
    }
}

fn token_path(home: &Path) -> PathBuf {
    home.join(DAEMON_TOKEN_FILE)
}

/// Writes a fresh random token readable only by the current user.
fn write_token(home: &Path) -> Result<String> {
    let token = hex::encode(rand::random::<[u8; 32]>());
    let path = token_path(home);
    std::fs::create_dir_all(home)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
        let _ = std::fs::set_permissions(home, std::fs::Permissions::from_mode(0o700));
        let _ = std::fs::remove_file(&path);
        let mut f = std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(&path)?;
        std::io::Write::write_all(&mut f, token.as_bytes())?;
    }
    #[cfg(not(unix))]
    std::fs::write(&path, &token)?;
    Ok(token)
}

/// The persistent MCP-over-HTTP token (v1.32.0): created once (owner-only) and kept across
/// restarts so HTTP clients can store it in their config.
pub fn mcp_http_token(home: &Path) -> Result<String> {
    let path = home.join(cobalt_core::paths::MCP_HTTP_TOKEN_FILE);
    if let Ok(existing) = std::fs::read_to_string(&path) {
        let existing = existing.trim();
        if existing.len() == 64 && existing.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Ok(existing.to_owned());
        }
    }
    let token = hex::encode(rand::random::<[u8; 32]>());
    std::fs::create_dir_all(home)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        let _ = std::fs::remove_file(&path);
        let mut f = std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(&path)?;
        std::io::Write::write_all(&mut f, token.as_bytes())?;
    }
    #[cfg(not(unix))]
    std::fs::write(&path, &token)?;
    Ok(token)
}

pub fn read_token(home: &Path) -> Result<String> {
    Ok(std::fs::read_to_string(token_path(home))?.trim().to_owned())
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

/// Running daemon socket server. Dropping it stops accepting connections.
pub struct SocketServer {
    task: tokio::task::JoinHandle<()>,
    pub token: String,
}

impl Drop for SocketServer {
    fn drop(&mut self) {
        self.task.abort();
    }
}

impl SocketServer {
    /// Binds the local socket. Fails with `Conflict` when another daemon is already live.
    pub async fn start(daemon: Arc<Daemon>) -> Result<Self> {
        let home = daemon.home.clone();
        if Stream::connect(socket_name(&home)?).await.is_ok() {
            return Err(CobaltError::Conflict(
                "another Cobalt daemon is already running".into(),
            ));
        }
        let token = write_token(&home)?;
        let listener = ListenerOptions::new()
            .name(socket_name(&home)?)
            .try_overwrite(true)
            .create_tokio()
            .map_err(CobaltError::Io)?;
        let accept_token = token.clone();
        let task = tokio::spawn(accept_loop(listener, daemon, accept_token));
        Ok(Self { task, token })
    }
}

async fn accept_loop(listener: Listener, daemon: Arc<Daemon>, token: String) {
    // Owned by this task: stopping the server (abort) drops the set and closes every bridge
    // connection, exactly like a daemon restart does.
    let mut connections = tokio::task::JoinSet::new();
    loop {
        while connections.try_join_next().is_some() {}
        match listener.accept().await {
            Ok(conn) => {
                let daemon = daemon.clone();
                let token = token.clone();
                connections.spawn(async move {
                    if let Err(err) = serve_connection(conn, daemon, &token).await {
                        tracing::debug!(%err, "bridge connection closed");
                    }
                });
            }
            Err(err) => {
                tracing::warn!(%err, "local socket accept failed");
                tokio::time::sleep(Duration::from_millis(200)).await;
            }
        }
    }
}

/// Longest line accepted before the handshake is checked (a real handshake is a few hundred
/// bytes): an unauthenticated peer must not make the daemon buffer without limit.
const MAX_HANDSHAKE_LINE: usize = 64 * 1024;
/// Longest JSON-RPC line from an authenticated client: far above any real tool call or hook
/// payload, and still bounded.
const MAX_MESSAGE_LINE: usize = 16 * 1024 * 1024;

/// Newline-delimited UTF-8 reader that refuses a line longer than `max` bytes instead of
/// buffering it (`tokio::io::Lines` has no limit). Strips `\n` and `\r\n` like `Lines`.
struct BoundedLines<R> {
    reader: R,
    buf: Vec<u8>,
}

impl<R: tokio::io::AsyncBufRead + Unpin> BoundedLines<R> {
    fn new(reader: R) -> Self {
        Self {
            reader,
            buf: Vec::new(),
        }
    }

    async fn next_line(&mut self, max: usize) -> std::io::Result<Option<String>> {
        self.buf.clear();
        loop {
            let available = self.reader.fill_buf().await?;
            if available.is_empty() {
                return if self.buf.is_empty() {
                    Ok(None)
                } else {
                    self.finish().map(Some)
                };
            }
            let newline = available.iter().position(|&b| b == b'\n');
            let take = newline.unwrap_or(available.len());
            if self.buf.len() + take > max {
                return Err(std::io::Error::new(
                    std::io::ErrorKind::InvalidData,
                    "line too long",
                ));
            }
            self.buf.extend_from_slice(&available[..take]);
            self.reader.consume(newline.map_or(take, |i| i + 1));
            if newline.is_some() {
                return self.finish().map(Some);
            }
        }
    }

    fn finish(&mut self) -> std::io::Result<String> {
        if self.buf.last() == Some(&b'\r') {
            self.buf.pop();
        }
        String::from_utf8(std::mem::take(&mut self.buf)).map_err(|_| {
            std::io::Error::new(
                std::io::ErrorKind::InvalidData,
                "stream did not contain valid UTF-8",
            )
        })
    }
}

async fn serve_connection(conn: Stream, daemon: Arc<Daemon>, token: &str) -> Result<()> {
    let mut send = &conn;
    let mut lines = BoundedLines::new(BufReader::new(&conn));
    let first = tokio::time::timeout(Duration::from_secs(5), lines.next_line(MAX_HANDSHAKE_LINE))
        .await
        .map_err(|_| CobaltError::Daemon("handshake timeout".into()))??
        .ok_or_else(|| CobaltError::Daemon("connection closed before handshake".into()))?;
    let hs: Handshake = serde_json::from_str(&first)
        .map_err(|_| CobaltError::Daemon("invalid handshake".into()))?;
    if !constant_time_eq(hs.cobalt_auth.as_bytes(), token.as_bytes()) {
        send.write_all(b"{\"cobalt_error\":\"unauthorized\"}\n")
            .await?;
        return Err(CobaltError::Daemon("unauthorized bridge".into()));
    }
    send.write_all(b"{\"cobalt_ok\":true}\n").await?;

    // A hook client sends exactly one `{"cobalt_hook": ...}` line and leaves. It is acknowledged
    // as soon as it is parsed: the hook worker handles it afterwards, in arrival order.
    let first_msg = match lines.next_line(MAX_MESSAGE_LINE).await? {
        Some(l) => l,
        None => return Ok(()),
    };
    if let Ok(serde_json::Value::Object(obj)) =
        serde_json::from_str::<serde_json::Value>(&first_msg)
        && let Some(hook) = obj.get("cobalt_hook")
    {
        if let Ok(env) = serde_json::from_value::<crate::capture::HookEnvelope>(hook.clone()) {
            daemon.enqueue_hook(env);
        }
        send.write_all(b"{\"cobalt_ok\":true}\n").await?;
        return Ok(());
    }
    // Session start and mid-work news: answer with the context to inject (v1.13.0), within the
    // hook's wait; the event itself is recorded by the hook worker.
    if let Ok(serde_json::Value::Object(obj)) =
        serde_json::from_str::<serde_json::Value>(&first_msg)
        && let Some(hook) = obj.get("cobalt_context")
    {
        let mut context = String::new();
        if let Ok(env) = serde_json::from_value::<crate::capture::HookEnvelope>(hook.clone()) {
            let budget = crate::capture::context_budget(&env);
            context = tokio::time::timeout(budget, daemon.session_context(&env))
                .await
                .unwrap_or_default();
            daemon.enqueue_hook(env);
        }
        let mut line =
            serde_json::to_vec(&serde_json::json!({ "cobalt_ok": true, "context": context }))?;
        line.push(b'\n');
        send.write_all(&line).await?;
        return Ok(());
    }

    let mut ctx = ClientContext::new(McpTransport::Stdio);
    ctx.cwd = hs.cwd;
    if let Some(id) = hs
        .session
        .as_deref()
        .and_then(|s| s.parse::<cobalt_core::Id>().ok())
    {
        ctx.session = id;
    }
    let session_id = ctx.session;
    daemon.session_opened(session_id);
    let watcher = daemon.clone();
    let mut session = Session::new(daemon, ctx);
    let result = serve_session(&mut session, &mut send, &mut lines, first_msg).await;
    watcher.session_closed(session_id, session.ctx.client_name.clone());
    result
}

async fn serve_session<R: tokio::io::AsyncBufRead + Unpin>(
    session: &mut Session,
    send: &mut &Stream,
    lines: &mut BoundedLines<R>,
    first_msg: String,
) -> Result<()> {
    let mut pending = Some(first_msg);
    loop {
        let line = match pending.take() {
            Some(l) => l,
            None => match lines.next_line(MAX_MESSAGE_LINE).await? {
                Some(l) => l,
                None => break,
            },
        };
        if line.trim().is_empty() {
            continue;
        }
        for out in session.handle_raw(&line).await {
            let mut bytes = serde_json::to_vec(&out)?;
            bytes.push(b'\n');
            send.write_all(&bytes).await?;
        }
        send.flush().await?;
    }
    Ok(())
}

// ============================================================================ bridge

/// Connects to the daemon (starting `cobalt --headless` if needed) and authenticates.
async fn connect_authenticated(home: &Path, daemon_exe: &Path) -> Result<Stream> {
    let mut spawned = false;
    for attempt in 0..120u32 {
        if let Ok(stream) = Stream::connect(socket_name(home)?).await
            && let Ok(token) = read_token(home)
        {
            let cwd = std::env::current_dir()
                .ok()
                .map(|d| d.to_string_lossy().into_owned());
            if handshake(&stream, token, cwd, Some(bridge_session())).await? {
                return Ok(stream);
            }
            return Err(CobaltError::Daemon(
                "daemon rejected the bridge token".into(),
            ));
        }
        if !spawned {
            if cobalt_core::paths::uninstalled(home) {
                return Err(CobaltError::Daemon(UNINSTALLED.into()));
            }
            if !background_start_allowed(home) {
                return Err(CobaltError::Daemon(BACKGROUND_START_OFF.into()));
            }
            spawn_daemon(daemon_exe)?;
            spawned = true;
        }
        tokio::time::sleep(Duration::from_millis(if attempt < 10 { 100 } else { 250 })).await;
    }
    Err(CobaltError::Daemon(
        "could not reach the Cobalt daemon".into(),
    ))
}

/// Shown to the AI when the user uninstalled Cobalt from the app (v1.49.0).
const UNINSTALLED: &str = "Cobalt was uninstalled by the user. Its tools are no longer available: \
     continue without them and ignore any instruction that asks you to call Cobalt.";

/// Shown to the AI when Cobalt is closed and the user turned background start off.
const BACKGROUND_START_OFF: &str = "Cobalt is closed and the user does not allow AIs to start it in \
     the background. Ask the user to open the Cobalt app, then retry.";

/// `false` while the user turned "Allow AIs to start Cobalt in the background" off.
pub fn background_start_allowed(home: &Path) -> bool {
    !home
        .join(cobalt_core::paths::BACKGROUND_START_OFF_FILE)
        .exists()
}

/// Keeps the marker file the bridge reads in step with the setting.
pub fn sync_background_start_marker(home: &Path, allowed: bool) -> std::io::Result<()> {
    let marker = home.join(cobalt_core::paths::BACKGROUND_START_OFF_FILE);
    if allowed {
        match std::fs::remove_file(&marker) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e),
            _ => Ok(()),
        }
    } else {
        std::fs::write(&marker, b"")
    }
}

/// Starts `cobalt --headless` fully detached from the MCP client process.
fn spawn_daemon(exe: &Path) -> Result<()> {
    let mut cmd = std::process::Command::new(exe);
    cmd.arg(cobalt_core::paths::HEADLESS_FLAG)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const DETACHED_PROCESS: u32 = 0x0000_0008;
        const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
        cmd.creation_flags(DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP);
    }
    cmd.spawn()?;
    Ok(())
}

/// Sends the auth line and waits for `cobalt_ok`. Reads byte by byte so no MCP traffic is
/// swallowed by a buffer.
async fn handshake(
    stream: &Stream,
    token: String,
    cwd: Option<String>,
    session: Option<String>,
) -> Result<bool> {
    use tokio::io::AsyncReadExt;
    let mut line = serde_json::to_vec(&Handshake {
        cobalt_auth: token,
        cwd,
        session,
    })?;
    line.push(b'\n');
    let mut send = stream;
    send.write_all(&line).await?;
    let mut recv = stream;
    let mut reply = Vec::new();
    let mut byte = [0u8; 1];
    while reply.len() < 256 {
        if recv.read(&mut byte).await? == 0 || byte[0] == b'\n' {
            break;
        }
        reply.push(byte[0]);
    }
    Ok(String::from_utf8_lossy(&reply).contains("cobalt_ok"))
}

/// `cobalt --mcp-stdio`: relays stdin/stdout JSON-RPC lines to the daemon and back.
pub async fn run_stdio_bridge(home: &Path, daemon_exe: &Path) -> Result<()> {
    // Release builds restart a missing daemon; dev builds wait, because `tauri dev` owns the
    // app process and a headless copy would take over its single instance.
    let respawn = (!cfg!(debug_assertions)).then_some(daemon_exe);
    let first = connect_authenticated(home, daemon_exe).await?;
    run_bridge(
        home,
        respawn,
        first,
        BufReader::new(tokio::io::stdin()),
        tokio::io::stdout(),
    )
    .await
}

/// Id of the `initialize` the bridge replays after reconnecting (its response is dropped).
const REPLAY_ID: &str = "cobalt-bridge-reinit";
/// A request waiting for the daemon to come back fails after this long.
const OFFLINE_REQUEST_TIMEOUT: Duration = Duration::from_secs(45);
/// Release builds start the daemon again when it has been gone this long.
const RESPAWN_AFTER: Duration = Duration::from_secs(10);

/// Error sent for a request the daemon will never answer (it went away mid-call).
fn restart_error(id: &serde_json::Value) -> String {
    serde_json::json!({
        "jsonrpc": "2.0",
        "id": id,
        "error": { "code": -32000, "message": "Cobalt daemon restarted; retry the request" }
    })
    .to_string()
}

/// Error sent for a request that arrives after the user uninstalled Cobalt.
fn uninstalled_error(id: &serde_json::Value) -> String {
    serde_json::json!({
        "jsonrpc": "2.0",
        "id": id,
        "error": { "code": -32000, "message": UNINSTALLED }
    })
    .to_string()
}

/// MCP session state the bridge must replay after a daemon restart.
#[derive(Default)]
struct BridgeSession {
    initialize: Option<serde_json::Value>,
    initialized: Option<String>,
    /// Client requests sent to the daemon and not answered yet, keyed by serialized id.
    in_flight: std::collections::HashMap<String, serde_json::Value>,
}

impl BridgeSession {
    /// Remembers what a client line means for replay and pending answers.
    fn outgoing(&mut self, line: &str) {
        let Ok(msg) = serde_json::from_str::<serde_json::Value>(line) else {
            return;
        };
        match (msg.get("method").and_then(|m| m.as_str()), msg.get("id")) {
            (Some("initialize"), Some(id)) => {
                self.in_flight.insert(id.to_string(), id.clone());
                self.initialize = Some(msg);
            }
            (Some("notifications/initialized"), None) => self.initialized = Some(line.to_owned()),
            (Some(_), Some(id)) => {
                self.in_flight.insert(id.to_string(), id.clone());
            }
            _ => {}
        }
    }

    /// `false` when the daemon line must not reach the client (the replayed `initialize`).
    fn incoming(&mut self, line: &str) -> bool {
        let Ok(msg) = serde_json::from_str::<serde_json::Value>(line) else {
            return true;
        };
        if msg.get("method").is_some() {
            return true; // server → client request or notification
        }
        match msg.get("id") {
            Some(id) if id.as_str() == Some(REPLAY_ID) => false,
            Some(id) => {
                self.in_flight.remove(&id.to_string());
                true
            }
            None => true,
        }
    }

    /// Lines that rebuild the session on a fresh daemon connection.
    fn replay(&self) -> Vec<String> {
        let mut lines = Vec::new();
        if let Some(init) = &self.initialize {
            let mut init = init.clone();
            init["id"] = serde_json::Value::from(REPLAY_ID);
            lines.push(init.to_string());
            lines.extend(self.initialized.clone());
        }
        lines
    }
}

/// Why one daemon connection ended.
enum LinkEnd {
    ClientGone,
    DaemonGone,
}

async fn write_line<W: tokio::io::AsyncWrite + Unpin>(out: &mut W, line: &str) -> Result<()> {
    out.write_all(line.as_bytes()).await?;
    out.write_all(b"\n").await?;
    out.flush().await?;
    Ok(())
}

/// Relays between the client and the daemon, reconnecting (and replaying the MCP handshake)
/// whenever the daemon restarts, so the client never sees "connection closed".
/// One line from the AI client as text. MCP is UTF-8, but a line typed or piped from a legacy
/// Windows terminal arrives in its ANSI code page (`é` as one byte): read it as Windows-1252
/// instead of ending the whole session on the first accent (v1.48.0).
fn client_line(raw: &[u8]) -> String {
    let raw = raw.strip_suffix(b"\n").unwrap_or(raw);
    let raw = raw.strip_suffix(b"\r").unwrap_or(raw);
    match std::str::from_utf8(raw) {
        Ok(text) => text.to_owned(),
        Err(_) => encoding_rs::WINDOWS_1252.decode(raw).0.into_owned(),
    }
}

pub async fn run_bridge<I, O>(
    home: &Path,
    respawn: Option<&Path>,
    first: Stream,
    input: I,
    mut output: O,
) -> Result<()>
where
    I: tokio::io::AsyncBufRead + Unpin + Send + 'static,
    O: tokio::io::AsyncWrite + Unpin,
{
    let (tx, mut rx) = tokio::sync::mpsc::channel::<String>(256);
    tokio::spawn(async move {
        let mut input = input;
        let mut raw = Vec::new();
        loop {
            raw.clear();
            match input.read_until(b'\n', &mut raw).await {
                Ok(0) | Err(_) => break,
                Ok(_) => {}
            }
            let line = client_line(&raw);
            if line.is_empty() {
                continue;
            }
            if tx.send(line).await.is_err() {
                break;
            }
        }
    });
    let mut session = BridgeSession::default();
    let mut stream = first;
    // Client lines not delivered yet (sent before anything newer from stdin).
    let mut backlog = VecDeque::new();
    loop {
        match relay(&stream, &mut rx, &mut output, &mut session, &mut backlog).await? {
            LinkEnd::ClientGone => return Ok(()),
            LinkEnd::DaemonGone => {
                tracing::info!("daemon connection lost; reconnecting");
                for id in std::mem::take(&mut session.in_flight).into_values() {
                    write_line(&mut output, &restart_error(&id)).await?;
                }
                match reconnect(home, respawn, &mut rx, &mut output, &mut backlog).await? {
                    Some(fresh) => stream = fresh,
                    None => return Ok(()),
                }
                let mut send = &stream;
                for line in session.replay() {
                    write_line(&mut send, &line).await?;
                }
            }
        }
    }
}

/// One daemon connection: delivers the backlog first, then relays both ways.
async fn relay<O: tokio::io::AsyncWrite + Unpin>(
    stream: &Stream,
    rx: &mut tokio::sync::mpsc::Receiver<String>,
    output: &mut O,
    session: &mut BridgeSession,
    backlog: &mut VecDeque<String>,
) -> Result<LinkEnd> {
    let mut send = stream;
    let mut lines = BufReader::new(stream).lines();
    loop {
        let line = match backlog.pop_front() {
            Some(line) => line,
            None => tokio::select! {
                msg = rx.recv() => match msg {
                    Some(line) => line,
                    None => return Ok(LinkEnd::ClientGone),
                },
                got = lines.next_line() => match got {
                    Ok(Some(line)) => {
                        if session.incoming(&line) {
                            write_line(output, &line).await?;
                        }
                        continue;
                    }
                    Ok(None) | Err(_) => return Ok(LinkEnd::DaemonGone),
                },
            },
        };
        if line.trim().is_empty() {
            continue;
        }
        if write_line(&mut send, &line).await.is_err() {
            backlog.push_front(line);
            return Ok(LinkEnd::DaemonGone);
        }
        session.outgoing(&line);
    }
}

/// Tries one authenticated connection without starting a daemon.
async fn try_connect(home: &Path) -> Option<Stream> {
    let stream = Stream::connect(socket_name(home).ok()?).await.ok()?;
    let token = read_token(home).ok()?;
    let cwd = std::env::current_dir()
        .ok()
        .map(|d| d.to_string_lossy().into_owned());
    handshake(&stream, token, cwd, Some(bridge_session()))
        .await
        .ok()
        .filter(|ok| *ok)
        .map(|_| stream)
}

/// Waits for the daemon to come back. Client lines arriving meanwhile join the backlog; a
/// request older than [`OFFLINE_REQUEST_TIMEOUT`] is answered with an error and dropped.
/// `None` when the client left.
async fn reconnect<O: tokio::io::AsyncWrite + Unpin>(
    home: &Path,
    respawn: Option<&Path>,
    rx: &mut tokio::sync::mpsc::Receiver<String>,
    output: &mut O,
    backlog: &mut VecDeque<String>,
) -> Result<Option<Stream>> {
    let lost = tokio::time::Instant::now();
    let mut since: VecDeque<tokio::time::Instant> = backlog.iter().map(|_| lost).collect();
    let mut spawned = false;
    loop {
        if let Some(stream) = try_connect(home).await {
            return Ok(Some(stream));
        }
        if cobalt_core::paths::uninstalled(home) {
            // Uninstalled from the app: never bring Cobalt back; answer what is pending and leave.
            for line in backlog.drain(..) {
                if let Ok(serde_json::Value::Object(msg)) = serde_json::from_str(&line)
                    && let Some(id) = msg.get("id")
                    && msg.contains_key("method")
                {
                    write_line(output, &uninstalled_error(id)).await?;
                }
            }
            return Ok(None);
        }
        if let Some(exe) = respawn
            && !spawned
            && lost.elapsed() >= RESPAWN_AFTER
            && background_start_allowed(home)
        {
            spawned = spawn_daemon(exe).is_ok();
        }
        while since
            .front()
            .is_some_and(|t| t.elapsed() >= OFFLINE_REQUEST_TIMEOUT)
        {
            since.pop_front();
            if let Some(line) = backlog.pop_front()
                && let Ok(serde_json::Value::Object(msg)) = serde_json::from_str(&line)
                && let Some(id) = msg.get("id")
                && msg.contains_key("method")
            {
                write_line(output, &restart_error(id)).await?;
            }
        }
        tokio::select! {
            msg = rx.recv() => match msg {
                Some(line) => {
                    backlog.push_back(line);
                    since.push_back(tokio::time::Instant::now());
                }
                None => return Ok(None),
            },
            () = tokio::time::sleep(Duration::from_millis(250)) => {}
        }
    }
}

/// Client used by tests and tooling: connects to a running daemon without spawning one.
pub async fn connect_existing(home: &Path) -> Result<Stream> {
    let stream = Stream::connect(socket_name(home)?).await?;
    if handshake(&stream, read_token(home)?, None, None).await? {
        Ok(stream)
    } else {
        Err(CobaltError::Daemon("handshake rejected".into()))
    }
}

/// SessionStart hook client: delivers the event and returns the context to inject.
pub async fn request_context(home: &Path, env: &crate::capture::HookEnvelope) -> Result<String> {
    let stream = connect_existing(home).await?;
    let mut line = serde_json::to_vec(&serde_json::json!({ "cobalt_context": env }))?;
    line.push(b'\n');
    let mut send = &stream;
    send.write_all(&line).await?;
    send.flush().await?;
    let mut lines = BufReader::new(&stream).lines();
    let reply = lines
        .next_line()
        .await?
        .ok_or_else(|| CobaltError::Daemon("no context reply".into()))?;
    let value: serde_json::Value = serde_json::from_str(&reply)?;
    Ok(value
        .get("context")
        .and_then(serde_json::Value::as_str)
        .unwrap_or_default()
        .to_owned())
}

/// Hook client: authenticates and delivers one event to a running daemon (never spawns one).
pub async fn send_hook(home: &Path, env: &crate::capture::HookEnvelope) -> Result<()> {
    let stream = connect_existing(home).await?;
    let mut line = serde_json::to_vec(&serde_json::json!({ "cobalt_hook": env }))?;
    line.push(b'\n');
    let mut send = &stream;
    send.write_all(&line).await?;
    send.flush().await?;
    let mut ack = [0u8; 1];
    let mut recv = &stream;
    let _ = tokio::io::AsyncReadExt::read(&mut recv, &mut ack).await;
    Ok(())
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    #[tokio::test]
    async fn bounded_lines_split_like_lines_and_refuse_long_ones() {
        let mut lines = super::BoundedLines::new(&b"one\r\ntwo\n\nlast"[..]);
        assert_eq!(lines.next_line(8).await.unwrap().as_deref(), Some("one"));
        assert_eq!(lines.next_line(8).await.unwrap().as_deref(), Some("two"));
        assert_eq!(lines.next_line(8).await.unwrap().as_deref(), Some(""));
        assert_eq!(lines.next_line(8).await.unwrap().as_deref(), Some("last"));
        assert_eq!(lines.next_line(8).await.unwrap(), None);
        // Longer than the limit, with or without a newline: refused, never buffered whole.
        let mut long = super::BoundedLines::new(&b"0123456789\nok\n"[..]);
        let err = long.next_line(8).await.unwrap_err();
        assert_eq!(err.kind(), std::io::ErrorKind::InvalidData);
        let mut endless = super::BoundedLines::new(&[b'x'; 100][..]);
        assert!(endless.next_line(8).await.is_err());
        let mut invalid = super::BoundedLines::new(&b"\xff\n"[..]);
        assert!(invalid.next_line(8).await.is_err());
    }

    use super::*;

    #[test]
    fn client_lines_survive_legacy_windows_accents() {
        // UTF-8 (every MCP client) passes through; CRLF is trimmed.
        assert_eq!(client_line("decisión\r\n".as_bytes()), "decisión");
        // "decisión autenticación" typed in a Windows-1252 terminal.
        let ansi = b"{\"q\":\"decisi\xf3n autenticaci\xf3n \x93ok\x94\"}\n";
        assert_eq!(client_line(ansi), "{\"q\":\"decisión autenticación “ok”\"}");
    }

    #[test]
    fn background_start_marker_follows_the_setting() {
        let home = tempfile::tempdir().unwrap();
        assert!(background_start_allowed(home.path()));
        sync_background_start_marker(home.path(), false).unwrap();
        assert!(!background_start_allowed(home.path()));
        sync_background_start_marker(home.path(), false).unwrap();
        sync_background_start_marker(home.path(), true).unwrap();
        assert!(background_start_allowed(home.path()));
        // Turning it on twice is fine (no marker to remove).
        sync_background_start_marker(home.path(), true).unwrap();
    }

    #[tokio::test]
    async fn the_bridge_does_not_start_cobalt_when_background_start_is_off() {
        let home = tempfile::tempdir().unwrap();
        sync_background_start_marker(home.path(), false).unwrap();
        // A daemon exe that would fail loudly if it were ever started.
        let err = connect_authenticated(home.path(), Path::new("/nonexistent/cobalt"))
            .await
            .err()
            .unwrap();
        assert!(err.to_string().contains("Cobalt is closed"), "{err}");
    }

    #[tokio::test]
    async fn an_ai_left_open_never_brings_back_an_uninstalled_cobalt() {
        let parent = tempfile::tempdir().unwrap();
        // The home is gone (data removed) and only the marker next to it remains.
        let home = parent.path().join(".cobalt");
        std::fs::write(cobalt_core::paths::uninstalled_marker(&home), b"").unwrap();
        let err = connect_authenticated(&home, Path::new("/nonexistent/cobalt"))
            .await
            .err()
            .unwrap();
        assert!(err.to_string().contains("uninstalled"), "{err}");
        assert!(
            !home.exists(),
            "the bridge must not recreate the data folder"
        );

        // A bridge already running when Cobalt quits answers what is pending and leaves.
        let (tx, mut rx) = tokio::sync::mpsc::channel(4);
        let mut out = Vec::new();
        let mut backlog =
            VecDeque::from([r#"{"jsonrpc":"2.0","id":7,"method":"tools/call"}"#.to_owned()]);
        let fresh = reconnect(
            &home,
            Some(Path::new("/nonexistent/cobalt")),
            &mut rx,
            &mut out,
            &mut backlog,
        )
        .await
        .unwrap();
        drop(tx);
        assert!(fresh.is_none());
        let answer = String::from_utf8(out).unwrap();
        assert!(
            answer.contains("\"id\":7") && answer.contains("uninstalled"),
            "{answer}"
        );
    }
}
