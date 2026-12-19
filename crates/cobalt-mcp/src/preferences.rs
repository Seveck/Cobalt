//! Preferences the user asked an AI to save (v1.51.0).
//!
//! An AI that passes `user_request` (the user's own words) saves a preference active at once, so
//! it never waits in the inbox for an approval the user forgets. The user is notified and the
//! save is listed under Propuestas → Aceptadas, where it can be undone. Cobalt cannot see the
//! conversation while the AI works, so it checks afterwards: each turn end of that AI reports the
//! user's message (hooks), and a preference whose words the user never wrote goes back to the
//! inbox as a pending proposal (an injected instruction cannot fake the user's request).

use std::collections::VecDeque;
use std::time::{Duration, Instant};

use cobalt_core::config::canonical_client_key;
use cobalt_core::enums::{MemoryChangeKind, ProposalKind, ProposalStatus};
use cobalt_core::ids::Id;
use cobalt_core::model::{Memory, MemoryChanged, NewMemoryProposal};

use crate::daemon::Daemon;
use crate::tools::preview;

/// How long a requested preference waits for the user's message to confirm it.
const VERIFY_WINDOW: Duration = Duration::from_secs(2 * 3600);
/// Turn ends of the same AI without the words before the preference goes back to the inbox.
/// More than one: two sessions of the same AI may run at once, and the other one can end first.
const MAX_MISSES: u8 = 3;
/// Recent user messages kept per AI (any of them may hold the request).
const RECENT_MESSAGES: usize = 8;

#[derive(Debug, Clone)]
pub(crate) struct RequestedPreference {
    client_key: String,
    client_name: String,
    memory_id: Id,
    proposal_id: Option<Id>,
    project_id: Option<Id>,
    words: String,
    content: String,
    at: Instant,
    misses: u8,
}

#[derive(Debug, Default)]
pub(crate) struct PreferenceChecks {
    pending: Vec<RequestedPreference>,
    /// `(client_key, normalized message, when)`, newest last.
    recent: VecDeque<(String, String, Instant)>,
}

/// Lowercase letters and digits only, accents removed, single spaces: "¡Sí, guárdala!" and
/// "si guardala" compare equal.
pub(crate) fn normalize(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for c in text.chars().flat_map(char::to_lowercase) {
        let c = match c {
            'á' | 'à' | 'ä' | 'â' => 'a',
            'é' | 'è' | 'ë' | 'ê' => 'e',
            'í' | 'ì' | 'ï' | 'î' => 'i',
            'ó' | 'ò' | 'ö' | 'ô' => 'o',
            'ú' | 'ù' | 'ü' | 'û' => 'u',
            'ñ' => 'n',
            'ç' => 'c',
            c if c.is_alphanumeric() => c,
            _ => ' ',
        };
        if c == ' ' && (out.is_empty() || out.ends_with(' ')) {
            continue;
        }
        out.push(c);
    }
    out.trim_end().to_owned()
}

/// The quote split where an AI joins pieces of one message: brackets, quotes, ellipses, new
/// lines ("Preferencia mía: … técnica. (sí, guárdalas todas)" quotes two places of one message).
fn quote_parts(words: &str) -> Vec<String> {
    words
        .replace("...", "…")
        .split(['(', ')', '[', ']', '"', '“', '”', '«', '»', '…', '\n'])
        .map(normalize)
        .filter(|p| !p.is_empty())
        .collect()
}

/// `true` when every part of the quote appears in one of the user's recent `messages`
/// (normalized).
fn found(messages: &[&str], words: &str) -> bool {
    let parts = quote_parts(words);
    !parts.is_empty()
        && parts
            .iter()
            .all(|p| messages.iter().any(|m| m.contains(p.as_str())))
}

/// `true` when the user's message contains the quoted words.
#[cfg(test)]
pub(crate) fn said(message: &str, words: &str) -> bool {
    found(&[&normalize(message)], words)
}

impl Daemon {
    /// After saving a preference the user asked for: list it as accepted, remember to check the
    /// user's words, notify the user.
    pub(crate) async fn record_requested_preference(
        &self,
        client_name: &str,
        memory: &Memory,
        words: &str,
    ) {
        let proposal = self
            .store()
            .add_proposal(NewMemoryProposal {
                project_id: memory.project_id,
                client_name: client_name.to_owned(),
                kind: ProposalKind::Preference,
                content: preview(&memory.content, 300),
                evidence: Some(format!("«{}»", preview(words.trim(), 200))),
            })
            .await
            .ok()
            .flatten();
        let mut proposal_id = None;
        if let Some(p) = proposal
            && self
                .store()
                .set_proposal_status(p.id, ProposalStatus::Accepted, Some(memory.id))
                .await
                .is_ok()
        {
            proposal_id = Some(p.id);
        }
        let entry = RequestedPreference {
            client_key: canonical_client_key(client_name),
            client_name: client_name.to_owned(),
            memory_id: memory.id,
            proposal_id,
            project_id: memory.project_id,
            words: words.trim().to_owned(),
            content: memory.content.clone(),
            at: Instant::now(),
            misses: 0,
        };
        {
            let mut t = self.sessions.lock().unwrap_or_else(|p| p.into_inner());
            let checks = &mut t.preferences;
            // Said in an earlier turn that already ended: confirmed now.
            let recent: Vec<&str> = checks
                .recent
                .iter()
                .filter(|(k, _, at)| *k == entry.client_key && at.elapsed() < VERIFY_WINDOW)
                .map(|(_, m, _)| m.as_str())
                .collect();
            let said_before = found(&recent, &entry.words);
            if !said_before {
                checks.pending.push(entry);
            }
        }
        self.sink
            .preference_saved(client_name, &preview(&memory.content, 160));
        self.announce_proposals().await;
    }

    /// A turn of `client_name` ended with the user's `message`: confirm the preferences it holds,
    /// and send back to the inbox those still unconfirmed after [`MAX_MISSES`] turn ends.
    pub(crate) async fn check_requested_preferences(
        &self,
        client_name: &str,
        message: Option<&str>,
    ) {
        let Some(message) = message.map(str::trim).filter(|m| !m.is_empty()) else {
            return;
        };
        let key = canonical_client_key(client_name);
        let reverted: Vec<RequestedPreference> = {
            let mut t = self.sessions.lock().unwrap_or_else(|p| p.into_inner());
            let checks = &mut t.preferences;
            checks
                .recent
                .push_back((key.clone(), normalize(message), Instant::now()));
            while checks.recent.len() > RECENT_MESSAGES {
                checks.recent.pop_front();
            }
            // Never verified in time (an AI without turn-end hooks): it stays as saved.
            checks.pending.retain(|p| p.at.elapsed() < VERIFY_WINDOW);
            let recent: Vec<&str> = checks
                .recent
                .iter()
                .filter(|(k, _, _)| *k == key)
                .map(|(_, m, _)| m.as_str())
                .collect();
            let mut keep = Vec::new();
            let mut reverted = Vec::new();
            for mut p in std::mem::take(&mut checks.pending) {
                if p.client_key != key {
                    keep.push(p);
                    continue;
                }
                if found(&recent, &p.words) {
                    continue;
                }
                p.misses += 1;
                if p.misses >= MAX_MISSES {
                    reverted.push(p);
                } else {
                    keep.push(p);
                }
            }
            checks.pending = keep;
            reverted
        };
        if reverted.is_empty() {
            return;
        }
        for p in reverted {
            if let Err(err) = self
                .store()
                .archive_memory(
                    p.memory_id,
                    "the user's message did not contain the request: back to proposals",
                )
                .await
            {
                tracing::debug!(%err, "requested preference not reverted");
                continue;
            }
            let back = match p.proposal_id {
                Some(id) => self
                    .store()
                    .set_proposal_status(id, ProposalStatus::Pending, None)
                    .await
                    .is_ok(),
                None => false,
            };
            if !back {
                let _ = self
                    .store()
                    .add_proposal(NewMemoryProposal {
                        project_id: p.project_id,
                        client_name: p.client_name.clone(),
                        kind: ProposalKind::Preference,
                        content: preview(&p.content, 300),
                        evidence: Some(format!("«{}»", preview(&p.words, 200))),
                    })
                    .await;
            }
            self.emit_memory_changed(MemoryChanged {
                kind: MemoryChangeKind::Archived,
                memory_ids: vec![p.memory_id],
                source_client: Some(p.client_name.clone()),
            });
            self.sink
                .preference_reverted(&p.client_name, &preview(&p.content, 160));
        }
        self.announce_proposals().await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn words_match_without_accents_case_or_punctuation() {
        assert!(said(
            "¡Sí! Guárdala como preferencia, por favor.",
            "si, guardala"
        ));
        assert!(said(
            "Quiero que el código esté en inglés",
            "código esté en inglés"
        ));
        assert!(!said("No, déjalo así", "sí, guárdala"));
        assert!(!said("cualquier cosa", "   "));
        // Measured with Claude Code: it joined two places of the user's message.
        let message = "Te cuento cosas (sí, guárdalas todas):\n5. Preferencia mía: los mensajes de \
                       error van en español, sin trazas.\nNo cambies código todavía.";
        assert!(said(
            message,
            "Preferencia mía: los mensajes de error van en español, sin trazas. (sí, guárdalas todas)"
        ));
        assert!(said(
            message,
            "«Preferencia mía: los mensajes de error» … «sin trazas»"
        ));
        assert!(!said(
            message,
            "Preferencia mía: los mensajes van en inglés (sí, guárdalas todas)"
        ));
    }

    #[test]
    fn mcp_and_hook_names_of_one_ai_match() {
        for (mcp, hook) in [
            ("claude-code", "claude-code"),
            ("codex-mcp-client", "codex"),
            ("antigravity-client", "antigravity"),
            ("gemini-cli-mcp-client", "gemini-cli"),
        ] {
            assert_eq!(
                canonical_client_key(mcp),
                canonical_client_key(hook),
                "{mcp} / {hook}"
            );
        }
    }
}
