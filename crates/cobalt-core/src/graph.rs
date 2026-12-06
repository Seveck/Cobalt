//! Custom graphs (contract v1.25.0, `docs/GRAPH_SPEC.md`).
//!
//! A [`GraphSpec`] is a small declarative recipe that any AI can write and Cobalt validates,
//! like a theme. It never contains code. It only says which memories enter, how they are
//! arranged, and how they look.
//!
//! There are two flows:
//! - **Temporary**: the in-app chat shows a spec to visualize an answer. It is never stored.
//! - **Saved**: when the user asks any AI for a new graph, the spec is stored as a
//!   [`SavedGraph`] ("Mis gráficos"). It is a living recipe: relative ranges and new memories are
//!   resolved every time it opens.
//!
//! The backend turns a spec into a [`ResolvedGraph`] (filtered nodes with their group, axis keys
//! and metric values). The UI only positions and draws them.

use std::collections::HashSet;

use serde::{Deserialize, Serialize};

use crate::Id;
use crate::enums::{MemoryCategory, SourceType};
use crate::error::{CobaltError, Result};
use crate::ids::Timestamp;

/// Current spec format version.
pub const GRAPH_SPEC_VERSION: u32 = 1;
/// Largest explicit `max_nodes_per_group`. Without one, every matching node is drawn unless the
/// graph exceeds the drawn budget (20,000, like the brain), and only then do the biggest groups
/// fold into bubbles (v1.25.1).
pub const DEFAULT_MAX_NODES_PER_GROUP: u32 = 20_000;

// ------------------------------------------------------------------------------ spec

/// A custom graph recipe (v1).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct GraphSpec {
    /// Always [`GRAPH_SPEC_VERSION`].
    pub version: u32,
    /// Slug `[a-z0-9-]`, 1–48 chars, unique among saved graphs.
    pub id: String,
    /// Shown in the picker and above the graph, 1–80 chars, in the user's language.
    pub title: String,
    /// One plain sentence about what the graph shows (≤ 300 chars).
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub view: GraphView,
    #[serde(default)]
    pub filter: GraphFilter,
    pub arrange: GraphArrange,
    #[serde(default)]
    pub size: SizeBy,
    #[serde(default)]
    pub color: ColorBy,
    #[serde(default)]
    pub labels: GraphLabels,
    #[serde(default)]
    pub dividers: GraphDividers,
    #[serde(default)]
    pub edges: EdgeMode,
    #[serde(default)]
    pub motion: GraphMotion,
    /// Nodes drawn one by one per group before the rest folds into a counted bubble
    /// (10–20,000). Omit it: all nodes are drawn, folding only beyond the drawn budget.
    #[serde(default)]
    pub max_nodes_per_group: Option<u32>,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum GraphView {
    #[default]
    #[serde(rename = "3d")]
    ThreeD,
    #[serde(rename = "2d")]
    TwoD,
}

/// Which memories enter. Every list is optional; empty = no restriction.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct GraphFilter {
    /// Project names (as the user calls them) or UUIDs; `"global"` = memories without project.
    #[serde(default)]
    pub projects: Vec<String>,
    #[serde(default)]
    pub categories: Vec<MemoryCategory>,
    #[serde(default)]
    pub source_types: Vec<SourceType>,
    /// AI clients that saved them (`claude-code`, `gemini-cli`, …).
    #[serde(default)]
    pub clients: Vec<String>,
    /// Memories created or updated inside this range.
    #[serde(default)]
    pub range: Option<TimeRange>,
    /// Only memories related to this text (semantic + keyword search).
    #[serde(default)]
    pub query: Option<String>,
    #[serde(default)]
    pub include_archived: bool,
}

/// A time range, relative (resolved at open time, so saved graphs stay current) or fixed.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum TimeRange {
    Preset {
        preset: RangePreset,
    },
    /// `YYYY-MM-DD` or RFC 3339; `since` inclusive, `until` exclusive.
    Between {
        #[serde(default)]
        since: Option<String>,
        #[serde(default)]
        until: Option<String>,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RangePreset {
    Today,
    Yesterday,
    ThisWeek,
    LastWeek,
    ThisMonth,
    LastMonth,
    ThisYear,
    // `rename_all = "snake_case"` would give `last7_days`; the contract is `last_7_days`.
    #[serde(rename = "last_7_days")]
    Last7Days,
    #[serde(rename = "last_30_days")]
    Last30Days,
    #[serde(rename = "last_90_days")]
    Last90Days,
}

/// A field nodes can be grouped by.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Dimension {
    Project,
    Category,
    SourceType,
    Client,
    /// Top-level folder inside the project.
    Folder,
    Day,
    /// Monday … Sunday.
    Weekday,
    Week,
    Month,
    Year,
    /// Semantic cluster of the memory's real embedding (k-means, v1.34.0).
    Cluster,
}

impl Dimension {
    pub fn is_time(self) -> bool {
        matches!(
            self,
            Self::Day | Self::Weekday | Self::Week | Self::Month | Self::Year
        )
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TimeUnit {
    Day,
    Week,
    Month,
}

/// How nodes sit inside one cell or group.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CellLayout {
    #[default]
    Pile,
    Ring,
    Sphere,
    Scatter,
}

/// Metric used by rings and by size.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Metric {
    /// How long ago it was created or last updated.
    Age,
    /// How much the AIs read and reuse it.
    Usage,
    Relevance,
    Tokens,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ShapeForm {
    Sphere,
    Spiral,
    Disc,
    Ring,
    Helix,
    Cloud,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PairKind {
    Conflicts,
    Duplicates,
    Both,
}

/// What the graph is centered on in a `focus` arrangement.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct FocusCenter {
    #[serde(default)]
    pub memory_id: Option<Id>,
    #[serde(default)]
    pub query: Option<String>,
}

/// Where each node goes. One variant per kind of graph.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum GraphArrange {
    /// Rows × columns by any two fields (e.g. projects × weekdays). Either may be omitted.
    Grid {
        #[serde(default)]
        rows: Option<Dimension>,
        #[serde(default)]
        columns: Option<Dimension>,
        #[serde(default)]
        within: CellLayout,
    },
    /// Along a time axis, optionally in parallel lanes (one per project, category…).
    Timeline {
        by: TimeUnit,
        #[serde(default)]
        lanes: Option<Dimension>,
    },
    /// Everything related to one memory or topic: closest in the center, then rings.
    Focus { center: FocusCenter, rings: u8 },
    /// Concentric rings by a metric (age: recent in the center; usage: most used in the center).
    Rings { by: Metric, rings: u8 },
    /// Project → folders → files → chunks.
    Tree,
    /// Two periods side by side, optionally split by a field.
    Compare {
        left: TimeRange,
        right: TimeRange,
        #[serde(default)]
        by: Option<Dimension>,
    },
    /// Contradictions and/or duplicates, each pair facing each other.
    Pairs { show: PairKind },
    /// All selected nodes in an ambient form, optionally clustered by a field.
    Shape {
        form: ShapeForm,
        #[serde(default)]
        group_by: Option<Dimension>,
    },
    /// Solar system: one "planet" per group with its nodes orbiting.
    Orbits { by: Dimension },
    /// Clusters of related nodes joined by faint lines.
    Constellations {
        #[serde(default)]
        group_by: Option<Dimension>,
    },
    /// Free scene (v1.28.0): the AI composes any picture (a city, a tree, a map…) from shapes
    /// filled with memories, plus free lines. Still data only.
    Scene {
        elements: Vec<SceneElement>,
        #[serde(default)]
        lines: Vec<SceneLine>,
    },
}

/// Solid or outline that gets filled with the element's memories (v1.28.0).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SceneShape {
    /// A building / block (`size` = width, height, depth).
    Box,
    Cylinder,
    Sphere,
    /// Flat disc (`size.x` = diameter).
    Disc,
    Ring,
    /// Nodes along a segment from `position` to `position + size`.
    Line,
    Spiral,
    Helix,
    Cloud,
    /// Pyramid / cone (trees, mountains).
    Cone,
}

/// How an `each` generator lays out one copy per value inside its area (v1.28.0).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SceneLayout {
    /// City blocks: rows and columns with gaps (streets).
    #[default]
    Grid,
    Row,
    Circle,
    /// Concentric rings, biggest in the center.
    Rings,
}

/// Which memories fill an element (v1.28.0). Exactly one of the three.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SceneMembers {
    /// Memories whose `dimension` equals `value` (key or label, case-insensitive).
    #[serde(default)]
    pub dimension: Option<Dimension>,
    #[serde(default)]
    pub value: Option<String>,
    /// Every memory not taken by another element.
    #[serde(default)]
    pub rest: bool,
}

/// One shape of a scene (v1.28.0). With `each`, it is a generator: one copy per value of
/// that field (e.g. one building per folder), laid out inside the area `position`/`size`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SceneElement {
    pub shape: SceneShape,
    /// Center (world units, the scene spans about −100…100).
    pub position: [f64; 3],
    /// Width, height, depth (for `each`: the whole area).
    pub size: [f64; 3],
    #[serde(default)]
    pub label: Option<String>,
    /// `#rrggbb` for this element's nodes (else `spec.color`).
    #[serde(default)]
    pub color: Option<String>,
    #[serde(default)]
    pub members: SceneMembers,
    /// Generator: one copy of `shape` per value of this field.
    #[serde(default)]
    pub each: Option<Dimension>,
    #[serde(default)]
    pub layout: SceneLayout,
    /// Generator: copies grow with their memory count (boxes/cylinders/cones in height,
    /// others in size). Default true.
    #[serde(default = "yes")]
    pub scale_by_count: bool,
    /// Generator + grid: draw the gaps between blocks as streets.
    #[serde(default)]
    pub streets: bool,
}

/// A free line of a scene (roads, rivers, axes, outlines) (v1.28.0).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SceneLine {
    /// 2–64 points, drawn as a polyline.
    pub points: Vec<[f64; 3]>,
    #[serde(default)]
    pub label: Option<String>,
}

/// Geometry of one resolved scene group: the shape the UI fills with its nodes (v1.28.0).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SceneSlot {
    pub shape: SceneShape,
    pub position: [f64; 3],
    pub size: [f64; 3],
    #[serde(default)]
    pub color: Option<String>,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "by", rename_all = "snake_case")]
pub enum SizeBy {
    #[default]
    Fixed,
    Usage,
    Tokens,
    Recency,
    Relevance,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "by", rename_all = "snake_case")]
pub enum ColorBy {
    /// The active theme's node colors.
    #[default]
    Theme,
    Category,
    Project,
    SourceType,
    Client,
    Age,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct GraphLabels {
    /// Group, row and column names.
    #[serde(default = "yes")]
    pub groups: bool,
    /// Axis titles and time ticks.
    #[serde(default = "yes")]
    pub axes: bool,
    /// Node count per group.
    #[serde(default = "yes")]
    pub counts: bool,
}

fn yes() -> bool {
    true
}

impl Default for GraphLabels {
    fn default() -> Self {
        Self {
            groups: true,
            axes: true,
            counts: true,
        }
    }
}

/// Separator lines between groups (e.g. one line between projects).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct GraphDividers {
    #[serde(default)]
    pub rows: bool,
    #[serde(default)]
    pub columns: bool,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EdgeMode {
    #[default]
    None,
    /// The real links between memories (same as "Mostrar conexiones").
    Real,
    /// Faint lines between semantically close memories.
    Similar,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum GraphMotion {
    Still,
    /// Gentle rotation (the brain's ambient rotation). Default.
    #[default]
    SlowSpin,
    /// Nodes float slightly in place.
    Drift,
}

// ------------------------------------------------------------------------------ saved graphs

/// A graph the user asked an AI to create ("Mis gráficos", schema v8).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SavedGraph {
    pub spec: GraphSpec,
    /// AI that created it (`claude-code`, `cobalt-assistant`, …).
    pub created_by: String,
    pub created_at: Timestamp,
    pub updated_at: Timestamp,
}

// ------------------------------------------------------------------------------ resolution

/// A spec resolved against the current memory (`resolve_graph`): what to draw, not where.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ResolvedGraph {
    pub spec: GraphSpec,
    /// When it was resolved; relative ranges are anchored here (user's local time zone).
    pub as_of: Timestamp,
    /// Matching memories before grouping (bubbles included).
    pub total_nodes: u64,
    /// Ordered axis values for `grid`/`timeline`/`compare` (empty otherwise).
    #[serde(default)]
    pub rows: Vec<AxisTick>,
    #[serde(default)]
    pub columns: Vec<AxisTick>,
    pub groups: Vec<ResolvedGroup>,
    pub nodes: Vec<ResolvedNode>,
    /// `pairs` arrangement: the facing pairs.
    #[serde(default)]
    pub pairs: Vec<ResolvedPair>,
    /// `edges: similar` / `constellations`: faint links between drawn nodes.
    #[serde(default)]
    pub links: Vec<ResolvedLink>,
    /// Plain-language notes for the user (e.g. "12 PDF nodes grouped into bubbles").
    #[serde(default)]
    pub notes: Vec<String>,
    /// `scene`: polylines to draw (the AI's lines plus generated streets) (v1.28.0).
    #[serde(default)]
    pub lines: Vec<Vec<[f64; 3]>>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AxisTick {
    /// Stable key (`2026-11-24`, a project UUID, `decision`…).
    pub key: String,
    /// Display label in the user's language.
    pub label: String,
}

/// One cell, lane, ring, planet or cluster.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ResolvedGroup {
    /// Index into `ResolvedGraph.groups` used by nodes.
    pub index: u32,
    pub label: String,
    /// Keys into `rows` / `columns` when the arrangement has axes.
    #[serde(default)]
    pub row: Option<String>,
    #[serde(default)]
    pub column: Option<String>,
    /// Ring number (0 = center) for `focus` / `rings`; tree depth for `tree`.
    #[serde(default)]
    pub level: Option<u32>,
    /// Parent group for `tree`.
    #[serde(default)]
    pub parent: Option<u32>,
    /// Theme-independent color hint for `color: project` etc. (`#rrggbb`), when known.
    #[serde(default)]
    pub color: Option<String>,
    /// All matching memories in this group.
    pub count: u64,
    /// Of those, drawn one by one; `count - shown` fold into the group's bubble.
    pub shown: u32,
    /// `scene`: the shape this group fills (v1.28.0).
    #[serde(default)]
    pub slot: Option<SceneSlot>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ResolvedNode {
    pub memory_id: Id,
    pub group: u32,
    /// Metric normalized to `0.0..=1.0` (ring position, timeline position, size).
    pub value: f64,
    /// Exact time for `timeline` / `compare` (created or updated).
    #[serde(default)]
    pub time: Option<Timestamp>,
    /// `compare`: `false` = left period, `true` = right period.
    #[serde(default)]
    pub right: bool,
    /// `#rrggbb` when `spec.color.by` is project, source_type, client or age (v1.26.1);
    /// `None` = the theme decides (theme / category).
    #[serde(default)]
    pub color: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ResolvedPair {
    pub a: Id,
    pub b: Id,
    /// `conflicts` or `duplicates`.
    pub kind: PairKind,
    pub score: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ResolvedLink {
    pub a: Id,
    pub b: Id,
    pub weight: f64,
}

// ------------------------------------------------------------------------------ store rows

/// Store query behind `resolve_graph` (`GraphRepository::graph_rows`): the active, readable
/// (non-encrypted) memories of one branch matching the filter. Empty lists = no restriction.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct GraphRowQuery {
    /// `None` = active branch.
    pub branch_id: Option<Id>,
    /// Restrict to these projects…
    pub project_ids: Vec<Id>,
    /// …and/or memories without a project. Ignored when `project_ids` is empty and this is
    /// `false` (= no project restriction).
    pub include_global: bool,
    pub categories: Vec<MemoryCategory>,
    pub source_types: Vec<SourceType>,
    pub clients: Vec<String>,
    /// Activity range: `created_at` or `updated_at` in `[since, until)`.
    pub since: Option<Timestamp>,
    pub until: Option<Timestamp>,
    /// Restrict to these memories (e.g. the hits of `filter.query`).
    pub memory_ids: Option<Vec<Id>>,
    /// Also `archived` (never `superseded`).
    pub include_archived: bool,
    /// Hard cap, newest activity first (the resolver passes ≤ 50,000).
    pub limit: u32,
}

/// One memory as the graph resolver needs it: no content, only what positions and colors it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct GraphRow {
    pub id: Id,
    pub project_id: Option<Id>,
    pub source_doc_id: Option<Id>,
    /// Path of the source document, when the memory comes from a file.
    pub file_path: Option<String>,
    pub category: MemoryCategory,
    pub source_type: SourceType,
    pub source_client: Option<String>,
    pub status: crate::enums::MemoryStatus,
    pub created_at: Timestamp,
    pub updated_at: Timestamp,
    pub hit_count: i64,
    pub reuse_count: i64,
    pub relevance_score: f64,
    pub chunk_tokens: i64,
}

/// A semantic link between two memories of a set (`GraphRepository::graph_links`).
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct GraphLink {
    pub a: Id,
    pub b: Id,
    pub weight: f64,
}

/// One memory placed by its real embedding (`GraphRepository::vector_map`, v1.32.0).
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct VectorPoint {
    pub memory_id: Id,
    /// PCA coordinates scaled into the radius-100 sphere used by the 3D canvas.
    pub position: [f32; 3],
}

/// The "Espacio vectorial" view (v1.32.0): every active, non-encrypted memory of the branch
/// placed by the first three principal components of its real embedding vector.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct VectorMap {
    pub points: Vec<VectorPoint>,
    /// Share of the total variance the three axes keep (0..=1), shown to the user.
    pub explained_variance: f32,
    /// Embedding dimensions before the projection.
    pub dimensions: u32,
}

/// One semantic cluster (v1.34.0): memories whose real embeddings sit close together.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SemanticCluster {
    /// 0-based; clusters are sorted by size, biggest first.
    pub index: u32,
    pub size: u32,
    /// Up to 3 words that best tell this cluster apart from the others (user's content).
    pub terms: Vec<String>,
}

/// Memory → cluster assignment of the active, non-encrypted memories with an embedding.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ClusterMember {
    pub memory_id: Id,
    pub cluster: u32,
}

/// Result of `GraphRepository::semantic_clusters` (backend only, not sent over IPC).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct SemanticClusters {
    pub clusters: Vec<SemanticCluster>,
    pub members: Vec<ClusterMember>,
}

// ------------------------------------------------------------------------------ validation

const MAX_LIST: usize = 50;
const MAX_QUERY_CHARS: usize = 500;

fn valid_date(s: &str) -> bool {
    chrono::NaiveDate::parse_from_str(s, "%Y-%m-%d").is_ok()
        || chrono::DateTime::parse_from_rfc3339(s).is_ok()
}

fn check_range(range: &TimeRange, field: &str, errors: &mut Vec<String>) {
    if let TimeRange::Between { since, until } = range {
        if since.is_none() && until.is_none() {
            errors.push(format!("{field}: give a preset, or since and/or until"));
        }
        for (name, value) in [("since", since), ("until", until)] {
            if let Some(v) = value
                && !valid_date(v)
            {
                errors.push(format!(
                    "{field}.{name}: \"{v}\" is not a date (YYYY-MM-DD)"
                ));
            }
        }
        if let (Some(a), Some(b)) = (since, until)
            && valid_date(a)
            && valid_date(b)
            && a >= b
        {
            errors.push(format!("{field}: since must be before until"));
        }
    }
}

fn check_text(value: &str, field: &str, max: usize, errors: &mut Vec<String>) {
    let n = value.trim().chars().count();
    if n == 0 || n > max {
        errors.push(format!("{field} must have 1–{max} characters"));
    }
}

impl GraphSpec {
    /// Checks the whole spec and reports every problem at once, in plain sentences an AI can
    /// fix in one retry.
    pub fn validate(&self) -> Result<()> {
        let mut errors = Vec::new();
        if self.version != GRAPH_SPEC_VERSION {
            errors.push(format!("version must be {GRAPH_SPEC_VERSION}"));
        }
        let id_ok = (1..=48).contains(&self.id.len())
            && self
                .id
                .chars()
                .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-');
        if !id_ok {
            errors.push("id must be 1–48 characters: a-z, 0-9 and '-'".into());
        }
        check_text(&self.title, "title", 80, &mut errors);
        if let Some(d) = &self.description {
            check_text(d, "description", 300, &mut errors);
        }

        let f = &self.filter;
        for (name, len) in [
            ("filter.projects", f.projects.len()),
            ("filter.categories", f.categories.len()),
            ("filter.source_types", f.source_types.len()),
            ("filter.clients", f.clients.len()),
        ] {
            if len > MAX_LIST {
                errors.push(format!("{name} has more than {MAX_LIST} entries"));
            }
        }
        if let Some(q) = &f.query {
            check_text(q, "filter.query", MAX_QUERY_CHARS, &mut errors);
        }
        if let Some(r) = &f.range {
            check_range(r, "filter.range", &mut errors);
        }

        match &self.arrange {
            GraphArrange::Grid { rows, columns, .. } => {
                if rows.is_none() && columns.is_none() {
                    errors.push("grid needs rows, columns or both".into());
                }
                if rows.is_some() && rows == columns {
                    errors.push("grid rows and columns must be different fields".into());
                }
            }
            GraphArrange::Timeline { lanes, .. } => {
                if lanes.is_some_and(Dimension::is_time) {
                    errors.push(
                        "timeline lanes must be a non-time field (project, category…)".into(),
                    );
                }
            }
            GraphArrange::Focus { center, rings } => {
                match (&center.memory_id, &center.query) {
                    (None, None) => errors.push("focus.center needs memory_id or query".into()),
                    (Some(_), Some(_)) => {
                        errors.push("focus.center takes memory_id or query, not both".into())
                    }
                    (None, Some(q)) => {
                        check_text(q, "focus.center.query", MAX_QUERY_CHARS, &mut errors)
                    }
                    _ => {}
                }
                if !(2..=8).contains(rings) {
                    errors.push("focus.rings must be 2–8".into());
                }
            }
            GraphArrange::Rings { rings, .. } => {
                if !(2..=8).contains(rings) {
                    errors.push("rings.rings must be 2–8".into());
                }
            }
            GraphArrange::Compare { left, right, by } => {
                check_range(left, "compare.left", &mut errors);
                check_range(right, "compare.right", &mut errors);
                if left == right {
                    errors.push("compare needs two different periods".into());
                }
                if by.is_some_and(Dimension::is_time) {
                    errors.push("compare.by must be a non-time field".into());
                }
            }
            GraphArrange::Orbits { by } => {
                if by.is_time() {
                    errors.push("orbits.by must be a non-time field (project, category…)".into());
                }
            }
            GraphArrange::Scene { elements, lines } => {
                if elements.is_empty() || elements.len() > 200 {
                    errors.push("scene needs 1–200 elements".into());
                }
                if lines.len() > 300 {
                    errors.push("scene has more than 300 lines".into());
                }
                let in_world = |v: &[f64; 3]| v.iter().all(|c| c.is_finite() && c.abs() <= 150.0);
                let valid_size =
                    |v: &[f64; 3]| v.iter().all(|c| c.is_finite() && (0.0..=300.0).contains(c));
                let mut rest = 0;
                for (i, e) in elements.iter().enumerate() {
                    let at = format!("scene.elements[{i}]");
                    if !in_world(&e.position) {
                        errors.push(format!("{at}.position must be within −150…150"));
                    }
                    if !valid_size(&e.size) || e.size.iter().all(|c| *c < 0.5) {
                        errors.push(format!("{at}.size must be 0.5–300 on at least one axis"));
                    }
                    if let Some(c) = &e.color
                        && !(c.len() == 7
                            && c.starts_with('#')
                            && c[1..].chars().all(|h| h.is_ascii_hexdigit()))
                    {
                        errors.push(format!("{at}.color must be #rrggbb"));
                    }
                    if let Some(l) = &e.label {
                        check_text(l, &format!("{at}.label"), 60, &mut errors);
                    }
                    let m = &e.members;
                    let picked = usize::from(m.rest)
                        + usize::from(m.dimension.is_some())
                        + usize::from(e.each.is_some());
                    if m.rest {
                        rest += 1;
                    }
                    if m.dimension.is_some() != m.value.is_some() {
                        errors.push(format!("{at}.members needs both dimension and value"));
                    }
                    if picked > 1 {
                        errors.push(format!(
                            "{at}: use members.rest, members.dimension/value or each, not several"
                        ));
                    }
                }
                if rest > 1 {
                    errors.push("only one scene element can take members.rest".into());
                }
                for (i, l) in lines.iter().enumerate() {
                    if !(2..=64).contains(&l.points.len()) || !l.points.iter().all(in_world) {
                        errors.push(format!(
                            "scene.lines[{i}] needs 2–64 points within −150…150"
                        ));
                    }
                }
            }
            GraphArrange::Tree
            | GraphArrange::Pairs { .. }
            | GraphArrange::Shape { .. }
            | GraphArrange::Constellations { .. } => {}
        }

        if let Some(n) = self.max_nodes_per_group
            && !(10..=DEFAULT_MAX_NODES_PER_GROUP).contains(&n)
        {
            errors.push("max_nodes_per_group must be 10–20000".into());
        }
        if errors.is_empty() {
            Ok(())
        } else {
            let unique: Vec<_> = {
                let mut seen = HashSet::new();
                errors
                    .into_iter()
                    .filter(|e| seen.insert(e.clone()))
                    .collect()
            };
            Err(CobaltError::InvalidInput(format!(
                "invalid graph: {}",
                unique.join("; ")
            )))
        }
    }

    /// The spec with defaults made explicit: 2D graphs never spin.
    pub fn normalized(mut self) -> Self {
        if self.view == GraphView::TwoD && self.motion == GraphMotion::SlowSpin {
            self.motion = GraphMotion::Still;
        }
        self.title = self.title.trim().to_owned();
        self
    }

    /// Nodes drawn one by one per group.
    pub fn group_limit(&self) -> u32 {
        self.max_nodes_per_group
            .unwrap_or(DEFAULT_MAX_NODES_PER_GROUP)
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
pub(crate) mod tests {
    use super::*;

    /// Every spec the UI graph editor can produce passes validation. The specs come from
    /// `src/components/canvas3d/custom/specEdit.selfcheck.ts <dump.json>`; without
    /// `COBALT_SPEC_CHECK` this test has nothing to check.
    #[test]
    fn editor_specs_are_valid() {
        let Some(path) = std::env::var_os("COBALT_SPEC_CHECK") else {
            return;
        };
        let specs: Vec<GraphSpec> =
            serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
        assert!(!specs.is_empty());
        for spec in specs {
            let json = serde_json::to_string(&spec).unwrap();
            spec.validate().unwrap_or_else(|e| panic!("{e}: {json}"));
        }
    }

    #[test]
    fn range_presets_match_the_contract_names() {
        for (name, preset) in [
            ("last_7_days", RangePreset::Last7Days),
            ("last_30_days", RangePreset::Last30Days),
            ("last_90_days", RangePreset::Last90Days),
            ("this_week", RangePreset::ThisWeek),
        ] {
            let json = serde_json::json!({ "preset": name });
            let range: TimeRange = serde_json::from_value(json).unwrap();
            assert!(
                matches!(range, TimeRange::Preset { preset: p } if p == preset),
                "{name}"
            );
            assert_eq!(serde_json::to_value(preset).unwrap(), name);
        }
    }

    /// The user's reference example: each project's nodes per weekday, one line between projects.
    pub(crate) fn projects_by_weekday() -> serde_json::Value {
        serde_json::json!({
            "version": 1,
            "id": "proyectos-esta-semana",
            "title": "Proyectos de esta semana",
            "filter": { "range": { "preset": "this_week" } },
            "arrange": { "kind": "grid", "rows": "project", "columns": "weekday" },
            "dividers": { "rows": true },
            "color": { "by": "project" },
            "view": "2d"
        })
    }

    #[test]
    fn the_reference_example_is_valid() {
        let spec: GraphSpec = serde_json::from_value(projects_by_weekday()).unwrap();
        spec.validate().unwrap();
        assert_eq!(spec.normalized().motion, GraphMotion::Still);
    }

    #[test]
    fn every_kind_parses_and_validates() {
        let arranges = [
            serde_json::json!({"kind":"timeline","by":"week","lanes":"category"}),
            serde_json::json!({"kind":"focus","center":{"query":"facturación"},"rings":4}),
            serde_json::json!({"kind":"rings","by":"age","rings":5}),
            serde_json::json!({"kind":"tree"}),
            serde_json::json!({"kind":"compare","left":{"preset":"last_month"},"right":{"preset":"this_month"},"by":"project"}),
            serde_json::json!({"kind":"pairs","show":"both"}),
            serde_json::json!({"kind":"shape","form":"helix","group_by":"project"}),
            serde_json::json!({"kind":"orbits","by":"project"}),
            serde_json::json!({"kind":"constellations"}),
        ];
        for arrange in arranges {
            let mut v = projects_by_weekday();
            v["arrange"] = arrange.clone();
            let spec: GraphSpec =
                serde_json::from_value(v).unwrap_or_else(|e| panic!("{arrange}: {e}"));
            spec.validate().unwrap_or_else(|e| panic!("{arrange}: {e}"));
        }
    }

    #[test]
    fn reports_every_problem_in_plain_words() {
        let mut v = projects_by_weekday();
        v["id"] = "Mis Proyectos".into();
        v["arrange"] = serde_json::json!({"kind":"grid","rows":"day","columns":"day"});
        v["filter"]["range"] = serde_json::json!({"since":"2026-12-01","until":"2026-11-01"});
        let err = serde_json::from_value::<GraphSpec>(v)
            .unwrap()
            .validate()
            .unwrap_err()
            .to_string();
        assert!(err.contains("id must be"), "{err}");
        assert!(err.contains("different fields"), "{err}");
        assert!(err.contains("since must be before until"), "{err}");
    }

    #[test]
    fn unknown_fields_and_code_are_rejected() {
        let mut v = projects_by_weekday();
        v["shader"] = "void main(){}".into();
        assert!(serde_json::from_value::<GraphSpec>(v).is_err());
        let mut v = projects_by_weekday();
        v["arrange"] = serde_json::json!({"kind":"script","code":"alert(1)"});
        assert!(serde_json::from_value::<GraphSpec>(v).is_err());
        let mut v = projects_by_weekday();
        v["arrange"]["shader"] = "x".into();
        assert!(serde_json::from_value::<GraphSpec>(v).is_err());
        let mut v = projects_by_weekday();
        v["filter"]["url"] = "https://example.com".into();
        assert!(serde_json::from_value::<GraphSpec>(v).is_err());
    }
}
