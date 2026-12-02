import * as THREE from "three";
import { formatMemoryTitlePreview } from "@/lib/format";
import { toLuminousPulseHex } from "@/lib/pulseColors";
import type { ThemeManifest, Uuid } from "@/types/contracts";

/** Smooth ease-in duration (s) for spotlight dim, halo, and floating label. */
export const SPOTLIGHT_FADE_IN_SEC = 0.32;
/** Smooth ease-out duration (s) after the ~4 s spotlight hold finishes. */
export const SPOTLIGHT_FADE_OUT_SEC = 0.9;
/** Target opacity multiplier (~25%) for non-focused nodes during a spotlight. */
export const SPOTLIGHT_DIM_OPACITY = 0.25;
/** Maximum individual floating labels rendered simultaneously before collapsing to a group badge. */
export const MAX_INDIVIDUAL_SPOTLIGHT_LABELS = 3;

export interface SpotlightEnvelope {
  active: boolean;
  /** 0..1 weight applied to dim the rest of the graph to ~25%. */
  dimWeight: number;
  /** 0..1 opacity multiplier for the 3D pulsing ring/halo. */
  haloOpacity: number;
  /** 0..1 opacity multiplier for the floating short-title label(s). */
  labelOpacity: number;
}

function cubicSmoothstep01(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return c * c * (3 - 2 * c);
}

/**
 * Compute smooth, never-instant spotlight fade-in -> ~4 s hold -> ease-back envelope.
 */
export function computeSpotlightEnvelope(
  elapsedSec: number,
  holdSec: number,
): SpotlightEnvelope {
  const safeHold = Math.max(0.8, holdSec);
  const totalSec = safeHold + SPOTLIGHT_FADE_OUT_SEC;

  if (elapsedSec < 0 || elapsedSec >= totalSec) {
    return { active: false, dimWeight: 0, haloOpacity: 0, labelOpacity: 0 };
  }

  let weight: number;
  if (elapsedSec < SPOTLIGHT_FADE_IN_SEC) {
    weight = cubicSmoothstep01(elapsedSec / SPOTLIGHT_FADE_IN_SEC);
  } else if (elapsedSec <= safeHold) {
    weight = 1;
  } else {
    const outProgress = (elapsedSec - safeHold) / SPOTLIGHT_FADE_OUT_SEC;
    weight = 1 - cubicSmoothstep01(outProgress);
  }

  return {
    active: true,
    dimWeight: weight,
    haloOpacity: weight,
    labelOpacity: weight,
  };
}

/**
 * Extract a crisp, human-readable short title for a 3D floating spotlight label.
 */
export function extractShortNodeTitle(preview: string, maxChars = 42): string {
  const clean = formatMemoryTitlePreview(preview);
  if (clean.length <= maxChars) return clean;
  const slice = clean.slice(0, maxChars - 1);
  const lastSpace = slice.lastIndexOf(" ");
  const cut = lastSpace >= Math.floor(maxChars * 0.55) ? slice.slice(0, lastSpace) : slice;
  return `${cut.trimEnd()}…`;
}

/**
 * Resolve a high-contrast theme-aware accent hex for the focus spotlight ring & label dot.
 */
export function resolveSpotlightAccentHex(
  manifest: ThemeManifest,
  overrideHex?: string,
): string {
  const isLightMode = manifest.ui?.mode === "light";
  if (overrideHex && overrideHex.trim().length > 0) {
    return isLightMode ? overrideHex : toLuminousPulseHex(overrideHex, 0.35);
  }
  const base = isLightMode
    ? (manifest.ui?.accent ?? "#0047AB")
    : (manifest.palette.pulse_read || manifest.ui?.accent || "#79A8FF");
  return isLightMode ? base : toLuminousPulseHex(base, 0.38);
}

export interface SpotlightLabelDescriptor {
  id: string;
  /** Node ID for individual labels, or null when representing a group centroid badge. */
  nodeId: Uuid | null;
  title: string;
  subtitle?: string;
  accentHex: string;
}

export interface ProjectedSpotlightLabel {
  id: string;
  /** Whole-pixel X coordinate inside the 3D canvas container. */
  x: number;
  /** Whole-pixel Y coordinate inside the 3D canvas container (anchor point above the node). */
  y: number;
  /** 0..1 eased opacity (0 when behind camera or faded out). */
  opacity: number;
  /** Subtle eased vertical lift in px (0 when prefers-reduced-motion is active). */
  liftPx: number;
}

const SPOTLIGHT_RING_VERTEX_SHADER = /* glsl */ `
  varying vec2 vUv;

  void main() {
    vUv = uv;
    vec4 worldPos = modelMatrix * instanceMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * viewMatrix * worldPos;
  }
`;

const SPOTLIGHT_RING_FRAGMENT_SHADER = /* glsl */ `
  uniform float uTime;
  uniform float uOpacity;
  uniform float uReducedMotion;
  uniform float uIsLightMode;
  uniform vec3 uColor;

  varying vec2 vUv;

  void main() {
    vec2 p = (vUv - vec2(0.5)) * 2.0;
    float r = length(p);
    if (r > 1.0 || uOpacity <= 0.004) discard;

    // Subtle luminous core highlight that stays legible on both dark & light themes
    vec3 highlightCore = mix(uColor, vec3(1.0), uIsLightMode > 0.5 ? 0.12 : 0.42);
    vec3 ringTint = mix(uColor, vec3(1.0), uIsLightMode > 0.5 ? 0.0 : 0.24);

    // Soft radial halo behind the target node
    float halo = exp(-r * r * 5.2) * (uIsLightMode > 0.5 ? 0.34 : 0.48);

    float ringAlpha = 0.0;
    vec3 col = uColor;

    if (uReducedMotion > 0.5) {
      // Calm, steady double-ring reticle (zero oscillation / strobing)
      float primaryRing = exp(-pow((r - 0.38) / 0.052, 2.0));
      float outerHaloRing = exp(-pow((r - 0.64) / 0.042, 2.0)) * 0.55;
      ringAlpha = clamp(primaryRing * 0.96 + outerHaloRing, 0.0, 1.0);
      col = mix(uColor, highlightCore, clamp(primaryRing * 0.65, 0.0, 1.0));
    } else {
      // Gently pulsing primary ring + two staggered expanding sonar ripples
      float breathe = 0.5 + 0.5 * sin(uTime * 3.8);
      float primaryRadius = 0.33 + breathe * 0.055;
      float primaryRing = exp(-pow((r - primaryRadius) / 0.048, 2.0)) * (0.82 + 0.18 * breathe);

      float phase1 = fract(uTime * 0.62);
      float ripple1Pos = mix(0.24, 0.95, pow(phase1, 0.78));
      float ripple1Env = smoothstep(0.0, 0.12, phase1) * pow(1.0 - phase1, 1.35);
      float ripple1 = exp(-pow((r - ripple1Pos) / 0.038, 2.0)) * ripple1Env * 0.9;

      float phase2 = fract(uTime * 0.62 + 0.5);
      float ripple2Pos = mix(0.24, 0.95, pow(phase2, 0.78));
      float ripple2Env = smoothstep(0.0, 0.12, phase2) * pow(1.0 - phase2, 1.35);
      float ripple2 = exp(-pow((r - ripple2Pos) / 0.036, 2.0)) * ripple2Env * 0.78;

      float ripples = clamp(ripple1 + ripple2, 0.0, 1.0);
      ringAlpha = clamp(primaryRing + ripples, 0.0, 1.0);
      col = mix(uColor, ringTint, clamp(ripples * 0.6, 0.0, 1.0));
      col = mix(col, highlightCore, clamp(primaryRing * 0.72, 0.0, 1.0));
    }

    float edgeFade = 1.0 - smoothstep(0.88, 1.0, r);
    float alpha = clamp(max(halo, ringAlpha), 0.0, 1.0) * edgeFade * uOpacity;
    if (alpha < 0.01) discard;

    gl_FragColor = vec4(col, alpha);
  }
`;

/**
 * Create a lightweight billboard ShaderMaterial for the 1-draw-call spotlight ring InstancedMesh.
 * Works identically on Eco/Balanced/Ultra, dark/light themes, and respects `prefers-reduced-motion`.
 * Caller must dispose on unmount.
 */
export function createSpotlightRingMaterial(
  colorHex: string,
  isLightMode: boolean,
): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    vertexShader: SPOTLIGHT_RING_VERTEX_SHADER,
    fragmentShader: SPOTLIGHT_RING_FRAGMENT_SHADER,
    transparent: true,
    depthTest: false,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.NormalBlending,
    uniforms: {
      uTime: { value: 0 },
      uOpacity: { value: 0 },
      uReducedMotion: { value: 0 },
      uIsLightMode: { value: isLightMode ? 1 : 0 },
      uColor: { value: new THREE.Color(colorHex) },
    },
  });
}
