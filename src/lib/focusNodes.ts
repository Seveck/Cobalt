import i18n from "@/i18n";
import {
  matchesVisualFilters,
  useFiltersStore,
  useMemoryStore,
  useThemeStore,
  useUiStore,
  type FocusRequestMode,
} from "@/stores";
import type { Uuid } from "@/types/contracts";

export type FocusNodesMode = FocusRequestMode;

/** Default spotlight duration (ms) at full dim before easing back. */
export const DEFAULT_FOCUS_SPOTLIGHT_DURATION_MS = 4000;

const HIDDEN_FILTER_TOAST_DEDUPE_KEY = "focus-hidden-by-filter";
const HIDDEN_FILTER_TOAST_DURATION_MS = 9500;

export interface FocusNodesOptions {
  /**
   * - `"focus"` (default): navigates to 3D brain, selects a single visible target,
   *   eases the camera (~0.9 s) to frame the node(s), and spotlights them (~4 s).
   * - `"highlight"`: spotlights target node(s) (pulsing halo + floating label + ~25% dim
   *   for ~4 s) without moving the camera or opening the inspector unless requested.
   * - `"filter"`: filters the 3D graph to only the target node IDs (clearable from
   *   FilterDock), navigates to 3D brain, eases the camera to frame them, and spotlights them.
   */
  mode?: FocusNodesMode;
  /** Navigate to the 3D brain view automatically (default: `true`). */
  navigate?: boolean;
  /**
   * Select the node (opens NodeInspector when targeting 1 node).
   * Defaults to `true` in `"focus"` mode with a single ID, `false` otherwise.
   */
  select?: boolean;
  /**
   * Ease the camera to frame the target node(s).
   * Defaults to `true` for `"focus"` and `"filter"`, `false` for `"highlight"`.
   */
  moveCamera?: boolean;
  /**
   * Silently reset blocking visual filters instead of showing the hidden-by-filter toast.
   * Defaults to `false` so active user filters/solo states are respected.
   */
  clearFiltersIfHidden?: boolean;
  /** Spotlight hold duration in milliseconds before easing back (default: 4000). */
  durationMs?: number;
  /** Optional accent color hex for the pulsing ring/halo. */
  colorHex?: string;
  /** Optional short-title override for the floating label. */
  title?: string;
}

export interface FocusNodesResult {
  /** Deduplicated non-empty target IDs. */
  nodeIds: Uuid[];
  /** Target IDs currently visible in the 3D graph under active filters. */
  visibleIds: Uuid[];
  /** Target IDs present in the graph but currently hidden by active filters/solo/search/subset. */
  hiddenByFilterIds: Uuid[];
  /** Target IDs not found in the loaded graph yet. */
  missingIds: Uuid[];
  /** True when the hidden-by-filter toast was displayed. */
  shownHiddenToast: boolean;
}

function deduplicateIds(rawList: readonly Uuid[]): Uuid[] {
  const seen = new Set<Uuid>();
  for (let i = 0; i < rawList.length; i += 1) {
    const id = rawList[i];
    if (id) seen.add(id);
  }
  return Array.from(seen);
}

/**
 * Push a localized warning toast informing the user that target node(s) are hidden
 * by an active filter/solo state, with a one-click action to clear filters and locate them.
 */
export function pushHiddenByFilterToast(
  targetIds: readonly Uuid[],
  hiddenCount: number,
  reinvokeOptions: FocusNodesOptions = {},
): void {
  const uniqueIds = deduplicateIds(targetIds);
  if (uniqueIds.length === 0 || hiddenCount <= 0) return;

  const isSingle = hiddenCount === 1 && uniqueIds.length === 1;
  const message = isSingle
    ? i18n.t("focus.hiddenByFilterSingle")
    : i18n.t("focus.hiddenByFilterPlural", { count: hiddenCount });

  useThemeStore.getState().pushThemeToast({
    kind: "warning",
    dedupeKey: HIDDEN_FILTER_TOAST_DEDUPE_KEY,
    durationMs: HIDDEN_FILTER_TOAST_DURATION_MS,
    message,
    action: {
      label: i18n.t("focus.clearFilterAndShow"),
      onClick: () => {
        useFiltersStore.getState().resetFilters();
        focusNodes(uniqueIds, {
          ...reinvokeOptions,
          clearFiltersIfHidden: true,
        });
      },
    },
  });
}

/**
 * Shared entry point for locating, highlighting, or filtering memories in the 3D brain.
 * Used by Telemetry, Library, Proposals, Clean Brain, RAG Debugger, Unsorted Memories,
 * Synaptic HUD, CLI Activity Bar, Conflict toasts, QuickNote inspect, and future Assistant Chat.
 */
export function focusNodes(
  ids: readonly Uuid[] | Uuid,
  opts: FocusNodesOptions = {},
): FocusNodesResult {
  const rawList = typeof ids === "string" ? [ids] : ids;
  const uniqueIds = deduplicateIds(rawList);
  if (uniqueIds.length === 0) {
    return {
      nodeIds: [],
      visibleIds: [],
      hiddenByFilterIds: [],
      missingIds: [],
      shownHiddenToast: false,
    };
  }

  const mode: FocusNodesMode = opts.mode ?? "focus";
  const navigate = opts.navigate ?? true;
  const moveCamera = opts.moveCamera ?? mode !== "highlight";
  const durationMs = Math.max(800, opts.durationMs ?? DEFAULT_FOCUS_SPOTLIGHT_DURATION_MS);
  const clearFiltersIfHidden = opts.clearFiltersIfHidden ?? false;
  const shouldSelect = opts.select ?? (mode === "focus" && uniqueIds.length === 1);

  const memoryState = useMemoryStore.getState();
  const uiState = useUiStore.getState();

  // Mode: "filter" — isolate the exact node IDs in FilterDock, then frame & spotlight them
  if (mode === "filter") {
    useFiltersStore.getState().applyNodeSubsetFilter(uniqueIds, opts.title);
    if (navigate && uiState.activeNav !== "brain") {
      uiState.setActiveNav("brain");
    }

    const graph = memoryState.graph;
    const nodeById = memoryState.nodeById;
    const visibleIds: Uuid[] = [];
    const missingIds: Uuid[] = [];
    for (let i = 0; i < uniqueIds.length; i += 1) {
      const id = uniqueIds[i]!;
      if (nodeById.has(id)) {
        visibleIds.push(id);
      } else {
        missingIds.push(id);
      }
    }

    if (shouldSelect && visibleIds.length === 1) {
      memoryState.setSelectedNodeId(visibleIds[0]!);
    }

    const needsReload = graph !== null && missingIds.length > 0 && visibleIds.length === 0;
    if (needsReload) {
      void memoryState.loadGraph();
    }

    memoryState.requestFocusNodes(uniqueIds, {
      mode: "filter",
      moveCamera,
      durationMs,
      colorHex: opts.colorHex,
      titleOverride: opts.title,
      selectOnResolve: shouldSelect && visibleIds.length === 0,
      clearFiltersIfHidden: true,
      retryOnNextGraphLoad: graph === null || needsReload,
    });

    return {
      nodeIds: uniqueIds,
      visibleIds,
      hiddenByFilterIds: [],
      missingIds,
      shownHiddenToast: false,
    };
  }

  // Modes: "focus" | "highlight"
  const graph = memoryState.graph;

  if (navigate && uiState.activeNav !== "brain") {
    uiState.setActiveNav("brain");
  }

  // Graph not loaded yet: enqueue focus request so BrainScene evaluates filters & frames once loaded
  if (!graph) {
    memoryState.requestFocusNodes(uniqueIds, {
      mode,
      moveCamera,
      durationMs,
      colorHex: opts.colorHex,
      titleOverride: opts.title,
      selectOnResolve: shouldSelect,
      clearFiltersIfHidden,
      retryOnNextGraphLoad: true,
    });
    return {
      nodeIds: uniqueIds,
      visibleIds: [],
      hiddenByFilterIds: [],
      missingIds: uniqueIds,
      shownHiddenToast: false,
    };
  }

  const nodeById = memoryState.nodeById;

  const partitionTargets = () => {
    const { filters, searchQuery, filterNodeIdSet } = useFiltersStore.getState();
    const activeFilterSet = filterNodeIdSet.size > 0 ? filterNodeIdSet : undefined;
    const vis: Uuid[] = [];
    const hid: Uuid[] = [];
    const miss: Uuid[] = [];
    for (let i = 0; i < uniqueIds.length; i += 1) {
      const id = uniqueIds[i]!;
      const node = nodeById.get(id);
      if (!node) {
        miss.push(id);
      } else if (matchesVisualFilters(node, filters, searchQuery, activeFilterSet)) {
        vis.push(id);
      } else {
        hid.push(id);
      }
    }
    return { vis, hid, miss };
  };

  let { vis: visibleIds, hid: hiddenByFilterIds, miss: missingIds } = partitionTargets();

  if (clearFiltersIfHidden && hiddenByFilterIds.length > 0) {
    useFiltersStore.getState().resetFilters();
    ({ vis: visibleIds, hid: hiddenByFilterIds, miss: missingIds } = partitionTargets());
  }

  let shownHiddenToast = false;
  if (hiddenByFilterIds.length > 0 && !clearFiltersIfHidden) {
    pushHiddenByFilterToast(uniqueIds, hiddenByFilterIds.length, {
      ...opts,
      mode,
      navigate,
      select: shouldSelect,
      moveCamera,
      durationMs,
    });
    shownHiddenToast = true;
  }

  if (visibleIds.length > 0) {
    if (shouldSelect && visibleIds.length === 1 && hiddenByFilterIds.length === 0) {
      memoryState.setSelectedNodeId(visibleIds[0]!);
    }
    memoryState.requestFocusNodes(visibleIds, {
      mode,
      moveCamera,
      durationMs,
      colorHex: opts.colorHex,
      titleOverride: opts.title,
    });
  } else if (hiddenByFilterIds.length === 0 && missingIds.length > 0) {
    // Target might have just been created before the debounced graph reload completed
    void memoryState.loadGraph();
    memoryState.requestFocusNodes(uniqueIds, {
      mode,
      moveCamera,
      durationMs,
      colorHex: opts.colorHex,
      titleOverride: opts.title,
      selectOnResolve: shouldSelect,
      clearFiltersIfHidden,
      retryOnNextGraphLoad: true,
    });
  }

  return {
    nodeIds: uniqueIds,
    visibleIds,
    hiddenByFilterIds,
    missingIds,
    shownHiddenToast,
  };
}
