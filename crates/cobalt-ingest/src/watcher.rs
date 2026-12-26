use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};

use cobalt_core::enums::MemoryChangeKind;
use cobalt_core::error::{CobaltError, Result};
use cobalt_core::ids::Id;
use cobalt_core::model::{MemoryChanged, SourceDocument};
use cobalt_core::paths::MEMORY_IGNORE_FILE;
use cobalt_core::traits::ProgressSink;
use cobalt_core::transfer::{INGEST_STAGE_READING, IngestIssue, IngestProgress, IngestRequest};
use notify::event::{CreateKind, RemoveKind};
use notify::{Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use tokio::sync::mpsc;
use tokio::task::JoinHandle;

use crate::Context;
use crate::documents::{INGEST_CLIENT, IgnoreMatchers, document_priority, is_missing_path, issue};
use crate::jobs::{Cancellation, Progress};

const DEBOUNCE: Duration = Duration::from_millis(300);
const MAX_DEBOUNCE: Duration = Duration::from_secs(1);
/// How often failed paths are retried and the store's watch generation is checked.
const REFRESH: Duration = Duration::from_secs(2);
/// How often the watched set is reread even without a change signal: it catches writes the
/// store cannot report (another process on the same database), retries folders that could not
/// be watched and rereads ignore rules that live outside watched folders.
const FULL_REFRESH: Duration = Duration::from_secs(60);
const STATS_LOG_EVERY: Duration = Duration::from_secs(60);

macro_rules! watcher_stats {
    ($($(#[doc = $doc:literal])* $field:ident),* $(,)?) => {
        /// Counters of the background file watcher since the ingest service was created.
        #[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
        pub struct WatcherStats {
            $($(#[doc = $doc])* pub $field: u64,)*
        }

        impl WatcherStats {
            pub(crate) fn since(&self, earlier: &Self) -> Self {
                Self { $($field: self.$field.saturating_sub(earlier.$field),)* }
            }
        }

        #[derive(Default)]
        pub(crate) struct Stats {
            $($field: AtomicU64,)*
        }

        impl Stats {
            pub(crate) fn snapshot(&self) -> WatcherStats {
                WatcherStats { $($field: self.$field.load(Ordering::Relaxed),)* }
            }
        }
    };
}

watcher_stats! {
    /// File system events delivered by the operating system.
    events_received,
    /// Events dropped before queueing (reads, or every path excluded by the ignore rules).
    events_dropped,
    /// Events lost because the queue was full; each one forces a full rescan.
    queue_overflows,
    /// Reconciliations that checked every watched path.
    full_rescans,
    /// Reconciliations of changed paths, full rescans included.
    reconcile_runs,
    /// Total time spent in reconciliations.
    reconcile_millis,
    /// Files created or updated by reconciliations.
    files_indexed,
    /// Full reads of the watched set from the database.
    watched_list_loads,
    /// Rebuilds of the event filter (watched paths and project roots).
    filter_rebuilds,
}

impl WatcherStats {
    fn is_quiet(&self) -> bool {
        self.events_received == 0 && self.reconcile_runs == 0 && self.filter_rebuilds == 0
    }
}

fn count(counter: &AtomicU64, amount: u64) {
    counter.fetch_add(amount, Ordering::Relaxed);
}

#[derive(Clone, Default)]
pub(crate) struct Callbacks {
    pub(crate) progress: Option<ProgressSink<IngestProgress>>,
    pub(crate) memory_changed: Option<ProgressSink<MemoryChanged>>,
}

impl Callbacks {
    pub(crate) fn changed(&self, kind: MemoryChangeKind, memory_ids: Vec<Id>) {
        if !memory_ids.is_empty()
            && let Some(sink) = &self.memory_changed
        {
            sink(MemoryChanged {
                kind,
                memory_ids,
                source_client: Some(INGEST_CLIENT.into()),
            });
        }
    }
}

pub(crate) struct WatchTask {
    cancellation: Cancellation,
    handle: Option<JoinHandle<()>>,
    location_backfill: Option<JoinHandle<()>>,
}

impl WatchTask {
    pub(crate) async fn stop(mut self) {
        self.cancellation.cancel();
        if let Some(handle) = self.handle.take() {
            let _ = handle.await;
        }
        if let Some(handle) = self.location_backfill.take() {
            let _ = handle.await;
        }
    }
}

impl Drop for WatchTask {
    fn drop(&mut self) {
        self.cancellation.cancel();
    }
}

fn watcher_error(error: notify::Error) -> CobaltError {
    CobaltError::Storage(format!("file watcher: {error}"))
}

fn ignore_rule_root(path: &Path) -> Option<&Path> {
    if path
        .file_name()
        .is_some_and(|name| name == MEMORY_IGNORE_FILE || name == ".gitignore")
    {
        return path.parent();
    }
    if path.ends_with(".git/info/exclude") {
        return path.ancestors().nth(3);
    }
    None
}

/// Paths whose change can make the compiled ignore rules stale.
fn changes_ignore_rules(path: &Path) -> bool {
    // Creating or removing a repository changes the folder its rules apply from.
    ignore_rule_root(path).is_some() || path.file_name().is_some_and(|name| name == ".git")
}

fn watched_paths(docs: &[SourceDocument]) -> HashMap<PathBuf, Option<Id>> {
    docs.iter()
        .map(|doc| (PathBuf::from(&doc.file_path), doc.project_id))
        .collect()
}

async fn project_roots(context: &Context, docs: &[SourceDocument]) -> HashMap<Id, PathBuf> {
    let mut roots = HashMap::new();
    let projects: HashSet<_> = docs.iter().filter_map(|doc| doc.project_id).collect();
    for id in projects {
        match context.store.get_project(id).await {
            Ok(Some(project)) => {
                if let Some(root) = project.root_path {
                    roots.insert(id, root.into());
                }
            }
            Ok(None) => {}
            Err(error) => context.watch_issue(issue(Path::new("watcher"), error)),
        }
    }
    roots
}

struct EventFilter {
    watched: HashMap<PathBuf, Option<Id>>,
    project_roots: HashMap<Id, PathBuf>,
    /// Compiled rules, kept until a rule file changes (or a full refresh or rescan).
    ignores: IgnoreMatchers,
}

impl EventFilter {
    fn filter_paths(&mut self, event: &mut Event, global: Option<&Path>) {
        if event.paths.iter().any(|path| changes_ignore_rules(path)) {
            self.ignores = IgnoreMatchers::default();
        }
        event.paths.retain(|path| {
            let rule_root = ignore_rule_root(path);
            if self.watched.contains_key(path)
                || (path
                    .file_name()
                    .is_some_and(|name| name == MEMORY_IGNORE_FILE)
                    && rule_root == global)
            {
                return true;
            }
            let root = path
                .ancestors()
                .find_map(|ancestor| self.watched.get(ancestor))
                .and_then(Option::as_ref)
                .and_then(|project| self.project_roots.get(project))
                .map(PathBuf::as_path);
            let (path, is_dir) = if let Some(root) = rule_root {
                (root, true)
            } else {
                let is_dir = match event.kind {
                    EventKind::Create(CreateKind::Folder)
                    | EventKind::Remove(RemoveKind::Folder) => true,
                    EventKind::Create(CreateKind::File) | EventKind::Remove(RemoveKind::File) => {
                        false
                    }
                    _ => path.symlink_metadata().map_or_else(
                        // An untyped rename can refer to a directory that has already moved.
                        |_| true,
                        |metadata| metadata.is_dir(),
                    ),
                };
                (path.as_path(), is_dir)
            };
            // Let reconciliation report invalid rules instead of losing file changes.
            !self
                .ignores
                .ignored(path, is_dir, root, global)
                .unwrap_or(false)
        });
    }
}

fn refresh(
    watcher: &mut RecommendedWatcher,
    previous: &mut HashMap<PathBuf, RecursiveMode>,
    docs: &[SourceDocument],
    global: Option<&Path>,
) -> Vec<IngestIssue> {
    let mut roots = HashMap::new();
    if !docs.is_empty()
        && let Some(global) = global.filter(|path| path.is_dir())
    {
        roots.insert(global.to_owned(), RecursiveMode::NonRecursive);
    }
    for doc in docs.iter().filter(|doc| doc.is_dir) {
        let path = Path::new(&doc.file_path);
        if path.is_dir() {
            roots.insert(path.to_owned(), RecursiveMode::Recursive);
        }
    }
    for doc in docs {
        let path = Path::new(&doc.file_path);
        if path
            .ancestors()
            .skip(1)
            .any(|parent| roots.get(parent) == Some(&RecursiveMode::Recursive))
        {
            continue;
        }
        if let Some(parent) = path.ancestors().skip(1).find(|parent| parent.is_dir()) {
            roots
                .entry(parent.to_owned())
                .or_insert(RecursiveMode::NonRecursive);
        }
    }
    for path in previous.keys().filter(|path| !roots.contains_key(*path)) {
        let _ = watcher.unwatch(path);
    }
    previous.retain(|path, _| roots.contains_key(path));
    let mut issues = Vec::new();
    for (path, mode) in roots {
        if previous.get(&path) != Some(&mode) {
            if previous.remove(&path).is_some() {
                let _ = watcher.unwatch(&path);
            }
            match watcher.watch(&path, mode) {
                Ok(()) => {
                    previous.insert(path, mode);
                }
                Err(error) => issues.push(issue(&path, watcher_error(error))),
            }
        }
    }
    issues
}

/// The watched set as last read from the store, and the filter built from it.
struct WatchedSet {
    docs: Vec<SourceDocument>,
    /// The store's watch generation the documents reflect.
    generation: u64,
    filter: Arc<Mutex<EventFilter>>,
}

impl WatchedSet {
    async fn load(context: &Context, cancellation: &Cancellation) -> Result<Self> {
        let (docs, generation) = list_watched(context, cancellation).await?;
        let filter = EventFilter {
            watched: watched_paths(&docs),
            project_roots: project_roots(context, &docs).await,
            ignores: IgnoreMatchers::default(),
        };
        Ok(Self {
            docs,
            generation,
            filter: Arc::new(Mutex::new(filter)),
        })
    }

    /// Rereads the watched set and queues newly watched paths no watched folder covers. The
    /// filter is rebuilt only when the watched paths or their project roots changed.
    async fn reload(
        &mut self,
        context: &Context,
        cancellation: &Cancellation,
        reset_ignores: bool,
        pending: &mut BTreeSet<PathBuf>,
    ) -> Result<()> {
        let (updated, generation) = list_watched(context, cancellation).await?;
        let previous: HashSet<_> = self
            .docs
            .iter()
            .map(|doc| (doc.id, doc.file_path.as_str()))
            .collect();
        let watched_roots: HashMap<_, _> = updated
            .iter()
            .filter(|doc| doc.is_dir)
            .map(|doc| (Path::new(&doc.file_path), doc.project_id))
            .collect();
        for doc in &updated {
            let path = Path::new(&doc.file_path);
            let covered = path
                .ancestors()
                .skip(1)
                .find_map(|parent| watched_roots.get(parent))
                .is_some_and(|project| *project == doc.project_id);
            if !covered && !previous.contains(&(doc.id, doc.file_path.as_str())) {
                pending.insert(path.to_owned());
            }
        }
        let same_paths = self.docs.len() == updated.len()
            && self.docs.iter().zip(&updated).all(|(old, new)| {
                old.file_path == new.file_path && old.project_id == new.project_id
            });
        let roots = project_roots(context, &updated).await;
        let lock = || self.filter.lock().unwrap_or_else(PoisonError::into_inner);
        let rebuild = !same_paths || lock().project_roots != roots;
        // Built outside the lock: the event callback waits on it.
        let watched = rebuild.then(|| watched_paths(&updated));
        let mut filter = lock();
        if let Some(watched) = watched {
            filter.watched = watched;
            filter.project_roots = roots;
            count(&context.watcher_stats.filter_rebuilds, 1);
        }
        if reset_ignores {
            filter.ignores = IgnoreMatchers::default();
        }
        drop(filter);
        self.docs = updated;
        self.generation = generation;
        Ok(())
    }
}

pub(crate) async fn start(context: Arc<Context>, callbacks: Callbacks) -> Result<WatchTask> {
    let cancellation = Cancellation::default();
    let mut watched = WatchedSet::load(&context, &cancellation).await?;
    context.seed_on_purpose(&watched.docs).await?;
    let event_filter = watched.filter.clone();
    let global = context.global_ignore.clone();
    let (event_tx, mut events) = mpsc::channel::<notify::Result<Event>>(1024);
    let overflow = Arc::new(AtomicBool::new(false));
    let overrun = overflow.clone();
    let counters = context.clone();
    let mut watcher = notify::recommended_watcher(move |mut event: notify::Result<Event>| {
        let stats = &counters.watcher_stats;
        count(&stats.events_received, 1);
        if let Ok(event) = &mut event {
            // Reads during reconciliation can generate more events than the queue can hold.
            if event.kind.is_access() {
                count(&stats.events_dropped, 1);
                return;
            }
            event_filter
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .filter_paths(event, global.as_deref());
            if event.paths.is_empty() && !event.need_rescan() {
                count(&stats.events_dropped, 1);
                return;
            }
        }
        if let Err(mpsc::error::TrySendError::Full(_)) = event_tx.try_send(event) {
            count(&stats.queue_overflows, 1);
            overrun.store(true, Ordering::Relaxed);
        }
    })
    .map_err(watcher_error)?;
    let mut roots = HashMap::new();
    for issue in refresh(
        &mut watcher,
        &mut roots,
        &watched.docs,
        context.global_ignore.as_deref(),
    ) {
        context.watch_issue(issue);
    }
    let task_cancellation = cancellation.clone();
    let location_backfill = tokio::spawn({
        let (context, cancellation) = (context.clone(), cancellation.clone());
        async move {
            if let Err(error) = context.backfill_locations(&cancellation).await
                && !matches!(error, CobaltError::Cancelled)
            {
                context.watch_issue(issue(Path::new("source locations"), error));
            }
        }
    });
    let handle = tokio::spawn(async move {
        let mut pending = BTreeSet::new();
        let mut tick = tokio::time::interval_at(tokio::time::Instant::now() + DEBOUNCE, DEBOUNCE);
        let mut last_refresh = tokio::time::Instant::now();
        let mut last_full_refresh = last_refresh;
        let mut last_event = last_refresh;
        let mut batch_started = None;
        let mut rescan = true;
        let mut retry = BTreeSet::new();
        let mut last_stats_log = last_refresh;
        let mut logged_stats = context.watcher_stats.snapshot();
        loop {
            tokio::select! {
                _ = task_cancellation.cancelled() => break,
                received = events.recv() => {
                    match received {
                        Some(Ok(event)) => {
                            rescan |= event.need_rescan();
                            if !event.paths.is_empty() {
                                last_event = tokio::time::Instant::now();
                                batch_started.get_or_insert(last_event);
                                pending.extend(event.paths);
                            }
                        }
                        Some(Err(error)) => {
                            context.watch_issue(issue(Path::new("watcher"), watcher_error(error)));
                            rescan = true;
                        }
                        None => break,
                    }
                }
                _ = tick.tick() => {
                    let refresh_due = last_refresh.elapsed() >= REFRESH;
                    let full_refresh = last_full_refresh.elapsed() >= FULL_REFRESH;
                    rescan |= overflow.swap(false, Ordering::Relaxed);
                    let batch_ready = batch_started.is_some() && (last_event.elapsed() >= DEBOUNCE
                        || batch_started.is_some_and(|start| start.elapsed() >= MAX_DEBOUNCE));
                    let changed = context.watch_generation() != watched.generation;
                    let reload = full_refresh || rescan || (changed && (refresh_due || batch_ready));
                    if reload {
                        // Lost events may have been rule changes.
                        let reset_ignores = full_refresh || rescan;
                        match watched.reload(&context, &task_cancellation, reset_ignores, &mut pending).await {
                            Ok(()) => {}
                            Err(CobaltError::Cancelled) => break,
                            Err(error) => context.watch_issue(issue(Path::new("watcher"), error)),
                        }
                        if full_refresh {
                            last_full_refresh = tokio::time::Instant::now();
                        }
                    }
                    if reload || batch_ready {
                        // Events may have created or removed watched folders or their parents.
                        let global = context.global_ignore.as_deref();
                        for issue in refresh(&mut watcher, &mut roots, &watched.docs, global) {
                            context.watch_issue(issue);
                        }
                    }
                    if refresh_due {
                        last_refresh = tokio::time::Instant::now();
                        pending.append(&mut retry);
                    }
                    if batch_ready || (batch_started.is_none() && (rescan || !pending.is_empty())) {
                        batch_started = None;
                        let paths = std::mem::take(&mut pending);
                        let full = std::mem::take(&mut rescan);
                        let started = Instant::now();
                        retry.extend(reconcile(&context, &watched.docs, paths, full, &task_cancellation, &callbacks).await);
                        let stats = &context.watcher_stats;
                        count(&stats.reconcile_runs, 1);
                        count(&stats.full_rescans, u64::from(full));
                        count(&stats.reconcile_millis, started.elapsed().as_millis() as u64);
                    }
                    if last_stats_log.elapsed() >= STATS_LOG_EVERY {
                        last_stats_log = tokio::time::Instant::now();
                        let current = context.watcher_stats.snapshot();
                        let recent = current.since(&logged_stats);
                        if !recent.is_quiet() {
                            tracing::debug!(?recent, total = ?current, "file watcher activity");
                        }
                        logged_stats = current;
                    }
                }
            }
        }
    });
    Ok(WatchTask {
        cancellation,
        handle: Some(handle),
        location_backfill: Some(location_backfill),
    })
}

/// Reads every watched document and the store's watch generation the list reflects.
///
/// Holds the ingest write lock: an ingest job marks the documents of a folder as watched one
/// write at a time while holding it, and a read in between would see a partly watched folder.
async fn list_watched(
    context: &Context,
    cancellation: &Cancellation,
) -> Result<(Vec<SourceDocument>, u64)> {
    let _write = tokio::select! {
        biased;
        _ = cancellation.cancelled() => return Err(CobaltError::Cancelled),
        guard = context.writes.lock() => guard,
    };
    // Read first: a write that commits after this read changes the generation again.
    let generation = context.watch_generation();
    let docs = context.store.list_watched().await?;
    count(&context.watcher_stats.watched_list_loads, 1);
    Ok((docs, generation))
}

struct WatchTarget {
    project_id: Option<Id>,
    folder_limited: bool,
    was_directory: Option<bool>,
}

async fn reconcile(
    context: &Context,
    docs: &[SourceDocument],
    paths: BTreeSet<PathBuf>,
    full: bool,
    cancellation: &Cancellation,
    callbacks: &Callbacks,
) -> BTreeSet<PathBuf> {
    let mut jobs = BTreeMap::new();
    let directories: BTreeMap<_, _> = docs
        .iter()
        .filter(|doc| doc.is_dir)
        .map(|doc| (Path::new(&doc.file_path), doc.project_id))
        .collect();
    let global_changed = context
        .global_ignore
        .as_ref()
        .is_some_and(|global| paths.contains(&global.join(MEMORY_IGNORE_FILE)));
    let ignore_roots: Vec<_> = paths
        .iter()
        .filter_map(|path| ignore_rule_root(path))
        .collect();
    for doc in docs {
        let watched = Path::new(&doc.file_path);
        // The innermost watched folder above this path (ancestors go from nearest to farthest).
        let owner = watched
            .ancestors()
            .skip(1)
            .find_map(|parent| directories.get(parent));
        let inherited = owner.is_some();
        if full
            || global_changed
            || ignore_roots.iter().any(|parent| {
                watched.starts_with(parent) || (doc.is_dir && parent.starts_with(watched))
            })
            || watched.ancestors().any(|path| paths.contains(path))
        {
            jobs.insert(
                watched.to_owned(),
                WatchTarget {
                    // A file belongs to the innermost watched folder's project, even if an
                    // outer folder's walk stored it under its own project before.
                    project_id: match (doc.is_dir, owner) {
                        (false, Some(project)) => *project,
                        _ => doc.project_id,
                    },
                    folder_limited: inherited,
                    was_directory: Some(doc.is_dir),
                },
            );
        }
    }
    for path in paths {
        if ignore_rule_root(&path).is_some() || !super::documents::eligible(&path, None) {
            continue;
        }
        if let Some(project) = path
            .ancestors()
            .skip(1)
            .find_map(|parent| directories.get(parent))
        {
            jobs.entry(path).or_insert(WatchTarget {
                project_id: *project,
                folder_limited: true,
                was_directory: None,
            });
        }
    }
    let mut retry = BTreeSet::new();
    if jobs.is_empty() || cancellation.check().is_err() {
        return retry;
    }
    let first = jobs
        .first_key_value()
        .map(|(path, target)| (path.clone(), target.project_id));
    let project_id = first
        .as_ref()
        .and_then(|(_, project)| *project)
        .filter(|project| {
            jobs.values()
                .all(|target| target.project_id == Some(*project))
        });
    let first_path = first.as_ref().and_then(|(path, _)| path.to_str());
    let mut jobs: Vec<_> = jobs.into_iter().collect();
    // Walk directories before their files. Missing or excluded files still need their own
    // reconciliation because a directory walk does not report them as processed.
    jobs.sort_by_cached_key(|(path, target)| {
        if target.was_directory == Some(true) || path.is_dir() {
            0
        } else {
            1 + document_priority(path)
        }
    });
    let scheduled: HashSet<_> = jobs.iter().map(|(path, _)| path.clone()).collect();
    let _ = context
        .jobs
        .run(
            first_path,
            project_id,
            Some(cancellation),
            callbacks.progress.clone(),
            |_| false,
            async |cancellation, progress| {
                let mut failed = false;
                let mut reconciled_files = HashMap::new();
                let mut pruned_paths = HashSet::new();
                let mut total = jobs.len() as u64;
                let mut processed = 0;
                let mut updated_documents = 0;
                let mut inserted_chunks = 0;
                for (path, target) in jobs {
                    cancellation.check()?;
                    if pruned_paths.contains(&path)
                        || reconciled_files.get(&path) == Some(&target.project_id)
                    {
                        processed += 1;
                        progress.finish(processed, total);
                        continue;
                    }
                    progress.document(&path, processed, total, INGEST_STAGE_READING);
                    let result = reconcile_path(
                        context,
                        &path,
                        target,
                        &cancellation,
                        callbacks,
                        &progress,
                        &mut reconciled_files,
                    )
                    .await;
                    match result {
                        Err(CobaltError::Cancelled) => return Err(CobaltError::Cancelled),
                        Err(error) => {
                            context.watch_issue(issue(&path, error));
                            retry.insert(path);
                            failed = true;
                        }
                        Ok((pruned, documents, chunks)) => {
                            updated_documents += documents;
                            inserted_chunks += chunks;
                            let added = pruned
                                .iter()
                                .filter(|path| !scheduled.contains(*path))
                                .count() as u64;
                            total += added;
                            processed += added;
                            pruned_paths.extend(pruned);
                        }
                    }
                    processed += 1;
                    progress.finish(processed, total);
                }
                count(&context.watcher_stats.files_indexed, updated_documents);
                if (updated_documents > 1 || inserted_chunks >= 512)
                    && let Err(error) = context
                        .watcher_store()?
                        .finish_bulk_job(inserted_chunks)
                        .await
                {
                    context.watch_issue(issue(Path::new(""), error));
                    failed = true;
                }
                if failed {
                    Err(CobaltError::Storage("watcher reconciliation failed".into()))
                } else {
                    Ok(())
                }
            },
        )
        .await;
    retry
}

async fn reconcile_path(
    context: &Context,
    path: &Path,
    target: WatchTarget,
    cancellation: &Cancellation,
    callbacks: &Callbacks,
    progress: &Progress,
    reconciled_files: &mut HashMap<PathBuf, Option<Id>>,
) -> Result<(Vec<PathBuf>, u64, u64)> {
    let missing = match path.symlink_metadata() {
        Err(error) if is_missing_path(&error) => true,
        Err(error) => return Err(error.into()),
        Ok(metadata) if target.was_directory == Some(true) && !metadata.is_dir() => {
            return Ok((Vec::new(), 0, 0));
        }
        Ok(metadata) if target.was_directory == Some(false) && metadata.is_dir() => {
            retire(context, path, "file excluded", cancellation, callbacks).await?;
            if !target.folder_limited {
                return Ok((Vec::new(), 0, 0));
            }
            false
        }
        Ok(_) => false,
    };
    if missing && target.was_directory != Some(false) {
        retire(context, path, "file deleted", cancellation, callbacks).await?;
        return Ok((Vec::new(), 0, 0));
    }
    let req = IngestRequest {
        paths: vec![path.to_string_lossy().into_owned()],
        project_id: target.project_id,
        watch: true,
        mark_reusable: false,
        ocr: true,
    };
    let outcome = context
        .ingest_watched(
            req,
            target.folder_limited,
            cancellation,
            callbacks,
            progress,
            reconciled_files,
        )
        .await?;
    let report = outcome.report;
    let excluded = outcome.pruned.is_empty()
        && report.skipped_ignored == 1
        && report.errors.is_empty()
        && report.documents_created + report.documents_updated + report.documents_unchanged == 0;
    for issue in report.errors {
        context.watch_issue(issue);
    }
    if missing && outcome.pruned.is_empty() {
        retire(context, path, "file deleted", cancellation, callbacks).await?;
    } else if excluded {
        retire(context, path, "file excluded", cancellation, callbacks).await?;
    }
    Ok((
        outcome.pruned,
        report.documents_created + report.documents_updated,
        report.memories_created,
    ))
}

async fn retire(
    context: &Context,
    path: &Path,
    reason: &'static str,
    cancellation: &Cancellation,
    callbacks: &Callbacks,
) -> Result<()> {
    let _write = tokio::select! {
        biased;
        _ = cancellation.cancelled() => return Err(CobaltError::Cancelled),
        guard = context.writes.lock() => guard,
    };
    context.archive_watched_path(path, reason, callbacks).await
}

impl Context {
    fn watch_generation(&self) -> u64 {
        self.sqlite
            .as_ref()
            .map_or(0, |store| store.watch_generation())
    }

    pub(crate) fn watcher_store(&self) -> Result<&cobalt_store::SqliteStore> {
        self.sqlite.as_deref().ok_or_else(|| {
            CobaltError::Unsupported(
                "atomic file watching requires IngestService::with_sqlite_store".into(),
            )
        })
    }

    pub(crate) async fn archive_watched_path(
        &self,
        path: &Path,
        reason: &'static str,
        callbacks: &Callbacks,
    ) -> Result<()> {
        if reason == "file deleted" {
            match path.symlink_metadata() {
                Err(error) if is_missing_path(&error) => {}
                Err(error) => return Err(error.into()),
                Ok(_) => {
                    // An editor may have recreated the file while reconciliation was running.
                    return Err(CobaltError::Conflict(
                        "watched path reappeared during indexing".into(),
                    ));
                }
            }
        }
        let archived = self
            .watcher_store()?
            .archive_watched_file(super::documents::path_string(path)?, reason)
            .await?;
        callbacks.changed(MemoryChangeKind::Archived, archived);
        Ok(())
    }
}
