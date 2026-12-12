//! Coordination between AI agents working on the same project at once (contract v1.42.0).
//!
//! Two primitives, both scoped to a project (or global) and both cooperative: Cobalt arbitrates,
//! but cannot stop an agent that ignores them.
//! - **Claims**: an agent reserves a task or a path for a while. Overlapping claims by another
//!   holder are refused; the holder renews or releases with the secret `token` it received.
//! - **Board**: short shared entries (decision, blocker, next step, done, note) read
//!   incrementally with a cursor, so every agent sees what changed since its last read.

use async_trait::async_trait;
use serde::{Deserialize, Serialize};

use crate::error::{CobaltError, Result};
use crate::ids::{Id, Timestamp};

/// Longest a claim may live before it must be renewed.
pub const MAX_CLAIM_TTL_SECS: u32 = 4 * 60 * 60;
/// Default claim lifetime.
pub const DEFAULT_CLAIM_TTL_SECS: u32 = 30 * 60;
/// Board entries older than this are pruned.
pub const BOARD_RETENTION_DAYS: i64 = 14;
/// Longest board entry text, in characters.
pub const MAX_BOARD_TEXT_CHARS: usize = 600;
/// Most entries returned by one board read.
pub const MAX_BOARD_PAGE: u32 = 50;

/// What a claim reserves. Serialized as `"task:<name>"` or `"path:<relative/path>"`.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub enum ClaimScope {
    /// A named unit of work; overlaps only an equal name (case-insensitive).
    Task(String),
    /// A file or folder, relative to the project root with `/` separators; overlaps itself, its
    /// parents and its children (`src` overlaps `src/a.rs`, not `src2`).
    Path(String),
}

impl ClaimScope {
    /// Parses and normalizes `task:<name>` / `path:<path>`.
    pub fn parse(raw: &str) -> Result<Self> {
        let invalid = || {
            CobaltError::InvalidInput(
                "claim scope must be \"task:<name>\" or \"path:<relative path>\"".into(),
            )
        };
        let (kind, value) = raw.split_once(':').ok_or_else(invalid)?;
        let value = value.trim();
        if value.is_empty() || value.chars().count() > 200 {
            return Err(invalid());
        }
        match kind.trim().to_ascii_lowercase().as_str() {
            "task" => Ok(Self::Task(value.to_lowercase())),
            "path" => {
                let path = value.replace('\\', "/");
                let parts: Vec<&str> = path
                    .split('/')
                    .filter(|p| !p.is_empty() && *p != ".")
                    .collect();
                // `C:/...` is absolute on Windows (v1.44.0).
                let drive = parts
                    .first()
                    .is_some_and(|p| p.len() == 2 && p.ends_with(':'));
                if parts.is_empty() || parts.contains(&"..") || path.starts_with('/') || drive {
                    return Err(CobaltError::InvalidInput(
                        "claim paths are relative to the project root, without '..'".into(),
                    ));
                }
                Ok(Self::Path(parts.join("/")))
            }
            _ => Err(invalid()),
        }
    }

    /// Whether two scopes reserve any of the same work.
    pub fn overlaps(&self, other: &Self) -> bool {
        match (self, other) {
            (Self::Task(a), Self::Task(b)) => a == b,
            // Case-insensitive: on Windows and default macOS volumes `SRC` and `src` are the same
            // folder; on Linux this only errs on the safe side (v1.44.0).
            (Self::Path(a), Self::Path(b)) => {
                let (a, b) = (a.to_lowercase(), b.to_lowercase());
                a == b || under(&a, &b) || under(&b, &a)
            }
            _ => false,
        }
    }
}

fn under(child: &str, parent: &str) -> bool {
    child
        .strip_prefix(parent)
        .is_some_and(|rest| rest.starts_with('/'))
}

impl std::fmt::Display for ClaimScope {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Task(t) => write!(f, "task:{t}"),
            Self::Path(p) => write!(f, "path:{p}"),
        }
    }
}

impl Serialize for ClaimScope {
    fn serialize<S: serde::Serializer>(&self, s: S) -> std::result::Result<S::Ok, S::Error> {
        s.serialize_str(&self.to_string())
    }
}

impl<'de> Deserialize<'de> for ClaimScope {
    fn deserialize<D: serde::Deserializer<'de>>(d: D) -> std::result::Result<Self, D::Error> {
        let raw = String::deserialize(d)?;
        Self::parse(&raw).map_err(serde::de::Error::custom)
    }
}

/// An active reservation. `token` is only ever returned to its holder.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Claim {
    pub id: Id,
    pub project_id: Option<Id>,
    pub scope: ClaimScope,
    /// Who holds it: the AI client plus where it works, e.g. `claude-code@agent-wt`.
    pub holder: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    pub created_at: Timestamp,
    pub expires_at: Timestamp,
    /// Secret needed to renew or release; omitted when shown to anyone else.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub token: Option<Id>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct NewClaim {
    pub project_id: Option<Id>,
    pub scope: ClaimScope,
    pub holder: String,
    pub note: Option<String>,
    /// Clamped to `1..=MAX_CLAIM_TTL_SECS`.
    pub ttl_secs: u32,
}

/// Result of a claim attempt. Expired claims never block; a claim of the same scope by the
/// same holder extends it (same token).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "outcome", rename_all = "snake_case")]
pub enum ClaimOutcome {
    Granted {
        claim: Claim,
    },
    /// Another holder has an overlapping active claim (shown without its token).
    Conflict {
        held_by: Claim,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BoardKind {
    Decision,
    Blocker,
    Next,
    Done,
    Note,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct BoardEntry {
    /// Monotonic per database: the read cursor.
    pub seq: i64,
    pub project_id: Option<Id>,
    pub kind: BoardKind,
    pub author: String,
    pub text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub task: Option<String>,
    /// Memories this entry refers to (evidence, decisions).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub refs: Vec<Id>,
    pub created_at: Timestamp,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct NewBoardEntry {
    pub project_id: Option<Id>,
    pub kind: BoardKind,
    pub author: String,
    /// At most `MAX_BOARD_TEXT_CHARS` characters.
    pub text: String,
    pub task: Option<String>,
    pub refs: Vec<Id>,
}

/// Which board entries a latest-page read covers (v1.44.0).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BoardFilter {
    /// Every project and global.
    All,
    /// One project, or global (`None`).
    Project(Option<Id>),
}

/// Entries after a cursor, oldest first. Pass `next_cursor` to the next read.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct BoardPage {
    pub entries: Vec<BoardEntry>,
    pub next_cursor: i64,
    /// More entries exist after `next_cursor`.
    pub more: bool,
}

/// Storage for claims and the board. Defaults report `Unsupported` so stores without it compile.
#[async_trait]
pub trait CoordinationRepository: Send + Sync {
    /// Atomic: prunes expired claims, refuses overlaps with other holders, grants or extends.
    async fn claim(&self, new: NewClaim) -> Result<ClaimOutcome> {
        let _ = new;
        Err(CobaltError::Unsupported("claims".into()))
    }
    /// Extends a live claim; `NotFound` when the token is unknown, released or expired.
    async fn renew_claim(&self, token: Id, ttl_secs: u32) -> Result<Claim> {
        let _ = (token, ttl_secs);
        Err(CobaltError::Unsupported("claims".into()))
    }
    /// Releases a claim; `false` when the token is unknown or already gone.
    async fn release_claim(&self, token: Id) -> Result<bool> {
        let _ = token;
        Err(CobaltError::Unsupported("claims".into()))
    }
    /// Active claims of the project (and global ones when `project_id` is `None`), without
    /// tokens, oldest first.
    async fn list_claims(&self, project_id: Option<Id>) -> Result<Vec<Claim>> {
        let _ = project_id;
        Err(CobaltError::Unsupported("claims".into()))
    }
    /// Appends an entry (prunes entries older than `BOARD_RETENTION_DAYS`).
    async fn post_board(&self, new: NewBoardEntry) -> Result<BoardEntry> {
        let _ = new;
        Err(CobaltError::Unsupported("board".into()))
    }
    /// Entries of the project with `seq > after`, oldest first, at most `limit`
    /// (clamped to `1..=MAX_BOARD_PAGE`).
    async fn read_board(
        &self,
        project_id: Option<Id>,
        after: i64,
        limit: u32,
    ) -> Result<BoardPage> {
        let _ = (project_id, after, limit);
        Err(CobaltError::Unsupported("board".into()))
    }

    /// Desktop "Agents" view (v1.43.0): active claims of every project and global, without
    /// tokens, oldest first.
    async fn list_all_claims(&self) -> Result<Vec<Claim>> {
        Err(CobaltError::Unsupported("claims".into()))
    }
    /// Desktop "Agents" view (v1.43.0): board entries of every project and global with
    /// `seq > after`, oldest first, at most `limit` (clamped to `1..=MAX_BOARD_PAGE`).
    async fn read_board_all(&self, after: i64, limit: u32) -> Result<BoardPage> {
        let _ = (after, limit);
        Err(CobaltError::Unsupported("board".into()))
    }
    /// The newest `limit` entries (clamped to `1..=MAX_BOARD_PAGE`), oldest first, with
    /// `next_cursor` = the highest `seq` seen so a later `read_board(after = next_cursor)` only
    /// returns newer entries; `more` is always `false` (v1.44.0). The default pages through
    /// `read_board` / `read_board_all`; stores should override it with one query.
    async fn read_board_latest(&self, filter: BoardFilter, limit: u32) -> Result<BoardPage> {
        let limit = limit.clamp(1, MAX_BOARD_PAGE) as usize;
        let mut newest = std::collections::VecDeque::with_capacity(limit + 1);
        let mut after = 0;
        loop {
            let page = match filter {
                BoardFilter::All => self.read_board_all(after, MAX_BOARD_PAGE).await?,
                BoardFilter::Project(project) => {
                    self.read_board(project, after, MAX_BOARD_PAGE).await?
                }
            };
            for entry in page.entries {
                newest.push_back(entry);
                if newest.len() > limit {
                    newest.pop_front();
                }
            }
            if page.next_cursor <= after || !page.more {
                after = after.max(page.next_cursor);
                break;
            }
            after = page.next_cursor;
        }
        Ok(BoardPage {
            entries: newest.into(),
            next_cursor: after,
            more: false,
        })
    }
    /// The user frees a claim by its `id` (no token: the user outranks every agent). `false`
    /// when it is unknown or already gone.
    async fn force_release_claim(&self, id: Id) -> Result<bool> {
        let _ = id;
        Err(CobaltError::Unsupported("claims".into()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scopes_parse_normalize_and_overlap() {
        let p = |s: &str| ClaimScope::parse(s).unwrap();
        assert_eq!(p("path:./src//a.rs").to_string(), "path:src/a.rs");
        assert_eq!(p("path:src\\ui").to_string(), "path:src/ui");
        assert_eq!(p("task: Login Page").to_string(), "task:login page");
        assert!(p("path:src").overlaps(&p("path:src/a.rs")));
        assert!(p("path:src/a.rs").overlaps(&p("path:src")));
        assert!(!p("path:src").overlaps(&p("path:src2/a.rs")));
        assert!(p("task:login").overlaps(&p("task:LOGIN")));
        assert!(!p("task:src").overlaps(&p("path:src")));
        assert!(p("path:SRC/Router.rs").overlaps(&p("path:src")));
        assert_eq!(p("TASK:Login").to_string(), "task:login");
        for bad in [
            "src",
            "path:",
            "path:../x",
            "path:/etc",
            "path:C:\\repo\\src",
            "path:c:/repo",
            "file:x",
            "task:",
        ] {
            assert!(ClaimScope::parse(bad).is_err(), "{bad}");
        }
    }
}

/// `get_coordination` (v1.43.0): what the desktop "Agents" view shows.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CoordinationSnapshotRequest {
    /// Newest board entries to return (default and max `MAX_BOARD_PAGE`) (v1.44.0).
    #[serde(default)]
    pub limit: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CoordinationSnapshot {
    /// Every active claim, without tokens, oldest first.
    pub claims: Vec<Claim>,
    pub board: BoardPage,
}

/// `force_release_claim` (v1.43.0).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ForceReleaseClaimRequest {
    pub id: Id,
}
