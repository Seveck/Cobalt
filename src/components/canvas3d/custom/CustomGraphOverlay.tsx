/**
 * Custom graph chrome (v1.25.0): guides (dividers, axes, rings, orbits, branches, pair links),
 * text labels and counted bubbles, drawn on top of the nodes the scene already positions.
 *
 * It fades in once the nodes have mostly arrived and fades out when the graph closes (the last
 * layout is kept until the fade ends), so nothing pops in or out.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { useFrame, type ThreeEvent } from "@react-three/fiber";
import * as THREE from "three";
import type { CustomBubble, CustomGraphLayout, CustomLabel, Vec3 } from "./types";

const FADE_IN_DELAY_SEC = 0.55;
const FADE_SEC = 0.7;
/** World units per canvas pixel of label text. */
const LABEL_WORLD_PER_PX = 0.075;
/** Smallest on-screen height of a label (px) and the most it may grow to reach it. */
const MIN_LABEL_PX = 14;
const MAX_LABEL_BOOST = 8;

function cssColor(name: string, fallback: string): string {
  if (typeof document === "undefined") return fallback;
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return v || fallback;
}

function labelFontPx(kind: CustomLabel["kind"]): number {
  switch (kind) {
    case "row":
    case "column":
      return 30;
    case "group":
      return 26;
    case "bubble":
      return 24;
    default:
      return 24;
  }
}

/** Canvas-texture sprite for one label (no network fonts: works offline). */
function makeLabelSprite(label: CustomLabel, ink: string): THREE.Sprite {
  const fontPx = labelFontPx(label.kind);
  const font = `${label.kind === "row" || label.kind === "column" ? 600 : 500} ${fontPx}px "Geist Sans", "Geist", system-ui, sans-serif`;
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  const text = label.text.length > 48 ? `${label.text.slice(0, 47)}…` : label.text;
  let width = fontPx * text.length * 0.6;
  if (ctx) {
    ctx.font = font;
    width = ctx.measureText(text).width;
  }
  const pad = Math.ceil(fontPx * 0.4);
  canvas.width = Math.ceil(width + pad * 2);
  canvas.height = Math.ceil(fontPx * 1.5);
  if (ctx) {
    ctx.font = font;
    ctx.textBaseline = "middle";
    ctx.fillStyle = label.color || ink;
    ctx.fillText(text, pad, canvas.height / 2);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.minFilter = THREE.LinearFilter;
  const material = new THREE.SpriteMaterial({
    map: texture,
    transparent: true,
    depthWrite: false,
    opacity: 0,
  });
  const sprite = new THREE.Sprite(material);
  const w = canvas.width * LABEL_WORLD_PER_PX;
  const h = canvas.height * LABEL_WORLD_PER_PX;
  sprite.scale.set(w, h, 1);
  // Anchor: left-aligned text starts at the position, right-aligned ends there.
  sprite.center.set(label.align === "left" ? 0 : label.align === "right" ? 1 : 0.5, 0.5);
  sprite.position.set(label.position[0], label.position[1], label.position[2]);
  sprite.renderOrder = 20;
  return sprite;
}

/** Counted bubble: a soft disc with "+N". */
function makeBubbleSprite(bubble: CustomBubble, ink: string, fill: string): THREE.Sprite {
  const size = 128;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    ctx.beginPath();
    ctx.arc(size / 2, size / 2, size / 2 - 4, 0, Math.PI * 2);
    ctx.fillStyle = bubble.color || fill;
    ctx.globalAlpha = 0.28;
    ctx.fill();
    ctx.globalAlpha = 0.9;
    ctx.lineWidth = 3;
    ctx.strokeStyle = bubble.color || ink;
    ctx.stroke();
    ctx.globalAlpha = 1;
    ctx.fillStyle = ink;
    ctx.font = `600 34px "Geist Mono", ui-monospace, monospace`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(`+${bubble.count}`, size / 2, size / 2);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  const sprite = new THREE.Sprite(
    new THREE.SpriteMaterial({ map: texture, transparent: true, depthWrite: false, opacity: 0 }),
  );
  const d = Math.max(3, bubble.radius * 2);
  sprite.scale.set(d, d, 1);
  sprite.position.set(bubble.position[0], bubble.position[1], bubble.position[2]);
  sprite.renderOrder = 21;
  sprite.userData.group = bubble.group;
  return sprite;
}

function disposeSprite(sprite: THREE.Sprite) {
  sprite.material.map?.dispose();
  sprite.material.dispose();
}

interface Built {
  group: THREE.Group;
  materials: Array<THREE.Material & { opacity: number }>;
  baseOpacity: number[];
  /** Labels that travel with an orbiting planet: sprite, angle-0 position, angular speed. */
  orbiting: Array<{ sprite: THREE.Sprite; base: Vec3; speed: number }>;
  /** Every label with its world size, to keep a readable size on screen. */
  labels: Array<{ sprite: THREE.Sprite; w: number; h: number }>;
  flat: boolean;
  dispose: () => void;
}

/** Soft radial glow for the sun's halo. */
function makeGlowTexture(color: string): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    g.addColorStop(0, color);
    g.addColorStop(0.35, color);
    g.addColorStop(1, "rgba(0,0,0,0)");
    ctx.globalAlpha = 0.55;
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, size, size);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

function build(layout: CustomGraphLayout): Built {
  const ink = cssColor("--color-bone", "#e8e6e1");
  const rule = cssColor("--color-rule-strong", "#363c4a");
  const fill = cssColor("--color-surface-3", "#1f232c");
  const group = new THREE.Group();
  const materials: Built["materials"] = [];
  const baseOpacity: number[] = [];
  const sprites: THREE.Sprite[] = [];
  const extraDisposals: Array<() => void> = [];

  // Structure (dividers, axes, orbits…) and links between related memories, as two batches:
  // links are fainter and tinted with the accent so they read as relations, not grid.
  const batches: Array<{ guides: CustomGraphLayout["guides"]; color: string; opacity: number }> = [
    { guides: layout.guides.filter((g) => g.kind !== "link" && g.kind !== "shape"), color: rule, opacity: 0.85 },
    {
      guides: layout.guides.filter((g) => g.kind === "link"),
      color: cssColor("--color-cobalt-ink", "#79a8ff"),
      opacity: 0.32,
    },
  ];
  // Scene decorations: one batch per color (cars, lights, trees keep their own colors).
  const decorations = new Map<string, CustomGraphLayout["guides"]>();
  for (const g of layout.guides) {
    if (g.kind !== "shape") continue;
    const key = g.color || cssColor("--color-bone-muted", "#a4a096");
    const list = decorations.get(key);
    if (list) list.push(g);
    else decorations.set(key, [g]);
  }
  for (const [color, guides] of decorations) batches.push({ guides, color, opacity: 0.9 });
  for (const batch of batches) {
    if (batch.guides.length === 0) continue;
    const pts = new Float32Array(batch.guides.length * 6);
    batch.guides.forEach((g, i) => {
      pts.set([...g.from, ...g.to], i * 6);
    });
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(pts, 3));
    const material = new THREE.LineBasicMaterial({
      color: new THREE.Color(batch.color),
      transparent: true,
      opacity: 0,
      depthWrite: false,
    });
    const lines = new THREE.LineSegments(geometry, material);
    lines.renderOrder = 10;
    lines.frustumCulled = false;
    group.add(lines);
    materials.push(material);
    baseOpacity.push(batch.opacity);
  }
  const labelSprites: THREE.Sprite[] = [];
  for (const label of layout.labels) {
    const sprite = makeLabelSprite(label, ink);
    sprites.push(sprite);
    labelSprites.push(sprite);
    group.add(sprite);
    materials.push(sprite.material);
    baseOpacity.push(label.kind === "group" || label.kind === "bubble" ? 0.75 : 0.95);
  }
  const orbiting: Built["orbiting"] = [];
  for (const orbital of layout.orbitals ?? []) {
    for (const i of orbital.labels) {
      const sprite = labelSprites[i];
      const label = layout.labels[i];
      if (sprite && label) orbiting.push({ sprite, base: label.position, speed: orbital.speed });
    }
  }
  if (layout.sun) {
    // The sun: a bright core and a soft halo, in the theme's warm accent.
    const sunColor = layout.sun.color || cssColor("--color-ochre", "#d4a359");
    const coreMaterial = new THREE.MeshBasicMaterial({
      color: new THREE.Color(sunColor),
      transparent: true,
      opacity: 0,
      depthWrite: false,
    });
    const core = new THREE.Mesh(new THREE.SphereGeometry(layout.sun.radius, 32, 24), coreMaterial);
    core.renderOrder = 9;
    group.add(core);
    materials.push(coreMaterial);
    baseOpacity.push(0.95);
    const glowTexture = makeGlowTexture(sunColor);
    const glowMaterial = new THREE.SpriteMaterial({
      map: glowTexture,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      opacity: 0,
    });
    const glow = new THREE.Sprite(glowMaterial);
    const d = layout.sun.radius * 6;
    glow.scale.set(d, d, 1);
    glow.renderOrder = 8;
    group.add(glow);
    materials.push(glowMaterial);
    baseOpacity.push(1);
    extraDisposals.push(() => {
      core.geometry.dispose();
      coreMaterial.dispose();
      glowTexture.dispose();
      glowMaterial.dispose();
    });
  }
  for (const bubble of layout.bubbles) {
    const sprite = makeBubbleSprite(bubble, ink, fill);
    sprites.push(sprite);
    group.add(sprite);
    materials.push(sprite.material);
    baseOpacity.push(1);
  }
  return {
    group,
    materials,
    baseOpacity,
    orbiting,
    labels: labelSprites.map((sprite) => ({ sprite, w: sprite.scale.x, h: sprite.scale.y })),
    flat: layout.flat,
    dispose: () => {
      for (const d of extraDisposals) d();
      for (const s of sprites) disposeSprite(s);
      group.traverse((o) => {
        if (o instanceof THREE.LineSegments) {
          o.geometry.dispose();
          (o.material as THREE.Material).dispose();
        }
      });
    },
  };
}

export interface CustomGraphOverlayProps {
  layout: CustomGraphLayout | null;
  /** Changes when a different graph is shown (restarts the fade-in). */
  layoutKey: string | null;
  reducedMotion: boolean;
  onBubbleClick?: (group: number) => void;
  /** Keeps the demand-driven render loop running while fading. */
  wake: () => void;
  /** Orbit time shared with the scene (solar system), so labels move with their planets. */
  orbitClock?: { current: { time: number } };
}

export function CustomGraphOverlay({
  layout,
  layoutKey,
  reducedMotion,
  onBubbleClick,
  wake,
  orbitClock,
}: CustomGraphOverlayProps) {
  // Keep the last layout while it fades out after closing.
  const [shown, setShown] = useState<{ layout: CustomGraphLayout; key: string } | null>(null);
  const fade = useRef({ value: 0, target: 0, delay: 0 });

  useEffect(() => {
    if (layout && layoutKey) {
      setShown({ layout, key: layoutKey });
      fade.current.target = 1;
      fade.current.delay = reducedMotion ? 0 : FADE_IN_DELAY_SEC;
      if (shown?.key !== layoutKey) fade.current.value = 0;
    } else {
      fade.current.target = 0;
      fade.current.delay = 0;
    }
    wake();
    // `shown` intentionally omitted: only the incoming layout drives the fade.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layout, layoutKey, reducedMotion, wake]);

  const built = useMemo(() => (shown ? build(shown.layout) : null), [shown]);
  useEffect(() => () => built?.dispose(), [built]);

  const labelPos = useMemo(() => new THREE.Vector3(), []);
  useFrame((state, rawDelta) => {
    if (!built) return;
    // Big graphs are framed from far away, where the labels' world size is a few pixels: scale
    // each one up to at least MIN_LABEL_PX on screen (never down, at most MAX_LABEL_BOOST).
    const camera = state.camera;
    if (camera instanceof THREE.PerspectiveCamera && built.labels.length > 0) {
      const pxPerWorldAtUnit = state.size.height / (2 * Math.tan((camera.fov * Math.PI) / 360));
      for (const { sprite, w, h } of built.labels) {
        sprite.getWorldPosition(labelPos);
        const dist = Math.max(1e-3, camera.position.distanceTo(labelPos));
        const screenH = (h * pxPerWorldAtUnit) / dist;
        const k = Math.min(MAX_LABEL_BOOST, Math.max(1, MIN_LABEL_PX / screenH));
        if (Math.abs(sprite.scale.y - h * k) > h * 0.01) sprite.scale.set(w * k, h * k, 1);
      }
    }
    if (built.orbiting.length > 0 && orbitClock) {
      const t = orbitClock.current.time;
      for (const { sprite, base, speed } of built.orbiting) {
        const a = speed * t;
        const c = Math.cos(a);
        const s = Math.sin(a);
        if (built.flat) sprite.position.set(base[0] * c - base[1] * s, base[0] * s + base[1] * c, base[2]);
        else sprite.position.set(base[0] * c - base[2] * s, base[1], base[0] * s + base[2] * c);
      }
    }
    const delta = Math.min(rawDelta, 0.1);
    const f = fade.current;
    if (f.delay > 0) {
      f.delay -= delta;
      wake();
      return;
    }
    const step = reducedMotion ? 1 : delta / FADE_SEC;
    const prev = f.value;
    f.value = f.target > f.value ? Math.min(f.target, f.value + step) : Math.max(f.target, f.value - step);
    if (f.value !== prev) {
      // Smoothstep for a soft start and end.
      const eased = f.value * f.value * (3 - 2 * f.value);
      built.materials.forEach((m, i) => {
        m.opacity = eased * (built.baseOpacity[i] ?? 1);
      });
      wake();
    }
    if (f.value === 0 && f.target === 0 && !layout) {
      setShown(null);
    }
  });

  if (!built) return null;
  return (
    <primitive
      object={built.group}
      onClick={(e: ThreeEvent<MouseEvent>) => {
        const group = e.object.userData?.group;
        if (typeof group === "number" && onBubbleClick) {
          e.stopPropagation();
          onBubbleClick(group);
        }
      }}
    />
  );
}
