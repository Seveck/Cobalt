/**
 * "Espacio vectorial" layout (contract v1.32.0): fetches the PCA of the real embeddings
 * (`get_vector_map`) while that layout is active and returns the graph with each node's
 * `position` replaced by its PCA position. The layout itself is `galaxy` over those positions,
 * so the worker, incremental updates and eased transitions work unchanged.
 */
import { useEffect, useMemo, useState } from "react";
import { backendCall } from "@/lib/backend";
import type { GraphData, Uuid, Vec3, VectorMap } from "@/types/contracts";

/** New memories arrive in bursts (imports): wait for the graph to settle before refetching. */
const REFETCH_DEBOUNCE_MS = 1_500;

export type VectorMapState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "ready"; map: VectorMap }
  | { status: "error" };

export function useVectorMap(active: boolean, graph: GraphData | null) {
  const [state, setState] = useState<VectorMapState>({ status: "idle" });
  const branchId = graph?.branch.id ?? null;
  const nodeCount = graph?.nodes.length ?? 0;

  useEffect(() => {
    if (!active || !branchId) {
      setState({ status: "idle" });
      return;
    }
    let cancelled = false;
    setState((prev) => (prev.status === "ready" ? prev : { status: "loading" }));
    const timer = window.setTimeout(
      () => {
        backendCall("get_vector_map", {})
          .then((map) => {
            if (!cancelled) setState({ status: "ready", map });
          })
          .catch(() => {
            if (!cancelled) setState({ status: "error" });
          });
      },
      nodeCount > 0 ? REFETCH_DEBOUNCE_MS : 0,
    );
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [active, branchId, nodeCount]);

  const positions = useMemo(() => {
    if (state.status !== "ready") return null;
    const byId = new Map<Uuid, Vec3>();
    for (const point of state.map.points) byId.set(point.memory_id, point.position);
    return byId;
  }, [state]);

  const vectorGraph = useMemo(() => {
    if (!active || !graph || !positions || positions.size === 0) return graph;
    return {
      ...graph,
      nodes: graph.nodes.map((node) => {
        const position = positions.get(node.id);
        return position ? { ...node, position } : node;
      }),
    };
  }, [active, graph, positions]);

  return { state, graph: vectorGraph };
}
