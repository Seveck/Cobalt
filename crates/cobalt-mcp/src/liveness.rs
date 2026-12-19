//! Which AI sessions are connected (v1.52.0).
//!
//! Measured with real AIs: a Codex killed mid-task kept two path claims for 30 minutes, the other
//! AIs respected them and the one that resumed told the user Codex "was still working". Cobalt
//! knows when a bridge connection closes, so a session that does not come back within
//! [`GRACE`] loses its claims, and the board says so. A bridge that reconnects (daemon restart)
//! keeps its session id (see `socket.rs`), so a restart never frees anything.

use std::collections::HashMap;
use std::sync::Arc;
use std::time::{Duration, Instant};

use cobalt_core::coordination::{BoardKind, Claim, NewBoardEntry};
use cobalt_core::ids::Id;

use crate::daemon::Daemon;

/// How long a closed session may take to come back before its claims are released.
pub(crate) const GRACE: Duration = Duration::from_secs(180);
/// Board author for the notes Cobalt itself writes.
pub(crate) const COBALT_AUTHOR: &str = "cobalt";

#[derive(Debug, Default)]
pub(crate) struct LiveSessions {
    sessions: HashMap<Id, Live>,
    /// `session|file` pairs already reported by [`Daemon::check_edits`].
    warned: std::collections::HashSet<String>,
}

#[derive(Debug)]
struct Live {
    open: u32,
    gone_since: Option<Instant>,
}

/// `true` when `holder` (`client@place#tag`) belongs to `session` of `client_name`.
pub(crate) fn held_by_session(holder: &str, client_name: &str, session: Id) -> bool {
    let tag = session.simple().to_string();
    let tag = &tag[tag.len() - 4..];
    holder.starts_with(&format!(
        "{}@",
        cobalt_core::config::client_slug(client_name)
    )) && holder.ends_with(&format!("#{tag}"))
}

/// `true` when `holder` belongs to any session of `client_name`.
pub(crate) fn held_by_client(holder: &str, client_name: &str) -> bool {
    holder.starts_with(&format!(
        "{}@",
        cobalt_core::config::client_slug(client_name)
    ))
}

impl Daemon {
    /// A bridge connection of `session` opened (first time or after a reconnect).
    pub(crate) fn session_opened(&self, session: Id) {
        let mut live = self.live.lock().unwrap_or_else(|p| p.into_inner());
        let entry = live.sessions.entry(session).or_insert(Live {
            open: 0,
            gone_since: None,
        });
        entry.open += 1;
        entry.gone_since = None;
    }

    /// A bridge connection closed. When it was the last one of `session` and the session is
    /// still gone after [`GRACE`], its claims are released.
    pub(crate) fn session_closed(self: &Arc<Self>, session: Id, client_name: String) {
        {
            let mut live = self.live.lock().unwrap_or_else(|p| p.into_inner());
            let Some(entry) = live.sessions.get_mut(&session) else {
                return;
            };
            entry.open = entry.open.saturating_sub(1);
            if entry.open > 0 {
                return;
            }
            entry.gone_since = Some(Instant::now());
        }
        let daemon = self.clone();
        tokio::spawn(async move {
            tokio::time::sleep(GRACE).await;
            let still_gone = {
                let mut live = daemon.live.lock().unwrap_or_else(|p| p.into_inner());
                let gone = live.sessions.get(&session).is_some_and(|e| {
                    e.open == 0 && e.gone_since.is_some_and(|t| t.elapsed() >= GRACE)
                });
                if gone {
                    live.sessions.remove(&session);
                }
                gone
            };
            if still_gone {
                daemon
                    .release_claims(
                        |c| held_by_session(&c.holder, &client_name, session),
                        &client_name,
                        ReleaseReason::Disconnected,
                    )
                    .await;
            }
        });
    }

    /// Releases the claims `which` selects and tells the other AIs on each project's board.
    pub(crate) async fn release_claims(
        &self,
        which: impl Fn(&Claim) -> bool,
        client_name: &str,
        reason: ReleaseReason,
    ) -> Vec<Claim> {
        let Ok(all) = self.store().list_all_claims().await else {
            return Vec::new();
        };
        let mut released = Vec::new();
        for claim in all.into_iter().filter(|c| which(c)) {
            if self
                .store()
                .force_release_claim(claim.id)
                .await
                .unwrap_or(false)
            {
                released.push(claim);
            }
        }
        let mut by_project: HashMap<Option<Id>, Vec<String>> = HashMap::new();
        for c in &released {
            by_project
                .entry(c.project_id)
                .or_default()
                .push(c.scope.to_string());
        }
        let who = cobalt_core::config::ai_display_name(client_name);
        let es = self.config.get().language == cobalt_core::enums::Language::Es;
        for (project_id, scopes) in by_project {
            let scopes = scopes.join(", ");
            let text = match (reason, es) {
                (ReleaseReason::Disconnected, true) => format!(
                    "{who} se desconectó y no volvió en {} minutos: Cobalt liberó sus reservas ({scopes}). Si dejó trabajo a medias, revisa esos archivos antes de seguir.",
                    GRACE.as_secs() / 60
                ),
                (ReleaseReason::Disconnected, false) => format!(
                    "{who} disconnected and did not come back within {} minutes: Cobalt released its claims ({scopes}). If it left work unfinished, check those files before continuing.",
                    GRACE.as_secs() / 60
                ),
                (ReleaseReason::TurnFailed, true) => format!(
                    "{who} se detuvo por un error o por quedarse sin cuota: Cobalt liberó sus reservas ({scopes}). El trabajo puede estar a medias; mira su traspaso antes de seguir."
                ),
                (ReleaseReason::TurnFailed, false) => format!(
                    "{who} stopped on an error or ran out of quota: Cobalt released its claims ({scopes}). The work may be unfinished; read its handoff before continuing."
                ),
            };
            let _ = self
                .store()
                .post_board(NewBoardEntry {
                    project_id,
                    kind: BoardKind::Blocker,
                    author: COBALT_AUTHOR.to_owned(),
                    text: text
                        .chars()
                        .take(cobalt_core::coordination::MAX_BOARD_TEXT_CHARS)
                        .collect(),
                    task: None,
                    refs: Vec::new(),
                })
                .await;
        }
        released
    }
}

impl Daemon {
    /// Compares the files an AI just edited with the project's claims (v1.52.0). Measured with
    /// real AIs: Codex edited claimed files without claiming. The board (which every AI's next
    /// Cobalt answer and hook carries) says so, once per session and file:
    /// - the file is under another AI's claim → blocker;
    /// - nobody claimed it while other AIs hold claims here → note.
    ///
    /// Solo work (no claims of other AIs in the project) never posts anything.
    pub(crate) async fn check_edits(
        &self,
        ctx: &crate::project::ClientContext,
        resolved: &crate::project::Resolved,
        session: &str,
        files: &[String],
    ) {
        let crate::project::Resolved::Project { project, .. } = resolved else {
            return;
        };
        if files.is_empty() {
            return;
        }
        let Ok(claims) = self.store().list_claims(Some(project.id)).await else {
            return;
        };
        let client = &ctx.client_name;
        if !claims.iter().any(|c| !held_by_client(&c.holder, client)) {
            return;
        }
        let roots: Vec<std::path::PathBuf> = [project.root_path.clone(), ctx.cwd.clone()]
            .into_iter()
            .flatten()
            .map(std::path::PathBuf::from)
            .collect();
        let who = cobalt_core::config::ai_display_name(client);
        let es = self.config.get().language == cobalt_core::enums::Language::Es;
        for file in files {
            let path = std::path::Path::new(file);
            let rel = roots
                .iter()
                .find_map(|r| path.strip_prefix(r).ok())
                .map(|p| p.to_string_lossy().replace('\\', "/"))
                .unwrap_or_else(|| file.replace('\\', "/"));
            let Ok(scope) = cobalt_core::coordination::ClaimScope::parse(&format!("path:{rel}"))
            else {
                continue;
            };
            let foreign: Vec<&Claim> = claims
                .iter()
                .filter(|c| !held_by_client(&c.holder, client) && c.scope.overlaps(&scope))
                .collect();
            let own = claims
                .iter()
                .any(|c| held_by_client(&c.holder, client) && c.scope.overlaps(&scope));
            let (kind, text) = if let Some(c) = foreign.first() {
                (
                    BoardKind::Blocker,
                    if es {
                        format!(
                            "{who} editó {rel}, que {} tiene reservado ({}). Coordinaos antes de seguir para no pisaros el trabajo.",
                            c.holder, c.scope
                        )
                    } else {
                        format!(
                            "{who} edited {rel}, which {} has claimed ({}). Coordinate before continuing so no work is overwritten.",
                            c.holder, c.scope
                        )
                    },
                )
            } else if !own {
                (
                    BoardKind::Note,
                    if es {
                        format!(
                            "{who} editó {rel} sin reservarlo mientras otras IAs trabajan en el proyecto."
                        )
                    } else {
                        format!(
                            "{who} edited {rel} without claiming it while other AIs work in this project."
                        )
                    },
                )
            } else {
                continue;
            };
            let first_time = {
                let mut live = self.live.lock().unwrap_or_else(|p| p.into_inner());
                live.warned
                    .insert(format!("{session}|{}", rel.to_lowercase()))
            };
            if !first_time {
                continue;
            }
            let _ = self
                .store()
                .post_board(NewBoardEntry {
                    project_id: Some(project.id),
                    kind,
                    author: COBALT_AUTHOR.to_owned(),
                    text,
                    task: None,
                    refs: Vec::new(),
                })
                .await;
        }
    }
}

/// Why Cobalt released claims on its own.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ReleaseReason {
    /// The session's bridge closed and did not reconnect within [`GRACE`].
    Disconnected,
    /// The AI's turn ended on an error (usage limit, quota, API failure).
    TurnFailed,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn holders_match_their_session_and_client_only() {
        let session = cobalt_core::ids::new_id();
        let tag = session.simple().to_string();
        let tag = &tag[tag.len() - 4..];
        assert!(held_by_session(
            &format!("codex@project#{tag}"),
            "codex-mcp-client",
            session
        ));
        assert!(!held_by_session(
            &format!("claude-code@project#{tag}"),
            "codex-mcp-client",
            session
        ));
        assert!(!held_by_session(
            "codex@project#zzzz",
            "codex-mcp-client",
            session
        ));
        assert!(held_by_client("codex@wt-a#1234", "codex-mcp-client"));
        assert!(!held_by_client("claude-code@wt-a#1234", "codex-mcp-client"));
    }
}
