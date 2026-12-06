/**
 * Pure helpers for the graph editor (graph spec v2 phase 3, docs/GRAPH_SPEC.md §6.5): every
 * control of the panel is a small, valid change to a `GraphSpec`. No React, no IPC, so they can
 * be checked in isolation (`specEdit.selfcheck.ts`).
 */
import type {
  GraphArrange,
  GraphColorBy,
  GraphDimension,
  GraphMetric,
  GraphSizeBy,
  GraphSpec,
  RangePreset,
  TimeUnit,
} from "@/types/contracts";
import { GRAPH_SPEC_VERSION } from "@/types/contracts";

/** Arrangements the panel can edit. The others (focus, compare, pairs, shape, scene) need
 * inputs that only make sense through the chat, so the panel keeps their arrangement as is. */
export const EDITABLE_KINDS = [
  "constellations",
  "grid",
  "timeline",
  "rings",
  "orbits",
  "tree",
] as const;
export type EditableKind = (typeof EDITABLE_KINDS)[number];

export const GROUP_DIMENSIONS = [
  "project",
  "cluster",
  "category",
  "source_type",
  "client",
  "folder",
] as const satisfies readonly GraphDimension[];
export const TIME_DIMENSIONS = [
  "day",
  "weekday",
  "week",
  "month",
  "year",
] as const satisfies readonly GraphDimension[];
export const ALL_DIMENSIONS: readonly GraphDimension[] = [...GROUP_DIMENSIONS, ...TIME_DIMENSIONS];
export const TIME_UNITS = ["day", "week", "month"] as const satisfies readonly TimeUnit[];
export const METRICS = ["age", "usage", "relevance", "tokens"] as const satisfies readonly GraphMetric[];
export const SIZE_BY = [
  "fixed",
  "usage",
  "tokens",
  "recency",
  "relevance",
] as const satisfies readonly GraphSizeBy["by"][];
export const COLOR_BY = [
  "theme",
  "project",
  "category",
  "source_type",
  "client",
  "age",
] as const satisfies readonly GraphColorBy["by"][];
/** `"all"` = no date filter. */
export const RANGES = [
  "all",
  "today",
  "this_week",
  "last_7_days",
  "this_month",
  "last_30_days",
  "last_90_days",
  "this_year",
] as const satisfies readonly (RangePreset | "all")[];
export type RangeChoice = (typeof RANGES)[number];

export function isEditableKind(kind: GraphArrange["kind"]): kind is EditableKind {
  return (EDITABLE_KINDS as readonly string[]).includes(kind);
}

function isTime(dim: GraphDimension): boolean {
  return (TIME_DIMENSIONS as readonly string[]).includes(dim);
}

/** A new graph: the user's notes as constellations of semantic topics. */
export function defaultSpec(title: string): GraphSpec {
  return {
    version: GRAPH_SPEC_VERSION,
    id: slugify(title),
    title,
    view: "3d",
    arrange: { kind: "constellations", group_by: "cluster" },
    size: { by: "fixed" },
    color: { by: "project" },
    labels: { groups: true, axes: true, counts: true },
    edges: "none",
    motion: "slow_spin",
  };
}

/** The main "group by" field of an arrangement, carried over when the shape changes. */
export function primaryDimension(arrange: GraphArrange): GraphDimension | null {
  switch (arrange.kind) {
    case "grid":
      return arrange.rows ?? arrange.columns ?? null;
    case "timeline":
      return arrange.lanes ?? null;
    case "orbits":
      return arrange.by;
    case "constellations":
    case "shape":
      return arrange.group_by ?? null;
    case "compare":
      return arrange.by ?? null;
    default:
      return null;
  }
}

/** Changes the shape, keeping what the user grouped by whenever the new shape allows it. */
export function withKind(spec: GraphSpec, kind: EditableKind): GraphSpec {
  if (spec.arrange.kind === kind) return spec;
  const primary = primaryDimension(spec.arrange);
  const group: GraphDimension = primary && !isTime(primary) ? primary : "project";
  let arrange: GraphArrange;
  switch (kind) {
    case "grid":
      arrange = {
        kind,
        rows: primary ?? "project",
        columns: primary && isTime(primary) ? "project" : "weekday",
        within: "pile",
      };
      break;
    case "timeline":
      arrange = { kind, by: "week", lanes: group };
      break;
    case "rings":
      arrange = { kind, by: "age", rings: 5 };
      break;
    case "orbits":
      arrange = { kind, by: group };
      break;
    case "constellations":
      arrange = { kind, group_by: group };
      break;
    case "tree":
      arrange = { kind };
      break;
  }
  return { ...spec, arrange };
}

/** Rows ↔ columns of a grid. Other shapes have no second axis. */
export function canSwapAxes(spec: GraphSpec): boolean {
  return spec.arrange.kind === "grid" && !!spec.arrange.rows && !!spec.arrange.columns;
}

export function swapAxes(spec: GraphSpec): GraphSpec {
  if (spec.arrange.kind !== "grid" || !canSwapAxes(spec)) return spec;
  const { rows, columns } = spec.arrange;
  const next: GraphSpec = { ...spec, arrange: { ...spec.arrange, rows: columns, columns: rows } };
  // The divider lines follow their axis.
  if (spec.dividers) next.dividers = { rows: spec.dividers.columns, columns: spec.dividers.rows };
  return next;
}

/** Sets one field of the arrangement, refusing values the backend would reject. */
export function withArrangeField(
  spec: GraphSpec,
  field: "rows" | "columns" | "lanes" | "by" | "group_by" | "rings",
  value: string | number,
): GraphSpec {
  const a = spec.arrange;
  switch (a.kind) {
    case "grid": {
      if (field !== "rows" && field !== "columns") return spec;
      const other = field === "rows" ? a.columns : a.rows;
      // Two different fields: picking the other axis' field swaps them.
      if (value === other) return swapAxes(spec);
      return { ...spec, arrange: { ...a, [field]: value as GraphDimension } };
    }
    case "timeline":
      if (field === "by") return { ...spec, arrange: { ...a, by: value as TimeUnit } };
      if (field === "lanes" && !isTime(value as GraphDimension)) {
        return { ...spec, arrange: { ...a, lanes: value as GraphDimension } };
      }
      return spec;
    case "rings":
      if (field === "by") return { ...spec, arrange: { ...a, by: value as GraphMetric } };
      if (field === "rings") {
        const rings = Math.min(8, Math.max(2, Math.round(Number(value))));
        return { ...spec, arrange: { ...a, rings } };
      }
      return spec;
    case "orbits":
      return field === "by" && !isTime(value as GraphDimension)
        ? { ...spec, arrange: { ...a, by: value as GraphDimension } }
        : spec;
    case "constellations":
      return field === "group_by" && !isTime(value as GraphDimension)
        ? { ...spec, arrange: { ...a, group_by: value as GraphDimension } }
        : spec;
    default:
      return spec;
  }
}

export function rangeChoice(spec: GraphSpec): RangeChoice | "custom" {
  const range = spec.filter?.range;
  if (!range) return "all";
  if ("preset" in range) {
    return (RANGES as readonly string[]).includes(range.preset)
      ? (range.preset as RangeChoice)
      : "custom";
  }
  return "custom";
}

export function withRange(spec: GraphSpec, choice: RangeChoice): GraphSpec {
  const filter = { ...spec.filter };
  if (choice === "all") delete filter.range;
  else filter.range = { preset: choice };
  return { ...spec, filter };
}

/** Projects filter by name (`[]` = every project). */
export function withProjects(spec: GraphSpec, projects: string[]): GraphSpec {
  const filter = { ...spec.filter };
  if (projects.length === 0) delete filter.projects;
  else filter.projects = projects;
  return { ...spec, filter };
}

/** `a-z 0-9 -`, 1–48 chars, as the backend requires. */
export function slugify(title: string): string {
  const slug = title
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
    .replace(/-+$/g, "");
  return slug || "grafico";
}

/** An id not used by `taken`: `name`, `name-2`, `name-3`… */
export function freeId(base: string, taken: ReadonlySet<string>): string {
  if (!taken.has(base)) return base;
  for (let n = 2; ; n += 1) {
    const suffix = `-${n}`;
    const id = `${base.slice(0, 48 - suffix.length).replace(/-+$/g, "")}${suffix}`;
    if (!taken.has(id)) return id;
  }
}

/** Same spec (the helpers above keep key order stable): used to skip no-op edits in the history. */
export function sameSpec(a: GraphSpec, b: GraphSpec): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}
