//! Project auto-resolution for MCP calls (see `docs/MCP_SPEC.md` §1).
//!
//! Order: explicit `project` argument (`global`, existing name, or absolute path) → MCP roots
//! reported by the client → working directory of the stdio bridge → global only.

use std::path::Path;

use cobalt_core::enums::McpTransport;
use cobalt_core::error::Result;
use cobalt_core::mcp::{ResolvedProject, UNKNOWN_CLIENT};
use cobalt_core::model::{NewProject, Project};
use cobalt_core::search::ProjectScope;

use crate::daemon::Daemon;

/// Who is calling and from where.
#[derive(Debug, Clone)]
pub struct ClientContext {
    pub client_name: String,
    pub transport: McpTransport,
    /// Working directory of the `--mcp-stdio` bridge process, if known.
    pub cwd: Option<String>,
    /// Filesystem roots reported by the client (`roots/list`), as paths.
    pub roots: Vec<String>,
    /// Memories already sent to this client in this session (search answers do not repeat them).
    pub sent: std::sync::Arc<std::sync::Mutex<std::collections::HashSet<cobalt_core::Id>>>,
    /// One per connection: tells apart two sessions of the same client in folders with the
    /// same name, so they never share a claim (v1.44.0).
    pub session: cobalt_core::Id,
    /// What this session was last told about the other AIs' work (v1.52.0): project and cursor.
    pub news: std::sync::Arc<std::sync::Mutex<Option<crate::news::ProjectNews>>>,
}

impl ClientContext {
    pub fn new(transport: McpTransport) -> Self {
        Self {
            client_name: UNKNOWN_CLIENT.to_owned(),
            transport,
            cwd: None,
            roots: Vec::new(),
            sent: std::sync::Arc::default(),
            session: cobalt_core::ids::new_id(),
            news: std::sync::Arc::default(),
        }
    }
}

/// Outcome of resolution.
#[derive(Debug, Clone)]
pub enum Resolved {
    Global,
    Project { project: Project, created: bool },
}

impl Resolved {
    pub fn project_id(&self) -> Option<cobalt_core::Id> {
        match self {
            Self::Global => None,
            Self::Project { project, .. } => Some(project.id),
        }
    }

    /// Search scope: the project plus global, or global only.
    pub fn scope(&self) -> ProjectScope {
        match self {
            Self::Global => ProjectScope::Global,
            Self::Project { project, .. } => ProjectScope::ProjectAndGlobal(project.id),
        }
    }

    pub fn root_path(&self) -> Option<&str> {
        match self {
            Self::Global => None,
            Self::Project { project, .. } => project.root_path.as_deref(),
        }
    }

    pub fn to_output(&self) -> Option<ResolvedProject> {
        match self {
            Self::Global => None,
            Self::Project { project, created } => Some(ResolvedProject {
                id: project.id,
                name: project.name.clone(),
                root_path: project.root_path.clone(),
                created: *created,
            }),
        }
    }
}

/// Converts a `file://` URI (MCP roots) into a plain path.
pub fn uri_to_path(uri: &str) -> Option<String> {
    let rest = uri.strip_prefix("file://")?;
    let rest = rest.strip_prefix("localhost").unwrap_or(rest);
    let decoded = percent_decode(rest);
    // Windows: file:///C:/x -> C:/x
    let trimmed =
        if decoded.len() > 2 && decoded.as_bytes()[0] == b'/' && decoded.as_bytes()[2] == b':' {
            decoded[1..].to_owned()
        } else {
            decoded
        };
    Some(trimmed)
}

fn percent_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%'
            && i + 2 < bytes.len()
            && let Ok(v) = u8::from_str_radix(&s[i + 1..i + 3], 16)
        {
            out.push(v);
            i += 3;
            continue;
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// For a path inside a linked git worktree (`git worktree add`), the same path inside the
/// main checkout. `None` for main checkouts, submodules and paths outside git.
pub fn main_checkout_path(path: &Path) -> Option<std::path::PathBuf> {
    let (worktree, main) = worktree_roots(path)?;
    // The root is canonical: a path that reached it through a symlink is canonicalized too.
    let rel = path
        .strip_prefix(&worktree)
        .map(Path::to_path_buf)
        .or_else(|_| {
            dunce::canonicalize(path)
                .ok()
                .and_then(|p| p.strip_prefix(&worktree).ok().map(Path::to_path_buf))
                .ok_or(())
        });
    Some(main.join(rel.ok()?))
}

/// A linked git worktree that contains `path`: its root and the main checkout root it mirrors.
/// Evidence saved from the main checkout is checked against the worktree's own files.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Worktree {
    pub root: std::path::PathBuf,
    pub main: std::path::PathBuf,
}

impl Worktree {
    pub fn of(path: &Path) -> Option<Self> {
        worktree_roots(path).map(|(root, main)| Self { root, main })
    }

    /// The worktree's copy of a file saved under the main checkout, if it is under it.
    pub fn map(&self, main_path: &str) -> Option<std::path::PathBuf> {
        let p = Path::new(main_path);
        let rel = p
            .strip_prefix(&self.main)
            .ok()
            .map(Path::to_path_buf)
            .or_else(|| {
                let canon = dunce::canonicalize(p.parent()?).ok()?.join(p.file_name()?);
                canon.strip_prefix(&self.main).ok().map(Path::to_path_buf)
            })?;
        Some(self.root.join(rel))
    }
}

fn worktree_roots(path: &Path) -> Option<(std::path::PathBuf, std::path::PathBuf)> {
    let worktree = path.ancestors().find(|dir| dir.join(".git").exists())?;
    let dot_git = std::fs::read_to_string(worktree.join(".git")).ok()?; // a dir fails here
    let gitdir = Path::new(dot_git.trim().strip_prefix("gitdir:")?.trim());
    let gitdir = worktree.join(gitdir); // relative gitdirs are relative to the worktree
    // Only linked worktrees have `commondir` (submodules do not).
    let common = std::fs::read_to_string(gitdir.join("commondir")).ok()?;
    let common = dunce::canonicalize(gitdir.join(common.trim())).ok()?;
    if common.file_name()? != ".git" {
        return None; // bare repository: no main checkout
    }
    let main = common.parent()?;
    let root = dunce::canonicalize(worktree).unwrap_or_else(|_| worktree.to_path_buf());
    Some((root, main.to_path_buf()))
}

/// Directories too broad to be a project (home, filesystem root).
fn is_too_broad(path: &str) -> bool {
    let p = Path::new(path);
    if p.parent().is_none() {
        return true;
    }
    let home = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE"));
    home.is_some_and(|h| Path::new(&h) == p)
}

impl Daemon {
    /// Resolution for tools that write: an unknown plain project name creates that project.
    pub async fn resolve_project(
        &self,
        arg: Option<&str>,
        ctx: &ClientContext,
    ) -> Result<Resolved> {
        self.resolve_project_with(arg, ctx, true).await
    }

    /// Resolution for tools that only read: an unknown plain name never creates a project (a
    /// typo or a worktree folder name would leave an empty one); auto-detection is used instead.
    pub async fn resolve_project_for_read(
        &self,
        arg: Option<&str>,
        ctx: &ClientContext,
    ) -> Result<Resolved> {
        self.resolve_project_with(arg, ctx, false).await
    }

    /// The caller's own checkout when it is a linked git worktree: the explicit absolute
    /// `project` path, else the first usable MCP root, else the bridge's working directory.
    pub fn caller_worktree(&self, arg: Option<&str>, ctx: &ClientContext) -> Option<Worktree> {
        let explicit = arg
            .map(str::trim)
            .filter(|a| Path::new(a).is_absolute())
            .map(str::to_owned);
        let place = explicit
            .or_else(|| ctx.roots.iter().find(|r| !is_too_broad(r)).cloned())
            .or_else(|| ctx.cwd.clone().filter(|c| !is_too_broad(c)))?;
        Worktree::of(Path::new(&place))
    }

    /// Claim holder / board author: `client@place#tag`, the tag being per connection (v1.44.0).
    pub fn holder(&self, arg: Option<&str>, ctx: &ClientContext) -> String {
        let tag = ctx.session.simple().to_string();
        format!(
            "{}@{}#{}",
            cobalt_core::config::client_slug(&ctx.client_name),
            self.caller_place(arg, ctx),
            &tag[tag.len() - 4..]
        )
    }

    /// Where the caller works, for claim holders: its worktree folder name, else the folder of
    /// its explicit path / MCP root / working directory, else `main`.
    pub fn caller_place(&self, arg: Option<&str>, ctx: &ClientContext) -> String {
        if let Some(wt) = self.caller_worktree(arg, ctx)
            && let Some(name) = wt.root.file_name()
        {
            return name.to_string_lossy().into_owned();
        }
        arg.map(str::trim)
            .filter(|a| Path::new(a).is_absolute())
            .map(str::to_owned)
            .or_else(|| ctx.roots.iter().find(|r| !is_too_broad(r)).cloned())
            .or_else(|| ctx.cwd.clone().filter(|c| !is_too_broad(c)))
            .and_then(|p| {
                Path::new(&p)
                    .file_name()
                    .map(|n| n.to_string_lossy().into_owned())
            })
            .unwrap_or_else(|| "main".to_owned())
    }

    async fn resolve_project_with(
        &self,
        arg: Option<&str>,
        ctx: &ClientContext,
        create_named: bool,
    ) -> Result<Resolved> {
        if let Some(raw) = arg.map(str::trim).filter(|s| !s.is_empty()) {
            if raw.eq_ignore_ascii_case("global") {
                return Ok(Resolved::Global);
            }
            if let Some(project) = self.store().find_project_by_name(raw).await? {
                return Ok(Resolved::Project {
                    project,
                    created: false,
                });
            }
            if Path::new(raw).is_absolute() {
                return self.resolve_path(raw, self.may_create_project(ctx)).await;
            }
            if !create_named {
                return Box::pin(self.resolve_project_with(None, ctx, false)).await;
            }
            // Unknown plain name: create it (AIs often name the project they are working on).
            let project = self
                .store()
                .create_project(NewProject {
                    name: raw.to_owned(),
                    root_path: None,
                    color_hex: None,
                })
                .await?;
            return Ok(Resolved::Project {
                project,
                created: true,
            });
        }
        let create = self.may_create_project(ctx);
        for root in &ctx.roots {
            if !is_too_broad(root) {
                return self.resolve_path(root, create).await;
            }
        }
        if let Some(cwd) = ctx.cwd.as_deref().filter(|c| !is_too_broad(c)) {
            return self.resolve_path(cwd, create).await;
        }
        Ok(Resolved::Global)
    }

    pub(crate) async fn find_project_at_path(&self, path: &str) -> Result<Option<Project>> {
        let store = self.store();
        if let Some(project) = store.resolve_project_by_path(path, false).await? {
            return Ok(Some(project));
        }
        // A linked git worktree belongs to the project of its main checkout.
        if let Some(main) = main_checkout_path(Path::new(path)) {
            return store
                .resolve_project_by_path(&main.to_string_lossy(), false)
                .await;
        }
        Ok(None)
    }

    /// A folder an AI works in becomes a project on first use, but only for an AI that may
    /// write and outside Read-Only mode: a read-only caller never creates one (v1.44.0).
    fn may_create_project(&self, ctx: &ClientContext) -> bool {
        self.permission(&ctx.client_name) == cobalt_core::config::ClientPermission::ReadWrite
            && !self.is_read_only()
    }

    async fn resolve_path(&self, path: &str, create: bool) -> Result<Resolved> {
        if let Some(project) = self.find_project_at_path(path).await? {
            return Ok(Resolved::Project {
                project,
                created: false,
            });
        }
        if !create {
            return Ok(Resolved::Global);
        }
        Ok(
            match self.store().resolve_project_by_path(path, true).await? {
                Some(project) => Resolved::Project {
                    project,
                    created: true,
                },
                None => Resolved::Global,
            },
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn converts_file_uris() {
        assert_eq!(
            uri_to_path("file:///home/a/my%20app").as_deref(),
            Some("/home/a/my app")
        );
        assert_eq!(
            uri_to_path("file:///C:/Users/a/app").as_deref(),
            Some("C:/Users/a/app")
        );
        assert_eq!(uri_to_path("https://x"), None);
    }

    #[test]
    fn linked_worktrees_map_to_the_main_checkout() {
        let tmp = tempfile::tempdir().unwrap();
        let main = tmp.path().join("app");
        let wt = tmp.path().join("app-agent");
        let admin = main.join(".git/worktrees/app-agent");
        std::fs::create_dir_all(&admin).unwrap();
        std::fs::create_dir_all(wt.join("src")).unwrap();
        std::fs::write(admin.join("commondir"), "../..\n").unwrap();
        std::fs::write(wt.join(".git"), format!("gitdir: {}\n", admin.display())).unwrap();
        let main = dunce::canonicalize(&main).unwrap();

        assert_eq!(main_checkout_path(&wt), Some(main.clone()));
        // Files saved under the main checkout map to the worktree's own copy.
        let worktree = Worktree::of(&wt.join("src")).unwrap();
        let wt_root = dunce::canonicalize(&wt).unwrap();
        assert_eq!(worktree.root, wt_root);
        assert_eq!(
            worktree.map(&main.join("src/lib.rs").to_string_lossy()),
            Some(wt_root.join("src/lib.rs"))
        );
        assert_eq!(worktree.map("/elsewhere/lib.rs"), None);
        assert_eq!(main_checkout_path(&wt.join("src")), Some(main.join("src")));
        // A path that reaches the worktree through a symlink maps too (v1.44.0).
        #[cfg(unix)]
        {
            let alias = tmp.path().join("alias");
            std::os::unix::fs::symlink(&wt, &alias).unwrap();
            assert_eq!(
                main_checkout_path(&alias.join("src")),
                Some(main.join("src"))
            );
        }
        // The main checkout itself and submodules (no commondir) are left alone.
        assert_eq!(main_checkout_path(&main), None);
        let sub = tmp.path().join("sub");
        std::fs::create_dir_all(main.join(".git/modules/sub")).unwrap();
        std::fs::create_dir_all(&sub).unwrap();
        std::fs::write(
            sub.join(".git"),
            format!("gitdir: {}\n", main.join(".git/modules/sub").display()),
        )
        .unwrap();
        assert_eq!(main_checkout_path(&sub), None);
    }

    #[test]
    fn broad_paths_are_rejected() {
        assert!(is_too_broad("/"));
        assert!(!is_too_broad("/home/someone/projects/cobalt"));
    }
}
