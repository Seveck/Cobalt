//! CPU baseline of the file watcher. Each run is a fresh child process with its own temporary
//! `COBALT_HOME`, so its process CPU time covers only the watcher. A run measures:
//! - `initial_*`: indexing a project of ~5000 small source files and the watcher's first scan;
//! - `idle_*`: the watched project with nothing changing (60 s);
//! - `storm_*`: another process creates 20000 files under `node_modules/`, `build/` and `.cxx/`
//!   (what a big Android or Node build writes) plus 200 new source files under `src/`. Reports
//!   the CPU until the watcher settles, how many of those files became documents and, on
//!   Linux, the inotify watches before and after;
//! - `post_storm_idle_*`: nothing changing again (30 s).
//!
//! On Linux, `<window>_thread_<name>_cpu_s` splits a window's CPU by thread name; threads that
//! exited during the window (idle blocking-pool threads) are missing there, not in `_cpu_s`.
//! Prefer the CPU numbers: wall time also counts other programs using the machine. A run can
//! take tens of minutes when the storm's files get indexed.
//!
//! COBALT_PERF_TMP=<folder on a real disk> \
//!   cargo test -p cobalt-ingest --test cpu_baseline watcher_cost -- --ignored --nocapture
//!
//! Optional: COBALT_PERF_RUNS (default 2), COBALT_PERF_FILES (5000), COBALT_PERF_IDLE_S (60).
//! COBALT_PERF_STORM_STEP=n creates only every n-th storm file, for a shorter run.
#![allow(clippy::unwrap_used, clippy::expect_used)]

use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};

use async_trait::async_trait;
use cobalt_core::engine::EmbeddingModelSpec;
use cobalt_core::enums::{HardwareTier, TokenEncoding};
use cobalt_core::error::Result;
use cobalt_core::model::NewProject;
use cobalt_core::traits::{
    Embedder, IngestService as _, ProjectRepository, SourceDocumentRepository,
};
use cobalt_core::transfer::IngestRequest;
use cobalt_embeddings::{TiktokenCounter, default_model_spec};
use cobalt_ingest::IngestService;
use cobalt_store::SqliteStore;

const ENV_DIR: &str = "COBALT_PERF_DIR";
const ENV_STORM: &str = "COBALT_PERF_STORM";
/// Settled: no watcher progress, no busy CPU and no file creation for this long.
const QUIET: Duration = Duration::from_secs(10);
/// CPU over the last two seconds above this many cores counts as busy.
const BUSY_CORES: f64 = 0.5;
const SAMPLE: Duration = Duration::from_millis(250);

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

/// CPU time of each live thread of this process, by thread id (Linux; empty elsewhere).
fn thread_cpu() -> HashMap<u64, (String, Duration)> {
    let mut threads = HashMap::new();
    #[cfg(target_os = "linux")]
    for task in std::fs::read_dir("/proc/self/task")
        .into_iter()
        .flatten()
        .flatten()
    {
        let Ok(tid) = task.file_name().to_string_lossy().parse::<u64>() else {
            continue;
        };
        let name = std::fs::read_to_string(task.path().join("comm")).unwrap_or_default();
        let Some(nanos) = std::fs::read_to_string(task.path().join("schedstat"))
            .ok()
            .and_then(|stat| stat.split_whitespace().next()?.parse().ok())
        else {
            continue;
        };
        threads.insert(tid, (name.trim().to_owned(), Duration::from_nanos(nanos)));
    }
    threads
}

/// Prints the CPU each thread name used since `before` (threads that exited are not counted).
fn report_threads(window: &str, before: &HashMap<u64, (String, Duration)>) {
    let mut by_name: BTreeMap<String, f64> = BTreeMap::new();
    for (tid, (name, cpu)) in thread_cpu() {
        let start = before.get(&tid).map_or(Duration::ZERO, |(_, cpu)| *cpu);
        let name: String = name
            .chars()
            .map(|c| if c.is_ascii_alphanumeric() { c } else { '_' })
            .collect();
        *by_name.entry(name).or_default() += cpu.saturating_sub(start).as_secs_f64();
    }
    for (name, secs) in by_name.into_iter().filter(|(_, secs)| *secs >= 0.01) {
        println!("perf {window}_thread_{name}_cpu_s {secs:.3}");
    }
}

/// inotify watches held by this process, from `/proc/self/fdinfo` (Linux only).
fn inotify_watches() -> Option<usize> {
    #[cfg(target_os = "linux")]
    {
        let mut total = 0;
        for fd in std::fs::read_dir("/proc/self/fd").ok()?.flatten() {
            let target = std::fs::read_link(fd.path()).unwrap_or_default();
            if target.as_os_str() == "anon_inode:inotify" {
                let info = Path::new("/proc/self/fdinfo").join(fd.file_name());
                let info = std::fs::read_to_string(info).unwrap_or_default();
                total += info
                    .lines()
                    .filter(|l| l.starts_with("inotify wd:"))
                    .count();
            }
        }
        Some(total)
    }
    #[cfg(not(target_os = "linux"))]
    None
}

/// Wall clock and process CPU at one moment.
#[derive(Clone, Copy)]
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

    /// Prints `perf <name>_wall_s`, `perf <name>_cpu_s` and `perf <name>_cpu_pct` (of one core)
    /// from this probe to `end`.
    fn report_until(&self, end: Probe, name: &str) {
        let wall = (end.wall - self.wall).as_secs_f64();
        println!("perf {name}_wall_s {wall:.3}");
        if let (Some(start), Some(stop)) = (self.cpu, end.cpu) {
            let cpu = stop.saturating_sub(start).as_secs_f64();
            println!("perf {name}_cpu_s {cpu:.3}");
            println!("perf {name}_cpu_pct {:.2}", 100.0 * cpu / wall.max(1e-9));
        }
    }

    fn report(&self, name: &str) {
        self.report_until(Probe::now(), name);
    }
}

/// When the watcher last reported progress or changed memories.
struct Activity {
    base: Instant,
    events: AtomicU64,
    last_ms: AtomicU64,
}

impl Activity {
    fn touch(&self) {
        self.events.fetch_add(1, Ordering::Relaxed);
        let ms = self.base.elapsed().as_millis() as u64;
        self.last_ms.fetch_max(ms, Ordering::Relaxed);
    }

    fn last(&self) -> Instant {
        self.base + Duration::from_millis(self.last_ms.load(Ordering::Relaxed))
    }
}

/// Samples the process until nothing happened for [`QUIET`]: no watcher progress, `busy()`
/// false and CPU over the last two seconds under [`BUSY_CORES`]. Returns the probe at the last
/// activity and whether `COBALT_PERF_SETTLE_LIMIT_S` (default two hours) ran out first.
async fn settle(
    activity: &Activity,
    start: Probe,
    mut busy: impl FnMut() -> bool,
) -> (Probe, bool) {
    let limit = Duration::from_secs(env_u64("COBALT_PERF_SETTLE_LIMIT_S", 7200));
    let mut samples = vec![start];
    let mut last_busy = start;
    loop {
        tokio::time::sleep(SAMPLE).await;
        let now = Probe::now();
        let window = samples
            .iter()
            .rev()
            .find(|p| now.wall - p.wall >= Duration::from_secs(2))
            .copied();
        let cpu_busy = match (window, now.cpu) {
            (
                Some(Probe {
                    wall,
                    cpu: Some(cpu),
                }),
                Some(cpu_now),
            ) => (cpu_now - cpu).as_secs_f64() / (now.wall - wall).as_secs_f64() > BUSY_CORES,
            _ => false,
        };
        samples.push(now);
        if busy() || cpu_busy {
            last_busy = now;
        } else if activity.last() > last_busy.wall {
            let at = activity.last();
            last_busy = samples
                .iter()
                .find(|p| p.wall >= at)
                .copied()
                .unwrap_or(now);
        }
        if now.wall - last_busy.wall >= QUIET {
            return (last_busy, false);
        }
        if now.wall - start.wall >= limit {
            return (now, true);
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

// ================================================================================ files

/// Lines of plausible source text, different for every `seed`.
fn text(seed: usize, bytes: usize) -> String {
    let mut out = String::with_capacity(bytes + 64);
    let mut line = 0;
    while out.len() < bytes {
        line += 1;
        out.push_str(&format!(
            "    let value_{seed}_{line} = compute(\"item {seed}\", {line}, {});\n",
            seed.wrapping_mul(31).wrapping_add(line) % 997
        ));
    }
    out
}

/// The watched project: `files` small source files in folders of 50.
fn write_project(root: &Path, files: usize) {
    for index in 0..files {
        let folder = root.join(format!("src/module_{}", index / 50));
        std::fs::create_dir_all(&folder).unwrap();
        let (ext, body) = match index % 4 {
            0 => (
                "rs",
                format!("pub fn item_{index}() {{\n{}}}\n", text(index, 500)),
            ),
            1 => (
                "ts",
                format!("export function item{index}() {{\n{}}}\n", text(index, 500)),
            ),
            2 => ("py", format!("def item_{index}():\n{}\n", text(index, 450))),
            _ => (
                "md",
                format!(
                    "# Notes {index}\n\nDecision {index}: {}\n",
                    text(index, 400)
                ),
            ),
        };
        std::fs::write(folder.join(format!("file_{index}.{ext}")), body).unwrap();
    }
}

/// Every file the storm creates: (area, path). 8000 under node_modules/, 6000 under build/,
/// 6000 under .cxx/ and 200 new source files under src/.
fn storm_paths(root: &Path) -> Vec<(&'static str, PathBuf)> {
    let mut paths = Vec::new();
    for package in 0..400 {
        let dir = root.join(format!("node_modules/pkg-{package}"));
        for name in [
            "package.json",
            "README.md",
            "index.js",
            "index.d.ts",
            "LICENSE",
        ] {
            paths.push(("node_modules", dir.join(name)));
        }
        for module in 0..10 {
            paths.push(("node_modules", dir.join(format!("lib/m{module}.js"))));
        }
        for module in 0..5 {
            paths.push(("node_modules", dir.join(format!("lib/m{module}.d.ts"))));
        }
    }
    let build = root.join("build");
    for feature in 0..100 {
        let classes = format!("intermediates/javac/debug/classes/com/example/f{feature}");
        let generated = format!("generated/source/buildConfig/debug/com/example/f{feature}");
        for class in 0..30 {
            paths.push(("build", build.join(format!("{classes}/C{class}.class"))));
        }
        for class in 0..15 {
            paths.push(("build", build.join(format!("{generated}/G{class}.java"))));
        }
        for merger in 0..10 {
            let file = format!("intermediates/incremental/debug/f{feature}/merger{merger}.xml");
            paths.push(("build", build.join(file)));
        }
        for model in 0..5 {
            let file = format!("intermediates/cxx/Debug/h{feature}/logs/model{model}.json");
            paths.push(("build", build.join(file)));
        }
    }
    for abi in ["arm64-v8a", "armeabi-v7a", "x86", "x86_64"] {
        let dir = root.join(format!(".cxx/Debug/3x4b5c6d/{abi}"));
        for name in [
            "compile_commands.json",
            "build.ninja",
            "CMakeCache.txt",
            "cmake_install.cmake",
            "rules.ninja",
        ] {
            paths.push((".cxx", dir.join(name)));
        }
        for target in 0..100 {
            let file = format!(".cmake/api/v1/reply/target-t{target}.json");
            paths.push((".cxx", dir.join(file)));
        }
        for name in [
            "CMakeCCompiler.cmake",
            "CMakeCXXCompiler.cmake",
            "CMakeSystem.cmake",
        ] {
            paths.push((".cxx", dir.join("CMakeFiles/3.22.1").join(name)));
        }
        for source in 0..696 {
            let object = format!("CMakeFiles/native-lib.dir/src/s{source}.cpp.o");
            paths.push((".cxx", dir.join(&object)));
            paths.push((".cxx", dir.join(format!("{object}.d"))));
        }
    }
    for index in 0..200 {
        let file = format!("src/storm/feature_{index}.rs");
        paths.push(("src", root.join(file)));
    }
    let step = env_u64("COBALT_PERF_STORM_STEP", 1).max(1) as usize;
    paths.into_iter().step_by(step).collect()
}

/// Contents shaped like the real file: binaries for objects/classes, big JSON for
/// compile_commands.json, dependency lists, generated code.
fn storm_content(path: &Path, seed: usize) -> Vec<u8> {
    let name = path.file_name().unwrap().to_string_lossy();
    let entry = |n: usize| {
        format!(
            "{{\"directory\":\"/work/app/.cxx/Debug\",\"command\":\"clang++ -O0 -g -fPIC -c \
             src/s{n}.cpp -o CMakeFiles/native-lib.dir/src/s{n}.cpp.o\",\"file\":\"src/s{n}.cpp\"}}"
        )
    };
    if name.ends_with(".o") || name.ends_with(".class") {
        let mut bytes = vec![0u8; 2048];
        bytes[..4].copy_from_slice(&[0xca, 0xfe, 0xba, 0xbe]);
        bytes[8..16].copy_from_slice(&(seed as u64).to_le_bytes());
        return bytes;
    }
    let body = if name == "compile_commands.json" {
        format!(
            "[\n{}\n]\n",
            (0..200).map(entry).collect::<Vec<_>>().join(",\n")
        )
    } else if name.ends_with(".json") {
        format!(
            "{{\"name\":\"target-{seed}\",\"sources\":[{}]}}\n",
            (0..20).map(entry).collect::<Vec<_>>().join(",")
        )
    } else if name.ends_with(".d") {
        let headers: String = (0..40)
            .map(|h| format!(" /ndk/sysroot/usr/include/h{h}_{seed}.h \\\n"))
            .collect();
        format!("CMakeFiles/native-lib.dir/src/s{seed}.cpp.o: src/s{seed}.cpp \\\n{headers}")
    } else if name == "CMakeCache.txt" || name.ends_with(".ninja") {
        text(seed, 20_000)
    } else if name.ends_with(".rs") {
        format!("pub fn storm_{seed}() {{\n{}}}\n", text(seed, 600))
    } else {
        text(seed, 300 + seed % 700)
    };
    body.into_bytes()
}

// ================================================================================ watcher

struct ConstantEmbedder(EmbeddingModelSpec);

#[async_trait]
impl Embedder for ConstantEmbedder {
    fn spec(&self) -> &EmbeddingModelSpec {
        &self.0
    }
    async fn embed_documents(&self, texts: &[String]) -> Result<Vec<Vec<f32>>> {
        Ok(vec![vec![1.0, 0.0]; texts.len()])
    }
    async fn embed_query(&self, _: &str) -> Result<Vec<f32>> {
        Ok(vec![1.0, 0.0])
    }
}

async fn setup(dir: &Path) -> (Arc<SqliteStore>, IngestService, Arc<Activity>) {
    let mut spec = default_model_spec(HardwareTier::Eco);
    spec.dimensions = 2;
    let tokens = Arc::new(TiktokenCounter::new(TokenEncoding::Cl100kBase));
    let store = Arc::new(
        SqliteStore::open_at(dir.join("cobalt.db"))
            .await
            .unwrap()
            .with_sqlite_vec(Arc::new(ConstantEmbedder(spec)), tokens.clone())
            .await
            .unwrap(),
    );
    let activity = Arc::new(Activity {
        base: Instant::now(),
        events: AtomicU64::new(0),
        last_ms: AtomicU64::new(0),
    });
    let (progress, changes) = (activity.clone(), activity.clone());
    let ingest = IngestService::with_sqlite_store(store.clone(), tokens).with_watcher_callbacks(
        Arc::new(move |_| progress.touch()),
        Arc::new(move |_| changes.touch()),
    );
    (store, ingest, activity)
}

// ================================================================================ tests

#[test]
#[ignore = "creates ~25000 files and measures for minutes; see the module docs"]
fn watcher_cost() {
    let base = match std::env::var_os("COBALT_PERF_TMP") {
        Some(dir) => tempfile::tempdir_in(dir).unwrap(),
        None => tempfile::tempdir().unwrap(),
    };
    let mut results: BTreeMap<String, Vec<f64>> = BTreeMap::new();
    for run in 0..env_u64("COBALT_PERF_RUNS", 2) {
        let dir = base.path().join(format!("run-{run}"));
        let home = dir.join("home");
        std::fs::create_dir_all(&home).unwrap();
        let output = Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "child_watcher", "--ignored", "--nocapture"])
            .env("COBALT_HOME", &home)
            .env(ENV_DIR, &dir)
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
        let _ = std::fs::remove_dir_all(&dir);
    }
    eprintln!("--- median of each value ---");
    for (key, values) in &mut results {
        let runs = values.clone();
        eprintln!("{key:<44} {:>10.3}   runs {runs:?}", median(values));
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "child process of watcher_cost"]
async fn child_watcher() {
    let Some(dir) = std::env::var_os(ENV_DIR).map(PathBuf::from) else {
        return;
    };
    // The watcher also watches the Cobalt home: never the user's real one.
    let home = cobalt_core::paths::cobalt_home().unwrap();
    assert!(
        home.starts_with(&dir),
        "COBALT_HOME must be the run's temporary home"
    );
    let dir = dunce::canonicalize(&dir).unwrap();
    let root = dir.join("project");
    let files = env_u64("COBALT_PERF_FILES", 5000) as usize;
    write_project(&root, files);
    let (store, ingest, activity) = setup(&dir).await;
    let project = store
        .create_project(NewProject {
            name: "Perf".into(),
            root_path: Some(root.to_string_lossy().into_owned()),
            color_hex: None,
        })
        .await
        .unwrap();
    let probe = Probe::now();
    let request = IngestRequest {
        paths: vec![root.to_string_lossy().into_owned()],
        project_id: Some(project.id),
        watch: true,
        mark_reusable: false,
        ocr: false,
    };
    let report = ingest
        .ingest_paths(request, Arc::new(|_| {}))
        .await
        .unwrap();
    assert!(report.errors.is_empty(), "{:?}", report.errors);
    probe.report("initial_index");
    let probe = Probe::now();
    ingest.start_watcher().await.unwrap();
    let (settled, timed_out) = settle(&activity, probe, || false).await;
    probe.report_until(settled, "initial_watch_settle");
    println!("perf initial_watch_timed_out {}", u8::from(timed_out));
    let watched = store.list_watched().await.unwrap().len();
    println!("perf watched_docs_before {watched}");

    // Idle: nothing changes.
    let idle = Duration::from_secs(env_u64("COBALT_PERF_IDLE_S", 60));
    let (probe, threads, events) = (
        Probe::now(),
        thread_cpu(),
        activity.events.load(Ordering::Relaxed),
    );
    tokio::time::sleep(idle).await;
    probe.report("idle");
    report_threads("idle", &threads);
    let idle_events = activity.events.load(Ordering::Relaxed) - events;
    println!("perf idle_watcher_events {idle_events}");

    // Storm: a build writes thousands of files from another process.
    if let Some(watches) = inotify_watches() {
        println!("perf inotify_watches_before {watches}");
    }
    let (probe, threads) = (Probe::now(), thread_cpu());
    let mut creator = Command::new(std::env::current_exe().unwrap())
        .args(["--exact", "child_storm", "--ignored", "--nocapture"])
        .env(ENV_STORM, &root)
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut created = None;
    let (settled, timed_out) = settle(&activity, probe, || {
        if created.is_none() && creator.try_wait().unwrap().is_some() {
            created = Some(Probe::now());
        }
        created.is_none()
    })
    .await;
    let output = creator.wait_with_output().unwrap();
    assert!(output.status.success());
    let stdout = String::from_utf8_lossy(&output.stdout);
    print!(
        "{}",
        stdout
            .lines()
            .filter(|l| l.starts_with("perf "))
            .map(|l| format!("{l}\n"))
            .collect::<String>()
    );
    probe.report_until(created.unwrap(), "storm_during_creation");
    probe.report_until(settled, "storm_until_settled");
    println!("perf storm_timed_out {}", u8::from(timed_out));
    report_threads("storm", &threads);
    if let Some(watches) = inotify_watches() {
        println!("perf inotify_watches_after {watches}");
    }

    // Idle again, with whatever the storm left watched or indexed.
    let probe = Probe::now();
    tokio::time::sleep(Duration::from_secs(30)).await;
    probe.report("post_storm_idle");

    let mut indexed: BTreeMap<&str, (usize, usize)> = BTreeMap::new();
    for (area, path) in storm_paths(&root) {
        let doc = store
            .find_source_document_by_path(&path.to_string_lossy())
            .await
            .unwrap();
        let entry = indexed.entry(area).or_default();
        entry.0 += 1;
        entry.1 += usize::from(doc.is_some());
    }
    for (area, (created, docs)) in indexed {
        let area = area.trim_start_matches('.');
        println!("perf created_{area} {created}");
        println!("perf indexed_{area} {docs}");
    }
    let watched = store.list_watched().await.unwrap().len();
    println!("perf watched_docs_after {watched}");
    ingest.stop_watcher().await.unwrap();
}

#[test]
#[ignore = "child process of child_watcher"]
fn child_storm() {
    let Some(root) = std::env::var_os(ENV_STORM).map(PathBuf::from) else {
        return;
    };
    let start = Instant::now();
    for (seed, (_, path)) in storm_paths(&root).into_iter().enumerate() {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, storm_content(&path, seed)).unwrap();
    }
    println!("perf storm_create_s {:.3}", start.elapsed().as_secs_f64());
}
