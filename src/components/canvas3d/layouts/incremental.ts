import { GENERAL_FOLDER_COLOR, resolveProjectColor } from "@/lib/projects";
import {
  MEMORY_CATEGORIES,
  type ClusterSizeMetric,
  type GraphNode,
  type LayoutParams,
  type LayoutResult,
  type LayoutType,
  type MemoryCategory,
  type ProjectContainer,
  type ProjectStats,
  type Uuid,
  type Vec3,
  type VirtualAnchor,
} from "@/types/contracts";
import { brainLayout } from "./brain";
import { galaxyLayout } from "./galaxy";

const GLOBAL_KEY = "__global__";
const GLOBAL_COLOR = GENERAL_FOLDER_COLOR;
const MAX_TREE_LEAF_STRUCTURAL_EDGES = 1500;

const CATEGORY_TO_INDEX = new Map<MemoryCategory, number>(
  MEMORY_CATEGORIES.map((cat, idx) => [cat, idx]),
);

const FLAG_CORE_PIN = 1;
const FLAG_REUSABLE = 2;
const FLAG_HAS_POSITION = 4;

// Shared single-float view for zero-allocation float->u32 bit hashing
const scratchF32 = new Float32Array(1);
const scratchU32 = new Uint32Array(scratchF32.buffer);

/**
 * Compact, zero-preview columnar representation of nodes transferred to `layoutWorker.ts`.
 * Strips `preview`, `edges`, timestamps, and every non-layout field so worker transfers never
 * duplicate multi-megabyte node/edge JS object graphs in the Worker's JSC heap.
 */
export interface PackedLayoutNodes {
  ids: Uuid[];
  projectTable: Uuid[];
  /** Index into `projectTable`, or `-1` for `project_id === null`. */
  projectIdx: Int32Array;
  /** Index into `MEMORY_CATEGORIES`. */
  categoryIdx: Uint8Array;
  /** Bitmask: 1 = `is_core_pin`, 2 = `is_reusable`, 4 = `position !== null`. */
  flags: Uint8Array;
  chunkTokens: Int32Array;
  /** Present only for `galaxy` layout: flat `[x, y, z, ...]` of length `ids.length * 3`. */
  cachedPositions?: Float32Array;
}

/**
 * Compact flat-buffer layout baseline stored in a single ref in `BrainScene`.
 * Replaces 19k-entry `Record<Uuid, Vec3>` JS dictionaries and `Map<Uuid, string>`
 * fingerprint caches with flat `Float32Array` + `Uint32Array` buffers (~300 KB at 19k nodes).
 */
export interface CompactLayoutBaseline {
  layoutKey: string;
  transitionKey: string;
  branchId: Uuid;
  signature: string;
  count: number;
  positions: Float32Array;
  fingerprints: Uint32Array;
  idToSlot: Map<Uuid, number>;
  projectContainers?: ProjectContainer[];
  virtualAnchors?: VirtualAnchor[];
  structuralEdges?: Array<[string, string]>;
}

export interface IncrementalLayoutDeltaInput {
  layoutType: Exclude<LayoutType, "custom_mesh">;
  dirtyNodes: GraphNode[];
  removedIds: Uuid[];
  totalNodeCount: number;
  projects: ProjectStats[];
  params: LayoutParams;
  sizeMetric: ClusterSizeMetric;
  existingContainers?: ProjectContainer[];
  existingAnchors?: VirtualAnchor[];
  layerNodeCounts?: number[];
}

export interface IncrementalLayoutDeltaOutput {
  deltaPositions: Record<Uuid, Vec3>;
  appendedStructuralEdges?: Array<[string, string]>;
}

/** Fast deterministic 32-bit FNV-1a hash returning [0, 1). */
function hash01(input: string, salt: number): number {
  let h = (2166136261 ^ salt) >>> 0;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return (h >>> 0) / 4294967296;
}

function hashU32(input: string, salt: number): number {
  let h = (2166136261 ^ salt) >>> 0;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

function mixU32(h: number, value: number): number {
  return Math.imul((h ^ (value >>> 0)) >>> 0, 16777619) >>> 0;
}

function mixFloat(h: number, value: number): number {
  scratchF32[0] = value;
  return mixU32(h, scratchU32[0] ?? 0);
}

function mixString(h: number, value: string): number {
  let acc = h >>> 0;
  for (let i = 0; i < value.length; i += 1) {
    acc ^= value.charCodeAt(i);
    acc = Math.imul(acc, 16777619) >>> 0;
  }
  return acc;
}

function classifyNeuralLayer(node: GraphNode): number {
  if (node.is_core_pin) return 4;
  if (node.category === "decision") return 3;
  if (node.category === "code" || node.is_reusable) return 2;
  if (node.category === "doc" || node.category === "preference") return 1;
  return 0;
}

export function computeNeuralLayerCounts(nodes: readonly GraphNode[]): number[] {
  const counts = [0, 0, 0, 0, 0];
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];
    if (!node) continue;
    const layer = classifyNeuralLayer(node);
    counts[layer] = (counts[layer] ?? 0) + 1;
  }
  return counts;
}

/**
 * Zero-allocation 32-bit numeric fingerprint of only the node fields that affect placement
 * in `layoutType`. Updating content/preview/confidence/hit_count/edges keeps the fingerprint
 * unchanged so existing node positions stay 100 % stable without allocating per-node strings.
 */
export function fingerprintNodeHashForLayout(layoutType: LayoutType, node: GraphNode): number {
  let h = 2166136261;
  switch (layoutType) {
    case "galaxy": {
      const pos = node.position;
      if (!pos) return mixU32(h, 0);
      h = mixU32(h, 1);
      h = mixFloat(h, pos[0]);
      h = mixFloat(h, pos[1]);
      h = mixFloat(h, pos[2]);
      return h;
    }
    case "brain": {
      const catIdx = CATEGORY_TO_INDEX.get(node.category) ?? 0;
      return ((catIdx << 1) | (node.is_core_pin ? 1 : 0)) >>> 0;
    }
    case "neural_net":
      return classifyNeuralLayer(node) >>> 0;
    case "knowledge_tree": {
      const catIdx = CATEGORY_TO_INDEX.get(node.category) ?? 0;
      h = node.project_id ? mixString(h, node.project_id) : mixU32(h, 0x9e3779b9);
      h = mixU32(h, (catIdx << 1) | (node.is_core_pin ? 1 : 0));
      return h;
    }
    case "project_clusters": {
      h = node.project_id ? mixString(h, node.project_id) : mixU32(h, 0x9e3779b9);
      h = mixU32(h, node.is_core_pin ? 1 : 0);
      return h;
    }
    case "project_islands": {
      const catIdx = CATEGORY_TO_INDEX.get(node.category) ?? 0;
      h = node.project_id ? mixString(h, node.project_id) : mixU32(h, 0x9e3779b9);
      h = mixU32(h, (catIdx << 1) | (node.is_core_pin ? 1 : 0));
      return h;
    }
    case "custom_mesh":
      return node.is_core_pin ? 1 : 0;
  }
}

export function buildCompactNodeFingerprints(
  layoutType: LayoutType,
  nodes: readonly GraphNode[],
): Uint32Array {
  const fingerprints = new Uint32Array(nodes.length);
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];
    if (node) {
      fingerprints[i] = fingerprintNodeHashForLayout(layoutType, node);
    }
  }
  return fingerprints;
}

/**
 * Pack only layout-relevant node fields into transferable typed arrays for `layoutWorker.ts`.
 */
export function packNodesForWorker(
  nodes: readonly GraphNode[],
  includeCachedPositions: boolean,
): { packed: PackedLayoutNodes; transferables: Transferable[] } {
  const count = nodes.length;
  const ids = new Array<Uuid>(count);
  const projectTable: Uuid[] = [];
  const projectToIdx = new Map<Uuid, number>();
  const projectIdx = new Int32Array(count);
  const categoryIdx = new Uint8Array(count);
  const flags = new Uint8Array(count);
  const chunkTokens = new Int32Array(count);
  const cachedPositions = includeCachedPositions ? new Float32Array(count * 3) : undefined;

  for (let i = 0; i < count; i += 1) {
    const node = nodes[i]!;
    ids[i] = node.id;

    if (node.project_id === null) {
      projectIdx[i] = -1;
    } else {
      let pIdx = projectToIdx.get(node.project_id);
      if (pIdx === undefined) {
        pIdx = projectTable.length;
        projectTable.push(node.project_id);
        projectToIdx.set(node.project_id, pIdx);
      }
      projectIdx[i] = pIdx;
    }

    categoryIdx[i] = CATEGORY_TO_INDEX.get(node.category) ?? 0;

    let mask = 0;
    if (node.is_core_pin) mask |= FLAG_CORE_PIN;
    if (node.is_reusable) mask |= FLAG_REUSABLE;
    if (cachedPositions && node.position !== null) {
      mask |= FLAG_HAS_POSITION;
      const i3 = i * 3;
      cachedPositions[i3] = node.position[0];
      cachedPositions[i3 + 1] = node.position[1];
      cachedPositions[i3 + 2] = node.position[2];
    }
    flags[i] = mask;
    chunkTokens[i] = node.chunk_tokens;
  }

  const transferables: Transferable[] = [
    projectIdx.buffer,
    categoryIdx.buffer,
    flags.buffer,
    chunkTokens.buffer,
  ];
  if (cachedPositions) {
    transferables.push(cachedPositions.buffer);
  }

  return {
    packed: {
      ids,
      projectTable,
      projectIdx,
      categoryIdx,
      flags,
      chunkTokens,
      cachedPositions,
    },
    transferables,
  };
}

/**
 * Reconstruct lightweight `GraphNode` stubs inside the worker (empty `preview`, zero unused strings)
 * so existing pure `LayoutFn`s run unchanged with a fraction of the worker heap.
 */
export function unpackWorkerNodes(packed: PackedLayoutNodes): GraphNode[] {
  const { ids, projectTable, projectIdx, categoryIdx, flags, chunkTokens, cachedPositions } =
    packed;
  const count = ids.length;
  const nodes = new Array<GraphNode>(count);

  for (let i = 0; i < count; i += 1) {
    const pIdx = projectIdx[i] ?? -1;
    const mask = flags[i] ?? 0;
    const hasPos = (mask & FLAG_HAS_POSITION) !== 0 && cachedPositions !== undefined;
    const i3 = i * 3;
    nodes[i] = {
      id: ids[i]!,
      branch_id: "",
      project_id: pIdx >= 0 ? (projectTable[pIdx] ?? null) : null,
      source_doc_id: null,
      source_type: "other",
      category: MEMORY_CATEGORIES[categoryIdx[i] ?? 0] ?? "note",
      status: "active",
      confidence: 1,
      is_core_pin: (mask & FLAG_CORE_PIN) !== 0,
      is_reusable: (mask & FLAG_REUSABLE) !== 0,
      is_encrypted: false,
      reuse_count: 0,
      hit_count: 0,
      relevance_score: 0,
      chunk_tokens: chunkTokens[i] ?? 0,
      superseded_by: null,
      position: hasPos
        ? [cachedPositions[i3] ?? 0, cachedPositions[i3 + 1] ?? 0, cachedPositions[i3 + 2] ?? 0]
        : null,
      preview: "",
      updated_at: "",
    };
  }

  return nodes;
}

/**
 * Pack a `LayoutResult.nodePositions` record into a flat `Float32Array` aligned with `nodes`,
 * returning a compact baseline so `BrainScene` never retains 19k JS `[x, y, z]` arrays.
 */
export function buildCompactBaselineFromLayoutResult(params: {
  layoutKey: string;
  transitionKey: string;
  branchId: Uuid;
  signature: string;
  layoutType: LayoutType;
  nodes: readonly GraphNode[];
  result: LayoutResult;
}): CompactLayoutBaseline {
  const { layoutKey, transitionKey, branchId, signature, layoutType, nodes, result } = params;
  const count = nodes.length;
  const positions = new Float32Array(count * 3);
  const fingerprints = new Uint32Array(count);
  const idToSlot = new Map<Uuid, number>();

  for (let i = 0; i < count; i += 1) {
    const node = nodes[i];
    if (!node) continue;
    const pos = result.nodePositions[node.id];
    const i3 = i * 3;
    if (pos) {
      positions[i3] = pos[0];
      positions[i3 + 1] = pos[1];
      positions[i3 + 2] = pos[2];
    }
    fingerprints[i] = fingerprintNodeHashForLayout(layoutType, node);
    idToSlot.set(node.id, i);
  }

  return {
    layoutKey,
    transitionKey,
    branchId,
    signature,
    count,
    positions,
    fingerprints,
    idToSlot,
    projectContainers: result.projectContainers,
    virtualAnchors: result.virtualAnchors,
    structuralEdges: result.structuralEdges,
  };
}

/**
 * Build a `CompactLayoutBaseline` directly from a transferred worker `Float32Array`
 * (zero intermediate `Record<Uuid, Vec3>` allocation!).
 */
export function buildCompactBaselineFromPositions(params: {
  layoutKey: string;
  transitionKey: string;
  branchId: Uuid;
  signature: string;
  layoutType: LayoutType;
  nodes: readonly GraphNode[];
  positions: Float32Array;
  projectContainers?: ProjectContainer[];
  virtualAnchors?: VirtualAnchor[];
  structuralEdges?: Array<[string, string]>;
}): CompactLayoutBaseline {
  const {
    layoutKey,
    transitionKey,
    branchId,
    signature,
    layoutType,
    nodes,
    positions,
    projectContainers,
    virtualAnchors,
    structuralEdges,
  } = params;
  const count = nodes.length;
  const fingerprints = buildCompactNodeFingerprints(layoutType, nodes);
  const idToSlot = new Map<Uuid, number>();
  for (let i = 0; i < count; i += 1) {
    const node = nodes[i];
    if (node) idToSlot.set(node.id, i);
  }

  return {
    layoutKey,
    transitionKey,
    branchId,
    signature,
    count,
    positions,
    fingerprints,
    idToSlot,
    projectContainers,
    virtualAnchors,
    structuralEdges,
  };
}

/**
 * Determines whether `dirtyNodes` can be placed incrementally on top of `baseline`
 * without shifting any existing nodes or missing any required project containers/anchors.
 */
export function canApplyIncrementalLayout(params: {
  layoutType: Exclude<LayoutType, "custom_mesh">;
  dirtyNodes: readonly GraphNode[];
  allNodes: readonly GraphNode[];
  projects: readonly ProjectStats[];
  baseline: Pick<CompactLayoutBaseline, "projectContainers" | "virtualAnchors">;
  showVirtualAnchors: boolean;
}): boolean {
  const { layoutType, dirtyNodes, allNodes, projects, baseline, showVirtualAnchors } = params;

  if (layoutType === "galaxy" || layoutType === "brain" || layoutType === "neural_net") {
    return true;
  }

  if (layoutType === "project_islands") {
    const containers = baseline.projectContainers;
    if (!containers || containers.length === 0) return false;
    const existingKeys = new Set<string>();
    for (const c of containers) {
      existingKeys.add(c.projectId ?? GLOBAL_KEY);
    }

    // Check if the visible island set changed (brand-new non-archived project or removed empty project)
    const expectedKeys = new Set<string>();
    for (const stat of projects) {
      if (!stat.project.is_archived) {
        expectedKeys.add(stat.project.id);
      }
    }
    for (let i = 0; i < allNodes.length; i += 1) {
      const node = allNodes[i];
      if (node) {
        expectedKeys.add(node.project_id ?? GLOBAL_KEY);
      }
    }
    if (expectedKeys.size === 0) {
      expectedKeys.add(GLOBAL_KEY);
    }
    if (expectedKeys.size !== existingKeys.size) return false;
    for (const key of expectedKeys) {
      if (!existingKeys.has(key)) return false;
    }
    return true;
  }

  if (layoutType === "project_clusters") {
    const containers = baseline.projectContainers;
    if (!containers || containers.length === 0) return false;
    const existingKeys = new Set<string>();
    for (const c of containers) {
      existingKeys.add(c.projectId ?? GLOBAL_KEY);
    }
    for (let i = 0; i < dirtyNodes.length; i += 1) {
      const node = dirtyNodes[i];
      if (!node) continue;
      if (!existingKeys.has(node.project_id ?? GLOBAL_KEY)) {
        return false;
      }
    }
    return true;
  }

  // `knowledge_tree`: every dirty node needs an existing category branch anchor
  if (!showVirtualAnchors || !baseline.virtualAnchors || baseline.virtualAnchors.length === 0) {
    return dirtyNodes.length === 0;
  }
  const anchorIds = new Set<string>();
  for (const anchor of baseline.virtualAnchors) {
    anchorIds.add(anchor.id);
  }
  for (let i = 0; i < dirtyNodes.length; i += 1) {
    const node = dirtyNodes[i];
    if (!node) continue;
    const pKey = node.project_id ?? GLOBAL_KEY;
    if (!anchorIds.has(`anchor:tree:cat:${pKey}:${node.category}`)) {
      return false;
    }
  }
  return true;
}

/**
 * Pure incremental placement for ONLY `dirtyNodes` (new or layout-reassigned nodes),
 * keeping every existing node's position untouched.
 */
export function computeIncrementalLayoutDelta(
  input: IncrementalLayoutDeltaInput,
): IncrementalLayoutDeltaOutput {
  const {
    layoutType,
    dirtyNodes,
    totalNodeCount,
    projects,
    params,
    sizeMetric,
    existingContainers,
    existingAnchors,
    layerNodeCounts,
  } = input;

  if (dirtyNodes.length === 0) {
    return { deltaPositions: {} };
  }

  if (layoutType === "galaxy") {
    const res = galaxyLayout({
      nodes: dirtyNodes,
      edges: [],
      projects,
      params,
      sizeMetric,
    });
    return { deltaPositions: res.nodePositions };
  }

  if (layoutType === "brain") {
    const res = brainLayout({
      nodes: dirtyNodes,
      edges: [],
      projects,
      params,
      sizeMetric,
    });
    return { deltaPositions: res.nodePositions };
  }

  const deltaPositions: Record<Uuid, Vec3> = {};

  if (layoutType === "neural_net") {
    const spacing = Math.max(14, params.level_spacing * 1.65);
    const spread = Math.max(20, params.radial_spread * 1.25);
    const halfSpan = ((5 - 1) * spacing) / 2;

    for (let i = 0; i < dirtyNodes.length; i += 1) {
      const node = dirtyNodes[i];
      if (!node) continue;
      const layerIdx = classifyNeuralLayer(node);
      const layerX = layerIdx * spacing - halfSpan;
      const count = Math.max(1, layerNodeCounts?.[layerIdx] ?? Math.ceil(totalNodeCount / 5));
      const layerRadius = Math.min(spread, 14 + Math.sqrt(count) * 4.2);

      const u1 = hash01(node.id, 19);
      const u2 = hash01(node.id, 53);
      const h3 = hashU32(node.id, 97);
      const r = Math.sqrt(u1) * layerRadius;
      const theta = u2 * Math.PI * 2;
      const depthJitter = ((h3 % 5) - 2) * 0.7;
      deltaPositions[node.id] = [layerX + depthJitter, Math.cos(theta) * r, Math.sin(theta) * r];
    }
    return { deltaPositions };
  }

  if (layoutType === "project_islands") {
    const containerByKey = new Map<string, ProjectContainer>();
    for (const c of existingContainers ?? []) {
      containerByKey.set(c.projectId ?? GLOBAL_KEY, c);
    }

    const catCount = MEMORY_CATEGORIES.length;

    for (let i = 0; i < dirtyNodes.length; i += 1) {
      const node = dirtyNodes[i];
      if (!node) continue;
      const container = containerByKey.get(node.project_id ?? GLOBAL_KEY);
      const cx = container?.center[0] ?? 0;
      const cz = container?.center[2] ?? 0;
      const usableR = (container?.radius ?? 16) * 0.88;

      const u1 = hash01(node.id, 23);
      const u2 = hash01(node.id, 61);
      const h3 = hashU32(node.id, 101);

      if (node.is_core_pin) {
        const coreOuterR = Math.min(usableR * 0.3, Math.max(3.2, usableR * 0.24));
        const r = Math.sqrt(u1) * coreOuterR;
        const theta = u2 * Math.PI * 2;
        const y = 1.9 + (h3 % 3) * 0.38;
        deltaPositions[node.id] = [cx + Math.cos(theta) * r, y, cz + Math.sin(theta) * r];
        continue;
      }

      const catIdx = CATEGORY_TO_INDEX.get(node.category) ?? 0;
      const ringStartR = Math.min(usableR * 0.34, 4.2);
      const minArea = ringStartR * ringStartR;
      const maxArea = Math.max(minArea + 4, usableR * usableR);
      const bandArea = (maxArea - minArea) / catCount;
      const rInnerSq = minArea + catIdx * bandArea;
      const rOuterSq = rInnerSq + bandArea;
      const r = Math.sqrt(rInnerSq + u1 * (rOuterSq - rInnerSq));
      const theta = catIdx * 1.04719755 + u2 * Math.PI * 2;
      const y = 0.75 + (h3 % 8) * 0.22;
      deltaPositions[node.id] = [cx + Math.cos(theta) * r, y, cz + Math.sin(theta) * r];
    }
    return { deltaPositions };
  }

  if (layoutType === "project_clusters") {
    const containerByKey = new Map<string, ProjectContainer>();
    for (const c of existingContainers ?? []) {
      containerByKey.set(c.projectId ?? GLOBAL_KEY, c);
    }

    for (let i = 0; i < dirtyNodes.length; i += 1) {
      const node = dirtyNodes[i];
      if (!node) continue;
      const container = containerByKey.get(node.project_id ?? GLOBAL_KEY);
      const center = container?.center ?? [0, 0, 0];
      const radius = container?.radius ?? 14;

      const u1 = hash01(node.id, 29);
      const u2 = hash01(node.id, 67);
      const u3 = hash01(node.id, 107);
      const h4 = hashU32(node.id, 131);

      const phi = Math.acos(1 - 2 * u1);
      const theta = u2 * Math.PI * 2;
      const rFactor = node.is_core_pin
        ? 0.24 + (h4 % 4) * 0.07
        : 0.35 + Math.cbrt(u3) * 0.54;
      const r = radius * rFactor;
      const sinPhi = Math.sin(phi);
      deltaPositions[node.id] = [
        center[0] + r * sinPhi * Math.cos(theta),
        center[1] + r * Math.cos(phi),
        center[2] + r * sinPhi * Math.sin(theta),
      ];
    }
    return { deltaPositions };
  }

  // `knowledge_tree`
  const anchorPosById = new Map<string, Vec3>();
  for (const anchor of existingAnchors ?? []) {
    anchorPosById.set(anchor.id, anchor.position);
  }
  const levelSpacing = Math.max(14, params.level_spacing * 1.45);
  const includeLeafEdges =
    params.show_virtual_anchors && totalNodeCount <= MAX_TREE_LEAF_STRUCTURAL_EDGES;
  const appendedStructuralEdges: Array<[string, string]> | undefined = includeLeafEdges
    ? []
    : undefined;

  for (let i = 0; i < dirtyNodes.length; i += 1) {
    const node = dirtyNodes[i];
    if (!node) continue;
    const pKey = node.project_id ?? GLOBAL_KEY;
    const catAnchorId = `anchor:tree:cat:${pKey}:${node.category}`;
    const anchorPos = anchorPosById.get(catAnchorId) ?? [0, levelSpacing * 0.85, 0];

    const u1 = hash01(node.id, 31);
    const u2 = hash01(node.id, 71);
    const canopyRadius = Math.min(24, 5 + Math.sqrt(Math.max(4, totalNodeCount / 6)) * 2.4);
    const r = Math.sqrt(u1) * canopyRadius;
    const theta = u2 * Math.PI * 2;
    const crownLift = levelSpacing * (0.45 + (node.is_core_pin ? 0.55 : (1 - u1) * 0.42));

    deltaPositions[node.id] = [
      anchorPos[0] + Math.cos(theta) * r,
      anchorPos[1] + crownLift,
      anchorPos[2] + Math.sin(theta) * r,
    ];
    if (appendedStructuralEdges) {
      appendedStructuralEdges.push([catAnchorId, node.id]);
    }
  }

  return { deltaPositions, appendedStructuralEdges };
}

/**
 * Refreshes `projectContainers` and `virtualAnchors` labels, colors, and counts from
 * updated `projects` stats & `nodes` while keeping every container `center` and `radius` stable.
 * Preserves array references when nothing visually changed so island slabs & canvas labels never churn.
 */
export function syncProjectContainersMetadata(
  baseline: Pick<CompactLayoutBaseline, "projectContainers" | "virtualAnchors">,
  projects: readonly ProjectStats[],
  nodes: readonly GraphNode[],
  layoutType: LayoutType,
): {
  projectContainers: ProjectContainer[] | undefined;
  virtualAnchors: VirtualAnchor[] | undefined;
} {
  const existingContainers = baseline.projectContainers;
  const existingAnchors = baseline.virtualAnchors;
  if (!existingContainers && !existingAnchors) {
    return { projectContainers: undefined, virtualAnchors: undefined };
  }

  const projectMeta = new Map<string, { label: string; color: string }>();
  for (const stat of projects) {
    projectMeta.set(stat.project.id, {
      label: stat.project.name,
      color: resolveProjectColor(stat.project),
    });
  }

  let nextContainers = existingContainers;
  if (existingContainers && existingContainers.length > 0) {
    const countsByKey = new Map<string, { count: number; tokens: number }>();
    for (let i = 0; i < nodes.length; i += 1) {
      const node = nodes[i];
      if (!node) continue;
      const key = node.project_id ?? GLOBAL_KEY;
      const acc = countsByKey.get(key);
      if (acc) {
        acc.count += 1;
        acc.tokens += node.chunk_tokens;
      } else {
        countsByKey.set(key, { count: 1, tokens: node.chunk_tokens });
      }
    }

    let containersChanged = false;
    const updated: ProjectContainer[] = [];
    for (const c of existingContainers) {
      const key = c.projectId ?? GLOBAL_KEY;
      const acc = countsByKey.get(key);
      const vectorCount = acc?.count ?? 0;
      const totalTokens = acc?.tokens ?? 0;
      if (layoutType === "project_clusters" && vectorCount === 0) {
        containersChanged = true;
        continue;
      }
      const meta =
        c.projectId === null
          ? { label: "General", color: GLOBAL_COLOR }
          : (projectMeta.get(c.projectId) ?? { label: c.label, color: c.color });
      if (
        meta.label === c.label &&
        meta.color === c.color &&
        vectorCount === c.vectorCount &&
        totalTokens === c.totalTokens
      ) {
        updated.push(c);
      } else {
        containersChanged = true;
        updated.push({
          ...c,
          label: meta.label,
          color: meta.color,
          vectorCount,
          totalTokens,
        });
      }
    }
    if (containersChanged || updated.length !== existingContainers.length) {
      nextContainers = updated;
    }
  }

  let nextAnchors = existingAnchors;
  if (existingAnchors && existingAnchors.length > 0) {
    let anchorsChanged = false;
    const updatedAnchors = existingAnchors.map((anchor) => {
      if (anchor.kind !== "project") return anchor;
      const prefixIsland = "anchor:island:";
      const prefixCluster = "anchor:cluster:";
      const prefixTree = "anchor:tree:proj:";
      let key: string | null = null;
      if (anchor.id.startsWith(prefixIsland)) key = anchor.id.slice(prefixIsland.length);
      else if (anchor.id.startsWith(prefixCluster)) key = anchor.id.slice(prefixCluster.length);
      else if (anchor.id.startsWith(prefixTree)) key = anchor.id.slice(prefixTree.length);
      if (!key || key === GLOBAL_KEY) return anchor;
      const meta = projectMeta.get(key);
      if (!meta) return anchor;
      if (meta.label === anchor.label && meta.color === anchor.color) return anchor;
      anchorsChanged = true;
      return { ...anchor, label: meta.label, color: meta.color };
    });
    if (anchorsChanged) {
      nextAnchors = updatedAnchors;
    }
  }

  return {
    projectContainers: nextContainers,
    virtualAnchors: nextAnchors,
  };
}

/**
 * Merges incremental delta positions (flat `Float32Array` aligned with `dirtyIds`) into
 * `baseline` in flat typed arrays — zero `Record<Uuid, Vec3>` cloning and zero `[x, y, z]`
 * JS array allocations!
 */
export function mergeCompactIncrementalLayout(params: {
  baseline: CompactLayoutBaseline;
  signature: string;
  dirtyIds: readonly Uuid[];
  dirtyPositions: Float32Array;
  appendedStructuralEdges?: Array<[string, string]>;
  removedIds: readonly Uuid[];
  projects: readonly ProjectStats[];
  nodes: readonly GraphNode[];
  layoutType: LayoutType;
}): CompactLayoutBaseline {
  const {
    baseline,
    signature,
    dirtyIds,
    dirtyPositions,
    appendedStructuralEdges,
    removedIds,
    projects,
    nodes,
    layoutType,
  } = params;

  const dirtySlotById = new Map<Uuid, number>();
  for (let i = 0; i < dirtyIds.length; i += 1) {
    const id = dirtyIds[i];
    if (id) dirtySlotById.set(id, i);
  }

  const count = nodes.length;
  const nextPositions = new Float32Array(count * 3);
  const nextFingerprints = new Uint32Array(count);
  const nextIdToSlot = new Map<Uuid, number>();

  const prevPositions = baseline.positions;
  const prevFingerprints = baseline.fingerprints;
  const prevIdToSlot = baseline.idToSlot;

  for (let i = 0; i < count; i += 1) {
    const node = nodes[i];
    if (!node) continue;
    const i3 = i * 3;
    const dirtyIdx = dirtySlotById.get(node.id);
    if (dirtyIdx !== undefined) {
      const d3 = dirtyIdx * 3;
      nextPositions[i3] = dirtyPositions[d3] ?? 0;
      nextPositions[i3 + 1] = dirtyPositions[d3 + 1] ?? 0;
      nextPositions[i3 + 2] = dirtyPositions[d3 + 2] ?? 0;
      nextFingerprints[i] = fingerprintNodeHashForLayout(layoutType, node);
    } else {
      const prevSlot = prevIdToSlot.get(node.id);
      if (prevSlot !== undefined) {
        const p3 = prevSlot * 3;
        nextPositions[i3] = prevPositions[p3] ?? 0;
        nextPositions[i3 + 1] = prevPositions[p3 + 1] ?? 0;
        nextPositions[i3 + 2] = prevPositions[p3 + 2] ?? 0;
        nextFingerprints[i] = prevFingerprints[prevSlot] ?? 0;
      } else {
        nextFingerprints[i] = fingerprintNodeHashForLayout(layoutType, node);
      }
    }
    nextIdToSlot.set(node.id, i);
  }

  let nextStructuralEdges = baseline.structuralEdges;
  if (baseline.structuralEdges && (removedIds.length > 0 || dirtyIds.length > 0)) {
    const dropSet = new Set<string>(removedIds);
    for (let i = 0; i < dirtyIds.length; i += 1) {
      const id = dirtyIds[i];
      if (id) dropSet.add(id);
    }
    const filtered = baseline.structuralEdges.filter(
      ([src, dst]) => !dropSet.has(src) && !dropSet.has(dst),
    );
    if (appendedStructuralEdges && appendedStructuralEdges.length > 0) {
      filtered.push(...appendedStructuralEdges);
    }
    nextStructuralEdges = filtered;
  } else if (appendedStructuralEdges && appendedStructuralEdges.length > 0) {
    nextStructuralEdges = appendedStructuralEdges;
  }

  const { projectContainers, virtualAnchors } = syncProjectContainersMetadata(
    baseline,
    projects,
    nodes,
    layoutType,
  );

  return {
    layoutKey: baseline.layoutKey,
    transitionKey: baseline.transitionKey,
    branchId: baseline.branchId,
    signature,
    count,
    positions: nextPositions,
    fingerprints: nextFingerprints,
    idToSlot: nextIdToSlot,
    projectContainers,
    virtualAnchors,
    structuralEdges: nextStructuralEdges,
  };
}
