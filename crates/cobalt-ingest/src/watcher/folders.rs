//! What the operating system watches for the file watcher.
//!
//! Windows and macOS watch a whole tree with one handle. Linux needs one inotify watch per
//! folder, and `notify`'s recursive mode puts them on ignored folders too: thousands of them for
//! `node_modules` or a build folder, which can use up the system's limit and flood the event
//! queue during a build. There, each watched tree is walked with the ignore rules and only the
//! folders whose files can be indexed are watched.

use std::collections::{BTreeSet, HashMap};
use std::path::{Path, PathBuf};

use cobalt_core::model::SourceDocument;
use cobalt_core::transfer::IngestIssue;
use notify::{RecommendedWatcher, RecursiveMode, Watcher};

use super::watcher_error;
use crate::documents::issue;

/// Tells whether the ignore rules skip a folder. Called without any lock held, and never while
/// a watch is being added: the event callback needs the same rules.
pub(super) type IsIgnored<'a> = dyn Fn(&Path) -> bool + 'a;

pub(super) struct Folders {
    watcher: RecommendedWatcher,
    watched: HashMap<PathBuf, RecursiveMode>,
    #[cfg(target_os = "linux")]
    trees: linux::Trees,
}

/// What may have changed since the last refresh.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub(super) struct Changes<'a> {
    /// Paths with events, which may be new folders.
    pub paths: &'a BTreeSet<PathBuf>,
    /// The ignore rules may have changed, or events may have been lost: look at every folder.
    pub everything: bool,
}

impl Folders {
    pub(super) fn new(watcher: RecommendedWatcher) -> Self {
        Self {
            watcher,
            watched: HashMap::new(),
            #[cfg(target_os = "linux")]
            trees: linux::Trees::default(),
        }
    }

    /// Brings the watches up to date with the watched documents. Folders that could not be
    /// watched are reported and tried again on a later refresh.
    pub(super) fn refresh(
        &mut self,
        docs: &[SourceDocument],
        global: Option<&Path>,
        changes: &Changes<'_>,
        is_ignored: &IsIgnored<'_>,
    ) -> Vec<IngestIssue> {
        let mut issues = Vec::new();
        let roots: BTreeSet<_> = docs
            .iter()
            .filter(|doc| doc.is_dir)
            .map(|doc| PathBuf::from(&doc.file_path))
            .filter(|path| path.is_dir())
            .collect();
        let mut wanted = HashMap::new();
        #[cfg(target_os = "linux")]
        {
            let Self {
                watcher,
                watched,
                trees,
            } = self;
            // Watching a folder again is cheap, and needed when it was replaced: its watch went
            // away with the old one.
            let mut watch = |path: &Path| {
                watcher.watch(path, RecursiveMode::NonRecursive)?;
                watched.insert(path.to_owned(), RecursiveMode::NonRecursive);
                Ok(())
            };
            if let Err(error) = trees.refresh(roots, changes, is_ignored, &mut watch) {
                let path = error.paths.first().cloned().unwrap_or_default();
                issues.push(issue(&path, watcher_error(error)));
            }
            wanted.extend(
                trees
                    .folders()
                    .map(|path| (path.to_owned(), RecursiveMode::NonRecursive)),
            );
        }
        #[cfg(not(target_os = "linux"))]
        {
            let _ = (changes, is_ignored);
            wanted.extend(
                roots
                    .into_iter()
                    .map(|path| (path, RecursiveMode::Recursive)),
            );
        }
        if !docs.is_empty()
            && let Some(global) = global.filter(|path| path.is_dir())
        {
            wanted
                .entry(global.to_owned())
                .or_insert(RecursiveMode::NonRecursive);
        }
        for doc in docs {
            let path = Path::new(&doc.file_path);
            // Inside a watched folder; on Linux only its own folder reports a file.
            let covered = if cfg!(target_os = "linux") {
                path.parent().is_some_and(|dir| wanted.contains_key(dir))
            } else {
                path.ancestors()
                    .skip(1)
                    .any(|dir| wanted.get(dir) == Some(&RecursiveMode::Recursive))
            };
            if !covered && let Some(dir) = path.ancestors().skip(1).find(|dir| dir.is_dir()) {
                wanted
                    .entry(dir.to_owned())
                    .or_insert(RecursiveMode::NonRecursive);
            }
        }
        for path in self
            .watched
            .keys()
            .filter(|path| !wanted.contains_key(*path))
        {
            let _ = self.watcher.unwatch(path);
        }
        self.watched.retain(|path, _| wanted.contains_key(path));
        for (path, mode) in wanted {
            if self.watched.get(&path) == Some(&mode) {
                continue;
            }
            if self.watched.remove(&path).is_some() {
                let _ = self.watcher.unwatch(&path);
            }
            match self.watcher.watch(&path, mode) {
                Ok(()) => {
                    self.watched.insert(path, mode);
                }
                Err(error) => {
                    // Out of inotify watches: every other folder would fail the same way.
                    let full = matches!(error.kind, notify::ErrorKind::MaxFilesWatch);
                    if !full || issues.is_empty() {
                        issues.push(issue(&path, watcher_error(error)));
                    }
                    if full {
                        break;
                    }
                }
            }
        }
        issues
    }
}

#[cfg(target_os = "linux")]
mod linux {
    use super::*;
    use notify::ErrorKind;

    type Watch<'a> = dyn FnMut(&Path) -> notify::Result<()> + 'a;

    /// The folders of the watched trees that the ignore rules keep.
    #[derive(Default)]
    pub(super) struct Trees {
        roots: BTreeSet<PathBuf>,
        folders: BTreeSet<PathBuf>,
    }

    impl Trees {
        pub(super) fn folders(&self) -> impl Iterator<Item = &Path> {
            self.folders.iter().map(PathBuf::as_path)
        }

        /// Walks every tree, or only the folders that had an event, and watches what it finds.
        /// Stops at the first folder that cannot be watched for lack of inotify watches.
        pub(super) fn refresh(
            &mut self,
            roots: BTreeSet<PathBuf>,
            changes: &Changes<'_>,
            is_ignored: &IsIgnored<'_>,
            watch: &mut Watch<'_>,
        ) -> notify::Result<()> {
            if changes.everything || roots != self.roots {
                self.folders.clear();
                self.roots = roots;
                for root in self.roots.clone() {
                    self.walk(&root, is_ignored, watch)?;
                }
                return Ok(());
            }
            let mut walked: Option<&Path> = None;
            for path in changes.paths {
                // Sorted by component: what is inside a walked folder comes right after it.
                if walked.is_some_and(|folder| path.starts_with(folder)) {
                    continue;
                }
                // Deleted, moved or replaced folders lost their watches.
                let gone: Vec<_> = self
                    .folders
                    .range(path.clone()..)
                    .take_while(|folder| folder.starts_with(path))
                    .cloned()
                    .collect();
                for folder in &gone {
                    self.folders.remove(folder);
                }
                if path.symlink_metadata().is_ok_and(|meta| meta.is_dir())
                    && self.roots.iter().any(|root| path.starts_with(root))
                    && (self.roots.contains(path) || !is_ignored(path))
                {
                    self.walk(path, is_ignored, watch)?;
                    walked = Some(path);
                }
            }
            Ok(())
        }

        fn walk(
            &mut self,
            start: &Path,
            is_ignored: &IsIgnored<'_>,
            watch: &mut Watch<'_>,
        ) -> notify::Result<()> {
            let mut pending = vec![start.to_owned()];
            while let Some(folder) = pending.pop() {
                if self.folders.contains(&folder) {
                    continue;
                }
                // Watched before it is listed, so whatever appears in it later has an event.
                match watch(&folder) {
                    Ok(()) => {}
                    Err(error) if matches!(error.kind, ErrorKind::MaxFilesWatch) => {
                        return Err(error);
                    }
                    Err(error) if self.roots.contains(&folder) => return Err(error),
                    // Gone already, or unreadable: the scan reports a folder it cannot read.
                    Err(_) => continue,
                }
                // The rules in `.git/info/exclude` count, although `.git` is ignored.
                let git = folder.join(".git").join("info");
                if git.is_dir() && watch(&git).is_ok() {
                    self.folders.insert(git);
                }
                if let Ok(entries) = std::fs::read_dir(&folder) {
                    pending.extend(
                        entries
                            .flatten()
                            .filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_dir()))
                            .map(|entry| entry.path())
                            .filter(|path| !is_ignored(path)),
                    );
                }
                self.folders.insert(folder);
            }
            Ok(())
        }
    }
}

#[cfg(all(test, target_os = "linux"))]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;

    fn folders(trees: &linux::Trees, root: &Path) -> Vec<String> {
        trees
            .folders()
            .map(|path| path.strip_prefix(root).unwrap().display().to_string())
            .collect()
    }

    #[test]
    fn only_folders_the_rules_keep_are_watched() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        for folder in [".git/info", "src/deep", "node_modules/lib/dist", "docs"] {
            std::fs::create_dir_all(root.join(folder)).unwrap();
        }
        std::os::unix::fs::symlink(root.join("docs"), root.join("link")).unwrap();
        let is_ignored = |path: &Path| path.ends_with(".git") || path.ends_with("node_modules");
        let mut added = Vec::new();
        let mut watch = |path: &Path| {
            added.push(path.to_owned());
            Ok(())
        };
        let mut trees = linux::Trees::default();
        let roots = || BTreeSet::from([root.to_owned()]);
        let mut refresh = |trees: &mut linux::Trees, paths: &[&str], everything| {
            let paths = &paths.iter().map(|path| root.join(path)).collect();
            let changes = Changes { paths, everything };
            trees
                .refresh(roots(), &changes, &is_ignored, &mut watch)
                .unwrap();
        };
        refresh(&mut trees, &[], false);
        let first = ["", ".git/info", "docs", "src", "src/deep"];
        assert_eq!(folders(&trees, root), first);

        // An event on a file walks nothing; one on a folder walks only that folder.
        std::fs::write(root.join("docs/a.md"), "a").unwrap();
        std::fs::create_dir_all(root.join("src/new/inner")).unwrap();
        std::fs::create_dir_all(root.join("later")).unwrap();
        std::fs::remove_dir(root.join("src/deep")).unwrap();
        refresh(
            &mut trees,
            &["docs/a.md", "node_modules", "src/deep", "src/new"],
            false,
        );
        let second = ["", ".git/info", "docs", "src", "src/new", "src/new/inner"];
        assert_eq!(folders(&trees, root), second);
        refresh(&mut trees, &[], true);
        assert!(folders(&trees, root).contains(&"later".to_owned()));
        // First walk, the new folders, and the full walk again.
        assert_eq!(added.len(), first.len() + 2 + second.len() + 1);
    }

    #[test]
    fn running_out_of_watches_stops_the_walk_and_is_reported() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        for folder in 0..20 {
            std::fs::create_dir(root.join(format!("f{folder}"))).unwrap();
        }
        let mut left = 5;
        let mut calls = 0;
        let mut watch = |_: &Path| {
            calls += 1;
            if left == 0 {
                return Err(notify::Error::new(notify::ErrorKind::MaxFilesWatch));
            }
            left -= 1;
            Ok(())
        };
        let mut trees = linux::Trees::default();
        let changes = Changes {
            paths: &BTreeSet::new(),
            everything: true,
        };
        let result = trees.refresh(
            BTreeSet::from([root.to_owned()]),
            &changes,
            &|_| false,
            &mut watch,
        );
        assert!(result.is_err());
        assert_eq!(calls, 6);
        assert_eq!(trees.folders().count(), 5);
    }
}
