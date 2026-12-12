/**
 * Custom graphs (contract v1.25.0, docs/GRAPH_SPEC.md): the graph currently shown instead of the
 * normal layout, and the user's saved graphs ("Mis gráficos").
 *
 * - `show(spec, temporary)` resolves the spec in the backend and swaps the scene into it; every
 *   node travels from its current position to its new one (the "sand" transition).
 * - `close()` swaps back the same way: each node returns to its place.
 * - A temporary graph (chat answer) also closes when the user leaves the brain view or another
 *   graph is shown.
 */
import { create } from "zustand";
import { backendCall } from "@/lib/backend";
import { formatAiClientName } from "@/lib/format";
import { unpackResolvedGraph } from "@/lib/graphPack";
import { useUiStore } from "./ui";
import type { GraphSpec, ResolvedGraph, SavedGraph } from "@/types/contracts";

export interface ActiveCustomGraph {
  spec: GraphSpec;
  resolved: ResolvedGraph;
  temporary: boolean;
  sourceClient: string | null;
  /** Changes on every show (also re-showing the same spec) so the scene re-targets. */
  key: string;
}

export interface CustomGraphState {
  active: ActiveCustomGraph | null;
  /** A spec is being resolved. */
  loading: boolean;
  error: unknown;
  saved: SavedGraph[];
  savedLoaded: boolean;
  show: (spec: GraphSpec, temporary: boolean, sourceClient?: string | null) => Promise<void>;
  /** Re-resolve the active graph (new memories, a new day for relative ranges). */
  refresh: () => Promise<void>;
  close: () => void;
  clearError: () => void;
  loadSaved: () => Promise<void>;
  deleteSaved: (id: string) => Promise<void>;
}

let showSeq = 0;

function utcOffsetMinutes(): number {
  return -new Date().getTimezoneOffset();
}

function formatClientLabels(resolved: ResolvedGraph): ResolvedGraph {
  const { arrange } = resolved.spec;
  const rowsAreClients =
    (arrange.kind === "grid" && arrange.rows === "client") ||
    (arrange.kind === "timeline" && arrange.lanes === "client") ||
    (arrange.kind === "compare" && arrange.by === "client");
  const columnsAreClients = arrange.kind === "grid" && arrange.columns === "client";
  const groupsAreClients =
    rowsAreClients ||
    columnsAreClients ||
    (arrange.kind === "shape" && arrange.group_by === "client") ||
    (arrange.kind === "orbits" && arrange.by === "client") ||
    (arrange.kind === "constellations" && arrange.group_by === "client") ||
    (arrange.kind === "scene" &&
      arrange.elements.some((el) => el.each === "client" || el.members?.dimension === "client"));

  if (!rowsAreClients && !columnsAreClients && !groupsAreClients) {
    return resolved;
  }

  return {
    ...resolved,
    rows: rowsAreClients
      ? resolved.rows.map((tick) => ({ ...tick, label: formatAiClientName(tick.label) }))
      : resolved.rows,
    columns: columnsAreClients
      ? resolved.columns.map((tick) => ({ ...tick, label: formatAiClientName(tick.label) }))
      : resolved.columns,
    groups: groupsAreClients
      ? resolved.groups.map((group) => ({ ...group, label: formatAiClientName(group.label) }))
      : resolved.groups,
  };
}

/** Resolves through the binary path (v1.34.0): big graphs skip one JSON object per node. */
async function resolve(spec: GraphSpec): Promise<ResolvedGraph> {
  const packed = await backendCall("resolve_graph_packed", {
    spec,
    utc_offset_minutes: utcOffsetMinutes(),
  });
  return formatClientLabels(unpackResolvedGraph(packed));
}

export const useCustomGraphStore = create<CustomGraphState>((set, get) => ({
  active: null,
  loading: false,
  error: null,
  saved: [],
  savedLoaded: false,

  show: async (spec, temporary, sourceClient = null) => {
    showSeq += 1;
    const seq = showSeq;
    set({ loading: true, error: null });
    try {
      const resolved = await resolve(spec);
      if (seq !== showSeq) return; // a newer graph was requested meanwhile
      set({
        active: {
          spec: resolved.spec,
          resolved,
          temporary,
          sourceClient,
          key: `${resolved.spec.id}:${seq}`,
        },
        loading: false,
      });
      if (!temporary) void get().loadSaved();
    } catch (err) {
      if (seq !== showSeq) return;
      set({ loading: false, error: err });
    }
  },

  refresh: async () => {
    const current = get().active;
    if (!current) return;
    try {
      const resolved = await resolve(current.spec);
      const still = get().active;
      if (!still || still.key !== current.key) return;
      set({ active: { ...still, resolved } });
    } catch (err) {
      set({ error: err });
    }
  },

  close: () => {
    showSeq += 1;
    set({ active: null, loading: false });
  },

  clearError: () => set({ error: null }),

  loadSaved: async () => {
    try {
      const saved = await backendCall("list_saved_graphs", {});
      set({ saved, savedLoaded: true });
    } catch (err) {
      set({ savedLoaded: true, error: err });
    }
  },

  deleteSaved: async (id) => {
    await backendCall("delete_saved_graph", { id });
    const active = get().active;
    if (active && !active.temporary && active.spec.id === id) get().close();
    set({ saved: get().saved.filter((g) => g.spec.id !== id) });
  },
}));

// A temporary graph only answers one question: leaving the brain view closes it (the nodes
// travel back to their places the next time the brain is shown).
useUiStore.subscribe((state, prev) => {
  if (state.activeNav !== prev.activeNav && state.activeNav !== "brain") {
    const { active, close } = useCustomGraphStore.getState();
    if (active?.temporary) close();
  }
});
