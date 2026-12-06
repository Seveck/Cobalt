/**
 * Self-check of the graph editor helpers and its undo/redo store.
 *   npx tsx src/components/canvas3d/custom/specEdit.selfcheck.ts [dump.json]
 * With a path, every spec the editor can produce is written there; validate them with the
 * backend rules:
 *   COBALT_SPEC_CHECK=dump.json cargo test -p cobalt-core editor_specs_are_valid
 */
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import type { GraphSpec } from "@/types/contracts";
import { useGraphEditorStore } from "@/stores/graphEditor";
import {
  ALL_DIMENSIONS,
  COLOR_BY,
  EDITABLE_KINDS,
  GROUP_DIMENSIONS,
  METRICS,
  RANGES,
  SIZE_BY,
  TIME_UNITS,
  canSwapAxes,
  defaultSpec,
  freeId,
  rangeChoice,
  slugify,
  swapAxes,
  withArrangeField,
  withKind,
  withProjects,
  withRange,
} from "./specEdit";

const produced: GraphSpec[] = [];
const keep = (s: GraphSpec) => {
  produced.push(s);
  return s;
};

// ---- slugs and ids
assert.equal(slugify("Temas de Ésta Semana!"), "temas-de-esta-semana");
assert.equal(slugify("   "), "grafico");
assert.equal(slugify("a".repeat(60)).length, 48);
assert.equal(freeId("temas", new Set(["temas", "temas-2"])), "temas-3");
assert.equal(freeId("x".repeat(48), new Set(["x".repeat(48)])).length, 48);

// ---- every shape, from every shape, keeps a valid arrangement
const base = keep(defaultSpec("Mi gráfico"));
assert.equal(base.arrange.kind, "constellations");
for (const from of EDITABLE_KINDS) {
  for (const to of EDITABLE_KINDS) {
    const spec = keep(withKind(withKind(base, from), to));
    assert.equal(spec.arrange.kind, to);
  }
}

// The "group by" survives a shape change.
const byTopic = withArrangeField(base, "group_by", "cluster");
const asOrbits = withKind(byTopic, "orbits");
assert.equal(asOrbits.arrange.kind === "orbits" && asOrbits.arrange.by, "cluster");
const asGrid = withKind(byTopic, "grid");
assert.ok(asGrid.arrange.kind === "grid" && asGrid.arrange.rows === "cluster");

// ---- grid axes: every pair, swap, and picking the other axis' field swaps instead of clashing
let grid = withKind(base, "grid");
for (const rows of ALL_DIMENSIONS) {
  for (const columns of ALL_DIMENSIONS) {
    const g = keep(withArrangeField(withArrangeField(grid, "rows", rows), "columns", columns));
    assert.ok(g.arrange.kind === "grid");
    assert.notEqual(g.arrange.rows, g.arrange.columns, `${rows} × ${columns}`);
  }
}
grid = withArrangeField(withArrangeField(grid, "rows", "project"), "columns", "month");
assert.ok(canSwapAxes(grid));
const swapped = swapAxes(grid);
assert.ok(swapped.arrange.kind === "grid");
assert.equal(swapped.arrange.rows, "month");
assert.equal(swapped.arrange.columns, "project");
assert.deepEqual(swapAxes(swapped), grid);

// ---- time fields are refused where the backend wants a group field
const timeline = withKind(base, "timeline");
assert.deepEqual(withArrangeField(timeline, "lanes", "weekday"), timeline);
for (const by of TIME_UNITS) keep(withArrangeField(timeline, "by", by));
for (const lanes of GROUP_DIMENSIONS) keep(withArrangeField(timeline, "lanes", lanes));
const orbits = withKind(base, "orbits");
assert.deepEqual(withArrangeField(orbits, "by", "month"), orbits);
const rings = withKind(base, "rings");
for (const by of METRICS) keep(withArrangeField(rings, "by", by));
const tooMany = withArrangeField(rings, "rings", 99);
assert.ok(tooMany.arrange.kind === "rings" && tooMany.arrange.rings === 8);

// ---- filters and style
for (const r of RANGES) {
  const s = keep(withRange(base, r));
  assert.equal(rangeChoice(s), r);
}
assert.equal(withRange(withRange(base, "this_week"), "all").filter?.range, undefined);
assert.deepEqual(keep(withProjects(base, ["Cobalt"])).filter?.projects, ["Cobalt"]);
assert.equal(withProjects(withProjects(base, ["Cobalt"]), []).filter?.projects, undefined);
for (const by of SIZE_BY) keep({ ...base, size: { by } });
for (const by of COLOR_BY) keep({ ...base, color: { by } });
keep({ ...base, view: "2d", edges: "similar", labels: { counts: false } });

// ---- undo / redo
const editor = useGraphEditorStore.getState();
editor.start(base, null);
editor.edit((s) => withKind(s, "grid"));
editor.edit((s) => withKind(s, "grid")); // no-op: not a history step
editor.edit((s) => withRange(s, "this_week"));
assert.equal(useGraphEditorStore.getState().past.length, 2);
editor.undo();
assert.equal(rangeChoice(useGraphEditorStore.getState().draft!), "all");
editor.undo();
assert.equal(useGraphEditorStore.getState().draft!.arrange.kind, "constellations");
editor.undo(); // nothing left: stays put
assert.equal(useGraphEditorStore.getState().draft!.arrange.kind, "constellations");
editor.redo();
editor.redo();
assert.equal(rangeChoice(useGraphEditorStore.getState().draft!), "this_week");
editor.undo();
editor.edit((s) => ({ ...s, view: "2d" })); // a new edit drops the redo branch
assert.equal(useGraphEditorStore.getState().future.length, 0);
const session = useGraphEditorStore.getState().session;
editor.start(base, "mi-grafico");
assert.equal(useGraphEditorStore.getState().session, session + 1);
assert.equal(useGraphEditorStore.getState().past.length, 0);
editor.close();
assert.equal(useGraphEditorStore.getState().draft, null);

const dump = process.argv[2];
if (dump) writeFileSync(dump, JSON.stringify(produced));
console.log(`specEdit selfcheck ok (${produced.length} specs)`);
