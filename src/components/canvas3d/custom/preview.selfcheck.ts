// Dev-only: renders dense inputs to SVG for visual review.
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { GraphArrange, GraphView, ResolvedGraph, ResolvedGroup } from "@/types/contracts";
import { computeCustomLayout } from "./positions";
import type { Vec3 } from "./types";

// Default outside the repo: the folder watcher would index SVGs left in the project. A fresh,
// randomly named temporary folder, so no other local user can plant a link at a known path.
const out = process.argv[2] ?? mkdtempSync(join(tmpdir(), "cobalt-graph-previews-"));
const projects = ["Website", "Shop", "Notes"];
const colors = ["#5b8def", "#d4a359", "#34b37e", "#bc9cde", "#df8293", "#75bef5"];
const days = ["Lunes", "Martes", "Miércoles", "Jueves", "Viernes", "Sábado", "Domingo"];

function fixture(arrange: GraphArrange, view: GraphView = "2d"): ResolvedGraph {
  return {
    spec: {
      version: 1, id: "preview", title: "Vista previa", view, arrange,
      dividers: { rows: true }, color: { by: "project" },
    },
    as_of: "2026-11-30T00:00:00Z",
    total_nodes: 0, rows: [], columns: [], groups: [], nodes: [], pairs: [], links: [], notes: [],
  };
}

function addGroup(graph: ResolvedGraph, label: string, count: number, options: Partial<ResolvedGroup> = {}, right = false) {
  const index = graph.groups.length;
  graph.groups.push({ index, label, row: null, column: null, level: null, parent: null, color: null, count, shown: count, ...options });
  const start = graph.nodes.length;
  for (let i = 0; i < count; i++) {
    graph.nodes.push({
      memory_id: `memory-${start + i}`, group: index,
      value: ((i * 3149 + index * 619) % 8191) / 8191, time: null, right, color: options.color,
    });
  }
  graph.total_nodes += count;
  return index;
}

function calendar(arrange: GraphArrange) {
  const graph = fixture(arrange);
  graph.rows = projects.map((label) => ({ key: label, label }));
  const compare = arrange.kind === "compare";
  graph.columns = (compare ? ["Semana pasada", "Esta semana"] : days).map((label, i) => ({ key: String(i), label }));
  const weeks = [
    [180, 352, 113, 195, 1170, 1568, 42],
    [30, 260, 1850, 55, 2510, 155, 95],
    [15, 120, 82, 220, 550, 140, 40],
  ];
  weeks.forEach((week, project) => {
    const row = projects[project] ?? "";
    const color = colors[project];
    if (compare) {
      addGroup(graph, row, week.slice(0, 4).reduce((a, b) => a + b), { row, column: "0", color });
      addGroup(graph, row, week.slice(4).reduce((a, b) => a + b), { row, column: "1", color }, true);
    } else {
      week.forEach((count, day) => addGroup(graph, row, count, { row, column: String(day), color }));
    }
  });
  return graph;
}

function levels(arrange: GraphArrange) {
  const graph = fixture(arrange);
  const counts = arrange.kind === "focus" ? [1, 80, 460, 1400, 6400] : [40, 280, 1150, 2200, 4900];
  const name = arrange.kind === "focus" ? "Afinidad" : "Antigüedad";
  counts.forEach((count, i) => addGroup(graph, i === 0 && arrange.kind === "focus" ? "Memoria central" : `${name} ${i + 1}`, count, { level: i, color: colors[i] }));
  return graph;
}

function tree() {
  const graph = fixture({ kind: "tree" });
  const names = ["src", "docs", "crates", "tests", "tests de compatibilidad", "packages", "config", "scripts", "assets", "locales", "archivos de referencia", "examples", "plantillas", "archivo", "notas", "temporal"];
  projects.forEach((name, project) => {
    const color = colors[project];
    const root = addGroup(graph, name, 18, { level: 0, color });
    names.slice(0, [16, 12, 7][project]).forEach((folder, i) => {
      const branch = addGroup(graph, folder, 2, { parent: root, level: 1, color });
      const files = 14 + (17 - i) * (project === 0 ? 5 : 3);
      for (let j = 0; j < files; j++) {
        addGroup(graph, `archivo-${j}.md`, 2 + (j * 13 + i * 5) % 17, { parent: branch, level: 2, color });
      }
    });
  });
  return graph;
}

function pairs() {
  const graph = fixture({ kind: "pairs", show: "both" });
  const kinds = [{ kind: "conflicts", count: 1500 }, { kind: "duplicates", count: 2700 }] as const;
  kinds.forEach(({ kind, count }, section) => {
    for (let i = 0; i < count; i++) {
      const a = graph.nodes.length;
      addGroup(graph, `Pareja ${i + 1}`, 2, { color: section === 0 ? "#f3908b" : "#83afed" });
      graph.pairs.push({ a: `memory-${a}`, b: `memory-${a + 1}`, score: 0.9, kind });
    }
  });
  return graph;
}

function topics(arrange: GraphArrange, view: GraphView = "2d") {
  const graph = fixture(arrange, view);
  const labels = ["Arquitectura", "Ingesta", "Búsqueda", "Conectores", "Experiencia de uso", "Distribución"];
  const counts = [2450, 1650, 1400, 1320, 1030, 650];
  counts.forEach((count, i) => addGroup(graph, labels[i] ?? "", count, { color: colors[i] }));
  return graph;
}

const graphs: Array<[string, ResolvedGraph]> = [
  ["grid", calendar({ kind: "grid", rows: "project", columns: "weekday", within: "scatter" })],
  ["timeline", calendar({ kind: "timeline", by: "day", lanes: "project" })],
  ["focus", levels({ kind: "focus", center: { memory_id: "memory-0" }, rings: 5 })],
  ["rings", levels({ kind: "rings", by: "age", rings: 5 })],
  ["tree", tree()],
  ["compare", calendar({ kind: "compare", left: { preset: "last_week" }, right: { preset: "this_week" }, by: "project" })],
  ["pairs", pairs()],
  ["shape", topics({ kind: "shape", form: "cloud", group_by: "project" })],
  ["orbits", topics({ kind: "orbits", by: "project" })],
  ["orbits-3d", topics({ kind: "orbits", by: "project" }, "3d")],
  ["constellations", topics({ kind: "constellations", group_by: "project" })],
  ["constellations-3d", topics({ kind: "constellations", group_by: "project" }, "3d")],
];

function escapeXml(value: string) {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

mkdirSync(out, { recursive: true });
for (const [name, graph] of graphs) {
  const layout = computeCustomLayout(graph);
  const project = ([x, y, z]: Vec3): [number, number] => layout.flat ? [x, y] : [x + z * 0.24, y * 0.94 + z * 0.4];
  const points = [
    ...layout.positions.values(), ...layout.labels.map(({ position }) => position),
    ...layout.bubbles.map(({ position }) => position), ...layout.guides.flatMap(({ from, to }) => [from, to]),
  ].map(project);
  const xs = points.map(([x]) => x);
  const ys = points.map(([, y]) => y);
  const minX = Math.min(...xs) - 20, maxX = Math.max(...xs) + 20;
  const minY = Math.min(...ys) - 12, maxY = Math.max(...ys) + 12;
  const width = 1300;
  const scale = width / (maxX - minX);
  const height = Math.ceil(scale * (maxY - minY));
  const position = (point: Vec3): [number, number] => {
    const [x, y] = project(point);
    return [(x - minX) * scale, (maxY - y) * scale];
  };
  const svg = [`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="#0b0c0e"/>`];
  for (const { from, to, kind } of layout.guides) {
    const [x1, y1] = position(from);
    const [x2, y2] = position(to);
    const stroke = kind === "link" ? "#63728c" : "#454d60";
    svg.push(`<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${stroke}" stroke-width="1"/>`);
  }
  if (layout.sun) {
    const [x, y] = position([0, 0, 0]);
    svg.push(`<circle cx="${x}" cy="${y}" r="${layout.sun.radius * scale}" fill="#eac17e"/>`);
  }
  const nodes = [...layout.positions].sort(([a], [b]) => (layout.sizes.get(a) ?? 1) - (layout.sizes.get(b) ?? 1));
  for (const [id, point] of nodes) {
    const [x, y] = position(point);
    const size = layout.sizes.get(id) ?? 1;
    svg.push(`<circle cx="${x}" cy="${y}" r="${0.72 * size * scale}" fill="${layout.colors?.get(id) ?? "#c1cadb"}"/>`);
  }
  for (const { position: point, radius, count } of layout.bubbles) {
    const [x, y] = position(point);
    svg.push(`<circle cx="${x}" cy="${y}" r="${radius * scale}" fill="none" stroke="#ece9e1"/><text x="${x}" y="${y + 4}" fill="#ece9e1" font-size="11" text-anchor="middle">+${count}</text>`);
  }
  for (const { position: point, align, text } of layout.labels) {
    const [x, y] = position(point);
    const anchor = align === "left" ? "start" : align === "right" ? "end" : "middle";
    svg.push(`<text x="${x}" y="${y + 4}" fill="#dad8d2" font-size="13" font-family="sans-serif" text-anchor="${anchor}">${escapeXml(text)}</text>`);
  }
  svg.push("</svg>");
  writeFileSync(`${out}/${name}.svg`, svg.join("\n"));
  console.log(`${name}: ${layout.positions.size}/${graph.nodes.length} nodes, ${layout.labels.length} labels, ${layout.guides.length} guides`);
}
