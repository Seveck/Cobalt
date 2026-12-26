//! CPU baseline of a turn end: a `Stop` hook from the `claude` source whose transcript is a
//! large JSONL file (~300 MB by default). Each run is a fresh child process with its own
//! temporary `COBALT_HOME`, so its process CPU time covers only the daemon. A run measures:
//! - `direct_*`: `Daemon::handle_hook` called in-process;
//! - `socket_*`: the same event sent by the real hook client (`capture::run_hook`, what
//!   `cobalt --hook claude` runs) from another process through the local socket. The client
//!   gives up after 2 s and queues the event to `hook-queue.jsonl`: `socket_client_queued`;
//! - `replay_*`: what replaying that queued copy costs (done at the next start).
//!
//! Prefer the CPU numbers: wall time also counts other programs using the machine.
//!
//! COBALT_PERF_TMP=<folder on a real disk> \
//!   cargo test -p cobalt-mcp --test cpu_baseline turn_end_cost -- --ignored --nocapture
//!
//! Optional: COBALT_PERF_RUNS (default 3), COBALT_PERF_TRANSCRIPT_MB (default 300).
#![allow(clippy::unwrap_used, clippy::expect_used)]

use std::collections::BTreeMap;
use std::io::{BufWriter, Write as _};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Arc;
use std::time::{Duration, Instant};

use async_trait::async_trait;
use cobalt_core::catalog::Catalog;
use cobalt_core::config_manager::ConfigManager;
use cobalt_core::engine::EmbeddingModelSpec;
use cobalt_core::enums::{CliActivityKind, TokenEncoding};
use cobalt_core::error::Result;
use cobalt_core::events::CliActivity;
use cobalt_core::model::MemoryChanged;
use cobalt_core::telemetry::McpActivity;
use cobalt_core::traits::Embedder;
use cobalt_embeddings::TiktokenCounter;
use cobalt_mcp::capture::HookEnvelope;
use cobalt_mcp::socket::SocketServer;
use cobalt_mcp::{Daemon, EventSink};
use cobalt_store::SqliteStore;
use serde_json::json;
use tokio::sync::mpsc;

const ENV_TRANSCRIPT: &str = "COBALT_PERF_TRANSCRIPT";
const ENV_PROJECT: &str = "COBALT_PERF_PROJECT";
const ENV_PAYLOAD: &str = "COBALT_PERF_HOOK_PAYLOAD";
/// Last answer of the assistant, near the end of the transcript.
const LAST_ANSWER: &str = "Turn finished: the watcher now skips ignored folders (perf marker).";
/// Last message the user typed, a few lines before the end.
const LAST_REQUEST: &str = "Please run the watcher tests again and tell me the result.";

// ================================================================================ measuring

/// CPU time used so far by the whole process (user + system), where the platform reports it.
fn process_cpu() -> Option<Duration> {
    #[cfg(unix)]
    {
        let mut usage = std::mem::MaybeUninit::<libc::rusage>::zeroed();
        // SAFETY: getrusage only writes the struct it is given.
        if unsafe { libc::getrusage(libc::RUSAGE_SELF, usage.as_mut_ptr()) } != 0 {
            return None;
        }
        // SAFETY: the successful call above initialized the struct.
        let usage = unsafe { usage.assume_init() };
        let time = |t: libc::timeval| {
            Duration::from_secs(t.tv_sec as u64) + Duration::from_micros(t.tv_usec as u64)
        };
        Some(time(usage.ru_utime) + time(usage.ru_stime))
    }
    #[cfg(not(unix))]
    None
}

/// Wall clock and process CPU at one moment.
struct Probe {
    wall: Instant,
    cpu: Option<Duration>,
}

impl Probe {
    fn now() -> Self {
        Self {
            wall: Instant::now(),
            cpu: process_cpu(),
        }
    }

    /// Prints `perf <name>_wall_s` and `perf <name>_cpu_s` for the parent to collect.
    fn report(&self, name: &str) {
        println!(
            "perf {name}_wall_s {:.3}",
            self.wall.elapsed().as_secs_f64()
        );
        if let (Some(start), Some(end)) = (self.cpu, process_cpu()) {
            println!("perf {name}_cpu_s {:.3}", (end - start).as_secs_f64());
        }
    }
}

fn env_u64(name: &str, default: u64) -> u64 {
    std::env::var(name)
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(default)
}

fn median(values: &mut [f64]) -> f64 {
    values.sort_by(f64::total_cmp);
    let mid = values.len() / 2;
    if values.len().is_multiple_of(2) {
        (values[mid - 1] + values[mid]) / 2.0
    } else {
        values[mid]
    }
}

// ================================================================================ transcript

/// Deterministic filler text: words only, so it never needs JSON escaping.
struct Filler(u64);

impl Filler {
    const WORDS: &'static [&'static str] = &[
        "watcher",
        "index",
        "cargo",
        "test",
        "passed",
        "warning",
        "src",
        "lib.rs",
        "error",
        "compiling",
        "finished",
        "the",
        "file",
        "changed",
        "line",
        "fn",
        "struct",
        "async",
        "await",
        "result",
        "ok",
        "store",
        "query",
        "chunk",
        "token",
        "path",
        "folder",
        "build",
        "debug",
        "release",
        "running",
        "memory",
        "project",
        "session",
        "value",
        "config",
    ];

    fn next(&mut self) -> u64 {
        self.0 = self
            .0
            .wrapping_mul(6364136223846793005)
            .wrapping_add(1442695040888963407);
        self.0 >> 33
    }

    /// About `bytes` of text, with an escaped newline every dozen words.
    fn text(&mut self, bytes: usize) -> String {
        let mut out = String::with_capacity(bytes + 16);
        let mut words = 0u32;
        while out.len() < bytes {
            let word = Self::WORDS[(self.next() as usize) % Self::WORDS.len()];
            out.push_str(word);
            words += 1;
            out.push_str(if words.is_multiple_of(12) { "\\n" } else { " " });
        }
        out
    }

    /// Between `min` and `min + spread` bytes of text.
    fn sized(&mut self, min: usize, spread: u64) -> String {
        let len = min + (self.next() % spread) as usize;
        self.text(len)
    }

    /// Mostly small tool outputs, sometimes very large ones (test logs, file reads).
    fn tool_output_len(&mut self) -> usize {
        match self.next() % 100 {
            0..=59 => 400 + (self.next() % 2_000) as usize,
            60..=89 => 3_000 + (self.next() % 12_000) as usize,
            _ => 20_000 + (self.next() % 60_000) as usize,
        }
    }
}

/// Writes a transcript in the `claude` hook source's JSONL format, of about `target` bytes. Most
/// lines are tool calls and tool results; the user's last typed message and the assistant's last
/// answer are at the end.
fn write_transcript(path: &Path, target: u64) -> std::io::Result<(u64, u64)> {
    let mut out = Lines {
        out: BufWriter::new(std::fs::File::create(path)?),
        bytes: 0,
        count: 0,
    };
    let mut filler = Filler(7);
    let mut seq = 0u64;
    let common = |seq: u64| {
        format!(
            "\"parentUuid\":\"00000000-0000-4000-8000-{:012x}\",\"isSidechain\":false,\
             \"userType\":\"external\",\"cwd\":\"/work/project\",\"sessionId\":\"perf-session\",\
             \"version\":\"2.0.0\",\"gitBranch\":\"main\",\
             \"uuid\":\"00000000-0000-4000-8000-{:012x}\",\"timestamp\":\"2026-12-22T10:00:00.000Z\"",
            seq.saturating_sub(1),
            seq
        )
    };
    let user_text = |seq: u64, text: &str| {
        format!(
            "{{{},\"type\":\"user\",\"message\":{{\"role\":\"user\",\"content\":\"{text}\"}}}}",
            common(seq)
        )
    };
    let assistant = |seq: u64, content: String| {
        format!(
            "{{{},\"type\":\"assistant\",\"requestId\":\"req_{seq:x}\",\"message\":{{\
             \"id\":\"msg_{seq:x}\",\"type\":\"message\",\"role\":\"assistant\",\
             \"model\":\"model\",\"content\":[{content}],\"stop_reason\":null,\
             \"usage\":{{\"input_tokens\":4,\"cache_read_input_tokens\":51234,\
             \"output_tokens\":312}}}}}}",
            common(seq)
        )
    };
    let tool_use = |seq: u64, command: &str| {
        format!(
            "{{\"type\":\"tool_use\",\"id\":\"toolu_{seq:x}\",\"name\":\"Bash\",\"input\":\
             {{\"command\":\"{command}\",\"description\":\"Run the step\"}}}}"
        )
    };
    let tool_result = |seq: u64, output: &str| {
        // The format keeps the output twice: in the message and in `toolUseResult`.
        format!(
            "{{{},\"type\":\"user\",\"message\":{{\"role\":\"user\",\"content\":[{{\
             \"tool_use_id\":\"toolu_{:x}\",\"type\":\"tool_result\",\"content\":\"{output}\",\
             \"is_error\":false}}]}},\"toolUseResult\":{{\"stdout\":\"{output}\",\"stderr\":\"\",\
             \"interrupted\":false,\"isImage\":false}}}}",
            common(seq),
            seq - 1
        )
    };
    let text_part = |text: &str| format!("{{\"type\":\"text\",\"text\":\"{text}\"}}");
    let tail_reserve = 64 * 1024;
    let mut calls = 0u64;
    while out.bytes + tail_reserve < target {
        if calls.is_multiple_of(40) {
            seq += 1;
            let request = filler.sized(80, 300);
            out.emit(user_text(seq, &request))?;
        }
        if calls.is_multiple_of(3) {
            seq += 1;
            let answer = filler.sized(200, 1_500);
            out.emit(assistant(seq, text_part(&answer)))?;
        }
        seq += 1;
        let command = filler.sized(30, 200);
        out.emit(assistant(seq, tool_use(seq, &command)))?;
        seq += 1;
        let len = filler.tool_output_len();
        out.emit(tool_result(seq, &filler.text(len)))?;
        calls += 1;
    }
    seq += 1;
    out.emit(user_text(seq, LAST_REQUEST))?;
    seq += 1;
    out.emit(assistant(seq, tool_use(seq, "cargo test -p cobalt-ingest")))?;
    seq += 1;
    out.emit(tool_result(seq, &filler.text(4_000)))?;
    seq += 1;
    out.emit(assistant(seq, text_part(LAST_ANSWER)))?;
    seq += 1;
    out.emit(format!(
        "{{{},\"type\":\"system\",\"subtype\":\"stop_hook_summary\",\"content\":\"ok\"}}",
        common(seq)
    ))?;
    out.out.flush()?;
    Ok((out.bytes, out.count))
}

/// Counts what goes into the transcript.
struct Lines {
    out: BufWriter<std::fs::File>,
    bytes: u64,
    count: u64,
}

impl Lines {
    fn emit(&mut self, line: String) -> std::io::Result<()> {
        self.bytes += line.len() as u64 + 1;
        self.count += 1;
        writeln!(self.out, "{line}")
    }
}

// ================================================================================ daemon

/// Deterministic bag-of-words vectors: no model download, negligible CPU.
struct BagOfWords(EmbeddingModelSpec);

impl BagOfWords {
    fn vector(text: &str) -> Vec<f32> {
        let mut v = vec![0f32; 384];
        for word in text.split(|c: char| !c.is_alphanumeric()) {
            let h = word.bytes().fold(1469598103934665603u64, |h, b| {
                (h ^ u64::from(b)).wrapping_mul(1099511628211)
            });
            v[(h % 384) as usize] += 1.0;
        }
        let n = v.iter().map(|x| x * x).sum::<f32>().sqrt().max(1e-6);
        v.iter_mut().for_each(|x| *x /= n);
        v
    }
}

#[async_trait]
impl Embedder for BagOfWords {
    fn spec(&self) -> &EmbeddingModelSpec {
        &self.0
    }
    async fn embed_documents(&self, texts: &[String]) -> Result<Vec<Vec<f32>>> {
        Ok(texts.iter().map(|t| Self::vector(t)).collect())
    }
    async fn embed_query(&self, text: &str) -> Result<Vec<f32>> {
        Ok(Self::vector(text))
    }
}

/// Forwards every turn end the daemon announces.
struct TurnEnds(mpsc::UnboundedSender<CliActivity>);

impl EventSink for TurnEnds {
    fn mcp_activity(&self, _: &McpActivity) {}
    fn memory_changed(&self, _: &MemoryChanged) {}
    fn read_only_changed(&self, _: bool) {}
    fn firewall_blocked(&self, _: &str, _: &str) {}
    fn agent_archived(&self, _: &str, _: &str, _: usize) {}
    fn cli_activity(&self, activity: &CliActivity) {
        if activity.kind == CliActivityKind::TurnEnd {
            let _ = self.0.send(activity.clone());
        }
    }
}

async fn daemon(home: &Path) -> (Arc<Daemon>, mpsc::UnboundedReceiver<CliActivity>) {
    let base = SqliteStore::open_at(home.join("cobalt.db")).await.unwrap();
    let config = Arc::new(ConfigManager::load(Arc::new(base.clone())).await.unwrap());
    let spec = Catalog::builtin()
        .unwrap()
        .model("multilingual-e5-small")
        .unwrap()
        .spec
        .clone();
    let tokens = Arc::new(TiktokenCounter::new(TokenEncoding::Cl100kBase));
    let store = base
        .with_sqlite_vec(Arc::new(BagOfWords(spec)), tokens.clone())
        .await
        .unwrap();
    let (send, ends) = mpsc::unbounded_channel();
    let daemon = Daemon::new(
        Arc::new(store),
        config,
        tokens,
        home.to_path_buf(),
        Arc::new(TurnEnds(send)),
    );
    (daemon, ends)
}

fn stop_payload(session: &str, transcript: &Path, project: &Path) -> serde_json::Value {
    json!({
        "hook_event_name": "Stop",
        "session_id": session,
        "transcript_path": transcript,
        "cwd": project,
        "stop_hook_active": false,
    })
}

/// A file edit earlier in the turn, so the turn end also leaves its automatic handoff.
async fn edit(daemon: &Daemon, project: &Path, session: &str) {
    let env = HookEnvelope {
        source: "claude".into(),
        cwd: Some(project.to_string_lossy().into_owned()),
        payload: json!({
            "hook_event_name": "PostToolUse",
            "session_id": session,
            "tool_name": "Edit",
            "tool_input": { "file_path": project.join("src/lib.rs") },
        }),
    };
    daemon.handle_hook(env).await.unwrap();
}

async fn next_turn_end(ends: &mut mpsc::UnboundedReceiver<CliActivity>) -> CliActivity {
    tokio::time::timeout(Duration::from_secs(1800), ends.recv())
        .await
        .expect("the daemon never finished the turn end")
        .unwrap()
}

// ================================================================================ tests

#[test]
#[ignore = "writes a large transcript and measures for minutes; see the module docs"]
fn turn_end_cost() {
    let base = match std::env::var_os("COBALT_PERF_TMP") {
        Some(dir) => tempfile::tempdir_in(dir).unwrap(),
        None => tempfile::tempdir().unwrap(),
    };
    let transcript = base.path().join("transcript.jsonl");
    let target = env_u64("COBALT_PERF_TRANSCRIPT_MB", 300) * 1024 * 1024;
    let written = Instant::now();
    let (bytes, lines) = write_transcript(&transcript, target).unwrap();
    eprintln!(
        "transcript: {:.1} MiB, {lines} lines, written in {:.1} s",
        bytes as f64 / 1048576.0,
        written.elapsed().as_secs_f64()
    );
    let mut results: BTreeMap<String, Vec<f64>> = BTreeMap::new();
    for run in 0..env_u64("COBALT_PERF_RUNS", 3) {
        let home = base.path().join(format!("home-{run}"));
        let project = base.path().join(format!("project-{run}"));
        std::fs::create_dir_all(&home).unwrap();
        std::fs::create_dir_all(project.join("src")).unwrap();
        let output = Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "child_turn_end", "--ignored", "--nocapture"])
            .env("COBALT_HOME", &home)
            .env(ENV_TRANSCRIPT, &transcript)
            .env(ENV_PROJECT, &project)
            .output()
            .unwrap();
        let stdout = String::from_utf8_lossy(&output.stdout);
        assert!(
            output.status.success(),
            "{stdout}\n{}",
            String::from_utf8_lossy(&output.stderr)
        );
        for (key, value) in stdout.lines().filter_map(|line| {
            let (key, value) = line.strip_prefix("perf ")?.split_once(' ')?;
            Some((key.to_owned(), value.trim().parse::<f64>().ok()?))
        }) {
            eprintln!("run {run}: {key} = {value}");
            results.entry(key).or_default().push(value);
        }
    }
    eprintln!("--- median of each value ---");
    for (key, values) in &mut results {
        let runs = values.clone();
        eprintln!("{key:<34} {:>10.3}   runs {runs:?}", median(values));
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "child process of turn_end_cost"]
async fn child_turn_end() {
    let Some(transcript) = std::env::var_os(ENV_TRANSCRIPT).map(PathBuf::from) else {
        return;
    };
    let home = PathBuf::from(std::env::var_os("COBALT_HOME").unwrap());
    let project = PathBuf::from(std::env::var_os(ENV_PROJECT).unwrap());
    let (daemon, mut ends) = daemon(&home).await;

    // 1. In-process.
    edit(&daemon, &project, "direct").await;
    let probe = Probe::now();
    let env = HookEnvelope {
        source: "claude".into(),
        cwd: Some(project.to_string_lossy().into_owned()),
        payload: stop_payload("direct", &transcript, &project),
    };
    daemon.handle_hook(env).await.unwrap();
    probe.report("direct");
    let end = next_turn_end(&mut ends).await;
    assert!(
        end.detail
            .as_deref()
            .unwrap_or_default()
            .contains("perf marker"),
        "wrong last answer: {:?}",
        end.detail
    );

    // 2. Through the local socket, from a separate hook client process.
    let _socket = SocketServer::start(daemon.clone()).await.unwrap();
    edit(&daemon, &project, "socket").await;
    let payload = stop_payload("socket", &transcript, &project).to_string();
    let probe = Probe::now();
    let client = tokio::spawn(
        tokio::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "child_hook_client", "--ignored", "--nocapture"])
            .current_dir(&project)
            .env("COBALT_HOME", &home)
            .env(ENV_PAYLOAD, payload)
            .output(),
    );
    next_turn_end(&mut ends).await;
    probe.report("socket_daemon");
    let output = client.await.unwrap().unwrap();
    let stdout = String::from_utf8_lossy(&output.stdout);
    assert!(output.status.success(), "{stdout}");
    let client_wall = stdout
        .lines()
        .find_map(|line| line.strip_prefix("perf client_wall_s "))
        .unwrap();
    println!("perf socket_client_wall_s {client_wall}");
    let queue = home.join(cobalt_core::paths::HOOK_QUEUE_FILE);
    let queued = queue.exists();
    println!("perf socket_client_queued {}", u8::from(queued));

    // 3. The queued copy is handled again when Cobalt next starts.
    if queued {
        let probe = Probe::now();
        daemon.replay_hook_queue().await;
        probe.report("replay");
        next_turn_end(&mut ends).await;
    }
}

#[tokio::test]
#[ignore = "child process of child_turn_end"]
async fn child_hook_client() {
    let Ok(payload) = std::env::var(ENV_PAYLOAD) else {
        return;
    };
    let home = PathBuf::from(std::env::var_os("COBALT_HOME").unwrap());
    let start = Instant::now();
    cobalt_mcp::capture::run_hook(&home, "claude", Some(payload))
        .await
        .unwrap();
    println!("perf client_wall_s {:.3}", start.elapsed().as_secs_f64());
}
