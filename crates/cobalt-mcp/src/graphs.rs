//! Custom graphs (contract v1.25.0, `docs/GRAPH_SPEC.md` §3): turns a validated [`GraphSpec`]
//! into a [`ResolvedGraph`] — which memories, in which group, with which axis keys and metric
//! values. Positions are the UI's job.

use std::collections::{BTreeMap, HashMap, HashSet};

use chrono::{Datelike, Duration, FixedOffset, NaiveDate, TimeZone};
use cobalt_core::Id;
use cobalt_core::enums::{Language, MemoryCategory};
use cobalt_core::error::{CobaltError, Result};
use cobalt_core::graph::*;
use cobalt_core::ids::{Timestamp, now};
use cobalt_core::search::{ProjectScope, SearchFilter, SearchRequest};

use crate::daemon::Daemon;

/// Rows read from the store for one resolution.
const ROW_LIMIT: u32 = 50_000;
/// Drawn nodes per resolution, all groups together.
/// Drawn nodes per resolution, all groups together (the brain itself draws ~20k smoothly).
const DRAWN_BUDGET: usize = 20_000;
/// Hits used as the candidate set of `filter.query` and `focus`.
const SEARCH_TOP_K: u32 = 500;
/// Most time ticks an axis may have (≈ 1 year of days).
const MAX_TICKS: usize = 400;
/// Faint links per node for `constellations` / `edges: similar`.
const LINKS_PER_NODE: u32 = 3;

struct ProjectInfo {
    name: String,
    color: String,
    root: Option<String>,
}

struct Ctx {
    offset: FixedOffset,
    today: NaiveDate,
    now: Timestamp,
    es: bool,
    projects: HashMap<Id, ProjectInfo>,
    /// Semantic cluster of each memory, loaded only when the spec uses `cluster`.
    clusters: HashMap<Id, u32>,
    /// "Tema 1: auth · token · login", by cluster index.
    cluster_labels: Vec<String>,
}

impl Ctx {
    fn local_date(&self, t: Timestamp) -> NaiveDate {
        t.with_timezone(&self.offset).date_naive()
    }

    fn midnight(&self, d: NaiveDate) -> Timestamp {
        self.offset
            .from_local_datetime(&d.and_hms_opt(0, 0, 0).unwrap_or_default())
            .single()
            .map_or_else(now, |t| t.with_timezone(&chrono::Utc))
    }

    fn t<'a>(&self, es: &'a str, en: &'a str) -> &'a str {
        if self.es { es } else { en }
    }
}

fn monday(d: NaiveDate) -> NaiveDate {
    d - Duration::days(i64::from(d.weekday().num_days_from_monday()))
}

fn month_start(d: NaiveDate) -> NaiveDate {
    d.with_day(1).unwrap_or(d)
}

fn add_months(d: NaiveDate, n: i32) -> NaiveDate {
    let total = d.year() * 12 + d.month0() as i32 + n;
    NaiveDate::from_ymd_opt(total.div_euclid(12), total.rem_euclid(12) as u32 + 1, 1).unwrap_or(d)
}

/// `[since, until)` of a range, anchored at the user's local today.
fn resolve_range(range: &TimeRange, ctx: &Ctx) -> Result<(Option<Timestamp>, Option<Timestamp>)> {
    let day = |d: NaiveDate| Some(ctx.midnight(d));
    let today = ctx.today;
    Ok(match range {
        TimeRange::Preset { preset } => {
            let (a, b) = match preset {
                RangePreset::Today => (today, today + Duration::days(1)),
                RangePreset::Yesterday => (today - Duration::days(1), today),
                RangePreset::ThisWeek => (monday(today), monday(today) + Duration::days(7)),
                RangePreset::LastWeek => (monday(today) - Duration::days(7), monday(today)),
                RangePreset::ThisMonth => (month_start(today), add_months(today, 1)),
                RangePreset::LastMonth => (add_months(today, -1), month_start(today)),
                RangePreset::ThisYear => (
                    NaiveDate::from_ymd_opt(today.year(), 1, 1).unwrap_or(today),
                    NaiveDate::from_ymd_opt(today.year() + 1, 1, 1).unwrap_or(today),
                ),
                RangePreset::Last7Days => (today - Duration::days(6), today + Duration::days(1)),
                RangePreset::Last30Days => (today - Duration::days(29), today + Duration::days(1)),
                RangePreset::Last90Days => (today - Duration::days(89), today + Duration::days(1)),
            };
            (day(a), day(b))
        }
        TimeRange::Between { since, until } => {
            let parse = |v: &Option<String>| -> Result<Option<Timestamp>> {
                let Some(v) = v else { return Ok(None) };
                if let Ok(d) = NaiveDate::parse_from_str(v, "%Y-%m-%d") {
                    return Ok(Some(ctx.midnight(d)));
                }
                chrono::DateTime::parse_from_rfc3339(v)
                    .map(|t| Some(t.with_timezone(&chrono::Utc)))
                    .map_err(|_| CobaltError::InvalidInput(format!("\"{v}\" is not a date")))
            };
            (parse(since)?, parse(until)?)
        }
    })
}

fn category_label(c: MemoryCategory, ctx: &Ctx) -> String {
    match c {
        MemoryCategory::Decision => ctx.t("Decisiones", "Decisions"),
        MemoryCategory::Preference => ctx.t("Preferencias", "Preferences"),
        MemoryCategory::Code => ctx.t("Código", "Code"),
        MemoryCategory::Doc => ctx.t("Documentos", "Documents"),
        MemoryCategory::Note => ctx.t("Notas", "Notes"),
        MemoryCategory::Ocr => ctx.t("Imágenes (texto)", "Images (text)"),
    }
    .to_owned()
}

const WEEKDAYS_ES: [&str; 7] = [
    "Lunes",
    "Martes",
    "Miércoles",
    "Jueves",
    "Viernes",
    "Sábado",
    "Domingo",
];
const WEEKDAYS_EN: [&str; 7] = [
    "Monday",
    "Tuesday",
    "Wednesday",
    "Thursday",
    "Friday",
    "Saturday",
    "Sunday",
];
const MONTHS_ES: [&str; 12] = [
    "ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic",
];
const MONTHS_EN: [&str; 12] = [
    "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
];

fn month_name(m0: u32, ctx: &Ctx) -> &'static str {
    let names = if ctx.es { &MONTHS_ES } else { &MONTHS_EN };
    names[(m0 as usize).min(11)]
}

/// Time dimensions: (key, label) of a date.
fn time_tick(dim: Dimension, d: NaiveDate, ctx: &Ctx) -> (String, String) {
    match dim {
        Dimension::Day => (
            d.format("%Y-%m-%d").to_string(),
            format!(
                "{} {} {}",
                short_weekday(d, ctx),
                d.day(),
                month_name(d.month0(), ctx)
            ),
        ),
        Dimension::Weekday => {
            let i = d.weekday().num_days_from_monday() as usize;
            let names = if ctx.es { &WEEKDAYS_ES } else { &WEEKDAYS_EN };
            (i.to_string(), names[i].to_owned())
        }
        Dimension::Week => {
            let m = monday(d);
            (
                m.format("%Y-%m-%d").to_string(),
                format!(
                    "{} {} {}",
                    ctx.t("Sem.", "Wk"),
                    m.day(),
                    month_name(m.month0(), ctx)
                ),
            )
        }
        Dimension::Month => (
            d.format("%Y-%m").to_string(),
            format!("{} {}", month_name(d.month0(), ctx), d.year()),
        ),
        _ => (d.year().to_string(), d.year().to_string()),
    }
}

fn short_weekday(d: NaiveDate, ctx: &Ctx) -> String {
    let i = d.weekday().num_days_from_monday() as usize;
    let names = if ctx.es { &WEEKDAYS_ES } else { &WEEKDAYS_EN };
    names[i].chars().take(3).collect::<String>().to_lowercase()
}

fn next_tick(dim: Dimension, d: NaiveDate) -> NaiveDate {
    match dim {
        Dimension::Day | Dimension::Weekday => d + Duration::days(1),
        Dimension::Week => monday(d) + Duration::days(7),
        Dimension::Month => add_months(d, 1),
        _ => NaiveDate::from_ymd_opt(d.year() + 1, 1, 1).unwrap_or(d + Duration::days(366)),
    }
}

fn top_folder(row: &GraphRow, ctx: &Ctx) -> (String, String) {
    let loose = ctx.t("Notas sueltas", "Loose notes").to_owned();
    let Some(path) = &row.file_path else {
        return ("~notes".into(), loose);
    };
    let root = row
        .project_id
        .and_then(|p| ctx.projects.get(&p))
        .and_then(|p| p.root.clone());
    let rel = root
        .as_deref()
        .and_then(|r| std::path::Path::new(path).strip_prefix(r).ok())
        .map(|p| p.to_path_buf())
        .unwrap_or_else(|| std::path::PathBuf::from(path));
    let mut parts = rel.components();
    match (parts.next(), parts.next()) {
        (Some(first), Some(_)) => {
            let name = first.as_os_str().to_string_lossy().into_owned();
            (name.clone(), name)
        }
        _ => (
            "~root".into(),
            ctx.t("Raíz del proyecto", "Project root").to_owned(),
        ),
    }
}

/// (key, label) of a row for a non-time dimension; time dimensions use `activity`.
fn dim_key(dim: Dimension, row: &GraphRow, activity: Timestamp, ctx: &Ctx) -> (String, String) {
    match dim {
        Dimension::Project => match row
            .project_id
            .and_then(|p| ctx.projects.get(&p).map(|i| (p, i)))
        {
            Some((id, info)) => (id.to_string(), info.name.clone()),
            None => ("global".into(), "General".into()),
        },
        Dimension::Category => (
            row.category.as_str().into(),
            category_label(row.category, ctx),
        ),
        Dimension::SourceType => (
            row.source_type.as_str().into(),
            row.source_type.as_str().to_uppercase(),
        ),
        Dimension::Client => {
            let c = row
                .source_client
                .clone()
                .unwrap_or_else(|| ctx.t("Desconocido", "Unknown").into());
            (c.clone(), c)
        }
        Dimension::Folder => top_folder(row, ctx),
        Dimension::Cluster => match ctx.clusters.get(&row.id) {
            // Zero-padded so keys sort like the clusters (biggest first).
            Some(&c) => (
                format!("c{c:03}"),
                ctx.cluster_labels
                    .get(c as usize)
                    .cloned()
                    .unwrap_or_else(|| format!("{} {}", ctx.t("Tema", "Topic"), c + 1)),
            ),
            None => ("~none".into(), ctx.t("Sin vector", "No vector").to_owned()),
        },
        time => time_tick(time, ctx.local_date(activity), ctx),
    }
}

/// Whether any dimension of the spec is `cluster` (clusters are only computed when needed).
fn uses_cluster(spec: &GraphSpec) -> bool {
    fn walk(v: &serde_json::Value) -> bool {
        match v {
            serde_json::Value::String(s) => s == "cluster",
            serde_json::Value::Array(a) => a.iter().any(walk),
            serde_json::Value::Object(o) => o.values().any(walk),
            _ => false,
        }
    }
    serde_json::to_value(&spec.arrange).is_ok_and(|v| walk(&v))
}

/// When a memory "happened" for time axes: created inside the range, else last updated.
fn activity(row: &GraphRow, since: Option<Timestamp>, until: Option<Timestamp>) -> Timestamp {
    let inside = |t: Timestamp| since.is_none_or(|s| t >= s) && until.is_none_or(|u| t < u);
    if inside(row.created_at) {
        row.created_at
    } else {
        row.updated_at
    }
}

struct Metrics {
    max_usage: f64,
    max_tokens: f64,
    oldest: Timestamp,
}

impl Metrics {
    fn of(rows: &[GraphRow], ctx: &Ctx) -> Self {
        let usage = |r: &GraphRow| ((r.hit_count + 2 * r.reuse_count).max(0) as f64).ln_1p();
        Self {
            max_usage: rows.iter().map(usage).fold(0.0, f64::max).max(1e-9),
            max_tokens: rows
                .iter()
                .map(|r| r.chunk_tokens as f64)
                .fold(0.0, f64::max)
                .max(1.0),
            oldest: rows.iter().map(|r| r.updated_at).min().unwrap_or(ctx.now),
        }
    }

    /// 0..1, 1 = most (recent, used, relevant, large).
    fn value(&self, metric: Metric, r: &GraphRow, ctx: &Ctx) -> f64 {
        let v = match metric {
            Metric::Age => {
                let span = (ctx.now - self.oldest).num_seconds().max(1) as f64;
                let age = (ctx.now - r.updated_at.max(r.created_at))
                    .num_seconds()
                    .max(0) as f64;
                1.0 - age / span
            }
            Metric::Usage => {
                ((r.hit_count + 2 * r.reuse_count).max(0) as f64).ln_1p() / self.max_usage
            }
            Metric::Relevance => r.relevance_score,
            Metric::Tokens => r.chunk_tokens as f64 / self.max_tokens,
        };
        if v.is_finite() {
            v.clamp(0.0, 1.0)
        } else {
            0.0
        }
    }
}

fn size_metric(size: SizeBy) -> Option<Metric> {
    match size {
        SizeBy::Fixed => None,
        SizeBy::Usage => Some(Metric::Usage),
        SizeBy::Tokens => Some(Metric::Tokens),
        SizeBy::Recency => Some(Metric::Age),
        SizeBy::Relevance => Some(Metric::Relevance),
    }
}

/// Groups being built, keyed by a stable string.
#[derive(Default)]
struct Builder {
    index: HashMap<String, u32>,
    groups: Vec<ResolvedGroup>,
    members: Vec<Vec<ResolvedNode>>,
}

impl Builder {
    #[allow(clippy::too_many_arguments)]
    fn group(
        &mut self,
        key: &str,
        label: &str,
        row: Option<String>,
        column: Option<String>,
        level: Option<u32>,
        parent: Option<u32>,
        color: Option<String>,
    ) -> u32 {
        if let Some(i) = self.index.get(key) {
            return *i;
        }
        let i = u32::try_from(self.groups.len()).unwrap_or(u32::MAX);
        self.index.insert(key.to_owned(), i);
        self.groups.push(ResolvedGroup {
            index: i,
            label: label.to_owned(),
            row,
            column,
            level,
            parent,
            color,
            count: 0,
            shown: 0,
            slot: None,
        });
        self.members.push(Vec::new());
        i
    }

    fn add(&mut self, group: u32, node: ResolvedNode) {
        if let Some(m) = self.members.get_mut(group as usize) {
            m.push(node);
        }
    }
}

/// Ordered axis: time dims cover the whole range (empty ticks included); others by size.
fn axis(
    dim: Option<Dimension>,
    seen: &BTreeMap<String, (String, usize)>,
    range: (Option<Timestamp>, Option<Timestamp>),
    ctx: &Ctx,
) -> Vec<AxisTick> {
    let Some(dim) = dim else {
        return Vec::new();
    };
    if dim == Dimension::Weekday {
        return (0..7)
            .map(|i| time_tick(dim, monday(ctx.today) + Duration::days(i), ctx))
            .map(|(key, label)| AxisTick { key, label })
            .collect();
    }
    if dim.is_time() {
        let first = range.0.map(|t| ctx.local_date(t)).or_else(|| {
            seen.keys().next().and_then(|k| {
                NaiveDate::parse_from_str(&format!("{k}-01"), "%Y-%m-%d")
                    .ok()
                    .or_else(|| NaiveDate::parse_from_str(k, "%Y-%m-%d").ok())
                    .or_else(|| {
                        k.parse::<i32>()
                            .ok()
                            .and_then(|y| NaiveDate::from_ymd_opt(y, 1, 1))
                    })
            })
        });
        let last = range
            .1
            .map(|t| ctx.local_date(t - Duration::seconds(1)))
            .unwrap_or(ctx.today);
        if let Some(mut d) = first {
            let mut out: Vec<AxisTick> = Vec::new();
            while d <= last && out.len() < MAX_TICKS {
                let (key, label) = time_tick(dim, d, ctx);
                if out.last().is_none_or(|t| t.key != key) {
                    out.push(AxisTick { key, label });
                }
                d = next_tick(dim, d);
            }
            // Keys seen outside the range (activity times) still get a tick.
            for (k, (label, _)) in seen {
                if !out.iter().any(|t| &t.key == k) && out.len() < MAX_TICKS {
                    out.push(AxisTick {
                        key: k.clone(),
                        label: label.clone(),
                    });
                }
            }
            out.sort_by(|a, b| a.key.cmp(&b.key));
            return out;
        }
    }
    let mut ticks: Vec<_> = seen.iter().collect();
    ticks.sort_by(|a, b| b.1.1.cmp(&a.1.1).then(a.0.cmp(b.0)));
    ticks
        .into_iter()
        .map(|(k, (label, _))| AxisTick {
            key: k.clone(),
            label: label.clone(),
        })
        .collect()
}

impl Daemon {
    /// Stores a graph the user asked for ("Mis gráficos") and opens it in the app.
    /// Returns the saved graph and whether it replaced an existing one.
    pub async fn save_graph(
        &self,
        spec: GraphSpec,
        replace: bool,
        client: &str,
    ) -> Result<(SavedGraph, bool)> {
        spec.validate()?;
        let spec = spec.normalized();
        let store = self.store();
        let existed = store.get_saved_graph(spec.id.clone()).await?.is_some();
        if existed && !replace {
            return Err(CobaltError::Conflict(format!(
                "a saved graph with id \"{}\" already exists (use replace=true to update it, or another id)",
                spec.id
            )));
        }
        let at = now();
        let saved = store
            .save_graph(
                SavedGraph {
                    spec,
                    created_by: client.to_owned(),
                    created_at: at,
                    updated_at: at,
                },
                replace,
            )
            .await?;
        self.show_graph(saved.spec.clone(), false, Some(client));
        Ok((saved, existed))
    }

    /// Asks the app to open a graph (`cobalt://graph-show`).
    pub fn show_graph(&self, spec: GraphSpec, temporary: bool, client: Option<&str>) {
        self.sink.graph_show(&cobalt_core::events::GraphShow {
            spec,
            temporary,
            source_client: client.map(str::to_owned),
        });
    }

    /// `resolve_graph`: validates and resolves a spec against the current memory.
    /// `utc_offset_minutes` anchors relative ranges and day buckets in the user's time zone.
    pub async fn resolve_graph(
        &self,
        spec: GraphSpec,
        utc_offset_minutes: i32,
    ) -> Result<ResolvedGraph> {
        spec.validate()?;
        let spec = spec.normalized();
        let store = self.store();
        let offset = FixedOffset::east_opt(utc_offset_minutes.clamp(-14 * 60, 14 * 60) * 60)
            .unwrap_or_else(|| FixedOffset::east_opt(0).unwrap_or_else(|| unreachable!()));
        let now_ts = now();
        let mut ctx = Ctx {
            offset,
            today: now_ts.with_timezone(&offset).date_naive(),
            now: now_ts,
            es: self.config.get().language == Language::Es,
            projects: HashMap::new(),
            clusters: HashMap::new(),
            cluster_labels: Vec::new(),
        };
        if uses_cluster(&spec) {
            let semantic = store.semantic_clusters(None).await.map_err(|e| match e {
                CobaltError::Unsupported(_) => CobaltError::InvalidInput(
                    "the \"cluster\" dimension needs the search model installed (clusters come \
                     from the memories' embeddings)"
                        .into(),
                ),
                other => other,
            })?;
            let topic = ctx.t("Tema", "Topic");
            ctx.cluster_labels = semantic
                .clusters
                .iter()
                .map(|c| {
                    if c.terms.is_empty() {
                        format!("{topic} {}", c.index + 1)
                    } else {
                        format!("{topic} {}: {}", c.index + 1, c.terms.join(" · "))
                    }
                })
                .collect();
            ctx.clusters = semantic
                .members
                .into_iter()
                .map(|m| (m.memory_id, m.cluster))
                .collect();
        }
        for p in store.list_projects(true).await? {
            ctx.projects.insert(
                p.project.id,
                ProjectInfo {
                    name: p.project.name,
                    color: p.project.color_hex,
                    root: p.project.root_path,
                },
            );
        }

        // ---- filter → store query
        let f = &spec.filter;
        let mut query = GraphRowQuery {
            categories: f.categories.clone(),
            source_types: f.source_types.clone(),
            clients: f.clients.clone(),
            include_archived: f.include_archived,
            limit: ROW_LIMIT,
            ..Default::default()
        };
        for name in &f.projects {
            let n = name.trim();
            if n.eq_ignore_ascii_case("global") || n.eq_ignore_ascii_case("general") {
                query.include_global = true;
            } else if let Ok(id) = n.parse::<Id>() {
                query.project_ids.push(id);
            } else if let Some((id, _)) = ctx
                .projects
                .iter()
                .find(|(_, p)| p.name.eq_ignore_ascii_case(n))
            {
                query.project_ids.push(*id);
            } else {
                let known: Vec<_> = ctx.projects.values().map(|p| p.name.as_str()).collect();
                return Err(CobaltError::InvalidInput(format!(
                    "unknown project \"{n}\" (known: {}, or \"global\")",
                    known.join(", ")
                )));
            }
        }
        let filter_range = match &f.range {
            Some(r) => resolve_range(r, &ctx)?,
            None => (None, None),
        };
        (query.since, query.until) = filter_range;

        let mut similarity: HashMap<Id, f64> = HashMap::new();
        let focus_text = match &spec.arrange {
            GraphArrange::Focus { center, .. } => Some(match (&center.memory_id, &center.query) {
                (Some(id), _) => store
                    .get_memory(*id)
                    .await?
                    .map(|m| m.content)
                    .filter(|c| !c.trim().is_empty())
                    .ok_or_else(|| CobaltError::NotFound(format!("memory {id}")))?,
                (None, Some(q)) => q.clone(),
                (None, None) => String::new(),
            }),
            _ => None,
        };
        for text in [f.query.clone(), focus_text.clone()].into_iter().flatten() {
            let hits = store
                .search(SearchRequest {
                    query: text,
                    scope: ProjectScope::All,
                    branch_id: None,
                    top_k: Some(SEARCH_TOP_K),
                    include_archived: f.include_archived,
                    filter: SearchFilter::default(),
                    rrf_override: None,
                    record_hits: false,
                    expand_graph: false,
                })
                .await?;
            let ids: Vec<Id> = hits.hits.iter().map(|h| h.memory.id).collect();
            if focus_text.is_some() {
                for h in &hits.hits {
                    similarity.insert(h.memory.id, h.similarity_score.max(h.score));
                }
            }
            query.memory_ids = Some(match query.memory_ids.take() {
                None => ids,
                Some(prev) => {
                    let keep: HashSet<Id> = ids.into_iter().collect();
                    prev.into_iter().filter(|i| keep.contains(i)).collect()
                }
            });
        }
        if let GraphArrange::Focus {
            center:
                FocusCenter {
                    memory_id: Some(id),
                    ..
                },
            ..
        } = &spec.arrange
        {
            similarity.insert(*id, f64::INFINITY);
            if let Some(ids) = query.memory_ids.as_mut()
                && !ids.contains(id)
            {
                ids.push(*id);
            }
        }

        // ---- rows (compare reads its two periods)
        let mut compare_side: HashMap<Id, bool> = HashMap::new();
        let mut ranges = filter_range;
        let rows: Vec<GraphRow> = if let GraphArrange::Compare { left, right, .. } = &spec.arrange {
            let mut out = Vec::new();
            let (l, r) = (resolve_range(left, &ctx)?, resolve_range(right, &ctx)?);
            for (side, (since, until)) in [(false, l), (true, r)] {
                let q = GraphRowQuery {
                    since,
                    until,
                    ..query.clone()
                };
                for row in store.graph_rows(q).await? {
                    if compare_side.insert(row.id, side).is_none() {
                        out.push(row);
                    }
                }
            }
            ranges = (None, None);
            out
        } else {
            store.graph_rows(query.clone()).await?
        };
        let mut notes = Vec::new();
        if rows.len() >= ROW_LIMIT as usize {
            notes.push(format!(
                "{} {ROW_LIMIT} {}",
                ctx.t("Se usaron las", "Used the"),
                ctx.t("memorias más recientes.", "most recent memories.")
            ));
        }
        let total_nodes = rows.len() as u64;
        let metrics = Metrics::of(&rows, &ctx);
        let size = size_metric(spec.size);
        let project_color = |row: &GraphRow| {
            row.project_id
                .and_then(|p| ctx.projects.get(&p))
                .map(|p| p.color.clone())
        };

        let mut b = Builder::default();
        let mut row_seen: BTreeMap<String, (String, usize)> = BTreeMap::new();
        let mut col_seen: BTreeMap<String, (String, usize)> = BTreeMap::new();
        let mut axes: (Option<Dimension>, Option<Dimension>) = (None, None);
        let mut pairs = Vec::new();
        let mut scene_lines: Vec<Vec<[f64; 3]>> = Vec::new();
        let base_value = |row: &GraphRow| size.map_or(0.5, |m| metrics.value(m, row, &ctx));

        match &spec.arrange {
            GraphArrange::Grid {
                rows: rd,
                columns: cd,
                ..
            } => {
                axes = (*rd, *cd);
                for row in &rows {
                    let at = activity(row, ranges.0, ranges.1);
                    let r = rd.map(|d| dim_key(d, row, at, &ctx));
                    let c = cd.map(|d| dim_key(d, row, at, &ctx));
                    let key = format!(
                        "{}|{}",
                        r.as_ref().map_or("", |x| x.0.as_str()),
                        c.as_ref().map_or("", |x| x.0.as_str())
                    );
                    let label = match (&r, &c) {
                        (Some(r), Some(c)) => format!("{} · {}", r.1, c.1),
                        (Some(x), None) | (None, Some(x)) => x.1.clone(),
                        (None, None) => String::new(),
                    };
                    if let Some(r) = &r {
                        row_seen.entry(r.0.clone()).or_insert((r.1.clone(), 0)).1 += 1;
                    }
                    if let Some(c) = &c {
                        col_seen.entry(c.0.clone()).or_insert((c.1.clone(), 0)).1 += 1;
                    }
                    let color = (*rd == Some(Dimension::Project)
                        || *cd == Some(Dimension::Project))
                    .then(|| project_color(row))
                    .flatten();
                    let g = b.group(
                        &key,
                        &label,
                        r.map(|x| x.0),
                        c.map(|x| x.0),
                        None,
                        None,
                        color,
                    );
                    b.add(g, node(row.id, g, base_value(row), Some(at)));
                }
            }
            GraphArrange::Timeline { by, lanes } => {
                let unit = match by {
                    TimeUnit::Day => Dimension::Day,
                    TimeUnit::Week => Dimension::Week,
                    TimeUnit::Month => Dimension::Month,
                };
                axes = (*lanes, Some(unit));
                let (start, end) = (
                    ranges.0.unwrap_or(metrics.oldest),
                    ranges.1.unwrap_or(ctx.now),
                );
                let span = (end - start).num_seconds().max(1) as f64;
                for row in &rows {
                    let at = activity(row, ranges.0, ranges.1);
                    let c = dim_key(unit, row, at, &ctx);
                    let r = lanes.map(|d| dim_key(d, row, at, &ctx));
                    col_seen.entry(c.0.clone()).or_insert((c.1.clone(), 0)).1 += 1;
                    if let Some(r) = &r {
                        row_seen.entry(r.0.clone()).or_insert((r.1.clone(), 0)).1 += 1;
                    }
                    let key = format!("{}|{}", r.as_ref().map_or("", |x| x.0.as_str()), c.0);
                    let label = r
                        .as_ref()
                        .map_or_else(|| c.1.clone(), |r| format!("{} · {}", r.1, c.1));
                    let color = (*lanes == Some(Dimension::Project))
                        .then(|| project_color(row))
                        .flatten();
                    let g = b.group(&key, &label, r.map(|x| x.0), Some(c.0), None, None, color);
                    let pos = ((at - start).num_seconds() as f64 / span).clamp(0.0, 1.0);
                    b.add(g, node(row.id, g, pos, Some(at)));
                }
            }
            GraphArrange::Focus { rings, .. } => {
                let best = similarity
                    .values()
                    .copied()
                    .filter(|v| v.is_finite())
                    .fold(0.0, f64::max)
                    .max(1e-9);
                for row in &rows {
                    let raw = similarity.get(&row.id).copied().unwrap_or(0.0);
                    let v = if raw.is_infinite() {
                        1.0
                    } else {
                        (raw / best).clamp(0.0, 1.0)
                    };
                    let ring = if raw.is_infinite() {
                        0
                    } else {
                        ring_of(v, *rings)
                    };
                    let label = ring_label(ring, *rings, &ctx);
                    let g = b.group(
                        &format!("ring{ring}"),
                        &label,
                        None,
                        None,
                        Some(ring),
                        None,
                        None,
                    );
                    b.add(g, node(row.id, g, v, None));
                }
            }
            GraphArrange::Rings { by, rings } => {
                for row in &rows {
                    let v = metrics.value(*by, row, &ctx);
                    let ring = ring_of(v, *rings);
                    let label = ring_label(ring, *rings, &ctx);
                    let g = b.group(
                        &format!("ring{ring}"),
                        &label,
                        None,
                        None,
                        Some(ring),
                        None,
                        None,
                    );
                    b.add(g, node(row.id, g, v, None));
                }
            }
            GraphArrange::Tree => {
                for row in &rows {
                    let (pk, pl) = dim_key(Dimension::Project, row, row.updated_at, &ctx);
                    let p = b.group(
                        &format!("p:{pk}"),
                        &pl,
                        None,
                        None,
                        Some(0),
                        None,
                        project_color(row),
                    );
                    let (fk, fl) = top_folder(row, &ctx);
                    let fo = b.group(
                        &format!("f:{pk}/{fk}"),
                        &fl,
                        None,
                        None,
                        Some(1),
                        Some(p),
                        None,
                    );
                    let leaf = match &row.file_path {
                        Some(path) => {
                            let name = std::path::Path::new(path)
                                .file_name()
                                .map_or_else(|| path.clone(), |n| n.to_string_lossy().into_owned());
                            b.group(
                                &format!("d:{path}"),
                                &name,
                                None,
                                None,
                                Some(2),
                                Some(fo),
                                None,
                            )
                        }
                        None => fo,
                    };
                    b.add(leaf, node(row.id, leaf, base_value(row), None));
                }
            }
            GraphArrange::Compare { left, right, by } => {
                axes = (*by, None);
                let side_label = |r: &TimeRange| match r {
                    TimeRange::Preset { preset } => preset_label(*preset, &ctx),
                    TimeRange::Between { since, until } => format!(
                        "{} → {}",
                        since.as_deref().unwrap_or("…"),
                        until.as_deref().unwrap_or("…")
                    ),
                };
                let labels = [side_label(left), side_label(right)];
                for (key, label) in [("left", &labels[0]), ("right", &labels[1])] {
                    col_seen.insert(key.into(), (label.clone(), 0));
                }
                for row in &rows {
                    let right_side = compare_side.get(&row.id).copied().unwrap_or(false);
                    let c = if right_side { "right" } else { "left" };
                    let r = by.map(|d| dim_key(d, row, row.updated_at, &ctx));
                    if let Some(r) = &r {
                        row_seen.entry(r.0.clone()).or_insert((r.1.clone(), 0)).1 += 1;
                    }
                    let label = labels[usize::from(right_side)].clone();
                    let key = format!("{}|{c}", r.as_ref().map_or("", |x| x.0.as_str()));
                    let g = b.group(
                        &key,
                        &label,
                        r.map(|x| x.0),
                        Some(c.into()),
                        None,
                        None,
                        None,
                    );
                    let mut n = node(row.id, g, base_value(row), Some(row.updated_at));
                    n.right = right_side;
                    b.add(g, n);
                }
            }
            GraphArrange::Pairs { show } => {
                let in_set: HashSet<Id> = rows.iter().map(|r| r.id).collect();
                if matches!(show, PairKind::Conflicts | PairKind::Both) {
                    for c in store.find_conflicts(50).await.unwrap_or_default() {
                        if in_set.contains(&c.a.id) && in_set.contains(&c.b.id) {
                            pairs.push(ResolvedPair {
                                a: c.a.id,
                                b: c.b.id,
                                kind: PairKind::Conflicts,
                                score: c.similarity,
                            });
                        }
                    }
                }
                if matches!(show, PairKind::Duplicates | PairKind::Both) {
                    for d in store.find_duplicates().await.unwrap_or_default() {
                        let ids: Vec<Id> = d
                            .memory_ids
                            .iter()
                            .copied()
                            .filter(|i| in_set.contains(i))
                            .collect();
                        for w in ids.windows(2) {
                            pairs.push(ResolvedPair {
                                a: w[0],
                                b: w[1],
                                kind: PairKind::Duplicates,
                                score: d.max_similarity,
                            });
                        }
                    }
                }
                pairs.truncate(2_500);
                for (i, p) in pairs.iter().enumerate() {
                    let label = match p.kind {
                        PairKind::Conflicts => ctx.t("Se contradicen", "Contradict each other"),
                        _ => ctx.t("Repetidas", "Duplicates"),
                    };
                    let g = b.group(&format!("pair{i}"), label, None, None, None, None, None);
                    b.add(g, node(p.a, g, p.score, None));
                    let mut other = node(p.b, g, p.score, None);
                    other.right = true;
                    b.add(g, other);
                }
            }
            GraphArrange::Shape { group_by, .. } | GraphArrange::Constellations { group_by } => {
                for row in &rows {
                    let (key, label) = group_by
                        .map(|d| dim_key(d, row, row.updated_at, &ctx))
                        .unwrap_or_else(|| ("all".into(), ctx.t("Todo", "All").into()));
                    let color = (*group_by == Some(Dimension::Project))
                        .then(|| project_color(row))
                        .flatten();
                    let g = b.group(&key, &label, None, None, None, None, color);
                    b.add(g, node(row.id, g, base_value(row), None));
                }
            }
            GraphArrange::Scene { elements, lines } => {
                scene_lines.extend(lines.iter().map(|l| l.points.clone()));
                let mut taken: HashSet<Id> = HashSet::new();
                // 1. Elements that pick memories by field value claim them first.
                for (i, e) in elements.iter().enumerate() {
                    let (Some(dim), Some(value)) =
                        (e.members.dimension, e.members.value.as_deref())
                    else {
                        continue;
                    };
                    let label = e.label.clone().unwrap_or_else(|| value.to_owned());
                    let g = b.group(
                        &format!("e{i}"),
                        &label,
                        None,
                        None,
                        None,
                        None,
                        e.color.clone(),
                    );
                    b.groups[g as usize].slot = Some(SceneSlot {
                        shape: e.shape,
                        position: e.position,
                        size: e.size,
                        color: e.color.clone(),
                    });
                    for row in &rows {
                        if taken.contains(&row.id) {
                            continue;
                        }
                        let (key, lab) = dim_key(dim, row, row.updated_at, &ctx);
                        if key.eq_ignore_ascii_case(value) || lab.eq_ignore_ascii_case(value) {
                            taken.insert(row.id);
                            b.add(g, node(row.id, g, base_value(row), None));
                        }
                    }
                }
                // 1b. Decorations (no members, no `each`: cars, lights, trees…) are built from real
                // memories too: each takes as many leftover memories as its volume holds at the
                // scene's node density, so they read as the same "material" as the buildings.
                let free: Vec<&GraphRow> = rows.iter().filter(|r| !taken.contains(&r.id)).collect();
                // Decorations never take more than a quarter of the free memories, so the main
                // shapes (buildings, the park…) keep almost everything.
                let mut decor_budget = free.len() / 4;
                let mut decor_queue = free.into_iter();
                for (i, e) in elements.iter().enumerate() {
                    if e.each.is_some() || e.members.rest || e.members.dimension.is_some() {
                        continue;
                    }
                    let label = e.label.clone().unwrap_or_default();
                    let g = b.group(
                        &format!("e{i}"),
                        &label,
                        None,
                        None,
                        None,
                        None,
                        e.color.clone(),
                    );
                    b.groups[g as usize].slot = Some(SceneSlot {
                        shape: e.shape,
                        position: e.position,
                        size: e.size,
                        color: e.color.clone(),
                    });
                    let want = decoration_nodes(e, spec.view == GraphView::TwoD).min(decor_budget);
                    decor_budget -= want;
                    for row in decor_queue.by_ref().take(want) {
                        taken.insert(row.id);
                        b.add(g, node(row.id, g, base_value(row), None));
                    }
                }
                // 2. Generators: one copy of the shape per value, laid out in the element's area.
                for (i, e) in elements.iter().enumerate() {
                    let Some(dim) = e.each else { continue };
                    let mut by_value: BTreeMap<String, (String, Vec<&GraphRow>)> = BTreeMap::new();
                    for row in &rows {
                        if taken.contains(&row.id) {
                            continue;
                        }
                        let (key, lab) = dim_key(dim, row, row.updated_at, &ctx);
                        by_value
                            .entry(key)
                            .or_insert_with(|| (lab, Vec::new()))
                            .1
                            .push(row);
                    }
                    let mut values: Vec<(String, String, Vec<&GraphRow>)> =
                        by_value.into_iter().map(|(k, (l, r))| (k, l, r)).collect();
                    values.sort_by(|a, b| b.2.len().cmp(&a.2.len()).then(a.0.cmp(&b.0)));
                    if values.len() > SCENE_MAX_COPIES {
                        let others: Vec<&GraphRow> = values
                            .drain(SCENE_MAX_COPIES - 1..)
                            .flat_map(|v| v.2)
                            .collect();
                        values.push(("~others".into(), ctx.t("Otros", "Others").into(), others));
                    }
                    let max = values.iter().map(|v| v.2.len()).max().unwrap_or(1).max(1);
                    let (slots, streets) = scene_layout(
                        e,
                        &values.iter().map(|v| v.2.len()).collect::<Vec<_>>(),
                        max,
                    );
                    scene_lines.extend(streets);
                    for ((key, label, members), slot) in values.into_iter().zip(slots) {
                        let color = e.color.clone().or_else(|| {
                            (dim == Dimension::Project)
                                .then(|| members.first().and_then(|r| project_color(r)))
                                .flatten()
                        });
                        let g = b.group(
                            &format!("e{i}:{key}"),
                            &label,
                            None,
                            None,
                            None,
                            None,
                            color.clone(),
                        );
                        b.groups[g as usize].slot = Some(SceneSlot { color, ..slot });
                        for row in members {
                            taken.insert(row.id);
                            b.add(g, node(row.id, g, base_value(row), None));
                        }
                    }
                }
                // 3. The "rest" element takes everything left.
                if let Some((i, e)) = elements.iter().enumerate().find(|(_, e)| e.members.rest) {
                    let label = e
                        .label
                        .clone()
                        .unwrap_or_else(|| ctx.t("El resto", "Everything else").into());
                    let g = b.group(
                        &format!("e{i}"),
                        &label,
                        None,
                        None,
                        None,
                        None,
                        e.color.clone(),
                    );
                    b.groups[g as usize].slot = Some(SceneSlot {
                        shape: e.shape,
                        position: e.position,
                        size: e.size,
                        color: e.color.clone(),
                    });
                    for row in &rows {
                        if !taken.contains(&row.id) {
                            b.add(g, node(row.id, g, base_value(row), None));
                        }
                    }
                }
            }
            GraphArrange::Orbits { by } => {
                for row in &rows {
                    let (key, label) = dim_key(*by, row, row.updated_at, &ctx);
                    let color = (*by == Dimension::Project)
                        .then(|| project_color(row))
                        .flatten();
                    let g = b.group(&key, &label, None, None, None, None, color);
                    b.add(g, node(row.id, g, base_value(row), None));
                }
            }
        }

        // ---- fold big groups into bubbles within the drawn budget
        // Every node is drawn unless the graph exceeds the budget; then the largest per-group cap
        // that fits is used, so small groups stay complete and only the biggest fold.
        let mut limit = spec.group_limit() as usize;
        let drawn = |cap: usize| -> usize { b.members.iter().map(|m| m.len().min(cap)).sum() };
        if drawn(limit) > DRAWN_BUDGET {
            let (mut lo, mut hi) = (1usize, limit);
            while lo < hi {
                let mid = (lo + hi).div_ceil(2);
                if drawn(mid) <= DRAWN_BUDGET {
                    lo = mid
                } else {
                    hi = mid - 1
                }
            }
            limit = lo;
        }
        let mut nodes = Vec::new();
        let mut folded = 0u64;
        let pairs_kind = matches!(spec.arrange, GraphArrange::Pairs { .. });
        for (g, mut members) in b.groups.iter_mut().zip(b.members) {
            g.count = members.len() as u64;
            if !pairs_kind {
                members.sort_by(|a, b| b.value.total_cmp(&a.value).then(b.time.cmp(&a.time)));
                members.truncate(limit);
            }
            g.shown = u32::try_from(members.len()).unwrap_or(u32::MAX);
            folded += g.count - u64::from(g.shown);
            nodes.extend(members);
        }
        // Node colors chosen by `spec.color.by` (theme/category stay with the theme).
        if !matches!(spec.color, ColorBy::Theme | ColorBy::Category) {
            let by_id: HashMap<Id, &GraphRow> = rows.iter().map(|r| (r.id, r)).collect();
            for n in &mut nodes {
                let Some(row) = by_id.get(&n.memory_id) else {
                    continue;
                };
                n.color = Some(match spec.color {
                    ColorBy::Project => row
                        .project_id
                        .and_then(|p| ctx.projects.get(&p))
                        .map_or_else(|| "#94a3b8".to_owned(), |p| p.color.clone()),
                    ColorBy::SourceType => palette_for(row.source_type.as_str()),
                    ColorBy::Client => palette_for(row.source_client.as_deref().unwrap_or("?")),
                    ColorBy::Age => age_color(metrics.value(Metric::Age, row, &ctx)),
                    ColorBy::Theme | ColorBy::Category => continue,
                });
            }
        }
        if folded > 0 {
            notes.push(format!(
                "{folded} {}",
                ctx.t(
                    "nodos se agruparon en burbujas para que el gráfico se lea bien.",
                    "nodes were grouped into bubbles to keep the graph readable."
                )
            ));
        }

        let links = if matches!(spec.arrange, GraphArrange::Constellations { .. })
            || spec.edges == EdgeMode::Similar
        {
            let ids: Vec<Id> = nodes.iter().map(|n| n.memory_id).collect();
            store
                .graph_links(ids, LINKS_PER_NODE)
                .await
                .unwrap_or_default()
                .into_iter()
                .map(|l| ResolvedLink {
                    a: l.a,
                    b: l.b,
                    weight: l.weight,
                })
                .collect()
        } else {
            Vec::new()
        };

        Ok(ResolvedGraph {
            rows: axis(axes.0, &row_seen, ranges, &ctx),
            columns: if matches!(spec.arrange, GraphArrange::Compare { .. }) {
                ["left", "right"]
                    .iter()
                    .map(|k| AxisTick {
                        key: (*k).into(),
                        label: col_seen.get(*k).map_or_else(String::new, |v| v.0.clone()),
                    })
                    .collect()
            } else {
                axis(axes.1, &col_seen, ranges, &ctx)
            },
            spec,
            as_of: ctx.now,
            total_nodes,
            groups: b.groups,
            nodes,
            pairs,
            links,
            notes,
            lines: scene_lines,
        })
    }
}

/// Spacing between nodes inside a scene decoration (world units): small objects need dense
/// nodes to be recognizable.
const DECOR_PITCH: f64 = 0.7;

/// How many memories a decoration takes: its volume (area in 2D, length for lines) at
/// `DECOR_PITCH`, between 6 and 400.
fn decoration_nodes(e: &SceneElement, flat: bool) -> usize {
    let [w, h, d] = e.size.map(|v| v.abs().max(0.3));
    let amount = match e.shape {
        SceneShape::Line => (w * w + h * h + d * d).sqrt() / DECOR_PITCH,
        SceneShape::Disc | SceneShape::Ring => {
            let r = w.max(d) / 2.0;
            std::f64::consts::PI * r * r / (DECOR_PITCH * DECOR_PITCH)
        }
        _ if flat => w * h / (DECOR_PITCH * DECOR_PITCH),
        SceneShape::Sphere | SceneShape::Cloud => {
            std::f64::consts::PI / 6.0 * w * h * d / DECOR_PITCH.powi(3)
        }
        SceneShape::Cylinder => std::f64::consts::PI / 4.0 * w * d * h / DECOR_PITCH.powi(3),
        SceneShape::Cone => std::f64::consts::PI / 12.0 * w * d * h / DECOR_PITCH.powi(3),
        _ => w * h * d / DECOR_PITCH.powi(3),
    };
    (amount.round() as usize).clamp(6, 400)
}

/// Copies a scene generator may create; the smallest values merge into "Otros".
const SCENE_MAX_COPIES: usize = 60;

/// Places one copy of a generator's shape per value inside its area. Returns the slots (in the
/// same order as `counts`) and, for grids with `streets`, the street polylines.
fn scene_layout(
    e: &SceneElement,
    counts: &[usize],
    max: usize,
) -> (Vec<SceneSlot>, Vec<Vec<[f64; 3]>>) {
    let n = counts.len().max(1);
    let [cx, cy, cz] = e.position;
    let [w, h, d] = e.size;
    let grows_up = matches!(
        e.shape,
        SceneShape::Box | SceneShape::Cylinder | SceneShape::Cone
    );
    let scale = |count: usize| {
        if e.scale_by_count {
            0.18 + 0.82 * (count as f64 / max as f64)
        } else {
            1.0
        }
    };
    let mut slots = Vec::with_capacity(n);
    let mut streets = Vec::new();
    match e.layout {
        SceneLayout::Grid => {
            // Columns along x, rows along z (or y when the area has no depth: a flat board).
            let flat = d < 0.5;
            let depth = if flat { h } else { d };
            let cols = ((n as f64 * w / depth.max(1.0)).sqrt().ceil() as usize).clamp(1, n);
            let rows = n.div_ceil(cols);
            let (cell_w, cell_d) = (w / cols as f64, depth / rows as f64);
            let foot = (cell_w.min(cell_d)) * 0.72;
            for (k, &count) in counts.iter().enumerate() {
                let (col, row) = (k % cols, k / cols);
                let x = cx - w / 2.0 + (col as f64 + 0.5) * cell_w;
                let along = -depth / 2.0 + (row as f64 + 0.5) * cell_d;
                let s = scale(count);
                let (position, size) = if flat {
                    ([x, cy + along, cz], [foot * s.sqrt(), foot * s.sqrt(), 0.0])
                } else if grows_up {
                    let height = h.max(1.0) * s;
                    (
                        [x, cy - h / 2.0 + height / 2.0, cz + along],
                        [foot, height, foot],
                    )
                } else {
                    let f = foot * s.sqrt();
                    ([x, cy, cz + along], [f, f, f])
                };
                slots.push(SceneSlot {
                    shape: e.shape,
                    position,
                    size,
                    color: None,
                });
            }
            if e.streets {
                let ground = cy - h / 2.0;
                for c in 0..=cols {
                    let x = cx - w / 2.0 + c as f64 * cell_w;
                    streets.push(if flat {
                        vec![[x, cy - depth / 2.0, cz], [x, cy + depth / 2.0, cz]]
                    } else {
                        vec![[x, ground, cz - depth / 2.0], [x, ground, cz + depth / 2.0]]
                    });
                }
                for r in 0..=rows {
                    let along = -depth / 2.0 + r as f64 * cell_d;
                    streets.push(if flat {
                        vec![
                            [cx - w / 2.0, cy + along, cz],
                            [cx + w / 2.0, cy + along, cz],
                        ]
                    } else {
                        vec![
                            [cx - w / 2.0, ground, cz + along],
                            [cx + w / 2.0, ground, cz + along],
                        ]
                    });
                }
            }
        }
        SceneLayout::Row => {
            let cell = w / n as f64;
            for (k, &count) in counts.iter().enumerate() {
                let x = cx - w / 2.0 + (k as f64 + 0.5) * cell;
                let s = scale(count);
                let size = if grows_up {
                    [cell * 0.7, h.max(1.0) * s, d.max(cell * 0.7)]
                } else {
                    [cell * 0.7 * s.sqrt(); 3]
                };
                let y = if grows_up {
                    cy - h / 2.0 + size[1] / 2.0
                } else {
                    cy
                };
                slots.push(SceneSlot {
                    shape: e.shape,
                    position: [x, y, cz],
                    size,
                    color: None,
                });
            }
        }
        SceneLayout::Circle | SceneLayout::Rings => {
            let radius = w.min(d.max(h)) / 2.0 * 0.78;
            let foot = (std::f64::consts::TAU * radius / n as f64).min(radius * 0.6) * 0.7;
            for (k, &count) in counts.iter().enumerate() {
                let (r, angle) = if e.layout == SceneLayout::Rings {
                    let ring = ((k as f64).sqrt()).floor();
                    (
                        radius * (ring + 1.0) / ((n as f64).sqrt().ceil() + 1.0),
                        k as f64 * 2.399_963,
                    )
                } else {
                    (radius, std::f64::consts::TAU * k as f64 / n as f64)
                };
                let s = scale(count);
                let size = if grows_up {
                    [foot, h.max(1.0) * s, foot]
                } else {
                    [foot * s.sqrt(); 3]
                };
                let y = if grows_up {
                    cy - h / 2.0 + size[1] / 2.0
                } else {
                    cy
                };
                slots.push(SceneSlot {
                    shape: e.shape,
                    position: [cx + r * angle.cos(), y, cz + r * angle.sin()],
                    size,
                    color: None,
                });
            }
        }
    }
    (slots, streets)
}

fn node(memory_id: Id, group: u32, value: f64, time: Option<Timestamp>) -> ResolvedNode {
    ResolvedNode {
        memory_id,
        group,
        value,
        time,
        right: false,
        color: None,
    }
}

/// Qualitative palette for colors without a meaning of their own (file types, AI clients).
const PALETTE: [&str; 10] = [
    "#4e79a7", "#f28e2b", "#e15759", "#76b7b2", "#59a14f", "#edc948", "#b07aa1", "#ff9da7",
    "#9c755f", "#86bcb6",
];

/// Stable palette slot for a label (same file type or AI = same color in every graph).
fn palette_for(key: &str) -> String {
    let mut h: u32 = 0x811c_9dc5;
    for b in key.bytes() {
        h = (h ^ u32::from(b)).wrapping_mul(0x0100_0193);
    }
    PALETTE[(h as usize) % PALETTE.len()].to_owned()
}

/// Recent = bright accent blue, old = faded slate.
fn age_color(recency: f64) -> String {
    let (old, new) = ([0x4a_u8, 0x50, 0x5e], [0x79_u8, 0xa8, 0xff]);
    let t = recency.clamp(0.0, 1.0);
    let mix = |a: u8, b: u8| (f64::from(a) + (f64::from(b) - f64::from(a)) * t).round() as u8;
    format!(
        "#{:02x}{:02x}{:02x}",
        mix(old[0], new[0]),
        mix(old[1], new[1]),
        mix(old[2], new[2])
    )
}

/// Ring 0 = center (highest value).
fn ring_of(value: f64, rings: u8) -> u32 {
    let rings = u32::from(rings.max(1));
    let ring = ((1.0 - value.clamp(0.0, 1.0)) * f64::from(rings)).floor() as u32;
    ring.min(rings - 1)
}

fn ring_label(ring: u32, rings: u8, ctx: &Ctx) -> String {
    match ring {
        0 => ctx.t("Centro", "Center").to_owned(),
        r if r + 1 == u32::from(rings) => ctx.t("Borde", "Edge").to_owned(),
        r => format!("{} {}", ctx.t("Anillo", "Ring"), r + 1),
    }
}

fn preset_label(p: RangePreset, ctx: &Ctx) -> String {
    match p {
        RangePreset::Today => ctx.t("Hoy", "Today"),
        RangePreset::Yesterday => ctx.t("Ayer", "Yesterday"),
        RangePreset::ThisWeek => ctx.t("Esta semana", "This week"),
        RangePreset::LastWeek => ctx.t("Semana pasada", "Last week"),
        RangePreset::ThisMonth => ctx.t("Este mes", "This month"),
        RangePreset::LastMonth => ctx.t("Mes pasado", "Last month"),
        RangePreset::ThisYear => ctx.t("Este año", "This year"),
        RangePreset::Last7Days => ctx.t("Últimos 7 días", "Last 7 days"),
        RangePreset::Last30Days => ctx.t("Últimos 30 días", "Last 30 days"),
        RangePreset::Last90Days => ctx.t("Últimos 90 días", "Last 90 days"),
    }
    .to_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ctx(today: &str) -> Ctx {
        let today = NaiveDate::parse_from_str(today, "%Y-%m-%d").unwrap_or_default();
        Ctx {
            offset: FixedOffset::east_opt(-5 * 3600).unwrap_or_else(|| unreachable!()),
            today,
            now: now(),
            es: true,
            projects: HashMap::new(),
            clusters: HashMap::new(),
            cluster_labels: Vec::new(),
        }
    }

    #[test]
    fn this_week_is_monday_to_monday_in_local_time() {
        let c = ctx("2026-11-27"); // Friday
        let (a, b) = resolve_range(
            &TimeRange::Preset {
                preset: RangePreset::ThisWeek,
            },
            &c,
        )
        .unwrap_or_default();
        assert_eq!(
            a.map(|t| c.local_date(t)),
            NaiveDate::from_ymd_opt(2026, 11, 23)
        );
        assert_eq!(
            b.map(|t| c.local_date(t)),
            NaiveDate::from_ymd_opt(2026, 11, 30)
        );
        let (a, _) = resolve_range(
            &TimeRange::Preset {
                preset: RangePreset::LastMonth,
            },
            &c,
        )
        .unwrap_or_default();
        assert_eq!(
            a.map(|t| c.local_date(t)),
            NaiveDate::from_ymd_opt(2026, 10, 1)
        );
    }

    #[test]
    fn weekday_axis_is_monday_first_and_complete() {
        let c = ctx("2026-11-27");
        let ticks = axis(Some(Dimension::Weekday), &BTreeMap::new(), (None, None), &c);
        let labels: Vec<_> = ticks.iter().map(|t| t.label.as_str()).collect();
        assert_eq!(labels.first(), Some(&"Lunes"));
        assert_eq!(labels.len(), 7);
    }

    #[test]
    fn day_axis_fills_empty_days_of_the_range() {
        let c = ctx("2026-11-27");
        let range = resolve_range(
            &TimeRange::Preset {
                preset: RangePreset::ThisWeek,
            },
            &c,
        )
        .unwrap_or_default();
        let ticks = axis(Some(Dimension::Day), &BTreeMap::new(), range, &c);
        assert_eq!(ticks.len(), 7);
        assert_eq!(ticks[0].key, "2026-11-23");
        assert_eq!(ticks[6].key, "2026-11-29");
    }

    #[test]
    fn decorations_take_memories_by_their_volume() {
        let car = SceneElement {
            shape: SceneShape::Box,
            position: [0.0; 3],
            size: [4.0, 2.0, 2.0],
            label: None,
            color: None,
            members: SceneMembers::default(),
            each: None,
            layout: SceneLayout::Grid,
            scale_by_count: true,
            streets: false,
        };
        assert_eq!(decoration_nodes(&car, false), 47);
        let lamp = SceneElement {
            shape: SceneShape::Cylinder,
            size: [0.6, 8.0, 0.6],
            ..car.clone()
        };
        assert_eq!(
            decoration_nodes(&lamp, false),
            7,
            "thin posts still get a few nodes"
        );
    }

    #[test]
    fn rings_put_the_highest_values_in_the_center() {
        assert_eq!(ring_of(1.0, 4), 0);
        assert_eq!(ring_of(0.0, 4), 3);
        assert_eq!(ring_of(0.6, 4), 1);
    }
}
