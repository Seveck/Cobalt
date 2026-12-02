/**
 * Custom graphs (contract v1.25.0, docs/GRAPH_SPEC.md §5): what the renderer needs to draw a
 * `ResolvedGraph`. `computeCustomLayout` (./positions.ts) is a pure, deterministic function:
 * same graph in → same layout out, no DOM, no THREE, no randomness without a seed from ids.
 *
 * World units match the built-in layouts (brain/galaxy fit a radius ~100 sphere).
 */
import type { ResolvedGraph, Uuid } from "@/types/contracts";

export type Vec3 = [number, number, number];

export type CustomLabelKind = "row" | "column" | "group" | "axis" | "bubble";

export interface CustomLabel {
  text: string;
  position: Vec3;
  kind: CustomLabelKind;
  /** Horizontal anchor of the text at `position`. */
  align: "left" | "center" | "right";
  color?: string | null;
}

/** Folded nodes of a group (`count - shown`): one counted sphere, opens the group on click. */
export interface CustomBubble {
  group: number;
  position: Vec3;
  /** Folded node count shown in the bubble. */
  count: number;
  radius: number;
  color?: string | null;
}

/** Straight segments: row/column dividers, axes, ring and orbit outlines (as polylines),
 *  tree branches, the connector between the two members of a pair. */
export interface CustomGuide {
  from: Vec3;
  to: Vec3;
  kind: "divider" | "axis" | "ring" | "orbit" | "branch" | "pair" | "link" | "shape";
  /** Optional line color (scene decorations); default = the theme's rule color. */
  color?: string | null;
}

export interface CustomGraphLayout {
  /** `spec.view === "2d"`: every z is 0 and the camera looks straight at the plane. */
  flat: boolean;
  /** Target position of every drawn node (`ResolvedGraph.nodes`). */
  positions: Map<Uuid, Vec3>;
  /** Size multiplier per node, 0.5–2 (from `value` when `spec.size.by !== "fixed"`, else 1). */
  sizes: Map<Uuid, number>;
  /** Node colors chosen by the graph (`spec.color.by`); missing = the theme's color. */
  colors?: Map<Uuid, string>;
  labels: CustomLabel[];
  bubbles: CustomBubble[];
  guides: CustomGuide[];
  /** Bounding sphere of everything above, for camera framing. */
  bounds: { center: Vec3; radius: number };
  /** Solar system (`orbits`): bodies that revolve around the origin. The scene rotates their
   *  nodes and the overlay their labels; `positions`/`labels` hold the angle-0 layout. */
  orbitals?: CustomOrbital[];
  /** A glowing sun at the origin (`orbits` with more than one planet). */
  sun?: { radius: number; color?: string | null };
}

export interface CustomOrbital {
  members: Uuid[];
  /** Radians per second around the sun (inner planets faster). */
  speed: number;
  /** Indices into `labels` that travel with this body. */
  labels: number[];
}

export type ComputeCustomLayout = (graph: ResolvedGraph) => CustomGraphLayout;
