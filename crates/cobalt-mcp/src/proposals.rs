//! Memory proposals (contract v1.14.0): decisions, fixes and preferences noticed in AI sessions.
//! Cheap, local heuristics on the last turn; nothing is saved until the user accepts it.

use cobalt_core::enums::{ProposalKind, ProposalStatus};
use cobalt_core::model::NewMemoryProposal;
use cobalt_core::scrubber::scrub;

use crate::daemon::Daemon;

/// At most this many proposals per turn (keeps the inbox calm).
pub const MAX_PER_TURN: usize = 3;
/// A pasted web conversation is reviewed on purpose, so it may propose more at once.
pub const MAX_PER_PASTE: usize = 12;
/// Longest pasted conversation accepted (characters).
pub const MAX_PASTE_CHARS: usize = 200_000;
const MIN_CHARS: usize = 25;
const MAX_CHARS: usize = 320;
/// Characters of the AI's message kept around the proposal as evidence (the inbox shows a
/// preview with "Ver más").
const EVIDENCE_AROUND_CHARS: usize = 1_600;
/// Characters of the user's request kept as evidence.
const EVIDENCE_REQUEST_CHARS: usize = 2_000;

const DECISION_CUES: &[&str] = &[
    "decidimos",
    "hemos decidido",
    "he decidido",
    "decidí ",
    "vamos a usar",
    "usaremos",
    "optamos por",
    "elegimos",
    "la decisión fue",
    "la decisión es usar",
    "se decidió",
    "we decided",
    "i decided",
    "decided to use",
    "we'll use",
    "we will use",
    "going with",
    "chose to",
    "the decision was",
];
const FIX_CUES: &[&str] = &[
    "causa raíz",
    "la causa era",
    "la causa es",
    "se debía a",
    "el fallo era",
    "el error era",
    "arreglado:",
    "lo arreglé",
    "se arregló",
    "root cause",
    "was caused by",
    "the bug was",
    "fixed by",
    "the fix was",
    "the fix is",
];
const PREFERENCE_CUES: &[&str] = &[
    "siempre ",
    "nunca ",
    "prefiero",
    "no quiero que",
    "quiero que siempre",
    "a partir de ahora",
    "always ",
    "never ",
    "i prefer",
    "from now on",
    "don't ever",
];

/// Markdown emphasis/code marks removed so they never leak into a memory.
fn plain(s: &str) -> String {
    s.replace("**", "").replace("__", "").replace('`', "")
}

/// A short "Label:" prefix (e.g. "IA:", "Usuario:", "Nota:") marks meta text, not a statement.
fn has_label_prefix(s: &str) -> bool {
    s.split_once(':')
        .is_some_and(|(head, _)| head.chars().count() <= 14 && !head.contains(' '))
}

fn sentences(text: &str) -> impl Iterator<Item = String> + '_ {
    text.split(['\n', '.', '!', '?', ';'])
        .map(|s| {
            plain(
                s.trim()
                    .trim_start_matches(['-', '*', '•', '>', '#', ' '])
                    .trim(),
            )
        })
        .map(|s| s.trim().to_owned())
        .filter(|s| (MIN_CHARS..=MAX_CHARS).contains(&s.chars().count()))
        .filter(|s| {
            !s.contains("```") && !s.starts_with('|') && !s.contains('"') && !s.contains('«')
        })
        .filter(|s| !has_label_prefix(s))
}

/// Words that make an "always/never" sentence durable rather than a one-off request.
const DURABLE_CUES: &[&str] = &[
    "a partir de ahora",
    "de ahora en adelante",
    "en adelante",
    "en el futuro",
    "cada vez que",
    "siempre que",
    "from now on",
    "going forward",
    "in the future",
    "whenever",
    "prefiero",
    "i prefer",
];

/// Preference candidates must read like a lasting rule from a person, not a task or a spec.
fn is_preference(s: &str) -> bool {
    let low = format!(" {}", s.to_lowercase());
    if !has_cue(s, PREFERENCE_CUES) {
        return false;
    }
    let durable = DURABLE_CUES.iter().any(|c| low.contains(c));
    // Code-like specs (`Scope::X(p)`, `top_k`) come from technical briefs, not personal taste;
    // numbered code lines (tabs), command flags (`-javaagent:…`) and paths come from tool output.
    let technical = s.contains("::")
        || s.contains('\t')
        || s.matches('/').count() >= 2
        || s.split_whitespace().any(|w| {
            w.len() > 2
                && w.starts_with('-')
                && w[1..].starts_with(|c: char| c.is_ascii_alphabetic())
        })
        || s.chars()
            .filter(|c| matches!(c, '_' | '(' | ')' | '[' | ']' | '{' | '}' | '=' | '<' | '>'))
            .count()
            >= 2;
    // "always"/"never" alone is too weak (one-off asks like "haz que siempre muestre algo",
    // specs, quoted text): a preference needs a sign that it should last ("a partir de ahora",
    // "prefiero", "cada vez que"…).
    !technical && durable
}

/// Prompts some AI clients send as if the user wrote them (session catch-ups, title
/// generation). They are not the user's words.
const INTERNAL_PROMPT_PREFIXES: &[&str] = &[
    "write a brief catch-up",
    "generate a concise",
    "summarize this conversation",
    "summarize the conversation",
];

/// A decision or fix worth keeping says what and why; "El error era un bug real" says nothing.
const MIN_FINDING_WORDS: usize = 9;

/// Briefs written by another AI (a numbered spec tagged like `[AGENT] …`) are not the
/// user's personal preferences.
fn is_agent_brief(user: &str) -> bool {
    let t = user.trim_start();
    let low = t.to_lowercase();
    if INTERNAL_PROMPT_PREFIXES.iter().any(|p| low.starts_with(p)) {
        return true;
    }
    let tagged = t.starts_with('[')
        && t[1..].split(']').next().is_some_and(|tag| {
            !tag.is_empty() && tag.len() <= 12 && tag.chars().all(|c| c.is_ascii_uppercase())
        });
    let listed = user
        .lines()
        .filter(|l| {
            let l = l.trim_start();
            l.starts_with("- ")
                || l.chars().next().is_some_and(|c| c.is_ascii_digit()) && l.contains(". ")
        })
        .count();
    tagged || listed >= 4
}

fn has_cue(s: &str, cues: &[&str]) -> bool {
    let low = s.to_lowercase();
    cues.iter().any(|c| low.contains(c))
}

fn clip(text: &str, max: usize) -> String {
    let t: String = text.chars().take(max).collect();
    if text.chars().count() > max {
        format!("{}…", t.trim_end())
    } else {
        t
    }
}

/// The paragraph of `text` that contains `sentence`, widened to about
/// [`EVIDENCE_AROUND_CHARS`] with the text right before and after it.
fn around(text: &str, sentence: &str) -> String {
    let Some(pos) = text.find(sentence) else {
        return clip(sentence, EVIDENCE_AROUND_CHARS);
    };
    let half = EVIDENCE_AROUND_CHARS.saturating_sub(sentence.len()) / 2;
    let mut start = pos.saturating_sub(half);
    while !text.is_char_boundary(start) {
        start -= 1;
    }
    let mut end = (pos + sentence.len() + half).min(text.len());
    while !text.is_char_boundary(end) {
        end += 1;
    }
    // Prefer whole paragraphs/lines at the edges.
    if let Some(nl) = text[start..pos].find('\n') {
        start += nl + 1;
    }
    if let Some(nl) = text[pos + sentence.len()..end].rfind('\n') {
        end = pos + sentence.len() + nl;
    }
    let mut out = String::new();
    if start > 0 {
        out.push('…');
    }
    out.push_str(text[start..end].trim());
    if end < text.len() {
        out.push('…');
    }
    out
}

/// Evidence shown next to a proposal: what the user asked and where the AI said it.
fn evidence(
    user: Option<&str>,
    assistant: Option<&str>,
    sentence: &str,
    from_user: bool,
) -> String {
    let mut parts = Vec::new();
    if let Some(u) = user.map(str::trim).filter(|u| !u.is_empty()) {
        parts.push(format!("Usuario: {}", clip(u, EVIDENCE_REQUEST_CHARS)));
    }
    if !from_user && let Some(a) = assistant {
        parts.push(format!("IA: {}", around(a, sentence)));
    }
    scrub(&parts.join("\n\n")).text
}

/// Candidates in one turn: decisions and fixes from the AI's message, preferences from the
/// user's, each with its evidence (the user's request and the surrounding text). De-duplicated,
/// scrubbed, capped at [`MAX_PER_TURN`].
pub fn extract(assistant: Option<&str>, user: Option<&str>) -> Vec<(ProposalKind, String, String)> {
    extract_capped(assistant, user, MAX_PER_TURN)
}

fn extract_capped(
    assistant: Option<&str>,
    user: Option<&str>,
    cap: usize,
) -> Vec<(ProposalKind, String, String)> {
    let mut out: Vec<(ProposalKind, String, String)> = Vec::new();
    let mut push = |kind: ProposalKind, s: String| {
        let clean = scrub(&s).text;
        if out.len() < cap && !out.iter().any(|(_, o, _)| o.eq_ignore_ascii_case(&clean)) {
            let ev = evidence(user, assistant, &s, kind == ProposalKind::Preference);
            out.push((kind, clean, ev));
        }
    };
    if let Some(u) = user.filter(|u| !is_agent_brief(u)) {
        for s in sentences(u).filter(|s| is_preference(s)) {
            push(ProposalKind::Preference, s);
        }
    }
    if let Some(a) = assistant {
        for s in sentences(a).filter(|s| s.split_whitespace().count() >= MIN_FINDING_WORDS) {
            if has_cue(&s, FIX_CUES) {
                push(ProposalKind::Fix, s);
            } else if has_cue(&s, DECISION_CUES) {
                push(ProposalKind::Decision, s);
            }
        }
    }
    out
}

/// Speaker prefixes that mark the user's turns in a pasted conversation.
const USER_MARKERS: &[&str] = &["tú:", "tu:", "yo:", "usuario:", "you:", "user:", "me:"];
/// Prefixes that mark the AI's turns.
const AI_MARKERS: &[&str] = &[
    "chatgpt:",
    "gemini:",
    "claude:",
    "copilot:",
    "asistente:",
    "assistant:",
    "ia:",
    "ai:",
];

/// Splits a pasted conversation into (user text, AI text) using speaker prefixes. Without any
/// marker, the whole text counts as both (decisions and preferences are both looked for).
fn split_speakers(text: &str) -> (String, String) {
    let (mut user, mut ai) = (String::new(), String::new());
    let mut current: Option<bool> = None;
    for line in text.lines() {
        let lower = line.trim_start().to_lowercase();
        if let Some(m) = USER_MARKERS.iter().find(|m| lower.starts_with(**m)) {
            current = Some(true);
            user.push_str(line.trim_start()[m.len()..].trim());
            user.push('\n');
            continue;
        }
        if let Some(m) = AI_MARKERS.iter().find(|m| lower.starts_with(**m)) {
            current = Some(false);
            ai.push_str(line.trim_start()[m.len()..].trim());
            ai.push('\n');
            continue;
        }
        match current {
            Some(true) => user.push_str(line),
            Some(false) => ai.push_str(line),
            None => continue,
        }
        if current.is_some() {
            if current == Some(true) {
                user.push('\n')
            } else {
                ai.push('\n')
            }
        }
    }
    if user.trim().is_empty() && ai.trim().is_empty() {
        return (text.to_owned(), text.to_owned());
    }
    (user, ai)
}

impl Daemon {
    /// Turns one finished AI turn into pending proposals (if enabled), skipping anything already
    /// known as a memory, and announces the new pending count.
    pub(crate) async fn propose_from_turn(
        &self,
        client: &str,
        project_id: Option<cobalt_core::Id>,
        assistant: Option<&str>,
        user: Option<&str>,
    ) {
        // Every turn end reports the user's message: confirm preferences saved on request.
        self.check_requested_preferences(client, user).await;
        if !self.config.get().capture.proposals
            || self.is_read_only()
            || self.permission(client) != cobalt_core::config::ClientPermission::ReadWrite
        {
            return;
        }
        let mut added = 0;
        for (kind, content, evidence) in extract(assistant, user) {
            if self.already_remembered(&content, project_id).await {
                continue;
            }
            let new = NewMemoryProposal {
                project_id,
                client_name: client.to_owned(),
                kind,
                evidence: Some(evidence),
                content,
            };
            if let Ok(Some(_)) = self.store().add_proposal(new).await {
                added += 1;
            }
        }
        if added > 0 {
            self.announce_proposals().await;
        }
    }

    /// A conversation pasted back from a web AI (v1.24.0): the user's lines can hold
    /// preferences, the AI's lines decisions and fixes. Runs even when automatic proposals are
    /// off, because the user asked for it; respects read-only mode.
    pub async fn propose_from_pasted(
        &self,
        text: &str,
        project_id: Option<cobalt_core::Id>,
        source_label: Option<&str>,
    ) -> cobalt_core::Result<cobalt_core::ipc::ProposeFromTextReport> {
        use cobalt_core::error::CobaltError;
        let text = text.trim();
        if text.is_empty() {
            return Err(CobaltError::InvalidInput(
                "paste the conversation first".into(),
            ));
        }
        if text.chars().count() > MAX_PASTE_CHARS {
            return Err(CobaltError::InvalidInput(format!(
                "the conversation is too long (max {MAX_PASTE_CHARS} characters)"
            )));
        }
        if self.is_read_only() {
            return Err(CobaltError::ReadOnly);
        }
        let client = source_label
            .map(str::trim)
            .filter(|l| !l.is_empty())
            .map_or_else(|| "web-ai".to_owned(), |l| l.chars().take(40).collect());
        let (user, assistant) = split_speakers(text);
        let found = extract_capped(Some(&assistant), Some(&user), MAX_PER_PASTE);
        let mut report = cobalt_core::ipc::ProposeFromTextReport {
            found: u32::try_from(found.len()).unwrap_or(u32::MAX),
            added: 0,
            already_known: 0,
        };
        for (kind, content, evidence) in found {
            if self.already_remembered(&content, project_id).await {
                report.already_known += 1;
                continue;
            }
            let new = NewMemoryProposal {
                project_id,
                client_name: client.clone(),
                kind,
                evidence: Some(evidence),
                content,
            };
            match self.store().add_proposal(new).await? {
                Some(_) => report.added += 1,
                None => report.already_known += 1,
            }
        }
        if report.added > 0 {
            self.announce_proposals().await;
        }
        Ok(report)
    }

    /// `true` when a very similar memory already exists (no point proposing it again).
    async fn already_remembered(&self, content: &str, project_id: Option<cobalt_core::Id>) -> bool {
        let scope = project_id.map_or(cobalt_core::search::ProjectScope::Global, |p| {
            cobalt_core::search::ProjectScope::ProjectAndGlobal(p)
        });
        let threshold = self.config.get().search.dedup_threshold;
        let Ok(found) = self
            .store()
            .search(cobalt_core::search::SearchRequest {
                query: content.to_owned(),
                scope,
                branch_id: None,
                top_k: Some(1),
                include_archived: false,
                filter: cobalt_core::search::SearchFilter::default(),
                rrf_override: None,
                expand_graph: false,
                record_hits: false,
            })
            .await
        else {
            return false;
        };
        found
            .hits
            .first()
            .is_some_and(|h| h.vector_rank.is_some() && h.similarity_score >= threshold)
    }

    /// Emits the current number of pending proposals.
    pub async fn announce_proposals(&self) {
        if let Ok(list) = self
            .store()
            .list_proposals(Some(ProposalStatus::Pending), 500)
            .await
        {
            self.sink.proposals_changed(list.len() as u64);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_decisions_fixes_and_preferences_but_not_noise() {
        let assistant = "Revisé el código.\nLa causa raíz era que el puente no se reconectaba tras reiniciar el daemon.\nDecidimos usar PaddleOCR como motor por defecto porque lee tildes.\n```rust\nlet x = 1; // decidimos\n```\nListo.";
        let user = "Gracias. A partir de ahora háblame siempre en español, por favor.";
        let got = extract(Some(assistant), Some(user));
        let kinds: Vec<_> = got.iter().map(|(k, _, _)| *k).collect();
        let decision = got
            .iter()
            .find(|(k, _, _)| *k == ProposalKind::Decision)
            .unwrap();
        assert!(decision.2.starts_with("Usuario: Gracias"), "{}", decision.2);
        assert!(
            decision.2.contains("IA: ") && decision.2.contains("La causa raíz"),
            "{}",
            decision.2
        );
        assert!(kinds.contains(&ProposalKind::Fix));
        assert!(kinds.contains(&ProposalKind::Decision));
        assert!(kinds.contains(&ProposalKind::Preference));
        assert!(got.len() <= MAX_PER_TURN);
        assert!(got.iter().all(|(_, s, _)| !s.contains("let x")));
        assert!(extract(Some("Hecho. Todo compila."), Some("ok")).is_empty());
        // Talking ABOUT decisions or quoting is not deciding.
        let meta = "- **IA:** el fragmento de su respuesta donde tomó la decisión, con lo que dijo justo antes y justo después.\nEl detector busca frases como \"decidimos usar…\" en la respuesta.";
        assert!(
            extract(Some(meta), None).is_empty(),
            "{:?}",
            extract(Some(meta), None)
        );
    }

    #[test]
    fn secrets_never_reach_a_proposal() {
        let got = extract(
            Some(
                "Decidimos usar la clave sk-proj-AbCdEfGhIjKlMnOpQrStUvWxYz0123456789 para la API de pruebas.",
            ),
            None,
        );
        assert_eq!(got.len(), 1);
        assert!(!got[0].1.contains("sk-proj-AbCd"), "{}", got[0].1);
        assert!(!got[0].2.contains("sk-proj-AbCd"), "{}", got[0].2);
    }

    #[test]
    fn pasted_web_conversations_split_speakers() {
        let pasted = "Tú: Prefiero que las respuestas sean cortas y en español siempre.\nChatGPT: Entendido.\nDecidimos usar PostgreSQL para el inventario porque ya lo conoces.\nTú: perfecto";
        let (user, ai) = split_speakers(pasted);
        assert!(
            user.contains("Prefiero") && !user.contains("PostgreSQL"),
            "{user}"
        );
        assert!(
            ai.contains("PostgreSQL") && !ai.contains("Prefiero"),
            "{ai}"
        );
        let got = extract_capped(Some(&ai), Some(&user), MAX_PER_PASTE);
        let kinds: Vec<_> = got.iter().map(|(k, _, _)| *k).collect();
        assert!(kinds.contains(&ProposalKind::Preference), "{got:?}");
        assert!(kinds.contains(&ProposalKind::Decision), "{got:?}");
        // Without speaker marks the whole text is read as both sides.
        let (u, a) = split_speakers("Decidimos usar Tauri para la app de escritorio.");
        assert_eq!(u, a);
    }

    #[test]
    fn tasks_and_agent_briefs_are_not_preferences() {
        // Typical false positives: one-off requests, agent briefs and code specs.
        let request = "No sé por qué el informe sale vacío, haz que siempre muestre algo";
        assert!(extract(None, Some(request)).is_empty());
        let brief = "[AGENT] Work only in the parser module.\n1. Never drop unknown fields (keep them, with a warning).\n2. Dates always use ISO 8601.";
        assert!(extract(None, Some(brief)).is_empty());
        let spec = "Ordering rule: with SortMode::Priority, a low-priority item must never appear before a high-priority one";
        assert!(extract(None, Some(spec)).is_empty());
        // Genuine preferences still pass.
        let pref = extract(
            None,
            Some("A partir de ahora usa siempre tabuladores para indentar, por favor."),
        );
        assert_eq!(pref.len(), 1);
        let pref = extract(
            None,
            Some("Prefiero que los informes nunca tengan más de una página."),
        );
        assert_eq!(pref.len(), 1);
    }

    #[test]
    fn tool_output_internal_prompts_and_vague_findings_are_noise() {
        // Shapes that filled a real inbox before these rules.
        for user in [
            "Aim for 40-60 words total, never more than 80",
            "/usr/bin/java -Dide.native.launcher=always -javaagent:/opt/ide/lib/agent.jar Main",
            "199\t * - Stops the simulation clock whenever the canvas is not visible",
            "Es que no quiero que la analices para copiarla, quiero ver cómo se organiza",
            "Write a brief catch-up for a user returning to this session.\nA partir de ahora, al terminar un cambio visible, abriré la pantalla actualizada",
        ] {
            assert!(
                extract(None, Some(user)).is_empty(),
                "{user}: {:?}",
                extract(None, Some(user))
            );
        }
        for assistant in [
            "El error era un bug real en main.",
            "Decidí ampliar GraphSpec a versión 2.",
        ] {
            assert!(extract(Some(assistant), None).is_empty(), "{assistant}");
        }
    }
}
