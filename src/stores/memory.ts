import { create } from "zustand";
import { backendCall } from "@/lib/backend";
import { toStoreDisplayError, type DisplayError } from "@/lib/friendlyError";
import { IpcError } from "@/lib/ipc";
import { clearSourceDocCache } from "@/lib/sourceDocCache";
import {
  MEMORY_CATEGORIES,
  MEMORY_STATUSES,
  SOURCE_TYPES,
  type Branch,
  type EdgeType,
  type GraphData,
  type GraphNode,
  type GraphQuery,
  type IsoDateTime,
  type MemoryCategory,
  type MemoryChanged,
  type MemoryEdge,
  type MemoryStatus,
  type ProjectStats,
  type SourceType,
  type Uuid,
} from "@/types/contracts";
import { useSettingsStore } from "./settings";

type BaseGraphQuery = Omit<GraphQuery, "since">;

const DEFAULT_GRAPH_QUERY: BaseGraphQuery = {
  branch_id: null,
  include_archived: true,
  include_superseded: true,
  min_edge_weight: null,
  limit: null,
};

/**
 * Minimum spacing between consecutive background delta refreshes so rapid watcher / external DB
 * bursts never spin `get_graph` back-to-back or stack work on low-end CPUs.
 */
const BACKGROUND_DELTA_COOLDOWN_MS = 350;
const LARGE_GRAPH_DELTA_COOLDOWN_MS = 750;
const LARGE_GRAPH_NODE_THRESHOLD = 10_000;
/** Skip a stale background delta queued during a full load that just completed. */
const FULL_LOAD_SUBSUME_WINDOW_MS = 250;
/** Cap `memory_ids` retained on `lastMemoryChange` for bulk `created` events. */
const MAX_RETAINED_CREATED_CHANGE_IDS = 256;

const CANONICAL_SOURCE_TYPES = new Map<string, SourceType>(
  SOURCE_TYPES.map((value) => [value, value]),
);
const CANONICAL_CATEGORIES = new Map<string, MemoryCategory>(
  MEMORY_CATEGORIES.map((value) => [value, value]),
);
const CANONICAL_STATUSES = new Map<string, MemoryStatus>(
  MEMORY_STATUSES.map((value) => [value, value]),
);
const CANONICAL_EDGE_TYPES = new Map<string, EdgeType>([
  ["semantic", "semantic"],
  ["supersedes", "supersedes"],
  ["same_project", "same_project"],
]);

export type FocusRequestMode = "focus" | "highlight" | "filter";

export interface FocusRequestOptions {
  mode?: FocusRequestMode;
  moveCamera?: boolean;
  durationMs?: number;
  colorHex?: string;
  titleOverride?: string;
  selectOnResolve?: boolean;
  clearFiltersIfHidden?: boolean;
  retryOnNextGraphLoad?: boolean;
}

export interface CameraFocusRequest {
  nodeIds: Uuid[];
  nonce: number;
  mode: FocusRequestMode;
  moveCamera: boolean;
  durationMs: number;
  colorHex?: string;
  titleOverride?: string;
  selectOnResolve?: boolean;
  clearFiltersIfHidden?: boolean;
  retryOnNextGraphLoad?: boolean;
}

export interface LoadGraphOptions {
  /** Skip enqueueing node arrival animations for this graph load (e.g. snapshot restore, update, branch switch). */
  suppressArrivals?: boolean;
  /** Force a full graph reload (bypassing `lastAsOf` delta cursor). */
  forceFull?: boolean;
}

export interface GraphUpdateMeta {
  kind: "full" | "delta";
  revision: number;
  addedCount: number;
  updatedCount: number;
  removedCount: number;
}

export interface MemoryState {
  graph: GraphData | null;
  /** Shared O(1) node index built once per graph snapshot so views avoid duplicating Maps. */
  nodeById: ReadonlyMap<Uuid, GraphNode>;
  /** Cursor (`GraphData.as_of`) from the latest full or delta graph load for the active branch/filters. */
  lastAsOf: IsoDateTime | null;
  graphRevision: number;
  lastGraphUpdate: GraphUpdateMeta | null;
  memoryChangeVersion: number;
  lastMemoryChange: MemoryChanged | null;
  selectedNodeId: Uuid | null;
  selectedNodeIds: ReadonlySet<Uuid>;
  hoveredNodeId: Uuid | null;
  highlightedNodeIds: ReadonlySet<Uuid>;
  focusRequest: CameraFocusRequest | null;
  loading: boolean;
  error: DisplayError | null;
  isGraphRefreshInFlight: () => boolean;
  loadGraph: (query?: Partial<GraphQuery>, options?: LoadGraphOptions) => Promise<void>;
  refreshGraphDelta: (options?: { suppressArrivals?: boolean }) => Promise<void>;
  invalidateGraphCursor: () => void;
  recordMemoryChange: (payload: MemoryChanged) => void;
  consumePendingArrivalIds: (branchId?: Uuid | null, maxAgeMs?: number) => Set<Uuid>;
  clearPendingArrivalIds: () => void;
  setSelectedNodeId: (id: Uuid | null) => void;
  toggleNodeSelection: (id: Uuid) => void;
  setSelectedNodeIds: (ids: readonly Uuid[]) => void;
  clearMultiSelection: () => void;
  pruneSelectedNodes: (deletedIds: readonly Uuid[]) => void;
  setHoveredNodeId: (id: Uuid | null) => void;
  setHighlightedNodeIds: (ids: readonly Uuid[]) => void;
  requestFocusNodes: (ids: readonly Uuid[], options?: FocusRequestOptions) => void;
  clearFocusRequest: () => void;
}

let focusNonceCounter = 0;

/**
 * Pending arrival & arrival-suppression tracking across graph refetches, layout switches,
 * filter changes, and BrainCanvas/BrainScene remounts.
 *
 * Known nodes are tracked directly via `useMemoryStore.getState().nodeById` (no duplicate
 * 19k-entry `Set<Uuid>`).
 */
const PENDING_ARRIVAL_MAX_ENTRIES = 4_000;
const PENDING_ARRIVAL_DEFAULT_MAX_AGE_MS = 3_000;
const SUPPRESSED_ARRIVAL_TTL_MS = 15_000;
const SUPPRESSED_ARRIVAL_MAX_ENTRIES = 4_000;

interface PendingArrivalEntry {
  branchId: Uuid;
  addedAt: number;
}

interface PendingGraphRequest {
  query?: Partial<GraphQuery>;
  forceFull: boolean;
  suppressArrivals: boolean;
  isBackgroundDelta: boolean;
  enqueuedAt: number;
  resolvers: Array<() => void>;
}

const pendingArrivalEntries = new Map<Uuid, PendingArrivalEntry>();
const suppressedArrivalTimestamps = new Map<Uuid, number>();

let hasLoadedGraphBaseline = false;
let lastLoadedBranchId: Uuid | null = null;
let lastLoadedQueryScopeKey: string | null = null;
let activeQueryBase: BaseGraphQuery = { ...DEFAULT_GRAPH_QUERY };

// Strict single-flight serialization + cooldown: never run two `get_graph` requests in parallel
// and never spin background delta refreshes back-to-back during watcher/external bursts.
let graphRequestInFlight = false;
let queuedGraphRequest: PendingGraphRequest | null = null;
let cooldownTimerId: number | null = null;
let lastBackgroundRefreshDoneAt = 0;
let lastFullLoadDoneAt = 0;

const EMPTY_NODE_BY_ID: ReadonlyMap<Uuid, GraphNode> = new Map();

function serializeQueryScopeKey(query: BaseGraphQuery, semanticEdgeThreshold: number): string {
  return `${query.include_archived ? 1 : 0}:${query.include_superseded ? 1 : 0}:${query.min_edge_weight ?? ""}:${query.limit ?? ""}:${semanticEdgeThreshold}`;
}

function edgeCompositeKey(edge: MemoryEdge): string {
  return `${edge.source_id}\0${edge.target_id}\0${edge.edge_type}`;
}

function pruneTimestampMap(
  map: Map<Uuid, number>,
  now: number,
  ttlMs: number,
  maxEntries: number,
): void {
  if (map.size === 0) return;
  const cutoff = now - ttlMs;
  for (const [id, ts] of map.entries()) {
    if (ts < cutoff) {
      map.delete(id);
    }
  }
  if (map.size > maxEntries) {
    const overflow = map.size - maxEntries;
    let dropped = 0;
    for (const key of map.keys()) {
      map.delete(key);
      dropped += 1;
      if (dropped >= overflow) break;
    }
  }
}

function prunePendingArrivals(now: number, maxAgeMs: number): void {
  if (pendingArrivalEntries.size === 0) return;
  const cutoff = now - maxAgeMs;
  for (const [id, entry] of pendingArrivalEntries.entries()) {
    if (entry.addedAt < cutoff) {
      pendingArrivalEntries.delete(id);
    }
  }
  if (pendingArrivalEntries.size > PENDING_ARRIVAL_MAX_ENTRIES) {
    const overflow = pendingArrivalEntries.size - PENDING_ARRIVAL_MAX_ENTRIES;
    let dropped = 0;
    for (const key of pendingArrivalEntries.keys()) {
      pendingArrivalEntries.delete(key);
      dropped += 1;
      if (dropped >= overflow) break;
    }
  }
}

function internNodeStrings(
  node: GraphNode,
  canonicalBranchId: Uuid,
  projectIdTable: ReadonlyMap<Uuid, Uuid>,
  sourceDocTable: Map<Uuid, Uuid>,
): void {
  node.branch_id = canonicalBranchId;
  if (node.project_id !== null) {
    const canonicalProject = projectIdTable.get(node.project_id);
    if (canonicalProject !== undefined) {
      node.project_id = canonicalProject;
    }
  }
  if (node.source_doc_id !== null) {
    let canonicalDoc = sourceDocTable.get(node.source_doc_id);
    if (canonicalDoc === undefined) {
      canonicalDoc = node.source_doc_id;
      sourceDocTable.set(canonicalDoc, canonicalDoc);
    }
    node.source_doc_id = canonicalDoc;
  }
  const canonicalSource = CANONICAL_SOURCE_TYPES.get(node.source_type);
  if (canonicalSource !== undefined) node.source_type = canonicalSource;
  const canonicalCategory = CANONICAL_CATEGORIES.get(node.category);
  if (canonicalCategory !== undefined) node.category = canonicalCategory;
  const canonicalStatus = CANONICAL_STATUSES.get(node.status);
  if (canonicalStatus !== undefined) node.status = canonicalStatus;
}

function areGraphNodesEquivalent(a: GraphNode, b: GraphNode): boolean {
  if (
    a.updated_at !== b.updated_at ||
    a.project_id !== b.project_id ||
    a.source_doc_id !== b.source_doc_id ||
    a.source_type !== b.source_type ||
    a.category !== b.category ||
    a.status !== b.status ||
    a.confidence !== b.confidence ||
    a.is_core_pin !== b.is_core_pin ||
    a.is_reusable !== b.is_reusable ||
    a.is_encrypted !== b.is_encrypted ||
    a.reuse_count !== b.reuse_count ||
    a.hit_count !== b.hit_count ||
    a.relevance_score !== b.relevance_score ||
    a.chunk_tokens !== b.chunk_tokens ||
    a.superseded_by !== b.superseded_by ||
    a.preview !== b.preview
  ) {
    return false;
  }
  const pa = a.position;
  const pb = b.position;
  if (pa === pb) return true;
  if (!pa || !pb) return false;
  return pa[0] === pb[0] && pa[1] === pb[1] && pa[2] === pb[2];
}

function internEdgeStrings(edge: MemoryEdge, nodeById: ReadonlyMap<Uuid, GraphNode>): void {
  const srcNode = nodeById.get(edge.source_id);
  if (srcNode) edge.source_id = srcNode.id;
  const dstNode = nodeById.get(edge.target_id);
  if (dstNode) edge.target_id = dstNode.id;
  const canonicalType = CANONICAL_EDGE_TYPES.get(edge.edge_type);
  if (canonicalType !== undefined) edge.edge_type = canonicalType;
}

function buildProjectIdTable(projects: readonly ProjectStats[]): Map<Uuid, Uuid> {
  const map = new Map<Uuid, Uuid>();
  for (let i = 0; i < projects.length; i += 1) {
    const stat = projects[i];
    if (stat) map.set(stat.project.id, stat.project.id);
  }
  return map;
}

function areBranchesEqual(a: Branch, b: Branch): boolean {
  return (
    a.id === b.id &&
    a.name === b.name &&
    a.parent_branch_id === b.parent_branch_id &&
    a.is_active === b.is_active
  );
}

function areProjectStatsEqual(a: readonly ProjectStats[], b: readonly ProjectStats[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const pa = a[i];
    const pb = b[i];
    if (!pa || !pb) return false;
    if (
      pa.vector_count !== pb.vector_count ||
      pa.total_tokens !== pb.total_tokens ||
      pa.reusable_count !== pb.reusable_count ||
      pa.project.id !== pb.project.id ||
      pa.project.name !== pb.project.name ||
      pa.project.root_path !== pb.project.root_path ||
      pa.project.color_hex !== pb.project.color_hex ||
      pa.project.is_archived !== pb.project.is_archived ||
      pa.project.updated_at !== pb.project.updated_at
    ) {
      return false;
    }
  }
  return true;
}

function resolveEffectiveBaseQuery(
  query: Partial<GraphQuery> | undefined,
  forceFull: boolean,
  currentGraph: GraphData | null,
): BaseGraphQuery {
  const hasExplicitBranch = query !== undefined && "branch_id" in query;
  const branchId = hasExplicitBranch
    ? (query.branch_id ?? null)
    : forceFull
      ? null
      : (currentGraph?.branch.id ?? activeQueryBase.branch_id ?? null);

  return {
    branch_id: branchId,
    include_archived: query?.include_archived ?? activeQueryBase.include_archived,
    include_superseded: query?.include_superseded ?? activeQueryBase.include_superseded,
    min_edge_weight:
      query !== undefined && "min_edge_weight" in query
        ? (query.min_edge_weight ?? null)
        : activeQueryBase.min_edge_weight,
    limit:
      query !== undefined && "limit" in query
        ? (query.limit ?? null)
        : activeQueryBase.limit,
  };
}

function mergeQueuedQuery(
  prev: Partial<GraphQuery> | undefined,
  next: Partial<GraphQuery> | undefined,
): Partial<GraphQuery> | undefined {
  if (!prev) return next ? { ...next } : undefined;
  if (!next) return prev;
  return { ...prev, ...next };
}

function isCursorInvalidError(err: unknown): boolean {
  return err instanceof IpcError && err.kind === "invalid_input";
}

function clearCooldownTimer(): void {
  if (cooldownTimerId !== null) {
    window.clearTimeout(cooldownTimerId);
    cooldownTimerId = null;
  }
}

export const useMemoryStore = create<MemoryState>((set, get) => {
  const applyFullGraphResponse = (
    graph: GraphData,
    effectiveBase: BaseGraphQuery,
    queryScopeKey: string,
    suppressArrivals: boolean,
  ): void => {
    const now = performance.now();
    pruneTimestampMap(
      suppressedArrivalTimestamps,
      now,
      SUPPRESSED_ARRIVAL_TTL_MS,
      SUPPRESSED_ARRIVAL_MAX_ENTRIES,
    );
    prunePendingArrivals(now, PENDING_ARRIVAL_DEFAULT_MAX_AGE_MS);

    const prevState = get();
    const prevNodeById = prevState.nodeById;
    const isFirstLoad = !hasLoadedGraphBaseline;
    const branchChanged = lastLoadedBranchId !== null && lastLoadedBranchId !== graph.branch.id;
    const queryScopeChanged =
      lastLoadedQueryScopeKey !== null && lastLoadedQueryScopeKey !== queryScopeKey;

    const shouldDiffArrivals =
      !isFirstLoad && !branchChanged && !queryScopeChanged && !suppressArrivals;

    // Any node participating in a `supersedes` edge is an updated/superseded replacement, not a new creation
    let supersedesNodeIds: Set<Uuid> | null = null;
    if (shouldDiffArrivals && graph.edges.length > 0) {
      for (let i = 0; i < graph.edges.length; i += 1) {
        const edge = graph.edges[i];
        if (edge && edge.edge_type === "supersedes") {
          if (!supersedesNodeIds) supersedesNodeIds = new Set<Uuid>();
          supersedesNodeIds.add(edge.source_id);
          supersedesNodeIds.add(edge.target_id);
        }
      }
    }

    if (!shouldDiffArrivals) {
      pendingArrivalEntries.clear();
    }
    if (branchChanged) {
      clearSourceDocCache();
    }

    const projectIdTable = buildProjectIdTable(graph.projects);
    const sourceDocTable = new Map<Uuid, Uuid>();
    const canonicalBranchId = graph.branch.id;

    const nextNodeById = new Map<Uuid, GraphNode>();
    let addedCount = 0;
    let updatedCount = 0;

    for (let i = 0; i < graph.nodes.length; i += 1) {
      const incoming = graph.nodes[i];
      if (!incoming) continue;

      internNodeStrings(incoming, canonicalBranchId, projectIdTable, sourceDocTable);

      const prevNode = branchChanged ? undefined : prevNodeById.get(incoming.id);
      if (prevNode === undefined) {
        addedCount += 1;
        if (
          shouldDiffArrivals &&
          incoming.status === "active" &&
          !suppressedArrivalTimestamps.has(incoming.id) &&
          !(supersedesNodeIds !== null && supersedesNodeIds.has(incoming.id))
        ) {
          pendingArrivalEntries.set(incoming.id, {
            branchId: canonicalBranchId,
            addedAt: now,
          });
        }
        nextNodeById.set(incoming.id, incoming);
      } else if (areGraphNodesEquivalent(prevNode, incoming)) {
        // Reuse identical object reference on full reload to avoid churn & let the parsed duplicate die in nursery GC
        graph.nodes[i] = prevNode;
        nextNodeById.set(prevNode.id, prevNode);
      } else {
        updatedCount += 1;
        incoming.id = prevNode.id;
        nextNodeById.set(incoming.id, incoming);
      }
    }

    // Intern edge endpoint UUID strings to share pointers with `nextNodeById` (saves ~20+ MB on 100k edges)
    for (let i = 0; i < graph.edges.length; i += 1) {
      const edge = graph.edges[i];
      if (edge) internEdgeStrings(edge, nextNodeById);
    }

    if (shouldDiffArrivals) {
      prunePendingArrivals(now, PENDING_ARRIVAL_DEFAULT_MAX_AGE_MS);
    }

    const removedCount = branchChanged
      ? 0
      : Math.max(0, prevNodeById.size - (nextNodeById.size - addedCount));

    hasLoadedGraphBaseline = true;
    lastLoadedBranchId = canonicalBranchId;
    lastLoadedQueryScopeKey = queryScopeKey;
    activeQueryBase = {
      branch_id: effectiveBase.branch_id,
      include_archived: effectiveBase.include_archived,
      include_superseded: effectiveBase.include_superseded,
      min_edge_weight: effectiveBase.min_edge_weight,
      limit: effectiveBase.limit,
    };
    lastFullLoadDoneAt = now;
    lastBackgroundRefreshDoneAt = now;

    set((state) => {
      const nextRevision = state.graphRevision + 1;
      const nextSelectedSingle =
        state.selectedNodeId && !nextNodeById.has(state.selectedNodeId)
          ? null
          : state.selectedNodeId;
      const nextHovered =
        state.hoveredNodeId && !nextNodeById.has(state.hoveredNodeId)
          ? null
          : state.hoveredNodeId;
      let nextMulti = state.selectedNodeIds;
      if (state.selectedNodeIds.size > 0) {
        let changed = false;
        const pruned = new Set<Uuid>();
        for (const id of state.selectedNodeIds) {
          if (nextNodeById.has(id)) pruned.add(id);
          else changed = true;
        }
        if (changed) nextMulti = pruned;
      }
      return {
        graph,
        nodeById: nextNodeById,
        lastAsOf: graph.as_of,
        graphRevision: nextRevision,
        lastGraphUpdate: {
          kind: "full",
          revision: nextRevision,
          addedCount,
          updatedCount,
          removedCount,
        },
        selectedNodeId: nextSelectedSingle,
        selectedNodeIds: nextMulti,
        hoveredNodeId: nextHovered,
        loading: false,
        error: null,
      };
    });
  };

  const applyDeltaGraphResponse = (
    currentGraph: GraphData,
    currentNodeById: ReadonlyMap<Uuid, GraphNode>,
    delta: GraphData,
    suppressArrivals: boolean,
  ): void => {
    const hasNodeChanges = delta.nodes.length > 0;
    const hasRemovedChanges = delta.removed_ids.length > 0;
    const hasEdgeChanges = delta.edges.length > 0;
    const projectsChanged = !areProjectStatsEqual(currentGraph.projects, delta.projects);
    const branchChanged = !areBranchesEqual(currentGraph.branch, delta.branch);

    const now = performance.now();
    lastBackgroundRefreshDoneAt = now;

    // No-op delta: advance `lastAsOf` without triggering a 3D re-render or layout update
    if (
      !hasNodeChanges &&
      !hasRemovedChanges &&
      !hasEdgeChanges &&
      !projectsChanged &&
      !branchChanged
    ) {
      set((state) =>
        state.lastAsOf === delta.as_of && state.error === null && !state.loading
          ? state
          : { lastAsOf: delta.as_of, loading: false, error: null },
      );
      return;
    }

    // Metadata-only delta (project stats or branch label changed; 0 node/edge changes):
    // reuse existing nodes, edges, and `nodeById` verbatim with zero O(N)/O(E) allocations.
    if (!hasNodeChanges && !hasRemovedChanges && !hasEdgeChanges) {
      const mergedGraph: GraphData = {
        nodes: currentGraph.nodes,
        edges: currentGraph.edges,
        projects: projectsChanged ? delta.projects : currentGraph.projects,
        branch: branchChanged ? delta.branch : currentGraph.branch,
        removed_ids: [],
        as_of: delta.as_of,
      };
      set((state) => {
        const nextRevision = state.graphRevision + 1;
        return {
          graph: mergedGraph,
          lastAsOf: delta.as_of,
          graphRevision: nextRevision,
          lastGraphUpdate: {
            kind: "delta",
            revision: nextRevision,
            addedCount: 0,
            updatedCount: 0,
            removedCount: 0,
          },
          loading: false,
          error: null,
        };
      });
      return;
    }

    pruneTimestampMap(
      suppressedArrivalTimestamps,
      now,
      SUPPRESSED_ARRIVAL_TTL_MS,
      SUPPRESSED_ARRIVAL_MAX_ENTRIES,
    );
    prunePendingArrivals(now, PENDING_ARRIVAL_DEFAULT_MAX_AGE_MS);

    const canonicalBranchId = delta.branch.id;
    const projectIdTable = buildProjectIdTable(delta.projects);
    const sourceDocTable = new Map<Uuid, Uuid>();

    const upsertedById = new Map<Uuid, GraphNode>();
    for (let i = 0; i < delta.nodes.length; i += 1) {
      const node = delta.nodes[i];
      if (!node) continue;
      internNodeStrings(node, canonicalBranchId, projectIdTable, sourceDocTable);
      const existing = currentNodeById.get(node.id);
      if (existing) {
        node.id = existing.id;
      }
      upsertedById.set(node.id, node);
    }

    const removedSet = new Set<Uuid>();
    for (let i = 0; i < delta.removed_ids.length; i += 1) {
      const id = delta.removed_ids[i];
      if (id && !upsertedById.has(id)) {
        removedSet.add(id);
      }
    }

    let addedCount = 0;
    let updatedCount = 0;
    let removedCount = 0;

    // Preserve existing node ordering/indices for unchanged & updated nodes, append new nodes
    let nextNodes = currentGraph.nodes;
    let nextNodeById: ReadonlyMap<Uuid, GraphNode> = currentNodeById;

    if (hasNodeChanges || hasRemovedChanges) {
      const rebuiltNodes: GraphNode[] = [];
      for (let i = 0; i < currentGraph.nodes.length; i += 1) {
        const existing = currentGraph.nodes[i];
        if (!existing) continue;
        if (removedSet.has(existing.id)) {
          removedCount += 1;
          continue;
        }
        const updated = upsertedById.get(existing.id);
        if (updated) {
          updatedCount += 1;
          rebuiltNodes.push(updated);
        } else {
          rebuiltNodes.push(existing);
        }
      }

      for (const node of upsertedById.values()) {
        if (!currentNodeById.has(node.id)) {
          addedCount += 1;
          rebuiltNodes.push(node);
        }
      }

      const mutableNodeById = new Map<Uuid, GraphNode>(currentNodeById);
      for (const id of removedSet) {
        mutableNodeById.delete(id);
      }
      for (const [id, node] of upsertedById) {
        mutableNodeById.set(id, node);
      }

      nextNodes = rebuiltNodes;
      nextNodeById = mutableNodeById;
    }

    // Merge edges per CONTRACTS.md § Graph deltas WITHOUT allocating composite keys for all
    // unchanged edges: filter out edges incident to `removedSet`/`upsertedById` in one fast pass,
    // then deduplicate only `delta.edges`.
    let nextEdges = currentGraph.edges;
    if (hasNodeChanges || hasRemovedChanges || hasEdgeChanges) {
      const survivingEdges: MemoryEdge[] = [];
      for (let i = 0; i < currentGraph.edges.length; i += 1) {
        const edge = currentGraph.edges[i];
        if (!edge) continue;
        if (
          removedSet.has(edge.source_id) ||
          removedSet.has(edge.target_id) ||
          upsertedById.has(edge.source_id) ||
          upsertedById.has(edge.target_id)
        ) {
          continue;
        }
        survivingEdges.push(edge);
      }

      if (delta.edges.length > 0) {
        const deltaEdgeKeys = new Set<string>();
        let survivingEdgeKeys: Set<string> | null = null;

        for (let i = 0; i < delta.edges.length; i += 1) {
          const edge = delta.edges[i];
          if (!edge) continue;
          if (!nextNodeById.has(edge.source_id) || !nextNodeById.has(edge.target_id)) {
            continue;
          }
          internEdgeStrings(edge, nextNodeById);
          const key = edgeCompositeKey(edge);
          if (deltaEdgeKeys.has(key)) continue;

          // Any edge touching an upserted node was already stripped from `survivingEdges`.
          // Only check `survivingEdges` in the defensive case where neither endpoint was upserted.
          if (!upsertedById.has(edge.source_id) && !upsertedById.has(edge.target_id)) {
            if (!survivingEdgeKeys) {
              survivingEdgeKeys = new Set<string>();
              for (let s = 0; s < survivingEdges.length; s += 1) {
                const existingEdge = survivingEdges[s];
                if (existingEdge) survivingEdgeKeys.add(edgeCompositeKey(existingEdge));
              }
            }
            if (survivingEdgeKeys.has(key)) continue;
          }

          deltaEdgeKeys.add(key);
          survivingEdges.push(edge);
        }
      }

      nextEdges = survivingEdges;
    }

    // Track arrivals for genuinely new active nodes (excluding supersedes replacements)
    let supersedesNodeIds: Set<Uuid> | null = null;
    if (!suppressArrivals && delta.edges.length > 0) {
      for (let i = 0; i < delta.edges.length; i += 1) {
        const edge = delta.edges[i];
        if (edge && edge.edge_type === "supersedes") {
          if (!supersedesNodeIds) supersedesNodeIds = new Set<Uuid>();
          supersedesNodeIds.add(edge.source_id);
          supersedesNodeIds.add(edge.target_id);
        }
      }
    }

    for (const id of removedSet) {
      pendingArrivalEntries.delete(id);
    }

    if (!suppressArrivals && addedCount > 0) {
      for (const node of upsertedById.values()) {
        if (
          !currentNodeById.has(node.id) &&
          node.status === "active" &&
          !suppressedArrivalTimestamps.has(node.id) &&
          !(supersedesNodeIds !== null && supersedesNodeIds.has(node.id))
        ) {
          pendingArrivalEntries.set(node.id, {
            branchId: canonicalBranchId,
            addedAt: now,
          });
        }
      }
      prunePendingArrivals(now, PENDING_ARRIVAL_DEFAULT_MAX_AGE_MS);
    }

    const mergedGraph: GraphData = {
      nodes: nextNodes,
      edges: nextEdges,
      projects: projectsChanged ? delta.projects : currentGraph.projects,
      branch: branchChanged ? delta.branch : currentGraph.branch,
      removed_ids: [],
      as_of: delta.as_of,
    };

    set((state) => {
      const nextRevision = state.graphRevision + 1;
      const nextSelectedSingle =
        state.selectedNodeId && removedSet.has(state.selectedNodeId) ? null : state.selectedNodeId;
      const nextHovered =
        state.hoveredNodeId && removedSet.has(state.hoveredNodeId) ? null : state.hoveredNodeId;
      let nextMulti = state.selectedNodeIds;
      if (removedSet.size > 0 && state.selectedNodeIds.size > 0) {
        let changed = false;
        const pruned = new Set<Uuid>();
        for (const id of state.selectedNodeIds) {
          if (!removedSet.has(id)) pruned.add(id);
          else changed = true;
        }
        if (changed) nextMulti = pruned;
      }
      return {
        graph: mergedGraph,
        nodeById: nextNodeById,
        lastAsOf: delta.as_of,
        graphRevision: nextRevision,
        lastGraphUpdate: {
          kind: "delta",
          revision: nextRevision,
          addedCount,
          updatedCount,
          removedCount,
        },
        selectedNodeId: nextSelectedSingle,
        selectedNodeIds: nextMulti,
        hoveredNodeId: nextHovered,
        loading: false,
        error: null,
      };
    });
  };

  const executeFullLoad = async (
    effectiveBase: BaseGraphQuery,
    queryScopeKey: string,
    suppressArrivals: boolean,
  ): Promise<void> => {
    const fullQuery: GraphQuery = { ...effectiveBase, since: null };
    const graph = await backendCall("get_graph", fullQuery);
    applyFullGraphResponse(graph, effectiveBase, queryScopeKey, suppressArrivals);
  };

  const executeGraphRequest = async (req: PendingGraphRequest): Promise<void> => {
    const state = get();
    const currentGraph = state.graph;
    const currentNodeById = state.nodeById;
    const currentLastAsOf = state.lastAsOf;

    // Skip stale background delta that was queued while a full graph load was already completing
    if (
      req.isBackgroundDelta &&
      currentGraph !== null &&
      lastFullLoadDoneAt > 0 &&
      req.enqueuedAt <= lastFullLoadDoneAt &&
      performance.now() - lastFullLoadDoneAt < FULL_LOAD_SUBSUME_WINDOW_MS
    ) {
      return;
    }

    // Only toggle `loading` on initial load when no graph is rendered yet,
    // avoiding a double re-render across all graph subscribers on background refreshes.
    if (currentGraph === null) {
      set({ loading: true, error: null });
    } else if (state.error !== null) {
      set({ error: null });
    }

    const effectiveBase = resolveEffectiveBaseQuery(req.query, req.forceFull, currentGraph);
    const semanticEdgeThreshold =
      useSettingsStore.getState().settings.search.semantic_edge_threshold;
    const queryScopeKey = serializeQueryScopeKey(effectiveBase, semanticEdgeThreshold);

    const branchMatches =
      currentGraph !== null &&
      lastLoadedBranchId !== null &&
      (effectiveBase.branch_id === null || effectiveBase.branch_id === lastLoadedBranchId);
    const scopeMatches =
      lastLoadedQueryScopeKey !== null && lastLoadedQueryScopeKey === queryScopeKey;

    const canUseDelta =
      !req.forceFull &&
      currentGraph !== null &&
      currentLastAsOf !== null &&
      effectiveBase.limit === null &&
      branchMatches &&
      scopeMatches;

    if (canUseDelta) {
      let branchChangedOnServer = false;
      try {
        const deltaQuery: GraphQuery = {
          ...effectiveBase,
          branch_id: currentGraph.branch.id,
          since: currentLastAsOf,
        };
        const delta = await backendCall("get_graph", deltaQuery);

        // Branch changed underneath us -> fall back to full load after releasing `delta`
        if (delta.branch.id !== currentGraph.branch.id) {
          branchChangedOnServer = true;
        } else {
          // Per CONTRACTS.md § Graph deltas, every delta response is complete for the branch;
          // apply it directly in memory without throwing it away for a redundant full reload.
          applyDeltaGraphResponse(currentGraph, currentNodeById, delta, req.suppressArrivals);
          return;
        }
      } catch (deltaErr: unknown) {
        // Only fall back to a full load when the server rejected the delta cursor (`invalid_input`).
        // Transient storage/busy/timeout errors (e.g. post-ingest WAL checkpoint) keep the current
        // graph and cursor intact instead of triggering a heavy full 19k-node reload loop.
        if (!isCursorInvalidError(deltaErr)) {
          lastBackgroundRefreshDoneAt = performance.now();
          if (currentGraph === null) {
            set({ loading: false, error: toStoreDisplayError(deltaErr, "get_graph") });
          }
          return;
        }
        try {
          await executeFullLoad(effectiveBase, queryScopeKey, req.suppressArrivals);
          return;
        } catch (fullErr: unknown) {
          set({ loading: false, error: toStoreDisplayError(fullErr, "get_graph") });
          return;
        }
      }

      if (branchChangedOnServer) {
        try {
          await executeFullLoad({ ...effectiveBase, branch_id: null }, queryScopeKey, true);
        } catch (fullErr: unknown) {
          set({ loading: false, error: toStoreDisplayError(fullErr, "get_graph") });
        }
        return;
      }
    }

    try {
      await executeFullLoad(effectiveBase, queryScopeKey, req.suppressArrivals);
    } catch (err: unknown) {
      set({ loading: false, error: toStoreDisplayError(err, "get_graph") });
    }
  };

  const drainNextQueuedRequest = () => {
    clearCooldownTimer();
    if (graphRequestInFlight) return;
    const next = queuedGraphRequest;
    if (!next) return;
    queuedGraphRequest = null;

    if (next.isBackgroundDelta) {
      const nodeCount = get().graph?.nodes.length ?? 0;
      const minGapMs =
        nodeCount >= LARGE_GRAPH_NODE_THRESHOLD
          ? LARGE_GRAPH_DELTA_COOLDOWN_MS
          : BACKGROUND_DELTA_COOLDOWN_MS;
      const elapsed = performance.now() - lastBackgroundRefreshDoneAt;
      if (lastBackgroundRefreshDoneAt > 0 && elapsed < minGapMs) {
        queuedGraphRequest = next;
        cooldownTimerId = window.setTimeout(() => {
          cooldownTimerId = null;
          drainNextQueuedRequest();
        }, Math.ceil(minGapMs - elapsed));
        return;
      }
    }

    graphRequestInFlight = true;
    void (async () => {
      try {
        await executeGraphRequest(next);
      } finally {
        for (const done of next.resolvers) {
          done();
        }
        graphRequestInFlight = false;
        if (queuedGraphRequest !== null) {
          drainNextQueuedRequest();
        }
      }
    })();
  };

  const enqueueGraphRequest = (
    query?: Partial<GraphQuery>,
    options?: LoadGraphOptions,
  ): Promise<void> => {
    const forceFull = Boolean(options?.forceFull);
    const suppressArrivals = Boolean(options?.suppressArrivals);
    const isBackgroundDelta = !forceFull && query === undefined;
    const now = performance.now();

    return new Promise<void>((resolve) => {
      if (queuedGraphRequest) {
        const nextForceFull = queuedGraphRequest.forceFull || forceFull;
        const nextSuppress = forceFull
          ? suppressArrivals
          : queuedGraphRequest.forceFull
            ? queuedGraphRequest.suppressArrivals
            : queuedGraphRequest.suppressArrivals && suppressArrivals;
        queuedGraphRequest = {
          query: mergeQueuedQuery(queuedGraphRequest.query, query),
          forceFull: nextForceFull,
          suppressArrivals: nextSuppress,
          isBackgroundDelta: queuedGraphRequest.isBackgroundDelta && isBackgroundDelta,
          enqueuedAt: now,
          resolvers: [...queuedGraphRequest.resolvers, resolve],
        };
      } else {
        queuedGraphRequest = {
          query: query ? { ...query } : undefined,
          forceFull,
          suppressArrivals,
          isBackgroundDelta,
          enqueuedAt: now,
          resolvers: [resolve],
        };
      }

      // Urgent/explicit loads bypass any pending background cooldown timer immediately
      if (!isBackgroundDelta && cooldownTimerId !== null) {
        clearCooldownTimer();
      }

      if (!graphRequestInFlight && cooldownTimerId === null) {
        drainNextQueuedRequest();
      }
    });
  };

  return {
    graph: null,
    nodeById: EMPTY_NODE_BY_ID,
    lastAsOf: null,
    graphRevision: 0,
    lastGraphUpdate: null,
    memoryChangeVersion: 0,
    lastMemoryChange: null,
    selectedNodeId: null,
    selectedNodeIds: new Set<Uuid>(),
    hoveredNodeId: null,
    highlightedNodeIds: new Set<Uuid>(),
    focusRequest: null,
    loading: false,
    error: null,

    isGraphRefreshInFlight: () => graphRequestInFlight,

    recordMemoryChange: (payload) => {
      if (payload.memory_ids.length > 0) {
        const now = performance.now();
        if (
          payload.kind === "updated" ||
          payload.kind === "superseded" ||
          payload.kind === "archived" ||
          payload.kind === "restored"
        ) {
          for (let i = 0; i < payload.memory_ids.length; i += 1) {
            const id = payload.memory_ids[i];
            if (!id) continue;
            suppressedArrivalTimestamps.set(id, now);
            pendingArrivalEntries.delete(id);
          }
          pruneTimestampMap(
            suppressedArrivalTimestamps,
            now,
            SUPPRESSED_ARRIVAL_TTL_MS,
            SUPPRESSED_ARRIVAL_MAX_ENTRIES,
          );
        } else if (payload.kind === "deleted") {
          for (let i = 0; i < payload.memory_ids.length; i += 1) {
            const id = payload.memory_ids[i];
            if (!id) continue;
            pendingArrivalEntries.delete(id);
          }
        }
      }

      const retainedChange: MemoryChanged =
        payload.kind === "created" && payload.memory_ids.length > MAX_RETAINED_CREATED_CHANGE_IDS
          ? { kind: payload.kind, memory_ids: [], source_client: payload.source_client }
          : payload;

      set((state) => ({
        memoryChangeVersion: state.memoryChangeVersion + 1,
        lastMemoryChange: retainedChange,
      }));
    },

    consumePendingArrivalIds: (branchId = null, maxAgeMs = PENDING_ARRIVAL_DEFAULT_MAX_AGE_MS) => {
      const result = new Set<Uuid>();
      if (pendingArrivalEntries.size === 0) return result;
      const cutoff = performance.now() - maxAgeMs;
      for (const [id, entry] of pendingArrivalEntries.entries()) {
        if (entry.addedAt >= cutoff && (branchId === null || entry.branchId === branchId)) {
          result.add(id);
        }
      }
      pendingArrivalEntries.clear();
      return result;
    },

    clearPendingArrivalIds: () => {
      pendingArrivalEntries.clear();
    },

    loadGraph: (query, options) => enqueueGraphRequest(query, options),

    refreshGraphDelta: (options) =>
      enqueueGraphRequest(undefined, {
        forceFull: false,
        suppressArrivals: options?.suppressArrivals,
      }),

    invalidateGraphCursor: () => {
      lastLoadedQueryScopeKey = null;
      set((state) => (state.lastAsOf === null ? state : { lastAsOf: null }));
    },

    setSelectedNodeId: (selectedNodeId) =>
      set((state) => ({
        selectedNodeId,
        selectedNodeIds: state.selectedNodeIds.size > 0 ? new Set<Uuid>() : state.selectedNodeIds,
      })),

    toggleNodeSelection: (id) =>
      set((state) => {
        const next = new Set<Uuid>(state.selectedNodeIds);
        // Seed from active single selection when entering multi-select with Shift/Ctrl+click
        if (next.size === 0 && state.selectedNodeId && state.selectedNodeId !== id) {
          next.add(state.selectedNodeId);
        }
        if (next.has(id)) {
          next.delete(id);
        } else {
          next.add(id);
        }
        return {
          selectedNodeIds: next,
          selectedNodeId: next.size > 0 ? null : state.selectedNodeId,
        };
      }),

    setSelectedNodeIds: (ids) =>
      set(() => {
        const next = new Set(ids.filter(Boolean));
        return {
          selectedNodeIds: next,
          selectedNodeId: null,
        };
      }),

    clearMultiSelection: () =>
      set((state) =>
        state.selectedNodeIds.size === 0 ? state : { selectedNodeIds: new Set<Uuid>() },
      ),

    pruneSelectedNodes: (deletedIds) =>
      set((state) => {
        if (deletedIds.length === 0) return state;
        const deletedSet = new Set(deletedIds);
        const nextSingle =
          state.selectedNodeId && deletedSet.has(state.selectedNodeId)
            ? null
            : state.selectedNodeId;
        let nextMulti = state.selectedNodeIds;
        if (state.selectedNodeIds.size > 0) {
          let changed = false;
          const filtered = new Set<Uuid>();
          for (const id of state.selectedNodeIds) {
            if (!deletedSet.has(id)) filtered.add(id);
            else changed = true;
          }
          if (changed) nextMulti = filtered;
        }
        if (nextSingle === state.selectedNodeId && nextMulti === state.selectedNodeIds) {
          return state;
        }
        return { selectedNodeId: nextSingle, selectedNodeIds: nextMulti };
      }),

    setHoveredNodeId: (hoveredNodeId) => set({ hoveredNodeId }),
    setHighlightedNodeIds: (ids) =>
      set((state) => {
        const next = new Set(ids);
        if (next.size === state.highlightedNodeIds.size) {
          let same = true;
          for (const id of next) {
            if (!state.highlightedNodeIds.has(id)) {
              same = false;
              break;
            }
          }
          if (same) return state;
        }
        return { highlightedNodeIds: next };
      }),
    requestFocusNodes: (ids, options) => {
      const uniqueSet = new Set<Uuid>();
      for (let i = 0; i < ids.length; i += 1) {
        const id = ids[i];
        if (id) uniqueSet.add(id);
      }
      if (uniqueSet.size === 0) return;
      const unique = Array.from(uniqueSet);
      focusNonceCounter += 1;
      const mode: FocusRequestMode = options?.mode ?? "focus";
      set({
        focusRequest: {
          nodeIds: unique,
          nonce: focusNonceCounter,
          mode,
          moveCamera: options?.moveCamera ?? mode !== "highlight",
          durationMs: options?.durationMs ?? 4000,
          colorHex: options?.colorHex,
          titleOverride: options?.titleOverride,
          selectOnResolve: options?.selectOnResolve,
          clearFiltersIfHidden: options?.clearFiltersIfHidden,
          retryOnNextGraphLoad: options?.retryOnNextGraphLoad,
        },
      });
    },
    clearFocusRequest: () => set({ focusRequest: null }),
  };
});
