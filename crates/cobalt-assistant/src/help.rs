//! `cobalt_help`: the chat's knowledge of Cobalt itself (`docs/USER_GUIDE.md` and the plain-language
//! internals in `docs/HOW_IT_WORKS.md`, both bundled at build time). Splits the manual into feature blocks (`### …` under `## …`) and returns the few that
//! best match the user's question, so the model answers "¿cómo hago X?" / "¿puedo hacer X?" from
//! the real manual without loading all of it into every turn.

use std::sync::OnceLock;

/// The user manual in Spanish and English (same structure and deep links).
pub const USER_GUIDE: &str = include_str!("../../../docs/USER_GUIDE.md");
pub const USER_GUIDE_EN: &str = include_str!("../../../docs/USER_GUIDE.en.md");
/// How Cobalt works inside (storage, search, projects, several AIs, privacy), in both languages.
pub const HOW_IT_WORKS: &str = include_str!("../../../docs/HOW_IT_WORKS.md");
pub const HOW_IT_WORKS_EN: &str = include_str!("../../../docs/HOW_IT_WORKS.en.md");

/// Blocks returned per question, and a character budget for all of them together.
const MAX_BLOCKS: usize = 3;
const MAX_CHARS: usize = 7_000;

const STOPWORDS: &[&str] = &[
    "como", "cómo", "hago", "hacer", "puedo", "puede", "para", "que", "qué", "una", "uno", "los",
    "las", "del", "con", "por", "mis", "mi", "esta", "este", "eso", "esto", "donde", "dónde",
    "cobalt", "the", "how", "can", "and", "what", "where", "with", "does", "quiero", "tengo",
    "you", "your", "want", "this", "that", "for", "use",
];

struct Block {
    section: String,
    title: String,
    text: String,
    /// Normalized heading, keywords line and body for scoring.
    heading: String,
    keywords: String,
    body: String,
}

/// Lowercase, accent-free, punctuation as spaces.
fn normalize(text: &str) -> String {
    text.chars()
        .map(|c| match c {
            'á' | 'à' | 'ä' | 'Á' | 'À' | 'Ä' => 'a',
            'é' | 'è' | 'ë' | 'É' | 'È' | 'Ë' => 'e',
            'í' | 'ì' | 'ï' | 'Í' | 'Ì' | 'Ï' => 'i',
            'ó' | 'ò' | 'ö' | 'Ó' | 'Ò' | 'Ö' => 'o',
            'ú' | 'ù' | 'ü' | 'Ú' | 'Ù' | 'Ü' => 'u',
            'ñ' | 'Ñ' => 'n',
            c if c.is_alphanumeric() => c.to_ascii_lowercase(),
            _ => ' ',
        })
        .collect()
}

fn blocks(english: bool) -> &'static [Block] {
    static ES: OnceLock<Vec<Block>> = OnceLock::new();
    static EN: OnceLock<Vec<Block>> = OnceLock::new();
    if english {
        EN.get_or_init(|| {
            with_internals(
                parse(USER_GUIDE_EN),
                HOW_IT_WORKS_EN,
                "How Cobalt works inside",
            )
        })
    } else {
        ES.get_or_init(|| {
            with_internals(parse(USER_GUIDE), HOW_IT_WORKS, "Cómo funciona por dentro")
        })
    }
}

/// Adds the internals document, one block per `##` section, under its own title. Its developer
/// section is only links to technical specs, so it is left out.
fn with_internals(mut manual: Vec<Block>, internals: &str, label: &str) -> Vec<Block> {
    for mut block in parse(internals) {
        let section = normalize(&block.section);
        let section = section.trim();
        if section.starts_with("para desarrolladores") || section.starts_with("for developers") {
            continue;
        }
        block.heading = normalize(&format!("{label} {}", block.section));
        block.section = label.to_owned();
        manual.push(block);
    }
    manual
}

/// The Q&A section ("¿Puedo…?" / "Can I…?").
fn is_faq(section_normalized: &str) -> bool {
    let t = section_normalized.trim();
    t.starts_with("puedo") || t.starts_with("can i")
}

fn parse(guide: &str) -> Vec<Block> {
    let mut out = Vec::new();
    let mut section = String::new();
    let mut current: Option<(String, Vec<&str>)> = None;
    let flush = |section: &str, current: Option<(String, Vec<&str>)>, out: &mut Vec<Block>| {
        if let Some((title, lines)) = current {
            let text = lines.join("\n").trim().to_owned();
            let keywords = lines
                .iter()
                .find(|l| {
                    let n = normalize(l);
                    let n = n.trim_start();
                    n.starts_with("palabras clave") || n.starts_with("keywords")
                })
                .map_or_else(String::new, |l| normalize(l));
            out.push(Block {
                heading: normalize(&format!("{section} {title}")),
                body: normalize(&text),
                keywords,
                section: section.to_owned(),
                title,
                text,
            });
        }
    };
    for line in guide.lines() {
        if let Some(h) = line.strip_prefix("## ") {
            flush(&section, current.take(), &mut out);
            section = h.trim().to_owned();
            // A section without ### blocks (e.g. "¿Puedo…?") is searchable as one block.
            current = Some((section.clone(), Vec::new()));
        } else if let Some(h) = line.strip_prefix("### ") {
            if current
                .as_ref()
                .is_some_and(|(_, lines)| lines.iter().all(|l| l.trim().is_empty()))
            {
                current = None; // the section had only an intro-less heading
            }
            flush(&section, current.take(), &mut out);
            current = Some((h.trim().to_owned(), Vec::new()));
        } else if let Some((_, lines)) = current.as_mut() {
            lines.push(line);
        }
    }
    flush(&section, current.take(), &mut out);
    // Split the Q&A section into one block per question so each answer is found on its own.
    let mut expanded = Vec::new();
    for b in out {
        if is_faq(&normalize(&b.section)) && b.text.contains("\n") {
            for qa in split_questions(&b.text) {
                let title = qa
                    .lines()
                    .next()
                    .unwrap_or_default()
                    .trim_matches(['*', '-', ' '])
                    .to_owned();
                expanded.push(Block {
                    heading: normalize(&format!("{} {title}", b.section)),
                    keywords: String::new(),
                    body: normalize(&qa),
                    section: b.section.clone(),
                    title,
                    text: qa,
                });
            }
        } else {
            expanded.push(b);
        }
    }
    expanded
}

/// "**¿Puedo…?**" / "- ¿Puedo…?" lines start a new question.
fn split_questions(text: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for line in text.lines() {
        let t = line.trim_start_matches(['-', '*', ' ', '#']);
        if t.starts_with('¿') || out.is_empty() {
            out.push(line.to_owned());
        } else if let Some(last) = out.last_mut() {
            last.push('\n');
            last.push_str(line);
        }
    }
    out.into_iter().filter(|q| !q.trim().is_empty()).collect()
}

fn terms(query: &str) -> Vec<String> {
    normalize(query)
        .split_whitespace()
        .filter(|t| t.len() >= 3 && !STOPWORDS.contains(t))
        .map(str::to_owned)
        .collect()
}

fn score(block: &Block, terms: &[String]) -> f64 {
    let mut total = 0.0;
    for t in terms {
        // Prefix match so "tema" finds "temas", "grafico" finds "graficos".
        let hit = |hay: &str| hay.split_whitespace().any(|w| w.starts_with(t.as_str()));
        if hit(&block.heading) {
            total += 3.0;
        }
        if hit(&block.keywords) {
            total += 2.0;
        }
        if hit(&block.body) {
            total += 1.0;
        }
    }
    total
}

/// The manual blocks that answer `query`, best first, within the character budget.
pub fn search(query: &str, english: bool) -> Vec<(String, String)> {
    let terms = terms(query);
    if terms.is_empty() {
        return Vec::new();
    }
    let mut ranked: Vec<(f64, &Block)> = blocks(english)
        .iter()
        .map(|b| (score(b, &terms), b))
        .filter(|(s, _)| *s > 0.0)
        .collect();
    ranked.sort_by(|a, b| b.0.total_cmp(&a.0));
    let mut used = 0;
    let mut out = Vec::new();
    for (_, b) in ranked.into_iter().take(MAX_BLOCKS * 2) {
        if out.len() == MAX_BLOCKS || used + b.text.len() > MAX_CHARS && !out.is_empty() {
            break;
        }
        used += b.text.len();
        let title = if b.title == b.section {
            b.title.clone()
        } else {
            format!("{} › {}", b.section, b.title)
        };
        out.push((title, b.text.clone()));
    }
    out
}

/// Every section and feature title, for "what can Cobalt do?" questions.
pub fn outline(english: bool) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for b in blocks(english) {
        if is_faq(&normalize(&b.section)) {
            continue;
        }
        let line = if b.title == b.section {
            b.section.clone()
        } else {
            format!("{} › {}", b.section, b.title)
        };
        if !out.contains(&line) {
            out.push(line);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAMPLE: &str = "# Manual\n\n## Tienda de temas\n\n### Crear un tema\nPersonaliza los colores.\nPalabras clave: aspecto, colores, apariencia\n[Llévame ahí](cobalt://open/store)\n\n## Conectores\n\n### Conectar Antigravity\nActiva Antigravity.\n\n## ¿Puedo…?\n\n**¿Puedo usar Cobalt en el móvil?**\nTodavía no.\n\n**¿Puedo exportar un gráfico?**\nSí, desde Mis gráficos.\n";

    #[test]
    fn finds_features_by_synonyms_without_accents() {
        let blocks = parse(SAMPLE);
        let terms = terms("¿Cómo cambio la apariencia?");
        let best = blocks
            .iter()
            .max_by(|a, b| score(a, &terms).total_cmp(&score(b, &terms)))
            .unwrap_or_else(|| unreachable!());
        assert_eq!(best.title, "Crear un tema");
        assert!(best.text.contains("cobalt://open/store"));
    }

    #[test]
    fn each_question_is_its_own_block() {
        let blocks = parse(SAMPLE);
        let terms = terms("puedo usarlo en el movil");
        let best = blocks
            .iter()
            .max_by(|a, b| score(a, &terms).total_cmp(&score(b, &terms)))
            .unwrap_or_else(|| unreachable!());
        assert!(best.text.contains("Todavía no"), "{}", best.text);
        assert!(!best.text.contains("exportar"));
    }

    #[test]
    fn the_bundled_manual_answers_real_questions() {
        assert!(blocks(false).len() > 40, "{}", blocks(false).len());
        assert!(blocks(true).len() > 40, "{}", blocks(true).len());
        let english = search("Can I change the app colors?", true);
        assert!(
            english.iter().any(|(t, _)| t.contains("Settings: themes")),
            "{english:?}"
        );
        let top = |q: &str| {
            search(q, false)
                .into_iter()
                .map(|(t, text)| format!("{t}\n{text}"))
                .collect::<Vec<_>>()
                .join("\n---\n")
        };
        let colors = top("¿Cómo cambio los colores de la app?");
        assert!(colors.contains("Ajustes: temas"), "{colors}");
        let mobile = top("¿Puedo usar Cobalt en el celular o el móvil?");
        assert!(mobile.contains("Todavía no"), "{mobile}");
        let updates = top("hay una actualización nueva?");
        assert!(updates.contains("Actualizaciones"), "{updates}");
        let links = top("conectar antigravity");
        assert!(links.contains("cobalt://open/connectors"), "{links}");
        // The internals document is part of the chat's knowledge too.
        let scope = top("¿Las decisiones de un proyecto aparecen en otro proyecto?");
        assert!(scope.contains("globales"), "{scope}");
        let inside = top("¿Dónde se guarda todo lo de Cobalt?");
        assert!(inside.contains("cobalt.db"), "{inside}");
        let search_works = top("¿Cómo busca Cobalt por significado?");
        assert!(
            search_works.contains("Cómo funciona por dentro"),
            "{search_works}"
        );
        let english = search("Which memories does each AI see from other projects?", true)
            .into_iter()
            .map(|(_, text)| text)
            .collect::<String>();
        assert!(english.contains("global"), "{english}");
    }
}
