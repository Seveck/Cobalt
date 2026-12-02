import assert from "node:assert/strict";
import type { GraphArrange, ResolvedGraph } from "@/types/contracts";
import { computeCustomLayout } from "./positions";

const arrangements: GraphArrange[] = [
  ...(["pile", "ring", "sphere", "scatter"] as const).map((within): GraphArrange => ({ kind: "grid", rows: "project", columns: "weekday", within })),
  { kind: "timeline", by: "week", lanes: "project" },
  { kind: "focus", center: { memory_id: "a" }, rings: 3 },
  { kind: "rings", by: "age", rings: 3 },
  { kind: "tree" },
  { kind: "compare", left: { preset: "last_week" }, right: { preset: "this_week" }, by: "project" },
  { kind: "pairs", show: "both" },
  ...(["sphere", "spiral", "disc", "ring", "helix", "cloud"] as const).map((form): GraphArrange => ({ kind: "shape", form, group_by: "project" })),
  { kind: "orbits", by: "project" },
  { kind: "constellations", group_by: "project" },
];

for (const arrange of arrangements) {
  for (const view of ["2d", "3d"] as const) {
    const graph: ResolvedGraph = {
      spec: {
        version: 1, id: "check", title: "Self-check", view, arrange,
        size: { by: "tokens" }, dividers: { rows: true, columns: true },
      },
      as_of: "2026-11-30T00:00:00Z",
      total_nodes: 12,
      rows: [{ key: "p", label: "Project" }, { key: "q", label: "Empty" }],
      columns: [{ key: "0", label: "Monday" }, { key: "1", label: "Tuesday" }, { key: "2", label: "Wednesday" }],
      groups: [
        { index: 4, label: "Project", row: "p", column: "0", level: 0, parent: null, color: null, count: 1, shown: 1 },
        { index: 8, label: "Folder", row: "p", column: "1", level: 1, parent: 4, color: null, count: 11, shown: 3 },
        { index: 9, label: "File", row: "q", column: "1", level: 2, parent: 8, color: null, count: 0, shown: 0 },
      ],
      nodes: [
        { memory_id: "a", group: 4, value: 0, time: null, right: false },
        { memory_id: "b", group: 8, value: 0.5, time: null, right: true },
        { memory_id: "c", group: 8, value: 0.5, time: null, right: true },
        { memory_id: "d", group: 8, value: 1, time: null, right: true },
      ],
      pairs: [{ a: "a", b: "b", kind: "conflicts", score: 0.8 }],
      links: [],
      notes: [],
    };
    const layout = computeCustomLayout(graph);
    const context = `${arrange.kind}/${view}`;
    const positions = [...layout.positions.values()];
    assert.equal(positions.length, graph.nodes.length, context);
    assert.equal(new Set(positions.map((point) => point.join(","))).size, positions.length, context);
    assert.deepEqual(layout, computeCustomLayout(graph), context);
    assert.deepEqual(layout.bubbles.map(({ group, count }) => [group, count]), [[8, 8]], context);
    const block = arrange.kind === "grid" || arrange.kind === "timeline" || arrange.kind === "compare";
    if (block) assert.deepEqual([...layout.sizes.values()], [1, 1, 1, 1], context);
    else if (arrange.kind !== "pairs" && arrange.kind !== "constellations") {
      assert.deepEqual([...layout.sizes.values()], [0.5, 1.25, 1.25, 2], context);
    }
    const points = [
      ...positions,
      ...layout.labels.map(({ position }) => position),
      ...layout.bubbles.map(({ position }) => position),
      ...layout.guides.flatMap(({ from, to }) => [from, to]),
      layout.bounds.center,
    ];
    for (const point of points) {
      assert.ok(point.every(Number.isFinite), context);
      if (view === "2d") assert.equal(point[2], 0, context);
    }
    assert.ok(Number.isFinite(layout.bounds.radius) && layout.bounds.radius <= 105, context);
    assert.ok(layout.bubbles.every(({ radius }) => Number.isFinite(radius) && radius > 0), context);
    if (arrange.kind === "grid") {
      assert.deepEqual(layout.labels.filter(({ kind }) => kind === "column").map(({ text }) => text),
        ["Monday", "Tuesday", "Wednesday"]);
      assert.equal(layout.guides.filter(({ kind }) => kind === "divider").length, 3);
      if (arrange.within === "scatter") {
        const pile = computeCustomLayout({ ...graph, spec: { ...graph.spec, arrange: { ...arrange, within: "pile" } } });
        assert.deepEqual(layout, pile, context);
      }
    }
    if (arrange.kind === "timeline") {
      // Same group (same day) = same time column: close on x, stacked as a block.
      const dx = Math.abs((layout.positions.get("b")?.[0] ?? 0) - (layout.positions.get("c")?.[0] ?? 99));
      assert.ok(dx < 20, `${context}: same-day nodes ${dx} apart`);
    }
    if (arrange.kind === "focus") assert.deepEqual(layout.positions.get("a"), [0, 0, 0]);
    if (arrange.kind === "tree") {
      assert.deepEqual(layout.labels.map(({ text }) => text), ["Project · 12", "Folder · 11"]);
      assert.ok(layout.guides.every(({ kind, from, to }) => kind === "branch" && (from[0] === to[0] || from[1] === to[1])));
    }
    if (arrange.kind === "pairs") {
      assert.deepEqual(layout.labels.map(({ text }) => text), ["Se contradicen · 1"]);
      assert.deepEqual(layout.guides, [{ kind: "pair", from: layout.positions.get("a"), to: layout.positions.get("b") }]);
    }
    if (arrange.kind === "compare") {
      assert.ok((layout.positions.get("a")?.[0] ?? 0) < 0);
      assert.ok((layout.positions.get("b")?.[0] ?? 0) > 0);
    }
  }
}

const dense: ResolvedGraph = {
  spec: { version: 1, id: "dense", title: "Dense", view: "2d", arrange: { kind: "tree" } },
  as_of: "2026-11-30T00:00:00Z",
  total_nodes: 0, rows: [], columns: [], groups: [], nodes: [], pairs: [], links: [], notes: [],
};
function addGroup(label: string, parent: number | null, level: number, count = 0) {
  const index = dense.groups.length;
  dense.groups.push({ index, label, parent, level, row: null, column: null, color: null, count, shown: count });
  for (let i = 0; i < count; i++) {
    dense.nodes.push({ memory_id: `${index}-${i}`, group: index, value: i / count, time: null, right: false });
  }
  dense.total_nodes += count;
  return index;
}
const project = addGroup("Project", null, 0);
for (let i = 0; i < 16; i++) {
  const folder = addGroup(`Folder ${i}`, project, 1);
  for (let j = 0; j < 100; j++) addGroup(`File ${j}`, folder, 2, 8);
}
const tree = computeCustomLayout(dense);
assert.equal(tree.positions.size, 12_800);
assert.equal(tree.labels.length, 14);
assert.ok(tree.labels.some(({ text }) => text === "Otras carpetas · 3200"));
assert.ok(tree.labels.every(({ text }) => !text.startsWith("File")));
assert.ok(tree.guides.length <= 24);
assert.equal(new Set([...tree.positions.values()].map((point) => point.join(","))).size, tree.positions.size);

// Pair labels and lines remain bounded to the two kinds and to short local guides.
for (let i = 0; i < 1200; i += 2) {
  const a = dense.nodes[i];
  const b = dense.nodes[i + 1];
  assert.ok(a && b);
  dense.pairs.push({ a: a.memory_id, b: b.memory_id, kind: i % 4 === 0 ? "conflicts" : "duplicates", score: 1 });
}
const pairs = computeCustomLayout({ ...dense, spec: { ...dense.spec, arrange: { kind: "pairs", show: "both" } } });
assert.equal(pairs.labels.length, 2);
assert.equal(pairs.guides.length, dense.pairs.length);
assert.ok(pairs.guides.every(({ kind, from, to }) => kind === "pair" && to[0] - from[0] <= 5 && to[1] === from[1]));

for (const view of ["2d", "3d"] as const) {
  const graph: ResolvedGraph = {
    ...dense,
    spec: { ...dense.spec, view, arrange: { kind: "constellations" } },
    groups: [{ index: 2, label: "Búsqueda", parent: null, level: null, row: null, column: null, color: null, count: 1200, shown: 1200 }],
    nodes: dense.nodes.slice(0, 1200).map((node, i) => ({ ...node, group: 2, value: i / 1200 })),
    links: [{ a: "2-0", b: "2-1", weight: 1 }],
  };
  const sky = computeCustomLayout(graph);
  const stars = graph.nodes.filter(({ memory_id }) => (sky.sizes.get(memory_id) ?? 0) > 1);
  assert.ok(stars.length >= 7 && stars.length <= 12);
  assert.deepEqual(stars, graph.nodes.slice(-stars.length));
  const dust = graph.nodes.slice(0, -stars.length);
  assert.ok(dust.every(({ memory_id }) => sky.sizes.get(memory_id) === 0.35));
  const points = new Set(stars.map(({ memory_id }) => sky.positions.get(memory_id)));
  assert.equal(sky.guides.length, stars.length - 1);
  assert.ok(sky.guides.every(({ kind, from, to }) => kind === "link" && points.has(from) && points.has(to)));
  assert.equal(sky.labels.length, 1);
  assert.deepEqual(sky, computeCustomLayout({ ...graph, nodes: [...graph.nodes].reverse(), links: [] }));
  assert.equal([...sky.positions.values()].some((point) => point[2] !== 0), view === "3d");
}

console.log("Custom layouts passed in 2D and 3D.");
