import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentRef,
  type MutableRefObject,
  type RefObject,
} from "react";
import { useTranslation } from "react-i18next";
import * as THREE from "three";
import { useFrame, useStore, useThree } from "@react-three/fiber";
import { OrbitControls } from "@react-three/drei";
import { useShallow } from "zustand/react/shallow";
import { isTauri } from "@/lib/ipc";
import { pushHiddenByFilterToast } from "@/lib/focusNodes";
import { formatCount } from "@/lib/format";
import { GENERAL_FOLDER_COLOR, resolveProjectColor } from "@/lib/projects";
import { usePrefersReducedMotion } from "@/lib/usePrefersReducedMotion";
import {
  visualFilteringApplies,
  matchesVisualFilters,
  useFiltersStore,
  useMemoryStore,
  useSynapticStore,
  useThemeStore,
  useUiStore,
} from "@/stores";
import type {
  ClusterSizeMetric,
  GraphData,
  GraphMotion,
  GraphNode,
  HardwareTier,
  LayoutType,
  ProjectContainer,
  ThemeManifest,
  Uuid,
  Vec3,
  VisualFilters,
} from "@/types/contracts";
import {
  computeLayoutCameraFraming,
  computeNodeFocusCameraFraming,
} from "./cameraFraming";
import {
  computeSpotlightEnvelope,
  createSpotlightRingMaterial,
  extractShortNodeTitle,
  MAX_INDIVIDUAL_SPOTLIGHT_LABELS,
  resolveSpotlightAccentHex,
  SPOTLIGHT_DIM_OPACITY,
  type ProjectedSpotlightLabel,
  type SpotlightLabelDescriptor,
} from "./focusVisuals";
import { createNodeGeometry } from "./geometry";
import {
  buildIslandSlabsGeometry,
  createIslandLabelSprite,
  disposeIslandLabelSprite,
} from "./islandVisuals";
import { resolveLayoutFn } from "./layouts";
import {
  buildCompactBaselineFromLayoutResult,
  buildCompactBaselineFromPositions,
  canApplyIncrementalLayout,
  computeIncrementalLayoutDelta,
  computeNeuralLayerCounts,
  fingerprintNodeHashForLayout,
  mergeCompactIncrementalLayout,
  packNodesForWorker,
  syncProjectContainersMetadata,
  type CompactLayoutBaseline,
} from "./layouts/incremental";
import type { LayoutWorkerRequest, LayoutWorkerResponse } from "./layouts/layoutWorker";
import type { CustomGraphLayout } from "./custom/types";
import { CustomGraphOverlay } from "./custom/CustomGraphOverlay";
import {
  clearNodeArrivals,
  createArrivalVisualResources,
  createBuiltInEdgeMaterial,
  createNodeArrivalState,
  disposeArrivalVisualResources,
  enqueueNodeArrivals,
  getNodeArrivalOpacity,
  isNodeArrivalInFlight,
  stepNodeArrivals,
  syncEdgeArrivalAlphas,
  syncExistingArrivals,
  type EdgeArrivalBundle,
} from "./nodeArrival";
import {
  createNodePointMaterial,
  NODE_POINT_FRAGMENT_SHADER,
  NODE_POINT_VERTEX_SHADER,
} from "./pointShader";
import {
  prepareIncrementalSettle,
  prepareSandTransition,
  REDUCED_MOTION_FADE_SEC,
  smoothstep,
  stepSandTransition,
} from "./sandTransition";
import { SpatialHashGrid } from "./spatialIndex";
import {
  areCustomShadersAllowed,
  disposeParsedThemeGlb,
  hasAnyCustomShader,
  loadThemeGlb,
  loadThemeShaderSources,
  type LoadedThemeShaders,
  type ParsedThemeGlb,
} from "./themeAssets";
import {
  BACKGROUND_VERTEX_SHADER,
  createBackgroundShaderMaterial,
  createEdgeShaderMaterial,
  declaresColorAttribute,
  EDGE_FRAGMENT_SHADER,
  EDGE_VERTEX_SHADER,
  validateShaderProgram,
} from "./themeShaders";

const CAMERA_FOCUS_DURATION_SEC = 0.9;
const CAMERA_FOCUS_REDUCED_DURATION_SEC = 0.45;
const CAMERA_TRANSITION_DURATION_SEC = 0.8;
const AMBIENT_ROTATE_INERTIA_SEC = 1.2;
const DEFAULT_AMBIENT_ROTATE_RAD_PER_SEC = 0.085;
/** Ambient motion (rotation, orbits) eases to a stop after this long without user input, so an
 * unattended window stops redrawing (CPU, battery and the webview's per-frame memory). Any
 * pointer, wheel or key input resumes it with the usual inertia ramp. */
const IDLE_MOTION_PAUSE_MS = 180_000;
const BG_COLOR_CROSSFADE_SEC = 0.3;
const ENCRYPTED_TINT_COLOR = new THREE.Color("#64748B");
const FRUSTUM_CHECK_INTERVAL_MS = 160;
const PULSE_DIM_OPACITY = SPOTLIGHT_DIM_OPACITY;
const PULSE_VISIBILITY_REPORT_MS = 100;
const SPOTLIGHT_RING_CAPACITY = 256;
/** Above this selection size, skip per-node billboard rings to prevent overdraw & partial halos. */
const SPOTLIGHT_INDIVIDUAL_RING_MAX_NODES = 48;
const SPOTLIGHT_RING_SCREEN_PX = 76;
const INITIAL_CAPACITY = 1024;
const VOLUMETRIC_MAX_VISIBLE_NODES = 5_000;
const VOLUMETRIC_SCALE_MULTIPLIER = 0.45;
const WATCHDOG_FRAME_MS_THRESHOLD = 100;
const WATCHDOG_SUSTAINED_MS = 3_000;
const WATCHDOG_WINDOW_MS = 1_000;
const WATCHDOG_RING_SIZE = 256;
const IDLE_SETTLE_TAIL_MS = 500;
const ADAPTIVE_DPR_SLOW_SUSTAINED_MS = 1_200;
const ADAPTIVE_DPR_FAST_SUSTAINED_MS = 3_200;
const WORKER_LAYOUT_NODE_THRESHOLD = 2_500;
/** Small incremental deltas (<= 400 nodes) finish in < 0.5 ms synchronously, avoiding a Worker JSC VM. */
const INCREMENTAL_WORKER_THRESHOLD = 400;
/** Terminate the idle layout worker after 8 s so WebKit releases its separate JSC VM heap. */
const WORKER_IDLE_TERMINATE_MS = 8_000;
const INITIAL_EDGE_CAPACITY = 256;
const EDGE_POOL_SHRINK_THRESHOLD = INITIAL_EDGE_CAPACITY * 8;
const POINT_BUFFER_SHRINK_THRESHOLD = INITIAL_CAPACITY * 4;
const EMPTY_PROJECT_CONTAINERS: readonly ProjectContainer[] = [];
const STRUCTURAL_EDGE_BASE_OPACITY = 0.36;
const CUSTOM_MESH_BACKDROP_BASE_OPACITY = 0.15;
const ISLAND_SLABS_BASE_OPACITY = 0.78;

export type ViewportEdge = "top" | "bottom" | "left" | "right";

export interface PulseVisibilitySummary {
  totalActive: number;
  onScreenCount: number;
  offScreenCount: number;
  filteredOutCount: number;
  missingFromGraphCount: number;
  edge: ViewportEdge | null;
  /** Fraction [0.18 .. 0.82] along the active viewport edge. */
  edgeOffset: number;
  colorHex: string;
  offScreenIds: Uuid[];
  filteredOutIds: Uuid[];
}

interface FrameRateControllerProps {
  maxFps: number | null;
  maxDpr: number;
  minDpr: number;
  sceneVisible: boolean;
  sceneVisibleRef: MutableRefObject<boolean>;
  isActiveRef: MutableRefObject<() => boolean>;
  wakeRef: MutableRefObject<((immediate?: boolean) => void) | null>;
}

/**
 * Unified demand-aware, visibility-pausing, FPS-capped render loop with adaptive DPR.
 *
 * - Runs across all tiers (`<Canvas frameloop="never" />`): 30 FPS Eco, 60 FPS Balanced, uncapped Ultra.
 * - Stops RAF and simulation clock completely whenever the 3D canvas is not visible
 *   (`document.hidden`, window blur, another section, full-screen chat/overlay, or collapsed area).
 * - Resets the frame clock anchor on resume so time elapsed while paused is never applied as a jump,
 *   while leaving user rotation state and velocity untouched so rotation resumes at full speed on frame 1.
 * - Renders continuously while animations, auto-rotation, orbit damping, pulses, arrivals,
 *   spotlights, or custom shaders are active, then settles to 0% idle GPU burn until woken.
 * - Steps DPR down smoothly if sustained active frame time exceeds budget on low-end GPUs,
 *   and steps back up when headroom returns.
 */
function FrameRateController({
  maxFps,
  maxDpr,
  minDpr,
  sceneVisible,
  sceneVisibleRef,
  isActiveRef,
  wakeRef,
}: FrameRateControllerProps) {
  const advance = useThree((state) => state.advance);
  const setDpr = useThree((state) => state.setDpr);
  const gl = useThree((state) => state.gl);
  const store = useStore();
  const visibilityCtrlRef = useRef<{
    pause: () => void;
    resume: () => void;
  } | null>(null);

  useEffect(() => {
    // Take deterministic ownership of R3F's THREE.Clock so wall-clock time elapsed
    // while paused/idle never leaks into `clock.elapsedTime` or `useFrame` deltas.
    store.getState().clock.stop();

    const minFrameMs = maxFps !== null ? 1000 / maxFps : 0;
    const maxFirstFrameDtSec = maxFps !== null ? 1 / maxFps : 1 / 60;
    const slowWallMs = maxFps === 30 ? 46 : 26;
    const recoverWallMs = maxFps === 30 ? 37 : 19.5;
    const recoverCpuMs = maxFps === 30 ? 14 : 10;
    const deviceMaxDpr = Math.min(
      maxDpr,
      typeof window !== "undefined" ? Math.max(1, window.devicePixelRatio || 1) : maxDpr,
    );
    let currentDpr = Math.max(minDpr, Math.min(deviceMaxDpr, gl.getPixelRatio() || deviceMaxDpr));
    setDpr(currentDpr);

    let rafId = 0;
    let lastRenderTs = 0;
    let lastRenderWallMs: number | null = null;
    let resumeAnchorWallMs: number | null = null;
    let lastActiveTs = performance.now();
    let emaWallMs = maxFps === 30 ? 33.3 : 16.7;
    let emaCpuMs = 4;
    let slowSinceTs: number | null = null;
    let fastSinceTs: number | null = null;
    let disposed = false;

    const isEffectivelyVisible = () =>
      sceneVisibleRef.current && (typeof document === "undefined" || !document.hidden);

    const stopLoop = () => {
      if (rafId !== 0) {
        window.cancelAnimationFrame(rafId);
        rafId = 0;
      }
    };

    const resetClockAndBudget = () => {
      lastRenderTs = 0;
      lastRenderWallMs = null;
      resumeAnchorWallMs = null;
      slowSinceTs = null;
      fastSinceTs = null;
    };

    const pauseLoop = () => {
      stopLoop();
      resetClockAndBudget();
    };

    const renderSteppedFrame = (now: number, forceZeroDt = false) => {
      let dtSec = 0;
      if (!forceZeroDt) {
        if (lastRenderWallMs !== null) {
          dtSec = Math.max(0, Math.min((now - lastRenderWallMs) * 0.001, 0.1));
        } else if (resumeAnchorWallMs !== null) {
          // Reset frame clock on resume / idle wake: never apply paused duration as a jump.
          dtSec = Math.max(0, Math.min((now - resumeAnchorWallMs) * 0.001, maxFirstFrameDtSec));
        }
      }
      resumeAnchorWallMs = null;
      lastRenderWallMs = now;

      const clock = store.getState().clock;
      advance(clock.elapsedTime + dtSec);
    };

    const tick = (now: number) => {
      rafId = 0;
      if (disposed || !isEffectivelyVisible()) {
        pauseLoop();
        return;
      }

      const activeNow = isActiveRef.current();
      if (activeNow) {
        lastActiveTs = now;
      }

      if (minFrameMs === 0 || lastRenderTs === 0 || now - lastRenderTs >= minFrameMs - 0.5) {
        const frameStart = performance.now();
        const prevRender = lastRenderTs;
        lastRenderTs = now;
        renderSteppedFrame(now);
        const renderCpuMs = performance.now() - frameStart;

        // Track smoothed wall + CPU frame times during continuous active frames (ignore idle/hidden gaps)
        if (prevRender > 0 && activeNow) {
          const wallDt = now - prevRender;
          if (wallDt > 0 && wallDt < 250) {
            emaWallMs = emaWallMs * 0.85 + wallDt * 0.15;
            emaCpuMs = emaCpuMs * 0.85 + renderCpuMs * 0.15;

            if ((emaWallMs > slowWallMs || emaCpuMs > slowWallMs * 0.85) && currentDpr > minDpr + 0.01) {
              fastSinceTs = null;
              if (slowSinceTs === null) {
                slowSinceTs = now;
              } else if (now - slowSinceTs >= ADAPTIVE_DPR_SLOW_SUSTAINED_MS) {
                currentDpr = Math.max(minDpr, Math.round((currentDpr - 0.2) * 20) / 20);
                setDpr(currentDpr);
                slowSinceTs = now;
              }
            } else if (
              emaWallMs < recoverWallMs &&
              emaCpuMs < recoverCpuMs &&
              currentDpr < deviceMaxDpr - 0.01
            ) {
              slowSinceTs = null;
              if (fastSinceTs === null) {
                fastSinceTs = now;
              } else if (now - fastSinceTs >= ADAPTIVE_DPR_FAST_SUSTAINED_MS) {
                currentDpr = Math.min(deviceMaxDpr, Math.round((currentDpr + 0.15) * 20) / 20);
                setDpr(currentDpr);
                fastSinceTs = now;
              }
            } else {
              slowSinceTs = null;
              fastSinceTs = null;
            }
          }
        }
      }

      // Stay alive while animations are running or within the brief post-interaction settle tail.
      // The frame itself may already have scheduled the next tick (useFrame code calls wake() while
      // the map rotates): scheduling again would start a second loop that nothing can cancel, and
      // one more on every rendered frame — thousands within minutes, each allocating per frame.
      if (rafId === 0 && (activeNow || now - lastActiveTs < IDLE_SETTLE_TAIL_MS)) {
        rafId = window.requestAnimationFrame(tick);
      } else if (rafId === 0) {
        resetClockAndBudget();
      }
    };

    const wake = (immediate = false) => {
      if (disposed || !isEffectivelyVisible()) return;
      const now = performance.now();
      lastActiveTs = now;
      if (immediate) {
        lastRenderTs = 0;
      }
      if (lastRenderWallMs === null && resumeAnchorWallMs === null) {
        resumeAnchorWallMs = now;
      }
      if (rafId === 0) {
        rafId = window.requestAnimationFrame(tick);
      }
    };

    const resumeLoop = () => {
      if (disposed || !isEffectivelyVisible()) return;
      const now = performance.now();
      lastRenderTs = 0;
      lastRenderWallMs = null;
      resumeAnchorWallMs = now;
      lastActiveTs = now;
      slowSinceTs = null;
      fastSinceTs = null;
      if (rafId === 0) {
        rafId = window.requestAnimationFrame(tick);
      }
    };

    wakeRef.current = wake;
    visibilityCtrlRef.current = { pause: pauseLoop, resume: resumeLoop };

    // Wake automatically on any incoming synaptic pulse or activity (no-op while unseen)
    const unsubSynaptic = useSynapticStore.subscribe(() => wake());

    // Direct DOM guards stop rendering immediately without waiting for React reconciliation
    const handleVisibilityChange = () => {
      if (typeof document !== "undefined" && document.hidden) {
        pauseLoop();
      } else if (isEffectivelyVisible() && rafId === 0) {
        resumeLoop();
      }
    };

    const handleWindowBlur = () => {
      pauseLoop();
    };

    const handleWindowFocus = () => {
      if (isEffectivelyVisible() && rafId === 0) {
        resumeLoop();
      }
    };

    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", handleVisibilityChange);
    }
    if (typeof window !== "undefined") {
      window.addEventListener("blur", handleWindowBlur);
      window.addEventListener("focus", handleWindowFocus);
    }

    // Render initial frame immediately only if the graph is currently visible
    if (isEffectivelyVisible()) {
      renderSteppedFrame(performance.now(), true);
      wake();
    }

    return () => {
      disposed = true;
      wakeRef.current = null;
      visibilityCtrlRef.current = null;
      stopLoop();
      unsubSynaptic();
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", handleVisibilityChange);
      }
      if (typeof window !== "undefined") {
        window.removeEventListener("blur", handleWindowBlur);
        window.removeEventListener("focus", handleWindowFocus);
      }
    };
  }, [advance, gl, isActiveRef, maxDpr, maxFps, minDpr, sceneVisibleRef, setDpr, store, wakeRef]);

  // React to full visibility state changes (focus, full-screen chat, route, container occlusion)
  useEffect(() => {
    const ctrl = visibilityCtrlRef.current;
    if (!ctrl) return;
    if (sceneVisible) {
      ctrl.resume();
    } else {
      ctrl.pause();
    }
  }, [sceneVisible]);

  return null;
}

interface CanvasResizeSyncProps {
  wrapperRef: RefObject<HTMLDivElement | null>;
  sceneVisible: boolean;
  sceneVisibleRef: MutableRefObject<boolean>;
  wakeRef: MutableRefObject<((immediate?: boolean) => void) | null>;
}

/**
 * Synchronizes WebGL viewport, renderer size, and camera aspect on every container resize
 * (including animated side-panel open/close and Eco 30 FPS idle states) BEFORE paint so
 * the 3D graph never renders a stretched or stale-aspect frame.
 */
function CanvasResizeSync({
  wrapperRef,
  sceneVisible,
  sceneVisibleRef,
  wakeRef,
}: CanvasResizeSyncProps) {
  const gl = useThree((state) => state.gl);
  const store = useStore();
  const resumeSyncRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    const parent = gl.domElement.parentElement;
    const wrapper = wrapperRef.current ?? parent;
    if (!wrapper) return;

    let disposed = false;
    let applyingSync = false;
    let renderingFrame = false;
    let pendingSyncOnVisible = false;
    let lastRenderedWidth = -1;
    let lastRenderedHeight = -1;
    let lastRenderedDpr = -1;
    const rendererSizeScratch = new THREE.Vector2();

    const syncSizeAndRender = (forceRender = false) => {
      if (disposed || applyingSync) return;

      if (!sceneVisibleRef.current || (typeof document !== "undefined" && document.hidden)) {
        pendingSyncOnVisible = true;
        return;
      }

      const measureEl = wrapperRef.current ?? gl.domElement.parentElement;
      if (!measureEl) return;

      const rect = measureEl.getBoundingClientRect();
      const width = rect.width;
      const height = rect.height;
      if (width <= 0 || height <= 0) return;

      const state = store.getState();
      const dpr = state.viewport.dpr || state.gl.getPixelRatio() || 1;
      const targetAspect = width / height;

      const stateSizeChanged =
        Math.abs(state.size.width - width) > 0.25 ||
        Math.abs(state.size.height - height) > 0.25;

      const rendererSize = state.gl.getSize(rendererSizeScratch);
      const rendererSizeChanged =
        Math.abs(rendererSize.x - width) > 0.25 ||
        Math.abs(rendererSize.y - height) > 0.25;

      const expectedBufW = Math.max(1, Math.floor(width * dpr));
      const expectedBufH = Math.max(1, Math.floor(height * dpr));
      const bufferSizeChanged =
        state.gl.domElement.width !== expectedBufW ||
        state.gl.domElement.height !== expectedBufH;

      const cameraAspectChanged =
        state.camera instanceof THREE.PerspectiveCamera &&
        Math.abs(state.camera.aspect - targetAspect) > 1e-4;

      const renderedSizeChanged =
        Math.abs(lastRenderedWidth - width) > 0.25 ||
        Math.abs(lastRenderedHeight - height) > 0.25 ||
        Math.abs(lastRenderedDpr - dpr) > 1e-3;

      if (
        !forceRender &&
        !stateSizeChanged &&
        !rendererSizeChanged &&
        !bufferSizeChanged &&
        !cameraAspectChanged &&
        !renderedSizeChanged
      ) {
        return;
      }

      applyingSync = true;
      try {
        if (stateSizeChanged) {
          // Match R3F's exact float rect dimensions so useMeasure never triggers a second buffer clear.
          state.setSize(width, height, rect.top, rect.left);
        }

        const cam = state.camera;
        if (cam instanceof THREE.PerspectiveCamera && Math.abs(cam.aspect - targetAspect) > 1e-4) {
          cam.aspect = targetAspect;
          cam.updateProjectionMatrix();
        }

        const currentGlSize = state.gl.getSize(rendererSizeScratch);
        if (
          Math.abs(currentGlSize.x - width) > 0.25 ||
          Math.abs(currentGlSize.y - height) > 0.25 ||
          state.gl.domElement.width !== expectedBufW ||
          state.gl.domElement.height !== expectedBufH
        ) {
          state.gl.setPixelRatio(dpr);
          state.gl.setSize(width, height, true);
        }
      } finally {
        applyingSync = false;
      }

      lastRenderedWidth = width;
      lastRenderedHeight = height;
      lastRenderedDpr = dpr;

      // Render immediately before paint at delta = 0 (never jumps rotation or animations).
      if (
        !renderingFrame &&
        sceneVisibleRef.current &&
        (typeof document === "undefined" || !document.hidden)
      ) {
        renderingFrame = true;
        try {
          state.advance(state.clock.elapsedTime);
        } finally {
          renderingFrame = false;
        }
      }
      wakeRef.current?.(true);
    };

    resumeSyncRef.current = () => {
      if (!pendingSyncOnVisible) return;
      pendingSyncOnVisible = false;
      syncSizeAndRender(false);
    };

    // Sync immediately on mount (defers cleanly if mounted while unseen)
    syncSizeAndRender(true);

    // Observe the outer canvas wrapper (and R3F inner container if distinct) synchronously before paint.
    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(() => {
        syncSizeAndRender(false);
      });
      observer.observe(wrapper);
      if (parent && parent !== wrapper) {
        observer.observe(parent);
      }
    }

    // Also catch R3F store size/DPR updates (e.g. useMeasure or adaptive DPR) since frameloop="never" ignores invalidate().
    const unsubStore = store.subscribe(() => {
      if (disposed || applyingSync) return;
      const state = store.getState();
      const dpr = state.viewport.dpr || state.gl.getPixelRatio() || 1;
      if (
        Math.abs(state.size.width - lastRenderedWidth) > 0.25 ||
        Math.abs(state.size.height - lastRenderedHeight) > 0.25 ||
        Math.abs(dpr - lastRenderedDpr) > 1e-3
      ) {
        syncSizeAndRender(true);
      }
    });

    const handleWindowResize = () => {
      syncSizeAndRender(false);
    };
    window.addEventListener("resize", handleWindowResize, { passive: true });

    return () => {
      disposed = true;
      resumeSyncRef.current = null;
      observer?.disconnect();
      unsubStore();
      window.removeEventListener("resize", handleWindowResize);
    };
  }, [gl, sceneVisibleRef, store, wakeRef, wrapperRef]);

  useEffect(() => {
    if (sceneVisible) {
      resumeSyncRef.current?.();
    }
  }, [sceneVisible]);

  return null;
}

export interface BrainSceneProps {
  canvasWrapperRef: RefObject<HTMLDivElement | null>;
  /** A custom graph shown instead of the layout (v1.25.0); `null` = the normal layout. */
  customLayout?: CustomGraphLayout | null;
  /** Changes on every custom graph shown, so the scene morphs into it. */
  customKey?: string | null;
  /** `spec.motion` of the custom graph (`still` = no ambient rotation). */
  customMotion?: GraphMotion | null;
  /** A counted bubble of the custom graph was clicked. */
  onCustomBubbleClick?: (group: number) => void;
  graph: GraphData;
  manifest: ThemeManifest;
  themeBasePath: string | null;
  activeLayout: LayoutType;
  /** Changes when the layout's input positions change (e.g. the PCA arrives): forces a relayout. */
  layoutDataKey?: string;
  clusterSizeMetric: ClusterSizeMetric;
  showConnections: boolean;
  autoRotatePaused: boolean;
  sceneVisible: boolean;
  viewportInsets: { top: number; bottom: number };
  hardwareTier: HardwareTier;
  maxDpr: number;
  filters: VisualFilters;
  searchQuery: string;
  filterNodeIdSet: ReadonlySet<Uuid>;
  selectedNodeId: Uuid | null;
  selectedNodeIds: ReadonlySet<Uuid>;
  highlightedNodeIds: ReadonlySet<Uuid>;
  resetSignal: number;
  centerViewSignal: number;
  onHoverNode: (node: GraphNode | null) => void;
  onSelectNode: (node: GraphNode | null, additive?: boolean) => void;
  onContainersChange?: (containers: readonly ProjectContainer[]) => void;
  onPulseVisibilityChange?: (summary: PulseVisibilitySummary | null) => void;
  onNodesInViewChange?: (anyInView: boolean) => void;
  onSpotlightLabelsChange?: (labels: readonly SpotlightLabelDescriptor[]) => void;
  onSpotlightLabelPositions?: (positions: readonly ProjectedSpotlightLabel[]) => void;
}

function resolveNodeColorHex(
  node: GraphNode,
  manifest: ThemeManifest,
  activeLayout: LayoutType,
  projectColors: ReadonlyMap<string, string>,
): string {
  if (node.is_core_pin) return manifest.palette.core_pin;
  if (activeLayout === "project_clusters") {
    if (node.project_id) {
      const projHex = projectColors.get(node.project_id);
      if (projHex) return projHex;
    } else {
      return GENERAL_FOLDER_COLOR;
    }
  }
  if (node.is_reusable) return manifest.palette.reusable;
  return manifest.palette.category_colors[node.category] ?? manifest.palette.node;
}

interface PointBuffers {
  capacity: number;
  geometry: THREE.BufferGeometry;
  positions: Float32Array;
  prevPositions: Float32Array;
  targetPositions: Float32Array;
  arcOffsets: Float32Array;
  nodeDelays: Float32Array;
  nodeDurations: Float32Array;
  colors: Float32Array;
  baseColors: Float32Array;
  sizes: Float32Array;
  baseSizes: Float32Array;
  baseOpacities: Float32Array;
  meta: Float32Array;
  pulse: Float32Array;
  /** Per-node angular speed for custom solar systems (rotated in the vertex shader). */
  orbit: Float32Array;
  orbitAttr: THREE.BufferAttribute;
  posAttr: THREE.BufferAttribute;
  colorAttr: THREE.BufferAttribute;
  sizeAttr: THREE.BufferAttribute;
  metaAttr: THREE.BufferAttribute;
  pulseAttr: THREE.BufferAttribute;
}

interface EdgeBufferPool {
  capacity: number;
  withColors: boolean;
  withBasePositions: boolean;
  bundle: EdgeArrivalBundle;
}

function nextEdgeCapacity(needed: number): number {
  let cap = INITIAL_EDGE_CAPACITY;
  while (cap < needed) {
    cap *= 2;
  }
  return cap;
}

function createEdgeBufferPool(
  capacity: number,
  withColors: boolean,
  withBasePositions: boolean,
  baseColorHex: string,
): EdgeBufferPool {
  const posArray = new Float32Array(capacity * 6);
  const posAttr = new THREE.BufferAttribute(posArray, 3);
  posAttr.setUsage(THREE.DynamicDrawUsage);

  const alphaArray = new Float32Array(capacity * 2);
  alphaArray.fill(1);
  const alphaAttr = new THREE.BufferAttribute(alphaArray, 1);
  alphaAttr.setUsage(THREE.DynamicDrawUsage);

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", posAttr);
  geometry.setAttribute("aAlpha", alphaAttr);
  geometry.setDrawRange(0, 0);

  const baseColor = new THREE.Color(baseColorHex);
  let colorArray: Float32Array | null = null;
  let colorAttr: THREE.BufferAttribute | null = null;
  if (withColors) {
    colorArray = new Float32Array(capacity * 6);
    colorAttr = new THREE.BufferAttribute(colorArray, 3);
    colorAttr.setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute("color", colorAttr);
  }

  const basePositions = withBasePositions ? new Float32Array(capacity * 6) : undefined;
  const pairs = new Int32Array(capacity * 2);

  return {
    capacity,
    withColors,
    withBasePositions,
    bundle: {
      geometry,
      posArray,
      posAttr,
      basePositions,
      alphaArray,
      alphaAttr,
      colorArray,
      colorAttr,
      baseColor,
      pairs,
      edgeCount: 0,
      hasDimmedEdges: false,
    },
  };
}

function releaseOversizedEdgePool(ref: MutableRefObject<EdgeBufferPool | null>): void {
  const existing = ref.current;
  if (!existing) return;
  if (existing.capacity > EDGE_POOL_SHRINK_THRESHOLD) {
    existing.bundle.geometry.dispose();
    ref.current = null;
  } else {
    existing.bundle.edgeCount = 0;
    existing.bundle.geometry.setDrawRange(0, 0);
  }
}

function ensureEdgeBufferPool(
  ref: MutableRefObject<EdgeBufferPool | null>,
  neededEdges: number,
  withColors: boolean,
  withBasePositions: boolean,
  baseColorHex: string,
): EdgeBufferPool {
  const existing = ref.current;
  const nextCap = nextEdgeCapacity(Math.max(1, neededEdges));
  const oversized =
    existing !== null &&
    existing.capacity > EDGE_POOL_SHRINK_THRESHOLD &&
    nextCap <= existing.capacity / 4;

  if (
    existing &&
    !oversized &&
    existing.capacity >= neededEdges &&
    existing.withColors === withColors &&
    existing.withBasePositions === withBasePositions
  ) {
    existing.bundle.baseColor.set(baseColorHex);
    return existing;
  }

  if (existing) {
    existing.bundle.geometry.dispose();
  }
  const pool = createEdgeBufferPool(nextCap, withColors, withBasePositions, baseColorHex);
  ref.current = pool;
  return pool;
}

type LayoutTransitionMode = "none" | "sand" | "fade";

interface LayoutTransitionState {
  initialized: boolean;
  branchId: Uuid | null;
  layoutKey: string;
  skipChromeFade: boolean;
  mode: LayoutTransitionMode;
  elapsedSec: number;
  maxEndTimeSec: number;
  fadeHalfSec: number;
  fadeSwapped: boolean;
  fadeOpacity: number;
  nodeIds: Uuid[];
}

function setMaterialOpacity(mat: THREE.Material, opacity: number): void {
  if (mat instanceof THREE.ShaderMaterial && mat.uniforms.uOpacity) {
    mat.uniforms.uOpacity.value = opacity;
  } else {
    mat.opacity = opacity;
  }
}

function syncSemanticEdgesFromPositions(
  bundle: EdgeArrivalBundle | null,
  positions: Float32Array,
): void {
  if (!bundle || bundle.edgeCount <= 0) return;
  const { pairs, posArray, posAttr, alphaArray, colorArray, edgeCount } = bundle;
  const isCustomShader = colorArray !== null;
  for (let e = 0; e < edgeCount; e += 1) {
    const e2 = e * 2;
    const e6 = e * 6;
    if (isCustomShader && (alphaArray[e2] ?? 1) <= 0.004) {
      posArray[e6] = 0;
      posArray[e6 + 1] = 0;
      posArray[e6 + 2] = 0;
      posArray[e6 + 3] = 0;
      posArray[e6 + 4] = 0;
      posArray[e6 + 5] = 0;
      continue;
    }
    const src3 = (pairs[e2] ?? 0) * 3;
    const dst3 = (pairs[e2 + 1] ?? 0) * 3;
    posArray[e6] = positions[src3] ?? 0;
    posArray[e6 + 1] = positions[src3 + 1] ?? 0;
    posArray[e6 + 2] = positions[src3 + 2] ?? 0;
    posArray[e6 + 3] = positions[dst3] ?? 0;
    posArray[e6 + 4] = positions[dst3 + 1] ?? 0;
    posArray[e6 + 5] = positions[dst3 + 2] ?? 0;
  }
  posAttr.clearUpdateRanges();
  posAttr.addUpdateRange(0, edgeCount * 6);
  posAttr.needsUpdate = true;
}

function createPointBuffers(capacity: number): PointBuffers {
  const geometry = new THREE.BufferGeometry();
  const positions = new Float32Array(capacity * 3);
  const prevPositions = new Float32Array(capacity * 3);
  const targetPositions = new Float32Array(capacity * 3);
  const arcOffsets = new Float32Array(capacity * 3);
  const nodeDelays = new Float32Array(capacity);
  const nodeDurations = new Float32Array(capacity);
  const colors = new Float32Array(capacity * 3);
  const baseColors = new Float32Array(capacity * 3);
  const sizes = new Float32Array(capacity);
  const baseSizes = new Float32Array(capacity);
  const baseOpacities = new Float32Array(capacity);
  baseOpacities.fill(1);
  const meta = new Float32Array(capacity * 4);
  const pulse = new Float32Array(capacity * 4);
  const orbit = new Float32Array(capacity);

  const posAttr = new THREE.BufferAttribute(positions, 3);
  posAttr.setUsage(THREE.DynamicDrawUsage);
  const colorAttr = new THREE.BufferAttribute(colors, 3);
  colorAttr.setUsage(THREE.DynamicDrawUsage);
  const sizeAttr = new THREE.BufferAttribute(sizes, 1);
  sizeAttr.setUsage(THREE.DynamicDrawUsage);
  const metaAttr = new THREE.BufferAttribute(meta, 4);
  metaAttr.setUsage(THREE.DynamicDrawUsage);
  const pulseAttr = new THREE.BufferAttribute(pulse, 4);
  pulseAttr.setUsage(THREE.DynamicDrawUsage);

  geometry.setAttribute("position", posAttr);
  geometry.setAttribute("aColor", colorAttr);
  geometry.setAttribute("aSize", sizeAttr);
  geometry.setAttribute("aMeta", metaAttr);
  geometry.setAttribute("aPulse", pulseAttr);
  const orbitAttr = new THREE.BufferAttribute(orbit, 1);
  geometry.setAttribute("aOrbit", orbitAttr);

  return {
    capacity,
    geometry,
    positions,
    prevPositions,
    targetPositions,
    arcOffsets,
    nodeDelays,
    nodeDurations,
    colors,
    baseColors,
    sizes,
    baseSizes,
    baseOpacities,
    meta,
    pulse,
    orbit,
    posAttr,
    colorAttr,
    sizeAttr,
    metaAttr,
    pulseAttr,
    orbitAttr,
  };
}

function nextCapacity(needed: number): number {
  let cap = INITIAL_CAPACITY;
  while (cap < needed) {
    cap *= 2;
  }
  return cap;
}

export const BrainScene = memo(function BrainScene({
  canvasWrapperRef,
  graph,
  manifest,
  themeBasePath,
  activeLayout,
  layoutDataKey = "",
  clusterSizeMetric,
  showConnections,
  autoRotatePaused,
  customLayout = null,
  customKey = null,
  customMotion = null,
  onCustomBubbleClick,
  sceneVisible,
  viewportInsets,
  hardwareTier,
  maxDpr,
  filters,
  searchQuery,
  filterNodeIdSet,
  selectedNodeId,
  selectedNodeIds,
  highlightedNodeIds,
  resetSignal,
  centerViewSignal,
  onHoverNode,
  onSelectNode,
  onContainersChange,
  onPulseVisibilityChange,
  onNodesInViewChange,
  onSpotlightLabelsChange,
  onSpotlightLabelPositions,
}: BrainSceneProps) {
  const { t, i18n } = useTranslation();
  const languageRef = useRef(i18n.resolvedLanguage ?? i18n.language);
  languageRef.current = i18n.resolvedLanguage ?? i18n.language;
  const controlsRef = useRef<ComponentRef<typeof OrbitControls>>(null);
  const camera = useThree((state) => state.camera);
  const gl = useThree((state) => state.gl);
  const scene = useThree((state) => state.scene);
  const getThree = useThree((state) => state.get);

  // Subscribe directly to hoveredNodeId, graphRevision, lastGraphUpdate & nodeById so BrainCanvas never re-renders on hover
  const { hoveredNodeId, graphRevision, lastGraphUpdate, nodeById } = useMemoryStore(
    useShallow((s) => ({
      hoveredNodeId: s.hoveredNodeId,
      graphRevision: s.graphRevision,
      lastGraphUpdate: s.lastGraphUpdate,
      nodeById: s.nodeById,
    })),
  );

  const {
    disableThemeShaders,
    shadersDisabledForSession,
    pushThemeWarning,
    dismissThemeWarning,
  } = useThemeStore(
    useShallow((s) => ({
      disableThemeShaders: s.disableThemeShaders,
      shadersDisabledForSession: s.shadersDisabledForSession,
      pushThemeWarning: s.pushThemeWarning,
      dismissThemeWarning: s.dismissThemeWarning,
    })),
  );

  const isProjectIslands = activeLayout === "project_islands";
  const maxFps = hardwareTier === "eco" ? 30 : hardwareTier === "balanced" ? 60 : null;
  const minDpr = hardwareTier === "eco" ? 0.75 : 0.85;
  const wakeLoopRef = useRef<((immediate?: boolean) => void) | null>(null);
  const orbitInteractingRef = useRef(false);
  const orbitDampingUntilRef = useRef(0);
  const wakeRenderLoop = useCallback((immediate = false) => {
    wakeLoopRef.current?.(immediate);
  }, []);

  const shadersAllowed = useMemo(
    () =>
      areCustomShadersAllowed({
        manifest,
        hardwareTier,
        disableThemeShaders,
        shadersDisabledForSession,
      }),
    [disableThemeShaders, hardwareTier, manifest, shadersDisabledForSession],
  );

  // ---------------------------------------------------------------------------
  // 1. Load custom GLSL shader sources from installed theme folder
  // ---------------------------------------------------------------------------
  const [loadedShaders, setLoadedShaders] = useState<LoadedThemeShaders | null>(null);

  useEffect(() => {
    if (!shadersAllowed || !hasAnyCustomShader(manifest.shaders)) {
      setLoadedShaders(null);
      return;
    }

    // Wait for installedThemes / appInfo to provide the theme directory inside Tauri
    if (!themeBasePath && isTauri()) {
      setLoadedShaders(null);
      return;
    }

    const controller = new AbortController();
    void loadThemeShaderSources(themeBasePath, manifest.shaders, controller.signal).then(
      ({ sources, errors }) => {
        if (controller.signal.aborted) return;
        for (const err of errors) {
          pushThemeWarning({
            id: `shader-load:${manifest.id}:${err.layer}:${err.path}`,
            themeId: manifest.id,
            kind: "shader_load",
            layer: err.layer,
            summaryKey: "themes.warnings.shaderLoadFailed",
            summaryParams: { path: err.path },
            detail: err.message,
          });
        }
        setLoadedShaders(sources);
      },
    );

    return () => {
      controller.abort();
    };
  }, [
    manifest.id,
    manifest.shaders,
    pushThemeWarning,
    shadersAllowed,
    themeBasePath,
  ]);

  // ---------------------------------------------------------------------------
  // 2. Load GLB asset for `custom_mesh` layout and/or `node_geometry.shape === "mesh"`
  // ---------------------------------------------------------------------------
  const needCustomMeshLayout = activeLayout === "custom_mesh";
  const needNodeMesh = manifest.node_geometry.shape === "mesh" && hardwareTier !== "eco";
  const [loadedGlb, setLoadedGlb] = useState<ParsedThemeGlb | null>(null);

  useEffect(() => {
    if (!needCustomMeshLayout && !needNodeMesh) {
      setLoadedGlb(null);
      return;
    }

    if (!manifest.mesh_path) {
      setLoadedGlb(null);
      if (needCustomMeshLayout) {
        pushThemeWarning({
          id: `mesh-missing:${manifest.id}`,
          themeId: manifest.id,
          kind: "mesh_load",
          layer: "mesh",
          summaryKey: "themes.warnings.customMeshFailed",
          detail: "Theme manifest does not specify mesh_path.",
        });
      }
      if (needNodeMesh) {
        pushThemeWarning({
          id: `node-mesh-missing:${manifest.id}`,
          themeId: manifest.id,
          kind: "node_mesh_fallback",
          layer: "mesh",
          summaryKey: "themes.warnings.nodeMeshFallback",
          detail: "Theme manifest does not specify mesh_path.",
        });
      }
      return;
    }

    if (!themeBasePath && isTauri()) {
      setLoadedGlb(null);
      return;
    }

    const controller = new AbortController();
    void loadThemeGlb(
      themeBasePath,
      manifest.mesh_path,
      { needLayout: needCustomMeshLayout, needNodeMesh },
      controller.signal,
    ).then((parsed) => {
      if (controller.signal.aborted) {
        disposeParsedThemeGlb(parsed);
        return;
      }
      if (parsed.customMeshData) {
        dismissThemeWarning(`mesh-load:${manifest.id}:${manifest.mesh_path}`);
        dismissThemeWarning(`mesh-missing:${manifest.id}`);
      } else if (parsed.customMeshError) {
        pushThemeWarning({
          id: `mesh-load:${manifest.id}:${manifest.mesh_path}`,
          themeId: manifest.id,
          kind: "mesh_load",
          layer: "mesh",
          summaryKey: "themes.warnings.customMeshFailed",
          detail: parsed.customMeshError,
        });
      }
      if (parsed.nodeMeshGeometry) {
        dismissThemeWarning(`node-mesh:${manifest.id}:${manifest.mesh_path}`);
        dismissThemeWarning(`node-mesh-missing:${manifest.id}`);
      } else if (parsed.nodeMeshError) {
        pushThemeWarning({
          id: `node-mesh:${manifest.id}:${manifest.mesh_path}`,
          themeId: manifest.id,
          kind: "node_mesh_fallback",
          layer: "mesh",
          summaryKey: "themes.warnings.nodeMeshFallback",
          detail: parsed.nodeMeshError,
        });
      }
      setLoadedGlb(parsed);
    });

    return () => {
      controller.abort();
    };
  }, [
    dismissThemeWarning,
    manifest.id,
    manifest.mesh_path,
    needCustomMeshLayout,
    needNodeMesh,
    pushThemeWarning,
    themeBasePath,
  ]);

  useEffect(() => {
    return () => {
      disposeParsedThemeGlb(loadedGlb);
    };
  }, [loadedGlb]);

  // Map project_id -> color_hex for project_clusters coloring
  const projectColorMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const p of graph.projects) {
      map.set(p.project.id, resolveProjectColor(p.project));
    }
    return map;
  }, [graph.projects]);

  // Fast O(1) lookup from memory_id -> index in `graph.nodes`
  const nodeIndexMap = useMemo(() => {
    const map = new Map<Uuid, number>();
    for (let i = 0; i < graph.nodes.length; i += 1) {
      const node = graph.nodes[i];
      if (node) map.set(node.id, i);
    }
    return map;
  }, [graph.nodes]);

  const activeCustomMeshData =
    activeLayout === "custom_mesh" ? (loadedGlb?.customMeshData ?? null) : null;

  const layoutTransitionKey = `${activeLayout}:${layoutDataKey}:${clusterSizeMetric}:${activeCustomMeshData ? "mesh" : "std"}:${manifest.layout_params.level_spacing}:${manifest.layout_params.radial_spread}`;

  type LayoutExecutionPlan =
    | {
        kind: "ready";
        signature: string;
      }
    | {
        kind: "worker_incremental";
        signature: string;
        layoutType: Exclude<LayoutType, "custom_mesh">;
        dirtyNodes: GraphNode[];
        removedIds: Uuid[];
      }
    | {
        kind: "worker_full";
        signature: string;
        layoutType: Exclude<LayoutType, "custom_mesh">;
      };

  // Single compact flat-buffer layout baseline (never duplicated in React state or alternate fibers)
  // + single-flight Web Worker terminated immediately on supersede and after idle timeout.
  const baselineLayoutRef = useRef<CompactLayoutBaseline | null>(null);
  const layoutWorkerRef = useRef<Worker | null>(null);
  const layoutWorkerBusyRef = useRef(false);
  const layoutWorkerReqIdRef = useRef(0);
  const layoutWorkerIdleTimerRef = useRef<number | null>(null);
  const [layoutCommitEpoch, setLayoutCommitEpoch] = useState(0);

  const terminateLayoutWorker = useCallback(() => {
    if (layoutWorkerIdleTimerRef.current !== null) {
      window.clearTimeout(layoutWorkerIdleTimerRef.current);
      layoutWorkerIdleTimerRef.current = null;
    }
    if (layoutWorkerRef.current) {
      layoutWorkerRef.current.terminate();
      layoutWorkerRef.current = null;
    }
    layoutWorkerBusyRef.current = false;
  }, []);

  const scheduleWorkerIdleTerminate = useCallback(() => {
    if (layoutWorkerIdleTimerRef.current !== null) {
      window.clearTimeout(layoutWorkerIdleTimerRef.current);
    }
    layoutWorkerIdleTimerRef.current = window.setTimeout(() => {
      layoutWorkerIdleTimerRef.current = null;
      if (!layoutWorkerBusyRef.current && layoutWorkerRef.current) {
        layoutWorkerRef.current.terminate();
        layoutWorkerRef.current = null;
      }
    }, WORKER_IDLE_TERMINATE_MS);
  }, []);

  useEffect(() => {
    return () => {
      terminateLayoutWorker();
      baselineLayoutRef.current = null;
    };
  }, [terminateLayoutWorker]);

  const layoutComputationKey = `${layoutTransitionKey}:${manifest.layout_params.show_virtual_anchors ? 1 : 0}`;
  const workerRequestSignature = `${layoutComputationKey}:${graph.branch.id}:${graphRevision}:${graph.nodes.length}:${graph.projects.length}`;

  // Plan how to compute coordinates for the current graph snapshot:
  // - Delta updates reuse the compact Float32Array baseline and place ONLY dirty nodes
  //   (synchronously in <0.5 ms for <=400 nodes; via columnar worker for larger batches).
  // - Full loads / layout switches / branch switches recompute the full layout (offloaded to the
  //   worker when >= WORKER_LAYOUT_NODE_THRESHOLD and a previous frame is already visible).
  const layoutPlan = useMemo<LayoutExecutionPlan>(() => {
    const baseline = baselineLayoutRef.current;
    if (baseline && baseline.signature === workerRequestSignature) {
      return { kind: "ready", signature: workerRequestSignature };
    }

    const isDeltaForSameBaseline =
      lastGraphUpdate?.kind === "delta" &&
      baseline !== null &&
      baseline.layoutKey === layoutComputationKey &&
      baseline.branchId === graph.branch.id;

    if (isDeltaForSameBaseline && activeLayout !== "custom_mesh") {
      const dirtyNodes: GraphNode[] = [];
      for (let i = 0; i < graph.nodes.length; i += 1) {
        const node = graph.nodes[i];
        if (!node) continue;
        const prevSlot = baseline.idToSlot.get(node.id);
        const nextFp = fingerprintNodeHashForLayout(activeLayout, node);
        if (prevSlot === undefined || baseline.fingerprints[prevSlot] !== nextFp) {
          dirtyNodes.push(node);
        }
      }

      const removedIds: Uuid[] = [];
      for (const existingId of baseline.idToSlot.keys()) {
        if (!nodeIndexMap.has(existingId)) {
          removedIds.push(existingId);
        }
      }

      const incrementalOk = canApplyIncrementalLayout({
        layoutType: activeLayout,
        dirtyNodes,
        allNodes: graph.nodes,
        projects: graph.projects,
        baseline,
        showVirtualAnchors: manifest.layout_params.show_virtual_anchors,
      });

      if (incrementalOk) {
        if (dirtyNodes.length === 0 && removedIds.length === 0) {
          const { projectContainers, virtualAnchors } = syncProjectContainersMetadata(
            baseline,
            graph.projects,
            graph.nodes,
            activeLayout,
          );
          baselineLayoutRef.current = {
            ...baseline,
            signature: workerRequestSignature,
            projectContainers,
            virtualAnchors,
          };
          return { kind: "ready", signature: workerRequestSignature };
        }

        if (dirtyNodes.length <= INCREMENTAL_WORKER_THRESHOLD || typeof Worker === "undefined") {
          const delta = computeIncrementalLayoutDelta({
            layoutType: activeLayout,
            dirtyNodes,
            removedIds,
            totalNodeCount: graph.nodes.length,
            projects: graph.projects,
            params: manifest.layout_params,
            sizeMetric: clusterSizeMetric,
            existingContainers: baseline.projectContainers,
            existingAnchors: baseline.virtualAnchors,
            layerNodeCounts:
              activeLayout === "neural_net" ? computeNeuralLayerCounts(graph.nodes) : undefined,
          });
          const dirtyIds = new Array<Uuid>(dirtyNodes.length);
          const dirtyPositions = new Float32Array(dirtyNodes.length * 3);
          for (let i = 0; i < dirtyNodes.length; i += 1) {
            const node = dirtyNodes[i]!;
            dirtyIds[i] = node.id;
            const pos = delta.deltaPositions[node.id];
            if (pos) {
              const i3 = i * 3;
              dirtyPositions[i3] = pos[0];
              dirtyPositions[i3 + 1] = pos[1];
              dirtyPositions[i3 + 2] = pos[2];
            }
          }
          baselineLayoutRef.current = mergeCompactIncrementalLayout({
            baseline,
            signature: workerRequestSignature,
            dirtyIds,
            dirtyPositions,
            appendedStructuralEdges: delta.appendedStructuralEdges,
            removedIds,
            projects: graph.projects,
            nodes: graph.nodes,
            layoutType: activeLayout,
          });
          return { kind: "ready", signature: workerRequestSignature };
        }

        return {
          kind: "worker_incremental",
          signature: workerRequestSignature,
          layoutType: activeLayout,
          dirtyNodes,
          removedIds,
        };
      }
    }

    // Offload heavy full layouts (>= 2,500 nodes) to the worker whenever a previous layout is on screen
    if (
      activeLayout !== "custom_mesh" &&
      graph.nodes.length >= WORKER_LAYOUT_NODE_THRESHOLD &&
      typeof Worker !== "undefined" &&
      baseline !== null
    ) {
      return {
        kind: "worker_full",
        signature: workerRequestSignature,
        layoutType: activeLayout,
      };
    }

    const layoutFn = resolveLayoutFn(activeLayout, activeCustomMeshData);
    const computed = layoutFn({
      nodes: graph.nodes,
      edges: [],
      projects: graph.projects,
      params: manifest.layout_params,
      sizeMetric: clusterSizeMetric,
    });
    baselineLayoutRef.current = buildCompactBaselineFromLayoutResult({
      layoutKey: layoutComputationKey,
      transitionKey: layoutTransitionKey,
      branchId: graph.branch.id,
      signature: workerRequestSignature,
      layoutType: activeLayout,
      nodes: graph.nodes,
      result: computed,
    });
    return { kind: "ready", signature: workerRequestSignature };
  }, [
    activeCustomMeshData,
    activeLayout,
    clusterSizeMetric,
    graph.branch.id,
    graph.nodes,
    graph.projects,
    lastGraphUpdate,
    layoutComputationKey,
    layoutTransitionKey,
    manifest.layout_params,
    nodeIndexMap,
    workerRequestSignature,
  ]);

  // Execute heavy incremental or full layouts in the columnar Web Worker (single-flight:
  // supersedes immediately terminate any busy worker so stale 19k-node jobs never queue up,
  // and completed workers terminate after 8 s idle to free WebKit's Worker JSC VM heap).
  useEffect(() => {
    if (layoutPlan.kind === "ready") return;
    if (baselineLayoutRef.current?.signature === layoutPlan.signature) return;

    const applySyncFallback = () => {
      const currentBaseline = baselineLayoutRef.current;
      if (layoutPlan.kind === "worker_incremental" && currentBaseline) {
        const delta = computeIncrementalLayoutDelta({
          layoutType: layoutPlan.layoutType,
          dirtyNodes: layoutPlan.dirtyNodes,
          removedIds: layoutPlan.removedIds,
          totalNodeCount: graph.nodes.length,
          projects: graph.projects,
          params: manifest.layout_params,
          sizeMetric: clusterSizeMetric,
          existingContainers: currentBaseline.projectContainers,
          existingAnchors: currentBaseline.virtualAnchors,
          layerNodeCounts:
            layoutPlan.layoutType === "neural_net"
              ? computeNeuralLayerCounts(graph.nodes)
              : undefined,
        });
        const dirtyIds = new Array<Uuid>(layoutPlan.dirtyNodes.length);
        const dirtyPositions = new Float32Array(layoutPlan.dirtyNodes.length * 3);
        for (let i = 0; i < layoutPlan.dirtyNodes.length; i += 1) {
          const node = layoutPlan.dirtyNodes[i]!;
          dirtyIds[i] = node.id;
          const pos = delta.deltaPositions[node.id];
          if (pos) {
            const i3 = i * 3;
            dirtyPositions[i3] = pos[0];
            dirtyPositions[i3 + 1] = pos[1];
            dirtyPositions[i3 + 2] = pos[2];
          }
        }
        baselineLayoutRef.current = mergeCompactIncrementalLayout({
          baseline: currentBaseline,
          signature: layoutPlan.signature,
          dirtyIds,
          dirtyPositions,
          appendedStructuralEdges: delta.appendedStructuralEdges,
          removedIds: layoutPlan.removedIds,
          projects: graph.projects,
          nodes: graph.nodes,
          layoutType: layoutPlan.layoutType,
        });
        setLayoutCommitEpoch((e) => e + 1);
        wakeRenderLoop();
        return;
      }

      const layoutFn = resolveLayoutFn(layoutPlan.layoutType, null);
      const computed = layoutFn({
        nodes: graph.nodes,
        edges: [],
        projects: graph.projects,
        params: manifest.layout_params,
        sizeMetric: clusterSizeMetric,
      });
      baselineLayoutRef.current = buildCompactBaselineFromLayoutResult({
        layoutKey: layoutComputationKey,
        transitionKey: layoutTransitionKey,
        branchId: graph.branch.id,
        signature: layoutPlan.signature,
        layoutType: layoutPlan.layoutType,
        nodes: graph.nodes,
        result: computed,
      });
      setLayoutCommitEpoch((e) => e + 1);
      wakeRenderLoop();
    };

    // Cancel pending idle termination; if a previous worker job is still running, abort it cleanly.
    if (layoutWorkerIdleTimerRef.current !== null) {
      window.clearTimeout(layoutWorkerIdleTimerRef.current);
      layoutWorkerIdleTimerRef.current = null;
    }
    if (layoutWorkerBusyRef.current) {
      terminateLayoutWorker();
    }

    if (!layoutWorkerRef.current) {
      try {
        layoutWorkerRef.current = new Worker(
          new URL("./layouts/layoutWorker.ts", import.meta.url),
          { type: "module" },
        );
      } catch {
        applySyncFallback();
        return;
      }
    }

    const worker = layoutWorkerRef.current;
    const requestId = ++layoutWorkerReqIdRef.current;
    let cancelled = false;

    const handleMessage = (event: MessageEvent<LayoutWorkerResponse>) => {
      layoutWorkerBusyRef.current = false;
      scheduleWorkerIdleTerminate();
      if (cancelled || event.data.requestId !== requestId) return;

      if (event.data.mode === "incremental" && layoutPlan.kind === "worker_incremental") {
        const currentBaseline = baselineLayoutRef.current;
        if (!currentBaseline) {
          applySyncFallback();
          return;
        }
        const dirtyIds = layoutPlan.dirtyNodes.map((n) => n.id);
        baselineLayoutRef.current = mergeCompactIncrementalLayout({
          baseline: currentBaseline,
          signature: layoutPlan.signature,
          dirtyIds,
          dirtyPositions: event.data.deltaPositions,
          appendedStructuralEdges: event.data.appendedStructuralEdges,
          removedIds: layoutPlan.removedIds,
          projects: graph.projects,
          nodes: graph.nodes,
          layoutType: layoutPlan.layoutType,
        });
        setLayoutCommitEpoch((e) => e + 1);
        wakeRenderLoop();
        return;
      }

      if (event.data.mode === "full") {
        baselineLayoutRef.current = buildCompactBaselineFromPositions({
          layoutKey: layoutComputationKey,
          transitionKey: layoutTransitionKey,
          branchId: graph.branch.id,
          signature: layoutPlan.signature,
          layoutType: layoutPlan.layoutType,
          nodes: graph.nodes,
          positions: event.data.positions,
          projectContainers: event.data.projectContainers,
          virtualAnchors: event.data.virtualAnchors,
          structuralEdges: event.data.structuralEdges,
        });
        setLayoutCommitEpoch((e) => e + 1);
        wakeRenderLoop();
      }
    };

    const handleError = () => {
      terminateLayoutWorker();
      if (cancelled) return;
      applySyncFallback();
    };

    worker.addEventListener("message", handleMessage);
    worker.addEventListener("error", handleError);

    const includeCachedPositions =
      layoutPlan.layoutType === "galaxy" || layoutPlan.layoutType === "vector_space";
    if (layoutPlan.kind === "worker_incremental") {
      const currentBaseline = baselineLayoutRef.current;
      const { packed, transferables } = packNodesForWorker(
        layoutPlan.dirtyNodes,
        includeCachedPositions,
      );
      const payload: LayoutWorkerRequest = {
        mode: "incremental",
        requestId,
        layoutType: layoutPlan.layoutType,
        packedDirtyNodes: packed,
        removedIds: layoutPlan.removedIds,
        totalNodeCount: graph.nodes.length,
        projects: graph.projects,
        params: manifest.layout_params,
        sizeMetric: clusterSizeMetric,
        existingContainers: currentBaseline?.projectContainers,
        existingAnchors: currentBaseline?.virtualAnchors,
        layerNodeCounts:
          layoutPlan.layoutType === "neural_net"
            ? computeNeuralLayerCounts(graph.nodes)
            : undefined,
      };
      layoutWorkerBusyRef.current = true;
      worker.postMessage(payload, transferables);
    } else {
      const { packed, transferables } = packNodesForWorker(graph.nodes, includeCachedPositions);
      const payload: LayoutWorkerRequest = {
        mode: "full",
        requestId,
        layoutType: layoutPlan.layoutType,
        packedNodes: packed,
        projects: graph.projects,
        params: manifest.layout_params,
        sizeMetric: clusterSizeMetric,
      };
      layoutWorkerBusyRef.current = true;
      worker.postMessage(payload, transferables);
    }

    return () => {
      cancelled = true;
      worker.removeEventListener("message", handleMessage);
      worker.removeEventListener("error", handleError);
      // If superseded or unmounted while the worker is still computing, terminate immediately
      // so the worker stops burning CPU and drops its queued/in-flight heap right away.
      if (layoutWorkerBusyRef.current && layoutWorkerRef.current === worker) {
        terminateLayoutWorker();
      }
    };
  }, [
    clusterSizeMetric,
    graph.branch.id,
    graph.nodes,
    graph.projects,
    layoutComputationKey,
    layoutPlan,
    layoutTransitionKey,
    manifest.layout_params,
    scheduleWorkerIdleTerminate,
    terminateLayoutWorker,
    wakeRenderLoop,
  ]);

  // Read the single compact baseline ref (re-evaluated when `layoutPlan` or `layoutCommitEpoch` updates)
  const activeBaseline = baselineLayoutRef.current;
  const isWorkerLayoutPending =
    layoutPlan.kind !== "ready" && activeBaseline?.signature !== workerRequestSignature;
  // A custom graph is its own "layout": switching into or out of it runs the same per-node
  // sand transition, so every node travels between its two positions.
  const resolvedLayoutTransitionKey = customKey
    ? `custom:${customKey}`
    : (activeBaseline?.transitionKey ?? layoutTransitionKey);
  const customLayoutRef = useRef(customLayout);
  customLayoutRef.current = customLayout;
  const customMotionRef = useRef(customMotion);
  customMotionRef.current = customMotion;

  // Solar system: per-planet buffer indices and angle-0 positions, rotated around the sun each
  // frame once the nodes have arrived. `orbitClockRef` is shared with the overlay so labels move
  // in step with their planets.
  const orbitClockRef = useRef({ time: 0, lastSpatial: 0 });
  /** 0..1 eased orbit speed: planets coast to a stop when idle and ease back on input. */
  const orbitSpeedRef = useRef(1);
  const orbitBodiesRef = useRef<Array<{ indices: Int32Array; base: Float32Array; speed: number }>>([]);
  const activeProjectContainers = activeBaseline?.projectContainers ?? EMPTY_PROJECT_CONTAINERS;
  const activeVirtualAnchors = activeBaseline?.virtualAnchors;
  const activeStructuralEdges = activeBaseline?.structuralEdges;

  useEffect(() => {
    onContainersChange?.(activeProjectContainers);
  }, [activeProjectContainers, onContainersChange]);

  // Persistent GPU buffers (reused in place; grown on demand and shrunk/disposed if graph shrinks dramatically)
  const requiredCapacity = nextCapacity(Math.max(1, graph.nodes.length));
  const buffersRef = useRef<PointBuffers | null>(null);
  const existingBuffers = buffersRef.current;
  const shouldGrowBuffers = !existingBuffers || existingBuffers.capacity < requiredCapacity;
  const shouldShrinkBuffers =
    existingBuffers !== null &&
    existingBuffers.capacity > POINT_BUFFER_SHRINK_THRESHOLD &&
    requiredCapacity <= existingBuffers.capacity / 4;
  if (shouldGrowBuffers || shouldShrinkBuffers) {
    const prevBuffers = existingBuffers;
    const nextBuffers = createPointBuffers(requiredCapacity);
    if (prevBuffers) {
      const copyCount = Math.min(prevBuffers.positions.length, nextBuffers.positions.length);
      nextBuffers.positions.set(prevBuffers.positions.subarray(0, copyCount));
      nextBuffers.prevPositions.set(prevBuffers.prevPositions.subarray(0, copyCount));
      prevBuffers.geometry.dispose();
    }
    buffersRef.current = nextBuffers;
  }
  const buffers = buffersRef.current!;

  const orbitFlatRef = useRef(false);
  useEffect(() => {
    const { positions, orbit, orbitAttr, posAttr } = buffers;
    // Bake the angle the previous solar system reached into the CPU positions, so the next
    // transition (closing the graph, another graph) starts exactly where the planets are.
    const previous = orbitBodiesRef.current;
    const t = orbitClockRef.current.time;
    if (previous.length > 0) {
      for (const body of previous) {
        const a = body.speed * t;
        const c = Math.cos(a);
        const sn = Math.sin(a);
        for (let k = 0; k < body.indices.length; k += 1) {
          const i3 = (body.indices[k] ?? 0) * 3;
          const k3 = k * 3;
          const bx = body.base[k3] ?? 0;
          const by = body.base[k3 + 1] ?? 0;
          const bz = body.base[k3 + 2] ?? 0;
          if (orbitFlatRef.current) {
            positions[i3] = bx * c - by * sn;
            positions[i3 + 1] = bx * sn + by * c;
          } else {
            positions[i3] = bx * c - bz * sn;
            positions[i3 + 2] = bx * sn + bz * c;
          }
        }
      }
      posAttr.needsUpdate = true;
    }
    orbit.fill(0);
    orbitClockRef.current.time = 0;
    const orbitals = customLayout?.orbitals;
    if (!orbitals || !customLayout) {
      orbitBodiesRef.current = [];
      orbitAttr.needsUpdate = true;
      return;
    }
    orbitFlatRef.current = customLayout.flat;
    orbitBodiesRef.current = orbitals.map((orbital) => {
      const indices: number[] = [];
      const base: number[] = [];
      for (const id of orbital.members) {
        const idx = nodeIndexMap.get(id);
        const p = customLayout.positions.get(id);
        if (idx === undefined || !p) continue;
        indices.push(idx);
        base.push(p[0], p[1], p[2]);
        orbit[idx] = orbital.speed;
      }
      return { indices: Int32Array.from(indices), base: Float32Array.from(base), speed: orbital.speed };
    });
    orbitAttr.needsUpdate = true;
  }, [buffers, customLayout, customKey, nodeIndexMap]);

  useEffect(() => {
    return () => {
      buffersRef.current?.geometry.dispose();
      buffersRef.current = null;
    };
  }, []);

  // ---------------------------------------------------------------------------
  // 3. Validated shader materials (node points, edges, full-screen background)
  // ---------------------------------------------------------------------------
  const nodeShaderBundle = useMemo(() => {
    const customVertex = shadersAllowed ? (loadedShaders?.nodeVertex ?? null) : null;
    const customFragment = shadersAllowed ? (loadedShaders?.nodeFragment ?? null) : null;

    if (customVertex || customFragment) {
      const vs = customVertex ?? NODE_POINT_VERTEX_SHADER;
      const fs = customFragment ?? NODE_POINT_FRAGMENT_SHADER;
      const validation = validateShaderProgram(gl.getContext(), vs, fs);
      if (validation.ok) {
        return {
          material: createNodePointMaterial(manifest.palette.core_pin, {
            vertex: vs,
            fragment: fs,
          }),
          isCustom: true,
          errorLog: null as string | null,
        };
      }
      return {
        material: createNodePointMaterial(manifest.palette.core_pin),
        isCustom: false,
        errorLog: validation.log,
      };
    }

    return {
      material: createNodePointMaterial(manifest.palette.core_pin),
      isCustom: false,
      errorLog: null as string | null,
    };
  }, [
    gl,
    loadedShaders?.nodeFragment,
    loadedShaders?.nodeVertex,
    manifest.id,
    manifest.palette.core_pin,
    shadersAllowed,
  ]);

  const pointMaterial = nodeShaderBundle.material;

  useEffect(() => {
    if (nodeShaderBundle.errorLog) {
      pushThemeWarning({
        id: `shader-compile:${manifest.id}:node`,
        themeId: manifest.id,
        kind: "shader_compile",
        layer: "node",
        summaryKey: "themes.warnings.shaderCompileFailed",
        detail: nodeShaderBundle.errorLog,
      });
    }
  }, [manifest.id, nodeShaderBundle.errorLog, pushThemeWarning]);

  useEffect(() => {
    return () => {
      pointMaterial.dispose();
    };
  }, [pointMaterial]);

  const edgeShaderConfig = useMemo(() => {
    const customVertex = shadersAllowed ? (loadedShaders?.edgeVertex ?? null) : null;
    const customFragment = shadersAllowed ? (loadedShaders?.edgeFragment ?? null) : null;
    if (!customVertex && !customFragment) {
      return {
        isCustom: false,
        vertex: null as string | null,
        fragment: null as string | null,
        errorLog: null as string | null,
      };
    }

    const vs = customVertex ?? EDGE_VERTEX_SHADER;
    const fs = customFragment ?? EDGE_FRAGMENT_SHADER;
    const validation = validateShaderProgram(gl.getContext(), vs, fs, {
      vertexColors: !declaresColorAttribute(vs),
    });

    if (validation.ok) {
      return {
        isCustom: true,
        vertex: vs,
        fragment: fs,
        errorLog: null as string | null,
      };
    }
    return {
      isCustom: false,
      vertex: null as string | null,
      fragment: null as string | null,
      errorLog: validation.log,
    };
  }, [gl, loadedShaders?.edgeFragment, loadedShaders?.edgeVertex, shadersAllowed]);

  useEffect(() => {
    if (edgeShaderConfig.errorLog) {
      pushThemeWarning({
        id: `shader-compile:${manifest.id}:edge`,
        themeId: manifest.id,
        kind: "shader_compile",
        layer: "edge",
        summaryKey: "themes.warnings.shaderCompileFailed",
        detail: edgeShaderConfig.errorLog,
      });
    }
  }, [edgeShaderConfig.errorLog, manifest.id, pushThemeWarning]);

  const backgroundBundle = useMemo(() => {
    const customFragment = shadersAllowed ? (loadedShaders?.backgroundFragment ?? null) : null;
    if (!customFragment) {
      return { material: null as THREE.ShaderMaterial | null, errorLog: null as string | null };
    }

    const validation = validateShaderProgram(
      gl.getContext(),
      BACKGROUND_VERTEX_SHADER,
      customFragment,
    );
    if (!validation.ok) {
      return { material: null as THREE.ShaderMaterial | null, errorLog: validation.log };
    }

    const currentSize = getThree().size;
    return {
      material: createBackgroundShaderMaterial(
        manifest.palette.background,
        customFragment,
        currentSize.width,
        currentSize.height,
        gl.getPixelRatio(),
      ),
      errorLog: null as string | null,
    };
  }, [getThree, gl, loadedShaders?.backgroundFragment, manifest.palette.background, shadersAllowed]);

  useEffect(() => {
    if (backgroundBundle.errorLog) {
      pushThemeWarning({
        id: `shader-compile:${manifest.id}:background`,
        themeId: manifest.id,
        kind: "shader_compile",
        layer: "background",
        summaryKey: "themes.warnings.shaderCompileFailed",
        detail: backgroundBundle.errorLog,
      });
    }
  }, [backgroundBundle.errorLog, manifest.id, pushThemeWarning]);

  const backgroundQuadGeometry = useMemo(() => new THREE.PlaneGeometry(2, 2), []);

  useEffect(() => {
    return () => {
      backgroundQuadGeometry.dispose();
    };
  }, [backgroundQuadGeometry]);

  useEffect(() => {
    return () => {
      backgroundBundle.material?.dispose();
    };
  }, [backgroundBundle.material]);

  // ---------------------------------------------------------------------------
  // 4. Visible node set & Volumetric InstancedMesh (balanced/ultra, ≤ 5,000 visible)
  // ---------------------------------------------------------------------------
  // Skip allocating a 19k-entry Set when no visual filter is active (`null` means all visible).
  // Old versions are hidden by default, so the map filters even without user filters.
  const filtersActive = visualFilteringApplies(filters, searchQuery, filterNodeIdSet);
  const visibleNodeIds = useMemo<ReadonlySet<Uuid> | null>(() => {
    // A custom graph shows exactly its own nodes (the dock filters do not apply to it).
    if (customLayout) return new Set(customLayout.positions.keys());
    if (!filtersActive) return null;
    const activeFilterSet = filterNodeIdSet.size > 0 ? filterNodeIdSet : undefined;
    const visible = new Set<Uuid>();
    for (let i = 0; i < graph.nodes.length; i += 1) {
      const node = graph.nodes[i];
      if (node && matchesVisualFilters(node, filters, searchQuery, activeFilterSet)) {
        visible.add(node.id);
      }
    }
    return visible;
  }, [customLayout, filterNodeIdSet, filters, filtersActive, graph.nodes, searchQuery]);

  const visibleNodeCount = visibleNodeIds === null ? graph.nodes.length : visibleNodeIds.size;

  const requestedShape = manifest.node_geometry.shape;
  const volumetricEligible =
    requestedShape !== "point" &&
    hardwareTier !== "eco" &&
    visibleNodeCount <= VOLUMETRIC_MAX_VISIBLE_NODES;

  const volumetricGeoSpec = useMemo(() => {
    if (!volumetricEligible) {
      return { geometry: null as THREE.BufferGeometry | null, owned: false };
    }
    if (requestedShape === "mesh") {
      return {
        geometry: loadedGlb?.nodeMeshGeometry ?? null,
        owned: false,
      };
    }
    return {
      geometry: createNodeGeometry(manifest.node_geometry),
      owned: true,
    };
  }, [
    loadedGlb?.nodeMeshGeometry,
    manifest.node_geometry,
    requestedShape,
    volumetricEligible,
  ]);

  useEffect(() => {
    return () => {
      if (volumetricGeoSpec.owned) {
        volumetricGeoSpec.geometry?.dispose();
      }
    };
  }, [volumetricGeoSpec]);

  const volumetricMaterial = useMemo(
    () =>
      new THREE.MeshBasicMaterial({
        color: 0xffffff,
        toneMapped: false,
      }),
    [],
  );

  useEffect(() => {
    return () => {
      volumetricMaterial.dispose();
    };
  }, [volumetricMaterial]);

  const instancedMesh = useMemo(() => {
    const geo = volumetricGeoSpec.geometry;
    if (!geo) return null;
    const mesh = new THREE.InstancedMesh(geo, volumetricMaterial, requiredCapacity);
    mesh.frustumCulled = false;
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    const colorAttr = new THREE.InstancedBufferAttribute(
      new Float32Array(requiredCapacity * 3),
      3,
    );
    colorAttr.setUsage(THREE.DynamicDrawUsage);
    mesh.instanceColor = colorAttr;
    mesh.count = 0;
    return mesh;
  }, [requiredCapacity, volumetricGeoSpec.geometry, volumetricMaterial]);

  useEffect(() => {
    return () => {
      instancedMesh?.dispose();
    };
  }, [instancedMesh]);

  const useVolumetricMesh = instancedMesh !== null;

  // Scratch math objects for zero-allocation InstancedMesh updates
  const scratchMatrixRef = useRef(new THREE.Matrix4());
  const scratchPosRef = useRef(new THREE.Vector3());
  const scratchQuatRef = useRef(new THREE.Quaternion());
  const scratchScaleRef = useRef(new THREE.Vector3());
  const scratchColorRef = useRef(new THREE.Color());
  const scratchPulseColorRef = useRef(new THREE.Color());
  const scratchWhiteColorRef = useRef(new THREE.Color("#FFFFFF"));
  const scratchRagColorRef = useRef(new THREE.Color("#78A8FF"));
  const bgColorRef = useRef(new THREE.Color(manifest.palette.background));
  const bgTransitionRef = useRef<{
    current: THREE.Color;
    start: THREE.Color;
    target: THREE.Color;
    elapsedSec: number;
    active: boolean;
  }>({
    current: new THREE.Color(manifest.palette.background),
    start: new THREE.Color(manifest.palette.background),
    target: new THREE.Color(manifest.palette.background),
    elapsedSec: BG_COLOR_CROSSFADE_SEC,
    active: false,
  });

  // Initialize scene background color once and crossfade smoothly (~300 ms) when theme background changes
  useEffect(() => {
    bgColorRef.current.set(manifest.palette.background);
    const bgState = bgTransitionRef.current;
    const nextTarget = scratchColorRef.current.set(manifest.palette.background);

    if (!(scene.background instanceof THREE.Color)) {
      bgState.current.copy(nextTarget);
      bgState.start.copy(nextTarget);
      bgState.target.copy(nextTarget);
      bgState.active = false;
      scene.background = bgState.current;
      wakeRenderLoop();
      return;
    }

    if (bgState.target.equals(nextTarget)) return;

    if (prefersReducedMotionRef.current) {
      bgState.current.copy(nextTarget);
      bgState.start.copy(nextTarget);
      bgState.target.copy(nextTarget);
      bgState.active = false;
      scene.background = bgState.current;
      wakeRenderLoop();
      return;
    }

    bgState.start.copy(bgState.current);
    bgState.target.copy(nextTarget);
    bgState.elapsedSec = 0;
    bgState.active = true;
    wakeRenderLoop();
  }, [manifest.palette.background, scene, wakeRenderLoop]);

  // Smooth dimming, fade, & pulse tracking refs (zero-allocation per-frame updates)
  const dimFactorRef = useRef(1.0);
  const appliedDimFactorRef = useRef(1.0);
  const appliedFadeOpacityRef = useRef(1.0);
  const appliedChromeOpacityRef = useRef(1.0);
  const appliedSemanticFadeRef = useRef(1.0);
  const activePulsedIndicesRef = useRef<Set<number>>(new Set());
  const activeVisualPulseIndicesRef = useRef<Set<number>>(new Set());

  // Focus spotlight state (pulsing ring/halo + floating label + ~25% dim for ~4 s then ease back)
  const spotlightRef = useRef<{
    active: boolean;
    startedAt: number;
    holdSec: number;
    nodeIds: Uuid[];
    nodeIndices: Set<number>;
    accentHex: string;
    labels: SpotlightLabelDescriptor[];
    isGroupSummary: boolean;
    groupCentroid: Vec3 | null;
  }>({
    active: false,
    startedAt: 0,
    holdSec: 4.0,
    nodeIds: [],
    nodeIndices: new Set<number>(),
    accentHex: "#79A8FF",
    labels: [],
    isGroupSummary: false,
    groupCentroid: null,
  });
  const spotlightMembershipChangedRef = useRef(false);

  // 1-draw-call GPU billboard InstancedMesh for pulsing spotlight rings/halos (Eco/Balanced/Ultra)
  const spotlightRingGeometry = useMemo(() => new THREE.PlaneGeometry(1, 1), []);
  const spotlightRingMaterial = useMemo(
    () => createSpotlightRingMaterial("#79A8FF", false),
    [],
  );
  const spotlightRingMesh = useMemo(() => {
    const mesh = new THREE.InstancedMesh(
      spotlightRingGeometry,
      spotlightRingMaterial,
      SPOTLIGHT_RING_CAPACITY,
    );
    mesh.frustumCulled = false;
    mesh.renderOrder = 100;
    mesh.count = 0;
    mesh.visible = false;
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    return mesh;
  }, [spotlightRingGeometry, spotlightRingMaterial]);

  useEffect(() => {
    return () => {
      spotlightRingMesh.dispose();
      spotlightRingMaterial.dispose();
      spotlightRingGeometry.dispose();
    };
  }, [spotlightRingGeometry, spotlightRingMaterial, spotlightRingMesh]);

  // New-node arrival animation state & 1-draw-call GPU trail / settle-glow resources
  const arrivalsRef = useRef(createNodeArrivalState());
  const arrivalTouchedRef = useRef<number[]>([]);
  const arrivalResources = useMemo(() => createArrivalVisualResources(), []);

  useEffect(() => {
    return () => {
      disposeArrivalVisualResources(arrivalResources);
    };
  }, [arrivalResources]);

  // Keep spotlight node indices synchronized if graph refreshes mid-spotlight
  useEffect(() => {
    const spot = spotlightRef.current;
    if (!spot.active) return;
    const remapped = new Set<number>();
    for (const id of spot.nodeIds) {
      const idx = nodeIndexMap.get(id);
      if (idx !== undefined) remapped.add(idx);
    }
    spot.nodeIndices = remapped;
    spot.groupCentroid = null;
    spotlightMembershipChangedRef.current = true;
  }, [nodeIndexMap]);

  const prefersReducedMotion = usePrefersReducedMotion();
  const prefersReducedMotionRef = useRef(prefersReducedMotion);
  prefersReducedMotionRef.current = prefersReducedMotion;
  const autoRotatePausedRef = useRef(autoRotatePaused);
  autoRotatePausedRef.current = autoRotatePaused;
  const lastUserInputRef = useRef(performance.now());
  const isIdleMotionPaused = () => performance.now() - lastUserInputRef.current > IDLE_MOTION_PAUSE_MS;
  useEffect(() => {
    const onInput = () => {
      const wasIdle = performance.now() - lastUserInputRef.current > IDLE_MOTION_PAUSE_MS;
      lastUserInputRef.current = performance.now();
      if (wasIdle) wakeRenderLoop();
    };
    const opts = { passive: true, capture: true } as const;
    const events = ["pointermove", "pointerdown", "wheel", "keydown", "touchstart"] as const;
    for (const e of events) window.addEventListener(e, onInput, opts);
    return () => {
      for (const e of events) window.removeEventListener(e, onInput, opts);
    };
  }, [wakeRenderLoop]);
  const sceneVisibleRef = useRef(sceneVisible);
  sceneVisibleRef.current = sceneVisible;
  const viewportInsetsRef = useRef(viewportInsets);
  viewportInsetsRef.current = viewportInsets;

  const writeVolumetricInstance = useCallback(
    (mesh: THREE.InstancedMesh, idx: number, updateColor: boolean) => {
      const i3 = idx * 3;
      const i4 = idx * 4;
      const sizeVal = buffers.sizes[idx] ?? 0;
      const rawPulse = buffers.pulse[i4 + 3] ?? 0;
      const aiPulse = rawPulse > 0 ? rawPulse : 0;
      const flickerPulse = rawPulse < 0 ? -rawPulse : 0;

      const mat = scratchMatrixRef.current;
      const pos = scratchPosRef.current;
      const quat = scratchQuatRef.current;
      const scl = scratchScaleRef.current;

      pos.set(
        buffers.positions[i3] ?? 0,
        buffers.positions[i3 + 1] ?? 0,
        buffers.positions[i3 + 2] ?? 0,
      );

      const arrivalOp = getNodeArrivalOpacity(arrivalsRef.current, idx);
      if (sizeVal <= 0.0001 || arrivalOp <= 0.004) {
        scl.set(0, 0, 0);
      } else {
        const arrivalScale = arrivalOp < 0.999 ? 0.35 + 0.65 * arrivalOp : 1;
        const s = sizeVal * VOLUMETRIC_SCALE_MULTIPLIER * (1 + aiPulse * 1.9) * arrivalScale;
        scl.set(s, s, s);
      }

      mat.compose(pos, quat, scl);
      mesh.setMatrixAt(idx, mat);

      if (updateColor) {
        const col = scratchColorRef.current;
        col.setRGB(
          buffers.colors[i3] ?? 1,
          buffers.colors[i3 + 1] ?? 1,
          buffers.colors[i3 + 2] ?? 1,
        );
        const opacityScale = buffers.meta[i4 + 3] ?? 1;
        if (opacityScale < 0.99) {
          col.lerp(bgColorRef.current, 1 - opacityScale);
        }
        const focus = buffers.meta[i4 + 2] ?? 0;
        if (focus > 2.5) {
          col.lerp(scratchRagColorRef.current, 0.45);
        }
        if (aiPulse > 0.01) {
          const pCol = scratchPulseColorRef.current;
          pCol.setRGB(
            buffers.pulse[i4] ?? 1,
            buffers.pulse[i4 + 1] ?? 1,
            buffers.pulse[i4 + 2] ?? 1,
          );
          col.lerp(pCol, Math.min(1, aiPulse * 0.95));
          col.lerp(scratchWhiteColorRef.current, Math.min(0.65, aiPulse * 0.45));
        } else if (flickerPulse > 0.01) {
          const pCol = scratchPulseColorRef.current;
          pCol.setRGB(
            buffers.pulse[i4] ?? 1,
            buffers.pulse[i4 + 1] ?? 1,
            buffers.pulse[i4 + 2] ?? 1,
          );
          col.lerp(pCol, Math.min(0.35, flickerPulse * 0.45));
        }
        mesh.setColorAt(idx, col);
      }
    },
    [buffers],
  );

  // Spatial index for fast picking at 50k+ nodes
  const spatialGridRef = useRef<SpatialHashGrid>(new SpatialHashGrid(14));
  const spatialDirtyRef = useRef(true);

  useEffect(() => {
    const grid = spatialGridRef.current;
    return () => {
      grid.clear();
    };
  }, []);

  // Organic sand / reduced-motion fade layout transition state (all per-node data lives in GPU buffers)
  const transitionRef = useRef<LayoutTransitionState>({
    initialized: false,
    branchId: null,
    layoutKey: "",
    skipChromeFade: false,
    mode: "none",
    elapsedSec: 0,
    maxEndTimeSec: 0,
    fadeHalfSec: REDUCED_MOTION_FADE_SEC * 0.5,
    fadeSwapped: false,
    fadeOpacity: 1,
    nodeIds: [],
  });

  // Update target positions whenever layout or node set changes, triggering sand transitions or new-node arrivals
  useEffect(() => {
    const count = graph.nodes.length;
    const {
      positions,
      prevPositions,
      targetPositions,
      arcOffsets,
      nodeDelays,
      nodeDurations,
      geometry,
      posAttr,
    } = buffers;
    const state = transitionRef.current;
    const arrivals = arrivalsRef.current;
    if (
      state.initialized &&
      isWorkerLayoutPending &&
      state.branchId === graph.branch.id &&
      state.layoutKey === resolvedLayoutTransitionKey
    ) {
      // Wait for the layout worker to deliver incremental positions before consuming
      // pending arrivals so new nodes fly straight into their exact target coordinates.
      if (count < state.nodeIds.length) {
        geometry.setDrawRange(0, count);
      }
      return;
    }

    // First frame after (re)mounting — e.g. coming back from another section — while the worker
    // still computes the layout: draw nothing yet. Initializing now would pile every existing
    // node at the origin and show only the in-flight arrivals until the layout lands.
    if (!state.initialized && count > 0 && (isWorkerLayoutPending || !baselineLayoutRef.current)) {
      geometry.setDrawRange(0, 0);
      return;
    }

    // Consume IDs strictly diffed against `nodeById` in `useMemoryStore`
    // (empty on first load, branch switches, query changes, remounts, and updates/supersedes).
    const pendingArrivals = useMemoryStore.getState().consumePendingArrivalIds(graph.branch.id);
    const baseline = baselineLayoutRef.current;
    const basePositions = baseline?.positions ?? null;
    const baseIdToSlot = baseline?.idToSlot ?? null;

    const custom = customLayoutRef.current;
    const readTargetPos = (nodeId: Uuid, fallbackIdx: number): [number, number, number] => {
      // Nodes outside a custom graph gather (hidden) at its center: when the graph closes they
      // travel out with everyone else instead of popping up already in place (a "ghost").
      if (custom) return custom.positions.get(nodeId) ?? custom.bounds.center;
      if (!basePositions || !baseIdToSlot) return [0, 0, 0];
      const slot = baseIdToSlot.get(nodeId) ?? fallbackIdx;
      const s3 = slot * 3;
      if (s3 + 2 < basePositions.length) {
        return [basePositions[s3] ?? 0, basePositions[s3 + 1] ?? 0, basePositions[s3 + 2] ?? 0];
      }
      return [0, 0, 0];
    };

    const markPositionsDirty = () => {
      if (count > 0) {
        posAttr.clearUpdateRanges();
        posAttr.addUpdateRange(0, count * 3);
      }
      posAttr.needsUpdate = true;
    };

    if (!state.initialized) {
      const initialArrivals: Array<{ node: GraphNode; idx: number }> = [];
      for (let i = 0; i < count; i += 1) {
        const node = graph.nodes[i];
        if (!node) continue;
        const [tx, ty, tz] = readTargetPos(node.id, i);
        const i3 = i * 3;
        positions[i3] = tx;
        positions[i3 + 1] = ty;
        positions[i3 + 2] = tz;
        prevPositions[i3] = tx;
        prevPositions[i3 + 1] = ty;
        prevPositions[i3 + 2] = tz;
        targetPositions[i3] = tx;
        targetPositions[i3 + 1] = ty;
        targetPositions[i3 + 2] = tz;
        if (node.status === "active" && pendingArrivals.has(node.id)) {
          initialArrivals.push({ node, idx: i });
        }
      }

      clearNodeArrivals(arrivals);
      if (initialArrivals.length > 0) {
        enqueueNodeArrivals({
          state: arrivals,
          newNodes: initialArrivals,
          targetPositions,
          reducedMotion: prefersReducedMotionRef.current,
        });
      }

      geometry.setDrawRange(0, count);
      state.initialized = true;
      state.branchId = graph.branch.id;
      state.layoutKey = resolvedLayoutTransitionKey;
      state.skipChromeFade = false;
      state.mode = "none";
      state.elapsedSec = 0;
      state.maxEndTimeSec = 0;
      state.fadeSwapped = false;
      state.fadeOpacity = 1;
      state.nodeIds = graph.nodes.map((n) => n.id);
      markPositionsDirty();
      spatialDirtyRef.current = true;
      wakeRenderLoop();
      return;
    }

    const branchChanged = state.branchId !== graph.branch.id;
    const layoutChanged = state.layoutKey !== resolvedLayoutTransitionKey;
    state.branchId = graph.branch.id;
    state.layoutKey = resolvedLayoutTransitionKey;

    // Check whether node list order is unchanged (common layout-switch path, zero allocations)
    const prevIds = state.nodeIds;
    let sameNodeOrder = prevIds.length === count;
    if (sameNodeOrder) {
      for (let i = 0; i < count; i += 1) {
        if (prevIds[i] !== graph.nodes[i]?.id) {
          sameNodeOrder = false;
          break;
        }
      }
    }

    const newlyAdded: Array<{ node: GraphNode; idx: number }> = [];
    let maxExistingMoveDist = 0;

    if (sameNodeOrder) {
      for (let i = 0; i < count; i += 1) {
        const node = graph.nodes[i];
        if (!node) continue;
        const [tx, ty, tz] = readTargetPos(node.id, i);
        const i3 = i * 3;
        const inFlightArrival = !branchChanged && !layoutChanged && arrivals.byId.has(node.id);
        // Continue seamlessly from current GPU positions (handles mid-flight interruptions)
        const px = inFlightArrival ? tx : (positions[i3] ?? tx);
        const py = inFlightArrival ? ty : (positions[i3 + 1] ?? ty);
        const pz = inFlightArrival ? tz : (positions[i3 + 2] ?? tz);
        prevPositions[i3] = px;
        prevPositions[i3 + 1] = py;
        prevPositions[i3 + 2] = pz;
        targetPositions[i3] = tx;
        targetPositions[i3 + 1] = ty;
        targetPositions[i3 + 2] = tz;

        if (
          !branchChanged &&
          !layoutChanged &&
          node.status === "active" &&
          pendingArrivals.has(node.id) &&
          !arrivals.byId.has(node.id)
        ) {
          newlyAdded.push({ node, idx: i });
        }

        if (!inFlightArrival) {
          const d = Math.hypot(tx - px, ty - py, tz - pz);
          if (d > maxExistingMoveDist) maxExistingMoveDist = d;
        }
      }
    } else {
      const prevIdxById = new Map<Uuid, number>();
      for (let i = 0; i < prevIds.length; i += 1) {
        const id = prevIds[i];
        if (id) prevIdxById.set(id, i);
      }
      const oldSnapshot = positions.slice(0, prevIds.length * 3);

      for (let i = 0; i < count; i += 1) {
        const node = graph.nodes[i];
        if (!node) continue;
        const [tx, ty, tz] = readTargetPos(node.id, i);
        const i3 = i * 3;
        const oldIdx = prevIdxById.get(node.id);

        if (oldIdx !== undefined) {
          const o3 = oldIdx * 3;
          const ox = oldSnapshot[o3] ?? tx;
          const oy = oldSnapshot[o3 + 1] ?? ty;
          const oz = oldSnapshot[o3 + 2] ?? tz;
          const inFlightArrival = !branchChanged && !layoutChanged && arrivals.byId.has(node.id);
          // Keep sand transition neutral for nodes still driven by the arrival animation
          prevPositions[i3] = inFlightArrival ? tx : ox;
          prevPositions[i3 + 1] = inFlightArrival ? ty : oy;
          prevPositions[i3 + 2] = inFlightArrival ? tz : oz;
          positions[i3] = ox;
          positions[i3 + 1] = oy;
          positions[i3 + 2] = oz;
          if (!inFlightArrival) {
            const d = Math.hypot(tx - ox, ty - oy, tz - oz);
            if (d > maxExistingMoveDist) maxExistingMoveDist = d;
          }
        } else {
          // Unseen in previous rendered snapshot: place directly at target, and only animate
          // off-screen arrival if `useMemoryStore` confirmed this ID is a genuinely new active memory.
          prevPositions[i3] = tx;
          prevPositions[i3 + 1] = ty;
          prevPositions[i3 + 2] = tz;
          positions[i3] = tx;
          positions[i3 + 1] = ty;
          positions[i3 + 2] = tz;
          if (
            !branchChanged &&
            !layoutChanged &&
            node.status === "active" &&
            pendingArrivals.has(node.id)
          ) {
            newlyAdded.push({ node, idx: i });
          }
        }

        targetPositions[i3] = tx;
        targetPositions[i3 + 1] = ty;
        targetPositions[i3 + 2] = tz;
      }
      state.nodeIds = graph.nodes.map((n) => n.id);
    }

    geometry.setDrawRange(0, count);

    if (branchChanged || layoutChanged) {
      // Full layout or branch switch: cancel in-flight arrivals and hand off cleanly to layout transition
      clearNodeArrivals(arrivals);
      arrivalResources.trailGeometry.setDrawRange(0, 0);
      arrivalResources.glowMesh.visible = false;
      arrivalResources.glowMesh.count = 0;
      state.skipChromeFade = false;

      if (prefersReducedMotionRef.current) {
        const halfSec = REDUCED_MOTION_FADE_SEC * 0.5;
        state.fadeHalfSec = halfSec;
        if (state.mode === "fade" && !state.fadeSwapped) {
          // Already fading out: keep current fade progress toward the newest target
        } else if (state.mode === "fade" && state.fadeSwapped) {
          // Interrupted while fading in: reverse smoothly from current opacity without popping
          state.elapsedSec = halfSec * (1 - state.fadeOpacity);
          state.fadeSwapped = false;
        } else {
          state.mode = "fade";
          state.elapsedSec = 0;
          state.fadeSwapped = false;
          state.fadeOpacity = 1;
        }
        if (!sameNodeOrder) {
          markPositionsDirty();
        }
      } else {
        const maxEndTimeSec = prepareSandTransition({
          nodes: graph.nodes,
          prevPositions,
          targetPositions,
          arcOffsets,
          nodeDelays,
          nodeDurations,
        });
        state.mode = maxEndTimeSec > 0 ? "sand" : "none";
        state.elapsedSec = 0;
        state.maxEndTimeSec = maxEndTimeSec;
        state.fadeSwapped = false;
        state.fadeOpacity = 1;
        if (!sameNodeOrder || maxEndTimeSec === 0) {
          markPositionsDirty();
        }
      }
    } else {
      // Same layout & same branch: preserve in-flight arrivals and animate any newly added nodes
      syncExistingArrivals(arrivals, nodeIndexMap, targetPositions);
      if (newlyAdded.length > 0) {
        enqueueNodeArrivals({
          state: arrivals,
          newNodes: newlyAdded,
          targetPositions,
          reducedMotion: prefersReducedMotionRef.current,
        });
      }

      state.skipChromeFade = true;
      if (maxExistingMoveDist > 0.01) {
        if (prefersReducedMotionRef.current) {
          // Avoid fading out the whole brain on incremental updates; settle existing nodes cleanly
          for (let i = 0; i < count; i += 1) {
            if (arrivals.byIndex.has(i)) continue;
            const i3 = i * 3;
            positions[i3] = targetPositions[i3] ?? 0;
            positions[i3 + 1] = targetPositions[i3 + 1] ?? 0;
            positions[i3 + 2] = targetPositions[i3 + 2] ?? 0;
          }
          state.mode = "none";
          state.elapsedSec = 0;
          state.maxEndTimeSec = 0;
          state.fadeSwapped = false;
          state.fadeOpacity = 1;
          markPositionsDirty();
        } else {
          // Same layout incremental update: gently settle any existing nodes whose layout slot
          // shifted slightly without launching curved sand-transition arcs across the scene.
          const maxEndTimeSec = prepareIncrementalSettle({
            nodes: graph.nodes,
            prevPositions,
            targetPositions,
            arcOffsets,
            nodeDelays,
            nodeDurations,
          });
          state.mode = maxEndTimeSec > 0 ? "sand" : "none";
          state.elapsedSec = 0;
          state.maxEndTimeSec = maxEndTimeSec;
          state.fadeSwapped = false;
          state.fadeOpacity = 1;
          if (!sameNodeOrder || maxEndTimeSec === 0) {
            markPositionsDirty();
          }
        }
      } else {
        state.mode = "none";
        state.elapsedSec = 0;
        state.maxEndTimeSec = 0;
        state.fadeSwapped = false;
        state.fadeOpacity = 1;
        if (!sameNodeOrder) {
          markPositionsDirty();
        }
      }
    }

    // Force layout chrome opacity resync on the next frame
    appliedChromeOpacityRef.current = -1;
    spatialDirtyRef.current = true;
    wakeRenderLoop();
  }, [
    arrivalResources,
    buffers,
    graph.branch.id,
    graph.nodes,
    isWorkerLayoutPending,
    layoutCommitEpoch,
    layoutPlan,
    nodeIndexMap,
    resolvedLayoutTransitionKey,
    customLayout,
    wakeRenderLoop,
  ]);

  // Refs holding latest focus/hover state so base attribute rebuilds apply current focus seamlessly
  const hoveredNodeIdRef = useRef(hoveredNodeId);
  hoveredNodeIdRef.current = hoveredNodeId;
  const selectedNodeIdRef = useRef(selectedNodeId);
  selectedNodeIdRef.current = selectedNodeId;
  const selectedNodeIdsRef = useRef(selectedNodeIds);
  selectedNodeIdsRef.current = selectedNodeIds;
  const highlightedNodeIdsRef = useRef(highlightedNodeIds);
  highlightedNodeIdsRef.current = highlightedNodeIds;
  const prevFocusedIndicesRef = useRef<Set<number>>(new Set());

  const applyFocusStyleAtIndex = useCallback(
    (idx: number) => {
      const node = graph.nodes[idx];
      if (!node) return;
      const { colors, baseColors, sizes, baseSizes, baseOpacities, meta } = buffers;
      const activePulses = activePulsedIndicesRef.current;
      const spotlightState = spotlightRef.current;
      const currentDim = dimFactorRef.current;
      const currentFade = transitionRef.current.fadeOpacity;

      const isHovered = node.id === hoveredNodeIdRef.current;
      const isSelected =
        node.id === selectedNodeIdRef.current || selectedNodeIdsRef.current.has(node.id);
      const isHighlighted = highlightedNodeIdsRef.current.has(node.id);
      const isSpotlit = spotlightState.active && spotlightState.nodeIndices.has(idx);

      const baseSizeVal = baseSizes[idx] ?? 0;
      if (baseSizeVal <= 0.0001) {
        sizes[idx] = 0;
      } else {
        const focusBoost =
          isSelected || isSpotlit ? 1.45 : isHovered ? 1.35 : isHighlighted ? 1.28 : 1;
        sizes[idx] = baseSizeVal * focusBoost;
      }

      const i3 = idx * 3;
      const br = baseColors[i3] ?? 1;
      const bg = baseColors[i3 + 1] ?? 1;
      const bb = baseColors[i3 + 2] ?? 1;
      if (!node.is_encrypted && (isHovered || isSelected || isSpotlit)) {
        colors[i3] = br + (1 - br) * 0.3;
        colors[i3 + 1] = bg + (1 - bg) * 0.3;
        colors[i3 + 2] = bb + (1 - bb) * 0.3;
      } else {
        colors[i3] = br;
        colors[i3 + 1] = bg;
        colors[i3 + 2] = bb;
      }

      const baseOpacity = baseOpacities[idx] ?? 1.0;
      const i4 = idx * 4;
      meta[i4 + 2] = isSelected ? 2 : isHovered ? 1 : isHighlighted ? 3 : 0;
      const rawOpacity =
        activePulses.has(idx) || isSpotlit
          ? 1.0
          : isHovered || (isSelected && !spotlightState.active)
            ? Math.max(baseOpacity * currentDim, 0.85)
            : baseOpacity * currentDim;
      meta[i4 + 3] = rawOpacity * currentFade * getNodeArrivalOpacity(arrivalsRef.current, idx);
    },
    [buffers, graph.nodes],
  );

  // Base visual attributes pass (O(N), runs ONLY when nodes, filters, search, layout, or theme change — NEVER on hover!)
  useEffect(() => {
    const count = graph.nodes.length;
    const {
      baseColors,
      baseSizes,
      baseOpacities,
      meta,
      colorAttr,
      sizeAttr,
      metaAttr,
    } = buffers;
    const tmpColor = scratchColorRef.current;
    const baseSize = Math.max(0.4, manifest.node_geometry.base_size) * 2.4;
    const scaleByHits = manifest.node_geometry.scale_by_hits;
    const currentDim = dimFactorRef.current;
    const currentFade = transitionRef.current.fadeOpacity;

    const nextFocused = new Set<number>();

    for (let i = 0; i < count; i += 1) {
      const node = graph.nodes[i];
      if (!node) continue;

      const visible = visibleNodeIds === null || visibleNodeIds.has(node.id);
      if (!visible) {
        baseSizes[i] = 0;
      } else if (customLayout) {
        // Custom graphs size nodes themselves (uniform in grids/timelines, by `size.by` in
        // shapes), so tidy blocks never get "fat" nodes from the brain's usage boosts.
        baseSizes[i] = baseSize * (customLayout.sizes.get(node.id) ?? 1);
      } else {
        const hitBoost = scaleByHits ? 1 + Math.min(Math.log1p(node.hit_count) * 0.28, 1.15) : 1;
        const pinBoost = node.is_core_pin ? 1.35 : 1;
        baseSizes[i] = baseSize * hitBoost * pinBoost;
      }

      tmpColor.set(
        customLayout?.colors?.get(node.id) ??
          resolveNodeColorHex(node, manifest, activeLayout, projectColorMap),
      );
      if (node.is_encrypted) {
        tmpColor.lerp(ENCRYPTED_TINT_COLOR, 0.55);
      }

      const i3 = i * 3;
      baseColors[i3] = tmpColor.r;
      baseColors[i3 + 1] = tmpColor.g;
      baseColors[i3 + 2] = tmpColor.b;

      const baseOpacity = node.status === "active" ? 1.0 : 0.45;
      baseOpacities[i] = baseOpacity;

      const i4 = i * 4;
      meta[i4] = node.is_core_pin ? 1 : 0;
      meta[i4 + 1] = node.is_reusable ? 1 : 0;

      if (
        node.id === hoveredNodeIdRef.current ||
        node.id === selectedNodeIdRef.current ||
        selectedNodeIdsRef.current.has(node.id) ||
        highlightedNodeIdsRef.current.has(node.id)
      ) {
        nextFocused.add(i);
      }

      applyFocusStyleAtIndex(i);
    }

    prevFocusedIndicesRef.current = nextFocused;

    if (count > 0) {
      colorAttr.clearUpdateRanges();
      colorAttr.addUpdateRange(0, count * 3);
      sizeAttr.clearUpdateRanges();
      sizeAttr.addUpdateRange(0, count);
      metaAttr.clearUpdateRanges();
      metaAttr.addUpdateRange(0, count * 4);
    }
    colorAttr.needsUpdate = true;
    sizeAttr.needsUpdate = true;
    metaAttr.needsUpdate = true;
    appliedDimFactorRef.current = currentDim;
    appliedFadeOpacityRef.current = currentFade;
    spatialDirtyRef.current = true;

    if (instancedMesh) {
      instancedMesh.count = count;
      for (let i = 0; i < count; i += 1) {
        writeVolumetricInstance(instancedMesh, i, true);
      }
      instancedMesh.instanceMatrix.needsUpdate = true;
      if (instancedMesh.instanceColor) {
        instancedMesh.instanceColor.needsUpdate = true;
      }
    }
    wakeRenderLoop();
  }, [
    activeLayout,
    applyFocusStyleAtIndex,
    buffers,
    graph.nodes,
    instancedMesh,
    customLayout,
    layoutCommitEpoch,
    layoutPlan,
    manifest,
    projectColorMap,
    visibleNodeIds,
    wakeRenderLoop,
    writeVolumetricInstance,
  ]);

  // O(k) Focus/Hover delta pass: updates ONLY the few affected indices on hover/select/highlight
  // without rescanning all N nodes or invalidating the SpatialHashGrid.
  useEffect(() => {
    const count = graph.nodes.length;
    if (count === 0) return;

    const nextFocused = new Set<number>();
    if (hoveredNodeId) {
      const idx = nodeIndexMap.get(hoveredNodeId);
      if (idx !== undefined) nextFocused.add(idx);
    }
    if (selectedNodeId) {
      const idx = nodeIndexMap.get(selectedNodeId);
      if (idx !== undefined) nextFocused.add(idx);
    }
    for (const id of selectedNodeIds) {
      const idx = nodeIndexMap.get(id);
      if (idx !== undefined) nextFocused.add(idx);
    }
    for (const id of highlightedNodeIds) {
      const idx = nodeIndexMap.get(id);
      if (idx !== undefined) nextFocused.add(idx);
    }

    const prevFocused = prevFocusedIndicesRef.current;
    let minIdx = count;
    let maxIdx = -1;

    const updateOne = (idx: number) => {
      if (idx < 0 || idx >= count) return;
      applyFocusStyleAtIndex(idx);
      if (idx < minIdx) minIdx = idx;
      if (idx > maxIdx) maxIdx = idx;
      if (instancedMesh) {
        writeVolumetricInstance(instancedMesh, idx, true);
      }
    };

    for (const idx of prevFocused) {
      updateOne(idx);
    }
    for (const idx of nextFocused) {
      if (!prevFocused.has(idx)) {
        updateOne(idx);
      }
    }

    prevFocusedIndicesRef.current = nextFocused;

    if (maxIdx >= minIdx) {
      const span = maxIdx - minIdx + 1;
      const { colorAttr, sizeAttr, metaAttr } = buffers;
      // Add to the pending ranges, never clear them: a full upload queued earlier in the same
      // frame (graph update, remount) must survive, or every other point stays invisible on
      // the GPU until hovered. three.js empties the list after each upload.
      colorAttr.addUpdateRange(minIdx * 3, span * 3);
      colorAttr.needsUpdate = true;
      sizeAttr.addUpdateRange(minIdx, span);
      sizeAttr.needsUpdate = true;
      metaAttr.addUpdateRange(minIdx * 4, span * 4);
      metaAttr.needsUpdate = true;

      if (instancedMesh) {
        instancedMesh.instanceMatrix.needsUpdate = true;
        if (instancedMesh.instanceColor) {
          instancedMesh.instanceColor.needsUpdate = true;
        }
      }
      wakeRenderLoop();
    }
  }, [
    applyFocusStyleAtIndex,
    buffers,
    graph.nodes.length,
    highlightedNodeIds,
    hoveredNodeId,
    instancedMesh,
    nodeIndexMap,
    selectedNodeId,
    selectedNodeIds,
    wakeRenderLoop,
    writeVolumetricInstance,
  ]);

  // Keep OrbitControls maxDistance monotonic so switching layouts never pulls a zoomed-out camera inward
  const maxOrbitDistanceRef = useRef(480);

  // Latest layout/theme/node data in refs so camera actions never re-trigger on layout switches
  const manifestRef = useRef(manifest);
  manifestRef.current = manifest;
  const manifestCameraRef = useRef(manifest.camera);
  manifestCameraRef.current = manifest.camera;
  const isLightModeRef = useRef(manifest.ui?.mode === "light");
  isLightModeRef.current = manifest.ui?.mode === "light";
  const isProjectIslandsRef = useRef(isProjectIslands);
  isProjectIslandsRef.current = isProjectIslands;
  const layoutContainersRef = useRef(activeProjectContainers);
  layoutContainersRef.current = activeProjectContainers;
  const nodeIndexMapRef = useRef(nodeIndexMap);
  nodeIndexMapRef.current = nodeIndexMap;
  const visibleNodeIdsRef = useRef(visibleNodeIds);
  visibleNodeIdsRef.current = visibleNodeIds;
  const buffersPositionsRef = useRef(buffers.positions);
  buffersPositionsRef.current = buffers.positions;
  const tRef = useRef(t);
  tRef.current = t;
  const onSpotlightLabelsChangeRef = useRef(onSpotlightLabelsChange);
  onSpotlightLabelsChangeRef.current = onSpotlightLabelsChange;
  const onSpotlightLabelPositionsRef = useRef(onSpotlightLabelPositions);
  onSpotlightLabelPositionsRef.current = onSpotlightLabelPositions;

  const computeCurrentFraming = useCallback((onlyVisible: boolean) => {
    const baseline = baselineLayoutRef.current;
    const positions: Vec3[] = [];
    let filteredSubset = false;

    if (baseline) {
      const basePos = baseline.positions;
      const totalCount = baseline.count;
      const visSet = visibleNodeIdsRef.current;

      if (onlyVisible && visSet !== null && visSet.size > 0 && visSet.size < totalCount) {
        for (const id of visSet) {
          const slot = baseline.idToSlot.get(id);
          if (slot === undefined) continue;
          const s3 = slot * 3;
          positions.push([basePos[s3] ?? 0, basePos[s3 + 1] ?? 0, basePos[s3 + 2] ?? 0]);
        }
        if (positions.length > 0 && positions.length < totalCount) {
          filteredSubset = true;
        }
      }
      if (positions.length === 0) {
        for (let i = 0; i < totalCount; i += 1) {
          const i3 = i * 3;
          positions.push([basePos[i3] ?? 0, basePos[i3 + 1] ?? 0, basePos[i3 + 2] ?? 0]);
        }
      }
    }

    const { sidebarCollapsed, layoutsPanelCollapsed } = useUiStore.getState();
    const insets = viewportInsetsRef.current;
    const liveSize = getThree().size;
    const framing = computeLayoutCameraFraming({
      positions,
      containers:
        filteredSubset && !isProjectIslandsRef.current ? [] : layoutContainersRef.current,
      isProjectIslands: isProjectIslandsRef.current,
      themeCamera: manifestCameraRef.current,
      viewport: {
        canvasWidth: liveSize.width,
        canvasHeight: liveSize.height,
        windowWidth: typeof window !== "undefined" ? window.innerWidth : liveSize.width,
        windowHeight: typeof window !== "undefined" ? window.innerHeight : liveSize.height,
        sidebarCollapsed,
        layoutsPanelCollapsed,
        topInset: insets.top,
        bottomInset: insets.bottom,
      },
    });

    if (framing.maxDistance > maxOrbitDistanceRef.current) {
      maxOrbitDistanceRef.current = framing.maxDistance;
      if (controlsRef.current) {
        controlsRef.current.maxDistance = framing.maxDistance;
      }
    }

    return framing;
  }, [getThree]);

  // Unified smooth camera transition state (node focus, reset camera, center view, theme change)
  const focusRequest = useMemoryStore((s) => s.focusRequest);
  const cameraAnimRef = useRef<{
    startPos: THREE.Vector3;
    endPos: THREE.Vector3;
    startTarget: THREE.Vector3;
    endTarget: THREE.Vector3;
    startFov: number;
    endFov: number;
    startZoom: number;
    endZoom: number;
    progress: number;
    durationSec: number;
    easeMode: "out" | "inOut";
  } | null>(null);

  const startCameraAnimation = useCallback(
    (
      endPosTuple: Vec3,
      endTargetTuple: Vec3,
      endFov: number,
      durationSec: number,
      easeMode: "out" | "inOut",
      resetZoom = false,
    ) => {
      const startPos = camera.position.clone();
      const endPos = new THREE.Vector3(endPosTuple[0], endPosTuple[1], endPosTuple[2]);
      const startTarget = controlsRef.current
        ? controlsRef.current.target.clone()
        : new THREE.Vector3(0, 0, 0);
      const endTarget = new THREE.Vector3(endTargetTuple[0], endTargetTuple[1], endTargetTuple[2]);
      const startFov = camera instanceof THREE.PerspectiveCamera ? camera.fov : endFov;
      const startZoom = camera instanceof THREE.PerspectiveCamera ? camera.zoom : 1;
      const endZoom = resetZoom ? 1 : startZoom;

      const desiredDist = endPos.distanceTo(endTarget);
      if (desiredDist * 1.6 > maxOrbitDistanceRef.current) {
        maxOrbitDistanceRef.current = Math.ceil(desiredDist * 1.6);
        if (controlsRef.current) {
          controlsRef.current.maxDistance = maxOrbitDistanceRef.current;
        }
      }

      if (
        startPos.distanceTo(endPos) < 0.02 &&
        startTarget.distanceTo(endTarget) < 0.02 &&
        Math.abs(startFov - endFov) < 0.05 &&
        Math.abs(startZoom - endZoom) < 0.005
      ) {
        cameraAnimRef.current = null;
        return;
      }

      cameraAnimRef.current = {
        startPos,
        endPos,
        startTarget,
        endTarget,
        startFov,
        endFov,
        startZoom,
        endZoom,
        progress: 0,
        durationSec,
        easeMode,
      };
      wakeRenderLoop();
    },
    [camera, wakeRenderLoop],
  );

  // Pause ambient auto-rotation (synced to theme store) & cancel camera transitions on user input
  const latestNodesRef = useRef(graph.nodes);
  latestNodesRef.current = graph.nodes;
  const ambientRotateProgressRef = useRef(autoRotatePaused || prefersReducedMotion ? 0 : 1);
  const scratchOrbitOffsetRef = useRef(new THREE.Vector3());

  // Wake render loop whenever auto-rotate or reduced-motion state changes
  useEffect(() => {
    wakeRenderLoop();
  }, [autoRotatePaused, prefersReducedMotion, wakeRenderLoop]);

  const pauseAmbientRotationOnInteraction = useCallback(() => {
    cameraAnimRef.current = null;
    orbitDampingUntilRef.current = performance.now() + 850;
    wakeRenderLoop();
    // No instant stop: the frame loop eases the rotation out (~1.2 s inertia) once paused.
    if (
      !prefersReducedMotionRef.current &&
      latestNodesRef.current.length > 0 &&
      !autoRotatePausedRef.current
    ) {
      autoRotatePausedRef.current = true;
      useThemeStore.getState().setAutoRotatePaused(true);
    }
  }, [wakeRenderLoop]);

  const handleOrbitStart = useCallback(() => {
    orbitInteractingRef.current = true;
    pauseAmbientRotationOnInteraction();
  }, [pauseAmbientRotationOnInteraction]);

  const handleOrbitChange = useCallback(() => {
    orbitDampingUntilRef.current = performance.now() + 650;
    wakeRenderLoop();
  }, [wakeRenderLoop]);

  const handleOrbitEnd = useCallback(() => {
    orbitInteractingRef.current = false;
    orbitDampingUntilRef.current = performance.now() + 750;
    wakeRenderLoop();
  }, [wakeRenderLoop]);

  // A drag must never stay "stuck". When the window manager swallows the pointerup (e.g.
  // double-clicking the title bar to maximize on some Linux desktops), OrbitControls kept its pointer
  // tracked and its document-level pointermove listener alive, so the moves WebKitGTK emits while
  // the window resizes (cursor still, content moving under it) rotated the brain wildly.
  useEffect(() => {
    type StuckAwareControls = {
      domElement: HTMLElement | null;
      _pointers?: number[];
      connect(element: HTMLElement): void;
      disconnect(): void;
      dispatchEvent(event: { type: "end" }): void;
    };
    // Resolved on each event: the controls instance is attached after the first render.
    const current = () => controlsRef.current as unknown as StuckAwareControls | null;
    const isDragging = () => (current()?._pointers?.length ?? 0) > 0;
    const endStuckDrag = () => {
      const controls = current();
      const dom = controls?.domElement;
      if (!controls || !dom || !isDragging()) return;
      // disconnect() resets state, tracked pointers and document listeners; connect() restores
      // the normal listeners. Damping then eases the remaining motion out.
      controls.disconnect();
      controls.connect(dom);
      controls.dispatchEvent({ type: "end" });
    };
    // Runs before OrbitControls' document listener: a mouse move with no button pressed while a
    // drag is tracked means the release was lost.
    const handleMoveCapture = (e: PointerEvent) => {
      if (e.pointerType === "mouse" && e.buttons === 0 && isDragging()) {
        e.stopImmediatePropagation();
        endStuckDrag();
      }
    };
    const handleVisibility = () => {
      if (document.hidden) endStuckDrag();
    };

    window.addEventListener("pointermove", handleMoveCapture, { capture: true });
    window.addEventListener("lostpointercapture", endStuckDrag, { capture: true });
    window.addEventListener("blur", endStuckDrag);
    window.addEventListener("resize", endStuckDrag);
    document.addEventListener("visibilitychange", handleVisibility);
    return () => {
      window.removeEventListener("pointermove", handleMoveCapture, { capture: true });
      window.removeEventListener("lostpointercapture", endStuckDrag, { capture: true });
      window.removeEventListener("blur", endStuckDrag);
      window.removeEventListener("resize", endStuckDrag);
      document.removeEventListener("visibilitychange", handleVisibility);
    };
  }, []);

  useEffect(() => {
    const dom = gl.domElement;
    const handlePointerDown = (e: PointerEvent) => {
      if (e.pointerType === "mouse" && e.button !== 0 && e.button !== 1 && e.button !== 2) {
        return;
      }
      pauseAmbientRotationOnInteraction();
    };
    const handleWheel = () => {
      pauseAmbientRotationOnInteraction();
    };
    const handlePointerUpGlobal = () => {
      if (orbitInteractingRef.current) {
        orbitInteractingRef.current = false;
        orbitDampingUntilRef.current = Math.max(
          orbitDampingUntilRef.current,
          performance.now() + 650,
        );
      }
    };
    dom.addEventListener("pointerdown", handlePointerDown, { passive: true });
    dom.addEventListener("wheel", handleWheel, { passive: true });
    window.addEventListener("pointerup", handlePointerUpGlobal, { passive: true });
    window.addEventListener("pointercancel", handlePointerUpGlobal, { passive: true });
    return () => {
      dom.removeEventListener("pointerdown", handlePointerDown);
      dom.removeEventListener("wheel", handleWheel);
      window.removeEventListener("pointerup", handlePointerUpGlobal);
      window.removeEventListener("pointercancel", handlePointerUpGlobal);
    };
  }, [gl.domElement, pauseAmbientRotationOnInteraction]);

  // Apply bounding-sphere framing ONLY on first load (immediate) and theme switch (smooth ~0.8 s ease).
  // Layout switches re-frame separately, once the new positions are ready (see below).
  const cameraInitializedRef = useRef(false);
  const lastThemeIdRef = useRef<string | null>(null);

  useEffect(() => {
    const controls = controlsRef.current;

    if (!cameraInitializedRef.current) {
      cameraAnimRef.current = null;
      const framing = computeCurrentFraming(false);
      const [px, py, pz] = framing.position;
      const [tx, ty, tz] = framing.target;
      camera.position.set(px, py, pz);
      camera.lookAt(tx, ty, tz);
      if (camera instanceof THREE.PerspectiveCamera) {
        camera.fov = framing.fov;
        camera.updateProjectionMatrix();
      }
      if (controls) {
        controls.target.set(tx, ty, tz);
        controls.maxDistance = maxOrbitDistanceRef.current;
        controls.autoRotate = false;
        controls.update();
      }
      cameraInitializedRef.current = true;
      lastThemeIdRef.current = manifest.id;
      return;
    }

    if (lastThemeIdRef.current !== manifest.id) {
      lastThemeIdRef.current = manifest.id;
      if (controls) {
        controls.autoRotate = false;
      }
      const framing = computeCurrentFraming(false);
      startCameraAnimation(
        framing.position,
        framing.target,
        framing.fov,
        CAMERA_TRANSITION_DURATION_SEC,
        "inOut",
        true,
      );
    }
  }, [camera, computeCurrentFraming, manifest.camera, manifest.id, startCameraAnimation]);

  // A new layout (or new input positions, e.g. the PCA) re-frames the camera with the same eased
  // move once its positions are ready. Layouts differ a lot in size (the galaxy grows with the
  // node count), so keeping the old distance left the brain or the islands as a tiny dot.
  // Incremental updates (new memories) keep the same key and never move the camera.
  const framedLayoutKey = customKey ? null : (activeBaseline?.transitionKey ?? null);
  const lastFramedLayoutKeyRef = useRef(framedLayoutKey);
  useEffect(() => {
    if (framedLayoutKey === null) return;
    const previous = lastFramedLayoutKeyRef.current;
    lastFramedLayoutKeyRef.current = framedLayoutKey;
    if (previous === null || previous === framedLayoutKey || !cameraInitializedRef.current) {
      return;
    }
    const framing = computeCurrentFraming(false);
    startCameraAnimation(
      framing.position,
      framing.target,
      framing.fov,
      CAMERA_TRANSITION_DURATION_SEC * 1.25,
      "inOut",
      true,
    );
  }, [computeCurrentFraming, framedLayoutKey, startCameraAnimation]);

  /** The original framing of the custom graph on screen (flat graphs face the camera). */
  const frameCustomGraph = useCallback(
    (durationSec: number) => {
      const layout = customLayoutRef.current;
      if (!layout) return false;
      const [cx, cy, cz] = layout.bounds.center;
      const fov = manifestCameraRef.current.fov;
      const halfFov = (Math.max(25, Math.min(90, fov)) * Math.PI) / 360;
      const distance = Math.max(30, (layout.bounds.radius * 1.18) / Math.sin(halfFov));
      const position: Vec3 = layout.flat
        ? [cx, cy, cz + distance]
        : [cx + distance * 0.42, cy + distance * 0.28, cz + distance * 0.86];
      startCameraAnimation(position, [cx, cy, cz], fov, durationSec, "inOut", true);
      return true;
    },
    [startCameraAnimation],
  );

  // Explicit reset-camera button: smoothly (~0.8 s) ease back to the layout's bounding-sphere framing
  const lastResetSignalRef = useRef(resetSignal);
  useEffect(() => {
    if (resetSignal === lastResetSignalRef.current) return;
    lastResetSignalRef.current = resetSignal;

    if (controlsRef.current) {
      controlsRef.current.autoRotate = false;
    }
    // While an AI graph is shown, "reset" means that graph's original view.
    if (frameCustomGraph(CAMERA_TRANSITION_DURATION_SEC)) return;
    const framing = computeCurrentFraming(false);
    startCameraAnimation(
      framing.position,
      framing.target,
      framing.fov,
      CAMERA_TRANSITION_DURATION_SEC,
      "inOut",
      true,
    );
  }, [computeCurrentFraming, frameCustomGraph, resetSignal, startCameraAnimation]);

  // Custom graphs: frame the graph when it opens (flat graphs face the camera), and the normal
  // layout again when it closes — always with the same eased camera move.
  const lastCustomKeyRef = useRef<string | null>(customKey);
  useEffect(() => {
    if (customKey === lastCustomKeyRef.current) return;
    lastCustomKeyRef.current = customKey;
    if (controlsRef.current) {
      controlsRef.current.autoRotate = false;
    }
    if (customKey && frameCustomGraph(CAMERA_TRANSITION_DURATION_SEC * 1.25)) {
      return;
    }
    const framing = computeCurrentFraming(false);
    startCameraAnimation(
      framing.position,
      framing.target,
      framing.fov,
      CAMERA_TRANSITION_DURATION_SEC * 1.25,
      "inOut",
      true,
    );
  }, [computeCurrentFraming, customKey, frameCustomGraph, startCameraAnimation]);

  // Explicit "Center view" action: smoothly frame visible nodes (or full layout) from its bounding sphere
  const lastCenterViewSignalRef = useRef(centerViewSignal);
  useEffect(() => {
    if (centerViewSignal === lastCenterViewSignalRef.current) return;
    lastCenterViewSignalRef.current = centerViewSignal;

    if (controlsRef.current) {
      controlsRef.current.autoRotate = false;
    }
    const framing = computeCurrentFraming(true);
    startCameraAnimation(
      framing.position,
      framing.target,
      framing.fov,
      CAMERA_TRANSITION_DURATION_SEC,
      "inOut",
      true,
    );
  }, [centerViewSignal, computeCurrentFraming, startCameraAnimation]);

  // Smoothly focus camera & spotlight on requested memory node(s) (consumed once per nonce; never re-triggers on layout change)
  const lastHandledFocusNonceRef = useRef(0);
  const deferredFocusRef = useRef<{ nonce: number; initialNodes: readonly GraphNode[] } | null>(
    null,
  );
  useEffect(() => {
    if (!focusRequest || focusRequest.nodeIds.length === 0) return;
    if (focusRequest.nonce === lastHandledFocusNonceRef.current) return;

    const indexMap = nodeIndexMapRef.current;
    const livePositions = buffersPositionsRef.current;
    const targetBaseline = baselineLayoutRef.current;
    const nodes = latestNodesRef.current;

    // Read live filter state directly from the store (never stale across R3F's separate reconciler root)
    const {
      filters: liveFilters,
      searchQuery: liveSearchQuery,
      filterNodeIdSet: liveFilterSet,
    } = useFiltersStore.getState();
    const activeFilterSet = liveFilterSet.size > 0 ? liveFilterSet : undefined;

    const visibleTargetIds: Uuid[] = [];
    const hiddenTargetIds: Uuid[] = [];
    for (let i = 0; i < focusRequest.nodeIds.length; i += 1) {
      const id = focusRequest.nodeIds[i]!;
      const idx = indexMap.get(id);
      if (idx === undefined) continue;
      const node = nodes[idx];
      if (!node) continue;

      const isVisible =
        focusRequest.mode === "filter"
          ? liveFilterSet.size === 0 || liveFilterSet.has(id)
          : matchesVisualFilters(node, liveFilters, liveSearchQuery, activeFilterSet);

      if (isVisible) {
        visibleTargetIds.push(id);
      } else {
        hiddenTargetIds.push(id);
      }
    }

    // If a freshly created memory hasn't arrived in `graph.nodes` yet, wait for one reload before clearing
    if (
      visibleTargetIds.length === 0 &&
      hiddenTargetIds.length === 0 &&
      focusRequest.retryOnNextGraphLoad
    ) {
      const deferred = deferredFocusRef.current;
      if (!deferred || deferred.nonce !== focusRequest.nonce) {
        deferredFocusRef.current = { nonce: focusRequest.nonce, initialNodes: nodes };
        return;
      }
      if (deferred.initialNodes === nodes) {
        return;
      }
    }

    deferredFocusRef.current = null;
    lastHandledFocusNonceRef.current = focusRequest.nonce;
    useMemoryStore.getState().clearFocusRequest();

    // Hidden by active filters / solo / subset filter (safety net for delayed mounts & layout state)
    if (hiddenTargetIds.length > 0 && !focusRequest.clearFiltersIfHidden) {
      pushHiddenByFilterToast(focusRequest.nodeIds, hiddenTargetIds.length, {
        mode: focusRequest.mode,
        moveCamera: focusRequest.moveCamera,
        durationMs: focusRequest.durationMs,
        colorHex: focusRequest.colorHex,
        title: focusRequest.titleOverride,
        select: focusRequest.selectOnResolve,
      });
    }

    if (visibleTargetIds.length === 0) return;

    if (
      focusRequest.selectOnResolve &&
      visibleTargetIds.length === 1 &&
      hiddenTargetIds.length === 0
    ) {
      useMemoryStore.getState().setSelectedNodeId(visibleTargetIds[0]!);
    }

    // Use destination layout coordinates during mid-flight sand/fade/arrival transitions, otherwise live positions
    const transitionActive = transitionRef.current.mode !== "none";
    const arrivals = arrivalsRef.current;
    const points: Vec3[] = [];
    const spotIndices = new Set<number>();

    for (const id of visibleTargetIds) {
      const idx = indexMap.get(id);
      if (idx === undefined) continue;
      spotIndices.add(idx);

      if (transitionActive || isNodeArrivalInFlight(arrivals, idx)) {
        const slot = targetBaseline?.idToSlot.get(id);
        if (targetBaseline && slot !== undefined) {
          const s3 = slot * 3;
          points.push([
            targetBaseline.positions[s3] ?? 0,
            targetBaseline.positions[s3 + 1] ?? 0,
            targetBaseline.positions[s3 + 2] ?? 0,
          ]);
          continue;
        }
      }
      const i3 = idx * 3;
      points.push([
        livePositions[i3] ?? 0,
        livePositions[i3 + 1] ?? 0,
        livePositions[i3 + 2] ?? 0,
      ]);
    }

    if (points.length === 0) return;

    // 1. Eased camera framing (~0.9 s normal, ~0.45 s reduced motion; never instant)
    if (focusRequest.moveCamera) {
      const currentTarget = controlsRef.current
        ? controlsRef.current.target
        : new THREE.Vector3(0, 0, 0);
      const currentFov =
        camera instanceof THREE.PerspectiveCamera ? camera.fov : manifestCameraRef.current.fov;
      const wrapperRect = (
        canvasWrapperRef.current ?? gl.domElement.parentElement
      )?.getBoundingClientRect();
      const liveSize = getThree().size;
      const canvasWidth =
        wrapperRect && wrapperRect.width > 0 ? wrapperRect.width : liveSize.width;
      const canvasHeight =
        wrapperRect && wrapperRect.height > 0 ? wrapperRect.height : liveSize.height;
      const insets = viewportInsetsRef.current;

      const framing = computeNodeFocusCameraFraming({
        points,
        cameraPosition: [camera.position.x, camera.position.y, camera.position.z],
        cameraTarget: [currentTarget.x, currentTarget.y, currentTarget.z],
        fovDeg: currentFov,
        canvasWidth,
        canvasHeight,
        topInset: insets.top,
        bottomInset: insets.bottom,
        isProjectIslands: isProjectIslandsRef.current,
      });

      const durationSec = prefersReducedMotionRef.current
        ? CAMERA_FOCUS_REDUCED_DURATION_SEC
        : CAMERA_FOCUS_DURATION_SEC;

      startCameraAnimation(
        framing.position,
        framing.target,
        currentFov,
        durationSec,
        "inOut",
        true,
      );
    }

    // 2. Spotlight: pulsing ring/halo + floating short-title label(s) + ~25% dim for ~4 s then ease back
    const accentHex = resolveSpotlightAccentHex(manifestRef.current, focusRequest.colorHex);
    const labels: SpotlightLabelDescriptor[] = [];
    const isGroupSummary = visibleTargetIds.length > MAX_INDIVIDUAL_SPOTLIGHT_LABELS;

    let groupCentroid: Vec3 | null = null;
    if (isGroupSummary) {
      let sumX = 0;
      let sumY = 0;
      let sumZ = 0;
      for (let i = 0; i < points.length; i += 1) {
        const pt = points[i]!;
        sumX += pt[0];
        sumY += pt[1];
        sumZ += pt[2];
      }
      groupCentroid = [sumX / points.length, sumY / points.length, sumZ / points.length];

      const formattedCount = formatCount(visibleTargetIds.length, languageRef.current);
      let subtitle: string | undefined;
      if (focusRequest.titleOverride && focusRequest.titleOverride.trim().length > 0) {
        subtitle = extractShortNodeTitle(focusRequest.titleOverride, 38);
      } else {
        const firstId = visibleTargetIds[0];
        const firstIdx = firstId ? indexMap.get(firstId) : undefined;
        const firstNode = firstIdx !== undefined ? nodes[firstIdx] : undefined;
        subtitle = firstNode ? extractShortNodeTitle(firstNode.preview, 34) : undefined;
      }

      labels.push({
        id: `spotlight-group-${focusRequest.nonce}`,
        nodeId: null,
        title: tRef.current("focus.groupLabel", { count: formattedCount }),
        subtitle,
        accentHex,
      });
    } else {
      for (const id of visibleTargetIds) {
        const idx = indexMap.get(id);
        const node = idx !== undefined ? nodes[idx] : undefined;
        const rawTitle =
          visibleTargetIds.length === 1 && focusRequest.titleOverride
            ? focusRequest.titleOverride
            : (node?.preview ?? id.slice(0, 8));
        labels.push({
          id: `spotlight-${focusRequest.nonce}-${id}`,
          nodeId: id,
          title: extractShortNodeTitle(rawTitle),
          accentHex,
        });
      }
    }

    spotlightRef.current = {
      active: true,
      startedAt: performance.now(),
      holdSec: Math.max(0.8, focusRequest.durationMs / 1000),
      nodeIds: visibleTargetIds,
      nodeIndices: spotIndices,
      accentHex,
      labels,
      isGroupSummary,
      groupCentroid,
    };
    spotlightMembershipChangedRef.current = true;
    onSpotlightLabelsChangeRef.current?.(labels);
    wakeRenderLoop(true);
  }, [camera, canvasWrapperRef, focusRequest, getThree, gl, graph.nodes, startCameraAnimation, wakeRenderLoop]);

  // Keep latest callbacks in refs for zero-rebind DOM pointer listeners
  const onHoverRef = useRef(onHoverNode);
  onHoverRef.current = onHoverNode;
  const onSelectRef = useRef(onSelectNode);
  onSelectRef.current = onSelectNode;
  const lastHoveredIdxRef = useRef(-1);

  // Spatial-index DOM picking (works identically for points and volumetric InstancedMesh)
  useEffect(() => {
    const dom = gl.domElement;
    const raycaster = new THREE.Raycaster();
    const ndc = new THREE.Vector2();
    let pointerDownPos: { x: number; y: number } | null = null;
    let lastMoveTs = 0;

    const pickAtEvent = (e: PointerEvent | MouseEvent): GraphNode | null => {
      const rect = dom.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return null;

      if (spatialDirtyRef.current) {
        spatialGridRef.current.rebuild(
          buffers.positions,
          buffers.sizes,
          latestNodesRef.current.length,
        );
        spatialDirtyRef.current = false;
      }

      ndc.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      ndc.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(ndc, camera);

      const fovRad =
        camera instanceof THREE.PerspectiveCamera
          ? THREE.MathUtils.degToRad(camera.fov)
          : THREE.MathUtils.degToRad(55);

      const hitIdx = spatialGridRef.current.pickRay(
        raycaster.ray,
        buffers.positions,
        buffers.sizes,
        fovRad,
        rect.height,
      );
      if (hitIdx < 0) return null;
      return latestNodesRef.current[hitIdx] ?? null;
    };

    const handlePointerMove = (e: PointerEvent) => {
      if (e.buttons !== 0) return;
      const now = performance.now();
      if (now - lastMoveTs < 28) return;
      lastMoveTs = now;

      const node = pickAtEvent(e);
      const nextIdx = node ? (nodeIndexMap.get(node.id) ?? -1) : -1;
      if (nextIdx !== lastHoveredIdxRef.current) {
        lastHoveredIdxRef.current = nextIdx;
        dom.style.cursor = node ? "pointer" : "grab";
        onHoverRef.current(node);
      }
    };

    const handlePointerDown = (e: PointerEvent) => {
      if (e.button !== 0) return;
      pointerDownPos = { x: e.clientX, y: e.clientY };
    };

    const handlePointerUp = (e: PointerEvent) => {
      if (e.button !== 0 || !pointerDownPos) return;
      const dist = Math.hypot(e.clientX - pointerDownPos.x, e.clientY - pointerDownPos.y);
      pointerDownPos = null;
      if (dist > 5) return;

      const node = pickAtEvent(e);
      onSelectRef.current(node, e.shiftKey || e.ctrlKey || e.metaKey);
    };

    const handlePointerLeave = () => {
      if (lastHoveredIdxRef.current !== -1) {
        lastHoveredIdxRef.current = -1;
        onHoverRef.current(null);
      }
    };

    dom.addEventListener("pointermove", handlePointerMove);
    dom.addEventListener("pointerdown", handlePointerDown);
    dom.addEventListener("pointerup", handlePointerUp);
    dom.addEventListener("pointerleave", handlePointerLeave);
    return () => {
      dom.removeEventListener("pointermove", handlePointerMove);
      dom.removeEventListener("pointerdown", handlePointerDown);
      dom.removeEventListener("pointerup", handlePointerUp);
      dom.removeEventListener("pointerleave", handlePointerLeave);
      dom.style.cursor = "";
    };
  }, [buffers, camera, gl.domElement, nodeIndexMap]);

  // ---------------------------------------------------------------------------
  // 5. Real memory edges & structural layout edges (reusable growable GPU buffer pools; zero rebuild on hover/filter)
  // ---------------------------------------------------------------------------
  const semanticEdgePoolRef = useRef<EdgeBufferPool | null>(null);
  const structuralEdgePoolRef = useRef<EdgeBufferPool | null>(null);

  useEffect(() => {
    return () => {
      semanticEdgePoolRef.current?.bundle.geometry.dispose();
      semanticEdgePoolRef.current = null;
      structuralEdgePoolRef.current?.bundle.geometry.dispose();
      structuralEdgePoolRef.current = null;
    };
  }, []);

  const semanticEdgeBundle = useMemo<EdgeArrivalBundle | null>(() => {
    const focusId = hoveredNodeId ?? selectedNodeId;
    if (!showConnections && !focusId) {
      releaseOversizedEdgePool(semanticEdgePoolRef);
      return null;
    }

    const useLivePositions = transitionRef.current.initialized;
    const baseline = baselineLayoutRef.current;
    const basePos = baseline?.positions ?? null;
    const baseIdToSlot = baseline?.idToSlot ?? null;

    // Pass 1: count matching edges with zero intermediate JS array allocations
    let edgeCount = 0;
    for (let i = 0; i < graph.edges.length; i += 1) {
      const edge = graph.edges[i];
      if (!edge) continue;
      if (
        visibleNodeIds !== null &&
        (!visibleNodeIds.has(edge.source_id) || !visibleNodeIds.has(edge.target_id))
      ) {
        continue;
      }

      const touchesFocus =
        focusId !== null && (edge.source_id === focusId || edge.target_id === focusId);

      if (!showConnections && !touchesFocus) {
        continue;
      }

      if (isProjectIslands && !showConnections) {
        const srcProj = nodeById.get(edge.source_id)?.project_id ?? null;
        const dstProj = nodeById.get(edge.target_id)?.project_id ?? null;
        if (srcProj !== dstProj && !touchesFocus) {
          continue;
        }
      }

      if (!nodeIndexMap.has(edge.source_id) || !nodeIndexMap.has(edge.target_id)) continue;
      if (!useLivePositions) {
        if (!basePos || !baseIdToSlot) continue;
        if (!baseIdToSlot.has(edge.source_id) || !baseIdToSlot.has(edge.target_id)) continue;
      }
      edgeCount += 1;
    }

    if (edgeCount === 0) {
      releaseOversizedEdgePool(semanticEdgePoolRef);
      return null;
    }

    const pool = ensureEdgeBufferPool(
      semanticEdgePoolRef,
      edgeCount,
      edgeShaderConfig.isCustom,
      false,
      manifest.palette.edge,
    );
    const bundle = pool.bundle;
    const { posArray, posAttr, alphaArray, alphaAttr, colorArray, colorAttr, baseColor, pairs } =
      bundle;

    // Pass 2: write directly into GPU typed arrays
    let e = 0;
    for (let i = 0; i < graph.edges.length; i += 1) {
      const edge = graph.edges[i];
      if (!edge) continue;
      if (
        visibleNodeIds !== null &&
        (!visibleNodeIds.has(edge.source_id) || !visibleNodeIds.has(edge.target_id))
      ) {
        continue;
      }

      const touchesFocus =
        focusId !== null && (edge.source_id === focusId || edge.target_id === focusId);

      if (!showConnections && !touchesFocus) {
        continue;
      }

      if (isProjectIslands && !showConnections) {
        const srcProj = nodeById.get(edge.source_id)?.project_id ?? null;
        const dstProj = nodeById.get(edge.target_id)?.project_id ?? null;
        if (srcProj !== dstProj && !touchesFocus) {
          continue;
        }
      }

      const srcIdx = nodeIndexMap.get(edge.source_id);
      const dstIdx = nodeIndexMap.get(edge.target_id);
      if (srcIdx === undefined || dstIdx === undefined) continue;

      const e2 = e * 2;
      const e6 = e * 6;
      if (useLivePositions) {
        const s3 = srcIdx * 3;
        const d3 = dstIdx * 3;
        posArray[e6] = buffers.positions[s3] ?? 0;
        posArray[e6 + 1] = buffers.positions[s3 + 1] ?? 0;
        posArray[e6 + 2] = buffers.positions[s3 + 2] ?? 0;
        posArray[e6 + 3] = buffers.positions[d3] ?? 0;
        posArray[e6 + 4] = buffers.positions[d3 + 1] ?? 0;
        posArray[e6 + 5] = buffers.positions[d3 + 2] ?? 0;
      } else {
        if (!basePos || !baseIdToSlot) continue;
        const srcSlot = baseIdToSlot.get(edge.source_id);
        const dstSlot = baseIdToSlot.get(edge.target_id);
        if (srcSlot === undefined || dstSlot === undefined) continue;
        const s3 = srcSlot * 3;
        const d3 = dstSlot * 3;
        posArray[e6] = basePos[s3] ?? 0;
        posArray[e6 + 1] = basePos[s3 + 1] ?? 0;
        posArray[e6 + 2] = basePos[s3 + 2] ?? 0;
        posArray[e6 + 3] = basePos[d3] ?? 0;
        posArray[e6 + 4] = basePos[d3 + 1] ?? 0;
        posArray[e6 + 5] = basePos[d3 + 2] ?? 0;
      }

      pairs[e2] = srcIdx;
      pairs[e2 + 1] = dstIdx;
      alphaArray[e2] = 1;
      alphaArray[e2 + 1] = 1;
      if (colorArray) {
        colorArray[e6] = baseColor.r;
        colorArray[e6 + 1] = baseColor.g;
        colorArray[e6 + 2] = baseColor.b;
        colorArray[e6 + 3] = baseColor.r;
        colorArray[e6 + 4] = baseColor.g;
        colorArray[e6 + 5] = baseColor.b;
      }
      e += 1;
    }

    bundle.edgeCount = e;
    bundle.hasDimmedEdges = false;
    bundle.geometry.setDrawRange(0, e * 2);

    posAttr.clearUpdateRanges();
    posAttr.addUpdateRange(0, e * 6);
    posAttr.needsUpdate = true;

    alphaAttr.clearUpdateRanges();
    alphaAttr.addUpdateRange(0, e * 2);
    alphaAttr.needsUpdate = true;

    if (colorAttr) {
      colorAttr.clearUpdateRanges();
      colorAttr.addUpdateRange(0, e * 6);
      colorAttr.needsUpdate = true;
    }

    syncEdgeArrivalAlphas(bundle, arrivalsRef.current, buffers.positions, bgColorRef.current);
    return bundle;
  }, [
    buffers.positions,
    edgeShaderConfig.isCustom,
    graph.edges,
    hoveredNodeId,
    isProjectIslands,
    layoutCommitEpoch,
    layoutPlan,
    manifest.palette.edge,
    nodeById,
    nodeIndexMap,
    selectedNodeId,
    showConnections,
    visibleNodeIds,
  ]);

  const semanticEdgeGeometry = semanticEdgeBundle?.geometry ?? null;
  const semanticEdgeBaseOpacity = showConnections ? 0.45 : 0.72;

  const semanticEdgeMaterial = useMemo<THREE.Material>(() => {
    if (edgeShaderConfig.isCustom) {
      return createEdgeShaderMaterial(semanticEdgeBaseOpacity, {
        vertex: edgeShaderConfig.vertex,
        fragment: edgeShaderConfig.fragment,
      });
    }
    return createBuiltInEdgeMaterial(manifest.palette.edge, semanticEdgeBaseOpacity);
  }, [
    edgeShaderConfig.fragment,
    edgeShaderConfig.isCustom,
    edgeShaderConfig.vertex,
    manifest.palette.edge,
    semanticEdgeBaseOpacity,
  ]);

  useEffect(() => {
    appliedSemanticFadeRef.current = -1;
    wakeRenderLoop();
  }, [semanticEdgeBundle, semanticEdgeMaterial, wakeRenderLoop]);

  useEffect(() => {
    return () => {
      semanticEdgeMaterial.dispose();
    };
  }, [semanticEdgeMaterial]);

  // Structural layout edges (e.g. knowledge_tree hierarchy branches), rendered only when connections are shown
  const structuralEdgeBundle = useMemo<EdgeArrivalBundle | null>(() => {
    if (!showConnections || visibleNodeCount === 0) {
      releaseOversizedEdgePool(structuralEdgePoolRef);
      return null;
    }
    const rawPairs = activeStructuralEdges;
    if (!rawPairs || rawPairs.length === 0) {
      releaseOversizedEdgePool(structuralEdgePoolRef);
      return null;
    }

    const baseline = baselineLayoutRef.current;
    const basePos = baseline?.positions ?? null;
    const baseIdToSlot = baseline?.idToSlot ?? null;

    const anchorPos = new Map<string, [number, number, number]>();
    for (const anchor of activeVirtualAnchors ?? []) {
      anchorPos.set(anchor.id, anchor.position);
    }

    // Pass 1: count matching structural edges
    let edgeCount = 0;
    for (let i = 0; i < rawPairs.length; i += 1) {
      const pair = rawPairs[i];
      if (!pair) continue;
      const [src, dst] = pair;
      const srcAnchor = anchorPos.get(src);
      const dstAnchor = anchorPos.get(dst);
      if (!srcAnchor && visibleNodeIds !== null && !visibleNodeIds.has(src)) continue;
      if (!dstAnchor && visibleNodeIds !== null && !visibleNodeIds.has(dst)) continue;
      if (!srcAnchor && (!basePos || !baseIdToSlot?.has(src))) continue;
      if (!dstAnchor && (!basePos || !baseIdToSlot?.has(dst))) continue;
      edgeCount += 1;
    }

    if (edgeCount === 0) {
      releaseOversizedEdgePool(structuralEdgePoolRef);
      return null;
    }

    const pool = ensureEdgeBufferPool(
      structuralEdgePoolRef,
      edgeCount,
      edgeShaderConfig.isCustom,
      true,
      "#2b3a55",
    );
    const bundle = pool.bundle;
    const {
      posArray,
      posAttr,
      basePositions,
      alphaArray,
      alphaAttr,
      colorArray,
      colorAttr,
      baseColor,
      pairs: poolPairs,
    } = bundle;

    // Pass 2: write directly into GPU typed arrays
    let e = 0;
    for (let i = 0; i < rawPairs.length; i += 1) {
      const pair = rawPairs[i];
      if (!pair) continue;
      const [src, dst] = pair;
      const srcAnchor = anchorPos.get(src);
      const dstAnchor = anchorPos.get(dst);
      if (!srcAnchor && visibleNodeIds !== null && !visibleNodeIds.has(src)) continue;
      if (!dstAnchor && visibleNodeIds !== null && !visibleNodeIds.has(dst)) continue;

      let x0 = 0;
      let y0 = 0;
      let z0 = 0;
      if (srcAnchor) {
        x0 = srcAnchor[0];
        y0 = srcAnchor[1];
        z0 = srcAnchor[2];
      } else {
        const slot = baseIdToSlot?.get(src);
        if (!basePos || slot === undefined) continue;
        const s3 = slot * 3;
        x0 = basePos[s3] ?? 0;
        y0 = basePos[s3 + 1] ?? 0;
        z0 = basePos[s3 + 2] ?? 0;
      }

      let x1 = 0;
      let y1 = 0;
      let z1 = 0;
      if (dstAnchor) {
        x1 = dstAnchor[0];
        y1 = dstAnchor[1];
        z1 = dstAnchor[2];
      } else {
        const slot = baseIdToSlot?.get(dst);
        if (!basePos || slot === undefined) continue;
        const d3 = slot * 3;
        x1 = basePos[d3] ?? 0;
        y1 = basePos[d3 + 1] ?? 0;
        z1 = basePos[d3 + 2] ?? 0;
      }

      const e2 = e * 2;
      const e6 = e * 6;
      poolPairs[e2] = srcAnchor ? -1 : (nodeIndexMap.get(src) ?? -1);
      poolPairs[e2 + 1] = dstAnchor ? -1 : (nodeIndexMap.get(dst) ?? -1);
      posArray[e6] = x0;
      posArray[e6 + 1] = y0;
      posArray[e6 + 2] = z0;
      posArray[e6 + 3] = x1;
      posArray[e6 + 4] = y1;
      posArray[e6 + 5] = z1;
      if (basePositions) {
        basePositions[e6] = x0;
        basePositions[e6 + 1] = y0;
        basePositions[e6 + 2] = z0;
        basePositions[e6 + 3] = x1;
        basePositions[e6 + 4] = y1;
        basePositions[e6 + 5] = z1;
      }
      alphaArray[e2] = 1;
      alphaArray[e2 + 1] = 1;
      if (colorArray) {
        colorArray[e6] = baseColor.r;
        colorArray[e6 + 1] = baseColor.g;
        colorArray[e6 + 2] = baseColor.b;
        colorArray[e6 + 3] = baseColor.r;
        colorArray[e6 + 4] = baseColor.g;
        colorArray[e6 + 5] = baseColor.b;
      }
      e += 1;
    }

    bundle.edgeCount = e;
    bundle.hasDimmedEdges = false;
    bundle.geometry.setDrawRange(0, e * 2);

    posAttr.clearUpdateRanges();
    posAttr.addUpdateRange(0, e * 6);
    posAttr.needsUpdate = true;

    alphaAttr.clearUpdateRanges();
    alphaAttr.addUpdateRange(0, e * 2);
    alphaAttr.needsUpdate = true;

    if (colorAttr) {
      colorAttr.clearUpdateRanges();
      colorAttr.addUpdateRange(0, e * 6);
      colorAttr.needsUpdate = true;
    }

    syncEdgeArrivalAlphas(bundle, arrivalsRef.current, buffers.positions, bgColorRef.current);
    return bundle;
  }, [
    activeStructuralEdges,
    activeVirtualAnchors,
    buffers.positions,
    edgeShaderConfig.isCustom,
    layoutCommitEpoch,
    layoutPlan,
    nodeIndexMap,
    showConnections,
    visibleNodeCount,
    visibleNodeIds,
  ]);

  const structuralEdgeGeometry = structuralEdgeBundle?.geometry ?? null;

  // Synchronize per-edge arrival alpha right after commit so edges to newly added nodes never flash before arrival
  useEffect(() => {
    syncEdgeArrivalAlphas(
      semanticEdgeBundle,
      arrivalsRef.current,
      buffers.positions,
      bgColorRef.current,
    );
    syncEdgeArrivalAlphas(
      structuralEdgeBundle,
      arrivalsRef.current,
      buffers.positions,
      bgColorRef.current,
    );
    wakeRenderLoop();
  }, [
    buffers.positions,
    graph.nodes,
    layoutCommitEpoch,
    layoutPlan,
    semanticEdgeBundle,
    structuralEdgeBundle,
    wakeRenderLoop,
  ]);

  const structuralEdgeMaterial = useMemo<THREE.Material>(() => {
    if (edgeShaderConfig.isCustom) {
      return createEdgeShaderMaterial(STRUCTURAL_EDGE_BASE_OPACITY, {
        vertex: edgeShaderConfig.vertex,
        fragment: edgeShaderConfig.fragment,
      });
    }
    return createBuiltInEdgeMaterial("#2b3a55", STRUCTURAL_EDGE_BASE_OPACITY);
  }, [edgeShaderConfig.fragment, edgeShaderConfig.isCustom, edgeShaderConfig.vertex]);

  useEffect(() => {
    return () => {
      structuralEdgeMaterial.dispose();
    };
  }, [structuralEdgeMaterial]);

  // Faint backdrop material for `custom_mesh` layout (`palette.edge` at 15% opacity)
  const customMeshBackdropMaterial = useMemo(() => {
    if (!activeCustomMeshData) return null;
    return new THREE.MeshBasicMaterial({
      color: manifest.palette.edge,
      transparent: true,
      opacity: 0.15,
      wireframe: true,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
  }, [activeCustomMeshData, manifest.palette.edge]);

  useEffect(() => {
    return () => {
      customMeshBackdropMaterial?.dispose();
    };
  }, [customMeshBackdropMaterial]);

  // Flat island slabs and floating project labels (`project_islands` layout)
  // Key slabs only by geometry-affecting fields (center, radius, color) so count-only deltas never rebuild slabs.
  const islandSlabsSignature = useMemo(() => {
    if (!isProjectIslands || activeProjectContainers.length === 0) return "";
    return activeProjectContainers
      .map((c) => `${c.id}:${c.center[0]}:${c.center[1]}:${c.center[2]}:${c.radius}:${c.color}`)
      .join("|");
  }, [activeProjectContainers, isProjectIslands]);

  const islandSlabsGeometry = useMemo(
    () =>
      isProjectIslands && islandSlabsSignature.length > 0
        ? buildIslandSlabsGeometry(activeProjectContainers)
        : null,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [isProjectIslands, islandSlabsSignature],
  );

  const islandSlabsMaterial = useMemo(
    () =>
      new THREE.MeshBasicMaterial({
        vertexColors: true,
        transparent: true,
        opacity: ISLAND_SLABS_BASE_OPACITY,
        side: THREE.DoubleSide,
        depthWrite: false,
      }),
    [],
  );

  useEffect(() => {
    return () => {
      islandSlabsGeometry?.dispose();
    };
  }, [islandSlabsGeometry]);

  useEffect(() => {
    return () => {
      islandSlabsMaterial.dispose();
    };
  }, [islandSlabsMaterial]);

  const islandLabels = useMemo(() => {
    if (!isProjectIslands) return [];
    return activeProjectContainers.map((container) => {
      const displayName =
        container.projectId === null ? t("brain.globalScope") : container.label;
      const countText = t("brain.nodesCount", { count: container.vectorCount });
      return createIslandLabelSprite(container, displayName, countText);
    });
  }, [activeProjectContainers, i18n.resolvedLanguage, isProjectIslands, t]);

  useEffect(() => {
    appliedChromeOpacityRef.current = -1;
    wakeRenderLoop();
    return () => {
      for (const lbl of islandLabels) {
        disposeIslandLabelSprite(lbl);
      }
    };
  }, [islandLabels, wakeRenderLoop]);

  useEffect(() => {
    const t = transitionRef.current;
    const initialChromeOpacity =
      t.mode === "sand" && t.maxEndTimeSec > 0 && !t.skipChromeFade
        ? smoothstep(0.38, 0.9, Math.min(1, t.elapsedSec / t.maxEndTimeSec))
        : t.mode === "fade"
          ? t.fadeOpacity
          : 1.0;
    setMaterialOpacity(structuralEdgeMaterial, STRUCTURAL_EDGE_BASE_OPACITY * initialChromeOpacity);
    if (customMeshBackdropMaterial) {
      customMeshBackdropMaterial.opacity =
        CUSTOM_MESH_BACKDROP_BASE_OPACITY * initialChromeOpacity;
    }
    islandSlabsMaterial.opacity = ISLAND_SLABS_BASE_OPACITY * initialChromeOpacity;
    for (const lbl of islandLabels) {
      lbl.material.opacity = initialChromeOpacity;
    }
    appliedChromeOpacityRef.current = initialChromeOpacity;
  }, [
    customMeshBackdropMaterial,
    islandLabels,
    islandSlabsMaterial,
    layoutCommitEpoch,
    layoutPlan,
    structuralEdgeMaterial,
  ]);

  // ---------------------------------------------------------------------------
  // 6. Frame-time watchdog (avg > 100 ms sustained for 3 s while custom shaders active)
  // ---------------------------------------------------------------------------
  const hasActiveCustomShaders =
    shadersAllowed &&
    ((!useVolumetricMesh && nodeShaderBundle.isCustom) ||
      (edgeShaderConfig.isCustom &&
        (Boolean(semanticEdgeGeometry) || Boolean(structuralEdgeGeometry))) ||
      Boolean(backgroundBundle.material));

  const hasActiveCustomShadersRef = useRef(hasActiveCustomShaders);
  hasActiveCustomShadersRef.current = hasActiveCustomShaders;

  // Fixed-size ring buffer (zero per-frame allocations)
  const watchdogRef = useRef<{
    lastTs: number | null;
    tsRing: Float64Array;
    dtRing: Float32Array;
    head: number;
    count: number;
    slowSince: number | null;
    tripped: boolean;
  }>({
    lastTs: null,
    tsRing: new Float64Array(WATCHDOG_RING_SIZE),
    dtRing: new Float32Array(WATCHDOG_RING_SIZE),
    head: 0,
    count: 0,
    slowSince: null,
    tripped: false,
  });

  useEffect(() => {
    watchdogRef.current.lastTs = null;
    watchdogRef.current.head = 0;
    watchdogRef.current.count = 0;
    watchdogRef.current.slowSince = null;
    watchdogRef.current.tripped = shadersDisabledForSession;
    wakeRenderLoop();
  }, [hasActiveCustomShaders, manifest.id, shadersDisabledForSession, wakeRenderLoop]);

  useEffect(() => {
    watchdogRef.current.lastTs = null;
    watchdogRef.current.head = 0;
    watchdogRef.current.count = 0;
    watchdogRef.current.slowSince = null;
    if (!sceneVisible) {
      orbitInteractingRef.current = false;
    }
  }, [sceneVisible]);

  useEffect(() => {
    if (typeof document === "undefined") return;
    const handleVisibility = () => {
      watchdogRef.current.lastTs = null;
      watchdogRef.current.head = 0;
      watchdogRef.current.count = 0;
      watchdogRef.current.slowSince = null;
    };
    document.addEventListener("visibilitychange", handleVisibility);
    return () => {
      document.removeEventListener("visibilitychange", handleVisibility);
    };
  }, []);

  // Reusable scratch objects for zero-allocation pulse, frustum, & off-screen frame updates
  const pulseColorScratchRef = useRef(new THREE.Color());
  const scratchWorldPosRef = useRef(new THREE.Vector3());
  const scratchViewPosRef = useRef(new THREE.Vector3());
  const scratchProjPosRef = useRef(new THREE.Vector3());
  const frustumRef = useRef(new THREE.Frustum());
  const projScreenMatrixRef = useRef(new THREE.Matrix4());
  const lastFrustumMatrixRef = useRef(new Float32Array(16));
  const lastFrustumMatrixValidRef = useRef(false);
  const touchedVolumetricRef = useRef<number[]>([]);
  const projectedLabelsScratchRef = useRef<ProjectedSpotlightLabel[]>([]);
  const spareAiPulseSetRef = useRef<Set<number>>(new Set());
  const spareVisualPulseSetRef = useRef<Set<number>>(new Set());
  const onPulseVisibilityRef = useRef(onPulseVisibilityChange);
  onPulseVisibilityRef.current = onPulseVisibilityChange;
  const onNodesInViewRef = useRef(onNodesInViewChange);
  onNodesInViewRef.current = onNodesInViewChange;
  const lastVisibilityReportTsRef = useRef(0);
  const lastVisibilitySigRef = useRef("");
  const lastFrustumCheckTsRef = useRef(0);
  const lastNodesInViewRef = useRef<boolean | null>(null);

  // Predicate evaluated by FrameRateController to pause rendering when graph is settled & idle
  const isRenderLoopActiveRef = useRef<() => boolean>(() => true);
  isRenderLoopActiveRef.current = () => {
    const now = performance.now();
    if (orbitInteractingRef.current || now < orbitDampingUntilRef.current) return true;
    if (cameraAnimRef.current !== null) return true;
    if (transitionRef.current.mode !== "none") return true;
    if (arrivalsRef.current.byId.size > 0) return true;
    if (spotlightRef.current.active) return true;
    if (bgTransitionRef.current.active) return true;
    if (hasActiveCustomShadersRef.current) return true;
    if (
      useSynapticStore.getState().pulses.size > 0 ||
      activeVisualPulseIndicesRef.current.size > 0 ||
      activePulsedIndicesRef.current.size > 0
    ) {
      return true;
    }
    if (Math.abs(dimFactorRef.current - 1.0) > 0.002) return true;
    if (
      !prefersReducedMotionRef.current &&
      latestNodesRef.current.length > 0 &&
      ((!autoRotatePausedRef.current && !isIdleMotionPaused()) || ambientRotateProgressRef.current > 0.0005)
    ) {
      return true;
    }
    if (
      orbitBodiesRef.current.length > 0 &&
      !prefersReducedMotionRef.current &&
      customMotionRef.current !== "still" &&
      (orbitSpeedRef.current > 0.0005 || !isIdleMotionPaused())
    ) {
      return true;
    }
    return false;
  };

  useEffect(() => {
    return () => {
      onPulseVisibilityRef.current?.(null);
      onNodesInViewRef.current?.(true);
      onSpotlightLabelsChangeRef.current?.([]);
      onSpotlightLabelPositionsRef.current?.([]);
    };
  }, []);

  // Per-frame loop: watchdog, shader uniforms, layout lerp, camera focus, and synaptic pulses
  useFrame((rootState, rawDelta) => {
    if (!sceneVisibleRef.current || (typeof document !== "undefined" && document.hidden)) {
      return;
    }
    const delta = Math.max(0, Math.min(rawDelta, 0.1));
    const now = performance.now();
    const timeSec = rootState.clock.elapsedTime;
    const dpr = gl.getPixelRatio();
    const liveSize = rootState.size;

    // 0. Frame-time watchdog while custom shaders are active (zero-allocation ring buffer)
    const watchdog = watchdogRef.current;
    if (
      hasActiveCustomShaders &&
      !watchdog.tripped &&
      (typeof document === "undefined" || !document.hidden)
    ) {
      if (watchdog.lastTs !== null) {
        const dtMs = now - watchdog.lastTs;
        if (dtMs > 0 && dtMs < 5_000) {
          const writeIdx = (watchdog.head + watchdog.count) % WATCHDOG_RING_SIZE;
          watchdog.tsRing[writeIdx] = now;
          watchdog.dtRing[writeIdx] = dtMs;
          if (watchdog.count < WATCHDOG_RING_SIZE) {
            watchdog.count += 1;
          } else {
            watchdog.head = (watchdog.head + 1) % WATCHDOG_RING_SIZE;
          }
          const cutoff = now - WATCHDOG_WINDOW_MS;
          while (watchdog.count > 0 && (watchdog.tsRing[watchdog.head] ?? 0) < cutoff) {
            watchdog.head = (watchdog.head + 1) % WATCHDOG_RING_SIZE;
            watchdog.count -= 1;
          }
          let sum = 0;
          for (let k = 0; k < watchdog.count; k += 1) {
            sum += watchdog.dtRing[(watchdog.head + k) % WATCHDOG_RING_SIZE] ?? 0;
          }
          const avgMs = watchdog.count > 0 ? sum / watchdog.count : 0;
          if (avgMs > WATCHDOG_FRAME_MS_THRESHOLD) {
            if (watchdog.slowSince === null) {
              watchdog.slowSince = now;
            } else if (now - watchdog.slowSince >= WATCHDOG_SUSTAINED_MS) {
              watchdog.tripped = true;
              useThemeStore.getState().tripShaderWatchdog(manifest.id, Math.round(avgMs));
            }
          } else {
            watchdog.slowSince = null;
          }
        } else if (dtMs >= 5_000) {
          watchdog.head = 0;
          watchdog.count = 0;
          watchdog.slowSince = null;
        }
      }
      watchdog.lastTs = now;
    }

    // Sync point shader uniforms
    const uniforms = pointMaterial.uniforms;
    const pixelRatioUniform = uniforms.uPixelRatio;
    const scaleFactorUniform = uniforms.uScaleFactor;
    const timeUniform = uniforms.uTime;
    if (pixelRatioUniform) pixelRatioUniform.value = dpr;
    if (scaleFactorUniform) {
      const fovRad =
        camera instanceof THREE.PerspectiveCamera
          ? THREE.MathUtils.degToRad(camera.fov)
          : THREE.MathUtils.degToRad(55);
      scaleFactorUniform.value = liveSize.height / (2 * Math.tan(fovRad * 0.5));
    }
    if (timeUniform) timeUniform.value = timeSec;
    // Custom graphs shrink nodes to fit dense blocks: let them get finer on screen too, so a
    // thousand-node day reads as fine grain instead of merging into a slab when zoomed out.
    const minPointUniform = uniforms.uMinPointSize;
    if (minPointUniform) minPointUniform.value = customLayoutRef.current ? 1.25 : 3.0;

    // Sync custom edge shader uTime uniforms
    if (semanticEdgeMaterial instanceof THREE.ShaderMaterial && semanticEdgeMaterial.uniforms.uTime) {
      semanticEdgeMaterial.uniforms.uTime.value = timeSec;
    }
    if (
      structuralEdgeMaterial instanceof THREE.ShaderMaterial &&
      structuralEdgeMaterial.uniforms.uTime
    ) {
      structuralEdgeMaterial.uniforms.uTime.value = timeSec;
    }

    // Smooth ~300 ms WebGL background crossfade on theme change
    const bgTransition = bgTransitionRef.current;
    if (bgTransition.active) {
      bgTransition.elapsedSec = Math.min(BG_COLOR_CROSSFADE_SEC, bgTransition.elapsedSec + delta);
      const tBg = smoothstep(0, 1, bgTransition.elapsedSec / BG_COLOR_CROSSFADE_SEC);
      bgTransition.current.lerpColors(bgTransition.start, bgTransition.target, tBg);
      if (scene.background instanceof THREE.Color) {
        scene.background.copy(bgTransition.current);
      } else {
        scene.background = bgTransition.current;
      }
      if (bgTransition.elapsedSec >= BG_COLOR_CROSSFADE_SEC) {
        bgTransition.active = false;
      }
    }

    // Sync full-screen background quad uniforms
    const bgMat = backgroundBundle.material;
    if (bgMat) {
      if (bgMat.uniforms.uTime) bgMat.uniforms.uTime.value = timeSec;
      const resUniform = bgMat.uniforms.uResolution;
      if (resUniform && resUniform.value instanceof THREE.Vector2) {
        resUniform.value.set(Math.max(1, liveSize.width * dpr), Math.max(1, liveSize.height * dpr));
      }
    }

    // 1. Organic "sand" layout transition OR reduced-motion plain fade (GPU buffers only)
    const transition = transitionRef.current;
    let targetChromeOpacity = 1.0;
    let semanticPositionsDirty = false;

    if (transition.mode === "sand") {
      transition.elapsedSec += delta;
      const count = graph.nodes.length;
      const {
        positions,
        prevPositions,
        targetPositions,
        arcOffsets,
        nodeDelays,
        nodeDurations,
        posAttr,
      } = buffers;

      const finished = stepSandTransition(
        count,
        transition.elapsedSec,
        positions,
        prevPositions,
        targetPositions,
        arcOffsets,
        nodeDelays,
        nodeDurations,
      );
      if (count > 0) {
        posAttr.clearUpdateRanges();
        posAttr.addUpdateRange(0, count * 3);
      }
      posAttr.needsUpdate = true;

      if (instancedMesh) {
        for (let i = 0; i < count; i += 1) {
          writeVolumetricInstance(instancedMesh, i, false);
        }
        instancedMesh.instanceMatrix.needsUpdate = true;
      }

      semanticPositionsDirty = true;

      const overallProgress =
        transition.maxEndTimeSec > 0
          ? Math.min(1, transition.elapsedSec / transition.maxEndTimeSec)
          : 1;
      targetChromeOpacity =
        finished || transition.skipChromeFade ? 1.0 : smoothstep(0.38, 0.9, overallProgress);

      if (finished) {
        transition.mode = "none";
        transition.skipChromeFade = false;
        spatialDirtyRef.current = true;
        lastFrustumCheckTsRef.current = 0;
      }
    } else if (transition.mode === "fade") {
      transition.elapsedSec += delta;
      const halfSec = transition.fadeHalfSec;

      if (!transition.fadeSwapped && transition.elapsedSec >= halfSec) {
        const count = graph.nodes.length;
        const len3 = count * 3;
        const { positions, targetPositions, posAttr } = buffers;
        for (let i = 0; i < len3; i += 1) {
          positions[i] = targetPositions[i] ?? 0;
        }
        if (len3 > 0) {
          posAttr.clearUpdateRanges();
          posAttr.addUpdateRange(0, len3);
        }
        posAttr.needsUpdate = true;

        if (instancedMesh) {
          for (let i = 0; i < count; i += 1) {
            writeVolumetricInstance(instancedMesh, i, false);
          }
          instancedMesh.instanceMatrix.needsUpdate = true;
        }

        semanticPositionsDirty = true;
        transition.fadeSwapped = true;
        spatialDirtyRef.current = true;
        lastFrustumCheckTsRef.current = 0;
      }

      if (transition.elapsedSec < halfSec) {
        transition.fadeOpacity = Math.max(0, 1 - transition.elapsedSec / halfSec);
      } else if (transition.elapsedSec < halfSec * 2) {
        transition.fadeOpacity = Math.min(1, (transition.elapsedSec - halfSec) / halfSec);
      } else {
        transition.fadeOpacity = 1;
        transition.mode = "none";
        lastFrustumCheckTsRef.current = 0;
      }
      targetChromeOpacity = transition.fadeOpacity;
    }

    // 1a-ii. New-node arrival flight, trails, settle pulse & post-arrival edge fade-in
    const arrivals = arrivalsRef.current;
    const arrivalTouched = arrivalTouchedRef.current;
    const fallbackDepth = controlsRef.current
      ? Math.max(24, camera.position.distanceTo(controlsRef.current.target))
      : Math.max(24, camera.position.length());
    const arrivalResult = stepNodeArrivals({
      state: arrivals,
      deltaSec: delta,
      camera,
      fallbackDepth,
      viewportHeight: liveSize.height,
      isLightMode: isLightModeRef.current,
      positions: buffers.positions,
      colors: buffers.colors,
      sizes: buffers.sizes,
      resources: arrivalResources,
      outTouchedIndices: arrivalTouched,
    });

    if (arrivalResult.positionsChanged) {
      const count = graph.nodes.length;
      if (count > 0) {
        buffers.posAttr.clearUpdateRanges();
        buffers.posAttr.addUpdateRange(0, count * 3);
      }
      buffers.posAttr.needsUpdate = true;
      semanticPositionsDirty = true;
    }
    if (arrivalResult.anyLanded) {
      semanticPositionsDirty = true;
      spatialDirtyRef.current = true;
      lastFrustumCheckTsRef.current = 0;
    }
    if (arrivalResult.opacityChanged && arrivalTouched.length > 0) {
      const { meta, metaAttr, baseOpacities } = buffers;
      const currentActive = activePulsedIndicesRef.current;
      const currentSpotlit = spotlightRef.current.active ? spotlightRef.current.nodeIndices : null;
      const curDim = dimFactorRef.current;
      const curFade = transition.fadeOpacity;
      let minTouched = graph.nodes.length;
      let maxTouched = -1;
      for (let k = 0; k < arrivalTouched.length; k += 1) {
        const idx = arrivalTouched[k]!;
        if (idx < minTouched) minTouched = idx;
        if (idx > maxTouched) maxTouched = idx;
        const i4 = idx * 4;
        const baseOp = baseOpacities[idx] ?? 1.0;
        const focus = meta[i4 + 2] ?? 0;
        let op: number;
        if (currentActive.has(idx) || (currentSpotlit !== null && currentSpotlit.has(idx))) {
          op = 1.0;
        } else if (focus === 1 || (focus === 2 && currentSpotlit === null)) {
          op = Math.max(baseOp * curDim, 0.85);
        } else {
          op = baseOp * curDim;
        }
        meta[i4 + 3] = op * curFade * getNodeArrivalOpacity(arrivals, idx);
      }
      if (maxTouched >= minTouched) {
        // Never clear pending ranges here (see the focus update): this runs every frame while
        // memories arrive and would drop a full upload queued in the same frame.
        metaAttr.addUpdateRange(minTouched * 4, (maxTouched - minTouched + 1) * 4);
      }
      metaAttr.needsUpdate = true;
    }
    if (instancedMesh && arrivalTouched.length > 0) {
      for (let k = 0; k < arrivalTouched.length; k += 1) {
        writeVolumetricInstance(instancedMesh, arrivalTouched[k]!, arrivalResult.opacityChanged);
      }
      instancedMesh.instanceMatrix.needsUpdate = true;
      if (arrivalResult.opacityChanged && instancedMesh.instanceColor) {
        instancedMesh.instanceColor.needsUpdate = true;
      }
    }
    if (semanticPositionsDirty) {
      syncSemanticEdgesFromPositions(semanticEdgeBundle, buffers.positions);
    }
    syncEdgeArrivalAlphas(semanticEdgeBundle, arrivals, buffers.positions, bgColorRef.current);
    syncEdgeArrivalAlphas(structuralEdgeBundle, arrivals, buffers.positions, bgColorRef.current);

    // 0b. Evaluate active focus spotlight envelope (smooth ease-in -> ~4 s hold -> ease-out)
    const spot = spotlightRef.current;
    let spotlightDimWeight = 0;
    let spotlightHaloOpacity = 0;
    let spotlightLabelOpacity = 0;
    if (spot.active) {
      const elapsedSec = Math.max(0, (now - spot.startedAt) * 0.001);
      const env = computeSpotlightEnvelope(elapsedSec, spot.holdSec);
      if (!env.active) {
        spot.active = false;
        spot.nodeIndices.clear();
        spot.nodeIds = [];
        spot.labels = [];
        spot.groupCentroid = null;
        spotlightRingMesh.visible = false;
        spotlightRingMesh.count = 0;
        spotlightMembershipChangedRef.current = true;
        onSpotlightLabelsChangeRef.current?.([]);
        onSpotlightLabelPositionsRef.current?.([]);
      } else {
        spotlightDimWeight = env.dimWeight;
        spotlightHaloOpacity = env.haloOpacity;
        spotlightLabelOpacity = env.labelOpacity;
      }
    }

    // Apply layout chrome opacity (structural edges, custom mesh backdrop, islands) with gentle spotlight dim
    const effectiveChromeOpacity = targetChromeOpacity * (1 - 0.62 * spotlightDimWeight);
    if (Math.abs(effectiveChromeOpacity - appliedChromeOpacityRef.current) > 0.002) {
      setMaterialOpacity(
        structuralEdgeMaterial,
        STRUCTURAL_EDGE_BASE_OPACITY * effectiveChromeOpacity,
      );
      if (customMeshBackdropMaterial) {
        customMeshBackdropMaterial.opacity =
          CUSTOM_MESH_BACKDROP_BASE_OPACITY * effectiveChromeOpacity;
      }
      islandSlabsMaterial.opacity = ISLAND_SLABS_BASE_OPACITY * effectiveChromeOpacity;
      for (const lbl of islandLabels) {
        lbl.material.opacity = effectiveChromeOpacity;
      }
      appliedChromeOpacityRef.current = effectiveChromeOpacity;
    }

    // Apply reduced-motion fade + gentle spotlight dim to semantic edges
    const semanticFade = transition.fadeOpacity * (1 - 0.58 * spotlightDimWeight);
    if (Math.abs(semanticFade - appliedSemanticFadeRef.current) > 0.002) {
      setMaterialOpacity(semanticEdgeMaterial, semanticEdgeBaseOpacity * semanticFade);
      appliedSemanticFadeRef.current = semanticFade;
    }

    // 1a. Solar system: planets revolve around the sun after the morph has settled. The GPU
    // rotates them (aOrbit × uOrbitTime): no per-frame position upload, constant memory.
    const orbitBodies = orbitBodiesRef.current;
    const orbitUniforms = pointMaterial.uniforms;
    if (
      orbitBodies.length > 0 &&
      transition.mode === "none" &&
      !prefersReducedMotionRef.current &&
      customMotionRef.current !== "still"
    ) {
      const clock = orbitClockRef.current;
      const speedTarget = isIdleMotionPaused() ? 0 : 1;
      const step = delta / AMBIENT_ROTATE_INERTIA_SEC;
      const speed = orbitSpeedRef.current;
      const nextSpeed = speedTarget > speed ? Math.min(1, speed + step) : Math.max(0, speed - step);
      orbitSpeedRef.current = nextSpeed;
      clock.time += delta * nextSpeed * nextSpeed * (3 - 2 * nextSpeed);
      if (orbitUniforms.uOrbitTime) orbitUniforms.uOrbitTime.value = clock.time;
      if (orbitUniforms.uOrbitFlat) orbitUniforms.uOrbitFlat.value = orbitFlatRef.current ? 1 : 0;
      if (nextSpeed > 0.0005 || speedTarget > 0) wakeRenderLoop();
    } else if (orbitBodies.length === 0 && orbitUniforms.uOrbitTime && orbitUniforms.uOrbitTime.value !== 0) {
      orbitUniforms.uOrbitTime.value = 0;
    }

    // 1b. Smooth camera transition (node focus, reset camera, center view, theme change)
    const camAnim = cameraAnimRef.current;
    if (camAnim) {
      camAnim.progress = Math.min(1, camAnim.progress + delta / camAnim.durationSec);
      const p = camAnim.progress;
      const tEase =
        camAnim.easeMode === "inOut"
          ? p < 0.5
            ? 4 * p * p * p
            : 1 - Math.pow(-2 * p + 2, 3) / 2
          : 1 - Math.pow(1 - p, 3);
      camera.position.lerpVectors(camAnim.startPos, camAnim.endPos, tEase);
      if (camera instanceof THREE.PerspectiveCamera) {
        let projDirty = false;
        if (Math.abs(camAnim.endFov - camAnim.startFov) > 0.01) {
          camera.fov = camAnim.startFov + (camAnim.endFov - camAnim.startFov) * tEase;
          projDirty = true;
        }
        if (Math.abs(camAnim.endZoom - camAnim.startZoom) > 0.001) {
          camera.zoom = camAnim.startZoom + (camAnim.endZoom - camAnim.startZoom) * tEase;
          projDirty = true;
        }
        if (projDirty) {
          camera.updateProjectionMatrix();
        }
      }
      if (controlsRef.current) {
        controlsRef.current.target.lerpVectors(camAnim.startTarget, camAnim.endTarget, tEase);
        controlsRef.current.update();
      }
      if (camAnim.progress >= 1) {
        cameraAnimRef.current = null;
        lastFrustumCheckTsRef.current = 0;
      }
      ambientRotateProgressRef.current = 0;
    } else if (prefersReducedMotionRef.current || graph.nodes.length === 0) {
      ambientRotateProgressRef.current = 0;
    } else if (controlsRef.current) {
      // Smooth ~1.2 s inertia decay/ramp on ambient rotation when pausing, resuming, or spotlighting
      const customGraph = customLayoutRef.current;
      const customStill = customGraph !== null && (customGraph.flat || customMotionRef.current === "still");
      const wantsRotate = !autoRotatePausedRef.current && !spot.active && !customStill && !isIdleMotionPaused();
      const step = delta / AMBIENT_ROTATE_INERTIA_SEC;
      const prevProgress = ambientRotateProgressRef.current;
      const nextProgress = wantsRotate
        ? Math.min(1, prevProgress + step)
        : Math.max(0, prevProgress - step);
      ambientRotateProgressRef.current = nextProgress;

      // Smoothstep velocity curve: zero slope at rest and full speed for natural coasting inertia
      const speedFactor = nextProgress * nextProgress * (3 - 2 * nextProgress);
      if (speedFactor > 0.0001) {
        const configuredSpeed = manifestCameraRef.current.auto_rotate_speed;
        const radPerSec =
          configuredSpeed > 0
            ? Math.min(0.25, configuredSpeed * 0.28)
            : DEFAULT_AMBIENT_ROTATE_RAD_PER_SEC;
        const angle = radPerSec * speedFactor * delta;
        const target = controlsRef.current.target;
        const offset = scratchOrbitOffsetRef.current.copy(camera.position).sub(target);
        const cosA = Math.cos(angle);
        const sinA = Math.sin(angle);
        const nextX = offset.x * cosA - offset.z * sinA;
        const nextZ = offset.x * sinA + offset.z * cosA;
        offset.x = nextX;
        offset.z = nextZ;
        camera.position.copy(target).add(offset);
        camera.lookAt(target);
        controlsRef.current.update();
      }
    }

    // 1c. Detect whether any visible node is inside the camera view frustum (dirty-checked & throttled)
    const nodesInViewCb = onNodesInViewRef.current;
    if (
      nodesInViewCb &&
      transition.initialized &&
      now - lastFrustumCheckTsRef.current >= FRUSTUM_CHECK_INTERVAL_MS
    ) {
      const count = graph.nodes.length;
      const forceCheck = lastFrustumCheckTsRef.current === 0 || !lastFrustumMatrixValidRef.current;
      let shouldScan = forceCheck;

      if (count > 0 && cameraAnimRef.current === null) {
        camera.updateMatrixWorld();
        const projScreen = projScreenMatrixRef.current;
        projScreen.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
        const elems = projScreen.elements;
        const prevElems = lastFrustumMatrixRef.current;
        if (!shouldScan) {
          for (let m = 0; m < 16; m += 1) {
            if (Math.abs((elems[m] ?? 0) - (prevElems[m] ?? 0)) > 1e-4) {
              shouldScan = true;
              break;
            }
          }
        }
        if (shouldScan) {
          for (let m = 0; m < 16; m += 1) {
            prevElems[m] = elems[m] ?? 0;
          }
          lastFrustumMatrixValidRef.current = true;
          lastFrustumCheckTsRef.current = now;
          const { positions: livePos, sizes: liveSizes } = buffers;
          let visibleTotal = 0;
          let anyInView = false;
          const frustum = frustumRef.current;
          frustum.setFromProjectionMatrix(projScreen);
          const worldPos = scratchWorldPosRef.current;

          for (let i = 0; i < count; i += 1) {
            if ((liveSizes[i] ?? 0) <= 0.0001) continue;
            visibleTotal += 1;
            const i3 = i * 3;
            worldPos.set(livePos[i3] ?? 0, livePos[i3 + 1] ?? 0, livePos[i3 + 2] ?? 0);
            if (frustum.containsPoint(worldPos)) {
              anyInView = true;
              break;
            }
          }

          const nextInView = visibleTotal === 0 || anyInView;
          if (lastNodesInViewRef.current !== nextInView) {
            lastNodesInViewRef.current = nextInView;
            nodesInViewCb(nextInView);
          }
        }
      } else if (count === 0) {
        lastFrustumCheckTsRef.current = now;
        if (lastNodesInViewRef.current !== true) {
          lastNodesInViewRef.current = true;
          nodesInViewCb(true);
        }
      }
    }

    // 2. Synaptic live pulses (AI: 6 s ease-out strong pulse + dimming; internal: faint 1 s disc flicker only)
    const pulses = useSynapticStore.getState().pulses;
    const activeAiSet = activePulsedIndicesRef.current;
    const activeVisualSet = activeVisualPulseIndicesRef.current;
    const { pulse, pulseAttr, meta, metaAttr, baseOpacities, positions, sizes } = buffers;
    let pulseDirty = false;
    let aiMembershipChanged = false;
    let maxAiPulseIntensity = 0;
    let primaryAiPulseColor = "#60A5FA";
    let activeAiPulseCount = 0;
    const touchedVolumetric = touchedVolumetricRef.current;
    touchedVolumetric.length = 0;

    if (pulses.size > 0 || activeVisualSet.size > 0 || activeAiSet.size > 0) {
      const scratch = pulseColorScratchRef.current;
      const nextActiveAi = spareAiPulseSetRef.current;
      nextActiveAi.clear();
      const nextActiveVisual = spareVisualPulseSetRef.current;
      nextActiveVisual.clear();

      for (const [memoryId, entry] of pulses.entries()) {
        const elapsed = Math.max(0, now - entry.startedAt);
        if (elapsed >= entry.durationMs) {
          pulses.delete(memoryId);
          continue;
        }
        const progress = Math.min(1, elapsed / entry.durationMs);
        const isAi = entry.kind === "ai";
        // AI pulse decays linearly 1 -> 0 over ~6 s so (1 - pulse) drives the expanding ring cleanly;
        // internal flickers keep a subtle ease-out fade.
        const currentIntensity = isAi
          ? Math.max(0.001, 1 - progress)
          : entry.intensity * Math.pow(1 - progress * progress, 1.5);

        if (isAi) {
          activeAiPulseCount += 1;
          if (currentIntensity > maxAiPulseIntensity) {
            maxAiPulseIntensity = currentIntensity;
            primaryAiPulseColor = entry.colorHex;
          }
        }

        const idx = nodeIndexMap.get(memoryId);
        if (idx === undefined) continue;

        scratch.set(entry.colorHex);
        const i4 = idx * 4;
        pulse[i4] = scratch.r;
        pulse[i4 + 1] = scratch.g;
        pulse[i4 + 2] = scratch.b;
        // Positive aPulse.a = strong AI pulse with halo; negative aPulse.a = faint disc flicker only
        pulse[i4 + 3] = isAi ? currentIntensity : -currentIntensity;

        nextActiveVisual.add(idx);
        if (isAi) {
          nextActiveAi.add(idx);
          if (!activeAiSet.has(idx)) aiMembershipChanged = true;
        }
        if (instancedMesh) touchedVolumetric.push(idx);
        pulseDirty = true;
      }

      // Clear any previously pulsed or flickered indices that have now expired or been suppressed
      for (const prevIdx of activeVisualSet) {
        if (!nextActiveVisual.has(prevIdx)) {
          pulse[prevIdx * 4 + 3] = 0;
          if (instancedMesh) touchedVolumetric.push(prevIdx);
          pulseDirty = true;
        }
      }

      for (const prevAiIdx of activeAiSet) {
        if (!nextActiveAi.has(prevAiIdx)) {
          aiMembershipChanged = true;
        }
      }

      // Swap double-buffered Sets (zero allocations)
      spareAiPulseSetRef.current = activeAiSet;
      spareVisualPulseSetRef.current = activeVisualSet;
      activePulsedIndicesRef.current = nextActiveAi;
      activeVisualPulseIndicesRef.current = nextActiveVisual;
      if (pulseDirty) {
        const count = graph.nodes.length;
        if (count > 0) {
          pulseAttr.clearUpdateRanges();
          pulseAttr.addUpdateRange(0, count * 4);
        }
        pulseAttr.needsUpdate = true;
        if (instancedMesh && touchedVolumetric.length > 0) {
          for (let tIdx = 0; tIdx < touchedVolumetric.length; tIdx += 1) {
            writeVolumetricInstance(instancedMesh, touchedVolumetric[tIdx]!, true);
          }
          instancedMesh.instanceMatrix.needsUpdate = true;
          if (instancedMesh.instanceColor) {
            instancedMesh.instanceColor.needsUpdate = true;
          }
        }
      }
    }

    // 2b. Smoothly dim non-target nodes to ~25% opacity while an AI pulse OR focus spotlight is active
    const aiDimStrength =
      maxAiPulseIntensity > 0.01 ? Math.min(1, maxAiPulseIntensity * 3.0) : 0;
    const combinedDimStrength = Math.max(aiDimStrength, spotlightDimWeight);
    const targetDim = 1.0 - (1.0 - PULSE_DIM_OPACITY) * combinedDimStrength;
    const dimSpeed = spot.active
      ? 14.0
      : targetDim < dimFactorRef.current
        ? 9.0
        : 3.8;
    const nextDim =
      Math.abs(targetDim - dimFactorRef.current) < 0.0015
        ? targetDim
        : dimFactorRef.current + (targetDim - dimFactorRef.current) * (1 - Math.exp(-delta * dimSpeed));
    dimFactorRef.current = nextDim;

    const spotlightMembershipChanged = spotlightMembershipChangedRef.current;
    spotlightMembershipChangedRef.current = false;

    const dimDelta = Math.abs(nextDim - appliedDimFactorRef.current);
    const fadeOpacity = transition.fadeOpacity;
    const fadeDelta = Math.abs(fadeOpacity - appliedFadeOpacityRef.current);
    if (
      dimDelta > 0.002 ||
      fadeDelta > 0.002 ||
      spotlightMembershipChanged ||
      (aiMembershipChanged && (nextDim < 0.998 || appliedDimFactorRef.current < 0.998))
    ) {
      const count = graph.nodes.length;
      const currentActive = activePulsedIndicesRef.current;
      const currentSpotlit = spot.active ? spot.nodeIndices : null;
      for (let i = 0; i < count; i += 1) {
        const i4 = i * 4;
        const baseOp = baseOpacities[i] ?? 1.0;
        const focus = meta[i4 + 2] ?? 0;
        let op: number;
        if (currentActive.has(i) || (currentSpotlit !== null && currentSpotlit.has(i))) {
          op = 1.0;
        } else if (focus === 1 || (focus === 2 && currentSpotlit === null)) {
          op = Math.max(baseOp * nextDim, 0.85);
        } else {
          op = baseOp * nextDim;
        }
        meta[i4 + 3] = op * fadeOpacity * getNodeArrivalOpacity(arrivals, i);
      }
      if (count > 0) {
        metaAttr.clearUpdateRanges();
        metaAttr.addUpdateRange(0, count * 4);
      }
      metaAttr.needsUpdate = true;
      appliedDimFactorRef.current = nextDim;
      appliedFadeOpacityRef.current = fadeOpacity;

      if (instancedMesh) {
        for (let i = 0; i < count; i += 1) {
          writeVolumetricInstance(instancedMesh, i, true);
        }
        instancedMesh.instanceMatrix.needsUpdate = true;
        if (instancedMesh.instanceColor) {
          instancedMesh.instanceColor.needsUpdate = true;
        }
      }
    }

    // 2b-ii. Update 1-draw-call pulsing spotlight ring/halo billboards & floating short-title label projection
    if (spot.active && spotlightHaloOpacity > 0.004) {
      const worldPos = scratchWorldPosRef.current;

      if (spot.nodeIndices.size <= SPOTLIGHT_INDIVIDUAL_RING_MAX_NODES) {
        const ringUniforms = spotlightRingMaterial.uniforms;
        if (ringUniforms.uTime) ringUniforms.uTime.value = timeSec;
        if (ringUniforms.uOpacity) ringUniforms.uOpacity.value = spotlightHaloOpacity;
        if (ringUniforms.uReducedMotion) {
          ringUniforms.uReducedMotion.value = prefersReducedMotionRef.current ? 1 : 0;
        }
        if (ringUniforms.uIsLightMode) {
          ringUniforms.uIsLightMode.value = isLightModeRef.current ? 1 : 0;
        }
        if (ringUniforms.uColor && ringUniforms.uColor.value instanceof THREE.Color) {
          ringUniforms.uColor.value.set(spot.accentHex);
        }

        const fovRad =
          camera instanceof THREE.PerspectiveCamera
            ? THREE.MathUtils.degToRad(camera.fov)
            : THREE.MathUtils.degToRad(55);
        const tanHalfFov = Math.tan(fovRad * 0.5);
        const pxToWorldFactor =
          (2 * tanHalfFov * SPOTLIGHT_RING_SCREEN_PX) / Math.max(200, liveSize.height);

        const mat = scratchMatrixRef.current;
        const scl = scratchScaleRef.current;
        let instanceIdx = 0;

        for (const idx of spot.nodeIndices) {
          if (instanceIdx >= SPOTLIGHT_RING_CAPACITY) break;
          if ((sizes[idx] ?? 0) <= 0.0001) continue;
          const i3 = idx * 3;
          worldPos.set(positions[i3] ?? 0, positions[i3 + 1] ?? 0, positions[i3 + 2] ?? 0);
          const dist = Math.max(1, worldPos.distanceTo(camera.position));
          const worldScale = Math.max(5.5, Math.min(44, dist * pxToWorldFactor));
          scl.set(worldScale, worldScale, 1);
          mat.compose(worldPos, camera.quaternion, scl);
          spotlightRingMesh.setMatrixAt(instanceIdx, mat);
          instanceIdx += 1;
        }

        spotlightRingMesh.count = instanceIdx;
        spotlightRingMesh.visible = instanceIdx > 0;
        if (instanceIdx > 0) {
          spotlightRingMesh.instanceMatrix.needsUpdate = true;
        }
      } else if (spotlightRingMesh.visible) {
        spotlightRingMesh.visible = false;
        spotlightRingMesh.count = 0;
      }

      const posCb = onSpotlightLabelPositionsRef.current;
      if (posCb && spot.labels.length > 0) {
        camera.updateMatrixWorld();
        const viewPos = scratchViewPosRef.current;
        const projPos = scratchProjPosRef.current;
        const insets = viewportInsetsRef.current;
        const minX = 96;
        const maxX = Math.max(minX, liveSize.width - 96);
        const minY = Math.max(46, insets.top + 18);
        const maxY = Math.max(minY, liveSize.height - insets.bottom - 18);
        const liftPx = prefersReducedMotionRef.current
          ? 0
          : Math.round((1 - spotlightLabelOpacity) * 8);

        const projected = projectedLabelsScratchRef.current;
        projected.length = 0;

        if (spot.isGroupSummary) {
          const positionsMoving = transition.mode !== "none" || arrivals.byId.size > 0;
          let centroid = positionsMoving ? null : spot.groupCentroid;
          if (centroid === null) {
            let sumX = 0;
            let sumY = 0;
            let sumZ = 0;
            let visCount = 0;
            for (const idx of spot.nodeIndices) {
              if ((sizes[idx] ?? 0) <= 0.0001) continue;
              const i3 = idx * 3;
              sumX += positions[i3] ?? 0;
              sumY += positions[i3 + 1] ?? 0;
              sumZ += positions[i3 + 2] ?? 0;
              visCount += 1;
            }
            if (visCount > 0) {
              centroid = [sumX / visCount, sumY / visCount, sumZ / visCount];
              if (!positionsMoving) {
                spot.groupCentroid = centroid;
              }
            }
          }
          const lbl = spot.labels[0];
          if (lbl && centroid !== null) {
            worldPos.set(centroid[0], centroid[1], centroid[2]);
            viewPos.copy(worldPos).applyMatrix4(camera.matrixWorldInverse);
            const behind = viewPos.z >= -0.05;
            projPos.copy(worldPos).project(camera);
            const rawX = (projPos.x * 0.5 + 0.5) * liveSize.width;
            const rawY = (-projPos.y * 0.5 + 0.5) * liveSize.height - 34;
            projected.push({
              id: lbl.id,
              x: Math.round(Math.max(minX, Math.min(maxX, rawX))),
              y: Math.round(Math.max(minY, Math.min(maxY, rawY))),
              opacity: behind ? 0 : spotlightLabelOpacity,
              liftPx,
            });
          }
        } else {
          for (const lbl of spot.labels) {
            const idx = lbl.nodeId ? nodeIndexMap.get(lbl.nodeId) : undefined;
            if (idx === undefined || (sizes[idx] ?? 0) <= 0.0001) {
              projected.push({ id: lbl.id, x: 0, y: 0, opacity: 0, liftPx: 0 });
              continue;
            }
            const i3 = idx * 3;
            worldPos.set(positions[i3] ?? 0, positions[i3 + 1] ?? 0, positions[i3 + 2] ?? 0);
            viewPos.copy(worldPos).applyMatrix4(camera.matrixWorldInverse);
            const behind = viewPos.z >= -0.05;
            projPos.copy(worldPos).project(camera);
            const rawX = (projPos.x * 0.5 + 0.5) * liveSize.width;
            let rawY = (-projPos.y * 0.5 + 0.5) * liveSize.height - 34;
            const clampedX = Math.round(Math.max(minX, Math.min(maxX, rawX)));

            // Gently nudge stacked labels apart if two target nodes project close together
            for (const prev of projected) {
              if (
                prev.opacity > 0.01 &&
                Math.abs(prev.x - clampedX) < 176 &&
                Math.abs(prev.y - rawY) < 34
              ) {
                rawY = prev.y - 36;
              }
            }

            projected.push({
              id: lbl.id,
              x: clampedX,
              y: Math.round(Math.max(minY, Math.min(maxY, rawY))),
              opacity: behind ? 0 : spotlightLabelOpacity,
              liftPx,
            });
          }
        }

        posCb(projected);
      }
    } else if (spotlightRingMesh.visible) {
      spotlightRingMesh.visible = false;
      spotlightRingMesh.count = 0;
    }

    // 2c. Detect off-screen / filtered-out AI-pulsed nodes ONLY (internal flickers are never counted)
    const visibilityCb = onPulseVisibilityRef.current;
    if (visibilityCb) {
      if (activeAiPulseCount === 0) {
        if (lastVisibilitySigRef.current !== "") {
          lastVisibilitySigRef.current = "";
          visibilityCb(null);
        }
      } else if (
        aiMembershipChanged ||
        now - lastVisibilityReportTsRef.current >= PULSE_VISIBILITY_REPORT_MS
      ) {
        lastVisibilityReportTsRef.current = now;
        let onScreenCount = 0;
        let offScreenCount = 0;
        let filteredOutCount = 0;
        let missingFromGraphCount = 0;
        const offScreenIds: Uuid[] = [];
        const filteredOutIds: Uuid[] = [];
        let sumDx = 0;
        let sumDy = 0;

        const worldPos = scratchWorldPosRef.current;
        const viewPos = scratchViewPosRef.current;
        const projPos = scratchProjPosRef.current;

        for (const [memoryId, entry] of pulses.entries()) {
          if (entry.kind !== "ai") continue;

          const idx = nodeIndexMap.get(memoryId);
          if (idx === undefined) {
            missingFromGraphCount += 1;
            continue;
          }
          if ((sizes[idx] ?? 0) <= 0.0001) {
            filteredOutCount += 1;
            filteredOutIds.push(memoryId);
            continue;
          }

          const i3 = idx * 3;
          const posSource = isNodeArrivalInFlight(arrivals, idx)
            ? buffers.targetPositions
            : positions;
          worldPos.set(posSource[i3] ?? 0, posSource[i3 + 1] ?? 0, posSource[i3 + 2] ?? 0);
          viewPos.copy(worldPos).applyMatrix4(camera.matrixWorldInverse);
          const isBehindCamera = viewPos.z >= 0;
          projPos.copy(worldPos).project(camera);

          const isVisibleInView =
            !isBehindCamera &&
            Math.abs(projPos.x) <= 0.98 &&
            Math.abs(projPos.y) <= 0.98 &&
            projPos.z >= -1 &&
            projPos.z <= 1;

          if (isVisibleInView) {
            onScreenCount += 1;
          } else {
            offScreenCount += 1;
            offScreenIds.push(memoryId);
            let dx = isBehindCamera ? -projPos.x : projPos.x;
            let dy = isBehindCamera ? -projPos.y : projPos.y;
            const len = Math.hypot(dx, dy);
            if (len < 0.001) {
              dx = 0;
              dy = -1;
            } else {
              dx /= len;
              dy /= len;
            }
            sumDx += dx;
            sumDy += dy;
          }
        }

        let edge: ViewportEdge | null = null;
        let edgeOffset = 0.5;
        if (offScreenCount > 0) {
          if (Math.abs(sumDx) >= Math.abs(sumDy)) {
            edge = sumDx >= 0 ? "right" : "left";
            const slopeY = Math.abs(sumDx) > 0.001 ? sumDy / Math.abs(sumDx) : 0;
            const clampedNdcY = Math.max(-1, Math.min(1, slopeY));
            edgeOffset = Math.max(0.2, Math.min(0.78, 0.5 - clampedNdcY * 0.42));
          } else {
            edge = sumDy >= 0 ? "top" : "bottom";
            const slopeX = Math.abs(sumDy) > 0.001 ? sumDx / Math.abs(sumDy) : 0;
            const clampedNdcX = Math.max(-1, Math.min(1, slopeX));
            edgeOffset = Math.max(0.22, Math.min(0.78, 0.5 + clampedNdcX * 0.42));
          }
        }

        const totalHidden = offScreenCount + filteredOutCount + missingFromGraphCount;
        const sig =
          totalHidden === 0
            ? "all-visible"
            : `${onScreenCount}:${offScreenCount}:${filteredOutCount}:${missingFromGraphCount}:${edge ?? "none"}:${Math.round(edgeOffset * 20)}:${primaryAiPulseColor}`;

        if (sig !== lastVisibilitySigRef.current) {
          lastVisibilitySigRef.current = sig;
          if (totalHidden === 0) {
            visibilityCb(null);
          } else {
            visibilityCb({
              totalActive: activeAiPulseCount,
              onScreenCount,
              offScreenCount,
              filteredOutCount,
              missingFromGraphCount,
              edge,
              edgeOffset,
              colorHex: primaryAiPulseColor,
              offScreenIds,
              filteredOutIds,
            });
          }
        }
      }
    }
  });

  return (
    <>
      <FrameRateController
        maxFps={maxFps}
        maxDpr={maxDpr}
        minDpr={minDpr}
        sceneVisible={sceneVisible}
        sceneVisibleRef={sceneVisibleRef}
        isActiveRef={isRenderLoopActiveRef}
        wakeRef={wakeLoopRef}
      />
      <CanvasResizeSync
        wrapperRef={canvasWrapperRef}
        sceneVisible={sceneVisible}
        sceneVisibleRef={sceneVisibleRef}
        wakeRef={wakeLoopRef}
      />

      {/* Full-screen custom theme background quad (THEME_SPEC §6.2) */}
      {backgroundBundle.material && (
        <mesh
          geometry={backgroundQuadGeometry}
          material={backgroundBundle.material}
          frustumCulled={false}
          renderOrder={-1000}
        />
      )}

      {/* Faint wireframe backdrop for `custom_mesh` layout (`palette.edge` at 15% opacity) */}
      {activeCustomMeshData && customMeshBackdropMaterial && (
        <mesh
          geometry={activeCustomMeshData.backdropGeometry}
          material={customMeshBackdropMaterial}
          frustumCulled={false}
        />
      )}

      {islandSlabsGeometry && (
        <mesh geometry={islandSlabsGeometry} material={islandSlabsMaterial} />
      )}

      {/* Nodes: unlit volumetric InstancedMesh (balanced/ultra, ≤ 5k visible) or point-sprites */}
      {instancedMesh ? (
        <primitive object={instancedMesh} />
      ) : (
        <points geometry={buffers.geometry} material={pointMaterial} frustumCulled={false} />
      )}

      {structuralEdgeGeometry && (
        <lineSegments geometry={structuralEdgeGeometry} material={structuralEdgeMaterial} />
      )}

      {semanticEdgeGeometry && (
        <lineSegments geometry={semanticEdgeGeometry} material={semanticEdgeMaterial} />
      )}

      {islandLabels.map((lbl) => (
        <sprite
          key={lbl.id}
          position={lbl.position}
          scale={lbl.scale}
          material={lbl.material}
        />
      ))}

      {/* 1-draw-call arrival trails & soft flight glow / settle pulse for newly added nodes */}
      <lineSegments
        geometry={arrivalResources.trailGeometry}
        material={arrivalResources.trailMaterial}
        frustumCulled={false}
        renderOrder={5}
      />
      <primitive object={arrivalResources.glowMesh} />

      {/* 1-draw-call pulsing ring/halo overlay for focused/located nodes */}
      <primitive object={spotlightRingMesh} />

      <CustomGraphOverlay
        layout={customLayout}
        layoutKey={customKey}
        orbitClock={orbitClockRef}
        reducedMotion={prefersReducedMotion}
        onBubbleClick={onCustomBubbleClick}
        wake={wakeRenderLoop}
      />

      <OrbitControls
        ref={controlsRef}
        makeDefault
        autoRotate={false}
        enableDamping
        dampingFactor={0.08}
        minDistance={14}
        maxDistance={maxOrbitDistanceRef.current}
        onStart={handleOrbitStart}
        onChange={handleOrbitChange}
        onEnd={handleOrbitEnd}
      />
    </>
  );
});
