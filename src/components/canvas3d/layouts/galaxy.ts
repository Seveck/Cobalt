import type { LayoutFn, LayoutResult, Vec3, VirtualAnchor } from "@/types/contracts";

/** Fast deterministic 32-bit FNV-1a hash returning [0, 1). */
function hash01(input: string, salt: number): number {
  let h = (2166136261 ^ salt) >>> 0;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return (h >>> 0) / 4294967296;
}

/**
 * Pure deterministic `galaxy` layout (`LayoutFn`).
 * Uses cached backend 3D coordinates when present (`node.position`), and falls back
 * to a deterministic per-ID position inside the radius-100 sphere otherwise so adding
 * a single memory never rotates existing unprojected nodes.
 */
export const galaxyLayout: LayoutFn = ({ nodes, params }) => {
  const nodePositions: Record<string, Vec3> = {};
  const spread = Math.max(12, params.radial_spread);

  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];
    if (!node) continue;

    if (node.position) {
      nodePositions[node.id] = node.position;
      continue;
    }

    const u1 = hash01(node.id, 13);
    const u2 = hash01(node.id, 47);
    const u3 = hash01(node.id, 89);
    const radius = Math.sqrt(u1) * spread * 1.9;
    const theta = u2 * Math.PI * 2;
    const y = ((u3 - 0.5) * 0.9) * params.level_spacing;
    nodePositions[node.id] = [Math.cos(theta) * radius, y, Math.sin(theta) * radius];
  }

  const virtualAnchors: VirtualAnchor[] | undefined = params.show_virtual_anchors
    ? [{ id: "anchor:galaxy:core", label: "Core", position: [0, 0, 0], kind: "root" }]
    : undefined;

  const result: LayoutResult = { nodePositions, virtualAnchors };
  return result;
};
