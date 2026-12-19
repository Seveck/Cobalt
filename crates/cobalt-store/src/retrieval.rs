use std::cmp::Ordering;
use std::collections::{HashMap, HashSet};
use std::time::Instant;

use async_trait::async_trait;
use cobalt_core::config::{RrfWeights, SearchSettings};
use cobalt_core::engine::MODEL_MULTILINGUAL_E5_SMALL;
use cobalt_core::enums::{FileAvailability, SourceType};
use cobalt_core::error::{CobaltError, Result};
use cobalt_core::ids::Id;
use cobalt_core::model::Memory;
use cobalt_core::search::{
    LibraryFilter, ProjectScope, ReusableAsset, ReusableAssetQuery, SearchFilter, SearchHit,
    SearchRequest, SearchResponse, TokenSavings, VectorFilter, WebContext, WebContextRequest,
};
use cobalt_core::traits::{ConfigRepository, SearchService, TokenCounter};
use cobalt_embeddings::TiktokenCounter;
use rusqlite::{Connection, OptionalExtension, params, params_from_iter, types::Value};

use crate::governance::cosine;
use crate::memory::memory;
use crate::repositories::{
    branch, id, optional_timestamp, source_availability, source_by_id, stamp,
};
use crate::vector::Scope;
use crate::{Retrieval, SimilarityKind, SqliteStore, calibrated_similarity};
use crate::{conflicts, db::sql_error};

pub(crate) fn core_rules(
    conn: &Connection,
    branch_id: Id,
    filter: &VectorFilter,
) -> Result<Vec<Memory>> {
    let scope = Scope::new(
        branch_id,
        &VectorFilter {
            only_reusable: false,
            include_archived: false,
            ..filter.clone()
        },
        &SearchFilter::default(),
    );
    let mut stmt = conn
        .prepare(&format!(
            "SELECT m.* FROM memories m WHERE {} AND m.is_core_pin = 1 ORDER BY m.id",
            scope.clause,
        ))
        .map_err(sql_error)?;
    stmt.query_map(params_from_iter(scope.params), memory)
        .map_err(sql_error)?
        .collect::<rusqlite::Result<_>>()
        .map_err(sql_error)
}

pub(crate) const EN_STOPWORDS: &[&str] = &[
    "a", "an", "and", "are", "as", "at", "be", "been", "but", "by", "can", "could", "did", "do",
    "does", "for", "from", "had", "has", "have", "how", "if", "in", "is", "it", "its", "me", "my",
    "of", "on", "or", "our", "please", "should", "so", "than", "that", "the", "their", "them",
    "then", "there", "these", "they", "this", "those", "to", "us", "was", "we", "were", "what",
    "when", "where", "which", "who", "why", "will", "with", "would", "you", "your",
];
pub(crate) const ES_STOPWORDS: &[&str] = &[
    "al", "como", "con", "cual", "cuando", "de", "del", "donde", "el", "ella", "ellos", "en",
    "era", "es", "esa", "ese", "eso", "esta", "estas", "este", "esto", "estos", "fue", "ha", "hay",
    "la", "las", "le", "les", "lo", "los", "mas", "me", "mi", "mis", "muy", "ni", "no", "nos", "o",
    "para", "pero", "por", "que", "se", "sea", "ser", "si", "sin", "sobre", "son", "su", "sus",
    "te", "tu", "un", "una", "unas", "unos", "y", "ya", "yo",
];

/// Spanish technical words and the English word stems code and docs use for them. A Spanish
/// question about English code shares no words with it: each Spanish term also matches these
/// prefixes (`"schema"*` matches `schema`, `schemas` and `schema_version`).
const ES_EN_GLOSSARY: &[(&str, &[&str])] = &[
    ("accion", &["action"]),
    ("acciones", &["action"]),
    ("acepta", &["accept"]),
    ("actualizacion", &["update"]),
    ("actualizaciones", &["update"]),
    ("ahorro", &["saving", "saved"]),
    ("ajustes", &["setting"]),
    ("almacena", &["store", "storage"]),
    ("archivo", &["file"]),
    ("archivos", &["file"]),
    ("arranque", &["start", "launch", "boot"]),
    ("aviso", &["notice", "notif", "warning"]),
    ("base", &["database"]),
    ("bloqueo", &["lock"]),
    ("borrar", &["delete", "remove"]),
    ("busca", &["search", "check", "find"]),
    ("buscar", &["search", "find"]),
    ("busqueda", &["search", "query"]),
    ("calcula", &["comput", "calculat"]),
    ("calculo", &["comput", "calculat"]),
    ("carpeta", &["folder", "dir", "path"]),
    ("carpetas", &["folder", "dir", "path"]),
    ("cifra", &["encrypt", "cipher"]),
    ("cifrado", &["encrypt", "cipher"]),
    ("clave", &["key", "secret"]),
    ("claves", &["key", "secret"]),
    ("cliente", &["client"]),
    ("cola", &["queue"]),
    ("columna", &["column"]),
    ("columnas", &["column"]),
    ("conecta", &["connect"]),
    ("conexion", &["connect"]),
    ("configuracion", &["config", "setting"]),
    ("contrasena", &["password", "passphrase"]),
    ("datos", &["data"]),
    ("detecta", &["detect"]),
    ("duplicado", &["duplicat", "dedup"]),
    ("elimina", &["delete", "remove"]),
    ("encuentra", &["find", "resolv"]),
    ("enlace", &["link"]),
    ("entrada", &["entry", "entries"]),
    ("entropia", &["entropy"]),
    ("error", &["error"]),
    ("errores", &["error"]),
    ("escritorio", &["desktop"]),
    ("esquema", &["schema"]),
    ("exporta", &["export"]),
    ("exportado", &["export"]),
    ("exportar", &["export"]),
    ("gancho", &["hook"]),
    ("ganchos", &["hook"]),
    ("grafo", &["graph"]),
    ("guarda", &["save", "store"]),
    ("guardar", &["save", "store"]),
    ("herramienta", &["tool"]),
    ("herramientas", &["tool"]),
    ("hilo", &["thread"]),
    ("idioma", &["language", "locale"]),
    ("importa", &["import"]),
    ("importar", &["import"]),
    ("inicio", &["start"]),
    ("lectura", &["read"]),
    ("limite", &["limit"]),
    ("memoria", &["memor"]),
    ("memorias", &["memor"]),
    ("migracion", &["migrat"]),
    ("modelo", &["model"]),
    ("muestra", &["show", "display"]),
    ("nodo", &["node"]),
    ("notificacion", &["notif"]),
    ("pendiente", &["pending"]),
    ("permiso", &["permission"]),
    ("pertenece", &["belong"]),
    ("peso", &["weight"]),
    ("prueba", &["test"]),
    ("pruebas", &["test"]),
    ("proyecto", &["project"]),
    ("proyectos", &["project"]),
    ("puntuacion", &["score"]),
    ("rama", &["branch"]),
    ("red", &["network"]),
    ("registro", &["log"]),
    ("respaldo", &["backup"]),
    ("respaldos", &["backup"]),
    ("ruta", &["path"]),
    ("rutas", &["path"]),
    ("secreta", &["secret"]),
    ("secretas", &["secret"]),
    ("secreto", &["secret"]),
    ("secretos", &["secret"]),
    ("servidor", &["server"]),
    ("sesion", &["session"]),
    ("similitud", &["similar"]),
    ("tabla", &["table"]),
    ("tamano", &["size"]),
    ("tarea", &["task", "job"]),
    ("tiempo", &["time", "interval"]),
    ("umbral", &["threshold"]),
    ("usuario", &["user"]),
    ("vector", &["vector", "embedding"]),
    ("vectores", &["vector", "embedding"]),
    ("ventana", &["window"]),
    ("version", &["version"]),
    ("vigila", &["watch"]),
];

/// Accent- and case-folded form used for stopwords and the glossary (like unicode61).
pub(crate) fn fold(term: &str) -> String {
    term.chars()
        .flat_map(char::to_lowercase)
        .filter(|c| !matches!(c, '\u{0301}' | '\u{0303}' | '\u{0308}'))
        .map(|c| match c {
            'á' => 'a',
            'é' => 'e',
            'í' => 'i',
            'ñ' => 'n',
            'ó' => 'o',
            'ú' | 'ü' => 'u',
            _ => c,
        })
        .collect()
}

/// Each query term as FTS alternatives: the term itself plus, for a Spanish technical word, the
/// English stems it stands for. A group matches when any alternative does.
fn fts_term_groups(input: &str) -> Vec<Vec<String>> {
    fts_terms(input)
        .into_iter()
        .map(|term| {
            let key = fold(term.trim_matches('"'));
            let mut group = vec![term];
            if let Some((_, stems)) = ES_EN_GLOSSARY.iter().find(|(es, _)| *es == key) {
                group.extend(stems.iter().map(|stem| format!("\"{stem}\"*")));
            }
            group
        })
        .collect()
}

fn fts_terms(input: &str) -> Vec<String> {
    let mut seen = HashSet::new();
    input
        .split(|c: char| {
            !(c.is_alphanumeric() || c == '_' || ('\u{0300}'..='\u{036f}').contains(&c))
        })
        .filter(|term| {
            term.chars().any(char::is_alphanumeric)
                && term
                    .chars()
                    .filter(|c| c.is_alphanumeric() || *c == '_')
                    .nth(1)
                    .is_some()
        })
        .filter(|term| {
            // Match unicode61's case and diacritic folding for English and Spanish words.
            let key = fold(term);
            !EN_STOPWORDS.contains(&key.as_str())
                && !ES_STOPWORDS.contains(&key.as_str())
                && seen.insert(key)
        })
        // Quote user input so that FTS operators, column selectors and wildcards remain literal.
        .map(|term| format!("\"{term}\""))
        .collect()
}

// A standalone identifier can contain separators that unicode61 tokenizes as spaces.
fn identifier_query(query: &str) -> Option<&str> {
    let term = query.trim().trim_matches(['`', '"']);
    if !term.chars().any(char::is_alphanumeric)
        || !term
            .chars()
            .all(|c| c.is_alphanumeric() || matches!(c, '_' | '-' | '.' | ':'))
    {
        return None;
    }
    let mixed_case = term
        .chars()
        .skip_while(|c| !c.is_lowercase())
        .any(char::is_uppercase);
    let has_separator = term
        .trim_matches(['-', '.', ':'])
        .contains(['_', '-', '.', ':']);
    (mixed_case || has_separator || term.chars().any(|c| c.is_ascii_digit())).then_some(term)
}

fn contains_identifier(content: &str, identifier: &str) -> bool {
    let is_identifier_char = |c: char| c.is_alphanumeric() || c == '_';
    let content = content.to_lowercase();
    content.match_indices(identifier).any(|(start, matched)| {
        !content[..start].ends_with(is_identifier_char)
            && !content[start + matched.len()..].starts_with(is_identifier_char)
    })
}

/// Groups language variants such as `guide.en.md` and `guide_es.json` with their source file.
fn source_family(path: &str) -> String {
    let path = std::path::Path::new(path);
    let file_name = path
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("");
    let extension = path
        .extension()
        .and_then(|ext| ext.to_str())
        .unwrap_or("")
        .to_lowercase();
    let mut stem = path
        .file_stem()
        .and_then(|name| name.to_str())
        .unwrap_or(file_name);
    for (index, separator) in stem.char_indices() {
        if matches!(separator, '.' | '_' | '-') && is_locale_tag(&stem[index + 1..]) {
            stem = &stem[..index];
            break;
        }
    }
    format!(
        "{}/{stem}.{extension}",
        path.parent()
            .unwrap_or_else(|| std::path::Path::new(""))
            .to_string_lossy()
            .to_lowercase()
    )
}

fn is_locale_tag(tag: &str) -> bool {
    let mut parts = tag.split('-');
    parts.next().is_some_and(|language| {
        (2..=3).contains(&language.len())
            && language.chars().all(|ch| ch.is_ascii_alphabetic())
            && parts.all(|part| {
                (part.len() == 2 && part.chars().all(|ch| ch.is_ascii_alphabetic()))
                    || (part.len() == 3 && part.chars().all(|ch| ch.is_ascii_digit()))
            })
    })
}

/// Translation catalogs tend to be JSON maps of short strings, not explanations.
fn is_string_table(source_type: SourceType, content: &str) -> bool {
    if source_type != SourceType::Json {
        return false;
    }
    let bytes = content.as_bytes();
    let mut index = 0;
    let mut pairs = 0;
    while index < bytes.len() {
        if bytes[index] != b'"' {
            index += 1;
            continue;
        }
        index += 1;
        while index < bytes.len() {
            match bytes[index] {
                b'\\' => index = (index + 2).min(bytes.len()),
                b'"' => {
                    index += 1;
                    break;
                }
                _ => index += 1,
            }
        }
        let mut next = index;
        while bytes.get(next).is_some_and(u8::is_ascii_whitespace) {
            next += 1;
        }
        if bytes.get(next) != Some(&b':') {
            continue;
        }
        next += 1;
        while bytes.get(next).is_some_and(u8::is_ascii_whitespace) {
            next += 1;
        }
        if bytes.get(next) == Some(&b'"') {
            pairs += 1;
        }
    }
    pairs >= 8
}

fn vector_candidate_allowed(
    source_type: SourceType,
    similarity: f64,
    evidence: f64,
    floor: f64,
    has_lexical: bool,
) -> bool {
    (similarity > 0.0 && similarity >= floor && evidence >= floor)
        || (has_lexical
            && matches!(
                source_type,
                SourceType::Rs
                    | SourceType::Ts
                    | SourceType::Js
                    | SourceType::Py
                    | SourceType::Java
                    | SourceType::Sql
                    | SourceType::Bash
            ))
}

fn lexical_score_multiplier(coverage: f64) -> f64 {
    1.0 + coverage.clamp(0.0, 1.0) * 0.25
}

fn vector_evidence(memory: &Memory, similarity: f64) -> f64 {
    // Attribute-heavy markup and structured JSON produced recurring false positives
    // on the E5-small snapshot, reaching 0.45 even on unrelated queries.
    if memory.is_core_pin {
        return similarity;
    }
    let weight = match memory.source_type {
        SourceType::Json | SourceType::Html | SourceType::Css => 0.65,
        SourceType::Ts | SourceType::Js
            if memory.content.matches("={").count() + memory.content.matches("=\"").count()
                >= 4 =>
        {
            0.65
        }
        SourceType::Other
            if memory
                .content
                .lines()
                .filter(|line| line.matches('\t').count() >= 2)
                .nth(3)
                .is_some() =>
        {
            0.65
        }
        SourceType::Rs | SourceType::Ts | SourceType::Js => 0.75,
        _ => 1.0,
    };
    similarity * weight
}

fn lexical(
    conn: &Connection,
    query: &str,
    limit: u32,
    scope: Scope,
    identifier: Option<&str>,
) -> Result<Vec<(u32, Id, f64, f64)>> {
    let terms = fts_term_groups(query);
    if terms.is_empty() && identifier.is_none() {
        return Ok(Vec::new());
    }
    let mut stmt = conn
        .prepare(&format!(
            "SELECT m.id, m.rowid, m.is_core_pin, bm25(memories_fts) AS bm25 FROM memories_fts
         JOIN memories m ON m.rowid = memories_fts.rowid
         WHERE memories_fts MATCH ? AND {} ORDER BY bm25, m.id LIMIT ?",
            scope.clause,
        ))
        .map_err(sql_error)?;
    let expression = identifier
        .map(|term| format!("content : \"{term}\""))
        .unwrap_or_else(|| terms.concat().join(" OR "));
    let args = [Value::Text(expression)]
        .into_iter()
        .chain(scope.params)
        .chain([Value::Integer(i64::from(limit))]);
    let mut rows = stmt.query(params_from_iter(args)).map_err(sql_error)?;
    // The OR expression already guarantees one match for every row.
    let required = terms.len().div_ceil(2);
    let mut term_match = conn
        .prepare_cached("SELECT 1 FROM memories_fts WHERE rowid = ?1 AND memories_fts MATCH ?2")
        .map_err(sql_error)?;
    let mut matches = Vec::new();
    for rank in 1..=limit {
        let Some(row) = rows.next().map_err(sql_error)? else {
            break;
        };
        let memory_id = id(row, "id").map_err(sql_error)?;
        let mut matched =
            if identifier.is_some() || row.get::<_, bool>("is_core_pin").map_err(sql_error)? {
                terms.len()
            } else {
                0
            };
        if identifier.is_none() && !row.get::<_, bool>("is_core_pin").map_err(sql_error)? {
            // Use the same FTS tokenizer and indexed columns for BM25 and term coverage.
            let rowid: i64 = row.get("rowid").map_err(sql_error)?;
            for group in &terms {
                if term_match
                    .exists(params![rowid, group.join(" OR ")])
                    .map_err(sql_error)?
                {
                    matched += 1;
                }
            }
            if matched < required {
                continue;
            }
        }
        matches.push((
            rank,
            memory_id,
            row.get("bm25").map_err(sql_error)?,
            if terms.is_empty() {
                1.0
            } else {
                matched as f64 / terms.len() as f64
            },
        ));
    }
    Ok(matches)
}

struct VectorMatch {
    rank: u32,
    similarity: f64,
    evidence: f64,
}

struct Candidate {
    memory: Memory,
    vector: Option<VectorMatch>,
    fts: Option<(u32, f64, f64)>,
}

// In a mixed project search, global hits need about 18% more relevance to lead.
// Apply this once per hit, after relevance filtering, and exempt Nuclear Laws.
const GLOBAL_SCOPE_WEIGHT: f64 = 0.85;

fn scope_weight(mixed_scope: bool, memory: &Memory) -> f64 {
    if mixed_scope && memory.project_id.is_none() && !memory.is_core_pin {
        GLOBAL_SCOPE_WEIGHT
    } else {
        1.0
    }
}

struct RankedHit {
    hit: SearchHit,
    exact_rank: f64,
    scope_weight: f64,
    source_family: String,
}

fn rank_hits(a: &RankedHit, b: &RankedHit) -> Ordering {
    b.hit
        .memory
        .is_core_pin
        .cmp(&a.hit.memory.is_core_pin)
        .then_with(|| a.exact_rank.total_cmp(&b.exact_rank))
        .then_with(|| b.hit.score.total_cmp(&a.hit.score))
        .then_with(|| b.scope_weight.total_cmp(&a.scope_weight))
        .then_with(|| a.hit.memory.id.cmp(&b.hit.memory.id))
}

fn checked_weights(weights: &RrfWeights) -> Result<()> {
    if ![weights.k, weights.vector_weight, weights.fts_weight]
        .into_iter()
        .all(|v| v.is_finite() && v >= 0.0)
    {
        return Err(CobaltError::InvalidInput(
            "RRF parameters must be finite and nonnegative".into(),
        ));
    }
    Ok(())
}

fn collect_hits(
    conn: &Connection,
    req: &SearchRequest,
    settings: &SearchSettings,
    vector: Option<(&Retrieval, &[f32])>,
    branch_id: Id,
    filter: &VectorFilter,
    top_k: u32,
) -> Result<Vec<RankedHit>> {
    if top_k == 0 || req.query.trim().is_empty() {
        return Ok(Vec::new());
    }
    let weights = req.rrf_override.as_ref().unwrap_or(&settings.rrf);
    let mixed_scope = matches!(req.scope, ProjectScope::ProjectAndGlobal(_));
    let lexical_limit = top_k.saturating_mul(4).max(32);
    // The wider ANN shortlist leaves room for prose after filtering structured chunks.
    let vector_limit = lexical_limit.max(64);
    let scope = || Scope::new(branch_id, filter, &req.filter);
    let mut candidates: HashMap<Id, Candidate> = HashMap::new();

    let mut lookup = conn
        .prepare_cached("SELECT * FROM memories WHERE id = ?1")
        .map_err(sql_error)?;
    let mut load = |id: Id| {
        lookup
            .query_row([id.to_string()], memory)
            .optional()
            .map_err(sql_error)?
            .ok_or_else(|| CobaltError::Integrity(format!("search candidate {id} disappeared")))
    };
    if let Some((retrieval, query)) = vector {
        let vectors = retrieval
            .index
            .scoped(conn, query, vector_limit as usize, scope())?;
        let model_id = &retrieval.embedder.spec().id;
        for (rank, entry) in (1..=vector_limit).zip(vectors) {
            let similarity =
                calibrated_similarity(model_id, SimilarityKind::Query, f64::from(entry.similarity));
            let memory = load(entry.memory_id)?;
            let evidence = vector_evidence(&memory, similarity);
            candidates.insert(
                entry.memory_id,
                Candidate {
                    memory,
                    vector: Some(VectorMatch {
                        rank,
                        similarity,
                        evidence,
                    }),
                    fts: None,
                },
            );
        }
    }
    let identifier = identifier_query(&req.query);
    if weights.fts_weight > 0.0 {
        for (rank, id, score, coverage) in
            lexical(conn, &req.query, lexical_limit, scope(), identifier)?
        {
            let candidate = match candidates.entry(id) {
                std::collections::hash_map::Entry::Occupied(entry) => entry.into_mut(),
                std::collections::hash_map::Entry::Vacant(entry) => entry.insert(Candidate {
                    memory: load(id)?,
                    vector: None,
                    fts: None,
                }),
            };
            candidate.fts = Some((rank, score, coverage));
        }
    }
    // A weaker semantic hit needs lexical corroboration when the query has a clear leader.
    let best_evidence = candidates
        .values()
        .filter(|candidate| !candidate.memory.is_core_pin)
        .filter_map(|candidate| candidate.vector.as_ref().map(|entry| entry.evidence))
        .fold(0.0, f64::max);
    // E5-small's uncorroborated matches need extra headroom. Granite's measured query
    // calibration places the lower quartile of different facts at the configured cutoff.
    let semantic_floor = if vector.is_some_and(|(retrieval, _)| {
        retrieval
            .embedder
            .spec()
            .id
            .eq_ignore_ascii_case(MODEL_MULTILINGUAL_E5_SMALL)
    }) {
        (settings.min_similarity + 0.03).min(1.0)
    } else {
        settings.min_similarity
    };
    let vector_only_floor = semantic_floor.max(best_evidence * 0.8);
    let identifier = identifier.map(str::to_lowercase);
    let mut hits = Vec::with_capacity(candidates.len());
    let mut source_path = conn
        .prepare_cached("SELECT file_path FROM source_documents WHERE id = ?1")
        .map_err(sql_error)?;
    for mut candidate in candidates.into_values() {
        let memory = candidate.memory;
        let has_lexical = candidate.fts.is_some();
        if let Some(entry) = candidate.vector.as_ref()
            && !vector_candidate_allowed(
                memory.source_type,
                entry.similarity,
                entry.evidence,
                vector_only_floor,
                has_lexical,
            )
        {
            if has_lexical {
                // Keep a lexically supported hit without letting a below-floor ANN match
                // inflate its fused score or make it appear as a semantic hit.
                candidate.vector = None;
            } else {
                continue;
            }
        }
        let exact = !memory.is_core_pin
            && candidate.fts.is_some()
            && identifier
                .as_ref()
                .is_some_and(|term| contains_identifier(&memory.content, term));
        let vector_rank = candidate.vector.as_ref().map(|entry| entry.rank);
        let fts_rank = candidate.fts.map(|(rank, _, _)| rank);
        let lexical_coverage = candidate.fts.map_or(0.0, |(_, _, coverage)| coverage);
        let rrf_score = vector_rank.map_or(0.0, |rank| {
            weights.vector_weight / (weights.k + f64::from(rank))
        }) + fts_rank.map_or(0.0, |rank| {
            weights.fts_weight / (weights.k + f64::from(rank))
        });
        let confidence = 1.0 - settings.confidence_weight * (1.0 - memory.confidence);
        let boost = if memory.is_core_pin {
            settings.core_pin_boost
        } else {
            0.0
        };
        let scope_weight = scope_weight(mixed_scope, &memory);
        // Structured data (interface translations, configs, markup) repeats ordinary words
        // with no explanation behind them: like its vector evidence, it ranks lower unless the
        // query names an identifier it contains.
        let structure_weight = if !exact
            && (matches!(
                memory.source_type,
                SourceType::Json | SourceType::Html | SourceType::Css
            ) || is_string_table(memory.source_type, &memory.content))
        {
            if is_string_table(memory.source_type, &memory.content) {
                0.4
            } else {
                0.75
            }
        } else {
            1.0
        };
        // Preserve the exact-match tier and penalize its reciprocal lexical rank too.
        let exact_rank = fts_rank.filter(|_| exact).map_or(f64::INFINITY, |rank| {
            let rank = f64::from(rank);
            rank + (weights.k + rank) * ((1.0 - scope_weight) / scope_weight)
        });
        let fallback_family = memory
            .source_doc_id
            .map_or_else(|| memory.id.to_string(), |id| id.to_string());
        let family = if let Some(doc_id) = memory.source_doc_id {
            source_path
                .query_row([doc_id.to_string()], |row| row.get::<_, String>(0))
                .optional()
                .map_err(sql_error)?
                .map_or(fallback_family.clone(), |path| source_family(&path))
        } else {
            fallback_family
        };
        hits.push(RankedHit {
            exact_rank,
            scope_weight,
            source_family: family,
            hit: SearchHit {
                memory,
                score: (rrf_score * lexical_score_multiplier(lexical_coverage) * confidence
                    + boost)
                    * scope_weight
                    * structure_weight,
                rrf_score,
                vector_rank,
                fts_rank,
                similarity_score: candidate.vector.map_or(0.0, |entry| entry.similarity),
                bm25: candidate.fts.map(|(_, score, _)| score),
                related_to: None,
                outranked_by: None,
            },
        });
    }
    hits.sort_by(rank_hits);
    // A long document (a user guide, a large source file) splits into many chunks that share
    // the query's words: a few of them first, so other sources keep a place in the answer; the
    // rest only fill the places nobody else needs.
    let mut per_source: HashMap<String, usize> = HashMap::new();
    let (mut kept, extra): (Vec<_>, Vec<_>) =
        hits.into_iter()
            .partition(|ranked| match ranked.hit.memory.source_doc_id {
                Some(_) if !ranked.hit.memory.is_core_pin => {
                    let seen = per_source.entry(ranked.source_family.clone()).or_default();
                    *seen += 1;
                    *seen <= MAX_CHUNKS_PER_SOURCE
                }
                _ => true,
            });
    kept.truncate(top_k as usize);
    let room = (top_k as usize).saturating_sub(kept.len());
    kept.extend(extra.into_iter().take(room));
    Ok(kept)
}

/// Chunks of one source document kept among the direct results of a search.
const MAX_CHUNKS_PER_SOURCE: usize = 2;

fn expand_hits(
    conn: &Connection,
    hits: &mut Vec<RankedHit>,
    top_k: usize,
    scope: Scope,
    (retrieval, query): (&Retrieval, &[f32]),
    min_similarity: f64,
    mixed_scope: bool,
) -> Result<()> {
    if hits.is_empty() || hits.len() >= top_k {
        return Ok(());
    }
    // Follow one relationship per hit, resolving any historical endpoint to its live version.
    let mut neighbors = conn
        .prepare(&format!(
            "WITH RECURSIVE adjacent(id, weight, successor) AS (
                 SELECT target_id, weight, 0 FROM memory_edges
                 WHERE source_id = ?1 AND edge_type IN ('semantic', 'same_project')
                 UNION ALL
                 SELECT source_id, weight, edge_type = 'supersedes' FROM memory_edges
                 WHERE target_id = ?1
             ), versions(id, weight, successor) AS (
                 SELECT id, weight, successor FROM adjacent
                 UNION
                 SELECT m.superseded_by, v.weight, 1 FROM versions v JOIN memories m ON m.id = v.id
                 WHERE m.status = 'superseded' AND m.superseded_by IS NOT NULL
             )
             SELECT m.*, max(weight) * CASE WHEN m.project_id IS NULL THEN ?2 ELSE 1.0 END AS edge_weight
             FROM versions JOIN memories m ON m.id = versions.id
             WHERE {} AND m.is_core_pin = 0 AND weight > 0
             GROUP BY m.id
             ORDER BY max(successor) DESC, edge_weight DESC,
                      (?2 < 1.0 AND m.project_id IS NULL), m.id",
            scope.clause
        ))
        .map_err(sql_error)?;
    let mut seen: HashSet<_> = hits.iter().map(|ranked| ranked.hit.memory.id).collect();
    let direct_count = hits.len();
    let global_weight = if mixed_scope {
        GLOBAL_SCOPE_WEIGHT
    } else {
        1.0
    };
    for index in 0..direct_count {
        let ranked = &hits[index];
        let parent = ranked.hit.memory.id;
        // The neighbor's scope determines its penalty regardless of the parent's scope.
        let parent_score = ranked.hit.score / ranked.scope_weight;
        let args = [Value::Text(parent.to_string()), Value::Real(global_weight)]
            .into_iter()
            .chain(scope.params.iter().cloned());
        let mut rows = neighbors
            .query_map(params_from_iter(args), |row| {
                Ok((memory(row)?, row.get::<_, f64>("edge_weight")?))
            })
            .map_err(sql_error)?;
        let mut remaining = (top_k - hits.len()).min(2);
        while remaining > 0 {
            let mut batch = Vec::new();
            for row in rows.by_ref().take(16) {
                batch.push(row.map_err(sql_error)?);
            }
            if batch.is_empty() {
                break;
            }
            batch.retain(|(candidate, weight)| !seen.contains(&candidate.id) && weight.is_finite());
            if batch.is_empty() {
                continue;
            }
            let ids: Vec<_> = batch.iter().map(|(candidate, _)| candidate.id).collect();
            let vectors = retrieval.index.vectors(conn, &ids)?;
            for ((memory, weight), vector) in batch.into_iter().zip(vectors) {
                let Some(vector) = vector else { continue };
                let similarity = calibrated_similarity(
                    &retrieval.embedder.spec().id,
                    SimilarityKind::Query,
                    cosine(query, &vector),
                );
                if similarity < min_similarity {
                    continue;
                }
                seen.insert(memory.id);
                hits.push(RankedHit {
                    exact_rank: f64::INFINITY,
                    scope_weight: scope_weight(mixed_scope, &memory),
                    source_family: memory
                        .source_doc_id
                        .map_or_else(|| memory.id.to_string(), |id| id.to_string()),
                    hit: SearchHit {
                        memory,
                        score: parent_score * weight,
                        similarity_score: similarity,
                        vector_rank: None,
                        fts_rank: None,
                        bm25: None,
                        rrf_score: 0.0,
                        related_to: Some(parent),
                        outranked_by: None,
                    },
                });
                remaining -= 1;
                if remaining == 0 {
                    break;
                }
            }
        }
        if hits.len() == top_k {
            break;
        }
    }
    if mixed_scope
        && hits.len() > direct_count
        && hits.iter().any(|ranked| ranked.scope_weight < 1.0)
        && hits
            .iter()
            .any(|ranked| ranked.hit.memory.project_id.is_some() && !ranked.hit.memory.is_core_pin)
    {
        hits.sort_by(rank_hits);
    }
    Ok(())
}

fn savings<'a>(
    conn: &Connection,
    memories: impl Iterator<Item = &'a Memory>,
) -> Result<TokenSavings> {
    let mut savings = TokenSavings::default();
    let mut known_memories = HashSet::new();
    let mut items = Vec::new();
    for memory in memories {
        if known_memories.insert(memory.id) {
            savings.injected_tokens = savings.injected_tokens.saturating_add(memory.chunk_tokens);
            items.push((memory.source_doc_id, memory.chunk_tokens));
        }
    }
    savings.avoided_full_tokens = crate::telemetry::avoided_tokens(conn, items)?;
    savings.saved_tokens = savings
        .avoided_full_tokens
        .saturating_sub(savings.injected_tokens)
        .max(0);
    Ok(savings)
}

#[async_trait]
impl SearchService for SqliteStore {
    async fn search(&self, req: SearchRequest) -> Result<SearchResponse> {
        let start = Instant::now();
        let pending = req
            .record_hits
            .then(|| crate::db::PendingWrite::new(&self.waiting_for_engine));
        let gate = self.engine_gate.clone().read_owned().await;
        drop(pending);
        let settings = self.load_settings().await?.search;
        let top_k = req.top_k.unwrap_or(settings.top_k);
        let weights = req.rrf_override.as_ref().unwrap_or(&settings.rrf);
        checked_weights(weights)?;
        let use_vector = weights.vector_weight > 0.0;
        if req
            .filter
            .min_confidence
            .is_some_and(|v| !(0.0..=1.0).contains(&v))
        {
            return Err(CobaltError::InvalidInput(
                "minimum confidence must be between 0 and 1".into(),
            ));
        }
        let vector = match self.configured_retrieval()? {
            Some(retrieval)
                if top_k > 0
                    && (use_vector || req.expand_graph)
                    && !req.query.trim().is_empty() =>
            {
                let query = retrieval.embedder.embed_query(&req.query).await?;
                Some((retrieval, query))
            }
            _ => None,
        };
        let record_hits = req.record_hits;
        let mut response = self
            .db
            .read(move |conn| {
                let tx = conn.unchecked_transaction().map_err(sql_error)?;
                let branch_id = branch(&tx, req.branch_id)?.id;
                let filter = VectorFilter {
                    scope: req.scope,
                    branch_id: Some(branch_id),
                    include_archived: req.include_archived,
                    only_reusable: req.filter.only_reusable,
                };
                let core_rules = core_rules(&tx, branch_id, &filter)?;
                let query_vector = vector
                    .as_ref()
                    .map(|(retrieval, query)| (retrieval.as_ref(), query.as_slice()));
                let mut hits = collect_hits(
                    &tx,
                    &req,
                    &settings,
                    query_vector.filter(|_| use_vector),
                    branch_id,
                    &filter,
                    top_k,
                )?;
                if req.expand_graph
                    && let Some(vector) = query_vector
                {
                    let active_filter = VectorFilter {
                        include_archived: false,
                        ..filter
                    };
                    expand_hits(
                        &tx,
                        &mut hits,
                        top_k as usize,
                        Scope::new(branch_id, &active_filter, &req.filter),
                        vector,
                        settings.min_similarity,
                        matches!(req.scope, ProjectScope::ProjectAndGlobal(_)),
                    )?;
                }
                let hits = conflicts::order_search_hits(
                    hits.into_iter().map(|ranked| ranked.hit).collect(),
                );
                let savings = savings(
                    &tx,
                    core_rules.iter().chain(hits.iter().map(|hit| &hit.memory)),
                )?;
                Ok(SearchResponse {
                    hits,
                    core_rules,
                    savings,
                    latency_ms: 0,
                })
            })
            .await?;
        if record_hits && (!response.core_rules.is_empty() || !response.hits.is_empty()) {
            response = self
                .db
                .write(move |conn| {
                    let _gate = gate;
                    let tx = conn.transaction().map_err(sql_error)?;
                    let accessed = stamp();
                    let mut updates = HashMap::new();
                    {
                        let mut statement = tx.prepare(
                        "UPDATE memories SET hit_count = min(hit_count, 9223372036854775806) + 1,
                         last_accessed_at = ?2 WHERE id = ?1 RETURNING hit_count, last_accessed_at",
                    ).map_err(sql_error)?;
                        for memory in response
                            .core_rules
                            .iter_mut()
                            .chain(response.hits.iter_mut().map(|hit| &mut hit.memory))
                        {
                            let (count, time) = match updates.entry(memory.id) {
                                std::collections::hash_map::Entry::Occupied(entry) => *entry.get(),
                                std::collections::hash_map::Entry::Vacant(entry) => *entry.insert(
                                    statement
                                        .query_row(
                                            params![memory.id.to_string(), accessed],
                                            |row| {
                                                Ok((
                                                    row.get::<_, i64>("hit_count")?,
                                                    optional_timestamp(row, "last_accessed_at")?,
                                                ))
                                            },
                                        )
                                        .map_err(sql_error)?,
                                ),
                            };
                            memory.hit_count = count;
                            memory.last_accessed_at = time;
                        }
                    }
                    tx.commit().map_err(sql_error)?;
                    Ok(response)
                })
                .await?;
        }
        response.latency_ms = u64::try_from(start.elapsed().as_millis()).unwrap_or(u64::MAX);
        Ok(response)
    }

    async fn search_reusable(&self, query: ReusableAssetQuery) -> Result<Vec<ReusableAsset>> {
        let scope = if query.exclude_current_project {
            query
                .current_project_id
                .map_or(ProjectScope::All, ProjectScope::AllExcept)
        } else {
            ProjectScope::All
        };
        let limit = query
            .top_k
            .unwrap_or(self.load_settings().await?.search.top_k);
        let hits = self
            .search(asset_request(
                query.query.clone(),
                scope,
                query.source_type.into_iter().collect(),
                limit,
            ))
            .await?
            .hits;
        let tokens = self.asset_tokens().await?;
        let mut assets = self
            .build_assets(
                hits.into_iter()
                    .map(|hit| (hit.memory, hit.similarity_score))
                    .collect(),
                tokens.clone(),
            )
            .await?;
        if query.record_reuse {
            // Only the counters live here; telemetry (with the real client identity) is
            // recorded by the caller (cobalt-mcp), so reuse is never double counted.
            assets = self.db.write(move |conn| {
                let tx = conn.transaction().map_err(sql_error)?;
                let mut returned = Vec::new();
                {
                    let mut stmt = tx.prepare(
                        "UPDATE memories SET reuse_count = min(reuse_count, 9223372036854775806) + 1
                         WHERE id = ?1 AND is_encrypted = 0 AND is_reusable = 1 AND status = 'active'
                         RETURNING reuse_count"
                    ).map_err(sql_error)?;
                    for mut asset in assets {
                        let Some(count) = stmt.query_row([asset.memory_id.to_string()], |row| row.get(0))
                            .optional().map_err(sql_error)? else { continue };
                        asset.reuse_count = count;
                        returned.push(asset);
                    }
                }
                tx.commit().map_err(sql_error)?;
                Ok(returned)
            }).await?;
        }
        Ok(assets)
    }

    async fn list_library(&self, filter: LibraryFilter) -> Result<Vec<ReusableAsset>> {
        let rows: Vec<(Memory, f64)> = if let Some(query) =
            filter.query.as_ref().filter(|q| !q.trim().is_empty())
        {
            self.search(asset_request(
                query.clone(),
                ProjectScope::All,
                filter.source_types.clone(),
                u32::MAX,
            ))
            .await?
            .hits
            .into_iter()
            .map(|hit| (hit.memory, hit.similarity_score))
            .collect()
        } else {
            let types = filter.source_types.clone();
            self.db.read(move |conn| {
                let tx = conn.unchecked_transaction().map_err(sql_error)?;
                let scope = Scope::new(branch(&tx, None)?.id, &VectorFilter {
                    scope: ProjectScope::All, only_reusable: true, ..Default::default()
                }, &SearchFilter { source_types: types, ..Default::default() });
                let mut stmt = tx.prepare(&format!(
                    "SELECT m.* FROM memories m WHERE {} ORDER BY m.reuse_count DESC, m.updated_at DESC, m.id", scope.clause
                )).map_err(sql_error)?;
                stmt.query_map(params_from_iter(scope.params), |row| Ok((memory(row)?, 1.0)))
                    .map_err(sql_error)?.collect::<rusqlite::Result<_>>().map_err(sql_error)
            }).await?
        };
        let rows = rows
            .into_iter()
            .filter(|(row, _)| {
                filter.project_ids.is_empty()
                    || row
                        .project_id
                        .is_some_and(|id| filter.project_ids.contains(&id))
            })
            .collect();
        let assets = self.build_assets(rows, self.asset_tokens().await?).await?;
        Ok(assets
            .into_iter()
            .filter(|asset| {
                filter.availability.is_empty() || filter.availability.contains(&asset.availability)
            })
            .skip(filter.offset.unwrap_or(0) as usize)
            .take(filter.limit.unwrap_or(u32::MAX) as usize)
            .collect())
    }

    async fn build_web_context(&self, req: WebContextRequest) -> Result<WebContext> {
        let max_tokens = req.max_tokens.unwrap_or(400);
        let tokens = self.asset_tokens().await?;
        let mut context = WebContext {
            text: String::new(),
            tokens: 0,
            memory_ids: Vec::new(),
        };
        if max_tokens == 0 {
            return Ok(context);
        }
        let response = self
            .search(SearchRequest {
                query: req.task,
                scope: req
                    .project_id
                    .map_or(ProjectScope::Global, ProjectScope::ProjectAndGlobal),
                branch_id: None,
                top_k: None,
                include_archived: false,
                filter: SearchFilter::default(),
                rrf_override: None,
                record_hits: false,
                expand_graph: false,
            })
            .await?;
        let mut seen = HashSet::new();
        for row in response
            .core_rules
            .into_iter()
            .chain(response.hits.into_iter().map(|hit| hit.memory))
        {
            if !seen.insert(row.id) || row.content.is_empty() {
                continue;
            }
            let separator = if context.text.is_empty() { "" } else { "\n\n" };
            let candidate = format!("{}{separator}{}", context.text, row.content);
            if tokens.count(&candidate) <= max_tokens as usize {
                context.text = candidate;
                context.memory_ids.push(row.id);
            } else {
                let shortened = tokens.truncate(&candidate, max_tokens as usize);
                let prefix = format!("{}{separator}", context.text);
                if let Some(extra) = shortened.strip_prefix(&prefix)
                    && !extra.trim().is_empty()
                {
                    context.text = shortened;
                    context.memory_ids.push(row.id);
                }
                break;
            }
        }
        context.tokens = tokens.count(&context.text) as u32;
        Ok(context)
    }
}

fn asset_request(
    query: String,
    scope: ProjectScope,
    source_types: Vec<cobalt_core::enums::SourceType>,
    limit: u32,
) -> SearchRequest {
    SearchRequest {
        query,
        scope,
        top_k: Some(limit),
        branch_id: None,
        include_archived: false,
        filter: SearchFilter {
            source_types,
            only_reusable: true,
            ..Default::default()
        },
        rrf_override: None,
        record_hits: false,
        expand_graph: false,
    }
}

impl SqliteStore {
    async fn asset_tokens(&self) -> Result<std::sync::Arc<dyn TokenCounter>> {
        match self.configured_retrieval()? {
            Some(retrieval) => Ok(retrieval.tokens.clone()),
            None => Ok(std::sync::Arc::new(TiktokenCounter::new(
                self.load_settings().await?.token_encoding,
            ))),
        }
    }

    async fn build_assets(
        &self,
        rows: Vec<(Memory, f64)>,
        tokens: std::sync::Arc<dyn TokenCounter>,
    ) -> Result<Vec<ReusableAsset>> {
        self.db
            .read(move |conn| {
                let tx = conn.unchecked_transaction().map_err(sql_error)?;
                let mut availability = HashMap::new();
                let mut project = tx
                    .prepare("SELECT name, color_hex FROM projects WHERE id = ?1")
                    .map_err(sql_error)?;
                rows.into_iter()
                    .map(|(row, similarity_score)| {
                        let snippet = row
                            .reusable_snippet
                            .filter(|snippet| !snippet.trim().is_empty());
                        let fallback = if snippet.is_some() {
                            FileAvailability::SnippetOnly
                        } else {
                            FileAvailability::Missing
                        };
                        let doc = row
                            .source_doc_id
                            .map(|id| source_by_id(&tx, id))
                            .transpose()?
                            .flatten();
                        let (file_path, availability) = if let Some(doc) = doc {
                            let state = match availability.entry(doc.id) {
                                std::collections::hash_map::Entry::Occupied(entry) => *entry.get(),
                                std::collections::hash_map::Entry::Vacant(entry) => {
                                    *entry.insert(source_availability(&doc, false)?)
                                }
                            };
                            (
                                Some(doc.file_path),
                                if state == FileAvailability::Missing {
                                    fallback
                                } else {
                                    state
                                },
                            )
                        } else {
                            (None, fallback)
                        };
                        let (origin_project_name, origin_project_color) = if let Some(id) =
                            row.project_id
                        {
                            project
                                .query_row([id.to_string()], |row| Ok((row.get(0)?, row.get(1)?)))
                                .optional()
                                .map_err(sql_error)?
                                .unwrap_or_default()
                        } else {
                            (None, None)
                        };
                        Ok(ReusableAsset {
                            memory_id: row.id,
                            summary: tokens.truncate(&row.content, 50),
                            source_type: row.source_type,
                            origin_project_id: row.project_id,
                            origin_project_name,
                            origin_project_color,
                            source_doc_id: row.source_doc_id,
                            file_path,
                            availability,
                            output_tokens_saved: snippet
                                .as_ref()
                                .map_or(0, |s| i64::try_from(tokens.count(s)).unwrap_or(i64::MAX)),
                            snippet,
                            reuse_count: row.reuse_count,
                            similarity_score,
                            status: row.status,
                            location: row.location,
                        })
                    })
                    .collect()
            })
            .await
    }
}

#[cfg(test)]
mod retrieval_tests {
    use super::{
        is_string_table, lexical_score_multiplier, source_family, vector_candidate_allowed,
    };
    use cobalt_core::enums::SourceType;

    #[test]
    fn translated_paths_share_a_source_family() {
        assert_eq!(
            source_family("docs/guide.md"),
            source_family("docs/guide.en.md")
        );
        assert_eq!(
            source_family("docs/guide_es.md"),
            source_family("docs/guide.md")
        );
        assert_eq!(
            source_family("docs/guide-pt-BR.md"),
            source_family("docs/guide.md")
        );
        assert_ne!(
            source_family("other/guide.en.md"),
            source_family("docs/guide.md")
        );
        assert_ne!(
            source_family("docs/guide.rs"),
            source_family("docs/guide.md")
        );
    }

    #[test]
    fn translation_string_tables_are_detected_from_structure() {
        let table = (0..8)
            .map(|index| format!("  \"key{index}\": \"short value\","))
            .collect::<Vec<_>>()
            .join("\n");
        assert!(is_string_table(SourceType::Json, &table));
        let compact = format!(
            "{{{}}}",
            (0..8)
                .map(|index| format!("\"key{index}\":\"short\""))
                .collect::<Vec<_>>()
                .join(",")
        );
        assert!(is_string_table(SourceType::Json, &compact));
        assert!(!is_string_table(
            SourceType::Json,
            "{\n  \"title\": \"A title\"\n}"
        ));
        assert!(!is_string_table(SourceType::Toml, &table));
    }

    #[test]
    fn lexical_code_evidence_can_pass_the_semantic_floor() {
        assert!(vector_candidate_allowed(
            SourceType::Rs,
            0.18,
            0.18,
            0.30,
            true
        ));
        assert!(!vector_candidate_allowed(
            SourceType::Md,
            0.18,
            0.18,
            0.30,
            true
        ));
        assert!(vector_candidate_allowed(
            SourceType::Md,
            0.31,
            0.31,
            0.30,
            false
        ));
        assert!(!vector_candidate_allowed(
            SourceType::Md,
            0.0,
            0.0,
            0.0,
            false
        ));
    }

    #[test]
    fn chunks_with_more_query_term_coverage_rank_higher() {
        assert!(lexical_score_multiplier(1.0) > lexical_score_multiplier(0.5));
        assert_eq!(lexical_score_multiplier(0.0), 1.0);
    }
}
