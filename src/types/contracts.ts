/**
 * Cobalt frozen contracts — exact TypeScript mirror of `crates/cobalt-core`.
 *
 * Any change here must be made together with the Rust source and `docs/CONTRACTS.md` (CONTRACT_VERSION below).
 *
 * Wire conventions:
 *  - Field names are snake_case (serde default). Frontend-only types (layouts) use camelCase.
 *  - Ids are UUID strings, timestamps RFC 3339 strings, blobs base64 strings.
 *  - Rust `Option<T>` => `T | null` (always present in payloads coming from Rust).
 *    In argument payloads sent to Rust, `null` and omission are equivalent unless the field
 *    is a patch field typed `PatchField<T>` (omitted = unchanged, null = clear).
 *  - i64/u64 counters are JS numbers (safe below 2^53).
 */

export const CONTRACT_VERSION = "1.53.0";
export const SCHEMA_VERSION = 11;

export type Uuid = string;
export type IsoDateTime = string;
export type Base64 = string;
/** Patch semantics: omitted = unchanged, `null` = clear, value = set. */
export type PatchField<T> = T | null | undefined;

// ============================================================================ enums

export const SOURCE_TYPES = [
  "md", "sql", "bash", "rs", "ts", "js", "py", "java", "json", "yaml", "toml",
  "html", "css", "dockerfile", "pdf", "image", "note", "other",
] as const;
export type SourceType = (typeof SOURCE_TYPES)[number];

export const MEMORY_CATEGORIES = ["preference", "decision", "code", "doc", "note", "ocr"] as const;
export type MemoryCategory = (typeof MEMORY_CATEGORIES)[number];

export const MEMORY_STATUSES = ["active", "superseded", "archived"] as const;
export type MemoryStatus = (typeof MEMORY_STATUSES)[number];

export type EdgeType = "semantic" | "supersedes" | "same_project";

export const TELEMETRY_OPERATIONS = [
  "read", "write", "update", "reuse", "handoff", "blocked_firewall",
] as const;
export type TelemetryOperation = (typeof TELEMETRY_OPERATIONS)[number];

export const HARDWARE_TIERS = ["eco", "balanced", "ultra"] as const;
export type HardwareTier = (typeof HARDWARE_TIERS)[number];

export const ENGINE_KINDS = [
  "sqlite_vec", "usearch", "qdrant_sidecar", "lance_db", "qdrant_remote", "chroma_db",
] as const;
export type EngineKind = (typeof ENGINE_KINDS)[number];

export type EmbeddingProvider = "fastembed" | "ollama";
export type Quantization = "int8" | "fp16" | "fp32";
export type Pooling = "mean" | "cls";
export type TokenEncoding = "cl100k_base" | "o200k_base";

export const LANGUAGES = ["es", "en"] as const;
export type Language = (typeof LANGUAGES)[number];

export type FileAvailability = "available" | "modified" | "snippet_only" | "missing";

export const LAYOUT_TYPES = [
  "galaxy", "brain", "neural_net", "knowledge_tree", "project_clusters", "project_islands", "custom_mesh",
  "vector_space",
] as const;
/** Retired in v1.32.0: still parsed (old themes), drawn as `galaxy`. */
export const RETIRED_LAYOUT_TYPES: readonly LayoutType[] = ["knowledge_tree", "project_clusters"];
export type LayoutType = (typeof LAYOUT_TYPES)[number];

export type WriteAction = "inserted" | "updated_existing" | "superseded" | "duplicate";

/** Local OCR implementation (v1.8.0). */
export type OcrEngineKind = "ocrs" | "paddle_ocr";

export const AI_CLIENTS = [
  "claude_desktop", "claude_code", "cursor", "windsurf", "cline", "gemini_cli", "codex_cli", "antigravity",
] as const;
export type AiClient = (typeof AI_CLIENTS)[number];

export type GpuDeviceType = "discrete_gpu" | "integrated_gpu" | "virtual_gpu" | "cpu" | "other";
export type GpuBackend = "vulkan" | "metal" | "dx12" | "gl" | "browser_webgpu" | "other";

export type DownloadPhase =
  | "queued" | "downloading" | "verifying" | "extracting" | "retrying" | "completed"
  | "failed" | "cancelled";

export type EngineState =
  | "not_installed" | "downloading" | "installed" | "running" | "stopped" | "error";

export type EngineSwapPhase =
  | "queueing_writes" | "staging" | "reindexing" | "verifying" | "swapping" | "draining"
  | "completed" | "rolling_back" | "rolled_back" | "failed";

export type CheckStatus = "ok" | "warning" | "error" | "skipped";
export type ThemeCompatibility = "compatible" | "degraded" | "incompatible";

export type PastLifeSource =
  | "chatgpt_export" | "claude_export" | "cursor_rules" | "claude_md" | "markdown_folder";

export type MemoryChangeKind =
  | "created" | "updated" | "superseded" | "archived" | "deleted" | "restored";

export type DuplicateKind = "duplicate" | "conflict";
export type SemanticEdgesMode = "always" | "hover_only" | "never";
export type ClusterSizeMetric = "vectors" | "tokens";
export type NodeShape = "sphere" | "icosahedron" | "octahedron" | "box" | "point" | "mesh";
export type ConfigFormat = "json" | "toml";
export type McpTransport = "stdio" | "streamable_http" | "sse";
export type CliActivityKind =
  | "session_start" | "file_edit" | "command" | "turn_end" | "session_end" | "git_commit";
export type CaptureIntegration = "global_instructions" | "session_hooks" | "git_hooks";

export type ErrorKind =
  | "not_found" | "invalid_input" | "conflict" | "read_only" | "firewall_blocked"
  | "vault_locked" | "crypto" | "storage" | "engine" | "embedding" | "download"
  | "integrity" | "sandbox" | "daemon" | "io" | "serialization" | "cancelled"
  | "unsupported" | "internal" | "permission_denied" | "timeout"
  | "provider_unauthorized" | "provider_not_found" | "provider_rate_limited" | "provider_unavailable";

/** Shape of every rejected `invoke()` promise. */
export interface ErrorPayload {
  kind: ErrorKind;
  message: string;
}

/** Fixed id of the `main` memory branch (identical on every installation). */
export const MAIN_BRANCH_ID: Uuid = "00000000-0000-7000-8000-000000000001";
export const MAIN_BRANCH_NAME = "main";
export const BUILTIN_THEME_ID = "cobalt-minimal";

/** Themes bundled with Cobalt (THEME_SPEC v1.2); always installed, not uninstallable. */
export const BUILTIN_THEME_IDS = ["cobalt-minimal", "grafito", "porcelana", "abisal", "niebla"] as const;

// ============================================================================ entities

export interface Project {
  id: Uuid;
  name: string;
  root_path: string | null;
  color_hex: string;
  is_archived: boolean;
  created_at: IsoDateTime;
  updated_at: IsoDateTime;
}

export interface NewProject {
  name: string;
  root_path: string | null;
  color_hex: string | null;
}

export interface ProjectPatch {
  name?: string | null;
  root_path?: PatchField<string>;
  color_hex?: string | null;
  is_archived?: boolean | null;
}

export interface ProjectStats {
  project: Project;
  vector_count: number;
  total_tokens: number;
  reusable_count: number;
}

export interface Branch {
  id: Uuid;
  name: string;
  parent_branch_id: Uuid | null;
  created_at: IsoDateTime;
  is_active: boolean;
}

export interface NewBranch {
  name: string;
  parent_branch_id: Uuid | null;
}

export interface BranchMergeReport {
  source_branch_id: Uuid;
  target_branch_id: Uuid;
  merged: number;
  superseded: number;
  skipped_duplicates: number;
}

export interface SourceDocument {
  id: Uuid;
  project_id: Uuid | null;
  file_path: string;
  is_dir: boolean;
  source_type: SourceType;
  file_hash: string | null;
  total_tokens: number;
  is_watched: boolean;
  updated_at: IsoDateTime;
}

export interface Memory {
  id: Uuid;
  branch_id: Uuid;
  project_id: Uuid | null;
  source_doc_id: Uuid | null;
  /** SHA-256 of the linked file when this memory was written (v1.47.0). */
  source_hash?: string | null;
  /** Empty string when `is_encrypted`. */
  content: string;
  content_hash: string;
  source_type: SourceType;
  category: MemoryCategory;
  confidence: number;
  status: MemoryStatus;
  superseded_by: Uuid | null;
  version_reason: string | null;
  is_core_pin: boolean;
  is_reusable: boolean;
  reusable_snippet: string | null;
  reuse_count: number;
  is_encrypted: boolean;
  ciphertext: Base64 | null;
  nonce: Base64 | null;
  chunk_tokens: number;
  hit_count: number;
  relevance_score: number;
  pos_x: number | null;
  pos_y: number | null;
  pos_z: number | null;
  created_at: IsoDateTime;
  updated_at: IsoDateTime;
  last_accessed_at: IsoDateTime | null;
  source_client: string | null;
  /** Where this chunk sits in its source file (v1.24.0); null when unknown. */
  location: SourceLocation | null;
}

/** 1-based inclusive lines (text files) or pages (PDF / multi-page OCR) of a chunk (v1.24.0). */
export interface SourceLocation {
  line_start: number | null;
  line_end: number | null;
  page_start: number | null;
  page_end: number | null;
}

export interface NewMemory {
  content: string;
  category: MemoryCategory;
  project_id: Uuid | null;
  branch_id: Uuid | null;
  source_doc_id: Uuid | null;
  source_type: SourceType | null;
  confidence: number | null;
  is_core_pin: boolean;
  is_reusable: boolean;
  reusable_snippet: string | null;
  source_client: string | null;
}

export interface UpdateMemoryRequest {
  memory_id: Uuid;
  new_content: string;
  reason: string;
  confidence: number | null;
  source_client: string | null;
}

export interface MemoryPatch {
  category?: MemoryCategory | null;
  confidence?: number | null;
  status?: MemoryStatus | null;
  is_core_pin?: boolean | null;
  is_reusable?: boolean | null;
  reusable_snippet?: PatchField<string>;
  project_id?: PatchField<Uuid>;
  branch_id?: Uuid | null;
}

export interface SaveOutcome {
  action: WriteAction;
  memory: Memory;
  previous_id: Uuid | null;
  matched_similarity: number | null;
  redacted_secrets: number;
  truncated: boolean;
  /** Existing memories this one may contradict (v1.15.0). */
  possible_conflicts?: ConflictHint[];
}

export interface MemoryEdge {
  source_id: Uuid;
  target_id: Uuid;
  edge_type: EdgeType;
  weight: number;
}

export interface Handoff {
  id: Uuid;
  project_id: Uuid | null;
  source_client: string;
  summary: string;
  last_error: string | null;
  open_files: string[];
  created_at: IsoDateTime;
  expires_at: IsoDateTime;
  consumed_by: string | null;
  /** Written by Cobalt when an AI's turn ended, not on the user's request (v1.47.0). */
  is_auto?: boolean;
}

export interface Snapshot {
  id: Uuid;
  label: string;
  created_at: IsoDateTime;
  memory_count: number;
  file_path: string;
}

export interface InstalledTheme {
  id: string;
  name: string;
  author: string;
  version: string;
  size_bytes: number;
  hardware_tier: HardwareTier;
  local_path: string;
  installed_at: IsoDateTime;
}

// ============================================================================ graph / governance

export type Vec3 = [number, number, number];

/** One memory placed by the PCA of its real embedding (v1.32.0). */
export interface VectorPoint {
  memory_id: Uuid;
  /** Inside a sphere of radius ~100. */
  position: Vec3;
}

/** Result of `get_vector_map` (v1.32.0): the 3 main axes of the embedding space. */
export interface VectorMap {
  points: VectorPoint[];
  /** Share (0..1) of the original variance the 3 axes keep. */
  explained_variance: number;
  /** Dimensions of the original embeddings (e.g. 384). */
  dimensions: number;
}

export interface GraphNode {
  id: Uuid;
  branch_id: Uuid;
  project_id: Uuid | null;
  source_doc_id: Uuid | null;
  source_type: SourceType;
  category: MemoryCategory;
  status: MemoryStatus;
  confidence: number;
  is_core_pin: boolean;
  is_reusable: boolean;
  is_encrypted: boolean;
  reuse_count: number;
  hit_count: number;
  relevance_score: number;
  chunk_tokens: number;
  superseded_by: Uuid | null;
  /** Cached projection inside a sphere of radius 100. */
  position: Vec3 | null;
  preview: string;
  updated_at: IsoDateTime;
}

export interface GraphQuery {
  branch_id: Uuid | null;
  include_archived: boolean;
  include_superseded: boolean;
  min_edge_weight: number | null;
  limit: number | null;
  /** Cursor from a previous unlimited graph response with the same filters. */
  since?: IsoDateTime | null;
}

export interface GraphData {
  nodes: GraphNode[];
  edges: MemoryEdge[];
  projects: ProjectStats[];
  branch: Branch;
  removed_ids: Uuid[];
  as_of: IsoDateTime;
}

export interface DuplicateCluster {
  kind: DuplicateKind;
  memory_ids: Uuid[];
  max_similarity: number;
  suggested_keep_id: Uuid;
}

export interface DecayReport {
  evaluated: number;
  decayed: number;
  archived: number;
}

export interface MemoryChanged {
  kind: MemoryChangeKind;
  memory_ids: Uuid[];
  source_client: string | null;
}

export interface VaultStatus {
  initialized: boolean;
  unlocked: boolean;
  auto_lock_minutes: number;
  encrypted_count: number;
}

// ============================================================================ search

export type ProjectScope =
  | { kind: "all" }
  | { kind: "global" }
  | { kind: "project"; project_id: Uuid }
  | { kind: "project_and_global"; project_id: Uuid }
  | { kind: "all_except"; project_id: Uuid };

export interface SearchFilter {
  source_types: SourceType[];
  categories: MemoryCategory[];
  only_reusable: boolean;
  min_confidence: number | null;
}

export interface RrfWeights {
  k: number;
  vector_weight: number;
  fts_weight: number;
}

export interface SearchRequest {
  query: string;
  scope: ProjectScope;
  branch_id: Uuid | null;
  top_k: number | null;
  include_archived: boolean;
  filter: SearchFilter;
  rrf_override: RrfWeights | null;
  record_hits: boolean;
  /** Also return 1-hop graph neighbors of direct hits (v1.15.0). */
  expand_graph?: boolean;
}

export interface SearchHit {
  memory: Memory;
  score: number;
  similarity_score: number;
  vector_rank: number | null;
  fts_rank: number | null;
  bm25: number | null;
  rrf_score: number;
  /** Graph neighbor of this direct hit (v1.15.0). */
  related_to?: Uuid | null;
  /** Contradicted by a more authoritative hit (project > global, newer > older; v1.16.0). */
  outranked_by?: Uuid | null;
}

export interface TokenSavings {
  injected_tokens: number;
  avoided_full_tokens: number;
  saved_tokens: number;
}

export interface SearchResponse {
  hits: SearchHit[];
  core_rules: Memory[];
  savings: TokenSavings;
  latency_ms: number;
}

export interface ReusableAsset {
  memory_id: Uuid;
  summary: string;
  source_type: SourceType;
  origin_project_id: Uuid | null;
  origin_project_name: string | null;
  origin_project_color: string | null;
  source_doc_id: Uuid | null;
  file_path: string | null;
  availability: FileAvailability;
  snippet: string | null;
  reuse_count: number;
  output_tokens_saved: number;
  similarity_score: number;
  status: MemoryStatus;
  /** v1.24.0 */
  location: SourceLocation | null;
}

export interface LibraryFilter {
  query: string | null;
  source_types: SourceType[];
  project_ids: Uuid[];
  availability: FileAvailability[];
  limit: number | null;
  offset: number | null;
}

export interface WebContextRequest {
  task: string;
  project_id: Uuid | null;
  max_tokens: number | null;
}

export interface WebContext {
  text: string;
  tokens: number;
  memory_ids: Uuid[];
}

// ============================================================================ telemetry

export interface ReturnedItem {
  memory_id: Uuid;
  source_doc_id: Uuid | null;
  similarity_score: number;
  chunk_tokens: number;
  content_snapshot: string | null;
}

export interface TelemetryLog {
  id: Uuid;
  timestamp: IsoDateTime;
  client_name: string;
  operation: TelemetryOperation;
  query_text: string | null;
  returned_items: ReturnedItem[];
  injected_tokens: number;
  avoided_full_tokens: number;
  saved_tokens: number;
  latency_ms: number;
  project_id: Uuid | null;
}

export interface TelemetryQuery {
  client_name: string | null;
  project_id: Uuid | null;
  operations: TelemetryOperation[];
  from: IsoDateTime | null;
  to: IsoDateTime | null;
  text: string | null;
  limit: number | null;
  offset: number | null;
}

export interface Page<T> {
  items: T[];
  total: number;
}

export interface TelemetryRange {
  from: IsoDateTime | null;
  to: IsoDateTime | null;
  session_only: boolean;
}

export interface ClientStats {
  client_name: string;
  reads: number;
  writes: number;
  updates: number;
  reuses: number;
  handoffs: number;
  blocked: number;
  saved_tokens: number;
}

export interface NodeValue {
  memory_id: Uuid;
  preview: string;
  hit_count: number;
  reuse_count: number;
  project_id: Uuid | null;
}

export interface TimeBucket {
  bucket_start: IsoDateTime;
  saved_tokens: number;
  injected_tokens: number;
  avoided_full_tokens: number;
  operations: number;
}

// ---------------------------------------------------------------- custom graphs (v1.25.0)
// docs/GRAPH_SPEC.md. Mirrors crates/cobalt-core/src/graph.rs.

export const GRAPH_SPEC_VERSION = 1;
/** Largest explicit cap; omitted = draw every node (fold only beyond 20,000) (v1.25.1). */
export const DEFAULT_MAX_NODES_PER_GROUP = 20_000;

export type GraphView = "3d" | "2d";
export type RangePreset =
  | "today" | "yesterday" | "this_week" | "last_week" | "this_month" | "last_month"
  | "this_year" | "last_7_days" | "last_30_days" | "last_90_days";
/** Relative (resolved when opened) or fixed (`YYYY-MM-DD`; since inclusive, until exclusive). */
export type TimeRange = { preset: RangePreset } | { since?: string | null; until?: string | null };
export type GraphDimension =
  | "project" | "category" | "source_type" | "client" | "folder"
  | "day" | "weekday" | "week" | "month" | "year"
  /** Semantic cluster of the real embedding (v1.34.0). */
  | "cluster";
export type TimeUnit = "day" | "week" | "month";
export type CellLayout = "pile" | "ring" | "sphere" | "scatter";
export type GraphMetric = "age" | "usage" | "relevance" | "tokens";
export type ShapeForm = "sphere" | "spiral" | "disc" | "ring" | "helix" | "cloud";
export type PairKind = "conflicts" | "duplicates" | "both";

export interface GraphFilter {
  projects?: string[];
  categories?: MemoryCategory[];
  source_types?: SourceType[];
  clients?: string[];
  range?: TimeRange | null;
  query?: string | null;
  include_archived?: boolean;
}

export type GraphArrange =
  | { kind: "grid"; rows?: GraphDimension | null; columns?: GraphDimension | null; within?: CellLayout }
  | { kind: "timeline"; by: TimeUnit; lanes?: GraphDimension | null }
  | { kind: "focus"; center: { memory_id?: Uuid | null; query?: string | null }; rings: number }
  | { kind: "rings"; by: GraphMetric; rings: number }
  | { kind: "tree" }
  | { kind: "compare"; left: TimeRange; right: TimeRange; by?: GraphDimension | null }
  | { kind: "pairs"; show: PairKind }
  | { kind: "shape"; form: ShapeForm; group_by?: GraphDimension | null }
  | { kind: "orbits"; by: GraphDimension }
  | { kind: "constellations"; group_by?: GraphDimension | null }
  | { kind: "scene"; elements: SceneElement[]; lines?: SceneLine[] };

/** Free scene (v1.28.0): shapes filled with memories, plus free lines. */
export type SceneShape =
  | "box" | "cylinder" | "sphere" | "disc" | "ring" | "line" | "spiral" | "helix" | "cloud" | "cone";
export type SceneLayout = "grid" | "row" | "circle" | "rings";

export interface SceneElement {
  shape: SceneShape;
  /** Center; the scene spans about −100…100. */
  position: [number, number, number];
  /** Width, height, depth (for `each`: the whole area). */
  size: [number, number, number];
  label?: string | null;
  color?: string | null;
  members?: { dimension?: GraphDimension | null; value?: string | null; rest?: boolean };
  /** Generator: one copy of the shape per value of this field. */
  each?: GraphDimension | null;
  layout?: SceneLayout;
  scale_by_count?: boolean;
  streets?: boolean;
}

export interface SceneLine {
  points: [number, number, number][];
  label?: string | null;
}

/** Geometry a resolved scene group fills (v1.28.0). */
export interface SceneSlot {
  shape: SceneShape;
  position: [number, number, number];
  size: [number, number, number];
  color: string | null;
}

export type GraphSizeBy = { by: "fixed" | "usage" | "tokens" | "recency" | "relevance" };
export type GraphColorBy = { by: "theme" | "category" | "project" | "source_type" | "client" | "age" };
export type GraphEdgeMode = "none" | "real" | "similar";
export type GraphMotion = "still" | "slow_spin" | "drift";

export interface GraphSpec {
  version: number;
  id: string;
  title: string;
  description?: string | null;
  view?: GraphView;
  filter?: GraphFilter;
  arrange: GraphArrange;
  size?: GraphSizeBy;
  color?: GraphColorBy;
  labels?: { groups?: boolean; axes?: boolean; counts?: boolean };
  dividers?: { rows?: boolean; columns?: boolean };
  edges?: GraphEdgeMode;
  motion?: GraphMotion;
  max_nodes_per_group?: number | null;
}

export interface SavedGraph {
  spec: GraphSpec;
  created_by: string;
  created_at: IsoDateTime;
  updated_at: IsoDateTime;
}

export interface AxisTick {
  key: string;
  label: string;
}

export interface ResolvedGroup {
  index: number;
  label: string;
  row: string | null;
  column: string | null;
  /** Ring (0 = center) for focus/rings; depth for tree. */
  level: number | null;
  parent: number | null;
  color: string | null;
  count: number;
  /** Drawn one by one; `count - shown` fold into the group's bubble. */
  shown: number;
  /** `scene` (v1.28.0) */
  slot?: SceneSlot | null;
}

export interface ResolvedNode {
  memory_id: Uuid;
  group: number;
  /** 0..1 metric (ring, timeline position, size). */
  value: number;
  time: IsoDateTime | null;
  /** compare: right-hand period. */
  right: boolean;
  /** `#rrggbb` when `spec.color.by` is project/source_type/client/age (v1.26.1); null = theme. */
  color?: string | null;
}

/** One origin of the memories (v1.27.0, "Borrar por origen"). */
export interface MemorySource {
  /** null = unknown (older memories). */
  source_client: string | null;
  memories: number;
  documents: number;
  first_at: IsoDateTime | null;
  last_at: IsoDateTime | null;
}

export interface DeleteSourceReport {
  memories_deleted: number;
  documents_deleted: number;
  snapshot_id: Uuid | null;
}

/** Update check (v1.26.0): result of `check_for_update` and `cobalt://update-available`. */
export interface UpdateInfo {
  current: string;
  latest: string | null;
  newer: boolean;
  url: string | null;
  notes: string | null;
  published_at: string | null;
  /** How this installation updates (v1.31.0). */
  install_mode: UpdateInstallMode;
}

/** `in_app`: signed one-click update; `download_page`: .deb/.rpm or dev build (v1.31.0). */
export type UpdateInstallMode = "in_app" | "download_page";

/** Payload of `cobalt://update-progress` while `install_update` runs (v1.31.0). */
export interface UpdateProgress {
  phase: "downloading" | "installing" | "installed";
  downloaded: number;
  total: number | null;
}

export interface UpdateSettings {
  check_on_start: boolean;
  dismissed_version: string | null;
  /** Version already announced with a system notification (once per version) (v1.45.0). */
  notified_version: string | null;
}

/** Uninstall (v1.29.0): one thing Cobalt installed on this computer. */
export type UninstallKind =
  | { type: "connector"; client: AiClient }
  | { type: "global_instructions"; client: AiClient }
  | { type: "session_hooks"; client: AiClient }
  | { type: "git_hook"; project_id: Uuid }
  | { type: "autostart" }
  | { type: "autostart_registry" }
  | { type: "desktop_launcher" }
  | { type: "data_directory" };

export interface UninstallItem {
  kind: UninstallKind;
  path: string;
}

/** Result of `plan_uninstall`: only items that exist; the data directory comes last. */
export interface UninstallPlan {
  items: UninstallItem[];
}

export type UninstallOutcome =
  | { status: "removed" }
  | { status: "already_absent" }
  | { status: "kept" }
  | { status: "failed"; error: string };

export interface UninstallReport {
  items: Array<{ item: UninstallItem; outcome: UninstallOutcome }>;
}

/** Payload of `cobalt://graph-show`. */
export interface GraphShow {
  spec: GraphSpec;
  /** true = a chat answer (never stored). */
  temporary: boolean;
  source_client: string | null;
}

export interface ResolveGraphArgs {
  spec: GraphSpec;
  /** `-new Date().getTimezoneOffset()` */
  utc_offset_minutes: number;
}

export interface SaveGraphArgs {
  spec: GraphSpec;
  replace: boolean;
}

export interface GraphIdArgs {
  id: string;
}

export interface ExportGraphArgs {
  id: string;
  path: string;
}

export interface ResolvedGraph {
  spec: GraphSpec;
  as_of: IsoDateTime;
  total_nodes: number;
  rows: AxisTick[];
  columns: AxisTick[];
  groups: ResolvedGroup[];
  nodes: ResolvedNode[];
  pairs: { a: Uuid; b: Uuid; kind: PairKind; score: number }[];
  links: { a: Uuid; b: Uuid; weight: number }[];
  notes: string[];
  /** `scene`: polylines (the AI's lines plus generated streets) (v1.28.0). */
  lines?: [number, number, number][][];
}

// ---------------------------------------------------------------- usage stats (v1.10.0)

/** Local time: `utc_offset_minutes = -new Date().getTimezoneOffset()`. */
export interface UsageStatsRequest {
  year: number;
  utc_offset_minutes: number;
}

export interface UsageTotals {
  /** AI requests (every MCP/REST tool call). */
  requests: number;
  saved_tokens: number;
  memories_created: number;
}

export interface UsageDay {
  /** `YYYY-MM-DD` (local). */
  date: string;
  requests: number;
  saved_tokens: number;
  memories_created: number;
}

export interface ClientUsageStats {
  client_name: string;
  requests: number;
  saved_tokens: number;
}

export interface OperationUsage {
  operation: TelemetryOperation;
  requests: number;
}

export interface ProjectUsage {
  project_id: Uuid;
  name: string;
  requests: number;
}

export interface UsageStats {
  year: number;
  today: UsageTotals;
  /** Monday-based local week containing today. */
  this_week: UsageTotals;
  this_year: UsageTotals;
  all_time: UsageTotals;
  /** Days of `year` with activity, ascending (missing days = zero). */
  days: UsageDay[];
  by_client: ClientUsageStats[];
  /** 24 local-hour buckets (index = hour). */
  by_hour: number[];
  /** 7 buckets, Monday = 0. */
  by_weekday: number[];
  by_operation: OperationUsage[];
  top_project: ProjectUsage | null;
  busiest_day: UsageDay | null;
  current_streak_days: number;
  best_streak_days: number;
  first_activity: string | null;
}

export interface TelemetrySummary {
  total_saved_tokens: number;
  session_saved_tokens: number;
  saved_from_reads: number;
  saved_from_reuse: number;
  total_injected_tokens: number;
  total_avoided_tokens: number;
  compression_ratio: number;
  by_client: ClientStats[];
  top_nodes: NodeValue[];
  timeline: TimeBucket[];
}

export interface MatchedNode {
  memory_id: Uuid;
  similarity_score: number;
  /** Contradicted by a more authoritative result of the same answer (v1.24.0). */
  outranked_by?: Uuid | null;
}

/** Payload of `cobalt://mcp-activity`. */
export interface McpActivity {
  log_id: Uuid;
  timestamp: IsoDateTime;
  client_name: string;
  operation: TelemetryOperation;
  query_text: string | null;
  matched_nodes: MatchedNode[];
  injected_tokens: number;
  avoided_full_tokens: number;
  saved_tokens: number;
  latency_ms: number;
  is_replay: boolean;
}

// ============================================================================ hardware / engines

export interface GpuInfo {
  name: string;
  vendor_id: number;
  device_type: GpuDeviceType;
  backend: GpuBackend;
}

export interface TierRecommendation {
  tier: HardwareTier;
  engine: EngineKind;
  model_id: string;
  download_bytes: number;
  reason_key: string;
}

export interface HardwareProfile {
  os: string;
  os_version: string | null;
  arch: string;
  total_ram_bytes: number;
  available_ram_bytes: number;
  cpu_brand: string;
  physical_cores: number | null;
  logical_cores: number;
  gpus: GpuInfo[];
  recommendation: TierRecommendation;
}

export interface EmbeddingModelSpec {
  id: string;
  provider: EmbeddingProvider;
  display_name: string;
  dimensions: number;
  size_bytes: number;
  quantization: Quantization;
  recommended_tier: HardwareTier;
  multilingual: boolean;
  /** Pooling over `last_hidden_state` (e5 = mean, bge = cls); output is L2-normalized. */
  pooling: Pooling;
  hf_repo: string | null;
  /** `"query: "` for the e5 family. */
  query_prefix: string | null;
  /** `"passage: "` for the e5 family. */
  document_prefix: string | null;
}

/** Default embedding models (multilingual on every tier; English-only ones are Pro-only). */
export const DEFAULT_MODEL_BY_TIER: Record<HardwareTier, string> = {
  eco: "granite-embedding-97m-multilingual-r2",
  balanced: "multilingual-e5-base",
  ultra: "bge-m3",
};
export const DEFAULT_ENGINE_BY_TIER: Record<HardwareTier, EngineKind> = {
  eco: "sqlite_vec",
  balanced: "usearch",
  ultra: "qdrant_sidecar",
};
export const PRO_ENGLISH_MODELS = ["all-minilm-l6-v2", "bge-small-en-v1.5", "bge-large-en-v1.5"] as const;

export interface DownloadProgress {
  artifact_id: string;
  phase: DownloadPhase;
  downloaded_bytes: number;
  total_bytes: number | null;
  attempt: number;
  message: string | null;
}

export interface EngineInstallRequest {
  engine: EngineKind;
  model_id: string;
}

export interface EngineStatus {
  engine: EngineKind;
  engine_state: EngineState;
  model_id: string;
  model_state: EngineState;
  dimensions: number;
  vector_count: number;
  installed_bytes: number;
  sidecar_endpoint: string | null;
  last_error: string | null;
}

/** OCR model state (v1.7.0). Downloads stream `cobalt://download-progress`. */
export interface OcrStatus {
  model_id: string;
  engine: OcrEngineKind;
  display_name: string;
  /** `latin_basic` (no accents, ñ, ¿¡) or `latin` (full Latin script). */
  languages: string[];
  state: EngineState;
  size_bytes: number;
  installed_bytes: number;
  /** Selected in settings (`capture.ocr_model_id`); used once installed. */
  active: boolean;
}

export interface OcrInstallRequest {
  model_id: string;
}

/** Recommended default (v1.8.0): PaddleOCR reads accents and ñ. */
export const DEFAULT_OCR_MODEL = "paddleocr-latin";

export interface EngineSwapRequest {
  target_engine: EngineKind;
  target_model_id: string;
  external_endpoint: string | null;
}

export interface EngineSwapProgress {
  swap_id: Uuid;
  phase: EngineSwapPhase;
  processed: number;
  total: number;
  queued_writes: number;
  message: string | null;
}

export interface EngineSwapReport {
  swap_id: Uuid;
  from_engine: EngineKind;
  to_engine: EngineKind;
  from_model_id: string;
  to_model_id: string;
  reembedded: number;
  verified_count: number;
  rolled_back: boolean;
  started_at: IsoDateTime;
  finished_at: IsoDateTime;
  reclaimable_bytes: number;
}

// ============================================================================ settings

export interface SearchSettings {
  top_k: number;
  min_similarity: number;
  dedup_threshold: number;
  duplicate_threshold: number;
  import_collision_threshold: number;
  semantic_edge_threshold: number;
  rrf: RrfWeights;
  confidence_weight: number;
  core_pin_boost: number;
  /** Max tokens of memory content per search_memory answer (v1.13.0). */
  response_token_budget: number;
}

export interface ChunkingSettings {
  max_chunk_tokens: number;
  overlap_tokens: number;
}

export interface DecaySettings {
  enabled: boolean;
  inactive_days: number;
  decay_rate: number;
  archive_threshold: number;
}

export interface RetentionSettings {
  detailed_log_limit: number;
  detailed_log_days: number;
}

export interface FirewallSettings {
  max_tokens_per_memory: number;
  max_writes_per_minute: number;
  max_reads_per_minute: number;
  repeated_write_window_secs: number;
  notify_on_block: boolean;
}

export interface VaultSettings {
  auto_lock_minutes: number;
}

export interface ShortcutSettings {
  quick_note: string;
  toggle_read_only: string;
}

export interface McpSettings {
  http_enabled: boolean;
  http_port: number;
  rest_enabled: boolean;
  handoff_ttl_hours: number;
  tool_docstring_overrides: Record<string, string>;
  /** Per-AI access; missing = read_write (v1.15.0). */
  client_permissions: Record<string, ClientPermission>;
  /** Optional MCP tools the user turned on (v1.17.0); core tools are always on. */
  optional_tools: string[];
  /** AIs may save/edit preferences directly instead of proposing them (v1.30.0, default off). */
  ai_direct_preferences: boolean;
  /** An AI may start Cobalt in the background when it is closed (v1.33.0, default on). */
  allow_background_start: boolean;
  /** AIs whose half-done setup Cobalt completed once on their first connection (v1.48.0). */
  auto_setup_done: string[];
}

/** Project collecting memories AIs saved without a known project (v1.16.0). */
export const UNSORTED_PROJECT_NAME = "Sin clasificar";

/** MCP tools advertised only when enabled in Conectores (v1.17.0). */
export const OPTIONAL_MCP_TOOLS = [
  "search_reusable_assets",
  "archive_memory",
  "create_theme",
  "organize",
  "create_graph",
  "coordinate",
] as const;

/** Coordination between AI agents (v1.42.0 / v1.43.0), see docs/CONTRACTS.md. */
export type BoardKind = "decision" | "blocker" | "next" | "done" | "note";

/** An active reservation. `scope` is "task:<name>" or "path:<relative path>". */
export interface Claim {
  id: Uuid;
  project_id: Uuid | null;
  scope: string;
  /** AI client plus where it works, e.g. "claude-code@agent-wt". */
  holder: string;
  note?: string;
  created_at: IsoDateTime;
  expires_at: IsoDateTime;
}

export interface BoardEntry {
  /** Monotonic cursor. */
  seq: number;
  project_id: Uuid | null;
  kind: BoardKind;
  author: string;
  /** Written by an AI: show as plain text, never as markup. */
  text: string;
  task?: string;
  refs?: Uuid[];
  created_at: IsoDateTime;
}

export interface BoardPage {
  entries: BoardEntry[];
  next_cursor: number;
  more: boolean;
}

export interface CoordinationSnapshotRequest {
  /** Newest board entries to return (default and max 50) (v1.44.0). */
  limit?: number;
}

export interface CoordinationSnapshot {
  claims: Claim[];
  board: BoardPage;
}

export interface ForceReleaseClaimRequest {
  id: Uuid;
}

/** What one AI client may do with the user's memory (v1.15.0). */
export type ClientPermission = "none" | "read" | "read_write";

/** Saved tokens shown as money and time (v1.15.0); estimates. */
export interface SavingsSettings {
  usd_per_million_tokens: number;
  client_prices: Record<string, number>;
  tokens_per_second: number;
}

export interface OllamaSettings {
  base_url: string;
}

export interface CaptureSettings {
  auto_watch_projects: boolean;
  session_handoffs: boolean;
  git_commits: boolean;
  /** Global pause of watcher, auto-watch and hook re-indexing. */
  indexing_paused: boolean;
  /** OCR model used once installed: `ocrs-latin` | `paddleocr-latin` (v1.8.0). */
  ocr_model_id: string;
  /** Rules + latest handoff injected at Claude/Gemini session start (v1.13.0). */
  session_context: boolean;
  /** Propose decisions/fixes/preferences noticed in AI sessions for review (v1.14.0). */
  proposals: boolean;
}

export interface AppSettings {
  onboarding_completed: boolean;
  /** Name used to greet the user. */
  user_display_name: string | null;
  hardware_tier: HardwareTier;
  vector_engine: EngineKind;
  embedding_model_id: string;
  token_encoding: TokenEncoding;
  language: Language;
  active_theme_id: string;
  read_only: boolean;
  pro_mode: boolean;
  search: SearchSettings;
  chunking: ChunkingSettings;
  decay: DecaySettings;
  retention: RetentionSettings;
  firewall: FirewallSettings;
  vault: VaultSettings;
  shortcuts: ShortcutSettings;
  mcp: McpSettings;
  ollama: OllamaSettings;
  capture: CaptureSettings;
  savings: SavingsSettings;
  /** v1.26.0 */
  updates: UpdateSettings;
  /** Embedding model whose upgrade offer the user turned down; not offered again (v1.50.0). */
  dismissed_model_upgrade: string | null;
}

/**
 * Embedding models with a better replacement the app offers to switch to (v1.50.0):
 * current model id -> recommended model id. Switching downloads it and re-indexes.
 */
export const EMBEDDING_MODEL_UPGRADES: Readonly<Record<string, string>> = {
  "multilingual-e5-small": "granite-embedding-97m-multilingual-r2",
};

// ============================================================================ themes

export interface LayoutParams {
  level_spacing: number;
  radial_spread: number;
  show_virtual_anchors: boolean;
  semantic_edges_mode: SemanticEdgesMode;
}

export interface ThemePalette {
  background: string;
  node: string;
  core_pin: string;
  reusable: string;
  edge: string;
  text: string;
  pulse_read: string;
  pulse_reuse: string;
  pulse_write: string;
  pulse_update: string;
  pulse_blocked: string;
  category_colors: Partial<Record<MemoryCategory, string>>;
}

export interface NodeGeometry {
  shape: NodeShape;
  base_size: number;
  scale_by_hits: boolean;
  detail: number;
}

export interface CameraSpec {
  position: Vec3;
  target: Vec3;
  fov: number;
  auto_rotate: boolean;
  auto_rotate_speed: number;
}

export interface ShaderSpec {
  node_vertex: string | null;
  node_fragment: string | null;
  edge_vertex: string | null;
  edge_fragment: string | null;
  background_fragment: string | null;
}

export interface ThemeManifest {
  id: string;
  name: string;
  author: string;
  version: string;
  description: string | null;
  hardware_tier: HardwareTier;
  layout_type: LayoutType;
  layout_params: LayoutParams;
  palette: ThemePalette;
  node_geometry: NodeGeometry;
  camera: CameraSpec;
  shaders: ShaderSpec;
  mesh_path: string | null;
  /** Whole-app interface style (THEME_SPEC v1.2); absent = brain-only theme. */
  ui?: ThemeUi | null;
}

/** App chrome style generated from a few inputs (THEME_SPEC §3.1). */
export interface ThemeUi {
  mode: "light" | "dark";
  /** OKLCH hue of the neutral surfaces, 0–360. */
  base_hue: number;
  /** 0 (grey) – 100. */
  base_tint: number;
  /** Lightness spread, 0–100. */
  contrast: number;
  /** `#RRGGBB`, interactive elements only. */
  accent: string;
  /** Corner radius px, 0–16. */
  radius: number;
  density: "compact" | "comfortable" | "spacious";
}

export interface RegistryEntry {
  id: string;
  name: string;
  author: string;
  version: string;
  description: string | null;
  size_bytes: number;
  unpacked_size_bytes: number;
  hardware_tier: HardwareTier;
  layout_type: LayoutType;
  preview_url: string;
  download_url: string;
  sha256: string;
}

export interface ThemeCard {
  entry: RegistryEntry;
  compatibility: ThemeCompatibility;
  installed: boolean;
  installed_version: string | null;
}

// ============================================================================ transfer / ingest

export interface IngestRequest {
  paths: string[];
  project_id: Uuid | null;
  watch: boolean;
  mark_reusable: boolean;
  ocr: boolean;
}

export const INGEST_STAGES = {
  scanning: "scanning",
  reading: "reading",
  embedding: "embedding",
  saving: "saving",
  /** Terminal: every job ends with exactly one of these. */
  completed: "completed",
  cancelled: "cancelled",
  failed: "failed",
} as const;

export interface IngestProgress {
  job_id: Uuid;
  processed: number;
  total: number;
  current_path: string | null;
  /** One of `INGEST_STAGES`. */
  stage: string;
  /** Started by Cobalt itself (watcher, CLI hooks, auto-watch). */
  background: boolean;
  project_id: Uuid | null;
  eta_seconds: number | null;
  /** Chunks of the current file already embedded (null outside the embedding stage). */
  file_chunks_done: number | null;
  /** Total chunks of the current file (null outside the embedding stage). */
  file_chunks_total: number | null;
}

export interface IngestIssue {
  path: string;
  message: string;
}

export interface IngestReport {
  documents_created: number;
  documents_updated: number;
  documents_unchanged: number;
  memories_created: number;
  memories_superseded: number;
  skipped_ignored: number;
  redacted_secrets: number;
  total_tokens: number;
  errors: IngestIssue[];
}

export interface PastLifeImportRequest {
  source: PastLifeSource;
  path: string;
  project_id: Uuid | null;
}

export interface PromoteFileRequest {
  path: string;
  project_id: Uuid | null;
  summary: string | null;
}

export interface CapsuleExportRequest {
  project_id: Uuid | null;
  memory_ids: Uuid[];
  dest_path: string;
}

export interface CapsuleManifest {
  format_version: number;
  schema_version: number;
  app_version: string;
  created_at: IsoDateTime;
  project: Project | null;
  memory_count: number;
  source_document_count: number;
  embedding_model_id: string;
  dimensions: number;
  checksums: Record<string, string>;
}

export interface BackupExportRequest {
  dest_path: string;
  password: string | null;
  include_history: boolean;
}

export interface BackupCounts {
  projects: number;
  branches: number;
  source_documents: number;
  memories: number;
  memory_edges: number;
  handoffs: number;
  telemetry_logs: number;
  snapshots: number;
}

export interface BackupManifest {
  format_version: number;
  schema_version: number;
  app_version: string;
  created_at: IsoDateTime;
  source_os: string;
  embedding_model_id: string;
  dimensions: number;
  vector_engine: string;
  encrypted: boolean;
  counts: BackupCounts;
  checksums: Record<string, string>;
  theme_ids: string[];
}

export interface BackupImportRequest {
  path: string;
  password: string | null;
}

export interface ImportReport {
  inserted: number;
  skipped_identical: number;
  superseded: number;
  isolated: number;
  review_branch: string | null;
  reembedded: number;
  projects_created: number;
  warnings: string[];
}

// ============================================================================ connectors / doctor

export interface ConnectorStatus {
  client: AiClient;
  detected: boolean;
  config_path: string | null;
  config_format: ConfigFormat;
  connected: boolean;
  broken: boolean;
  last_backup_path: string | null;
  error: string | null;
  /** Ready-to-paste block for `config_path` with the real executable path (v1.9.0). */
  manual_snippet: string;
}

export interface ConnectorToggleRequest {
  client: AiClient;
  enable: boolean;
}

export interface ConnectorToggleResult {
  status: ConnectorStatus;
  backup_path: string | null;
}

export interface ContextCost {
  project_id: Uuid | null;
  project_name: string | null;
  clients: ClientContextCost[];
}

export interface ClientContextCost {
  client: AiClient;
  tool_schema_tokens: number;
  session_start_tokens: number;
  total_tokens: number;
}

export interface DoctorCheck {
  id: string;
  label_key: string;
  status: CheckStatus;
  detail: string | null;
  fixable: boolean;
}

export interface DoctorReport {
  generated_at: IsoDateTime;
  healthy: boolean;
  checks: DoctorCheck[];
}

// ============================================================================ MCP archive (v1.3.0)

export interface ClientUsage {
  client_name: string;
  uses: number;
  last_used_at: IsoDateTime;
}

/** Who depends on a memory (shown before an agent archives it). */
export interface ArchiveImpact {
  memory_id: Uuid;
  preview: string;
  is_core_pin: boolean;
  is_reusable: boolean;
  hit_count: number;
  reuse_count: number;
  last_accessed_at: IsoDateTime | null;
  other_clients: ClientUsage[];
}

/** Shown before a permanent (irreversible) delete. */
export interface DeletionImpact {
  memory_id: Uuid;
  preview: string;
  is_core_pin: boolean;
  is_reusable: boolean;
  reuse_count: number;
  hit_count: number;
  is_encrypted: boolean;
  used_by: ClientUsage[];
  history_versions: number;
  snapshots_possibly_containing: number;
  /** i18n keys `delete.consequence.*` */
  consequences: string[];
}

// ============================================================================ events

export const EVENTS = {
  mcpActivity: "cobalt://mcp-activity",
  memoryChanged: "cobalt://memory-changed",
  downloadProgress: "cobalt://download-progress",
  engineSwapProgress: "cobalt://engine-swap-progress",
  ingestProgress: "cobalt://ingest-progress",
  readOnlyChanged: "cobalt://read-only-changed",
  vaultStatus: "cobalt://vault-status",
  daemonStatus: "cobalt://daemon-status",
  cliActivity: "cobalt://cli-activity",
  themesChanged: "cobalt://themes-changed",
  proposalsChanged: "cobalt://proposals-changed",
  graphShow: "cobalt://graph-show",
  updateAvailable: "cobalt://update-available",
} as const;

/** Something an AI CLI did, captured by hooks even if the AI never called Cobalt. */
export interface CliActivity {
  timestamp: IsoDateTime;
  client_name: string;
  kind: CliActivityKind;
  project_id: Uuid | null;
  project_name: string | null;
  cwd: string | null;
  files: string[];
  detail: string | null;
}

export interface CaptureStatus {
  integration: CaptureIntegration;
  client: AiClient | null;
  project_id: Uuid | null;
  supported: boolean;
  enabled: boolean;
  path: string | null;
  detail: string | null;
  /** v1.52.0: the AI will not run Cobalt's hooks until the user trusts them there (Codex: /hooks). */
  needs_trust: boolean;
}

export interface CaptureToggleRequest {
  integration: CaptureIntegration;
  client: AiClient | null;
  project_id: Uuid | null;
  enable: boolean;
}

export interface ReadOnlyChanged {
  read_only: boolean;
}

export interface ConnectedClient {
  client_name: string;
  transport: McpTransport;
  connected_at: IsoDateTime;
}

export interface DaemonStatus {
  running: boolean;
  started_at: IsoDateTime;
  read_only: boolean;
  http_port: number | null;
  queued_writes: number;
  clients: ConnectedClient[];
}

// ---------------------------------------------------------------- memory proposals (v1.14.0)

/** `suspicious`: an AI tried to save instruction-like text (v1.15.0). */
export type ProposalKind = "decision" | "fix" | "preference" | "suspicious";
export type ProposalStatus = "pending" | "accepted" | "rejected";

/** Something Cobalt noticed in an AI session; nothing is saved until the user accepts it. */
export interface MemoryProposal {
  id: Uuid;
  project_id: Uuid | null;
  client_name: string;
  kind: ProposalKind;
  content: string;
  evidence: string | null;
  created_at: IsoDateTime;
  status: ProposalStatus;
  memory_id: Uuid | null;
}

/** v1.15.0: an existing memory a new one may contradict. */
export interface ConflictHint {
  memory_id: Uuid;
  similarity: number;
  /** `negation` | `different_value` | `opposite_choice`. */
  reason: string;
  preview: string;
}

/** v1.15.0: two active memories that look contradictory. */
export interface ConflictPair {
  a: Memory;
  b: Memory;
  similarity: number;
  reason: string;
}

/** "Carpetas" are projects (a project without `root_path` is a plain folder). Moves memories
 * and whole documents (with all their memories) to `project_id` (`null` = global) (v1.18.0). */
export interface MoveToProjectRequest {
  memory_ids?: Uuid[];
  source_doc_ids?: Uuid[];
  project_id: Uuid | null;
}

export interface MoveReport {
  memories: number;
  documents: number;
  /** Moved memories superseded by an identical memory already in the target. */
  merged: number;
}

/** What happens to a deleted folder's contents (v1.19.0). */
export type DeleteProjectContents = "move" | "delete";

export interface DeleteProjectRequest {
  id: Uuid;
  contents: DeleteProjectContents;
  /** Target for "move"; null = global (General). Must differ from `id`. */
  move_to?: Uuid | null;
}

export interface DeleteProjectReport {
  moved: MoveReport;
  memories_deleted: number;
  documents_deleted: number;
  /** Automatic snapshot taken before "delete" (restorable from Viaje en el tiempo). */
  snapshot_id: Uuid | null;
}

export interface ListProposalsArgs {
  status?: ProposalStatus | null;
}

/** `propose_from_text` (v1.24.0): conversation pasted back from a web AI. */
export interface ProposeFromTextArgs {
  text: string;
  project_id: Uuid | null;
  /** e.g. "ChatGPT web"; defaults to "web-ai". */
  source_label: string | null;
}

export interface ProposeFromTextReport {
  found: number;
  added: number;
  already_known: number;
}

export interface AcceptProposalArgs {
  id: Uuid;
  /** Edited text; omitted = keep the proposal's content. */
  content?: string | null;
}

export interface ProposalsChanged {
  pending: number;
}

/** Payload of `cobalt://themes-changed` (v1.12.0). */
export interface ThemesChanged {
  theme_id: string;
  name: string;
  /** `cobalt-ui` for the editor, the AI client name for MCP `create_theme`. */
  source_client: string;
  applied: boolean;
}

export interface SaveCustomThemeArgs {
  manifest: ThemeManifest;
  apply: boolean;
}

export interface ExportThemeArgs {
  theme_id: string;
  /** User-chosen destination; `.cobalt-theme` is appended when missing. */
  path: string;
}

// In-app assistant (v1.21.0).
export type AssistantProviderKind = "ollama" | "anthropic" | "open_ai" | "open_ai_compatible" | "gemini";

export interface AssistantProviderConfig {
  name: string;
  kind: AssistantProviderKind;
  base_url?: string | null;
  model: string;
}

export interface AssistantProvider extends AssistantProviderConfig {
  id: Uuid;
  base_url: string | null;
  has_key: boolean;
}

export interface AssistantProviders {
  providers: AssistantProvider[];
  active_provider_id: Uuid | null;
}

export interface SaveProviderArgs extends AssistantProviderConfig {
  id?: Uuid | null;
  activate?: boolean;
}

export interface ProviderKeyArgs {
  id: Uuid;
  key: string | null;
}

export interface AssistantSendArgs {
  conversation_id?: Uuid | null;
  project_id?: Uuid | null;
  content: string;
}

export interface AssistantTurn {
  conversation_id: Uuid;
  message_id: Uuid;
}

export interface AssistantConversation {
  id: Uuid;
  title: string;
  project_id: Uuid | null;
  created_at: IsoDateTime;
  updated_at: IsoDateTime;
}

export interface AssistantCitation {
  memory_id: Uuid;
  excerpt: string;
  title: string;
}

export interface AssistantMessage {
  id: Uuid;
  conversation_id: Uuid;
  provider_id: Uuid | null;
  role: "user" | "assistant";
  content: string;
  status: "streaming" | "done" | "error" | "cancelled";
  citations: AssistantCitation[];
  sent_memory_ids: Uuid[];
  /** Agent claims and shared-board entries sent to the provider in this answer (v1.46.0). */
  sent_board_items: number;
  error: ErrorPayload | null;
  created_at: IsoDateTime;
}

export type AssistantMutation =
  | { kind: "create_group"; name: string; memory_ids: Uuid[]; query: string | null; project_id: Uuid | null }
  | { kind: "move_to_folder"; memory_ids: Uuid[]; project_id: Uuid | null }
  | { kind: "archive_memory"; memory_id: Uuid; reason: string };

export interface AssistantAction {
  id: Uuid;
  message_id: Uuid;
  mutation: AssistantMutation;
  status: "pending" | "executed" | "rejected" | "undone";
  version: number;
  snapshot_id: Uuid | null;
  created_at: IsoDateTime;
  updated_at: IsoDateTime;
}

export interface AssistantGroup {
  id: Uuid;
  name: string;
  memory_ids: Uuid[];
  query: string | null;
  project_id: Uuid | null;
  created_at: IsoDateTime;
}

export interface AssistantHistory {
  conversation: AssistantConversation;
  messages: AssistantMessage[];
  actions: AssistantAction[];
}

export interface AssistantGraphAction extends AssistantTurn {
  mode: "focus" | "highlight" | "filter";
  memory_ids: Uuid[];
  query: string | null;
  project_id: Uuid | null;
}

export type AssistantDelta = AssistantTurn & (
  | { kind: "text"; text: string }
  | { kind: "retrying"; attempt: number }
  | { kind: "tool_call"; id: string; name: string; arguments: Record<string, unknown> }
  | { kind: "citations"; citations: AssistantCitation[] }
  | { kind: "pending_action"; action: AssistantAction }
  | { kind: "done"; message: AssistantMessage }
  | { kind: "error"; message: AssistantMessage }
);

export interface ProviderTestStatus {
  provider_id: Uuid;
  kind: "retrying";
  attempt: number;
}

export interface EventPayloadMap {
  "cobalt://assistant-delta": AssistantDelta;
  "cobalt://provider-test-status": ProviderTestStatus;
  "cobalt://assistant-graph-action": AssistantGraphAction;
  "cobalt://mcp-activity": McpActivity;
  "cobalt://memory-changed": MemoryChanged;
  "cobalt://download-progress": DownloadProgress;
  "cobalt://engine-swap-progress": EngineSwapProgress;
  "cobalt://ingest-progress": IngestProgress;
  "cobalt://read-only-changed": ReadOnlyChanged;
  "cobalt://vault-status": VaultStatus;
  "cobalt://daemon-status": DaemonStatus;
  "cobalt://cli-activity": CliActivity;
  "cobalt://themes-changed": ThemesChanged;
  "cobalt://proposals-changed": ProposalsChanged;
  "cobalt://graph-show": GraphShow;
  "cobalt://update-available": UpdateInfo;
  "cobalt://update-progress": UpdateProgress;
}
export type EventName = keyof EventPayloadMap;

// ============================================================================ IPC

export interface AppInfo {
  name: string;
  version: string;
  os: string;
  arch: string;
  contract_version: string;
  schema_version: number;
  data_dir: string;
}

export interface IdArgs { id: Uuid }
export interface IdsArgs { ids: Uuid[] }
export interface PathArgs { path: string }
export interface ThemeIdArgs { theme_id: string }
export interface ThemeSearchArgs { query: string | null }
export interface CancelDownloadArgs { artifact_id: string }
export interface VaultPasswordArgs { password: string }
export interface PatchMemoryArgs { id: Uuid; patch: MemoryPatch }
export interface SetMemoryEncryptedArgs { id: Uuid; encrypted: boolean }
export interface CreateSnapshotArgs { label: string }
export interface MergeDuplicatesArgs { keep_id: Uuid; merge_ids: Uuid[] }
export interface SetReadOnlyArgs { read_only: boolean }
export interface ListProjectsArgs { include_archived: boolean }
export interface UpdateProjectArgs { id: Uuid; patch: ProjectPatch }
export interface RelinkArgs { source_doc_id: Uuid; new_path: string }
export interface SetWatchedArgs { source_doc_id: Uuid; watched: boolean }
export interface SetProjectWatchedArgs { project_id: Uuid; watched: boolean }
export interface DoctorFixArgs { check_id: string }
export interface RemoveEngineArtifactsArgs { engine: EngineKind | null; model_id: string | null }
export interface QuickNoteArgs { content: string; project_id: Uuid | null }
/** Disk used by `~/.cobalt`, by part (v1.38.0). */
export interface StorageUsage {
  total_bytes: number;
  /** `cobalt.db` plus its WAL and shared-memory files. */
  database_bytes: number;
  /** Restore points (compressed database copies). */
  snapshots_bytes: number;
  snapshot_count: number;
  /** Embedding and OCR model files. */
  models_bytes: number;
  /** Vector indexes. */
  indexes_bytes: number;
  /** Everything else (themes, engines, backups…). */
  other_bytes: number;
  /** Installed embedding models other than the active one; remove with `remove_engine_artifacts`. */
  unused_models: UnusedModel[];
}
export interface UnusedModel {
  model_id: string;
  display_name: string;
  /** Model files plus the model's vector index. */
  bytes: number;
}
export interface McpToolDoc {
  name: string;
  default_description: string;
  override_description: string | null;
}

/**
 * Every Tauri command: `invoke(name, { args })` (or no payload when `args` is `void`).
 * The phase in which each command becomes available is documented in `docs/CONTRACTS.md`.
 */
export interface IpcCommandMap {
  // Phase 0/1 — app, hardware, settings, engines, vault
  app_info: { args: void; result: AppInfo };
  /** Full name of the OS account (prefill for the greeting), if available. */
  get_system_user_name: { args: void; result: string | null };
  get_hardware_profile: { args: void; result: HardwareProfile };
  get_settings: { args: void; result: AppSettings };
  update_settings: { args: AppSettings; result: AppSettings };
  list_embedding_models: { args: void; result: EmbeddingModelSpec[] };
  install_engine: { args: EngineInstallRequest; result: EngineStatus };
  cancel_download: { args: CancelDownloadArgs; result: void };
  get_engine_status: { args: void; result: EngineStatus };
  get_ocr_status: { args: void; result: OcrStatus };
  install_ocr: { args: OcrInstallRequest; result: OcrStatus };
  list_ocr_models: { args: void; result: OcrStatus[] };
  /** Deletes the model files; returns bytes freed. */
  remove_ocr: { args: OcrInstallRequest; result: number };
  vault_status: { args: void; result: VaultStatus };
  vault_setup: { args: VaultPasswordArgs; result: VaultStatus };
  vault_unlock: { args: VaultPasswordArgs; result: VaultStatus };
  vault_lock: { args: void; result: VaultStatus };
  // Phase 2 — memories, graph, governance, daemon
  get_graph: { args: GraphQuery; result: GraphData };
  get_memory: { args: IdArgs; result: Memory };
  get_memory_history: { args: IdArgs; result: Memory[] };
  save_memory: { args: NewMemory; result: SaveOutcome };
  update_memory: { args: UpdateMemoryRequest; result: SaveOutcome };
  patch_memory: { args: PatchMemoryArgs; result: Memory };
  delete_memory: { args: IdArgs; result: void };
  set_memory_encrypted: { args: SetMemoryEncryptedArgs; result: Memory };
  reveal_memory: { args: IdArgs; result: string };
  search_memories: { args: SearchRequest; result: SearchResponse };
  list_branches: { args: void; result: Branch[] };
  create_branch: { args: NewBranch; result: Branch };
  switch_branch: { args: IdArgs; result: Branch };
  merge_branch: { args: IdArgs; result: BranchMergeReport };
  discard_branch: { args: IdArgs; result: void };
  list_snapshots: { args: void; result: Snapshot[] };
  create_snapshot: { args: CreateSnapshotArgs; result: Snapshot };
  restore_snapshot: { args: IdArgs; result: Snapshot };
  delete_snapshot: { args: IdArgs; result: void };
  find_duplicates: { args: void; result: DuplicateCluster[] };
  merge_duplicates: { args: MergeDuplicatesArgs; result: Memory };
  archive_memories: { args: IdsArgs; result: number };
  restore_memories: { args: IdsArgs; result: number };
  get_read_only: { args: void; result: boolean };
  set_read_only: { args: SetReadOnlyArgs; result: boolean };
  get_daemon_status: { args: void; result: DaemonStatus };
  replay_activity: { args: IdArgs; result: McpActivity };
  get_source_document: { args: IdArgs; result: SourceDocument };
  get_archive_impact: { args: IdArgs; result: ArchiveImpact };
  get_deletion_impact: { args: IdArgs; result: DeletionImpact };
  verify_source_document: { args: IdArgs; result: FileAvailability };
  // Phase 3 — projects, library, telemetry, connectors, themes, transfer
  list_projects: { args: ListProjectsArgs; result: ProjectStats[] };
  create_project: { args: NewProject; result: Project };
  update_project: { args: UpdateProjectArgs; result: Project };
  list_library: { args: LibraryFilter; result: ReusableAsset[] };
  relink_source_document: { args: RelinkArgs; result: SourceDocument };
  set_watched: { args: SetWatchedArgs; result: SourceDocument };
  /** Watch / stop watching a project root (returns the new state). */
  set_project_watched: { args: SetProjectWatchedArgs; result: boolean };
  promote_file_to_reusable: { args: PromoteFileRequest; result: Memory };
  get_telemetry_summary: { args: TelemetryRange; result: TelemetrySummary };
  /** Personal usage dashboard (Estadísticas, v1.10.0). */
  get_usage_stats: { args: UsageStatsRequest; result: UsageStats };
  /** Agents view: active claims + the newest board entries, oldest first (v1.44.0). */
  get_coordination: { args: CoordinationSnapshotRequest; result: CoordinationSnapshot };
  /** The user frees a claim held by an AI; false when already gone (v1.43.0). */
  force_release_claim: { args: ForceReleaseClaimRequest; result: boolean };
  query_telemetry: { args: TelemetryQuery; result: Page<TelemetryLog> };
  list_connectors: { args: void; result: ConnectorStatus[] };
  toggle_connector: { args: ConnectorToggleRequest; result: ConnectorToggleResult };
  list_capture_integrations: { args: void; result: CaptureStatus[] };
  toggle_capture_integration: { args: CaptureToggleRequest; result: CaptureStatus };
  run_doctor: { args: void; result: DoctorReport };
  doctor_fix: { args: DoctorFixArgs; result: DoctorReport };
  get_context_cost: { args: void; result: ContextCost };
  get_mcp_tool_docs: { args: void; result: McpToolDoc[] };
  search_theme_registry: { args: ThemeSearchArgs; result: ThemeCard[] };
  install_theme: { args: ThemeIdArgs; result: InstalledTheme };
  install_theme_file: { args: PathArgs; result: InstalledTheme };
  uninstall_theme: { args: ThemeIdArgs; result: void };
  /** Editor "Guardar como tema" (v1.12.0); replaces a user theme with the same id. */
  save_custom_theme: { args: SaveCustomThemeArgs; result: InstalledTheme };
  /** Writes a shareable `.cobalt-theme` file; returns its size in bytes. */
  export_theme: { args: ExportThemeArgs; result: number };
  /** Inbox of decisions/fixes/preferences noticed in AI sessions (v1.14.0). */
  list_proposals: { args: ListProposalsArgs; result: MemoryProposal[] };
  propose_from_text: { args: ProposeFromTextArgs; result: ProposeFromTextReport };
  resolve_graph: { args: ResolveGraphArgs; result: ResolvedGraph };
  /** Same, nodes as binary columns (v1.34.0, decode with `unpackResolvedGraph`). */
  resolve_graph_packed: { args: ResolveGraphArgs; result: ArrayBuffer | number[] };
  list_saved_graphs: { args: Record<string, never>; result: SavedGraph[] };
  save_graph: { args: SaveGraphArgs; result: SavedGraph };
  delete_saved_graph: { args: GraphIdArgs; result: boolean };
  export_saved_graph: { args: ExportGraphArgs; result: null };
  import_saved_graph: { args: PathArgs; result: SavedGraph };
  check_for_update: { args: Record<string, never>; result: UpdateInfo };
  /** Newer version found by this run's automatic check and not skipped, or null (v1.45.0). */
  pending_update: { args: Record<string, never>; result: UpdateInfo | null };
  plan_uninstall: { args: Record<string, never>; result: UninstallPlan };
  run_uninstall: { args: { keep_data: boolean }; result: UninstallReport };
  quit_app: { args: Record<string, never>; result: null };
  /** v1.49.0: opens the OS screen that removes the program (Windows Installed apps, macOS
   * Applications); `false` on Linux (package manager / AppImage file). */
  open_app_uninstaller: { args: Record<string, never>; result: boolean };
  list_memory_sources: { args: Record<string, never>; result: MemorySource[] };
  delete_memory_source: { args: { source_client: string | null }; result: DeleteSourceReport };
  dismiss_update: { args: { version: string }; result: null };
  open_update_page: { args: { url: string | null }; result: null };
  /** Download, verify and install the signed update (v1.31.0, `in_app` only). */
  install_update: { args: Record<string, never>; result: null };
  /** Restart into the freshly installed version (v1.31.0). */
  restart_app: { args: Record<string, never>; result: null };
  /** Bearer token for the local MCP HTTP endpoint (v1.32.0). */
  get_mcp_http_token: { args: Record<string, never>; result: string };
  /** PCA of the active branch's real embeddings (v1.32.0). */
  get_vector_map: { args: Record<string, never>; result: VectorMap };
  /** Saves it as a memory (optionally edited) through the normal write path. */
  accept_proposal: { args: AcceptProposalArgs; result: MemoryProposal };
  reject_proposal: { args: IdArgs; result: MemoryProposal };
  /** v1.51.0: archives the memory an accepted proposal created and marks it rejected. */
  undo_proposal: { args: IdArgs; result: MemoryProposal };
  /** Pairs of memories that look contradictory (v1.15.0). */
  find_conflicts: { args: void; result: ConflictPair[] };
  /** Moves memories/documents between folders (projects) (v1.18.0). */
  move_to_project: { args: MoveToProjectRequest; result: MoveReport };
  /** Deletes a folder/project, moving or deleting its contents (v1.19.0). Errors `conflict`
   * from `create_project` mean the name is taken. */
  delete_project: { args: DeleteProjectRequest; result: DeleteProjectReport };
  list_installed_themes: { args: void; result: InstalledTheme[] };
  get_theme_manifest: { args: ThemeIdArgs; result: ThemeManifest };
  ingest_paths: { args: IngestRequest; result: IngestReport };
  /** Re-chunks documents whose stored chunks start/end mid-word (v1.22.1). */
  rechunk_documents: { args: void; result: IngestReport };
  /** Cancels a running ingest/import by `IngestProgress.job_id`; `false` if not running. */
  cancel_ingest: { args: IdArgs; result: boolean };
  import_past_life: { args: PastLifeImportRequest; result: IngestReport };
  export_capsule: { args: CapsuleExportRequest; result: CapsuleManifest };
  import_capsule: { args: PathArgs; result: ImportReport };
  export_backup: { args: BackupExportRequest; result: BackupManifest };
  import_backup: { args: BackupImportRequest; result: ImportReport };
  swap_engine: { args: EngineSwapRequest; result: EngineSwapReport };
  /** Deletes an unused model (and its old vector index) and/or the Qdrant binaries; returns bytes freed. */
  remove_engine_artifacts: { args: RemoveEngineArtifactsArgs; result: number };
  get_storage_usage: { args: void; result: StorageUsage };
  build_web_context: { args: WebContextRequest; result: WebContext };
  submit_quick_note: { args: QuickNoteArgs; result: SaveOutcome };

  // Phase 3.5 — assistant
  list_providers: { args: void; result: AssistantProviders };
  save_provider: { args: SaveProviderArgs; result: AssistantProvider };
  delete_provider: { args: IdArgs; result: void };
  set_provider_key: { args: ProviderKeyArgs; result: void };
  test_provider: { args: IdArgs; result: void };
  list_provider_models: { args: IdArgs; result: string[] };
  assistant_send: { args: AssistantSendArgs; result: AssistantTurn };
  assistant_cancel: { args: IdArgs; result: boolean };
  assistant_list_conversations: { args: void; result: AssistantConversation[] };
  assistant_get_conversation: { args: IdArgs; result: AssistantHistory };
  assistant_delete_conversation: { args: IdArgs; result: void };
  assistant_rename_conversation: { args: { id: Uuid; title: string }; result: AssistantConversation };
  assistant_confirm_action: { args: IdArgs; result: AssistantAction };
  assistant_reject_action: { args: IdArgs; result: AssistantAction };
  assistant_undo_action: { args: IdArgs; result: AssistantAction };
  assistant_list_groups: { args: void; result: AssistantGroup[] };
}
export type IpcCommand = keyof IpcCommandMap;

// ============================================================================ frontend-only (3D)

/** Fixed anchor rendered by a layout (tree root, project hub, brain region...). */
export interface VirtualAnchor {
  id: string;
  label: string;
  position: Vec3;
  kind: "root" | "project" | "category" | "region" | "layer";
  color?: string;
}

export interface ProjectContainer {
  id: string;
  /** `null` = the global container. */
  projectId: Uuid | null;
  label: string;
  center: Vec3;
  radius: number;
  vectorCount: number;
  totalTokens: number;
  color: string;
}

export interface LayoutResult {
  nodePositions: Record<string, Vec3>;
  virtualAnchors?: VirtualAnchor[];
  structuralEdges?: Array<[string, string]>;
  projectContainers?: ProjectContainer[];
}

/** Pure layout function: same input => same output (no physics state between calls). */
export type LayoutFn = (input: {
  nodes: GraphNode[];
  edges: MemoryEdge[];
  projects: ProjectStats[];
  params: LayoutParams;
  sizeMetric: ClusterSizeMetric;
}) => LayoutResult;

/** Visual-only filter state of the Filter Dock (never affects MCP queries). */
export interface VisualFilters {
  sourceTypes: SourceType[];
  projectIds: Array<Uuid | null>;
  categories: MemoryCategory[];
  statuses: MemoryStatus[];
  onlyReusable: boolean;
  /** Draw replaced and archived versions too (UI-only; off by default, the map shows current memories). */
  showOldVersions: boolean;
  /** "Solo" isolation of a single chip, if any. */
  solo: { dimension: "source_type" | "project" | "category" | "status"; value: string } | null;
}

/** Pulse colors per operation (synaptic mode). */
export const OPERATION_COLORS: Record<TelemetryOperation, string> = {
  read: "#0047AB",
  reuse: "#8B5CF6",
  write: "#10B981",
  update: "#F59E0B",
  handoff: "#38BDF8",
  blocked_firewall: "#EF4444",
};
