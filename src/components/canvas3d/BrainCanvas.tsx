import {
  Component,
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ErrorInfo,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { useTranslation } from "react-i18next";
import { Canvas } from "@react-three/fiber";
import { useShallow } from "zustand/react/shallow";
import {
  Clock,
  Crosshair,
  Filter,
  Folder,
  FolderCode,
  FolderInput,
  FolderKanban,
  Globe,
  Inbox,
  Pause,
  Play,
  Plug,
  Radio,
  RotateCcw,
  SearchCode,
  Share2,
  Sparkles,
  Upload,
  X,
} from "lucide-react";
import { backendCall } from "@/lib/backend";
import { focusNodes } from "@/lib/focusNodes";
import { formatCount } from "@/lib/format";
import {
  buildMoveSelectionSummary,
  formatMoveReportToast,
  isCodeProject,
  splitProjects,
  UNSORTED_PROJECT_COLOR,
  UNSORTED_PROJECT_NAME,
} from "@/lib/projects";
import { isBuiltinThemeId } from "@/lib/themeEngine";
import { ErrorAlert, Skeleton } from "@/components/ui";
import { usePrefersReducedMotion } from "@/lib/usePrefersReducedMotion";
import {
  useCustomGraphStore,
  useFiltersStore,
  useHardwareStore,
  useMemoryStore,
  useSettingsStore,
  useThemeStore,
  useUiStore,
} from "@/stores";
import { CobaltMark } from "@/components/shell/CobaltMark";
import { BranchSwitcher } from "@/components/tools/BranchSwitcher";
import {
  DEFAULT_MAX_NODES_PER_GROUP,
  type GraphNode,
  type MemoryCategory,
  type ProjectContainer,
  type Uuid,
} from "@/types/contracts";
import { BrainScene, type PulseVisibilitySummary } from "./BrainScene";
import { CustomGraphBar } from "./custom/CustomGraphBar";
import { computeCustomLayout } from "./custom/positions";
import { FilterDock } from "./FilterDock";
import type { ProjectedSpotlightLabel, SpotlightLabelDescriptor } from "./focusVisuals";
import { LayoutsPanel } from "./LayoutsPanel";
import {
  CanvasTooltipOverlay,
  computeTooltipPosition,
  type TooltipPointer,
} from "./NodeTooltip";
import { PulseEdgeIndicator, type PulseIndicatorSafeInsets } from "./PulseEdgeIndicator";
import { SynapticHud } from "./SynapticHud";
import { ThemeWarningsBanner } from "./ThemeWarningsBanner";
import { useSceneVisibility } from "./useSceneVisibility";
import { useVectorMap } from "./useVectorMap";
import { VectorSpaceLegend } from "./VectorSpaceLegend";

const NodeInspector = lazy(() =>
  import("@/components/inspector/NodeInspector").then((m) => ({ default: m.NodeInspector })),
);
const FolderPickerDialog = lazy(() =>
  import("@/components/projects/FolderPickerDialog").then((m) => ({
    default: m.FolderPickerDialog,
  })),
);
const CleanBrainPanel = lazy(() =>
  import("@/components/tools/CleanBrainPanel").then((m) => ({ default: m.CleanBrainPanel })),
);
const RagDebugger = lazy(() =>
  import("@/components/tools/RagDebugger").then((m) => ({ default: m.RagDebugger })),
);
const TimeTravelBar = lazy(() =>
  import("@/components/tools/TimeTravelBar").then((m) => ({ default: m.TimeTravelBar })),
);

type ActiveDrawer = "none" | "inspector" | "rag" | "clean";

interface CanvasErrorBoundaryProps {
  fallback: ReactNode;
  children: ReactNode;
}

interface CanvasErrorBoundaryState {
  hasError: boolean;
}

class CanvasErrorBoundary extends Component<
  CanvasErrorBoundaryProps,
  CanvasErrorBoundaryState
> {
  override state: CanvasErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): CanvasErrorBoundaryState {
    return { hasError: true };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error("WebGL Canvas error:", error, info);
  }

  override render(): ReactNode {
    if (this.state.hasError) {
      return this.props.fallback;
    }
    return this.props.children;
  }
}

export function BrainCanvas() {
  const { t, i18n } = useTranslation();
  const currentLanguage = i18n.resolvedLanguage ?? i18n.language;
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasWrapperRef = useRef<HTMLDivElement>(null);
  const topToolbarRef = useRef<HTMLDivElement>(null);
  const bottomDockRef = useRef<HTMLDivElement>(null);
  const hudWrapperRef = useRef<HTMLDivElement>(null);

  const {
    graph,
    nodeById,
    loading,
    graphError,
    selectedNodeId,
    selectedNodeIds,
    highlightedNodeIds,
    loadGraph,
    setHoveredNodeId,
    setSelectedNodeId,
    toggleNodeSelection,
    clearMultiSelection,
  } = useMemoryStore(
    useShallow((s) => ({
      graph: s.graph,
      nodeById: s.nodeById,
      loading: s.loading,
      graphError: s.error,
      selectedNodeId: s.selectedNodeId,
      selectedNodeIds: s.selectedNodeIds,
      highlightedNodeIds: s.highlightedNodeIds,
      loadGraph: s.loadGraph,
      setHoveredNodeId: s.setHoveredNodeId,
      setSelectedNodeId: s.setSelectedNodeId,
      toggleNodeSelection: s.toggleNodeSelection,
      clearMultiSelection: s.clearMultiSelection,
    })),
  );

  const {
    manifest,
    installedThemes,
    activeLayout,
    clusterSizeMetric,
    showConnections,
    autoRotatePaused,
    setActiveLayout,
    setClusterSizeMetric,
    toggleShowConnections,
    toggleAutoRotatePaused,
    pushThemeToast,
  } = useThemeStore(
    useShallow((s) => ({
      manifest: s.manifest,
      installedThemes: s.installedThemes,
      activeLayout: s.activeLayout,
      clusterSizeMetric: s.clusterSizeMetric,
      showConnections: s.showConnections,
      autoRotatePaused: s.autoRotatePaused,
      setActiveLayout: s.setActiveLayout,
      setClusterSizeMetric: s.setClusterSizeMetric,
      toggleShowConnections: s.toggleShowConnections,
      toggleAutoRotatePaused: s.toggleAutoRotatePaused,
      pushThemeToast: s.pushThemeToast,
    })),
  );
  const prefersReducedMotion = usePrefersReducedMotion();
  const sceneVisible = useSceneVisibility(containerRef);
  const vectorMap = useVectorMap(activeLayout === "vector_space", graph);
  // While the first PCA of a session is loading, keep showing the previous layout: laying out the
  // raw positions first looked like a detour through "galaxy" before the real vector space.
  const vectorPending =
    activeLayout === "vector_space" &&
    vectorMap.layoutDataKey === "raw" &&
    (vectorMap.state.status === "loading" || vectorMap.state.status === "idle");
  const shownLayoutRef = useRef(activeLayout);
  if (!vectorPending) shownLayoutRef.current = activeLayout;
  const sceneLayout = vectorPending ? shownLayoutRef.current : activeLayout;

  const { appInfo, setActiveNav, openToolsTab, openUnsortedView } = useUiStore(
    useShallow((s) => ({
      appInfo: s.appInfo,
      setActiveNav: s.setActiveNav,
      openToolsTab: s.openToolsTab,
      openUnsortedView: s.openUnsortedView,
    })),
  );

  const themeBasePath = useMemo(() => {
    if (isBuiltinThemeId(manifest.id)) return null;
    const installed = installedThemes.find((item) => item.id === manifest.id);
    if (installed?.local_path && !installed.local_path.startsWith("builtin://")) {
      return installed.local_path;
    }
    if (appInfo?.data_dir) {
      const clean = appInfo.data_dir.replace(/[\\/]+$/, "");
      const sep = clean.includes("\\") && !clean.includes("/") ? "\\" : "/";
      return `${clean}${sep}themes${sep}${manifest.id}`;
    }
    return null;
  }, [appInfo?.data_dir, installedThemes, manifest.id]);

  const { hardwareTier, readOnly, daemonStatus } = useSettingsStore(
    useShallow((s) => ({
      hardwareTier: s.settings.hardware_tier,
      readOnly: s.settings.read_only,
      daemonStatus: s.daemonStatus,
    })),
  );
  const hardwareProfile = useHardwareStore((s) => s.profile);

  // Custom graph shown instead of the layout (v1.25.0)
  const {
    active: activeCustomGraph,
    loading: customGraphLoading,
    error: customGraphError,
    close: closeCustomGraph,
    clearError: clearCustomGraphError,
    show: showCustomGraph,
  } = useCustomGraphStore(
    useShallow((s) => ({
      active: s.active,
      loading: s.loading,
      error: s.error,
      close: s.close,
      clearError: s.clearError,
      show: s.show,
    })),
  );
  const customLayout = useMemo(
    () => (activeCustomGraph ? computeCustomLayout(activeCustomGraph.resolved) : null),
    [activeCustomGraph],
  );
  // The filter dock counts what the scene draws: a custom graph's nodes, or the vector space's
  // notes with a vector (not every node of the branch).
  const sceneNodes = (vectorMap.graph ?? graph)?.nodes;
  const allNodes = graph?.nodes;
  const dockNodes = useMemo(() => {
    if (!activeCustomGraph) return sceneNodes ?? [];
    const shown = new Set(activeCustomGraph.resolved.nodes.map((n) => n.memory_id));
    return (allNodes ?? []).filter((n) => shown.has(n.id));
  }, [activeCustomGraph, allNodes, sceneNodes]);

  // Legend entries for the colors actually on screen, most common first (resolveNodeColorHex:
  // core pin > reusable > category color).
  const legendItems = useMemo(() => {
    const nodes = dockNodes;
    if (nodes.length === 0) return [];
    let pins = 0;
    let reusable = 0;
    const byCategory = new Map<MemoryCategory, number>();
    for (const n of nodes) {
      if (n.is_core_pin) pins += 1;
      else if (n.is_reusable) reusable += 1;
      else byCategory.set(n.category, (byCategory.get(n.category) ?? 0) + 1);
    }
    const palette = manifest.palette;
    const items: { key: string; color: string; label: string }[] = [...byCategory.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 4)
      .map(([category]) => ({
        key: category,
        color: palette.category_colors[category] ?? palette.node,
        label: t(`categories.${category}`),
      }));
    if (reusable > 0) items.push({ key: "reusable", color: palette.reusable, label: t("brain.reusable") });
    if (pins > 0) items.push({ key: "pin", color: palette.core_pin, label: t("brain.corePin") });
    return items;
  }, [dockNodes, manifest.palette, t]);

  // A counted bubble opens its group: show the same graph with more nodes per group.
  const expandCustomGroups = useCallback(() => {
    const current = useCustomGraphStore.getState().active;
    if (!current) return;
    const limit = current.spec.max_nodes_per_group ?? DEFAULT_MAX_NODES_PER_GROUP;
    if (limit >= DEFAULT_MAX_NODES_PER_GROUP) return;
    void showCustomGraph(
      { ...current.spec, max_nodes_per_group: Math.min(DEFAULT_MAX_NODES_PER_GROUP, limit * 4) },
      current.temporary,
      current.sourceClient,
    );
  }, [showCustomGraph]);

  const { filters, searchQuery, filterNodeIdSet, filterNodeLabel, clearFilterNodeIds } =
    useFiltersStore(
      useShallow((s) => ({
        filters: s.filters,
        searchQuery: s.searchQuery,
        filterNodeIdSet: s.filterNodeIdSet,
        filterNodeLabel: s.filterNodeLabel,
        clearFilterNodeIds: s.clearFilterNodeIds,
      })),
    );

  const subsetMatchedCount = useMemo(() => {
    if (filterNodeIdSet.size === 0) return 0;
    if (!graph) return filterNodeIdSet.size;
    let matched = 0;
    for (const id of filterNodeIdSet) {
      if (nodeById.has(id)) matched += 1;
    }
    return matched;
  }, [filterNodeIdSet, graph, nodeById]);

  // Imperative refs keep pointer moves & node hovers completely outside BrainCanvas React state
  const pointerRef = useRef<TooltipPointer>({ x: 0, y: 0 });
  const containerRectRef = useRef<{ left: number; top: number; width: number; height: number } | null>(
    null,
  );
  const tooltipElRef = useRef<HTMLDivElement | null>(null);
  const [resetSignal, setResetSignal] = useState(0);
  const [centerViewSignal, setCenterViewSignal] = useState(0);
  const [anyNodeInView, setAnyNodeInView] = useState(true);
  const [activeDrawer, setActiveDrawer] = useState<ActiveDrawer>(() =>
    selectedNodeId ? "inspector" : "none",
  );
  const [timeTravelOpen, setTimeTravelOpen] = useState(false);
  const [moveSelectionOpen, setMoveSelectionOpen] = useState(false);
  const [projectContainers, setProjectContainers] = useState<readonly ProjectContainer[]>([]);
  const [pulseVisibility, setPulseVisibility] = useState<PulseVisibilitySummary | null>(null);
  const [spotlightLabels, setSpotlightLabels] = useState<readonly SpotlightLabelDescriptor[]>([]);
  const spotlightLabelElsRef = useRef<Map<string, HTMLDivElement>>(new Map());

  // Freeze initial Canvas camera config so re-renders / layout changes never touch camera props
  const initialCanvasCameraRef = useRef({
    position: manifest.camera.position,
    fov: manifest.camera.fov,
    near: 0.1,
    far: 3000,
  });
  const [indicatorSafeInsets, setIndicatorSafeInsets] = useState<PulseIndicatorSafeInsets>({
    top: 68,
    bottom: 72,
    containerWidth: 800,
    containerHeight: 600,
    hudRight: 0,
    hudTopFromBottom: 0,
  });

  // Measure top toolbar, bottom dock, and SynapticHud bounds so PulseEdgeIndicator never overlaps buttons
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const measure = () => {
      const containerRect = container.getBoundingClientRect();
      if (containerRect.width <= 0 || containerRect.height <= 0) return;
      containerRectRef.current = {
        left: containerRect.left,
        top: containerRect.top,
        width: containerRect.width,
        height: containerRect.height,
      };

      const topEl = topToolbarRef.current;
      const topInset = topEl
        ? Math.max(56, Math.ceil(topEl.getBoundingClientRect().bottom - containerRect.top) + 12)
        : 68;

      const dockEl = bottomDockRef.current;
      const dockRect = dockEl?.getBoundingClientRect();
      const bottomInset =
        dockRect && dockRect.height > 0
          ? Math.max(56, Math.ceil(containerRect.bottom - dockRect.top) + 12)
          : 56;

      const hudEl = hudWrapperRef.current;
      const hudRect = hudEl?.getBoundingClientRect();
      const hudVisibleNow = Boolean(hudRect && hudRect.height > 0 && hudRect.width > 0);
      const hudRight = hudVisibleNow && hudRect ? Math.ceil(hudRect.right - containerRect.left) : 0;
      const hudTopFromBottom =
        hudVisibleNow && hudRect ? Math.ceil(containerRect.bottom - hudRect.top) : 0;

      const nextWidth = Math.round(containerRect.width);
      const nextHeight = Math.round(containerRect.height);

      setIndicatorSafeInsets((prev) =>
        prev.top === topInset &&
        prev.bottom === bottomInset &&
        prev.containerWidth === nextWidth &&
        prev.containerHeight === nextHeight &&
        prev.hudRight === hudRight &&
        prev.hudTopFromBottom === hudTopFromBottom
          ? prev
          : {
              top: topInset,
              bottom: bottomInset,
              containerWidth: nextWidth,
              containerHeight: nextHeight,
              hudRight,
              hudTopFromBottom,
            },
      );
    };

    measure();
    if (typeof ResizeObserver === "undefined") return;

    const observer = new ResizeObserver(measure);
    observer.observe(container);
    if (topToolbarRef.current) observer.observe(topToolbarRef.current);
    if (bottomDockRef.current) observer.observe(bottomDockRef.current);
    if (hudWrapperRef.current) observer.observe(hudWrapperRef.current);
    return () => observer.disconnect();
  }, [graph?.nodes.length, timeTravelOpen]);

  useEffect(() => {
    if (!graph && !loading) {
      void loadGraph();
    }
  }, [graph, loading, loadGraph]);

  // Open Node Inspector automatically when a node is selected
  useEffect(() => {
    if (selectedNodeId) {
      setActiveDrawer("inspector");
    } else if (activeDrawer === "inspector") {
      setActiveDrawer("none");
    }
  }, [selectedNodeId]); // eslint-disable-line react-hooks/exhaustive-deps

  const projectById = useMemo(() => {
    return new Map(graph?.projects.map((p) => [p.project.id, p.project]) ?? []);
  }, [graph?.projects]);

  const { regular: regularProjects, unsorted: unsortedProject } = useMemo(
    () => splitProjects(graph?.projects ?? []),
    [graph?.projects],
  );

  const unsortedCount = useMemo(() => {
    if (!unsortedProject || !graph) return unsortedProject?.vector_count ?? 0;
    const targetId = unsortedProject.project.id;
    let nodeCount = 0;
    for (let i = 0; i < graph.nodes.length; i += 1) {
      const n = graph.nodes[i];
      if (n && n.project_id === targetId && n.status !== "superseded") {
        nodeCount += 1;
      }
    }
    return Math.max(unsortedProject.vector_count, nodeCount);
  }, [graph, unsortedProject]);

  const handleHoverNode = useCallback(
    (node: GraphNode | null) => {
      setHoveredNodeId(node ? node.id : null);
    },
    [setHoveredNodeId],
  );

  const handleSelectNode = useCallback(
    (node: GraphNode | null, additive = false) => {
      if (additive) {
        if (node) {
          toggleNodeSelection(node.id);
        }
        return;
      }
      setSelectedNodeId(node ? node.id : null);
    },
    [setSelectedNodeId, toggleNodeSelection],
  );

  const selectedNodesList = useMemo<GraphNode[]>(() => {
    if (!graph || selectedNodeIds.size === 0) return [];
    const list: GraphNode[] = [];
    for (const id of selectedNodeIds) {
      const node = nodeById.get(id);
      if (node) list.push(node);
    }
    return list;
  }, [graph, nodeById, selectedNodeIds]);

  const multiMoveSummary = useMemo(
    () => buildMoveSelectionSummary(selectedNodesList, graph?.nodes),
    [graph?.nodes, selectedNodesList],
  );

  const multiMoveInfoBanner = useMemo(() => {
    const { sourceDocIds, standaloneMemoryIds, documentFragmentsCount } = multiMoveSummary;
    if (sourceDocIds.length === 0) return null;
    if (sourceDocIds.length === 1 && standaloneMemoryIds.length === 0) {
      return t("folders.moveWholeDocumentNotice", { count: documentFragmentsCount });
    }
    if (standaloneMemoryIds.length === 0) {
      return t("folders.moveWholeDocumentsNotice", {
        docs: sourceDocIds.length,
        fragments: documentFragmentsCount,
      });
    }
    return t("folders.moveMixedSelectionNotice", {
      docs: sourceDocIds.length,
      fragments: documentFragmentsCount,
      standalone: standaloneMemoryIds.length,
    });
  }, [multiMoveSummary, t]);

  const handleConfirmMoveSelection = useCallback(
    async (projectId: Uuid | null, targetName: string) => {
      if (selectedNodesList.length === 0) {
        setMoveSelectionOpen(false);
        return;
      }
      const report = await backendCall("move_to_project", {
        ...multiMoveSummary.request,
        project_id: projectId,
      });
      setMoveSelectionOpen(false);
      clearMultiSelection();
      await loadGraph(undefined, { suppressArrivals: true });
      pushThemeToast({
        kind: "saved",
        message: formatMoveReportToast(report, targetName, t),
      });
    },
    [clearMultiSelection, loadGraph, multiMoveSummary.request, pushThemeToast, selectedNodesList.length, t],
  );

  const handleInspectMemoryId = useCallback((id: string) => {
    focusNodes([id], { mode: "focus", navigate: false, select: true });
  }, []);

  const handleFocusOffScreenPulses = useCallback((ids: readonly string[]) => {
    if (ids.length === 0) return;
    focusNodes(ids, { mode: "focus", navigate: false, select: false });
  }, []);

  const handleRevealFilteredPulses = useCallback((ids: readonly string[]) => {
    focusNodes(ids, {
      mode: "focus",
      navigate: false,
      select: false,
      clearFiltersIfHidden: true,
    });
  }, []);

  const handleSpotlightLabelPositions = useCallback(
    (positions: readonly ProjectedSpotlightLabel[]) => {
      const els = spotlightLabelElsRef.current;
      if (positions.length === 0) {
        for (const el of els.values()) {
          el.style.opacity = "0";
        }
        return;
      }
      for (const pos of positions) {
        const el = els.get(pos.id);
        if (!el) continue;
        if (pos.opacity <= 0.005) {
          el.style.opacity = "0";
          continue;
        }
        const halfW = el.offsetWidth * 0.5;
        const height = el.offsetHeight;
        el.style.left = `${Math.round(pos.x - halfW)}px`;
        el.style.top = `${Math.round(pos.y - height - pos.liftPx)}px`;
        el.style.opacity = pos.opacity.toFixed(3);
      }
    },
    [],
  );

  const handleCloseDrawer = useCallback(() => {
    setActiveDrawer("none");
    setSelectedNodeId(null);
  }, [setSelectedNodeId]);

  const handleCloseToolDrawer = useCallback(() => {
    setActiveDrawer("none");
  }, []);

  // One right-side panel at a time: a drawer (inspector, RAG debugger, clean brain) folds the
  // Layouts panel while it is open and unfolds it again when it closes. Unfolding Layouts by hand
  // closes the drawer instead. Side by side they left the map a narrow strip.
  const layoutsPanelCollapsed = useUiStore((s) => s.layoutsPanelCollapsed);
  const foldedForDrawerRef = useRef(false);
  const drawerOpen = activeDrawer !== "none";
  const drawerOpenRef = useRef(drawerOpen);
  drawerOpenRef.current = drawerOpen;
  useEffect(() => {
    const ui = useUiStore.getState();
    if (drawerOpen && !ui.layoutsPanelCollapsed) {
      foldedForDrawerRef.current = true;
      ui.setLayoutsPanelCollapsed(true);
    } else if (!drawerOpen && foldedForDrawerRef.current) {
      foldedForDrawerRef.current = false;
      ui.setLayoutsPanelCollapsed(false);
    }
  }, [drawerOpen]);
  const wasCollapsedRef = useRef(layoutsPanelCollapsed);
  useEffect(() => {
    const unfolded = wasCollapsedRef.current && !layoutsPanelCollapsed;
    wasCollapsedRef.current = layoutsPanelCollapsed;
    if (!unfolded || !drawerOpenRef.current) return;
    foldedForDrawerRef.current = false;
    setActiveDrawer("none");
    setSelectedNodeId(null);
  }, [layoutsPanelCollapsed, setSelectedNodeId]);

  const toggleDrawer = (target: Exclude<ActiveDrawer, "none" | "inspector">) => {
    setActiveDrawer((prev) => (prev === target ? "none" : target));
  };

  const handlePointerEnter = useCallback(() => {
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return;
    containerRectRef.current = {
      left: rect.left,
      top: rect.top,
      width: rect.width,
      height: rect.height,
    };
  }, []);

  const handlePointerMove = useCallback((e: ReactPointerEvent<HTMLDivElement>) => {
    let rect = containerRectRef.current;
    if (!rect) {
      const domRect = containerRef.current?.getBoundingClientRect();
      if (!domRect) return;
      rect = {
        left: domRect.left,
        top: domRect.top,
        width: domRect.width,
        height: domRect.height,
      };
      containerRectRef.current = rect;
    }
    const next = { x: e.clientX - rect.left, y: e.clientY - rect.top };
    pointerRef.current = next;
    // Reposition mounted tooltip imperatively — zero React re-renders on pointermove
    const el = tooltipElRef.current;
    if (el) {
      const pos = computeTooltipPosition(next, rect.width, rect.height);
      el.style.left = `${pos.left}px`;
      el.style.top = `${pos.top}px`;
    }
  }, []);

  const sceneViewportInsets = useMemo(
    () => ({
      top: indicatorSafeInsets.top,
      bottom: indicatorSafeInsets.bottom,
    }),
    [indicatorSafeInsets.bottom, indicatorSafeInsets.top],
  );

  const isEco = hardwareTier === "eco";
  const fpsBadgeKey =
    hardwareTier === "eco"
      ? "brain.ecoFpsCap"
      : hardwareTier === "balanced"
        ? "brain.balancedFpsCap"
        : "brain.fpsUncapped";

  const isLowEndHardware = useMemo(() => {
    const hasDiscreteGpu =
      hardwareProfile?.gpus.some((g) => g.device_type === "discrete_gpu") ?? false;
    if (hardwareProfile) {
      const lowRam = hardwareProfile.total_ram_bytes <= 8.5 * 1024 * 1024 * 1024;
      const lowCores = hardwareProfile.logical_cores <= 4;
      return !hasDiscreteGpu && (lowRam || lowCores);
    }
    return typeof navigator !== "undefined" && (navigator.hardwareConcurrency || 4) <= 4;
  }, [hardwareProfile]);

  const maxDpr = isEco
    ? 1
    : hardwareTier === "balanced"
      ? isLowEndHardware
        ? 1.25
        : 1.5
      : isLowEndHardware
        ? 1.5
        : 2;

  const dpr = useMemo<[number, number]>(() => [1, maxDpr], [maxDpr]);
  const glConfig = useMemo(
    () => ({
      antialias: !isEco,
      powerPreference: (isEco ? "low-power" : "high-performance") as WebGLPowerPreference,
    }),
    [isEco],
  );

  const fallbackView = (
    <div className="flex h-full w-full flex-col items-center justify-center gap-2 p-6 text-center">
      <h2 className="text-lg font-semibold tracking-tight text-bone">{t("brain.webglFallbackTitle")}</h2>
      <p className="max-w-sm text-xs text-bone-muted">{t("brain.webglFallbackDesc")}</p>
    </div>
  );

  return (
    <div className="flex h-full w-full overflow-hidden">
      {/* Main 3D viewport column */}
      <div
        ref={containerRef}
        onPointerEnter={handlePointerEnter}
        onPointerMove={handlePointerMove}
        onPointerLeave={() => handleHoverNode(null)}
        className="relative min-w-0 flex-1 overflow-hidden select-none"
        style={{ backgroundColor: manifest.palette.background }}
      >
        {/* Top HUD bar: left status + center layout switcher + right tool buttons */}
        <div
          ref={topToolbarRef}
          className="pointer-events-none absolute inset-x-3 top-3 z-20 flex flex-wrap items-start justify-between gap-2"
        >
          {/* Top-left: Branch Switcher, counts, FPS badge, Read-Only toggle, Daemon status */}
          <div className="flex flex-wrap items-center gap-1.5">
            <BranchSwitcher />

            {graph && (
              <div className="inline-flex items-center divide-x divide-rule rounded-[2px] border border-rule-strong bg-surface/95 font-mono text-[11px]">
                <span className="px-2.5 py-1 tabular-nums text-bone-muted">
                  {t("brain.nodesCount", { count: graph.nodes.length })}
                </span>
                <span className="px-2.5 py-1 tabular-nums text-bone-subtle">
                  {t("brain.projectsCount", { count: regularProjects.length })}
                </span>
              </div>
            )}

            {unsortedProject && unsortedCount > 0 && (
              <button
                type="button"
                onClick={openUnsortedView}
                title={t("unsorted.explanation")}
                className="pointer-events-auto inline-flex items-center gap-1.5 rounded-[2px] border border-dashed border-rule-strong bg-surface/95 px-2 py-1 font-mono text-[10px] text-bone-muted transition-colors hover:border-cobalt-ink/60 hover:text-bone"
              >
                <Inbox size={11} style={{ color: UNSORTED_PROJECT_COLOR }} aria-hidden />
                <span>{UNSORTED_PROJECT_NAME}</span>
                <span className="inline-flex min-w-[1.2rem] items-center justify-center rounded-[2px] border border-rule-strong bg-void px-1 py-0.25 text-[9px] font-semibold tabular-nums text-bone">
                  {unsortedCount}
                </span>
              </button>
            )}

            <span className="rounded-[2px] border border-cobalt-rule bg-cobalt-wash px-2 py-1 font-mono text-[10px] font-medium text-cobalt-ink">
              {t(fpsBadgeKey)}
            </span>

            {daemonStatus && (
              <span
                title={t("brain.daemonTooltip", {
                  clients: daemonStatus.clients.length,
                })}
                className="hidden items-center gap-1.5 rounded-[2px] border border-rule bg-surface/90 px-2 py-1 font-mono text-[10px] text-bone-subtle xl:inline-flex"
              >
                <Radio
                  size={10}
                  className={daemonStatus.running ? "text-verdigris" : "text-bone-subtle"}
                  aria-hidden
                />
                <span>
                  {daemonStatus.running
                    ? t("brain.daemonOnline", { clients: daemonStatus.clients.length })
                    : t("brain.daemonOffline")}
                </span>
              </span>
            )}
          </div>

          {/* Top-right: Connections toggle + Governance Tools + Camera Reset */}
          <div className="pointer-events-auto flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={toggleShowConnections}
              aria-pressed={showConnections}
              title={t("brain.showConnectionsHint")}
              className={`inline-flex items-center gap-1.5 rounded-[2px] border px-2 py-1 font-mono text-[11px] transition-colors ${
                showConnections
                  ? "border-cobalt-rule bg-cobalt-wash font-semibold text-cobalt-ink"
                  : "border-rule-strong bg-surface/95 text-bone-muted hover:bg-surface-2 hover:text-bone"
              }`}
            >
              <Share2 size={12} aria-hidden />
              <span>{t("brain.showConnections")}</span>
            </button>

            <div className="inline-flex items-center gap-1 rounded-[2px] border border-rule-strong bg-surface/95 p-0.5">
              <button
                type="button"
                onClick={() => toggleDrawer("rag")}
                aria-pressed={activeDrawer === "rag"}
                title={t("rag.title")}
                className={`inline-flex items-center gap-1.5 rounded-[1px] px-2 py-1 font-mono text-[11px] transition-colors ${
                  activeDrawer === "rag"
                    ? "bg-cobalt-wash font-semibold text-cobalt-ink"
                    : "text-bone-muted hover:bg-surface-2 hover:text-bone"
                }`}
              >
                <SearchCode size={12} aria-hidden />
                <span className="hidden 2xl:inline">{t("rag.shortLabel")}</span>
              </button>

              <button
                type="button"
                onClick={() => setTimeTravelOpen((v) => !v)}
                aria-pressed={timeTravelOpen}
                title={t("timeTravel.title")}
                className={`inline-flex items-center gap-1.5 rounded-[1px] px-2 py-1 font-mono text-[11px] transition-colors ${
                  timeTravelOpen
                    ? "bg-cobalt-wash font-semibold text-cobalt-ink"
                    : "text-bone-muted hover:bg-surface-2 hover:text-bone"
                }`}
              >
                <Clock size={12} aria-hidden />
                <span className="hidden 2xl:inline">{t("timeTravel.shortLabel")}</span>
              </button>

              <button
                type="button"
                onClick={() => toggleDrawer("clean")}
                aria-pressed={activeDrawer === "clean"}
                title={t("cleanBrain.title")}
                className={`inline-flex items-center gap-1.5 rounded-[1px] px-2 py-1 font-mono text-[11px] transition-colors ${
                  activeDrawer === "clean"
                    ? "bg-cobalt-wash font-semibold text-cobalt-ink"
                    : "text-bone-muted hover:bg-surface-2 hover:text-bone"
                }`}
              >
                <Sparkles size={12} aria-hidden />
                <span className="hidden 2xl:inline">{t("cleanBrain.shortLabel")}</span>
              </button>

              <span className="mx-0.5 h-4 w-px bg-rule" aria-hidden />

              {activeLayout === "project_islands" && graph && graph.nodes.length > 0 && (
                <button
                  type="button"
                  onClick={() => setCenterViewSignal((n) => n + 1)}
                  title={t("brain.centerViewIslandsHint")}
                  className="inline-flex items-center gap-1 rounded-[1px] px-2 py-1 font-mono text-[11px] text-bone-muted transition-colors hover:bg-surface-2 hover:text-bone"
                >
                  <Crosshair size={12} aria-hidden />
                  <span>{t("brain.centerView")}</span>
                </button>
              )}

              <span
                title={
                  prefersReducedMotion
                    ? t("brain.rotationDisabledReducedMotion")
                    : autoRotatePaused
                      ? t("brain.resumeRotation")
                      : t("brain.pauseRotation")
                }
                className="inline-flex"
              >
                <button
                  type="button"
                  disabled={prefersReducedMotion}
                  onClick={toggleAutoRotatePaused}
                  aria-pressed={prefersReducedMotion || autoRotatePaused}
                  aria-label={
                    prefersReducedMotion
                      ? t("brain.rotationDisabledReducedMotion")
                      : autoRotatePaused
                        ? t("brain.resumeRotation")
                        : t("brain.pauseRotation")
                  }
                  className={`inline-flex items-center gap-1 rounded-[1px] px-2 py-1 font-mono text-[11px] transition-colors disabled:cursor-not-allowed disabled:opacity-45 ${
                    !prefersReducedMotion && autoRotatePaused
                      ? "bg-cobalt-wash font-semibold text-cobalt-ink"
                      : "text-bone-muted hover:bg-surface-2 hover:text-bone disabled:hover:bg-transparent disabled:hover:text-bone-muted"
                  }`}
                >
                  {prefersReducedMotion || autoRotatePaused ? (
                    <Play size={12} aria-hidden />
                  ) : (
                    <Pause size={12} aria-hidden />
                  )}
                </button>
              </span>

              <button
                type="button"
                onClick={() => setResetSignal((n) => n + 1)}
                title={t("brain.resetCamera")}
                aria-label={t("brain.resetCamera")}
                className="inline-flex items-center gap-1 rounded-[1px] px-2 py-1 font-mono text-[11px] text-bone-muted transition-colors hover:bg-surface-2 hover:text-bone"
              >
                <RotateCcw size={12} aria-hidden />
              </button>
            </div>
          </div>
        </div>

        {/* Non-blocking theme shader / custom mesh warnings (THEME_SPEC §6.2) */}
        <div
          style={{ top: indicatorSafeInsets.top }}
          className="pointer-events-auto absolute right-3 z-25 max-w-md transition-[top] duration-300 ease-out"
        >
          <ThemeWarningsBanner />
        </div>

        {/* Vector space: what the PCA keeps of the real embeddings (v1.32.0) */}
        {!activeCustomGraph && activeLayout === "vector_space" && graph && graph.nodes.length > 0 && (
          <VectorSpaceLegend state={vectorMap.state} top={indicatorSafeInsets.top} />
        )}

        {/* Project / Folder Legend Overlay (when project_islands layout is active) */}
        {!activeCustomGraph &&
          activeLayout === "project_islands" &&
          projectContainers.length > 0 && (
            <div
              style={{ top: indicatorSafeInsets.top }}
              className="pointer-events-none absolute left-3 z-10 hidden max-w-xs flex-wrap gap-1.5 rounded-[2px] border border-rule bg-surface/90 p-2 font-mono text-[10px] transition-[top] duration-300 ease-out sm:flex"
            >
              {projectContainers.map((c) => {
                const proj = c.projectId ? projectById.get(c.projectId) : null;
                const displayLabel = c.projectId === null ? t("brain.globalScope") : c.label;
                return (
                  <span
                    key={c.id}
                    className="inline-flex items-center gap-1.5 rounded-[2px] border border-rule bg-void px-1.5 py-0.5 text-bone-muted"
                  >
                    <span
                      className="h-2 w-2 rounded-full"
                      style={{ backgroundColor: c.color }}
                    />
                    {c.projectId === null ? (
                      <Globe size={10} className="shrink-0 text-bone-subtle" aria-hidden />
                    ) : isCodeProject(proj) ? (
                      <FolderCode size={10} className="shrink-0 text-bone-subtle" aria-hidden />
                    ) : (
                      <Folder size={10} className="shrink-0 text-bone-subtle" aria-hidden />
                    )}
                    <span className="text-bone">{displayLabel}</span>
                    <span className="tabular-nums text-bone-subtle">
                      {clusterSizeMetric === "tokens"
                        ? `${c.totalTokens.toLocaleString()}t`
                        : `${c.vectorCount}v`}
                    </span>
                  </span>
                );
              })}
            </div>
          )}

        {/* Initial loading skeleton before graph arrives */}
        {loading && !graph && (
          <div
            className="cobalt-view-fade pointer-events-none absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 p-6"
            aria-busy="true"
            aria-label={t("shell.loading")}
          >
            <CobaltMark size={24} />
            <Skeleton className="h-1.5 w-40" />
          </div>
        )}

        {/* 3D R3F Canvas — demand-driven loop with visibility pause & adaptive DPR */}
        {graph && (
          <div ref={canvasWrapperRef} className="absolute inset-0">
            <CanvasErrorBoundary fallback={fallbackView}>
              <Canvas
                frameloop="never"
                resize={{ scroll: false, debounce: { scroll: 0, resize: 0 } }}
                shadows={false}
                dpr={dpr}
                camera={initialCanvasCameraRef.current}
                gl={glConfig}
              >
                <BrainScene
                  canvasWrapperRef={canvasWrapperRef}
                  customLayout={customLayout}
                  customKey={customLayout ? (activeCustomGraph?.key ?? null) : null}
                  customMotion={activeCustomGraph?.spec.motion ?? null}
                  onCustomBubbleClick={expandCustomGroups}
                  graph={vectorMap.graph ?? graph}
                  manifest={manifest}
                  themeBasePath={themeBasePath}
                  activeLayout={sceneLayout}
                  layoutDataKey={vectorMap.layoutDataKey}
                  clusterSizeMetric={clusterSizeMetric}
                  showConnections={showConnections}
                  autoRotatePaused={autoRotatePaused}
                  sceneVisible={sceneVisible}
                  viewportInsets={sceneViewportInsets}
                  hardwareTier={hardwareTier}
                  maxDpr={maxDpr}
                  filters={filters}
                  searchQuery={searchQuery}
                  filterNodeIdSet={filterNodeIdSet}
                  selectedNodeId={selectedNodeId}
                  selectedNodeIds={selectedNodeIds}
                  highlightedNodeIds={highlightedNodeIds}
                  resetSignal={resetSignal}
                  centerViewSignal={centerViewSignal}
                  onHoverNode={handleHoverNode}
                  onSelectNode={handleSelectNode}
                  onContainersChange={setProjectContainers}
                  onPulseVisibilityChange={setPulseVisibility}
                  onNodesInViewChange={setAnyNodeInView}
                  onSpotlightLabelsChange={setSpotlightLabels}
                  onSpotlightLabelPositions={handleSpotlightLabelPositions}
                />
              </Canvas>
            </CanvasErrorBoundary>
          </div>
        )}

        {/* Helpful empty state for a brand-new install with 0 memories */}
        {!loading && graph && graph.nodes.length === 0 && (
          <div className="pointer-events-none absolute inset-0 z-15 flex items-center justify-center p-6">
            <div className="cobalt-modal-enter pointer-events-auto w-full max-w-md rounded-[2px] border border-rule-strong bg-surface/95 p-6 text-center shadow-[0_20px_48px_rgba(0,0,0,0.7)] backdrop-blur-sm">
              <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-[2px] border border-cobalt-rule bg-cobalt-wash">
                <CobaltMark size={22} />
              </div>
              <h2 className="mt-4 text-xl font-semibold tracking-tight text-bone">
                {t("brain.emptyTitle")}
              </h2>
              <p className="mt-2 text-xs leading-relaxed text-bone-muted">
                {t("brain.emptyDesc")}
              </p>
              <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
                <button
                  type="button"
                  onClick={() => openToolsTab("importer")}
                  className="inline-flex items-center gap-1.5 rounded-[2px] border border-cobalt-rule bg-cobalt px-3.5 py-2 font-mono text-xs font-semibold text-bone transition-colors hover:bg-cobalt-bright"
                >
                  <Upload size={13} aria-hidden />
                  <span>{t("brain.emptyImportAction")}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setActiveNav("connectors")}
                  className="inline-flex items-center gap-1.5 rounded-[2px] border border-rule-strong bg-surface-2 px-3 py-2 font-mono text-xs text-bone-muted transition-colors hover:border-cobalt-ink/60 hover:text-bone"
                >
                  <Plug size={13} aria-hidden />
                  <span>{t("brain.emptyConnectAction")}</span>
                </button>
                <button
                  type="button"
                  onClick={() => openToolsTab("projects")}
                  className="inline-flex items-center gap-1.5 rounded-[2px] border border-rule-strong bg-surface-2 px-3 py-2 font-mono text-xs text-bone-muted transition-colors hover:border-cobalt-ink/60 hover:text-bone"
                >
                  <FolderKanban size={13} aria-hidden />
                  <span>{t("brain.emptyProjectAction")}</span>
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Load error state when initial graph fetch fails */}
        {!loading && !graph && graphError && (
          <div className="pointer-events-none absolute inset-0 z-15 flex items-center justify-center p-6">
            <div className="pointer-events-auto w-full max-w-md space-y-3 rounded-[2px] border border-cinnabar-rule bg-surface/95 p-5">
              <ErrorAlert error={graphError} />
              <div className="flex justify-center">
                <button
                  type="button"
                  onClick={() => void loadGraph(undefined, { forceFull: true })}
                  className="inline-flex items-center gap-1.5 rounded-[2px] border border-rule-strong bg-surface-2 px-3 py-1.5 font-mono text-xs text-bone hover:border-cobalt-ink/60"
                >
                  <RotateCcw size={12} aria-hidden />
                  {t("common.refresh")}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Off-screen / filtered-out live pulse edge indicator */}
        <PulseEdgeIndicator
          summary={pulseVisibility}
          safeInsets={indicatorSafeInsets}
          onFocusOffScreen={handleFocusOffScreenPulses}
          onRevealFiltered={handleRevealFilteredPulses}
        />

        {/* Subtle "Center view" hint when no visible node is inside the camera frustum */}
        {!anyNodeInView && graph && graph.nodes.length > 0 && (
          <button
            type="button"
            onClick={() => setCenterViewSignal((n) => n + 1)}
            title={
              activeLayout === "project_islands"
                ? t("brain.centerViewIslandsHint")
                : t("brain.centerViewHint")
            }
            style={{
              bottom: `${
                Math.max(indicatorSafeInsets.bottom + 8, 76) +
                (pulseVisibility?.edge === "bottom" ? 44 : 0)
              }px`,
            }}
            className="cobalt-panel-enter-up pointer-events-auto absolute left-1/2 z-25 inline-flex -translate-x-1/2 items-center gap-1.5 rounded-[2px] border border-cobalt-rule bg-surface/95 px-3 py-1.5 font-mono text-xs font-medium text-bone shadow-[0_8px_24px_rgba(0,0,0,0.65)] backdrop-blur-xs transition-colors hover:border-cobalt-ink hover:bg-cobalt-wash hover:text-cobalt-ink focus-visible:ring-1 focus-visible:ring-cobalt-ink focus-visible:outline-none"
          >
            <Crosshair size={13} className="shrink-0 text-cobalt-ink" aria-hidden />
            <span className="whitespace-nowrap">{t("brain.centerView")}</span>
          </button>
        )}

        {/* Floating short-title spotlight label(s) projected over located/focused node(s) */}
        {spotlightLabels.length > 0 && (
          <div className="pointer-events-none absolute inset-0 z-22 overflow-hidden" aria-live="polite">
            {spotlightLabels.map((lbl) => (
              <div
                key={lbl.id}
                ref={(el) => {
                  if (el) {
                    spotlightLabelElsRef.current.set(lbl.id, el);
                  } else {
                    spotlightLabelElsRef.current.delete(lbl.id);
                  }
                }}
                style={{
                  opacity: 0,
                  left: 0,
                  top: 0,
                  borderColor: lbl.accentHex,
                  boxShadow: "var(--cobalt-shadow-elevated)",
                }}
                className="pointer-events-none absolute max-w-[260px] rounded-[2px] border bg-surface/95 px-2.5 py-1.5 backdrop-blur-xs"
              >
                <div className="flex items-center gap-1.5">
                  <span
                    className="h-2 w-2 shrink-0 rounded-full"
                    style={{
                      backgroundColor: lbl.accentHex,
                      boxShadow: `0 0 8px ${lbl.accentHex}`,
                    }}
                    aria-hidden
                  />
                  <span className="truncate text-xs font-medium text-bone">{lbl.title}</span>
                </div>
                {lbl.subtitle && (
                  <p className="mt-0.5 truncate pl-3.5 font-mono text-[10px] text-bone-muted">
                    {lbl.subtitle}
                  </p>
                )}
                <span
                  aria-hidden
                  style={{ borderTopColor: lbl.accentHex }}
                  className="absolute -bottom-[6px] left-1/2 h-0 w-0 -translate-x-1/2 border-x-[5px] border-t-[5px] border-x-transparent"
                />
              </div>
            ))}
          </div>
        )}

        {/* Pointer-tracked hover tooltip (only for hovered node — THEME_SPEC §6.1) */}
        <CanvasTooltipOverlay
          projectById={projectById}
          pointerRef={pointerRef}
          containerRef={containerRef}
          tooltipElRef={tooltipElRef}
        />

        {/* Bottom overlays: Synaptic Live HUD, Time-Travel Bar, Filter Dock */}
        <div className="pointer-events-none absolute inset-x-3 bottom-3 z-20 flex flex-col gap-2">
          <div className="flex flex-wrap items-end justify-between gap-2">
            <div ref={hudWrapperRef} className="max-w-full">
              <SynapticHud />
            </div>

            {/* Color legend: what the dots on screen mean (category colors; pins and reusable
                memories override them). Custom graphs bring their own legend. */}
            {!activeCustomGraph && legendItems.length > 0 && (
              <div className="hidden items-center gap-3 rounded-[2px] border border-rule bg-surface/90 px-2.5 py-1 font-mono text-[10px] text-bone-muted lg:flex">
                {legendItems.map((item) => (
                  <span key={item.key} className="inline-flex items-center gap-1.5">
                    <span className="h-2 w-2 rounded-full" style={{ backgroundColor: item.color }} />
                    {item.label}
                  </span>
                ))}
              </div>
            )}
          </div>

          <div ref={bottomDockRef} className="flex flex-col gap-2">
            {(activeCustomGraph || customGraphLoading || customGraphError !== null) && (
              <CustomGraphBar
                graph={activeCustomGraph}
                loading={customGraphLoading}
                error={customGraphError}
                onClose={closeCustomGraph}
                onDismissError={clearCustomGraphError}
                reducedMotion={prefersReducedMotion}
              />
            )}
            {!activeCustomGraph && filterNodeIdSet.size > 0 && (
              <div
                role="status"
                aria-live="polite"
                className={`${
                  prefersReducedMotion ? "" : "cobalt-panel-enter-up"
                } pointer-events-auto flex flex-wrap items-center justify-between gap-2 rounded-[2px] border border-cobalt-rule bg-surface/95 px-3 py-2 shadow-[0_10px_28px_rgba(0,0,0,0.68)]`}
              >
                <div className="flex min-w-0 items-center gap-2 font-mono text-[11px] text-bone">
                  <span className="inline-flex h-5 shrink-0 items-center gap-1 rounded-[2px] border border-cobalt-rule bg-cobalt-wash px-1.5 font-semibold tabular-nums text-cobalt-ink">
                    <Filter size={10} aria-hidden />
                    <span>{formatCount(subsetMatchedCount, currentLanguage)}</span>
                  </span>
                  <span className="truncate">
                    {t("filterDock.subsetFilterBanner", {
                      count: subsetMatchedCount,
                      formattedCount: formatCount(subsetMatchedCount, currentLanguage),
                    })}
                  </span>
                  {filterNodeLabel && (
                    <span
                      title={filterNodeLabel}
                      className="hidden max-w-[220px] truncate text-[10px] text-bone-subtle sm:inline"
                    >
                      · {filterNodeLabel}
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  onClick={clearFilterNodeIds}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-[2px] border border-cobalt-rule bg-cobalt-wash px-2.5 py-1 font-mono text-[11px] font-semibold text-cobalt-ink transition-colors hover:bg-cobalt hover:text-on-accent focus-visible:ring-1 focus-visible:ring-cobalt-ink focus-visible:outline-none"
                >
                  <X size={12} aria-hidden />
                  <span>{t("filterDock.clearSubsetFilter")}</span>
                </button>
              </div>
            )}

            {selectedNodesList.length > 0 && (
              <div className="cobalt-panel-enter-up pointer-events-auto flex flex-wrap items-center justify-between gap-2 rounded-[2px] border border-cobalt-rule bg-surface/95 px-3 py-2 shadow-[0_10px_28px_rgba(0,0,0,0.68)]">
                <div className="flex items-center gap-2 font-mono text-[11px] text-bone">
                  <span className="inline-flex h-5 min-w-[1.4rem] items-center justify-center rounded-[2px] border border-cobalt-rule bg-cobalt-wash px-1.5 font-semibold tabular-nums text-cobalt-ink">
                    {selectedNodesList.length}
                  </span>
                  <span>
                    {t("folders.selectionCount", { count: selectedNodesList.length })}
                  </span>
                  <span className="hidden text-[10px] text-bone-subtle sm:inline">
                    · {t("folders.multiSelectHint")}
                  </span>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={readOnly}
                    onClick={() => setMoveSelectionOpen(true)}
                    className="inline-flex items-center gap-1.5 rounded-[2px] border border-cobalt-rule bg-cobalt px-2.5 py-1 font-mono text-[11px] font-semibold text-on-accent transition-colors hover:bg-cobalt-bright disabled:opacity-45"
                  >
                    <FolderInput size={12} aria-hidden />
                    <span>{t("folders.moveSelectionAction")}</span>
                  </button>
                  <button
                    type="button"
                    onClick={clearMultiSelection}
                    aria-label={t("folders.clearSelection")}
                    title={t("folders.clearSelection")}
                    className="inline-flex items-center gap-1 rounded-[2px] border border-rule-strong bg-surface-2 px-2 py-1 font-mono text-[11px] text-bone-muted hover:text-bone"
                  >
                    <X size={11} aria-hidden />
                  </button>
                </div>
              </div>
            )}

            {timeTravelOpen && (
              <Suspense fallback={null}>
                <TimeTravelBar onClose={() => setTimeTravelOpen(false)} />
              </Suspense>
            )}

            {graph && graph.nodes.length > 0 && (
              <FilterDock nodes={dockNodes} projects={graph.projects} />
            )}
          </div>
        </div>
      </div>

      {moveSelectionOpen && selectedNodesList.length > 0 && (
        <Suspense fallback={null}>
          <FolderPickerDialog
            mode="move"
            title={t("folders.moveSelectionDialogTitle", { count: selectedNodesList.length })}
            infoBanner={multiMoveInfoBanner}
            initialProjects={graph?.projects}
            onConfirm={handleConfirmMoveSelection}
            onCancel={() => setMoveSelectionOpen(false)}
          />
        </Suspense>
      )}

      {/* Collapsible Layouts Panel on the right edge of the 3D view */}
      <LayoutsPanel
        activeLayout={activeLayout}
        clusterSizeMetric={clusterSizeMetric}
        hasCustomMesh={Boolean(manifest.mesh_path)}
        onSelectLayout={setActiveLayout}
        onSelectSizeMetric={setClusterSizeMetric}
      />

      {/* Contextual Right Slide-Over Drawer (Node Inspector / RAG Debugger / Clean Brain) */}
      <Suspense fallback={null}>
        {activeDrawer === "inspector" && selectedNodeId && (
          <NodeInspector memoryId={selectedNodeId} onClose={handleCloseDrawer} />
        )}
        {activeDrawer === "rag" && (
          <RagDebugger
            onClose={handleCloseToolDrawer}
            onInspectMemory={handleInspectMemoryId}
          />
        )}
        {activeDrawer === "clean" && (
          <CleanBrainPanel
            onClose={handleCloseToolDrawer}
            onInspectMemory={handleInspectMemoryId}
          />
        )}
      </Suspense>
    </div>
  );
}
