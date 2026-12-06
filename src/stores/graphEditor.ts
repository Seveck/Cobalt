/**
 * Graph editor (graph spec v2 phase 3): the draft `GraphSpec` the side panel edits, with
 * undo/redo. Showing the draft on the canvas is the panel's job (`useCustomGraphStore.show`),
 * so the editor itself stays a plain, testable state machine.
 */
import { create } from "zustand";
import { sameSpec } from "@/components/canvas3d/custom/specEdit";
import type { GraphSpec } from "@/types/contracts";

/** Undo steps kept per editing session. */
const HISTORY_LIMIT = 50;

export interface GraphEditorState {
  /** The spec being edited; `null` = editor closed. */
  draft: GraphSpec | null;
  /** Id in "Mis gráficos" when editing a saved graph (saving then replaces it). */
  savedId: string | null;
  past: GraphSpec[];
  future: GraphSpec[];
  /** Changes on every `start`, so the panel can tell a new editing session from an edit. */
  session: number;
  start: (spec: GraphSpec, savedId: string | null) => void;
  /** Applies one change; a change that leaves the spec equal is ignored. */
  edit: (change: (spec: GraphSpec) => GraphSpec) => void;
  undo: () => void;
  redo: () => void;
  /** After saving: the draft now belongs to this saved graph. */
  markSaved: (spec: GraphSpec) => void;
  close: () => void;
}

export const useGraphEditorStore = create<GraphEditorState>((set, get) => ({
  draft: null,
  savedId: null,
  past: [],
  future: [],
  session: 0,

  start: (spec, savedId) =>
    set((s) => ({ draft: spec, savedId, past: [], future: [], session: s.session + 1 })),

  edit: (change) => {
    const { draft, past } = get();
    if (!draft) return;
    const next = change(draft);
    if (sameSpec(next, draft)) return;
    set({ draft: next, past: [...past, draft].slice(-HISTORY_LIMIT), future: [] });
  },

  undo: () => {
    const { draft, past, future } = get();
    const previous = past[past.length - 1];
    if (!draft || !previous) return;
    set({ draft: previous, past: past.slice(0, -1), future: [draft, ...future] });
  },

  redo: () => {
    const { draft, past, future } = get();
    const [next, ...rest] = future;
    if (!draft || !next) return;
    set({ draft: next, past: [...past, draft].slice(-HISTORY_LIMIT), future: rest });
  },

  markSaved: (spec) => set({ draft: spec, savedId: spec.id }),

  close: () => set({ draft: null, savedId: null, past: [], future: [] }),
}));
