import { create } from "zustand";
import type {
  GraphNode,
  MemoryCategory,
  MemoryStatus,
  SourceType,
  Uuid,
  VisualFilters,
} from "@/types/contracts";

function createInitialFilters(): VisualFilters {
  return {
    sourceTypes: [],
    projectIds: [],
    categories: [],
    statuses: [],
    onlyReusable: false,
    showOldVersions: false,
    solo: null,
  };
}

function toggleItem<T>(list: readonly T[], value: T): T[] {
  return list.includes(value) ? list.filter((item) => item !== value) : [...list, value];
}

const EMPTY_FILTER_NODE_IDS: Uuid[] = [];
const EMPTY_FILTER_NODE_ID_SET: ReadonlySet<Uuid> = new Set<Uuid>();

function normalizeFilterNodeIds(ids: readonly Uuid[]): { list: Uuid[]; set: ReadonlySet<Uuid> } {
  if (ids.length === 0) {
    return { list: EMPTY_FILTER_NODE_IDS, set: EMPTY_FILTER_NODE_ID_SET };
  }
  const set = new Set<Uuid>();
  for (let i = 0; i < ids.length; i += 1) {
    const id = ids[i];
    if (id) set.add(id);
  }
  if (set.size === 0) {
    return { list: EMPTY_FILTER_NODE_IDS, set: EMPTY_FILTER_NODE_ID_SET };
  }
  return { list: Array.from(set), set };
}

/** Returns true when any visual filter, solo chip, search query, or node-ID subset filter is active. */
export function hasActiveVisualFilters(
  filters: VisualFilters,
  searchQuery: string,
  filterNodeIds?: readonly Uuid[] | ReadonlySet<Uuid>,
): boolean {
  const hasSubset = filterNodeIds
    ? "size" in filterNodeIds
      ? filterNodeIds.size > 0
      : filterNodeIds.length > 0
    : false;
  return (
    filters.sourceTypes.length > 0 ||
    filters.projectIds.length > 0 ||
    filters.categories.length > 0 ||
    filters.statuses.length > 0 ||
    filters.onlyReusable ||
    filters.solo !== null ||
    searchQuery.trim().length > 0 ||
    hasSubset
  );
}

/**
 * Replaced and archived versions stay off the map (their text lives on in the current
 * memory's version history) unless the user asks for them: the "old versions" switch or a
 * status chip for that state.
 */
export function hidesOldVersion(node: GraphNode, filters: VisualFilters): boolean {
  if (node.status === "active" || filters.showOldVersions) return false;
  if (filters.statuses.includes(node.status)) return false;
  return !(filters.solo?.dimension === "status" && filters.solo.value === node.status);
}

/**
 * Whether the renderer must test each node: user filters, or old versions to hide. Unlike
 * `hasActiveVisualFilters`, hiding old versions is the default and does not light the
 * "filters on" state of the dock.
 */
export function visualFilteringApplies(
  filters: VisualFilters,
  searchQuery: string,
  filterNodeIds?: readonly Uuid[] | ReadonlySet<Uuid>,
): boolean {
  return !filters.showOldVersions || hasActiveVisualFilters(filters, searchQuery, filterNodeIds);
}

/** Pure filter predicate used by the 3D renderer (scales non-matching instances to 0). */
export function matchesVisualFilters(
  node: GraphNode,
  filters: VisualFilters,
  searchQuery: string,
  filterNodeIds?: readonly Uuid[] | ReadonlySet<Uuid>,
): boolean {
  if (hidesOldVersion(node, filters)) return false;
  if (filterNodeIds) {
    if ("has" in filterNodeIds) {
      if (filterNodeIds.size > 0 && !filterNodeIds.has(node.id)) return false;
    } else if (filterNodeIds.length > 0 && !filterNodeIds.includes(node.id)) {
      return false;
    }
  }

  if (filters.solo) {
    const { dimension, value } = filters.solo;
    if (dimension === "source_type" && node.source_type !== value) return false;
    if (dimension === "category" && node.category !== value) return false;
    if (dimension === "status" && node.status !== value) return false;
    if (dimension === "project") {
      const nodeProject = node.project_id ?? "global";
      if (nodeProject !== value) return false;
    }
  } else {
    if (filters.sourceTypes.length > 0 && !filters.sourceTypes.includes(node.source_type)) {
      return false;
    }
    if (filters.projectIds.length > 0 && !filters.projectIds.includes(node.project_id)) {
      return false;
    }
    if (filters.categories.length > 0 && !filters.categories.includes(node.category)) {
      return false;
    }
    if (filters.statuses.length > 0 && !filters.statuses.includes(node.status)) {
      return false;
    }
  }

  if (filters.onlyReusable && !node.is_reusable) return false;

  if (searchQuery.length > 0) {
    const trimmed = searchQuery.trim().toLowerCase();
    if (trimmed.length > 0 && !node.preview.toLowerCase().includes(trimmed)) {
      return false;
    }
  }

  return true;
}

export interface FiltersState {
  filters: VisualFilters;
  searchQuery: string;
  /** Optional explicit node-ID subset filter (used by `focusNodes(..., { mode: "filter" })`). */
  filterNodeIds: Uuid[];
  /** Shared O(1) Set mirror of `filterNodeIds` to avoid O(n*m) lookups & duplicate Set builds. */
  filterNodeIdSet: ReadonlySet<Uuid>;
  /** Optional human-readable label for the active node-ID subset filter (e.g. group or query). */
  filterNodeLabel: string | null;
  toggleSourceType: (sourceType: SourceType) => void;
  toggleProjectId: (projectId: Uuid | null) => void;
  toggleCategory: (category: MemoryCategory) => void;
  toggleStatus: (status: MemoryStatus) => void;
  setOnlyReusable: (onlyReusable: boolean) => void;
  setShowOldVersions: (showOldVersions: boolean) => void;
  setSolo: (solo: VisualFilters["solo"]) => void;
  setSearchQuery: (query: string) => void;
  setFilterNodeIds: (ids: readonly Uuid[], label?: string | null) => void;
  applyNodeSubsetFilter: (ids: readonly Uuid[], label?: string | null) => void;
  clearFilterNodeIds: () => void;
  clearProjectReferences: (projectId: Uuid) => void;
  resetFilters: () => void;
}

export const useFiltersStore = create<FiltersState>((set) => ({
  filters: createInitialFilters(),
  searchQuery: "",
  filterNodeIds: EMPTY_FILTER_NODE_IDS,
  filterNodeIdSet: EMPTY_FILTER_NODE_ID_SET,
  filterNodeLabel: null,

  toggleSourceType: (sourceType) =>
    set((state) => ({
      filters: {
        ...state.filters,
        solo: null,
        sourceTypes: toggleItem(state.filters.sourceTypes, sourceType),
      },
    })),

  toggleProjectId: (projectId) =>
    set((state) => ({
      filters: {
        ...state.filters,
        solo: null,
        projectIds: toggleItem(state.filters.projectIds, projectId),
      },
    })),

  toggleCategory: (category) =>
    set((state) => ({
      filters: {
        ...state.filters,
        solo: null,
        categories: toggleItem(state.filters.categories, category),
      },
    })),

  toggleStatus: (status) =>
    set((state) => ({
      filters: {
        ...state.filters,
        solo: null,
        statuses: toggleItem(state.filters.statuses, status),
      },
    })),

  setOnlyReusable: (onlyReusable) =>
    set((state) => ({ filters: { ...state.filters, onlyReusable } })),
  setShowOldVersions: (showOldVersions) =>
    set((state) => ({ filters: { ...state.filters, showOldVersions } })),

  setSolo: (solo) => set((state) => ({ filters: { ...state.filters, solo } })),
  setSearchQuery: (searchQuery) => set({ searchQuery }),
  setFilterNodeIds: (ids, label) => {
    const { list, set: idSet } = normalizeFilterNodeIds(ids);
    const trimmedLabel = label?.trim() || null;
    set({
      filterNodeIds: list,
      filterNodeIdSet: idSet,
      filterNodeLabel: list.length > 0 ? trimmedLabel : null,
    });
  },
  applyNodeSubsetFilter: (ids, label) => {
    const { list, set: idSet } = normalizeFilterNodeIds(ids);
    const trimmedLabel = label?.trim() || null;
    set({
      filters: createInitialFilters(),
      searchQuery: "",
      filterNodeIds: list,
      filterNodeIdSet: idSet,
      filterNodeLabel: list.length > 0 ? trimmedLabel : null,
    });
  },
  clearFilterNodeIds: () =>
    set({
      filterNodeIds: EMPTY_FILTER_NODE_IDS,
      filterNodeIdSet: EMPTY_FILTER_NODE_ID_SET,
      filterNodeLabel: null,
    }),
  clearProjectReferences: (projectId) =>
    set((state) => {
      const hadInList = state.filters.projectIds.includes(projectId);
      const hadSolo =
        state.filters.solo?.dimension === "project" && state.filters.solo.value === projectId;
      if (!hadInList && !hadSolo) return state;
      return {
        filters: {
          ...state.filters,
          projectIds: hadInList
            ? state.filters.projectIds.filter((id) => id !== projectId)
            : state.filters.projectIds,
          solo: hadSolo ? null : state.filters.solo,
        },
      };
    }),
  resetFilters: () =>
    set((state) => ({
      // A display preference, not a filter: "Clear filters" keeps it.
      filters: { ...createInitialFilters(), showOldVersions: state.filters.showOldVersions },
      searchQuery: "",
      filterNodeIds: EMPTY_FILTER_NODE_IDS,
      filterNodeIdSet: EMPTY_FILTER_NODE_ID_SET,
      filterNodeLabel: null,
    })),
}));
