import * as THREE from "three";
import type { GraphNode, Uuid } from "@/types/contracts";
import { hashString32, smoothstep } from "./sandTransition";

/** Minimum flight duration for a nearby arrival (seconds). */
export const ARRIVAL_MIN_FLIGHT_SEC = 1.2;
/** Maximum flight duration for a far arrival across the viewport (seconds). */
export const ARRIVAL_MAX_FLIGHT_SEC = 1.8;
/** Soft settle pulse duration after a flying node lands (seconds). */
export const ARRIVAL_SETTLE_SEC = 0.58;
/** Edge fade-in duration after a new node arrives (seconds). */
export const ARRIVAL_EDGE_FADE_SEC = 0.45;
/** Simple fade-in duration used when `prefers-reduced-motion` is enabled (seconds). */
export const ARRIVAL_REDUCED_FADE_SEC = 0.36;
/** Fade-in duration for non-sampled overflow nodes in huge batches (seconds). */
export const ARRIVAL_OVERFLOW_FADE_SEC = 0.55;
/** Nominal per-node stagger delay for batches (seconds, 20–40 ms target). */
export const ARRIVAL_BASE_STAGGER_SEC = 0.032;
/** Target total arrival window cap for batched imports (seconds). */
export const ARRIVAL_MAX_BATCH_TOTAL_SEC = 3.0;
/** Above this many new nodes in a batch, animate a sample and fade the rest in. */
export const ARRIVAL_LARGE_BATCH_THRESHOLD = 300;
/** Number of flying nodes sampled when a batch exceeds the threshold. */
export const ARRIVAL_LARGE_BATCH_SAMPLE = 220;
/** Hard cap on simultaneously animated trail + glow slots (guarantees 60 FPS). */
export const ARRIVAL_MAX_ANIMATED_SLOTS = 300;
/** Number of line segments per flying node's comet trail. */
export const ARRIVAL_TRAIL_SEGMENTS = 6;
/** Normalized flight-time window spanned by the comet trail behind the node. */
export const ARRIVAL_TRAIL_TIME_SPAN = 0.16;
/** Target screen-space diameter (px) of the arrival flight glow / settle pulse billboard. */
export const ARRIVAL_GLOW_SCREEN_PX = 46;

export type NodeArrivalKind = "fly" | "fade";

export interface NodeArrivalEntry {
  id: Uuid;
  nodeIdx: number;
  kind: NodeArrivalKind;
  /** Elapsed seconds since this entry was enqueued. */
  elapsedSec: number;
  /** Stagger delay before flight or fade begins (seconds). */
  delaySec: number;
  /** Flight or fade duration (seconds). For "fly", refined once spawn distance is known. */
  durationSec: number;
  /** Upper bound for distance-scaled flight duration (respects ~3 s batch cap). */
  maxFlightSec: number;
  /** Stable deterministic hash seed for organic margin/depth/speed variation. */
  seed: number;
  /** Whether the off-screen frustum spawn point has been computed from the live camera. */
  spawnComputed: boolean;
  spawnX: number;
  spawnY: number;
  spawnZ: number;
  targetX: number;
  targetY: number;
  targetZ: number;
  /** Current node opacity multiplier [0..1]. */
  nodeOpacity: number;
  /** Current connected-edge alpha multiplier [0..1] (stays 0 until node arrives). */
  edgeAlpha: number;
  /** True once the node has reached its final position (or finished fading in). */
  landed: boolean;
}

export interface NodeArrivalState {
  byId: Map<Uuid, NodeArrivalEntry>;
  byIndex: Map<number, NodeArrivalEntry>;
  /** Number of entries with `kind === "fly"` currently active (for slot cap). */
  activeFlyCount: number;
}

export function createNodeArrivalState(): NodeArrivalState {
  return {
    byId: new Map<Uuid, NodeArrivalEntry>(),
    byIndex: new Map<number, NodeArrivalEntry>(),
    activeFlyCount: 0,
  };
}

export function clearNodeArrivals(state: NodeArrivalState): void {
  state.byId.clear();
  state.byIndex.clear();
  state.activeFlyCount = 0;
}

export function hasActiveArrivals(state: NodeArrivalState): boolean {
  return state.byId.size > 0;
}

/** Return the current opacity multiplier [0..1] for node `idx` (1 if not arriving). */
export function getNodeArrivalOpacity(state: NodeArrivalState, idx: number): number {
  const entry = state.byIndex.get(idx);
  return entry ? entry.nodeOpacity : 1;
}

/** Return the current edge alpha multiplier [0..1] for node `idx` (1 if not arriving). */
export function getNodeArrivalEdgeAlpha(state: NodeArrivalState, idx: number): number {
  const entry = state.byIndex.get(idx);
  return entry ? entry.edgeAlpha : 1;
}

/** True while node `idx` is still in flight (not yet landed at its layout target). */
export function isNodeArrivalInFlight(state: NodeArrivalState, idx: number): boolean {
  const entry = state.byIndex.get(idx);
  return entry !== undefined && entry.kind === "fly" && !entry.landed;
}

/**
 * Ease-out flight curve: fast while far from target, smoothly decelerating to rest.
 * `f(0) = 0`, `f(1) = 1`, `f'(1) = 0`.
 */
export function easeOutArrival(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  const inv = 1 - c;
  return 1 - inv * inv * inv * Math.pow(inv, 0.35);
}

/**
 * Re-index active arrivals after `graph.nodes` updates and refresh their destination
 * coordinates in case the layout shifted slightly while they were in flight.
 */
export function syncExistingArrivals(
  state: NodeArrivalState,
  nodeIndexMap: ReadonlyMap<Uuid, number>,
  targetPositions: Float32Array,
): void {
  if (state.byId.size === 0) return;

  state.byIndex.clear();
  let flyCount = 0;

  for (const [id, entry] of state.byId.entries()) {
    const nextIdx = nodeIndexMap.get(id);
    if (nextIdx === undefined) {
      state.byId.delete(id);
      continue;
    }
    entry.nodeIdx = nextIdx;
    const i3 = nextIdx * 3;
    entry.targetX = targetPositions[i3] ?? 0;
    entry.targetY = targetPositions[i3 + 1] ?? 0;
    entry.targetZ = targetPositions[i3 + 2] ?? 0;
    state.byIndex.set(nextIdx, entry);
    if (entry.kind === "fly") {
      flyCount += 1;
    }
  }

  state.activeFlyCount = flyCount;
}

export interface EnqueueArrivalsParams {
  state: NodeArrivalState;
  newNodes: readonly { node: GraphNode; idx: number }[];
  targetPositions: Float32Array;
  reducedMotion: boolean;
}

/**
 * Register a batch of newly added nodes for arrival animation.
 * - Single node: immediate ease-out flight (1.2–1.8 s scaled by distance).
 * - Batches up to 300 nodes: staggered ~20–40 ms each, total capped at ~3 s.
 * - Batches above 300 nodes: animate a deterministic evenly-spread sample and fade the rest in.
 * - `prefers-reduced-motion`: simple fade-in for all new nodes.
 */
export function enqueueNodeArrivals({
  state,
  newNodes,
  targetPositions,
  reducedMotion,
}: EnqueueArrivalsParams): void {
  const count = newNodes.length;
  if (count === 0) return;

  // Filter out any IDs that are already tracked in-flight
  const fresh: Array<{ node: GraphNode; idx: number; seed: number }> = [];
  for (let i = 0; i < count; i += 1) {
    const item = newNodes[i];
    if (!item || state.byId.has(item.node.id)) continue;
    fresh.push({
      node: item.node,
      idx: item.idx,
      seed: hashString32(item.node.id),
    });
  }
  const n = fresh.length;
  if (n === 0) return;

  if (reducedMotion) {
    const maxStagger = n > 1 ? Math.min(0.55, (n - 1) * 0.015) : 0;
    const step = n > 1 ? maxStagger / (n - 1) : 0;
    for (let i = 0; i < n; i += 1) {
      const item = fresh[i]!;
      const i3 = item.idx * 3;
      const tx = targetPositions[i3] ?? 0;
      const ty = targetPositions[i3 + 1] ?? 0;
      const tz = targetPositions[i3 + 2] ?? 0;
      const entry: NodeArrivalEntry = {
        id: item.node.id,
        nodeIdx: item.idx,
        kind: "fade",
        elapsedSec: 0,
        delaySec: i * step,
        durationSec: ARRIVAL_REDUCED_FADE_SEC,
        maxFlightSec: ARRIVAL_REDUCED_FADE_SEC,
        seed: item.seed,
        spawnComputed: true,
        spawnX: tx,
        spawnY: ty,
        spawnZ: tz,
        targetX: tx,
        targetY: ty,
        targetZ: tz,
        nodeOpacity: 0,
        edgeAlpha: 0,
        landed: false,
      };
      state.byId.set(entry.id, entry);
      state.byIndex.set(entry.nodeIdx, entry);
    }
    return;
  }

  // Determine how many new nodes may fly vs fade in
  const availableFlySlots = Math.max(0, ARRIVAL_MAX_ANIMATED_SLOTS - state.activeFlyCount);
  const desiredFlyCount =
    n > ARRIVAL_LARGE_BATCH_THRESHOLD
      ? Math.min(ARRIVAL_LARGE_BATCH_SAMPLE, availableFlySlots)
      : Math.min(n, availableFlySlots);

  // Pick a deterministic, evenly distributed sample across the batch when n > desiredFlyCount
  const flyMask = new Uint8Array(n);
  if (desiredFlyCount >= n) {
    flyMask.fill(1);
  } else if (desiredFlyCount > 0) {
    const stride = n / desiredFlyCount;
    for (let k = 0; k < desiredFlyCount; k += 1) {
      const pickIdx = Math.min(n - 1, Math.floor(k * stride));
      flyMask[pickIdx] = 1;
    }
  }

  // Build flying list and fade-only list; order flying nodes by hash seed so batches stream organically
  const flyItems: Array<{ node: GraphNode; idx: number; seed: number }> = [];
  const fadeItems: Array<{ node: GraphNode; idx: number; seed: number }> = [];
  for (let i = 0; i < n; i += 1) {
    const item = fresh[i]!;
    if (flyMask[i] === 1) {
      flyItems.push(item);
    } else {
      fadeItems.push(item);
    }
  }

  if (flyItems.length > 1) {
    flyItems.sort((a, b) => a.seed - b.seed);
  }

  const flyN = flyItems.length;
  // Keep full 1.2–1.8 s range for single & tiny batches; tighten upper bound slightly on big batches to stay ≤ ~3 s
  const maxFlightSec =
    flyN <= 16
      ? ARRIVAL_MAX_FLIGHT_SEC
      : flyN <= 60
        ? 1.65
        : 1.55;
  const maxStaggerWindow = Math.max(0, ARRIVAL_MAX_BATCH_TOTAL_SEC - maxFlightSec);
  const flyStaggerStep =
    flyN > 1 ? Math.min(ARRIVAL_BASE_STAGGER_SEC, maxStaggerWindow / (flyN - 1)) : 0;

  for (let i = 0; i < flyN; i += 1) {
    const item = flyItems[i]!;
    const i3 = item.idx * 3;
    const tx = targetPositions[i3] ?? 0;
    const ty = targetPositions[i3 + 1] ?? 0;
    const tz = targetPositions[i3 + 2] ?? 0;
    const entry: NodeArrivalEntry = {
      id: item.node.id,
      nodeIdx: item.idx,
      kind: "fly",
      elapsedSec: 0,
      delaySec: i * flyStaggerStep,
      durationSec: maxFlightSec,
      maxFlightSec,
      seed: item.seed,
      spawnComputed: false,
      spawnX: tx,
      spawnY: ty,
      spawnZ: tz,
      targetX: tx,
      targetY: ty,
      targetZ: tz,
      nodeOpacity: 0,
      edgeAlpha: 0,
      landed: false,
    };
    state.byId.set(entry.id, entry);
    state.byIndex.set(entry.nodeIdx, entry);
  }
  state.activeFlyCount += flyN;

  // Overflow nodes (when batch > 300): stagger smooth fade-in across the ~3 s batch window
  const fadeN = fadeItems.length;
  if (fadeN > 0) {
    const fadeStartOffset = 0.14;
    const fadeWindow = Math.max(
      0.4,
      ARRIVAL_MAX_BATCH_TOTAL_SEC - fadeStartOffset - ARRIVAL_OVERFLOW_FADE_SEC,
    );
    const fadeStep = fadeN > 1 ? fadeWindow / (fadeN - 1) : 0;

    for (let i = 0; i < fadeN; i += 1) {
      const item = fadeItems[i]!;
      const i3 = item.idx * 3;
      const tx = targetPositions[i3] ?? 0;
      const ty = targetPositions[i3 + 1] ?? 0;
      const tz = targetPositions[i3 + 2] ?? 0;
      const randJitter = ((item.seed & 0xffff) / 0xffff) * 0.12;
      const delaySec = Math.min(
        ARRIVAL_MAX_BATCH_TOTAL_SEC - ARRIVAL_OVERFLOW_FADE_SEC,
        fadeStartOffset + i * fadeStep + randJitter,
      );
      const entry: NodeArrivalEntry = {
        id: item.node.id,
        nodeIdx: item.idx,
        kind: "fade",
        elapsedSec: 0,
        delaySec,
        durationSec: ARRIVAL_OVERFLOW_FADE_SEC,
        maxFlightSec: ARRIVAL_OVERFLOW_FADE_SEC,
        seed: item.seed,
        spawnComputed: true,
        spawnX: tx,
        spawnY: ty,
        spawnZ: tz,
        targetX: tx,
        targetY: ty,
        targetZ: tz,
        nodeOpacity: 0,
        edgeAlpha: 0,
        landed: false,
      };
      state.byId.set(entry.id, entry);
      state.byIndex.set(entry.nodeIdx, entry);
    }
  }
}

// Reusable scratch vectors for zero-allocation spawn computation
const scratchTargetWorld = new THREE.Vector3();
const scratchViewPos = new THREE.Vector3();
const scratchSpawnView = new THREE.Vector3();
const scratchSpawnWorld = new THREE.Vector3();

/**
 * Compute a spawn point just OUTSIDE the live camera view frustum in the direction
 * of the target position relative to the screen center, at a similar depth, and
 * scale flight duration within `[ARRIVAL_MIN_FLIGHT_SEC, entry.maxFlightSec]`.
 */
function computeOffscreenSpawnPoint(
  entry: NodeArrivalEntry,
  camera: THREE.Camera,
  fallbackDepth: number,
): void {
  const seed = entry.seed;
  const randAngle = ((seed & 0xffff) / 0xffff) * Math.PI * 2;
  const randMargin = ((seed >>> 16) & 0xff) / 0xff;
  const randDepth = ((seed >>> 24) & 0xff) / 0xff;

  scratchTargetWorld.set(entry.targetX, entry.targetY, entry.targetZ);
  scratchViewPos.copy(scratchTargetWorld).applyMatrix4(camera.matrixWorldInverse);

  const rawDepth = -scratchViewPos.z;
  const isPerspective = camera instanceof THREE.PerspectiveCamera;
  const nearPlane = isPerspective ? camera.near : 0.1;
  const farPlane = isPerspective ? camera.far : 3000;
  const fovRad = isPerspective
    ? THREE.MathUtils.degToRad(camera.fov)
    : THREE.MathUtils.degToRad(55);
  const aspect = isPerspective ? Math.max(0.2, camera.aspect) : 16 / 9;
  const zoom = isPerspective ? Math.max(0.05, camera.zoom) : 1;

  // If the destination is behind the camera, spawn slightly further behind along its
  // radial ray from the camera so it never photobombs across the front of the screen.
  if (rawDepth <= nearPlane + 2) {
    scratchSpawnWorld.copy(scratchTargetWorld).sub(camera.position);
    const len = scratchSpawnWorld.length();
    if (len < 1e-3) {
      scratchSpawnWorld.set(Math.cos(randAngle), Math.sin(randAngle), 0.3).normalize();
    } else {
      scratchSpawnWorld.divideScalar(len);
    }
    const pushDist = Math.max(24, fallbackDepth * 0.32) * (0.9 + randMargin * 0.35);
    scratchSpawnWorld.multiplyScalar(pushDist).add(scratchTargetWorld);
    entry.spawnX = scratchSpawnWorld.x;
    entry.spawnY = scratchSpawnWorld.y;
    entry.spawnZ = scratchSpawnWorld.z;
    entry.durationSec = ARRIVAL_MIN_FLIGHT_SEC + randMargin * 0.25;
    entry.spawnComputed = true;
    return;
  }

  const depth = Math.min(farPlane * 0.88, Math.max(nearPlane + 4, rawDepth));
  const halfH = Math.max(1, (depth * Math.tan(fovRad * 0.5)) / zoom);
  const halfW = Math.max(1, halfH * aspect);

  let dx = scratchViewPos.x / halfW;
  let dy = scratchViewPos.y / halfH;
  const ndcRadius = Math.hypot(dx, dy);

  // If target projects right near screen center, pick a deterministic radial direction
  if (ndcRadius < 0.04) {
    dx = Math.cos(randAngle);
    dy = Math.sin(randAngle);
  }

  const maxAbs = Math.max(Math.abs(dx), Math.abs(dy));
  // Margin 16%..32% past the frustum edge so the node + halo start cleanly off-screen
  const edgeMargin = 1.16 + randMargin * 0.16;

  let spawnNdcX: number;
  let spawnNdcY: number;
  if (maxAbs < 1.0) {
    const scale = edgeMargin / maxAbs;
    spawnNdcX = dx * scale;
    spawnNdcY = dy * scale;
  } else {
    // Target is already off-screen: spawn further outward past the target along the same ray
    const extra = 0.24 + randMargin * 0.18;
    const scale = 1 + extra / maxAbs;
    spawnNdcX = dx * scale;
    spawnNdcY = dy * scale;
  }

  // Similar depth with subtle ±5% organic 3D variation
  const spawnDepth = Math.min(
    farPlane * 0.9,
    Math.max(nearPlane + 4, depth * (0.95 + randDepth * 0.1)),
  );
  const spawnHalfH = (spawnDepth * Math.tan(fovRad * 0.5)) / zoom;
  const spawnHalfW = spawnHalfH * aspect;

  scratchSpawnView.set(spawnNdcX * spawnHalfW, spawnNdcY * spawnHalfH, -spawnDepth);
  scratchSpawnWorld.copy(scratchSpawnView).applyMatrix4(camera.matrixWorld);

  entry.spawnX = scratchSpawnWorld.x;
  entry.spawnY = scratchSpawnWorld.y;
  entry.spawnZ = scratchSpawnWorld.z;

  // Scale flight duration smoothly by normalized distance within [1.2 s, maxFlightSec]
  const frustumDiag = Math.max(1, Math.hypot(halfW, halfH));
  const worldDist = Math.hypot(
    entry.targetX - entry.spawnX,
    entry.targetY - entry.spawnY,
    entry.targetZ - entry.spawnZ,
  );
  const normDist = Math.max(0, Math.min(1, (worldDist / frustumDiag - 0.25) / 1.05));
  const jitter = (randDepth - 0.5) * 0.1;
  const rawDur =
    ARRIVAL_MIN_FLIGHT_SEC + normDist * (entry.maxFlightSec - ARRIVAL_MIN_FLIGHT_SEC) + jitter;
  entry.durationSec = Math.max(ARRIVAL_MIN_FLIGHT_SEC, Math.min(entry.maxFlightSec, rawDur));
  entry.spawnComputed = true;
}

export interface ArrivalVisualResources {
  trailGeometry: THREE.BufferGeometry;
  trailMaterial: THREE.ShaderMaterial;
  trailPositions: Float32Array;
  trailColors: Float32Array;
  trailAlphas: Float32Array;
  trailPosAttr: THREE.BufferAttribute;
  trailColorAttr: THREE.BufferAttribute;
  trailAlphaAttr: THREE.BufferAttribute;
  glowGeometry: THREE.PlaneGeometry;
  glowMaterial: THREE.ShaderMaterial;
  glowMesh: THREE.InstancedMesh;
  glowColors: Float32Array;
  glowParams: Float32Array;
  glowColorAttr: THREE.InstancedBufferAttribute;
  glowParamAttr: THREE.InstancedBufferAttribute;
}

const ARRIVAL_TRAIL_VERTEX_SHADER = /* glsl */ `
  attribute vec3 aColor;
  attribute float aAlpha;

  varying vec3 vColor;
  varying float vAlpha;

  void main() {
    vColor = aColor;
    vAlpha = aAlpha;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const ARRIVAL_TRAIL_FRAGMENT_SHADER = /* glsl */ `
  varying vec3 vColor;
  varying float vAlpha;

  void main() {
    if (vAlpha < 0.004) discard;
    gl_FragColor = vec4(vColor, vAlpha);
  }
`;

const ARRIVAL_GLOW_VERTEX_SHADER = /* glsl */ `
  attribute vec3 aColor;
  attribute vec2 aArrival; // x: flightGlow (0..1), y: settleProgress (0..1)

  varying vec2 vUv;
  varying vec3 vColor;
  varying vec2 vArrival;

  void main() {
    vUv = uv;
    vColor = aColor;
    vArrival = aArrival;
    vec4 worldPos = modelMatrix * instanceMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * viewMatrix * worldPos;
  }
`;

const ARRIVAL_GLOW_FRAGMENT_SHADER = /* glsl */ `
  uniform float uIsLightMode;

  varying vec2 vUv;
  varying vec3 vColor;
  varying vec2 vArrival;

  void main() {
    vec2 p = (vUv - vec2(0.5)) * 2.0;
    float r = length(p);
    if (r > 1.0) discard;

    float flightGlow = vArrival.x;
    float settleT = vArrival.y;
    float edgeFade = 1.0 - smoothstep(0.86, 1.0, r);
    float lightCoreMix = uIsLightMode > 0.5 ? 0.08 : 0.42;
    vec3 glowColor = mix(vColor, vec3(1.0), lightCoreMix);

    float alpha = 0.0;
    vec3 col = glowColor;

    // 1. Soft radial glow while flying that fades smoothly as the node arrives
    if (flightGlow > 0.004) {
      float softHalo = exp(-r * r * 6.2) * flightGlow * (uIsLightMode > 0.5 ? 0.32 : 0.42);
      float coreSpark = exp(-r * r * 22.0) * flightGlow * (uIsLightMode > 0.5 ? 0.22 : 0.42);
      alpha = max(alpha, clamp(softHalo + coreSpark, 0.0, 1.0));
      col = mix(glowColor, vec3(1.0), coreSpark * (uIsLightMode > 0.5 ? 0.14 : 0.62));
    }

    // 2. Soft settle pulse on landing (delicate expanding ring + gentle bloom)
    if (settleT > 0.002 && settleT < 0.998) {
      float env = smoothstep(0.0, 0.14, settleT) * pow(1.0 - settleT, 1.65);
      float ringPos = mix(0.16, 0.88, pow(settleT, 0.72));
      float ring = exp(-pow((r - ringPos) / 0.068, 2.0)) * env * (uIsLightMode > 0.5 ? 0.52 : 0.62);
      float bloom = exp(-r * r * 7.8) * smoothstep(0.0, 0.12, settleT) * pow(1.0 - settleT, 2.2) * (uIsLightMode > 0.5 ? 0.26 : 0.36);
      float settleAlpha = clamp(ring + bloom, 0.0, 1.0);
      vec3 settleCol = mix(vColor, vec3(1.0), uIsLightMode > 0.5 ? 0.04 : 0.32);
      col = mix(col, settleCol, settleAlpha);
      alpha = max(alpha, settleAlpha);
    }

    alpha *= edgeFade;
    if (alpha < 0.005) discard;
    gl_FragColor = vec4(col, alpha);
  }
`;

/**
 * Allocate the 1-draw-call arrival trail LineSegments buffers and 1-draw-call arrival
 * glow / settle pulse InstancedMesh. Caller must dispose via `disposeArrivalVisualResources`.
 */
export function createArrivalVisualResources(): ArrivalVisualResources {
  const maxTrailVertices = ARRIVAL_MAX_ANIMATED_SLOTS * ARRIVAL_TRAIL_SEGMENTS * 2;
  const trailPositions = new Float32Array(maxTrailVertices * 3);
  const trailColors = new Float32Array(maxTrailVertices * 3);
  const trailAlphas = new Float32Array(maxTrailVertices);

  const trailPosAttr = new THREE.BufferAttribute(trailPositions, 3);
  trailPosAttr.setUsage(THREE.DynamicDrawUsage);
  const trailColorAttr = new THREE.BufferAttribute(trailColors, 3);
  trailColorAttr.setUsage(THREE.DynamicDrawUsage);
  const trailAlphaAttr = new THREE.BufferAttribute(trailAlphas, 1);
  trailAlphaAttr.setUsage(THREE.DynamicDrawUsage);

  const trailGeometry = new THREE.BufferGeometry();
  trailGeometry.setAttribute("position", trailPosAttr);
  trailGeometry.setAttribute("aColor", trailColorAttr);
  trailGeometry.setAttribute("aAlpha", trailAlphaAttr);
  trailGeometry.setDrawRange(0, 0);

  const trailMaterial = new THREE.ShaderMaterial({
    vertexShader: ARRIVAL_TRAIL_VERTEX_SHADER,
    fragmentShader: ARRIVAL_TRAIL_FRAGMENT_SHADER,
    transparent: true,
    depthWrite: false,
    depthTest: true,
    blending: THREE.NormalBlending,
  });

  const glowGeometry = new THREE.PlaneGeometry(1, 1);
  const glowColors = new Float32Array(ARRIVAL_MAX_ANIMATED_SLOTS * 3);
  const glowParams = new Float32Array(ARRIVAL_MAX_ANIMATED_SLOTS * 2);
  const glowColorAttr = new THREE.InstancedBufferAttribute(glowColors, 3);
  glowColorAttr.setUsage(THREE.DynamicDrawUsage);
  const glowParamAttr = new THREE.InstancedBufferAttribute(glowParams, 2);
  glowParamAttr.setUsage(THREE.DynamicDrawUsage);
  glowGeometry.setAttribute("aColor", glowColorAttr);
  glowGeometry.setAttribute("aArrival", glowParamAttr);

  const glowMaterial = new THREE.ShaderMaterial({
    vertexShader: ARRIVAL_GLOW_VERTEX_SHADER,
    fragmentShader: ARRIVAL_GLOW_FRAGMENT_SHADER,
    transparent: true,
    depthWrite: false,
    depthTest: true,
    side: THREE.DoubleSide,
    blending: THREE.NormalBlending,
    uniforms: {
      uIsLightMode: { value: 0 },
    },
  });

  const glowMesh = new THREE.InstancedMesh(
    glowGeometry,
    glowMaterial,
    ARRIVAL_MAX_ANIMATED_SLOTS,
  );
  glowMesh.frustumCulled = false;
  glowMesh.renderOrder = 12;
  glowMesh.count = 0;
  glowMesh.visible = false;
  glowMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);

  return {
    trailGeometry,
    trailMaterial,
    trailPositions,
    trailColors,
    trailAlphas,
    trailPosAttr,
    trailColorAttr,
    trailAlphaAttr,
    glowGeometry,
    glowMaterial,
    glowMesh,
    glowColors,
    glowParams,
    glowColorAttr,
    glowParamAttr,
  };
}

export function disposeArrivalVisualResources(res: ArrivalVisualResources): void {
  res.trailGeometry.dispose();
  res.trailMaterial.dispose();
  res.glowMesh.dispose();
  res.glowMaterial.dispose();
  res.glowGeometry.dispose();
}

const BUILTIN_EDGE_VERTEX_SHADER = /* glsl */ `
  attribute float aAlpha;

  varying float vAlpha;

  void main() {
    vAlpha = aAlpha;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const BUILTIN_EDGE_FRAGMENT_SHADER = /* glsl */ `
  uniform vec3 uColor;
  uniform float uOpacity;

  varying float vAlpha;

  void main() {
    float alpha = uOpacity * vAlpha;
    if (alpha < 0.004) discard;
    gl_FragColor = vec4(uColor, alpha);
  }
`;

/**
 * Lightweight built-in edge ShaderMaterial supporting per-edge `aAlpha` fade-in
 * after newly arriving nodes settle, while remaining compatible with `uOpacity`.
 */
export function createBuiltInEdgeMaterial(colorHex: string, opacity: number): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    vertexShader: BUILTIN_EDGE_VERTEX_SHADER,
    fragmentShader: BUILTIN_EDGE_FRAGMENT_SHADER,
    transparent: true,
    depthWrite: false,
    depthTest: true,
    uniforms: {
      uColor: { value: new THREE.Color(colorHex) },
      uOpacity: { value: opacity },
    },
  });
}

export interface StepArrivalsParams {
  state: NodeArrivalState;
  deltaSec: number;
  camera: THREE.Camera;
  fallbackDepth: number;
  viewportHeight: number;
  isLightMode: boolean;
  positions: Float32Array;
  colors: Float32Array;
  sizes: Float32Array;
  resources: ArrivalVisualResources;
  /** Output array populated with node indices whose position or opacity changed this frame. */
  outTouchedIndices: number[];
}

export interface StepArrivalsResult {
  positionsChanged: boolean;
  opacityChanged: boolean;
  anyLanded: boolean;
  trailVertexCount: number;
  glowInstanceCount: number;
}

const scratchGlowMatrix = new THREE.Matrix4();
const scratchGlowPos = new THREE.Vector3();
const scratchGlowScale = new THREE.Vector3();

/**
 * Advance all active node arrivals by `deltaSec`, updating `positions`, trail buffers,
 * and glow/settle billboard instances in place with zero per-frame allocations.
 */
export function stepNodeArrivals({
  state,
  deltaSec,
  camera,
  fallbackDepth,
  viewportHeight,
  isLightMode,
  positions,
  colors,
  sizes,
  resources,
  outTouchedIndices,
}: StepArrivalsParams): StepArrivalsResult {
  outTouchedIndices.length = 0;

  if (state.byId.size === 0) {
    if (resources.glowMesh.visible) {
      resources.glowMesh.visible = false;
      resources.glowMesh.count = 0;
    }
    if (resources.trailGeometry.drawRange.count !== 0) {
      resources.trailGeometry.setDrawRange(0, 0);
    }
    return {
      positionsChanged: false,
      opacityChanged: false,
      anyLanded: false,
      trailVertexCount: 0,
      glowInstanceCount: 0,
    };
  }

  let cameraMatrixUpdated = false;
  let positionsChanged = false;
  let opacityChanged = false;
  let anyLanded = false;
  let trailVertexCursor = 0;
  let glowCursor = 0;

  const isPerspective = camera instanceof THREE.PerspectiveCamera;
  const fovRad = isPerspective
    ? THREE.MathUtils.degToRad(camera.fov)
    : THREE.MathUtils.degToRad(55);
  const zoom = isPerspective ? Math.max(0.05, camera.zoom) : 1;
  const pxToWorldFactor =
    (2 * Math.tan(fovRad * 0.5) * ARRIVAL_GLOW_SCREEN_PX) /
    (Math.max(200, viewportHeight) * zoom);

  const {
    trailPositions,
    trailColors,
    trailAlphas,
    trailPosAttr,
    trailColorAttr,
    trailAlphaAttr,
    trailGeometry,
    glowMesh,
    glowMaterial,
    glowColors,
    glowParams,
    glowColorAttr,
    glowParamAttr,
  } = resources;

  if (glowMaterial.uniforms.uIsLightMode) {
    glowMaterial.uniforms.uIsLightMode.value = isLightMode ? 1 : 0;
  }

  const maxTrailVertices = ARRIVAL_MAX_ANIMATED_SLOTS * ARRIVAL_TRAIL_SEGMENTS * 2;
  const postArriveWindow = Math.max(ARRIVAL_SETTLE_SEC, ARRIVAL_EDGE_FADE_SEC);

  for (const [id, entry] of state.byId.entries()) {
    entry.elapsedSec += deltaSec;
    const idx = entry.nodeIdx;
    const i3 = idx * 3;
    const prevOpacity = entry.nodeOpacity;
    const localTime = entry.elapsedSec - entry.delaySec;

    if (localTime < 0) {
      // Waiting for batch stagger delay: stay invisible
      if (entry.nodeOpacity !== 0) {
        entry.nodeOpacity = 0;
        opacityChanged = true;
        outTouchedIndices.push(idx);
      }
      entry.edgeAlpha = 0;
      continue;
    }

    if (entry.kind === "fade") {
      const fadeDur = Math.max(0.05, entry.durationSec);
      if (localTime < fadeDur) {
        const nextOp = smoothstep(0, 1, localTime / fadeDur);
        if (Math.abs(nextOp - prevOpacity) > 0.001) {
          entry.nodeOpacity = nextOp;
          opacityChanged = true;
          outTouchedIndices.push(idx);
        }
        entry.edgeAlpha = 0;
      } else {
        if (!entry.landed) {
          entry.landed = true;
          anyLanded = true;
        }
        if (entry.nodeOpacity !== 1) {
          entry.nodeOpacity = 1;
          opacityChanged = true;
          outTouchedIndices.push(idx);
        }
        const edgeElapsed = localTime - fadeDur;
        if (edgeElapsed < ARRIVAL_EDGE_FADE_SEC) {
          entry.edgeAlpha = smoothstep(0, 1, edgeElapsed / ARRIVAL_EDGE_FADE_SEC);
        } else {
          entry.edgeAlpha = 1;
          state.byId.delete(id);
          state.byIndex.delete(idx);
        }
      }
      continue;
    }

    // Flying node
    if (!entry.spawnComputed) {
      if (!cameraMatrixUpdated) {
        camera.updateMatrixWorld();
        cameraMatrixUpdated = true;
      }
      computeOffscreenSpawnPoint(entry, camera, fallbackDepth);
    }

    const flightDur = Math.max(0.1, entry.durationSec);
    const isVisibleNode = (sizes[idx] ?? 0) > 0.0001;

    if (localTime < flightDur) {
      const rawT = localTime / flightDur;
      const u = easeOutArrival(rawT);
      const dx = entry.targetX - entry.spawnX;
      const dy = entry.targetY - entry.spawnY;
      const dz = entry.targetZ - entry.spawnZ;
      const curX = entry.spawnX + dx * u;
      const curY = entry.spawnY + dy * u;
      const curZ = entry.spawnZ + dz * u;

      positions[i3] = curX;
      positions[i3 + 1] = curY;
      positions[i3 + 2] = curZ;
      positionsChanged = true;

      const nextOp = smoothstep(0, 0.08, rawT);
      if (Math.abs(nextOp - prevOpacity) > 0.001) {
        entry.nodeOpacity = nextOp;
        opacityChanged = true;
      }
      entry.edgeAlpha = 0;
      outTouchedIndices.push(idx);

      if (isVisibleNode) {
        const baseR = colors[i3] ?? 0.35;
        const baseG = colors[i3 + 1] ?? 0.58;
        const baseB = colors[i3 + 2] ?? 1.0;

        // Faint comet trail along the analytical ease-out curve (naturally contracts & fades on arrival)
        const trailEnv = smoothstep(0, 0.07, rawT) * Math.pow(1 - rawT, 1.45);
        const peakTrailAlpha = (isLightMode ? 0.32 : 0.44) * trailEnv;
        if (
          peakTrailAlpha > 0.005 &&
          trailVertexCursor + ARRIVAL_TRAIL_SEGMENTS * 2 <= maxTrailVertices
        ) {
          const trailR = isLightMode ? baseR * 0.88 : baseR + (1 - baseR) * 0.34;
          const trailG = isLightMode ? baseG * 0.88 : baseG + (1 - baseG) * 0.34;
          const trailB = isLightMode ? baseB * 0.88 : baseB + (1 - baseB) * 0.34;

          for (let s = 0; s < ARRIVAL_TRAIL_SEGMENTS; s += 1) {
            const frac0 = s / ARRIVAL_TRAIL_SEGMENTS;
            const frac1 = (s + 1) / ARRIVAL_TRAIL_SEGMENTS;
            const t0 = Math.max(0, rawT - frac0 * ARRIVAL_TRAIL_TIME_SPAN);
            const t1 = Math.max(0, rawT - frac1 * ARRIVAL_TRAIL_TIME_SPAN);
            const u0 = easeOutArrival(t0);
            const u1 = easeOutArrival(t1);

            const a0 = peakTrailAlpha * Math.pow(1 - frac0, 1.6);
            const a1 = peakTrailAlpha * Math.pow(1 - frac1, 1.6);

            const v0 = trailVertexCursor;
            const v1 = trailVertexCursor + 1;
            const v03 = v0 * 3;
            const v13 = v1 * 3;

            trailPositions[v03] = entry.spawnX + dx * u0;
            trailPositions[v03 + 1] = entry.spawnY + dy * u0;
            trailPositions[v03 + 2] = entry.spawnZ + dz * u0;
            trailPositions[v13] = entry.spawnX + dx * u1;
            trailPositions[v13 + 1] = entry.spawnY + dy * u1;
            trailPositions[v13 + 2] = entry.spawnZ + dz * u1;

            trailColors[v03] = trailR;
            trailColors[v03 + 1] = trailG;
            trailColors[v03 + 2] = trailB;
            trailColors[v13] = trailR;
            trailColors[v13 + 1] = trailG;
            trailColors[v13 + 2] = trailB;

            trailAlphas[v0] = a0;
            trailAlphas[v1] = a1;
            trailVertexCursor += 2;
          }
        }

        // Soft radial glow around the flying node that fades on arrival
        const flightGlow = smoothstep(0, 0.1, rawT) * Math.pow(1 - rawT, 1.35);
        if (flightGlow > 0.006 && glowCursor < ARRIVAL_MAX_ANIMATED_SLOTS) {
          scratchGlowPos.set(curX, curY, curZ);
          const dist = Math.max(1, scratchGlowPos.distanceTo(camera.position));
          const worldScale = Math.max(3.6, Math.min(28, dist * pxToWorldFactor * 0.82));
          scratchGlowScale.set(worldScale, worldScale, 1);
          scratchGlowMatrix.compose(scratchGlowPos, camera.quaternion, scratchGlowScale);
          glowMesh.setMatrixAt(glowCursor, scratchGlowMatrix);

          const g3 = glowCursor * 3;
          glowColors[g3] = baseR;
          glowColors[g3 + 1] = baseG;
          glowColors[g3 + 2] = baseB;
          const g2 = glowCursor * 2;
          glowParams[g2] = flightGlow;
          glowParams[g2 + 1] = 0;
          glowCursor += 1;
        }
      }
      continue;
    }

    // Node has arrived at its destination!
    const postTime = localTime - flightDur;
    if (!entry.landed) {
      positions[i3] = entry.targetX;
      positions[i3 + 1] = entry.targetY;
      positions[i3 + 2] = entry.targetZ;
      positionsChanged = true;
      entry.landed = true;
      anyLanded = true;
      if (entry.nodeOpacity !== 1) {
        entry.nodeOpacity = 1;
        opacityChanged = true;
      }
      outTouchedIndices.push(idx);
    } else if (entry.nodeOpacity !== 1) {
      entry.nodeOpacity = 1;
      opacityChanged = true;
      outTouchedIndices.push(idx);
    }

    // Soft settle pulse right after landing
    if (
      postTime < ARRIVAL_SETTLE_SEC &&
      isVisibleNode &&
      glowCursor < ARRIVAL_MAX_ANIMATED_SLOTS
    ) {
      const settleT = postTime / ARRIVAL_SETTLE_SEC;
      scratchGlowPos.set(entry.targetX, entry.targetY, entry.targetZ);
      const dist = Math.max(1, scratchGlowPos.distanceTo(camera.position));
      const worldScale = Math.max(4.4, Math.min(34, dist * pxToWorldFactor));
      scratchGlowScale.set(worldScale, worldScale, 1);
      scratchGlowMatrix.compose(scratchGlowPos, camera.quaternion, scratchGlowScale);
      glowMesh.setMatrixAt(glowCursor, scratchGlowMatrix);

      const g3 = glowCursor * 3;
      glowColors[g3] = colors[i3] ?? 0.35;
      glowColors[g3 + 1] = colors[i3 + 1] ?? 0.58;
      glowColors[g3 + 2] = colors[i3 + 2] ?? 1.0;
      const g2 = glowCursor * 2;
      glowParams[g2] = 0;
      glowParams[g2 + 1] = settleT;
      glowCursor += 1;
    }

    // Connected edges fade in smoothly after landing
    if (postTime < ARRIVAL_EDGE_FADE_SEC) {
      entry.edgeAlpha = smoothstep(0, 1, postTime / ARRIVAL_EDGE_FADE_SEC);
    } else {
      entry.edgeAlpha = 1;
    }

    if (postTime >= postArriveWindow) {
      entry.edgeAlpha = 1;
      state.byId.delete(id);
      state.byIndex.delete(idx);
      state.activeFlyCount = Math.max(0, state.activeFlyCount - 1);
    }
  }

  // Commit trail draw range & dirty flags
  trailGeometry.setDrawRange(0, trailVertexCursor);
  if (trailVertexCursor > 0) {
    trailPosAttr.needsUpdate = true;
    trailColorAttr.needsUpdate = true;
    trailAlphaAttr.needsUpdate = true;
  }

  // Commit glow/settle billboard instances
  glowMesh.count = glowCursor;
  glowMesh.visible = glowCursor > 0;
  if (glowCursor > 0) {
    glowMesh.instanceMatrix.needsUpdate = true;
    glowColorAttr.needsUpdate = true;
    glowParamAttr.needsUpdate = true;
  }

  return {
    positionsChanged,
    opacityChanged,
    anyLanded,
    trailVertexCount: trailVertexCursor,
    glowInstanceCount: glowCursor,
  };
}

export interface EdgeArrivalBundle {
  geometry: THREE.BufferGeometry;
  posArray: Float32Array;
  posAttr: THREE.BufferAttribute;
  /** Optional static coordinates for edges whose endpoints include non-node anchors. */
  basePositions?: Float32Array;
  alphaArray: Float32Array;
  alphaAttr: THREE.BufferAttribute;
  colorArray: Float32Array | null;
  colorAttr: THREE.BufferAttribute | null;
  baseColor: THREE.Color;
  /** Interleaved `[srcNodeIdx, dstNodeIdx, ...]` (`-1` for non-node virtual anchors). */
  pairs: Int32Array;
  /** Number of active edges inside reusable over-allocated typed arrays. */
  edgeCount: number;
  hasDimmedEdges: boolean;
}

/**
 * Keep per-edge arrival alpha (and custom-shader segment visibility) synchronized with
 * `state`. Edges touching any still-arriving node stay hidden (`0`) until both endpoints
 * have arrived, then fade in smoothly (`0 -> 1`).
 */
export function syncEdgeArrivalAlphas(
  bundle: EdgeArrivalBundle | null,
  state: NodeArrivalState,
  liveNodePositions: Float32Array,
  bgColor: THREE.Color,
): void {
  if (!bundle || bundle.edgeCount <= 0) return;
  if (state.byId.size === 0 && !bundle.hasDimmedEdges) return;

  const {
    pairs,
    posArray,
    posAttr,
    basePositions,
    alphaArray,
    alphaAttr,
    colorArray,
    colorAttr,
    baseColor,
    edgeCount,
  } = bundle;
  let alphaDirty = false;
  let posDirty = false;
  let colorDirty = false;
  let anyDimmed = false;

  for (let e = 0; e < edgeCount; e += 1) {
    const e2 = e * 2;
    const srcIdx = pairs[e2] ?? -1;
    const dstIdx = pairs[e2 + 1] ?? -1;
    const aSrc = srcIdx >= 0 ? getNodeArrivalEdgeAlpha(state, srcIdx) : 1;
    const aDst = dstIdx >= 0 ? getNodeArrivalEdgeAlpha(state, dstIdx) : 1;
    const edgeAlpha = aSrc < aDst ? aSrc : aDst;

    if (edgeAlpha < 0.999) {
      anyDimmed = true;
    }

    const prevAlpha = alphaArray[e2] ?? 1;
    if (
      Math.abs(edgeAlpha - prevAlpha) > 0.001 ||
      (edgeAlpha >= 1 && prevAlpha < 1) ||
      (edgeAlpha <= 0 && prevAlpha > 0)
    ) {
      alphaArray[e2] = edgeAlpha;
      alphaArray[e2 + 1] = edgeAlpha;
      alphaDirty = true;

      if (colorArray && colorAttr) {
        const e6 = e * 6;
        if (edgeAlpha <= 0.004) {
          posArray[e6] = 0;
          posArray[e6 + 1] = 0;
          posArray[e6 + 2] = 0;
          posArray[e6 + 3] = 0;
          posArray[e6 + 4] = 0;
          posArray[e6 + 5] = 0;
          posDirty = true;
        } else {
          if (basePositions) {
            posArray[e6] = basePositions[e6] ?? 0;
            posArray[e6 + 1] = basePositions[e6 + 1] ?? 0;
            posArray[e6 + 2] = basePositions[e6 + 2] ?? 0;
            posArray[e6 + 3] = basePositions[e6 + 3] ?? 0;
            posArray[e6 + 4] = basePositions[e6 + 4] ?? 0;
            posArray[e6 + 5] = basePositions[e6 + 5] ?? 0;
          } else if (srcIdx >= 0 && dstIdx >= 0) {
            const s3 = srcIdx * 3;
            const d3 = dstIdx * 3;
            posArray[e6] = liveNodePositions[s3] ?? 0;
            posArray[e6 + 1] = liveNodePositions[s3 + 1] ?? 0;
            posArray[e6 + 2] = liveNodePositions[s3 + 2] ?? 0;
            posArray[e6 + 3] = liveNodePositions[d3] ?? 0;
            posArray[e6 + 4] = liveNodePositions[d3 + 1] ?? 0;
            posArray[e6 + 5] = liveNodePositions[d3 + 2] ?? 0;
          }
          posDirty = true;
        }

        const cr = bgColor.r + (baseColor.r - bgColor.r) * edgeAlpha;
        const cg = bgColor.g + (baseColor.g - bgColor.g) * edgeAlpha;
        const cb = bgColor.b + (baseColor.b - bgColor.b) * edgeAlpha;
        colorArray[e6] = cr;
        colorArray[e6 + 1] = cg;
        colorArray[e6 + 2] = cb;
        colorArray[e6 + 3] = cr;
        colorArray[e6 + 4] = cg;
        colorArray[e6 + 5] = cb;
        colorDirty = true;
      }
    }
  }

  if (alphaDirty) {
    alphaAttr.clearUpdateRanges();
    alphaAttr.addUpdateRange(0, edgeCount * 2);
    alphaAttr.needsUpdate = true;
  }
  if (posDirty) {
    posAttr.clearUpdateRanges();
    posAttr.addUpdateRange(0, edgeCount * 6);
    posAttr.needsUpdate = true;
  }
  if (colorDirty && colorAttr) {
    colorAttr.clearUpdateRanges();
    colorAttr.addUpdateRange(0, edgeCount * 6);
    colorAttr.needsUpdate = true;
  }
  bundle.hasDimmedEdges = anyDimmed;
}

