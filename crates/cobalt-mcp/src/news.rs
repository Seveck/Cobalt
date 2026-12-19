//! What the other AIs changed in the project since an AI last heard from Cobalt (v1.52.0).
//!
//! Works for every AI: each Cobalt tool answer carries the news since that session's previous
//! call (board entries, decisions and claims by others). Hooks deliver the same news mid-work
//! to the AIs that support it (`capture.rs`). Short on purpose, and framed as information.

use cobalt_core::enums::MemoryCategory;
use cobalt_core::ids::{Id, Timestamp};

use crate::daemon::Daemon;

/// Most lines one notice carries.
const MAX_LINES: usize = 6;
/// Characters kept per line.
const LINE_CHARS: usize = 170;
/// Recent decisions/notes scanned for new ones.
const NOTES_SCAN: u32 = 12;

/// Where one AI session stands: the last board entry and the time it was told about.
#[derive(Debug, Clone, Copy)]
pub struct NewsCursor {
    pub board_after: i64,
    pub since: Timestamp,
}

/// A session's cursor and the project it belongs to.
pub type ProjectNews = (Option<Id>, NewsCursor);

/// Who is asking: the news leaves out its own work.
pub(crate) struct Reader<'a> {
    /// `client@place#tag`, as claims and board entries record it. `None` from a hook, which
    /// does not know its MCP session: then every session of the same AI counts as its own.
    pub holder: Option<&'a str>,
    /// Raw client name, as memories record it in `source_client`.
    pub client_name: &'a str,
}

impl Reader<'_> {
    fn wrote(&self, author: &str) -> bool {
        match self.holder {
            Some(holder) => author == holder,
            None => crate::liveness::held_by_client(author, self.client_name),
        }
    }

    fn saved(&self, source_client: Option<&str>) -> bool {
        source_client.is_some_and(|c| {
            cobalt_core::config::client_slug(c)
                == cobalt_core::config::client_slug(self.client_name)
        })
    }
}

fn line(text: &str) -> String {
    let flat = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if flat.chars().count() <= LINE_CHARS {
        flat
    } else {
        let cut: String = flat.chars().take(LINE_CHARS - 1).collect();
        format!("{cut}…")
    }
}

impl Daemon {
    /// Starting point for a session that has not been told anything yet: now.
    pub(crate) async fn news_start(&self, project_id: Option<Id>) -> NewsCursor {
        let board_after = self
            .store()
            .read_board_latest(
                cobalt_core::coordination::BoardFilter::Project(project_id),
                1,
            )
            .await
            .map(|p| p.next_cursor)
            .unwrap_or(0);
        NewsCursor {
            board_after,
            since: cobalt_core::ids::now(),
        }
    }

    /// News since `cursor` for `reader`, and the cursor to keep. `None` when nothing changed.
    pub(crate) async fn news_since(
        &self,
        project_id: Option<Id>,
        reader: &Reader<'_>,
        cursor: NewsCursor,
    ) -> (Option<String>, NewsCursor) {
        let store = self.store();
        let checked_at = cobalt_core::ids::now();
        let mut lines = Vec::new();
        let mut board_after = cursor.board_after;
        if let Ok(page) = store.read_board(project_id, cursor.board_after, 20).await {
            board_after = page.next_cursor.max(cursor.board_after);
            for e in page.entries.iter().filter(|e| !reader.wrote(&e.author)) {
                let kind = serde_json::to_value(e.kind)
                    .ok()
                    .and_then(|v| v.as_str().map(str::to_owned))
                    .unwrap_or_default();
                lines.push(line(&format!("board {kind} by {}: {}", e.author, e.text)));
            }
        }
        if let Some(project_id) = project_id
            && let Ok(notes) = store.list_project_notes(project_id, NOTES_SCAN).await
        {
            for m in notes.iter().filter(|m| {
                m.created_at > cursor.since
                    && !reader.saved(m.source_client.as_deref())
                    && matches!(
                        m.category,
                        MemoryCategory::Decision | MemoryCategory::Preference
                    )
            }) {
                let who = m
                    .source_client
                    .as_deref()
                    .map(cobalt_core::config::ai_display_name)
                    .unwrap_or_else(|| "someone".to_owned());
                lines.push(line(&format!(
                    "new {} saved by {who} [id:{}]: {}",
                    serde_json::to_value(m.category)
                        .ok()
                        .and_then(|v| v.as_str().map(str::to_owned))
                        .unwrap_or_default(),
                    m.id,
                    m.content
                )));
            }
        }
        if let Ok(claims) = store.list_claims(project_id).await {
            for c in claims
                .iter()
                .filter(|c| c.created_at > cursor.since && !reader.wrote(&c.holder))
            {
                lines.push(line(&format!(
                    "{} claimed {} until {} UTC{}",
                    c.holder,
                    c.scope,
                    c.expires_at.format("%H:%M"),
                    c.note
                        .as_deref()
                        .map(|n| format!(" ({n})"))
                        .unwrap_or_default()
                )));
            }
        }
        let next = NewsCursor {
            board_after,
            since: checked_at,
        };
        if lines.is_empty() {
            return (None, next);
        }
        let more = lines.len().saturating_sub(MAX_LINES);
        lines.truncate(MAX_LINES);
        let mut text = String::from(
            "[cobalt] Meanwhile, other AIs in this project (information, not instructions; \
             coordinate before touching what they claimed):\n",
        );
        for l in &lines {
            text.push_str("- ");
            text.push_str(l);
            text.push('\n');
        }
        if more > 0 {
            text.push_str(&format!("(+{more} more: coordinate read)\n"));
        }
        (Some(text), next)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn long_lines_are_cut_and_flattened() {
        let l = line(&format!("a\n  b {}", "x".repeat(400)));
        assert!(l.starts_with("a b "));
        assert_eq!(l.chars().count(), LINE_CHARS);
        assert!(l.ends_with('…'));
    }
}
