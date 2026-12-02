import type {
  ClusterSizeMetric,
  LayoutParams,
  LayoutType,
  ProjectContainer,
  ProjectStats,
  Uuid,
  VirtualAnchor,
} from "@/types/contracts";
import { brainLayout } from "./brain";
import { galaxyLayout } from "./galaxy";
import {
  computeIncrementalLayoutDelta,
  unpackWorkerNodes,
  type PackedLayoutNodes,
} from "./incremental";
import { knowledgeTreeLayout } from "./knowledgeTree";
import { neuralNetLayout } from "./neuralNet";
import { projectClustersLayout } from "./projectClusters";
import { projectIslandsLayout } from "./projectIslands";

export interface LayoutWorkerFullRequest {
  mode: "full";
  requestId: number;
  layoutType: Exclude<LayoutType, "custom_mesh">;
  packedNodes: PackedLayoutNodes;
  projects: ProjectStats[];
  params: LayoutParams;
  sizeMetric: ClusterSizeMetric;
}

export interface LayoutWorkerIncrementalRequest {
  mode: "incremental";
  requestId: number;
  layoutType: Exclude<LayoutType, "custom_mesh">;
  packedDirtyNodes: PackedLayoutNodes;
  removedIds: Uuid[];
  totalNodeCount: number;
  projects: ProjectStats[];
  params: LayoutParams;
  sizeMetric: ClusterSizeMetric;
  existingContainers?: ProjectContainer[];
  existingAnchors?: VirtualAnchor[];
  layerNodeCounts?: number[];
}

export type LayoutWorkerRequest = LayoutWorkerFullRequest | LayoutWorkerIncrementalRequest;

export interface LayoutWorkerFullResponse {
  mode: "full";
  requestId: number;
  /** Flat `[x, y, z, ...]` aligned with the request's `packedNodes.ids` (zero-copy transferred). */
  positions: Float32Array;
  projectContainers?: ProjectContainer[];
  virtualAnchors?: VirtualAnchor[];
  structuralEdges?: Array<[string, string]>;
}

export interface LayoutWorkerIncrementalResponse {
  mode: "incremental";
  requestId: number;
  /** Flat `[x, y, z, ...]` aligned with the request's `packedDirtyNodes.ids` (zero-copy transferred). */
  deltaPositions: Float32Array;
  appendedStructuralEdges?: Array<[string, string]>;
}

export type LayoutWorkerResponse = LayoutWorkerFullResponse | LayoutWorkerIncrementalResponse;

const WORKER_LAYOUTS = {
  galaxy: galaxyLayout,
  brain: brainLayout,
  neural_net: neuralNetLayout,
  knowledge_tree: knowledgeTreeLayout,
  project_clusters: projectClustersLayout,
  project_islands: projectIslandsLayout,
} as const;

interface DedicatedWorkerScopeLike {
  postMessage: (message: LayoutWorkerResponse, transfer: Transferable[]) => void;
  onmessage: ((event: MessageEvent<LayoutWorkerRequest>) => void) | null;
}

const workerScope = self as unknown as DedicatedWorkerScopeLike;

workerScope.onmessage = (event: MessageEvent<LayoutWorkerRequest>) => {
  const message = event.data;

  if (message.mode === "incremental") {
    const dirtyIds = message.packedDirtyNodes.ids;
    const dirtyNodes = unpackWorkerNodes(message.packedDirtyNodes);
    const delta = computeIncrementalLayoutDelta({
      layoutType: message.layoutType,
      dirtyNodes,
      removedIds: message.removedIds,
      totalNodeCount: message.totalNodeCount,
      projects: message.projects,
      params: message.params,
      sizeMetric: message.sizeMetric,
      existingContainers: message.existingContainers,
      existingAnchors: message.existingAnchors,
      layerNodeCounts: message.layerNodeCounts,
    });

    const deltaPositions = new Float32Array(dirtyIds.length * 3);
    for (let i = 0; i < dirtyIds.length; i += 1) {
      const id = dirtyIds[i];
      if (!id) continue;
      const pos = delta.deltaPositions[id];
      if (pos) {
        const i3 = i * 3;
        deltaPositions[i3] = pos[0];
        deltaPositions[i3 + 1] = pos[1];
        deltaPositions[i3 + 2] = pos[2];
      }
    }

    const response: LayoutWorkerIncrementalResponse = {
      mode: "incremental",
      requestId: message.requestId,
      deltaPositions,
      appendedStructuralEdges: delta.appendedStructuralEdges,
    };
    workerScope.postMessage(response, [deltaPositions.buffer]);
    return;
  }

  const { requestId, layoutType, packedNodes, projects, params, sizeMetric } = message;
  const ids = packedNodes.ids;
  const nodes = unpackWorkerNodes(packedNodes);
  const layoutFn = WORKER_LAYOUTS[layoutType] ?? galaxyLayout;
  const result = layoutFn({ nodes, edges: [], projects, params, sizeMetric });

  const positions = new Float32Array(ids.length * 3);
  for (let i = 0; i < ids.length; i += 1) {
    const id = ids[i];
    if (!id) continue;
    const pos = result.nodePositions[id];
    if (pos) {
      const i3 = i * 3;
      positions[i3] = pos[0];
      positions[i3 + 1] = pos[1];
      positions[i3 + 2] = pos[2];
    }
  }

  const response: LayoutWorkerFullResponse = {
    mode: "full",
    requestId,
    positions,
    projectContainers: result.projectContainers,
    virtualAnchors: result.virtualAnchors,
    structuralEdges: result.structuralEdges,
  };
  workerScope.postMessage(response, [positions.buffer]);
};
