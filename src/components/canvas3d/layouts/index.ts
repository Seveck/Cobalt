import type { LayoutFn, LayoutType } from "@/types/contracts";
import { brainLayout } from "./brain";
import {
  createCustomMeshLayout,
  customMeshFallbackLayout,
  type CustomMeshData,
} from "./customMesh";
import { galaxyLayout } from "./galaxy";
import { neuralNetLayout } from "./neuralNet";
import { projectIslandsLayout } from "./projectIslands";

export const BUILTIN_LAYOUT_TYPES = [
  "galaxy",
  "brain",
  "neural_net",
  "project_islands",
  "vector_space",
] as const;

export type BuiltinLayoutType = (typeof BUILTIN_LAYOUT_TYPES)[number];

/** Registry mapping every `LayoutType` to a pure deterministic `LayoutFn`. */
export const LAYOUT_REGISTRY: Record<LayoutType, LayoutFn> = {
  galaxy: galaxyLayout,
  brain: brainLayout,
  neural_net: neuralNetLayout,
  project_islands: projectIslandsLayout,
  custom_mesh: customMeshFallbackLayout,
  // Galaxy over the PCA positions BrainCanvas substitutes in (v1.32.0).
  vector_space: galaxyLayout,
  // Retired in v1.32.0: drawn as galaxy.
  knowledge_tree: galaxyLayout,
  project_clusters: galaxyLayout,
};

export function resolveLayoutFn(
  layoutType: LayoutType,
  customMeshData: CustomMeshData | null = null,
): LayoutFn {
  if (layoutType === "custom_mesh") {
    return createCustomMeshLayout(customMeshData);
  }
  return LAYOUT_REGISTRY[layoutType] ?? galaxyLayout;
}

export {
  galaxyLayout,
  brainLayout,
  neuralNetLayout,
  projectIslandsLayout,
  createCustomMeshLayout,
  type CustomMeshData,
};
