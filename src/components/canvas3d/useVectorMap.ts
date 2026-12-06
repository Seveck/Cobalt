/**
 * "Espacio vectorial" layout (contract v1.32.0): fetches the PCA of the real embeddings
 * (`get_vector_map`) while that layout is active and returns the graph with each node's
 * `position` replaced by its PCA position. The layout itself is `galaxy` over those positions,
 * so the worker, incremental updates and eased transitions work unchanged.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { backendCall } from "@/lib/backend";
import type { GraphData, Uuid, Vec3, VectorMap } from "@/types/contracts";

/** New memories arrive in bursts (imports): wait for the graph to settle before refetching. */
const REFETCH_DEBOUNCE_MS = 1_500;

/**
 * PCA piles most memories near the center. A mild radial curve (r^0.7) opens the dense core
 * while keeping every direction and the order of distances from the center.
 */
const CORE_OPENING = 0.7;
const PCA_RADIUS = 100;

function openCore(p: Vec3): Vec3 {
  const r = Math.hypot(p[0], p[1], p[2]);
  if (r === 0) return p;
  const k = (PCA_RADIUS * Math.pow(r / PCA_RADIUS, CORE_OPENING)) / r;
  return [p[0] * k, p[1] * k, p[2] * k];
}

export type VectorMapState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "ready"; branchId: Uuid; map: VectorMap }
  | { status: "error" };

export interface VectorMapResult {
  state: VectorMapState;
  /** The graph with PCA positions (the raw graph until they arrive). */
  graph: GraphData | null;
  /**
   * `"raw"` until PCA positions apply, then a key that changes with them. The scene puts it in
   * its layout key, so new positions re-lay out the nodes (eased) instead of being ignored.
   */
  layoutDataKey: string;
}

export function useVectorMap(active: boolean, graph: GraphData | null): VectorMapResult {
  const [state, setState] = useState<VectorMapState>({ status: "idle" });
  const stateRef = useRef(state);
  stateRef.current = state;
  const branchId = graph?.branch.id ?? null;
  const nodeCount = graph?.nodes.length ?? 0;

  useEffect(() => {
    // Inactive: keep the last map, so switching back shows it at once (then refreshes quietly).
    if (!active || !branchId) return;
    const prev = stateRef.current;
    const cached = prev.status === "ready" && prev.branchId === branchId;
    if (!cached) setState({ status: "loading" });
    let cancelled = false;
    const timer = window.setTimeout(
      () => {
        backendCall("get_vector_map", {})
          .then((map) => {
            if (!cancelled) setState({ status: "ready", branchId, map });
          })
          .catch(() => {
            if (!cancelled && !cached) setState({ status: "error" });
          });
      },
      cached ? REFETCH_DEBOUNCE_MS : 0,
    );
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [active, branchId, nodeCount]);

  const positions = useMemo(() => {
    if (state.status !== "ready" || state.branchId !== branchId) return null;
    const byId = new Map<Uuid, Vec3>();
    for (const point of state.map.points) byId.set(point.memory_id, openCore(point.position));
    return byId;
  }, [branchId, state]);

  const vectorGraph = useMemo(() => {
    if (!active || !graph || !positions || positions.size === 0) return graph;
    // Only notes with a vector exist in a vector database: old versions, archived and encrypted
    // notes have none, and keeping their galaxy positions drew a faint second galaxy.
    const nodes: GraphData["nodes"] = [];
    for (const node of graph.nodes) {
      const position = positions.get(node.id);
      if (position) nodes.push({ ...node, position });
    }
    return {
      ...graph,
      nodes,
      edges: graph.edges.filter((e) => positions.has(e.source_id) && positions.has(e.target_id)),
    };
  }, [active, graph, positions]);

  const layoutDataKey =
    active && state.status === "ready" && positions && positions.size > 0
      ? `pca:${state.branchId}:${state.map.points.length}:${state.map.explained_variance}`
      : "raw";

  return { state, graph: vectorGraph, layoutDataKey };
}
