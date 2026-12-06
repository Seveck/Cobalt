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
 * How much the galaxy (and the vector space built on it) opens up for a big graph. The source
 * positions fill a radius-100 sphere whatever the node count, so 10k+ nodes pile up; scaling the
 * space with the cube root of the count keeps the volume per node roughly constant (×1 up to
 * 1 000 nodes, ×2.3 at 12 000, at most ×5).
 */
export function galaxySpreadScale(total: number): number {
  return Math.min(5, Math.max(1, Math.cbrt(total / 1000)));
}

/**
 * Pure deterministic `galaxy` layout (`LayoutFn`).
 * Uses cached backend 3D coordinates when present (`node.position`), and falls back
 * to a deterministic per-ID position inside the radius-100 sphere otherwise so adding
 * a single memory never rotates existing unprojected nodes.
 */
export const galaxyLayout: LayoutFn = (input) => galaxyLayoutFor(input, input.nodes.length);

/**
 * `galaxyLayout` for part of a graph of `totalNodeCount` nodes (incremental updates): the spread
 * follows the whole graph, so new nodes land in the same space as the existing ones.
 */
export function galaxyLayoutFor(
  { nodes, params }: Parameters<LayoutFn>[0],
  totalNodeCount: number,
): LayoutResult {
  const nodePositions: Record<string, Vec3> = {};
  const scale = galaxySpreadScale(totalNodeCount);
  const spread = Math.max(12, params.radial_spread) * scale;
  const levelSpacing = params.level_spacing * scale;

  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];
    if (!node) continue;

    if (node.position) {
      const [x, y, z] = node.position;
      nodePositions[node.id] = [x * scale, y * scale, z * scale];
      continue;
    }

    const u1 = hash01(node.id, 13);
    const u2 = hash01(node.id, 47);
    const u3 = hash01(node.id, 89);
    const radius = Math.sqrt(u1) * spread * 1.9;
    const theta = u2 * Math.PI * 2;
    const y = (u3 - 0.5) * 0.9 * levelSpacing;
    nodePositions[node.id] = [Math.cos(theta) * radius, y, Math.sin(theta) * radius];
  }

  const virtualAnchors: VirtualAnchor[] | undefined = params.show_virtual_anchors
    ? [
        {
          id: "anchor:galaxy:core",
          label: "Core",
          position: [0, 0, 0],
          kind: "root",
        },
      ]
    : undefined;

  return { nodePositions, virtualAnchors };
}
