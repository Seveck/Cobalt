/**
 * Free scenes (contract v1.28.0): fill each resolved group's shape (`ResolvedGroup.slot`) with
 * its memories, tidy and deterministic, and turn the scene's polylines into guides.
 * Shapes: box, cylinder, sphere, disc, ring, line, spiral, helix, cloud, cone.
 */
import type { ResolvedGraph, ResolvedNode, SceneSlot, Uuid } from "@/types/contracts";
import type { CustomGraphLayout, Vec3 } from "./types";

const TAU = Math.PI * 2;
const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));
/** World diameter of a size-1 node (bundled themes). */
const NODE_WORLD_DIAMETER = 1.44;

function hash01(id: string): number {
  let h = 2166136261;
  for (let i = 0; i < id.length; i += 1) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % 100000) / 100000;
}

/** Node size that leaves a thin gap at this spacing. */
function sizeFor(pitch: number): number {
  return Math.min(1, Math.max(0.12, (pitch * 0.6) / NODE_WORLD_DIAMETER));
}

/** Evenly fill a box with `n` points on a lattice (row-major from the bottom up, like a building). */
function fillBox(n: number, [cx, cy, cz]: Vec3, [w, h, d]: Vec3, flat: boolean): { points: Vec3[]; pitch: number } {
  const depth = flat ? 0 : Math.max(d, 0.0001);
  const volume = Math.max(w, 0.0001) * Math.max(h, 0.0001) * (flat ? 1 : depth);
  const pitch = flat ? Math.sqrt((w * h) / Math.max(1, n)) : Math.cbrt(volume / Math.max(1, n));
  const nx = Math.max(1, Math.round(w / pitch));
  const nz = flat ? 1 : Math.max(1, Math.round(depth / pitch));
  const perLayer = nx * nz;
  const ny = Math.max(1, Math.ceil(n / perLayer));
  const sx = w / nx;
  const sy = h / ny;
  const sz = flat ? 0 : depth / nz;
  const points: Vec3[] = [];
  for (let k = 0; k < n; k += 1) {
    const layer = Math.floor(k / perLayer);
    const r = k % perLayer;
    const ix = r % nx;
    const iz = Math.floor(r / nx);
    points.push([
      cx - w / 2 + (ix + 0.5) * sx,
      cy - h / 2 + (layer + 0.5) * sy,
      flat ? 0 : cz - depth / 2 + (iz + 0.5) * sz,
    ]);
  }
  return { points, pitch: Math.min(sx || pitch, sy || pitch, flat ? Infinity : sz || pitch) };
}

function fillShape(slot: SceneSlot, members: ResolvedNode[], flat: boolean): { points: Vec3[]; pitch: number } {
  const n = members.length;
  const [cx, cy, cz] = slot.position;
  const [w, h, d] = slot.size;
  const points: Vec3[] = [];
  const at = (x: number, y: number, z: number): Vec3 => (flat ? [x, y, 0] : [x, y, z]);
  switch (slot.shape) {
    case "box":
      return fillBox(n, slot.position, slot.size, flat);
    case "cylinder":
    case "cone": {
      // Stacked discs from the base up; a cone narrows to its tip.
      const r0 = Math.max(w, d) / 2;
      const area = Math.PI * r0 * r0;
      const pitch = Math.cbrt((area * Math.max(h, 0.0001)) / Math.max(1, n)) || 1;
      const layers = Math.max(1, Math.round(h / pitch));
      const perLayer = Math.max(1, Math.ceil(n / layers));
      for (let k = 0; k < n; k += 1) {
        const layer = Math.floor(k / perLayer);
        const j = k % perLayer;
        const t = (layer + 0.5) / layers;
        const radius = slot.shape === "cone" ? r0 * (1 - t) : r0;
        const r = radius * Math.sqrt((j + 0.5) / perLayer);
        const a = j * GOLDEN_ANGLE;
        points.push(flat ? [cx + r * Math.cos(a), cy - h / 2 + t * h, 0] : [cx + r * Math.cos(a), cy - h / 2 + t * h, cz + r * Math.sin(a)]);
      }
      return { points, pitch };
    }
    case "sphere": {
      const r = Math.max(w, h, d) / 2;
      const pitch = flat ? Math.sqrt((Math.PI * r * r) / Math.max(1, n)) : Math.cbrt(((4 / 3) * Math.PI * r ** 3) / Math.max(1, n));
      for (let k = 0; k < n; k += 1) {
        const t = (k + 0.5) / n;
        if (flat) {
          const rr = r * Math.sqrt(t);
          points.push([cx + rr * Math.cos(k * GOLDEN_ANGLE), cy + rr * Math.sin(k * GOLDEN_ANGLE), 0]);
        } else {
          const y = 1 - 2 * t;
          const ring = Math.sqrt(Math.max(0, 1 - y * y));
          const rr = r * Math.cbrt(0.15 + 0.85 * hash01(members[k]?.memory_id ?? String(k)));
          points.push([cx + rr * ring * Math.cos(k * GOLDEN_ANGLE), cy + rr * y, cz + rr * ring * Math.sin(k * GOLDEN_ANGLE)]);
        }
      }
      return { points, pitch };
    }
    case "disc": {
      const r = Math.max(w, d, flat ? h : 0) / 2;
      const pitch = Math.sqrt((Math.PI * r * r) / Math.max(1, n));
      for (let k = 0; k < n; k += 1) {
        const rr = r * Math.sqrt((k + 0.5) / n);
        const a = k * GOLDEN_ANGLE;
        points.push(flat ? [cx + rr * Math.cos(a), cy + rr * Math.sin(a), 0] : [cx + rr * Math.cos(a), cy, cz + rr * Math.sin(a)]);
      }
      return { points, pitch };
    }
    case "ring": {
      const r = Math.max(w, d, flat ? h : 0) / 2;
      const tracks = Math.max(1, Math.ceil(n / Math.max(8, (TAU * r) / 1.2)));
      const perTrack = Math.ceil(n / tracks);
      const pitch = (TAU * r) / Math.max(1, perTrack);
      for (let k = 0; k < n; k += 1) {
        const track = Math.floor(k / perTrack);
        const rr = r * (1 - (track * 0.06));
        const a = (TAU * (k % perTrack)) / perTrack;
        points.push(flat ? [cx + rr * Math.cos(a), cy + rr * Math.sin(a), 0] : [cx + rr * Math.cos(a), cy, cz + rr * Math.sin(a)]);
      }
      return { points, pitch };
    }
    case "line": {
      // From position to position + size.
      const len = Math.hypot(w, h, d) || 1;
      for (let k = 0; k < n; k += 1) {
        const t = n === 1 ? 0.5 : k / (n - 1);
        points.push(at(cx + w * t, cy + h * t, cz + d * t));
      }
      return { points, pitch: len / Math.max(1, n) };
    }
    case "spiral":
    case "helix": {
      const r = Math.max(w, d, 1) / 2;
      const turns = Math.max(2, Math.min(12, n / 80));
      for (let k = 0; k < n; k += 1) {
        const t = (k + 0.5) / n;
        const a = t * turns * TAU;
        if (slot.shape === "spiral") {
          const rr = r * Math.sqrt(t);
          points.push(flat ? [cx + rr * Math.cos(a), cy + rr * Math.sin(a), 0] : [cx + rr * Math.cos(a), cy, cz + rr * Math.sin(a)]);
        } else {
          points.push(at(cx + r * Math.cos(a), cy - h / 2 + t * h, cz + r * Math.sin(a)));
        }
      }
      const pathLength = slot.shape === "helix" ? Math.hypot(turns * TAU * r, h) : turns * Math.PI * r;
      return { points, pitch: pathLength / Math.max(1, n) };
    }
    case "cloud":
    default: {
      // A soft, deterministic cloud inside the ellipsoid of `size`.
      const pitch = Math.cbrt((Math.max(w, 1) * Math.max(h, 1) * Math.max(flat ? 1 : d, 1)) / Math.max(1, n));
      for (let k = 0; k < n; k += 1) {
        const id = members[k]?.memory_id ?? String(k);
        const u = hash01(id);
        const v = hash01(`${id}v`);
        const s = Math.cbrt(hash01(`${id}s`));
        const theta = u * TAU;
        const phi = Math.acos(2 * v - 1);
        points.push(
          at(
            cx + (w / 2) * s * Math.sin(phi) * Math.cos(theta),
            cy + (h / 2) * s * Math.cos(phi),
            cz + (d / 2) * s * Math.sin(phi) * Math.sin(theta),
          ),
        );
      }
      return { points, pitch };
    }
  }
}

/** Thin outline of a decorative shape (no memories): cars, lights, trees… */
function outline(slot: SceneSlot, flat: boolean): Array<[Vec3, Vec3]> {
  const [cx, cy, cz] = slot.position;
  const [w, h, d] = slot.size;
  const P = (x: number, y: number, z: number): Vec3 => (flat ? [x, y, 0] : [x, y, z]);
  const segs: Array<[Vec3, Vec3]> = [];
  const circle = (r: number, y: number, n = 24) => {
    for (let k = 0; k < n; k += 1) {
      const a0 = (TAU * k) / n;
      const a1 = (TAU * (k + 1)) / n;
      segs.push(
        flat
          ? [P(cx + r * Math.cos(a0), y + r * Math.sin(a0), 0), P(cx + r * Math.cos(a1), y + r * Math.sin(a1), 0)]
          : [P(cx + r * Math.cos(a0), y, cz + r * Math.sin(a0)), P(cx + r * Math.cos(a1), y, cz + r * Math.sin(a1))],
      );
    }
  };
  switch (slot.shape) {
    case "box": {
      const xs = [cx - w / 2, cx + w / 2];
      const ys = [cy - h / 2, cy + h / 2];
      const zs = [cz - d / 2, cz + d / 2];
      for (const y of ys) for (const z of zs) segs.push([P(xs[0]!, y, z), P(xs[1]!, y, z)]);
      for (const x of xs) for (const z of zs) segs.push([P(x, ys[0]!, z), P(x, ys[1]!, z)]);
      if (!flat) for (const x of xs) for (const y of ys) segs.push([P(x, y, zs[0]!), P(x, y, zs[1]!)]);
      break;
    }
    case "cylinder":
    case "cone": {
      const r = Math.max(w, d) / 2;
      circle(r, cy - h / 2);
      if (slot.shape === "cylinder") circle(r, cy + h / 2);
      for (let k = 0; k < 4; k += 1) {
        const a = (TAU * k) / 4;
        const base = flat ? P(cx + r * Math.cos(a), cy - h / 2, 0) : P(cx + r * Math.cos(a), cy - h / 2, cz + r * Math.sin(a));
        const top =
          slot.shape === "cone"
            ? P(cx, cy + h / 2, cz)
            : flat
              ? P(cx + r * Math.cos(a), cy + h / 2, 0)
              : P(cx + r * Math.cos(a), cy + h / 2, cz + r * Math.sin(a));
        segs.push([base, top]);
      }
      break;
    }
    case "sphere": {
      const r = Math.max(w, h, d) / 2;
      circle(r, cy);
      if (!flat) {
        for (let k = 0; k < 24; k += 1) {
          const a0 = (TAU * k) / 24;
          const a1 = (TAU * (k + 1)) / 24;
          segs.push([P(cx + r * Math.cos(a0), cy + r * Math.sin(a0), cz), P(cx + r * Math.cos(a1), cy + r * Math.sin(a1), cz)]);
          segs.push([P(cx, cy + r * Math.sin(a0), cz + r * Math.cos(a0)), P(cx, cy + r * Math.sin(a1), cz + r * Math.cos(a1))]);
        }
      }
      break;
    }
    case "disc":
    case "ring":
      circle(Math.max(w, d, flat ? h : 0) / 2, cy);
      break;
    case "line":
      segs.push([P(cx, cy, cz), P(cx + w, cy + h, cz + d)]);
      break;
    default: {
      // spiral / helix / cloud: a soft ellipse marks the area.
      circle(Math.max(w, d) / 2, cy);
    }
  }
  return segs;
}

/** Fills `layout` for a `scene` graph. */
export function layoutScene(graph: ResolvedGraph, layout: CustomGraphLayout): void {
  const flat = layout.flat;
  const showGroups = graph.spec.labels?.groups ?? true;
  const showCounts = graph.spec.labels?.counts ?? true;
  const byGroup = new Map<number, ResolvedNode[]>();
  for (const node of graph.nodes) {
    const list = byGroup.get(node.group);
    if (list) list.push(node);
    else byGroup.set(node.group, [node]);
  }
  for (const group of graph.groups) {
    const slot = group.slot;
    if (!slot) continue;
    const members = byGroup.get(group.index) ?? [];
    if (members.length === 0 && group.count === 0) {
      // Decoration: drawn as a thin outline in its color.
      for (const [from, to] of outline(slot, flat)) {
        layout.guides.push({ kind: "shape", from, to, color: slot.color });
      }
    }
    if (members.length > 0) {
      const { points, pitch } = fillShape(slot, members, flat);
      const size = sizeFor(pitch);
      members.forEach((node, k) => {
        const p = points[k];
        if (!p) return;
        layout.positions.set(node.memory_id as Uuid, p);
        layout.sizes.set(node.memory_id as Uuid, size);
        if (slot.color && !layout.colors?.has(node.memory_id)) {
          (layout.colors ??= new Map()).set(node.memory_id, slot.color);
        }
      });
    }
    if (showGroups && group.label && group.count > 0) {
      const [cx, cy, cz] = slot.position;
      const top = slot.shape === "line" ? cy + Math.max(0, slot.size[1]) + 3 : cy + slot.size[1] / 2 + 3;
      layout.labels.push({
        kind: "group",
        text: showCounts && group.count > 0 ? `${group.label} · ${group.count}` : group.label,
        position: flat ? [cx, top, 0] : [cx, top, cz],
        align: "center",
        color: slot.color,
      });
    }
  }
  for (const line of graph.lines ?? []) {
    for (let i = 1; i < line.length; i += 1) {
      const a = line[i - 1];
      const b = line[i];
      if (!a || !b) continue;
      layout.guides.push({
        kind: "divider",
        from: flat ? [a[0], a[1], 0] : a,
        to: flat ? [b[0], b[1], 0] : b,
      });
    }
  }
}
