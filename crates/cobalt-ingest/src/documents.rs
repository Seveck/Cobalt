use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::io::Read;
use std::ops::Range;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use cobalt_core::config::AppSettings;
use cobalt_core::enums::{
    MemoryCategory, MemoryChangeKind, MemoryStatus, PastLifeSource, ProposalKind, SourceType,
    WriteAction,
};
use cobalt_core::error::{CobaltError, Result};
use cobalt_core::ids::Id;
use cobalt_core::memoryignore::MemoryIgnore;
use cobalt_core::model::{
    GraphQuery, Memory, MemoryPatch, NewMemory, NewMemoryProposal, NewSourceDocument,
    SourceDocument, SourceLocation,
};
use cobalt_core::scrubber::scrub;
use cobalt_core::traits::{OcrEngine, ProgressSink, SnapshotRepository, TokenCounter};
use cobalt_core::transfer::*;
use cobalt_store::DOCUMENT_EMBED_BATCH;
use sha2::{Digest, Sha256};

use crate::jobs::{Cancellation, Progress};
use crate::locations::{PageStarts, Positions, RedactionOffsets};
use crate::{Context, ocr, past_life, watcher::Callbacks};

/// Label of the single restore point taken before repairing chunks cut mid-word. Each repair
/// version needs its own label, or an older repair's restore point would count as this one's.
const REPAIR_SNAPSHOT_LABEL: &str = "Before repairing document chunks (v2)";

pub(crate) const INGEST_CLIENT: &str = "cobalt-ingest";
const PAST_LIFE_CLIENT: &str = "cobalt-past-life";
pub(crate) const MAX_DOCUMENT_BYTES: u64 = 128 * 1024 * 1024;
/// Folder walks: data and unknown text formats (CSV, logs, SQL and JSON dumps…) above this
/// are almost always generated, so they stay out unless the user imports them on purpose.
pub(crate) const MAX_FOLDER_FILE_BYTES: u64 = 2 * 1024 * 1024;
/// Folder walks: prose and source code may be larger, as long as it doesn't look generated.
/// 4 MiB holds a long book; more is rarely hand-written and takes minutes to chunk and embed.
const MAX_FOLDER_TEXT_BYTES: u64 = 4 * 1024 * 1024;
/// Folder walks: text extracted from a PDF or an image. The file itself may be large (scans,
/// pictures); what counts for the memory is how much text it holds.
const MAX_FOLDER_EXTRACTED_BYTES: u64 = 4 * 1024 * 1024;
const SNIFF_BYTES: usize = 8 * 1024;

pub(crate) fn digest(bytes: &[u8]) -> String {
    hex::encode(Sha256::digest(bytes))
}

/// Only real credentials count in a path. Random-looking folder names (macOS temp folders,
/// hashes, UUIDs) and an e-mail in a folder name (Google Drive on macOS) are normal paths.
pub(crate) fn path_has_credential(path: &str) -> bool {
    scrub(path).redactions.iter().any(|r| {
        !matches!(
            r.kind,
            cobalt_core::scrubber::SecretKind::HighEntropy
                | cobalt_core::scrubber::SecretKind::Email
        )
    })
}

/// A path as shown in progress and error reports: hidden only when it holds a credential.
pub(crate) fn display_path(path: &str) -> String {
    if path_has_credential(path) {
        scrub(path).text
    } else {
        path.to_owned()
    }
}

pub(crate) fn path_string(path: &Path) -> Result<String> {
    let path = path
        .to_str()
        .ok_or_else(|| CobaltError::InvalidInput("file path must be Unicode".into()))?;
    if path_has_credential(path) {
        return Err(CobaltError::Sandbox(
            "source path contains redacted information".into(),
        ));
    }
    Ok(path.to_owned())
}

pub(crate) fn is_missing_path(error: &std::io::Error) -> bool {
    matches!(
        error.kind(),
        std::io::ErrorKind::NotFound | std::io::ErrorKind::NotADirectory
    )
}

pub(crate) fn issue(path: &Path, error: CobaltError) -> IngestIssue {
    IngestIssue {
        path: display_path(&path.to_string_lossy()),
        message: scrub(&error.to_string()).text,
    }
}

#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
enum BoundaryKind {
    Whitespace,
    Sentence,
    Line,
    Paragraph,
}

struct Boundary {
    end: usize,
    next: usize,
    kind: BoundaryKind,
}

// Group whitespace so indentation and CRLF stay together, including blank lines with spaces.
fn boundaries(text: &str, limit: usize) -> impl Iterator<Item = Boundary> {
    let mut chars = text.char_indices().peekable();
    let mut sentence_end = false;
    std::iter::from_fn(move || {
        while let Some((end, ch)) = chars.next() {
            if end > limit {
                return None;
            }
            if !ch.is_whitespace() {
                if !matches!(ch, '"' | '\'' | '»' | '”' | '’' | ')' | ']' | '`') {
                    sentence_end = matches!(ch, '.' | '?' | '!' | '…' | '。' | '？' | '！');
                }
                continue;
            }
            let mut lines = usize::from(ch == '\n');
            while let Some(&(_, ch)) = chars.peek().filter(|(_, ch)| ch.is_whitespace()) {
                lines += usize::from(ch == '\n');
                chars.next();
            }
            let next = chars.peek().map_or(text.len(), |&(offset, _)| offset);
            let kind = match lines {
                2.. => BoundaryKind::Paragraph,
                1 => BoundaryKind::Line,
                _ if sentence_end => BoundaryKind::Sentence,
                _ => BoundaryKind::Whitespace,
            };
            sentence_end = false;
            return Some(Boundary { end, next, kind });
        }
        None
    })
}

fn chunk_end(counter: &dyn TokenCounter, text: &str, max: usize, covered: usize) -> Option<usize> {
    let mut window = text.len().min(max.saturating_mul(32));
    while !text.is_char_boundary(window) {
        window -= 1;
    }
    // A byte cap is only a performance hint. Give the next whole word a chance to fit.
    if !text[..window].chars().any(char::is_whitespace) {
        window = text.find(char::is_whitespace).unwrap_or(text.len());
    }
    let prefix = counter.truncate(&text[..window], max);
    if prefix.len() == text.len() && counter.count(text) <= max {
        return Some(text.len());
    }
    let mut candidates: Vec<_> = boundaries(text, prefix.len())
        .filter(|b| b.end > covered)
        .collect();
    candidates.sort_unstable_by_key(|b| std::cmp::Reverse((b.kind, b.end)));
    candidates
        .into_iter()
        .find(|b| counter.count(&text[..b.end]) <= max)
        .map(|b| b.end)
}

fn overlap_start(counter: &dyn TokenCounter, chunk: &str, max: usize) -> usize {
    if max == 0 {
        return chunk.len();
    }
    let candidates: Vec<_> = boundaries(chunk, chunk.len()).collect();
    candidates
        .iter()
        .rev()
        .take_while(|b| counter.count(&chunk[b.next..]) <= max)
        .max_by_key(|b| (b.kind, std::cmp::Reverse(b.next)))
        .map_or(chunk.len(), |b| b.next)
}

pub(crate) fn chunks(
    counter: &dyn TokenCounter,
    text: &str,
    max: usize,
    overlap: usize,
    cancellation: &Cancellation,
) -> Result<Vec<String>> {
    Ok(chunk_ranges(counter, text, max, overlap, cancellation)?
        .into_iter()
        .map(|range| text[range].to_owned())
        .collect())
}

fn chunk_ranges(
    counter: &dyn TokenCounter,
    source: &str,
    max: usize,
    overlap: usize,
    cancellation: &Cancellation,
) -> Result<Vec<Range<usize>>> {
    if max == 0 {
        return Err(CobaltError::InvalidInput(
            "maximum chunk size is zero".into(),
        ));
    }
    let mut result = Vec::new();
    let mut covered = 0;
    let source = source.trim_end();
    let mut text = source.trim_start();
    while !text.is_empty() {
        cancellation.check()?;
        let Some(end) = chunk_end(counter, text, max, covered) else {
            if covered != 0 {
                text = text[covered..].trim_start();
                covered = 0;
                continue;
            }
            return Err(CobaltError::InvalidInput(
                "chunk token limit cannot fit the next whole word".into(),
            ));
        };
        let chunk = &text[..end];
        let start = source.len() - text.len();
        result.push(start..start + end);
        if end == text.len() {
            break;
        }
        let start = overlap_start(counter, chunk, overlap.min(max - 1));
        covered = end - start;
        text = if covered == 0 {
            text[start..].trim_start()
        } else {
            &text[start..]
        };
    }
    Ok(result)
}

#[derive(Default)]
pub(crate) struct IgnoreMatchers {
    roots: HashMap<PathBuf, MemoryIgnore>,
    nested: HashMap<PathBuf, Nested>,
    git_roots: HashMap<PathBuf, Option<PathBuf>>,
}

/// What a folder below the project root adds to its rules.
struct Nested {
    rules: Option<MemoryIgnore>,
    /// The folder repeats files of the project; see [`is_own_worktree`].
    worktree: bool,
}

/// Whether a folder is a linked git worktree inside the checkout of its own repository, where
/// AI agents often put them (`.claude/worktrees/…`, `.worktrees/…`). It repeats the whole
/// project, so indexing it only fills the memory with copies. Submodules, worktrees next to the
/// checkout and those of a bare repository hold files of their own and are kept.
fn is_own_worktree(folder: &Path) -> bool {
    let link = folder.join(".git");
    if !link.is_file() {
        return false;
    }
    let Ok(text) = std::fs::read_to_string(&link) else {
        return false;
    };
    let Some(target) = text.trim().strip_prefix("gitdir:") else {
        return false;
    };
    // `<checkout>/.git/worktrees/<name>`, absolute or relative to the folder.
    let Ok(target) = dunce::canonicalize(folder.join(target.trim())) else {
        return false;
    };
    let mut parents = target.ancestors().skip(1);
    let (Some(worktrees), Some(git), Some(checkout)) =
        (parents.next(), parents.next(), parents.next())
    else {
        return false;
    };
    worktrees.ends_with("worktrees")
        && git.ends_with(".git")
        && git.join("index").is_file()
        && folder != checkout
        && dunce::canonicalize(folder).is_ok_and(|folder| folder.starts_with(checkout))
}

impl IgnoreMatchers {
    pub(crate) fn ignored(
        &mut self,
        path: &Path,
        is_dir: bool,
        project_root: Option<&Path>,
        global: Option<&Path>,
    ) -> Result<bool> {
        let mut ancestors: Vec<_> = path.ancestors().skip(1).collect();
        ancestors.reverse();
        let root = project_root
            .filter(|root| path.starts_with(root))
            .or_else(|| {
                let parent = path.parent()?;
                self.git_roots
                    .entry(parent.to_owned())
                    .or_insert_with(|| {
                        // Keep nested .gitignore files out of a detected repository's rules.
                        parent
                            .ancestors()
                            .find(|dir| {
                                let git = dir.join(".git");
                                git.is_file() || git.join("HEAD").is_file()
                            })
                            .or_else(|| {
                                parent.ancestors().find(|dir| {
                                    dir.join(".gitignore").is_file()
                                        || dir.join(".git/info/exclude").is_file()
                                })
                            })
                            .map(Path::to_owned)
                    })
                    .as_deref()
            })
            .unwrap_or_else(|| ancestors.first().copied().unwrap_or(path));
        if !self.roots.contains_key(root) {
            self.roots
                .insert(root.to_owned(), MemoryIgnore::for_root(root, global)?);
        }
        if self.roots[root].is_ignored(path, is_dir) {
            return Ok(true);
        }
        for ancestor in ancestors {
            if ancestor == root || !ancestor.starts_with(root) {
                continue;
            }
            if !self.nested.contains_key(ancestor) {
                let rules = ancestor
                    .join(cobalt_core::paths::MEMORY_IGNORE_FILE)
                    .is_file()
                    .then(|| MemoryIgnore::for_root(ancestor, None))
                    .transpose()?;
                let worktree = is_own_worktree(ancestor);
                self.nested
                    .insert(ancestor.to_owned(), Nested { rules, worktree });
            }
            let nested = &self.nested[ancestor];
            if nested.worktree
                || nested
                    .rules
                    .as_ref()
                    .is_some_and(|rules| rules.is_ignored(path, is_dir))
            {
                return Ok(true);
            }
        }
        Ok(is_dir && path != root && is_own_worktree(path))
    }
}

pub(crate) fn ignored(
    path: &Path,
    is_dir: bool,
    project_root: Option<&Path>,
    global: Option<&Path>,
) -> Result<bool> {
    IgnoreMatchers::default().ignored(path, is_dir, project_root, global)
}

#[derive(Default)]
struct Paths {
    files: BTreeMap<PathBuf, bool>,
    directories: BTreeSet<PathBuf>,
    scan_roots: BTreeSet<PathBuf>,
    ignored_files: BTreeSet<PathBuf>,
    issues: Vec<IngestIssue>,
    skipped: HashSet<PathBuf>,
    ignores: IgnoreMatchers,
}

fn collect(
    paths: Vec<String>,
    root: Option<&Path>,
    global: Option<&Path>,
    run: &IngestRun,
) -> Paths {
    let source = run.source;
    let mut result = Paths::default();
    let mut pending: Vec<_> = paths
        .into_iter()
        .map(|path| (PathBuf::from(path), true))
        .collect();
    let mut visited_directories = HashSet::new();
    while let Some((path, direct)) = pending.pop() {
        if run.cancellation.check().is_err() {
            break;
        }
        let explicit = direct && !run.folder_limited;
        let visit = (|| {
            let absolute = std::path::absolute(&path)?;
            let watch_path = direct && run.from_watcher;
            let metadata = match absolute.symlink_metadata() {
                Err(error) if watch_path && is_missing_path(&error) => {
                    if result.ignores.ignored(&absolute, false, root, global)? {
                        result.ignored_files.insert(absolute.clone());
                        result.skipped.insert(absolute);
                    }
                    return Ok(());
                }
                other => other?,
            };
            if metadata.is_symlink() || !(metadata.is_dir() || metadata.is_file()) {
                if watch_path && result.ignores.ignored(&absolute, false, root, global)? {
                    result.ignored_files.insert(absolute.clone());
                }
                result.skipped.insert(absolute);
                return Ok(());
            }
            let prune_dir = direct && source.is_none() && metadata.is_dir();
            let prune_file = watch_path && metadata.is_file();
            let candidate = metadata.is_file() && (explicit || eligible(&absolute, source));
            let conversations_zip = candidate && is_conversations_zip(&absolute, source);
            let known_binary = candidate && !conversations_zip && binary_extension(&absolute);
            let check_ignore = !known_binary || prune_file;
            let ignored_absolute = check_ignore
                && result
                    .ignores
                    .ignored(&absolute, metadata.is_dir(), root, global)?;
            if ignored_absolute && !(prune_dir || prune_file) {
                result.skipped.insert(absolute);
                return Ok(());
            }
            let path = dunce::canonicalize(&absolute)?;
            if run.from_watcher && path != absolute {
                result.skipped.insert(path);
                return Ok(());
            }
            if prune_dir {
                result.scan_roots.insert(path.clone());
            }
            if ignored_absolute
                || (check_ignore
                    && path != absolute
                    && result
                        .ignores
                        .ignored(&path, metadata.is_dir(), root, global)?)
            {
                if prune_file {
                    result.ignored_files.insert(path.clone());
                }
                result.skipped.insert(path);
                return Ok(());
            }
            path_string(&path)?;
            if metadata.is_dir() && !direct && run.nested_roots.contains(&path) {
                return Ok(());
            }
            if metadata.is_dir() {
                if prune_dir && !run.from_watcher {
                    result.directories.insert(path.clone());
                }
                if !visited_directories.insert(path.clone()) {
                    return Ok(());
                }
                let discovered = (result.files.len() + result.directories.len()) as u64;
                run.progress
                    .document(&path, 0, discovered, INGEST_STAGE_SCANNING);
                for entry in std::fs::read_dir(&path)? {
                    run.cancellation.check()?;
                    match entry {
                        Ok(entry) => pending.push((entry.path(), false)),
                        Err(error) => result.issues.push(issue(&path, error.into())),
                    }
                }
            } else if candidate {
                // Prefer the explicit-file limit when the same file was also reached by a walk.
                *result.files.entry(path).or_insert(false) |= explicit;
            }
            Ok(())
        })();
        match visit {
            Err(CobaltError::Cancelled) => break,
            Err(error) => result.issues.push(issue(&path, error)),
            Ok(()) => {}
        }
    }
    result
}

fn is_conversations_zip(path: &Path, source: Option<PastLifeSource>) -> bool {
    matches!(
        source,
        Some(PastLifeSource::ChatgptExport | PastLifeSource::ClaudeExport)
    ) && path
        .extension()
        .is_some_and(|extension| extension.eq_ignore_ascii_case("zip"))
}

fn binary_extension(path: &Path) -> bool {
    matches!(
        path.extension()
            .and_then(|extension| extension.to_str())
            .map(str::to_ascii_lowercase)
            .as_deref(),
        Some(
            "a" | "o"
                | "obj"
                | "lib"
                | "so"
                | "dll"
                | "dylib"
                | "exe"
                | "bin"
                | "class"
                | "jar"
                | "war"
                | "wasm"
                | "pyc"
                | "pyo"
                | "pack"
                | "db"
                | "sqlite"
                | "sqlite3"
                | "onnx"
                | "pt"
                | "pth"
                | "safetensors"
                | "parquet"
                | "zip"
                | "tar"
                | "gz"
                | "tgz"
                | "bz2"
                | "xz"
                | "zst"
                | "7z"
                | "rar"
                | "iso"
                | "mp4"
                | "mov"
                | "mkv"
                | "avi"
                | "webm"
                | "mp3"
                | "wav"
                | "ogg"
                | "flac"
                | "ico"
                | "woff"
                | "woff2"
                | "ttf"
                | "otf"
                | "psd"
                | "docx"
                | "xlsx"
                | "pptx"
        )
    )
}

pub(crate) fn eligible(path: &Path, source: Option<PastLifeSource>) -> bool {
    let name = path.file_name().and_then(|name| name.to_str());
    let kind = SourceType::from_path(path);
    match source {
        Some(PastLifeSource::ChatgptExport | PastLifeSource::ClaudeExport) => {
            name == Some("conversations.json")
        }
        Some(PastLifeSource::CursorRules) => name == Some(".cursorrules"),
        Some(PastLifeSource::ClaudeMd) => name == Some("CLAUDE.md"),
        Some(PastLifeSource::MarkdownFolder) => kind == SourceType::Md,
        None => name != Some(cobalt_core::paths::MEMORY_IGNORE_FILE),
    }
}

pub(crate) fn read_document(mut input: impl Read) -> Result<Vec<u8>> {
    let mut bytes = Vec::new();
    input
        .by_ref()
        .take(MAX_DOCUMENT_BYTES + 1)
        .read_to_end(&mut bytes)?;
    if bytes.len() as u64 > MAX_DOCUMENT_BYTES {
        return Err(CobaltError::InvalidInput(
            "document exceeds the ingestion size limit".into(),
        ));
    }
    Ok(bytes)
}

pub(crate) enum FileRead {
    Bytes(Vec<u8>),
    Skipped(CobaltError),
}

impl FileRead {
    fn unsupported(reason: &str) -> Self {
        Self::Skipped(CobaltError::Unsupported(reason.into()))
    }

    fn over_limit(limit: u64) -> Self {
        Self::Skipped(over_limit(limit))
    }
}

fn over_limit(limit: u64) -> CobaltError {
    CobaltError::InvalidInput(if limit == MAX_DOCUMENT_BYTES {
        "document exceeds the 128 MiB ingestion limit".to_owned()
    } else {
        format!(
            "document exceeds the {} MiB folder ingestion limit",
            limit / (1024 * 1024)
        )
    })
}

pub(crate) fn read_text_document(mut input: impl Read, limit: u64) -> Result<FileRead> {
    let mut input = input.by_ref().take(limit + 1);
    let mut bytes = Vec::with_capacity(SNIFF_BYTES);
    input
        .by_ref()
        .take(SNIFF_BYTES as u64)
        .read_to_end(&mut bytes)?;
    if bytes.contains(&0) {
        return Ok(FileRead::unsupported("binary document contains a NUL byte"));
    }
    if let Err(error) = std::str::from_utf8(&bytes)
        && (error.error_len().is_some() || bytes.len() < SNIFF_BYTES)
    {
        return Ok(FileRead::unsupported("document is not UTF-8 text"));
    }
    input.read_to_end(&mut bytes)?;
    if bytes.len() as u64 > limit {
        return Ok(FileRead::over_limit(limit));
    }
    if bytes[SNIFF_BYTES.min(bytes.len())..].contains(&0) {
        return Ok(FileRead::unsupported("binary document contains a NUL byte"));
    }
    // Validate the complete text too, including a code point split at the sniff boundary.
    if std::str::from_utf8(&bytes).is_err() {
        return Ok(FileRead::unsupported("document is not UTF-8 text"));
    }
    Ok(FileRead::Bytes(bytes))
}

/// Size limit for a file found while walking a folder (see the `MAX_FOLDER_*` constants).
fn folder_limit(kind: SourceType) -> u64 {
    match kind {
        SourceType::Pdf | SourceType::Image => MAX_DOCUMENT_BYTES,
        SourceType::Json | SourceType::Sql | SourceType::Other => MAX_FOLDER_FILE_BYTES,
        _ => MAX_FOLDER_TEXT_BYTES,
    }
}

/// Whether a file of this size can be over a folder limit: the size of a PDF or an image says
/// nothing about how much text it holds.
fn may_exceed_folder_limits(kind: SourceType, len: u64) -> bool {
    matches!(kind, SourceType::Pdf | SourceType::Image) || len > MAX_FOLDER_FILE_BYTES
}

/// Why a folder walk skips a file once its text is known; `None` when it stays.
fn folder_skip(kind: SourceType, file_len: u64, text: &str) -> Option<CobaltError> {
    if matches!(kind, SourceType::Pdf | SourceType::Image) {
        return (text.len() as u64 > MAX_FOLDER_EXTRACTED_BYTES).then(|| {
            CobaltError::InvalidInput(format!(
                "extracted text exceeds the {} MiB folder ingestion limit",
                MAX_FOLDER_EXTRACTED_BYTES / (1024 * 1024)
            ))
        });
    }
    let limit = folder_limit(kind);
    if file_len > limit {
        return Some(over_limit(limit));
    }
    (file_len > MAX_FOLDER_FILE_BYTES && looks_generated(text)).then(|| {
        CobaltError::Unsupported(
            "skipped generated text (minified or repeated lines); import it on its own to keep it"
                .into(),
        )
    })
}

/// True for text no one wrote by hand: minified or machine-joined files (very long lines) and
/// dumps made of the same few lines over and over. Only checked on large folder files.
pub(crate) fn looks_generated(text: &str) -> bool {
    let mut lines = 0usize;
    let mut unique = HashSet::new();
    for line in text.lines().map(str::trim).filter(|line| !line.is_empty()) {
        lines += 1;
        unique.insert(digest(line.as_bytes()));
    }
    if lines == 0 {
        return false;
    }
    text.len() / lines > 300 || unique.len() * 10 < lines * 3
}

pub(crate) fn read_file(
    path: &Path,
    kind: SourceType,
    explicit: bool,
    conversations_zip: bool,
    allow_folder_media: bool,
) -> Result<FileRead> {
    // A PDF with a text layer needs no OCR, so folders always read PDFs; scanned pages without
    // OCR end as a skip notice. Images are only worth reading with OCR.
    if !explicit && !allow_folder_media && kind == SourceType::Image
        || !conversations_zip && binary_extension(path)
    {
        return Ok(FileRead::unsupported(
            "binary document excluded by file extension",
        ));
    }
    let limit = if explicit {
        MAX_DOCUMENT_BYTES
    } else {
        folder_limit(kind)
    };
    if path.metadata()?.len() > limit {
        return Ok(FileRead::over_limit(limit));
    }
    let file = std::fs::File::open(path)?;
    if conversations_zip || matches!(kind, SourceType::Pdf | SourceType::Image) {
        let bytes = read_document(file.take(limit + 1))?;
        return Ok(if bytes.len() as u64 > limit {
            FileRead::over_limit(limit)
        } else {
            FileRead::Bytes(bytes)
        });
    }
    read_text_document(file, limit)
}

fn requested_ocr(enabled: bool, engine: Option<Arc<dyn OcrEngine>>) -> Result<Arc<dyn OcrEngine>> {
    if enabled {
        engine.ok_or_else(|| {
            CobaltError::Unsupported("OCR is not installed: install it in Settings → OCR".into())
        })
    } else {
        Err(CobaltError::Unsupported(
            "this document requires OCR, which is disabled for this import".into(),
        ))
    }
}

struct ExtractedText {
    text: String,
    category: MemoryCategory,
    pages: PageStarts,
}

impl ExtractedText {
    fn positions(&self, kind: SourceType) -> Positions<'_> {
        match kind {
            SourceType::Pdf => Positions::Pages(&self.pages),
            SourceType::Image => Positions::Unknown,
            _ => Positions::lines(&self.text),
        }
    }
}

fn text_from_bytes(
    bytes: &[u8],
    kind: SourceType,
    engine: Result<Arc<dyn OcrEngine>>,
    cancellation: &Cancellation,
    progress: &Progress,
) -> Result<ExtractedText> {
    let (text, pages) = match kind {
        SourceType::Image => {
            let engine = engine?;
            cancellation.check()?;
            progress.reading_units(0, 1);
            let text = engine.recognize(bytes)?;
            cancellation.check()?;
            progress.reading_units(1, 1);
            (text, Vec::new())
        }
        SourceType::Pdf => {
            let pdf = lopdf::Document::load_mem(bytes)
                .map_err(|err| CobaltError::InvalidInput(format!("invalid PDF: {err}")))?;
            let mut text = String::new();
            let mut pages = Vec::new();
            for number in pdf.get_pages().into_keys() {
                cancellation.check()?;
                let page = pdf.extract_text(&[number]).map_err(|err| {
                    CobaltError::InvalidInput(format!("cannot extract PDF text: {err}"))
                })?;
                if !page.is_empty() {
                    pages.push((text.len(), number));
                    text.push_str(&page);
                }
            }
            if !text.trim().is_empty() {
                return Ok(ExtractedText {
                    text,
                    category: category(kind),
                    pages,
                });
            }
            ocr::recognize_pdf(&pdf, engine?.as_ref(), cancellation, progress)?
        }
        _ => {
            let bytes = bytes.strip_prefix(&[0xef, 0xbb, 0xbf]).unwrap_or(bytes);
            if bytes.contains(&0) {
                return Err(CobaltError::Unsupported("binary document".into()));
            }
            let text = std::str::from_utf8(bytes)
                .map_err(|_| CobaltError::Unsupported("document is not UTF-8 text".into()))?;
            return Ok(ExtractedText {
                text: text.to_owned(),
                category: category(kind),
                pages: Vec::new(),
            });
        }
    };
    if text.trim().is_empty() {
        return Err(CobaltError::InvalidInput(
            "OCR found no text in this document".into(),
        ));
    }
    Ok(ExtractedText {
        text,
        category: MemoryCategory::Ocr,
        pages,
    })
}

fn category(kind: SourceType) -> MemoryCategory {
    match kind {
        SourceType::Note => MemoryCategory::Note,
        SourceType::Image => MemoryCategory::Ocr,
        SourceType::Md | SourceType::Pdf | SourceType::Other => MemoryCategory::Doc,
        _ => MemoryCategory::Code,
    }
}

pub(crate) fn document_priority(path: &Path) -> u8 {
    let in_docs = path
        .components()
        .any(|part| part.as_os_str().eq_ignore_ascii_case("docs"));
    match SourceType::from_path(path) {
        SourceType::Md => 0,
        SourceType::Note | SourceType::Pdf => 1,
        _ if in_docs => 1,
        _ => 2,
    }
}

fn chunk_limit(settings: &AppSettings) -> usize {
    settings
        .chunking
        .max_chunk_tokens
        .min(settings.firewall.max_tokens_per_memory) as usize
}

fn check_document_text(content: &str) -> Result<()> {
    if cobalt_core::firewall::looks_like_log_dump(content) {
        return Err(CobaltError::FirewallBlocked(
            "raw logs and stack traces require an atomic summary".into(),
        ));
    }
    Ok(())
}

#[derive(Clone, PartialEq, Eq)]
struct FileRevision {
    len: u64,
    modified: Option<std::time::SystemTime>,
    #[cfg(unix)]
    identity: (u64, u64, i64, i64),
}

impl FileRevision {
    fn read(path: &Path) -> Result<Self> {
        let meta = path.symlink_metadata()?;
        if !meta.is_file() {
            return Err(CobaltError::Conflict(
                "file replaced during indexing".into(),
            ));
        }
        #[cfg(unix)]
        use std::os::unix::fs::MetadataExt;
        Ok(Self {
            len: meta.len(),
            modified: meta.modified().ok(),
            #[cfg(unix)]
            identity: (meta.dev(), meta.ino(), meta.ctime(), meta.ctime_nsec()),
        })
    }

    fn reliable(&self) -> bool {
        #[cfg(unix)]
        {
            self.modified.is_some() && self.identity.3 != 0
        }
        #[cfg(not(unix))]
        {
            false
        }
    }

    fn verify(&self, path: &Path) -> Result<()> {
        if *self == Self::read(path)? && dunce::canonicalize(path)? == path {
            Ok(())
        } else {
            Err(CobaltError::Conflict("file changed during indexing".into()))
        }
    }
}

#[derive(Clone)]
pub(crate) struct IndexedRevision {
    file: FileRevision,
    hash: String,
    chunking: (usize, usize, bool, bool),
    chunks: Option<[u8; 32]>,
}

pub(crate) type RevisionCache = HashMap<PathBuf, IndexedRevision>;
const MAX_REVISIONS: usize = 1024;

fn chunk_fingerprint(mut hashes: Vec<&str>) -> [u8; 32] {
    hashes.sort_unstable();
    let mut digest = Sha256::new();
    for hash in hashes {
        digest.update(hash.as_bytes());
    }
    digest.finalize().into()
}

struct PreparedChunk {
    hash: String,
    category: MemoryCategory,
    content: String,
    snippet: Option<String>,
    location: Option<SourceLocation>,
}

struct FileInput {
    path: String,
    project_id: Option<Id>,
    branch: Id,
    kind: SourceType,
    reusable: bool,
    inherit_watch: bool,
    /// Uses the per-file size limit instead of the folder ones.
    lenient: bool,
    client: &'static str,
    file_hash: String,
    revision: FileRevision,
    total_tokens: usize,
    redactions: u64,
    contents: Vec<PreparedChunk>,
    preferences: Vec<String>,
}

#[derive(Clone, Default)]
struct IngestRun {
    cancellation: Cancellation,
    folder_limited: bool,
    from_watcher: bool,
    /// Roots of other projects inside the walked folders: each file belongs to the innermost
    /// project folder that contains it, so a walk of `~/app` leaves `~/app/api` (its own
    /// project) to that project instead of pulling its files back and forth.
    nested_roots: Vec<PathBuf>,
    source: Option<PastLifeSource>,
    progress: Progress,
    callbacks: Callbacks,
}

struct DocumentWork<'a> {
    req: &'a IngestRequest,
    settings: &'a AppSettings,
    branch: Id,
    run: &'a IngestRun,
    repair: Option<(&'a SourceDocument, &'a tokio::sync::OnceCell<()>)>,
}

#[derive(Default)]
pub(crate) struct IngestOutcome {
    pub(crate) report: IngestReport,
    pub(crate) pruned: Vec<PathBuf>,
}

// A legacy chunk must occur verbatim in the extracted source, and every occurrence
// must start inside a word. Repeated text at a valid boundary is ambiguous.
fn damaged_branches(text: &str, memories: &[Memory]) -> BTreeMap<Id, Id> {
    const PREFIX_BYTES: usize = 12;
    let mut prefixes: HashMap<&[u8], Vec<usize>> = HashMap::new();
    let mut matches = vec![(false, false); memories.len()];
    for (i, row) in memories.iter().enumerate() {
        let Some(first) = row.content.chars().next().filter(|&ch| word_character(ch)) else {
            continue;
        };
        if let Some(prefix) = row.content.as_bytes().get(..PREFIX_BYTES) {
            prefixes.entry(prefix).or_default().push(i);
        } else {
            let mut offset = 0;
            while let Some(found) = text[offset..].find(&row.content) {
                let start = offset + found;
                if !text[..start].ends_with(word_character) {
                    matches[i].1 = true;
                    break;
                }
                matches[i].0 = true;
                offset = start + first.len_utf8();
            }
        }
    }
    let mut inside = false;
    if !prefixes.is_empty() {
        for (start, ch) in text.char_indices() {
            if word_character(ch)
                && let Some(prefix) = text.as_bytes().get(start..start + PREFIX_BYTES)
                && let Some(candidates) = prefixes.get(prefix)
            {
                for &i in candidates {
                    if !matches[i].1 && text[start..].starts_with(&memories[i].content) {
                        matches[i].0 |= inside;
                        matches[i].1 |= !inside;
                    }
                }
            }
            inside = word_character(ch);
        }
    }
    memories
        .iter()
        .zip(matches)
        .filter_map(|(row, (inside, boundary))| {
            (inside && !boundary).then_some((row.branch_id, row.id))
        })
        .collect()
}

fn word_character(ch: char) -> bool {
    ch.is_alphanumeric() || ch == '_'
}

impl Context {
    pub(crate) async fn backfill_locations(&self, cancel: &Cancellation) -> Result<()> {
        let store = self.watcher_store()?;
        let mut after = None;
        loop {
            // Leave foreground jobs first claim on the ingest lock between files.
            tokio::select! {
                () = cancel.cancelled() => return Ok(()),
                () = tokio::time::sleep(std::time::Duration::from_millis(25)) => {}
            }
            let Ok(_write) = self.writes.try_lock() else {
                continue;
            };
            let Some(doc) = store.next_location_source(after).await? else {
                return Ok(());
            };
            after = Some(doc.id);
            let candidates = store.location_candidates(doc.id).await?;
            let path = PathBuf::from(&doc.file_path);
            let read_path = path.clone();
            let expected = doc.file_hash.clone();
            let kind = doc.source_type;
            let engine = requested_ocr(true, self.ocr_engine());
            let cancellation = cancel.clone();
            let recovered = self
                .prepare_document(true, kind == SourceType::Pdf && engine.is_ok(), move || {
                    cancellation.check()?;
                    let revision = FileRevision::read(&read_path)?;
                    revision.verify(&read_path)?;
                    let FileRead::Bytes(bytes) = read_file(&read_path, kind, true, false, true)?
                    else {
                        return Ok(None);
                    };
                    if expected.as_deref() != Some(digest(&bytes).as_str()) {
                        return Ok(None);
                    }
                    revision.verify(&read_path)?;
                    let extracted =
                        text_from_bytes(&bytes, kind, engine, &cancellation, &Progress::default())?;
                    drop(bytes);
                    let clean = scrub(&extracted.text);
                    let positions = extracted.positions(kind);
                    let offsets = RedactionOffsets::new(&clean.redactions);
                    let mut recovered = Vec::new();
                    for (id, hash, content) in candidates {
                        cancellation.check()?;
                        if let Some(start) = clean.text.find(&content)
                            && let Some(location) =
                                positions.location(start..start + content.len(), &offsets)
                        {
                            recovered.push((id, hash, location));
                        }
                    }
                    Ok(Some((revision, recovered)))
                })
                .await;
            if let Ok(Some((revision, recovered))) = recovered {
                cancel.check()?;
                store
                    .backfill_locations(doc, recovered, move || revision.verify(&path))
                    .await
                    .or_else(|error| match error {
                        CobaltError::Conflict(_) | CobaltError::Io(_) => Ok(()),
                        error => Err(error),
                    })?;
            }
        }
    }

    pub(crate) async fn rechunk_documents(&self, callbacks: Callbacks) -> Result<IngestReport> {
        let _write = self.writes.lock().await;
        let store = self.watcher_store()?;
        let settings = self.store.load_settings().await?;
        if settings.read_only {
            return Err(CobaltError::ReadOnly);
        }
        let branch = self.store.active_branch().await?.id;
        let backup = tokio::sync::OnceCell::new();
        let run = IngestRun {
            callbacks,
            ..Default::default()
        };
        let mut report = IngestReport::default();
        for doc in store.rechunk_candidates().await? {
            let path = PathBuf::from(&doc.file_path);
            let root = if let Some(project) = doc.project_id {
                self.store
                    .get_project(project)
                    .await?
                    .and_then(|p| p.root_path)
                    .map(PathBuf::from)
            } else {
                None
            };
            let global = self.global_ignore.clone();
            let checked = path.clone();
            let eligible = self
                .prepare_document(true, false, move || {
                    let file = checked.symlink_metadata().ok().is_some_and(|m| m.is_file())
                        && dunce::canonicalize(&checked).ok().as_ref() == Some(&checked);
                    Ok(file && !ignored(&checked, false, root.as_deref(), global.as_deref())?)
                })
                .await;
            match eligible {
                Ok(true) => {}
                Ok(false) => {
                    report.skipped_ignored += 1;
                    continue;
                }
                Err(error) => {
                    report.errors.push(issue(&path, error));
                    continue;
                }
            }
            let req = IngestRequest {
                paths: Vec::new(),
                project_id: doc.project_id,
                watch: doc.is_watched,
                mark_reusable: false,
                ocr: self.ocr_engine().is_some(),
            };
            let work = DocumentWork {
                req: &req,
                settings: &settings,
                branch,
                run: &run,
                repair: Some((&doc, &backup)),
            };
            if let Err(error) = self.process_file(&path, true, &work, &mut report).await {
                report.errors.push(issue(&path, error));
            }
        }
        if report.documents_updated > 0
            && let Err(error) = store.finish_bulk_job(report.memories_created).await
        {
            report.errors.push(issue(Path::new(""), error));
        }
        Ok(report)
    }

    pub(crate) async fn ingest(
        &self,
        req: IngestRequest,
        source: Option<PastLifeSource>,
        progress: ProgressSink<IngestProgress>,
    ) -> Result<IngestReport> {
        let first_path = req.paths.first().cloned();
        self.jobs
            .run(
                first_path.as_deref(),
                req.project_id,
                None,
                Some(progress),
                report_failed,
                async |cancellation, progress| {
                    Ok(self
                        .ingest_job(
                            req,
                            IngestRun {
                                cancellation,
                                source,
                                progress,
                                ..Default::default()
                            },
                            None,
                        )
                        .await?
                        .report)
                },
            )
            .await
    }

    pub(crate) async fn ingest_watched(
        &self,
        req: IngestRequest,
        folder_limited: bool,
        cancellation: &Cancellation,
        callbacks: &Callbacks,
        progress: &Progress,
        reconciled_files: &mut HashMap<PathBuf, Option<Id>>,
    ) -> Result<IngestOutcome> {
        self.ingest_job(
            req,
            IngestRun {
                cancellation: cancellation.clone(),
                from_watcher: true,
                folder_limited,
                callbacks: callbacks.clone(),
                progress: progress.within_path(),
                ..Default::default()
            },
            Some(reconciled_files),
        )
        .await
    }

    /// Root folders of the other projects that sit inside the folders this request walks.
    async fn nested_project_roots(&self, req: &IngestRequest) -> Result<Vec<PathBuf>> {
        let walked: Vec<PathBuf> = req
            .paths
            .iter()
            .filter_map(|p| std::path::absolute(p).ok())
            .map(|p| dunce::canonicalize(&p).unwrap_or(p))
            .collect();
        Ok(self
            .store
            .list_projects(true)
            .await?
            .into_iter()
            .filter(|stats| Some(stats.project.id) != req.project_id)
            .filter_map(|stats| stats.project.root_path.map(PathBuf::from))
            .map(|root| dunce::canonicalize(&root).unwrap_or(root))
            .filter(|root| walked.iter().any(|w| root != w && root.starts_with(w)))
            .collect())
    }

    async fn ingest_job(
        &self,
        req: IngestRequest,
        run: IngestRun,
        mut reconciled_files: Option<&mut HashMap<PathBuf, Option<Id>>>,
    ) -> Result<IngestOutcome> {
        let _write = tokio::select! {
            biased;
            _ = run.cancellation.cancelled() => return Ok(IngestOutcome::default()),
            guard = self.writes.lock() => guard,
        };
        let root = if let Some(id) = req.project_id {
            self.store
                .get_project(id)
                .await?
                .ok_or_else(|| CobaltError::NotFound(format!("project {id}")))?
                .root_path
                .map(PathBuf::from)
        } else {
            None
        };
        let mut run = run;
        run.nested_roots = self.nested_project_roots(&req).await?;
        let global = self.global_ignore.clone();
        let paths = req.paths.clone();
        let scan = run.clone();
        let scan_root = root.clone();
        let mut paths = self
            .prepare_document(run.from_watcher, false, move || {
                Ok(collect(
                    paths,
                    scan_root.as_deref(),
                    global.as_deref(),
                    &scan,
                ))
            })
            .await?;
        let mut report = IngestReport {
            skipped_ignored: paths.skipped.len() as u64,
            errors: std::mem::take(&mut paths.issues),
            ..Default::default()
        };
        if run.cancellation.check().is_err() {
            return Ok(IngestOutcome {
                report,
                pruned: Vec::new(),
            });
        }
        let settings = self.store.load_settings().await?;
        if settings.read_only {
            return Err(CobaltError::ReadOnly);
        }
        let pruned = self
            .reconcile_scan_sources(&mut paths, root.as_deref(), &run, &mut report)
            .await?;
        for path in &pruned {
            paths.files.remove(path);
            paths.directories.remove(path);
        }
        let mut files: Vec<_> = paths.files.into_iter().collect();
        if let Some(reconciled) = &reconciled_files {
            files.retain(|(path, _)| reconciled.get(path) != Some(&req.project_id));
        }
        let mut processed = pruned.len() as u64;
        let total = (files.len() + paths.directories.len()) as u64 + processed;
        let work = DocumentWork {
            req: &req,
            settings: &settings,
            branch: self.store.active_branch().await?.id,
            run: &run,
            repair: None,
        };
        let mut pending_watches = Vec::new();
        files.sort_by_key(|(path, _)| document_priority(path));
        for (path, file) in paths
            .directories
            .into_iter()
            .map(|path| (path, None))
            .chain(
                files
                    .into_iter()
                    .map(|(path, explicit)| (path, Some(explicit))),
            )
        {
            if run.cancellation.check().is_err() {
                break;
            }
            run.progress.document(
                &path,
                processed,
                total,
                if file.is_some() {
                    INGEST_STAGE_READING
                } else {
                    INGEST_STAGE_SAVING
                },
            );
            let result = if let Some(explicit) = file {
                let result = self.process_file(&path, explicit, &work, &mut report).await;
                if result.is_ok()
                    && let Some(reconciled) = &mut reconciled_files
                {
                    reconciled.insert(path.clone(), req.project_id);
                }
                result
            } else {
                self.register_directory(&path, &req, &mut report).await
            };
            match result {
                Ok(Some(id)) if req.watch => pending_watches.push((id, path)),
                Err(CobaltError::Cancelled) if run.cancellation.check().is_err() => break,
                Err(error) if run.from_watcher => {
                    if matches!(&error, CobaltError::Io(error) if is_missing_path(error)) {
                        self.archive_watched_path(&path, "file deleted", &run.callbacks)
                            .await?;
                    } else {
                        return Err(error);
                    }
                }
                Err(error) => report.errors.push(issue(&path, error)),
                Ok(_) => {}
            }
            processed += 1;
        }
        if !pending_watches.is_empty() && run.cancellation.check().is_ok() {
            run.progress.stage(INGEST_STAGE_SAVING);
        }
        self.enroll_watches(pending_watches, &run, &mut report)
            .await;
        if (total > 1 || report.memories_created >= 512)
            && !run.from_watcher
            && report.documents_created + report.documents_updated > 0
            && let Some(store) = &self.sqlite
            && let Err(error) = store.finish_bulk_job(report.memories_created).await
        {
            report.errors.push(issue(Path::new(""), error));
        }
        run.progress.finish(processed, total);
        Ok(IngestOutcome { report, pruned })
    }

    async fn reconcile_scan_sources(
        &self,
        paths: &mut Paths,
        project_root: Option<&Path>,
        run: &IngestRun,
        report: &mut IngestReport,
    ) -> Result<Vec<PathBuf>> {
        let Some(store) = &self.sqlite else {
            return Ok(Vec::new());
        };
        if paths.scan_roots.is_empty() && paths.ignored_files.is_empty() {
            return Ok(Vec::new());
        }
        let mut ignored = BTreeMap::new();
        for root in &paths.scan_roots {
            run.cancellation.check()?;
            for doc in store.source_documents_under(path_string(root)?).await? {
                run.cancellation.check()?;
                let path = Path::new(&doc.file_path);
                if paths.ignores.ignored(
                    path,
                    doc.is_dir,
                    project_root,
                    self.global_ignore.as_deref(),
                )? {
                    ignored.insert(doc.id, doc);
                } else if run.from_watcher
                    && !doc.is_dir
                    && !paths.files.contains_key(path)
                    && !run
                        .nested_roots
                        .iter()
                        .any(|nested| path.starts_with(nested))
                    && matches!(path.symlink_metadata(), Err(error) if is_missing_path(&error))
                {
                    // A file deleted while the folder was unwatched can be absent from
                    // both the directory walk and the individual watch registrations.
                    self.archive_watched_path(path, "file deleted", &run.callbacks)
                        .await?;
                }
            }
        }
        for path in &paths.ignored_files {
            run.cancellation.check()?;
            if let Some(doc) = self
                .store
                .find_source_document_by_path(&path_string(path)?)
                .await?
            {
                ignored.insert(doc.id, doc);
            }
        }
        let cancellation = run.cancellation.clone();
        if !ignored.is_empty() {
            run.progress.stage(INGEST_STAGE_SAVING);
        }
        let (removed, deleted) = store
            .prune_ingested_sources(ignored.into_values().collect(), move || {
                cancellation.check()
            })
            .await?;
        let pruned: Vec<_> = removed.into_iter().map(PathBuf::from).collect();
        // A skipped directory stops the walk before it can count its indexed descendants.
        report.skipped_ignored += pruned
            .iter()
            .filter(|path| !paths.skipped.contains(*path))
            .count() as u64;
        report.memories_superseded += deleted.len() as u64;
        run.callbacks.changed(MemoryChangeKind::Deleted, deleted);
        Ok(pruned)
    }

    async fn enroll_watches(
        &self,
        pending: Vec<(Id, PathBuf)>,
        run: &IngestRun,
        report: &mut IngestReport,
    ) {
        let mut enrolled = Vec::new();
        for (id, path) in pending {
            if run.cancellation.check().is_err() {
                break;
            }
            match self.store.set_watched(id, true).await {
                Ok(_) => enrolled.push((id, path)),
                Err(error) => report.errors.push(issue(&path, error)),
            }
        }
        if run.cancellation.check().is_err() {
            for (id, path) in enrolled {
                if let Err(error) = self.store.set_watched(id, false).await {
                    report.errors.push(issue(&path, error));
                }
            }
        }
    }

    async fn register_directory(
        &self,
        path: &Path,
        req: &IngestRequest,
        report: &mut IngestReport,
    ) -> Result<Option<Id>> {
        let file_path = path_string(path)?;
        let prior = self.store.find_source_document_by_path(&file_path).await?;
        if let Some(prior) = &prior
            && prior.is_dir
            && prior.project_id == req.project_id
        {
            if req.watch && !prior.is_watched {
                report.documents_updated += 1;
            } else {
                report.documents_unchanged += 1;
            }
            return Ok((!prior.is_watched).then_some(prior.id));
        }
        let doc = self
            .store
            .upsert_source_document(NewSourceDocument {
                project_id: req.project_id,
                file_path,
                is_dir: true,
                source_type: Some(SourceType::Other),
                file_hash: None,
                total_tokens: 0,
                is_watched: prior.as_ref().is_some_and(|doc| doc.is_watched),
            })
            .await?;
        if prior.is_some() {
            report.documents_updated += 1;
        } else {
            report.documents_created += 1;
        }
        Ok((!doc.is_watched).then_some(doc.id))
    }

    async fn process_file(
        &self,
        path: &Path,
        explicit: bool,
        work: &DocumentWork<'_>,
        report: &mut IngestReport,
    ) -> Result<Option<Id>> {
        let file_path = path_string(path)?;
        let read_path = path.to_owned();
        let source = work.run.source;
        let client = if source.is_some() {
            PAST_LIFE_CLIENT
        } else {
            INGEST_CLIENT
        };
        // Watched changes and repairs are background work: their preparation and embeddings
        // yield the CPU to the user's own programs. Imports the user asked for do not.
        let background = work.run.from_watcher || work.repair.is_some();
        let conversations_zip = is_conversations_zip(path, source);
        let kind = if conversations_zip {
            SourceType::Json
        } else {
            SourceType::from_path(path)
        };
        let tokens = self.tokens.clone();
        let max = chunk_limit(work.settings);
        let overlap = work.settings.chunking.overlap_tokens as usize;

        let engine = requested_ocr(work.req.ocr, self.ocr_engine());
        let progress = work.run.progress.clone();
        let cancellation = work.run.cancellation.clone();
        let prior = self.store.find_source_document_by_path(&file_path).await?;
        let (repair_hash, candidates) = if let Some((expected, _)) = work.repair {
            if prior.as_ref() != Some(expected) {
                return Err(CobaltError::Conflict(
                    "source changed during re-chunking".into(),
                ));
            }
            let candidates = self
                .watcher_store()?
                .rechunk_candidate_memories(expected.id)
                .await?;
            // Any word character: old splits also cut camelCase names and numbers
            // (`is|WordMatched`, `0.94|17`), whose second half starts uppercase or with a digit.
            if !candidates
                .iter()
                .any(|row| row.content.starts_with(word_character))
            {
                report.documents_unchanged += 1;
                return Ok(None);
            }
            (expected.file_hash.clone(), candidates)
        } else {
            (None, Vec::new())
        };
        let reusable = work.req.mark_reusable || candidates.iter().any(|row| row.is_reusable);
        let indexed_before = prior
            .as_ref()
            .filter(|doc| !doc.is_dir && doc.total_tokens > 0);
        let revision = FileRevision::read(path)?;
        // A file the user imported on purpose ("Import anyway") keeps the explicit limits when
        // its folder is walked again, so it stays up to date instead of being skipped. Any other
        // file loses its place once it outgrows the folder limits.
        let lenient = explicit
            || work.repair.is_some()
            || match indexed_before {
                None => false,
                Some(_) if source.is_some() || !may_exceed_folder_limits(kind, revision.len) => {
                    true
                }
                Some(doc) => self.is_on_purpose(doc.id).await?,
            };
        // An image indexed before OCR was turned off keeps what was read from it.
        let read_media = engine.is_ok() || indexed_before.is_some();
        let mut previous_hash = None;
        if let Some(doc) = &prior
            && work.run.from_watcher
            && doc.is_watched
            && !doc.is_dir
            && doc.project_id == work.req.project_id
            && doc.source_type == kind
            && let Some(hash) = &doc.file_hash
            && (doc.total_tokens == 0
                || self
                    .watcher_store()?
                    .has_ingested_chunks(work.branch, doc.id)
                    .await?)
        {
            // A promoted or imported source can have a hash before it has any local chunks.
            previous_hash = Some(hash.clone());
        }
        let chunking = (max, overlap, work.req.ocr, engine.is_ok());
        if work.repair.is_none()
            && source.is_none()
            && revision.reliable()
            && (lenient || revision.len <= folder_limit(kind))
            && (lenient || read_media || kind != SourceType::Image)
            && let (Some(doc), Some(store)) = (&prior, &self.sqlite)
            && !doc.is_dir
            && doc.project_id == work.req.project_id
            && doc.source_type == kind
        {
            let cached = self
                .revisions
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .get(path)
                .cloned();
            if let Some(cached) = cached
                && cached.file == revision
                && doc.file_hash.as_deref() == Some(cached.hash.as_str())
            {
                let unchanged = if work.run.from_watcher {
                    previous_hash.is_some()
                } else if cached.chunking == chunking
                    && let Some(chunks) = cached.chunks
                {
                    let rows = store
                        .ingested_chunk_keys(work.branch, doc.id, client)
                        .await?;
                    rows.iter().all(|(_, project, reusable)| {
                        *project == doc.project_id && (!work.req.mark_reusable || *reusable)
                    }) && chunk_fingerprint(rows.iter().map(|(hash, _, _)| hash.as_str()).collect())
                        == chunks
                } else {
                    false
                };
                if unchanged {
                    report.documents_unchanged += 1;
                    return Ok((!doc.is_watched).then_some(doc.id));
                }
            }
        }
        let read_revision = revision.clone();
        let uses_ocr = matches!(kind, SourceType::Pdf | SourceType::Image) && engine.is_ok();
        let prepared = move || {
            cancellation.check()?;
            let bytes = match read_file(&read_path, kind, lenient, conversations_zip, read_media)? {
                FileRead::Bytes(bytes) => bytes,
                FileRead::Skipped(error) => return Ok(Err(error)),
            };
            cancellation.check()?;
            if read_revision != FileRevision::read(&read_path)? {
                return Err(CobaltError::Conflict("file changed during indexing".into()));
            }
            let file_hash = digest(&bytes);
            if repair_hash.as_ref().is_some_and(|hash| hash != &file_hash) {
                return Ok(Err(CobaltError::Conflict(
                    "source file differs from its indexed revision".into(),
                )));
            }
            if previous_hash.as_deref() == Some(file_hash.as_str()) {
                return Ok(Ok(None));
            }
            let json;
            let input = if conversations_zip {
                json = past_life::conversations_from_zip(&bytes)?;
                &json
            } else {
                &bytes
            };
            let file_len = bytes.len() as u64;
            let extracted = text_from_bytes(input, kind, engine, &cancellation, &progress)?;
            let category = extracted.category;
            drop(bytes);
            let folder_skip = if source.is_some() {
                None
            } else {
                folder_skip(kind, file_len, &extracted.text)
            };
            let beyond_folder_limits = folder_skip.is_some();
            if let Some(reason) = folder_skip.filter(|_| !lenient) {
                return Ok(Err(reason));
            }
            cancellation.check()?;
            let total = tokens.count(&extracted.text);
            cancellation.check()?;
            let mut redactions = 0;
            let mut contents = Vec::new();
            let mut preferences = Vec::new();
            let mut witnesses = BTreeMap::new();
            if let Some(source) = source {
                for message in past_life::messages(source, &extracted.text)? {
                    cancellation.check()?;
                    let clean = scrub(&message);
                    redactions += u64::from(clean.count());
                    check_document_text(&clean.text)?;
                    for (category, atom) in past_life::distill(source, &clean.text) {
                        if category == MemoryCategory::Preference {
                            preferences.push(atom.chars().take(320).collect());
                            continue;
                        }
                        contents.extend(
                            chunks(tokens.as_ref(), &atom, max, 0, &cancellation)?
                                .into_iter()
                                .map(|chunk| (category, chunk, None)),
                        );
                    }
                }
            } else {
                let clean = scrub(&extracted.text);
                if repair_hash.is_some() {
                    witnesses = damaged_branches(&clean.text, &candidates);
                    if witnesses.is_empty() {
                        return Ok(Ok(None));
                    }
                }
                redactions = u64::from(clean.count());
                check_document_text(&clean.text)?;
                let positions = extracted.positions(kind);
                let offsets = RedactionOffsets::new(&clean.redactions);
                if max != 0
                    && clean.redactions.is_empty()
                    && clean.text.trim() == clean.text
                    && total <= max
                {
                    if !clean.text.is_empty() {
                        let location = positions.location(0..clean.text.len(), &offsets);
                        contents.push((category, clean.text, location));
                    }
                } else {
                    for range in
                        chunk_ranges(tokens.as_ref(), &clean.text, max, overlap, &cancellation)?
                    {
                        let location = positions.location(range.clone(), &offsets);
                        contents.push((category, clean.text[range].to_owned(), location));
                    }
                }
            }
            let mut seen = HashSet::new();
            let contents: Vec<_> = contents
                .into_iter()
                .filter_map(|(category, content, location)| {
                    let hash = digest(content.as_bytes());
                    seen.insert(hash.clone()).then(|| {
                        let snippet = reusable.then(|| {
                            tokens.truncate(
                                &content,
                                cobalt_core::mcp::REUSABLE_SUMMARY_TOKENS as usize,
                            )
                        });
                        PreparedChunk {
                            hash,
                            category,
                            content,
                            snippet,
                            location,
                        }
                    })
                })
                .collect();
            Ok(Ok(Some((
                beyond_folder_limits,
                file_hash,
                total,
                redactions,
                contents,
                preferences,
                witnesses,
            ))))
        };
        let result = tokio::select! {
            biased;
            _ = work.run.cancellation.cancelled() => return Err(CobaltError::Cancelled),
            result = self.prepare_document(background, uses_ocr, prepared) => result,
        };
        let (
            beyond_folder_limits,
            file_hash,
            total_tokens,
            redactions,
            contents,
            preferences,
            witnesses,
        ) = match result {
            Ok(Ok(Some(prepared))) => prepared,
            Ok(Ok(None)) => {
                if work.run.from_watcher
                    && revision.reliable()
                    && let Some(hash) = prior.as_ref().and_then(|doc| doc.file_hash.clone())
                {
                    self.remember_revision(
                        path,
                        IndexedRevision {
                            file: revision,
                            hash,
                            chunking,
                            chunks: None,
                        },
                    );
                }
                report.documents_unchanged += 1;
                return Ok(prior.filter(|doc| !doc.is_watched).map(|doc| doc.id));
            }
            Ok(Err(CobaltError::Conflict(_) | CobaltError::Unsupported(_)))
            | Err(CobaltError::Unsupported(_))
                if work.repair.is_some() =>
            {
                report.skipped_ignored += 1;
                return Ok(None);
            }
            Ok(Err(error))
            | Err(
                error @ (CobaltError::Unsupported(_)
                | CobaltError::FirewallBlocked(_)
                | CobaltError::InvalidInput(_)),
            ) => {
                if work.run.from_watcher {
                    self.archive_watched_path(path, "file excluded", &work.run.callbacks)
                        .await?;
                }
                report.skipped_ignored += 1;
                report.errors.push(issue(path, error));
                return Ok(None);
            }
            Err(error) => return Err(error),
        };
        let repair = if let Some((expected, backup)) = work.repair {
            backup
                .get_or_try_init(|| async {
                    // One restore point for the whole repair, even if it is interrupted and
                    // resumed on later starts (each snapshot is a full database copy).
                    let store = self.watcher_store()?;
                    let taken = store
                        .list_snapshots()
                        .await?
                        .iter()
                        .any(|s| s.label == REPAIR_SNAPSHOT_LABEL);
                    if !taken {
                        store.create_snapshot(REPAIR_SNAPSHOT_LABEL).await?;
                    }
                    Ok::<_, CobaltError>(())
                })
                .await?;
            Some((expected.clone(), witnesses))
        } else {
            None
        };
        let indexed =
            (source.is_none() && work.repair.is_none() && revision.reliable()).then(|| {
                IndexedRevision {
                    file: revision.clone(),
                    hash: file_hash.clone(),
                    chunking,
                    chunks: Some(chunk_fingerprint(
                        contents.iter().map(|chunk| chunk.hash.as_str()).collect(),
                    )),
                }
            });
        let persist = self.persist_file(
            FileInput {
                path: file_path,
                project_id: work.req.project_id,
                branch: work.branch,
                kind,
                reusable,
                inherit_watch: !explicit,
                lenient,
                client,
                file_hash,
                revision,
                total_tokens,
                redactions,
                contents,
                preferences,
            },
            prior,
            work.run,
            report,
            repair,
        );
        let saved = if background {
            cobalt_embeddings::as_background(persist).await?
        } else {
            persist.await?
        };
        if explicit && beyond_folder_limits {
            self.mark_on_purpose(path).await?;
        }
        if let Some(indexed) = indexed {
            self.remember_revision(path, indexed);
        }
        Ok(saved)
    }

    fn remember_revision(&self, path: &Path, revision: IndexedRevision) {
        let mut cache = self
            .revisions
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if cache.len() >= MAX_REVISIONS {
            cache.clear();
        }
        cache.insert(path.to_owned(), revision);
    }

    async fn persist_file(
        &self,
        input: FileInput,
        prior: Option<cobalt_core::model::SourceDocument>,
        run: &IngestRun,
        report: &mut IngestReport,
        repair: Option<(SourceDocument, BTreeMap<Id, Id>)>,
    ) -> Result<Option<Id>> {
        run.cancellation.check()?;
        run.progress.stage(INGEST_STAGE_SAVING);
        if input.contents.is_empty()
            && input.preferences.is_empty()
            && input.client == PAST_LIFE_CLIENT
        {
            return Err(CobaltError::InvalidInput(
                "no atomic memories identified in this document".into(),
            ));
        }
        let total_tokens = i64::try_from(input.total_tokens)
            .map_err(|_| CobaltError::InvalidInput("file token count is too large".into()))?;
        let evidence = Path::new(&input.path)
            .file_name()
            .and_then(|name| name.to_str())
            .map(str::to_owned);
        for content in input.preferences {
            run.cancellation.check()?;
            self.store
                .add_proposal(NewMemoryProposal {
                    project_id: input.project_id,
                    client_name: input.client.into(),
                    kind: ProposalKind::Preference,
                    content,
                    evidence: evidence.clone(),
                })
                .await?;
        }
        let chunks = input.contents;
        let mut doc = NewSourceDocument {
            project_id: input.project_id,
            file_path: input.path,
            is_dir: false,
            source_type: Some(input.kind),
            file_hash: Some(input.file_hash),
            total_tokens,
            is_watched: prior.as_ref().is_some_and(|doc| doc.is_watched),
        };
        if repair.is_some()
            || run.from_watcher
            || (self.sqlite.is_some() && doc.is_watched && input.client == INGEST_CLIENT)
        {
            let store = self.watcher_store()?;
            let snapshot_path = PathBuf::from(&doc.file_path);
            let expected_hash = doc.file_hash.clone();
            doc.is_watched |= repair.is_none();
            let chunks: Vec<_> = chunks
                .into_iter()
                .map(
                    |PreparedChunk {
                         category,
                         content,
                         snippet,
                         location,
                         ..
                     }| {
                        (
                            NewMemory {
                                category,
                                project_id: input.project_id,
                                branch_id: Some(input.branch),
                                source_doc_id: None,
                                source_type: Some(input.kind),
                                confidence: None,
                                is_core_pin: false,
                                reusable_snippet: snippet,
                                is_reusable: input.reusable,
                                source_client: Some(INGEST_CLIENT.into()),
                                content,
                            },
                            location,
                        )
                    },
                )
                .collect();
            let cancellation = run.cancellation.clone();
            if !chunks.is_empty() {
                run.progress.stage(INGEST_STAGE_EMBEDDING);
                run.progress.start_chunks(chunks.len());
            }
            let progress = run.progress.clone();
            let on_batch = move |count| {
                progress.embedded(count);
                cancellation.check()
            };
            let verify_snapshot = move || {
                let revision = input.revision;
                revision.verify(&snapshot_path)?;
                if !revision.reliable() {
                    if !matches!(read_file(&snapshot_path, input.kind, input.lenient, false, true)?,
                        FileRead::Bytes(bytes) if expected_hash.as_deref() == Some(digest(&bytes).as_str()))
                    {
                        return Err(CobaltError::Conflict("file changed during indexing".into()));
                    }
                    revision.verify(&snapshot_path)?;
                }
                Ok(move || revision.verify(&snapshot_path))
            };
            let change = if let Some((source, witnesses)) = repair {
                store
                    .replace_located_damaged_chunks(
                        source,
                        doc,
                        chunks,
                        witnesses,
                        on_batch,
                        verify_snapshot,
                    )
                    .await?
            } else {
                store
                    .replace_located_watched_file(
                        doc,
                        input.branch,
                        chunks,
                        input.inherit_watch,
                        on_batch,
                        verify_snapshot,
                    )
                    .await?
            };
            if let Some(change) = change {
                report.memories_created += change.created.len() as u64;
                report.total_tokens += input.total_tokens as u64;
                report.redacted_secrets += input.redactions;
                if change
                    .previous
                    .as_ref()
                    .is_some_and(|doc| doc.file_hash.is_some())
                {
                    report.documents_updated += 1;
                } else {
                    report.documents_created += 1;
                }
                report.memories_superseded += change.superseded.len() as u64;
                run.callbacks
                    .changed(MemoryChangeKind::Superseded, change.superseded);
                run.callbacks
                    .changed(MemoryChangeKind::Deleted, change.deleted);
                run.callbacks
                    .changed(MemoryChangeKind::Created, change.created);
            } else {
                report.documents_unchanged += 1;
            }
            return Ok(None);
        }
        let doc_id = if let Some(prior) = &prior {
            prior.id
        } else {
            self.store
                .upsert_source_document(NewSourceDocument {
                    file_hash: None,
                    ..doc.clone()
                })
                .await?
                .id
        };
        let graph = if let Some(store) = &self.sqlite {
            store
                .ingested_memories(input.branch, doc_id, input.client)
                .await?
        } else {
            let mut rows = Vec::new();
            for node in self
                .store
                .graph(GraphQuery {
                    branch_id: Some(input.branch),
                    ..Default::default()
                })
                .await?
                .nodes
            {
                if node.source_doc_id == Some(doc_id)
                    && let Some(memory) = self.store.get_memory(node.id).await?
                    && memory.source_client.as_deref() == Some(input.client)
                {
                    rows.push(memory);
                }
            }
            rows
        };
        let mut old: HashMap<_, _> = graph
            .into_iter()
            .map(|row| (row.content_hash.clone(), row))
            .collect();
        if let Some(prior) = &prior
            && prior.file_hash == doc.file_hash
            && prior.project_id == doc.project_id
            && prior.total_tokens == doc.total_tokens
            && chunks.len() == old.len()
            && chunks.iter().all(|chunk| {
                old.get(&chunk.hash).is_some_and(|row| {
                    row.project_id == doc.project_id
                        && (row.is_encrypted || row.location == chunk.location)
                        && (!input.reusable || (row.is_reusable && row.reusable_snippet.is_some()))
                })
            })
        {
            run.cancellation.check()?;
            report.documents_unchanged += 1;
            return Ok((!doc.is_watched).then_some(doc_id));
        }
        let mut pending = Vec::new();
        let mut moved = Vec::new();
        for PreparedChunk {
            hash,
            category,
            content,
            snippet,
            location,
        } in chunks
        {
            run.cancellation.check()?;
            if let Some(row) = old.get(&hash)
                && row.project_id == input.project_id
            {
                if input.reusable
                    && !row.is_encrypted
                    && (!row.is_reusable || row.reusable_snippet.is_none())
                {
                    self.store
                        .patch_memory(
                            row.id,
                            MemoryPatch {
                                is_reusable: Some(true),
                                reusable_snippet: Some(snippet),
                                ..Default::default()
                            },
                        )
                        .await?;
                }
                if !row.is_encrypted && row.location != location {
                    moved.push((row.id, hash.clone(), location));
                }
                old.remove(&hash);
                continue;
            }
            let new = NewMemory {
                content,
                category,
                project_id: input.project_id,
                branch_id: Some(input.branch),
                source_doc_id: Some(doc_id),
                source_type: Some(input.kind),
                confidence: None,
                is_core_pin: false,
                is_reusable: input.reusable,
                reusable_snippet: snippet,
                source_client: Some(input.client.into()),
            };
            pending.push((new, location));
        }
        if !pending.is_empty() {
            run.progress.stage(INGEST_STAGE_EMBEDDING);
            run.progress.start_chunks(pending.len());
        }
        let batch_size = if self.sqlite.is_some() {
            DOCUMENT_EMBED_BATCH
        } else {
            1
        };
        let mut pending = pending.into_iter();
        while pending.len() != 0 {
            run.cancellation.check()?;
            let batch: Vec<_> = pending.by_ref().take(batch_size).collect();
            let count = batch.len();
            if let Some(store) = &self.sqlite {
                let progress = run.progress.clone();
                let cancellation = run.cancellation.clone();
                for outcome in store
                    .insert_located_document_chunks(batch, move |count| {
                        progress.embedded(count);
                        cancellation.check()
                    })
                    .await?
                {
                    record_chunk(report, outcome.action);
                }
            } else {
                for (chunk, _) in batch {
                    record_chunk(report, self.store.save_memory(chunk).await?.action);
                }
                run.progress.embedded(count);
            }
        }
        run.cancellation.check()?;
        run.progress.stage(INGEST_STAGE_SAVING);
        for row in old
            .into_values()
            .filter(|row| !row.is_core_pin && !row.is_encrypted)
        {
            if row.status == MemoryStatus::Active {
                self.store
                    .archive_memory(row.id, "Source document changed")
                    .await?;
            }
        }
        // A publishable hash marks the complete reconciliation. Preserve the watch flag when a
        // newly discovered file is already registered by the time processing finishes.
        doc.is_watched |= self
            .store
            .get_source_document(doc_id)
            .await?
            .is_some_and(|row| row.is_watched);
        let doc = if let Some(store) = &self.sqlite {
            store.publish_located_source(doc, doc_id, moved).await?
        } else {
            self.store.upsert_source_document(doc).await?
        };
        report.total_tokens += input.total_tokens as u64;
        report.redacted_secrets += input.redactions;
        if prior.as_ref().is_some_and(|doc| doc.file_hash.is_some()) {
            report.documents_updated += 1;
        } else {
            report.documents_created += 1;
        }
        Ok((!doc.is_watched).then_some(doc_id))
    }

    pub(crate) async fn promote(&self, req: PromoteFileRequest) -> Result<Memory> {
        let _write = self.writes.lock().await;
        let root = match req.project_id {
            Some(id) => {
                self.store
                    .get_project(id)
                    .await?
                    .ok_or_else(|| CobaltError::NotFound(format!("project {id}")))?
                    .root_path
            }
            None => None,
        };
        let global = self.global_ignore.clone();
        let path = req.path;
        let settings = self.store.load_settings().await?;
        if settings.read_only {
            return Err(CobaltError::ReadOnly);
        }
        let limit = chunk_limit(&settings).min(cobalt_core::mcp::REUSABLE_SUMMARY_TOKENS as usize);
        let tokens = self.tokens.clone();
        let summary = req.summary;
        let engine = requested_ocr(true, self.ocr_engine());
        let (path, kind, category, hash, total_tokens, snippet, location) = self
            .prepare_document(false, engine.is_ok(), move || {
                let input = std::path::absolute(path)?;
                if input.symlink_metadata()?.is_symlink()
                    || ignored(
                        &input,
                        false,
                        root.as_deref().map(Path::new),
                        global.as_deref(),
                    )?
                {
                    return Err(CobaltError::Sandbox(
                        "file is excluded from ingestion".into(),
                    ));
                }
                let path = dunce::canonicalize(&input)?;
                if !path.is_file()
                    || ignored(
                        &path,
                        false,
                        root.as_deref().map(Path::new),
                        global.as_deref(),
                    )?
                {
                    return Err(CobaltError::Sandbox(
                        "file is excluded from ingestion".into(),
                    ));
                }
                let bytes = read_document(std::fs::File::open(&path)?)?;
                let kind = SourceType::from_path(&path);
                let extracted = text_from_bytes(
                    &bytes,
                    kind,
                    engine,
                    &Cancellation::default(),
                    &Progress::default(),
                )?;
                let clean = scrub(summary.as_deref().unwrap_or(&extracted.text));
                check_document_text(&clean.text)?;
                let trimmed = clean.text.trim_end();
                let snippet = tokens.truncate(trimmed.trim_start(), limit);
                if snippet.trim().is_empty() {
                    return Err(CobaltError::InvalidInput(
                        "reusable snippet is empty".into(),
                    ));
                }
                let total_tokens = i64::try_from(tokens.count(&extracted.text)).map_err(|_| {
                    CobaltError::InvalidInput("file token count is too large".into())
                })?;
                let location = if summary.is_none() {
                    let start = trimmed.len() - trimmed.trim_start().len();
                    extracted.positions(kind).location(
                        start..start + snippet.len(),
                        &RedactionOffsets::new(&clean.redactions),
                    )
                } else {
                    None
                };
                Ok((
                    path_string(&path)?,
                    kind,
                    extracted.category,
                    digest(&bytes),
                    total_tokens,
                    snippet,
                    location,
                ))
            })
            .await?;
        let old = self.store.find_source_document_by_path(&path).await?;
        let doc = match old {
            Some(doc) => doc,
            None => {
                self.store
                    .upsert_source_document(NewSourceDocument {
                        project_id: req.project_id,
                        file_path: path,
                        is_dir: false,
                        source_type: Some(kind),
                        file_hash: Some(hash.clone()),
                        total_tokens,
                        is_watched: false,
                    })
                    .await?
            }
        };
        let new = NewMemory {
            content: snippet.clone(),
            category,
            project_id: req.project_id,
            branch_id: Some(self.store.active_branch().await?.id),
            source_doc_id: Some(doc.id),
            source_type: Some(kind),
            confidence: None,
            is_core_pin: false,
            is_reusable: true,
            reusable_snippet: Some(snippet.clone()),
            source_client: Some("cobalt-promotion".into()),
        };
        let saved = if let Some(store) = &self.sqlite {
            let location = location.filter(|_| doc.file_hash.as_deref() == Some(hash.as_str()));
            store
                .insert_located_document_chunks(vec![(new, location)], |_| Ok(()))
                .await?
                .pop()
                .ok_or_else(|| CobaltError::Internal("missing promoted chunk outcome".into()))?
        } else {
            self.store.save_memory(new).await?
        };
        if saved.action == WriteAction::Duplicate && !saved.memory.is_reusable {
            return self
                .store
                .patch_memory(
                    saved.memory.id,
                    MemoryPatch {
                        is_reusable: Some(true),
                        reusable_snippet: Some(Some(snippet)),
                        ..Default::default()
                    },
                )
                .await;
        }
        Ok(saved.memory)
    }
}

fn report_failed(report: &IngestReport) -> bool {
    !report.errors.is_empty()
        && report.documents_created + report.documents_updated + report.documents_unchanged == 0
}

fn record_chunk(report: &mut IngestReport, action: WriteAction) {
    report.memories_created += u64::from(matches!(
        action,
        WriteAction::Inserted | WriteAction::Superseded
    ));
    report.memories_superseded += u64::from(action == WriteAction::Superseded);
}

#[cfg(test)]
pub(crate) fn quiet_progress() -> ProgressSink<IngestProgress> {
    Arc::new(|_| {})
}
