import { layoutScene } from "./scene";
import type { AxisTick, CellLayout, ResolvedGroup, ResolvedNode, ShapeForm, Uuid } from "@/types/contracts";
import type { ComputeCustomLayout, CustomGraphLayout, CustomGuide, CustomLabel, Vec3 } from "./types";

const TAU = 2 * Math.PI;
const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));
const HALF_WIDTH = 74;
/** Smallest distance between two nodes of a block. Blocks shrink their nodes to fit instead of
 *  dropping them; only past this pitch (tens of thousands in one cell) is a sample drawn. */
const MIN_PITCH = 0.22;
/** World diameter of a size-1 node with the bundled themes (`base_size` 0.6 × 2.4). */
const NODE_WORLD_DIAMETER = 1.44;
/** Node size for a block with this spacing: ~60 % of the pitch, so a thin gap always remains. */
function blockNodeSize(pitch: number): number {
  return Math.min(1, Math.max(0.12, (pitch * 0.6) / NODE_WORLD_DIAMETER));
}

/** `limit` items spread evenly over `items` (keeps the block's time order representative). */
function sample<T>(items: T[], limit: number): T[] {
  if (items.length <= limit) return items;
  const out: T[] = [];
  for (let i = 0; i < limit; i += 1) {
    const item = items[Math.floor(((i + 0.5) * items.length) / limit)];
    if (item !== undefined) out.push(item);
  }
  return out;
}
const HALF_HEIGHT = 55;

interface Group {
  source: ResolvedGroup;
  nodes: ResolvedNode[];
}

interface Cell {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface TreeSlot {
  group: Group;
  children: TreeSlot[];
}

function unit(value: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0;
}

function seed(id: Uuid): number {
  let hash = 2166136261;
  for (let i = 0; i < id.length; i++) hash = Math.imul(hash ^ id.charCodeAt(i), 16777619);
  hash = Math.imul(hash ^ (hash >>> 16), 0x45d9f3b);
  hash ^= hash >>> 16;
  return (hash >>> 0) / 4294967296;
}

// Use a different irrational step from the azimuth for evenly filled 3D bodies.
function volumeRadius(index: number): number {
  return Math.cbrt(((index + 0.5) * Math.SQRT2) % 1);
}

function polar(radius: number, angle: number, x = 0, y = 0, z = 0): Vec3 {
  return [x + radius * Math.cos(angle), y + radius * Math.sin(angle), z];
}

// Dense rings use a narrow band of tracks, with roughly the same radial and tangential pitch.
function ringTracks(count: number, radius: number, bandwidth: number): number {
  return Math.max(1, Math.round(Math.sqrt(count * bandwidth / (TAU * radius))));
}

function trackRadius(index: number, tracks: number, radius: number, bandwidth: number): number {
  return tracks === 1 ? radius : radius + ((index % tracks + 0.5) / tracks - 0.5) * bandwidth;
}

function tiles(count: number, width: number, height: number): { columns: number; rows: number } {
  const columns = Math.max(1, Math.min(count, Math.ceil(Math.sqrt(count * width / height))));
  return { columns, rows: Math.max(1, Math.ceil(count / columns)) };
}

function axis(ticks: AxisTick[], groups: Group[], field: "row" | "column") {
  const values = [...ticks];
  const slots = new Map(values.map(({ key }, index) => [key, index]));
  for (const { source } of groups) {
    const key = source[field];
    if (key !== null && !slots.has(key)) {
      slots.set(key, values.length);
      values.push({ key, label: key });
    }
  }
  return { values, slot: (key: string | null) => (key === null ? 0 : slots.get(key) ?? 0) };
}

function columns<T>(items: T[], cell: Cell, place: (item: T, slot: Cell) => void) {
  const first = items[0];
  if (items.length === 1 && first !== undefined) {
    place(first, cell);
    return;
  }
  const width = cell.width / items.length;
  items.forEach((item, index) => place(item, {
    ...cell, width, x: cell.x + (index + 0.5) * width - cell.width / 2,
  }));
}

function frame(layout: CustomGraphLayout): CustomGraphLayout["bounds"] {
  // Keep the camera target at the arrangement origin when cells or lanes are empty.
  const squaredLength = (point: Vec3) => point[0] ** 2 + point[1] ** 2 + point[2] ** 2;
  let squaredRadius = 1;
  for (const point of layout.positions.values()) squaredRadius = Math.max(squaredRadius, squaredLength(point));
  for (const { position } of layout.labels) squaredRadius = Math.max(squaredRadius, squaredLength(position));
  for (const { from, to } of layout.guides) squaredRadius = Math.max(squaredRadius, squaredLength(from), squaredLength(to));
  let radius = Math.sqrt(squaredRadius);
  for (const bubble of layout.bubbles) radius = Math.max(radius, Math.sqrt(squaredLength(bubble.position)) + bubble.radius);
  return { center: [0, 0, 0], radius };
}

export const computeCustomLayout: ComputeCustomLayout = (graph) => {
  const { spec, rows, columns: ticks, groups, nodes, pairs, links } = graph;
  const { arrange } = spec;
  const flat = spec.view === "2d";
  const layout: CustomGraphLayout = {
    flat, positions: new Map(), sizes: new Map(), labels: [], bubbles: [], guides: [],
    bounds: { center: [0, 0, 0], radius: 1 },
  };
  const entries: Group[] = [];
  const byIndex = new Map<number, Group>();
  for (const source of groups) {
    const group: Group = { source, nodes: [] };
    entries.push(group);
    byIndex.set(source.index, group);
  }
  // Tidy block layouts (grid, timeline, compare) keep every node the same size so the rows
  // and columns stay clean; size.by applies to the free forms.
  const blockLayout = arrange.kind === "grid" || arrange.kind === "timeline" || arrange.kind === "compare";
  const variableSize = !blockLayout && spec.size !== undefined && spec.size.by !== "fixed";
  const colors = new Map<Uuid, string>();
  for (const node of nodes) {
    if (node.color) colors.set(node.memory_id, node.color);
    byIndex.get(node.group)?.nodes.push(node);
    layout.sizes.set(node.memory_id, variableSize ? 0.5 + 1.5 * unit(node.value) : 1);
  }

  const showGroups = spec.labels?.groups ?? true;
  const showAxes = spec.labels?.axes ?? true;
  const showCounts = spec.labels?.counts ?? true;
  const guide = (kind: CustomGuide["kind"], from: Vec3, to: Vec3) => layout.guides.push({ kind, from, to });
  const label = (kind: CustomLabel["kind"], text: string, position: Vec3, align: CustomLabel["align"] = "center", color?: string | null) =>
    layout.labels.push({ kind, text, position, align, color });

  function outline(kind: "ring" | "orbit", x: number, y: number, radius: number, segments: number) {
    const start = polar(radius, 0, x, y);
    let previous = start;
    for (let i = 1; i < segments; i++) {
      const next = polar(radius, TAU * i / segments, x, y);
      guide(kind, previous, next);
      previous = next;
    }
    guide(kind, previous, start);
  }

  /** `full` = "name · N"; `count` = only "N" (grid cells: the row and column already name them);
   *  `none` = no caption (timeline lanes are labelled once per lane). */
  function annotate(
    group: Group,
    caption: Vec3,
    edge: Vec3,
    limit: number,
    mode: "full" | "count" | "none" = "full",
    align: CustomLabel["align"] = "center",
  ) {
    const { index, color, count, shown, label: name } = group.source;
    if (mode === "full" && showGroups) {
      label("group", showCounts ? `${name} · ${count}` : name, caption, align, color);
    } else if (mode === "count" && showCounts && count > 0) {
      label("group", String(count), caption, align, color);
    }
    const folded = count - shown;
    if (folded > 0) {
      const radius = Math.min(limit, 0.75 + 0.65 * Math.log1p(folded));
      layout.bubbles.push({ group: index, position: edge, count: folded, radius, color });
    }
  }

  function cluster(
    members: ResolvedNode[],
    cell: Cell,
    form: CellLayout,
    group?: Group,
    caption: "full" | "count" = "full",
  ) {
    const { x, y, width, height } = cell;
    const folded = group && group.source.count > group.source.shown;
    const radiusLimit = Math.min(width, height) * 0.08;
    const marginX = width * 0.09;
    const marginY = height * 0.1;
    const usableWidth = width - 2 * marginX - (folded ? 2.4 * radiusLimit : 0);
    const usableHeight = height - 2 * marginY - (group && showGroups && caption === "full" ? height * 0.13 : height * 0.06);
    const centerX = x - (folded ? 1.2 * radiusLimit : 0);
    const centerY = y - (group && showGroups && caption === "full" ? height * 0.065 : height * 0.03);
    if (group) {
      // Grid cells show a small count in their top-right corner; other clusters a centered name.
      const captionAt: Vec3 =
        caption === "count" ? [x + width / 2 - marginX * 0.4, y + height / 2 - marginY * 0.55, 0] : [x, y + height * 0.39, 0];
      annotate(
        group,
        captionAt,
        [x + width / 2 - marginX - radiusLimit, centerY, 0],
        radiusLimit,
        caption,
        caption === "count" ? "right" : "center",
      );
    }

    // Same rule as timelines: never a solid slab — past the cell's capacity at MIN_PITCH, an
    // even sample is drawn (the caption keeps the real count).
    const capacity =
      Math.max(1, Math.floor(usableWidth / MIN_PITCH)) * Math.max(1, Math.floor(usableHeight / MIN_PITCH));
    members = sample(members, capacity);
    const count = members.length;
    if (count === 1) {
      const node = members[0];
      if (node) layout.positions.set(node.memory_id, [centerX, centerY, 0]);
      return;
    }
    const { columns: across, rows: down } = tiles(count, usableWidth, usableHeight);
    const dx = usableWidth / across;
    const dy = usableHeight / down;
    const radius = Math.min(usableWidth, usableHeight) / 2;
    const ringRadius = radius * 0.72;
    const bandwidth = radius * 0.48;
    const tracks = form === "ring" ? ringTracks(count, ringRadius, bandwidth) : 1;
    members.forEach((node, i) => {
      let position: Vec3;
      if (form === "ring") {
        position = polar(trackRadius(i, tracks, ringRadius, bandwidth), TAU * i / count, centerX, centerY);
      } else if (form === "sphere") {
        const height = 1 - 2 * (i + 0.5) / count;
        position = flat
          ? polar(radius * Math.sqrt((i + 0.5) / count), i * GOLDEN_ANGLE, centerX, centerY)
          : polar(radius * Math.sqrt(1 - height * height), i * GOLDEN_ANGLE, centerX, centerY, radius * height);
      } else {
        const row = Math.floor(i / across);
        const inRow = Math.min(across, count - row * across);
        position = [
          centerX + (i % across - (inRow - 1) / 2) * dx,
          centerY + ((down - 1) / 2 - row) * dy,
          0,
        ];
      }
      layout.positions.set(node.memory_id, position);
      if (blockLayout) layout.sizes.set(node.memory_id, blockNodeSize(Math.min(dx, dy)));
    });
  }

  function grid(compare: boolean, form: CellLayout) {
    const rowAxis = axis(rows, entries, "row");
    const columnAxis = axis(ticks, compare ? [] : entries, "column");
    const rowCount = Math.max(1, rowAxis.values.length);
    const columnCount = compare ? 2 : Math.max(1, columnAxis.values.length);
    const width = 2 * HALF_WIDTH / columnCount;
    const height = 2 * HALF_HEIGHT / rowCount;
    const cellAt = (row: number, col: number): Cell => ({
      x: -HALF_WIDTH + (col + 0.5) * width, y: HALF_HEIGHT - (row + 0.5) * height, width, height,
    });
    type Slot = { nodes: ResolvedNode[]; annotation?: Group };
    const occupied = new Map<number, Slot | Slot[]>();
    function add(row: number, col: number, members: ResolvedNode[], annotation?: Group) {
      const index = row * columnCount + col;
      const slot = { nodes: members, annotation };
      const cell = occupied.get(index);
      if (Array.isArray(cell)) cell.push(slot);
      else occupied.set(index, cell ? [cell, slot] : slot);
    }
    for (const group of entries) {
      const row = rowAxis.slot(group.source.row);
      const col = columnAxis.slot(group.source.column);
      if (!compare) {
        add(row, col, group.nodes, group);
        continue;
      }
      const first = group.nodes[0];
      if (!first || group.nodes.every(({ right }) => right === first.right)) {
        add(row, first ? Number(first.right) : Number(col === 1), group.nodes, group);
        continue;
      }
      const left: ResolvedNode[] = [];
      const right: ResolvedNode[] = [];
      for (const node of group.nodes) (node.right ? right : left).push(node);
      add(row, 0, left, group);
      add(row, 1, right);
    }
    for (const [index, cell] of occupied) {
      const bounds = cellAt(Math.floor(index / columnCount), index % columnCount);
      if (Array.isArray(cell)) columns(cell, bounds, (slot, area) => cluster(slot.nodes, area, form, slot.annotation, "count"));
      else cluster(cell.nodes, bounds, form, cell.annotation, "count");
    }
    if (showGroups) {
      rowAxis.values.forEach((tick, i) => label("row", tick.label, [-HALF_WIDTH - 5, cellAt(i, 0).y, 0], "right"));
      columnAxis.values.slice(0, columnCount).forEach((tick, i) => label("column", tick.label, [cellAt(0, i).x, HALF_HEIGHT + 5, 0]));
    }
    if (spec.dividers?.rows) {
      for (let i = 1; i < rowCount; i++) {
        const y = HALF_HEIGHT - i * height;
        guide("divider", [-HALF_WIDTH, y, 0], [HALF_WIDTH, y, 0]);
      }
    }
    if (compare || spec.dividers?.columns) {
      for (let i = 1; i < columnCount; i++) {
        const x = -HALF_WIDTH + i * width;
        guide("divider", [x, -HALF_HEIGHT, 0], [x, HALF_HEIGHT, 0]);
      }
    }
  }

  function timeline() {
    // One horizontal band per lane; every group of the lane shares it. Inside a band, nodes sit
    // in time columns (one per tick) and fill each column as a compact block, so thousands of
    // nodes per day read as a solid bar instead of a thin line.
    const laneAxis = axis(rows, entries, "row");
    const laneCount = Math.max(1, laneAxis.values.length);
    const laneHeight = (2 * HALF_HEIGHT) / laneCount;
    const start = -HALF_WIDTH + 8;
    const span = 2 * (HALF_WIDTH - 8);
    const tickCount = Math.max(1, ticks.length);
    const slot = span / tickCount;
    // The backend groups nodes by (lane, tick): the group's column key is its exact tick.
    const tickIndex = new Map(ticks.map((t, i) => [t.key, i]));
    const columnOfNode = new Map<Uuid, number>();
    const columnOf = (node: ResolvedNode) =>
      columnOfNode.get(node.memory_id) ?? Math.min(tickCount - 1, Math.floor(unit(node.value) * tickCount));

    const lanes: ResolvedNode[][] = Array.from({ length: laneCount }, () => []);
    for (const group of entries) {
      const lane = lanes[laneAxis.slot(group.source.row)];
      const col = group.source.column ? tickIndex.get(group.source.column) : undefined;
      if (col !== undefined) for (const node of group.nodes) columnOfNode.set(node.memory_id, col);
      if (lane) lane.push(...group.nodes);
      annotate(group, [0, 0, 0], [HALF_WIDTH - 2.5, HALF_HEIGHT - (laneAxis.slot(group.source.row) + 0.5) * laneHeight, 0], Math.min(2.4, laneHeight * 0.12), "none");
    }

    // Bucket every lane by time column first, so one grid fits the densest day of the whole
    // graph: every lane then uses the same spacing and each day reads as a tidy block growing
    // up from its lane's baseline (sparse days = one short centered row).
    const byLane = lanes.map((members) => {
      const columns: ResolvedNode[][] = Array.from({ length: tickCount }, () => []);
      for (const node of members) columns[columnOf(node)]?.push(node);
      for (const column of columns) column.sort((a, b) => unit(a.value) - unit(b.value) || (a.memory_id < b.memory_id ? -1 : 1));
      return columns;
    });
    const usableW = slot * 0.8;
    const usableH = laneHeight * 0.72;
    // Lane spacing: just enough for the lane's densest day, never wider than ~1/11 of a day
    // column, so sparse lanes stay compact and dense ones shrink their nodes to fit.
    const laneGrid = (columns: ResolvedNode[][]) => {
      const laneDensest = Math.max(1, ...columns.map((c) => c.length));
      const laneAcross = Math.max(1, Math.min(Math.ceil(Math.sqrt((laneDensest * usableW) / usableH)), laneDensest));
      const laneDown = Math.max(1, Math.ceil(laneDensest / laneAcross));
      const lanePitch = Math.min(usableW / laneAcross, usableH / laneDown);
      return {
        across: laneAcross,
        step: Math.max(MIN_PITCH, Math.min(lanePitch, slot * 0.09)),
      };
    };

    byLane.forEach((columns, index) => {
      const { step } = laneGrid(columns);
      // At this spacing a day column holds at most capacity nodes; more show as an even sample.
      const across = Math.max(1, Math.floor(usableW / step));
      const capacity = across * Math.max(1, Math.floor(usableH / step));
      const top = HALF_HEIGHT - index * laneHeight;
      const centerY = top - laneHeight / 2;
      const baseline = centerY - usableH / 2;
      const tick = laneAxis.values[index];
      if (tick && showGroups) label("row", tick.label, [-HALF_WIDTH - 5, centerY, 0], "right");
      if (index > 0 && spec.dividers?.rows !== false) guide("divider", [-HALF_WIDTH, top, 0], [HALF_WIDTH, top, 0]);

      columns.forEach((full, c) => {
        if (full.length === 0) return;
        const column = sample(full, capacity);
        const cx = start + (c + 0.5) * slot;
        const perRow = Math.min(across, Math.max(1, Math.ceil(Math.sqrt((column.length * usableW) / usableH))), column.length);
        const rowsHere = Math.ceil(column.length / perRow);
        column.forEach((node, k) => {
          const r = Math.floor(k / perRow);
          const inRow = Math.min(perRow, column.length - r * perRow);
          const x = cx + (k % perRow - (inRow - 1) / 2) * step;
          const y = baseline + (r + 0.5) * step;
          // Depth only in 3D, deterministic, so the block keeps its clean front face.
          const z = flat ? 0 : (seed(node.memory_id) - 0.5) * step * 0.2;
          layout.positions.set(node.memory_id, [x, y, z]);
          layout.sizes.set(node.memory_id, blockNodeSize(step));
        });
        if (showCounts && showGroups) {
          label("group", String(full.length), [cx, baseline + rowsHere * step + Math.max(2, step * 1.5), 0], "center");
        }
      });
    });

    guide("axis", [start, -HALF_HEIGHT, 0], [start + span, -HALF_HEIGHT, 0]);
    if (showAxes) ticks.forEach((tick, index) => {
      const x = start + (index + 0.5) * slot;
      guide("axis", [x, -HALF_HEIGHT, 0], [x, -HALF_HEIGHT - 2, 0]);
      label("axis", tick.label, [x, -HALF_HEIGHT - 5, 0]);
    });
  }

  function rings() {
    const levels: Group[][] = [];
    for (const group of entries) (levels[group.source.level ?? 0] ??= []).push(group);
    const step = Math.min(38, 78 / Math.max(1, levels.length - 1));
    levels.forEach((level, depth) => {
      if (depth === 0) {
        const center = level.length === 1 && level[0]?.nodes.length === 1 ? level[0].nodes[0] : undefined;
        columns(level, { x: 0, y: 0, width: step * 0.82, height: step * 0.82 }, (group, cell) =>
          cluster(group.nodes, cell, "sphere", group));
        if (center) layout.positions.set(center.memory_id, [0, 0, 0]);
        return;
      }
      const radius = depth * step;
      outline("ring", 0, 0, radius, 64);
      const slots = level.reduce((total, group) => total + Math.max(1, group.nodes.length), 0);
      const bandwidth = step * 0.42;
      const tracks = ringTracks(slots, radius, bandwidth);
      const pitch = Math.min(bandwidth / tracks, TAU * radius * tracks / slots);
      const size = blockNodeSize(pitch);
      let start = 0;
      for (const group of level) {
        const length = Math.max(1, group.nodes.length);
        const angle = level.length === 1 ? depth * GOLDEN_ANGLE : (start + length / 2) / slots * TAU;
        group.nodes.forEach((node, i) => {
          const index = start + i;
          layout.positions.set(node.memory_id, polar(trackRadius(index, tracks, radius, bandwidth), (index + 0.5) / slots * TAU));
          if (size < 1) layout.sizes.set(node.memory_id, Math.min(layout.sizes.get(node.memory_id) ?? 1, size));
        });
        const offset = step * 0.34;
        const limit = Math.min((offset - bandwidth / 2) * 0.82, (radius - offset) * length / slots);
        annotate(group, polar(radius + offset, angle), polar(radius - offset, angle), limit);
        start += length;
      }
    });
  }

  function tree() {
    const slots = new Map<number, TreeSlot>();
    for (const group of entries) slots.set(group.source.index, { group, children: [] });
    const roots: TreeSlot[] = [];
    for (const slot of slots.values()) {
      const { parent } = slot.group.source;
      const ancestor = parent === null ? undefined : slots.get(parent);
      if (ancestor) ancestor.children.push(slot);
      else roots.push(slot);
    }

    function collect(folder: TreeSlot) {
      const pending = [folder];
      const groups: Group[] = [];
      let count = 0;
      for (const slot of pending) {
        groups.push(slot.group);
        count += slot.group.source.count;
        for (const child of slot.children) pending.push(child);
      }
      return { name: folder.group.source.label, groups, count, color: folder.group.source.color };
    }

    const projects = roots.map(({ group, children }) => {
      const rootGroups = [group];
      let count = group.source.count;
      const sorted = [];
      for (const child of children) {
        const branch = collect(child);
        count += branch.count;
        if ((child.group.source.level ?? 1) === 1) sorted.push(branch);
        else for (const subgroup of branch.groups) rootGroups.push(subgroup);
      }
      sorted.sort((a, b) => b.count - a.count);
      const folders = sorted.slice(0, 12);
      const rest = sorted.slice(12);
      if (rest.length > 0) folders.push({
        name: "Otras carpetas",
        groups: rest.flatMap(({ groups }) => groups),
        count: rest.reduce((sum, { count }) => sum + count, 0),
        color: group.source.color,
      });
      return { group, rootGroups, folders, count };
    });

    const columns = projects.reduce((max, { folders }) => Math.max(max, Math.min(4, folders.length)), 0);
    const columnWidth = 33;
    const rowHeight = 22;
    const projectHeight = (count: number) => Math.max(1, Math.ceil(count / 4)) * rowHeight + 7;
    const rootX = columns === 0 ? 0 : -(columns * columnWidth) / 2;
    const trunkX = rootX + 16;
    let top = projects.reduce((sum, { folders }) => sum + projectHeight(folders.length), 0) / 2;

    function treeLabel(name: string, count: number, x: number, y: number, color?: string | null) {
      if (!showGroups) return;
      const title = Array.from(name);
      const shortName = title.length > 19 ? title.slice(0, 18).join("") + "…" : name;
      label("group", showCounts ? `${shortName} · ${count}` : shortName, [x, y, 0], "center", color);
    }

    function treeDisc(groups: Group[], x: number, y: number) {
      const count = groups.reduce((sum, group) => sum + group.nodes.length, 0);
      // Use one clickable bubble per branch, tied to its original group and exact folded count.
      let foldedGroup: Group | undefined;
      let folded = 0;
      for (const group of groups) {
        const hidden = group.source.count - group.source.shown;
        if (hidden > folded) {
          folded = hidden;
          foldedGroup = group;
        }
      }
      if (foldedGroup) annotate(foldedGroup, [x, y, 0], [x + 11, y, 0], 2.1, "none");
      const radius = 8;
      const size = blockNodeSize(radius * Math.sqrt(Math.PI / Math.max(1, count)));
      let index = 0;
      for (const group of groups) {
        for (const node of group.nodes) {
          const point: Vec3 = count === 1 ? [x, y, 0] :
            polar(radius * Math.sqrt((index + 0.5) / count), index * GOLDEN_ANGLE, x, y);
          layout.positions.set(node.memory_id, point);
          layout.sizes.set(node.memory_id, (layout.sizes.get(node.memory_id) ?? 1) * size);
          index++;
        }
      }
    }

    for (const { group, rootGroups, folders, count } of projects) {
      const rootY = top - 13;
      treeLabel(group.source.label, count, rootX, top - 5.5, group.source.color);
      treeDisc(rootGroups, rootX, rootY - 2);
      if (folders.length > 0) guide("branch", [rootX + 8, rootY, 0], [trunkX, rootY, 0]);
      let trunkY = rootY;
      for (let offset = 0; offset < folders.length; offset += 4) {
        const row = folders.slice(offset, offset + 4);
        const railY = top - 2 - (offset / 4) * rowHeight;
        guide("branch", [trunkX, trunkY, 0], [trunkX, railY, 0]);
        guide("branch", [trunkX, railY, 0], [rootX + row.length * columnWidth, railY, 0]);
        row.forEach(({ name, count, groups, color }, column) => {
          const x = rootX + (column + 1) * columnWidth;
          guide("branch", [x, railY, 0], [x, railY - 1.4, 0]);
          treeLabel(name, count, x, railY - 3.5, color);
          treeDisc(groups, x, railY - 13);
        });
        trunkY = railY;
      }
      top -= projectHeight(folders.length);
    }
  }

  function pairGrid() {
    const placed = new Set<Uuid>();
    const sections: Record<"conflicts" | "duplicates", typeof pairs> = { conflicts: [], duplicates: [] };
    // Each memory has one position. Keep the first available pair with two free endpoints.
    for (const pair of pairs) {
      const { a, b, kind } = pair;
      if (kind === "both" || a === b || !layout.sizes.has(a) || !layout.sizes.has(b) || placed.has(a) || placed.has(b)) continue;
      sections[kind].push(pair);
      placed.add(a);
      placed.add(b);
    }
    const paired = [
      { name: "Se contradicen", matches: sections.conflicts },
      { name: "Repetidas", matches: sections.duplicates },
    ].filter(({ matches }) => matches.length > 0);
    const singles = nodes.filter(({ memory_id }) => !placed.has(memory_id));
    const folded = entries.filter(({ source }) => source.count > source.shown);
    const unmatchedCount = singles.length + folded.length;
    const fullWidth = HALF_WIDTH * 2;
    const fullHeight = HALF_HEIGHT * 2;
    const unmatchedHeight = paired.length === 0 ? fullHeight : unmatchedCount === 0 ? 0 :
      Math.min(fullHeight * 0.5, Math.max(8, fullHeight * unmatchedCount / (unmatchedCount + placed.size)));
    const pairedHeight = fullHeight - unmatchedHeight;
    const sectionWidth = fullWidth / Math.max(1, paired.length);

    function slots(count: number, width: number, height: number, left: number, top: number) {
      const { columns, rows } = tiles(count, width, height);
      const dx = width / columns;
      const dy = height / rows;
      return {
        dx, dy,
        point: (i: number): Vec3 => [left + (i % columns + 0.5) * dx, top - (Math.floor(i / columns) + 0.5) * dy, 0],
      };
    }

    const header = showGroups ? 8 : 0;
    paired.forEach(({ name, matches }, section) => {
      const left = -HALF_WIDTH + section * sectionWidth;
      const { dx, dy, point } = slots(matches.length, sectionWidth - 6, pairedHeight - header, left + 3, HALF_HEIGHT - header);
      const span = Math.min(dx * 0.42, dy * 0.6, 5);
      if (showGroups) label("group", showCounts ? `${name} · ${matches.length}` : name, [left + sectionWidth / 2, HALF_HEIGHT, 0]);
      matches.forEach(({ a, b }, i) => {
        const [x, y] = point(i);
        const from: Vec3 = [x - span / 2, y, 0];
        const to: Vec3 = [x + span / 2, y, 0];
        layout.positions.set(a, from);
        layout.positions.set(b, to);
        const size = blockNodeSize(Math.min(span * 1.5, dy));
        layout.sizes.set(a, Math.min(layout.sizes.get(a) ?? 1, size));
        layout.sizes.set(b, Math.min(layout.sizes.get(b) ?? 1, size));
        guide("pair", from, to);
      });
    });
    if (unmatchedCount > 0) {
      const { dx, dy, point } = slots(unmatchedCount, fullWidth, unmatchedHeight, -HALF_WIDTH, HALF_HEIGHT - pairedHeight);
      const pitch = Math.min(dx, dy);
      singles.forEach(({ memory_id }, i) => {
        layout.positions.set(memory_id, point(i));
        layout.sizes.set(memory_id, Math.min(layout.sizes.get(memory_id) ?? 1, blockNodeSize(pitch)));
      });
      folded.forEach((group, i) => {
        const at = point(singles.length + i);
        annotate(group, at, at, Math.min(3, pitch * 0.35), "none");
      });
    }
  }

  function shape(form: ShapeForm, grouped: boolean) {
    const count = Math.max(1, entries.reduce((total, group) => total + Math.max(1, group.nodes.length), 0));
    const radius = 72;
    const turns = Math.max(2, Math.min(18, Math.sqrt(count) / 3));
    const ringBandwidth = 12;
    const tracks = form === "ring" ? ringTracks(count, radius, ringBandwidth) : 1;
    let start = 0;
    for (const group of entries) {
      const length = group.nodes.length;
      const slots = Math.max(1, length);
      const phase = start / count * TAU;
      const sector = slots / count * TAU;
      group.nodes.forEach((node, i) => {
        const index = start + i;
        const progress = (index + 0.5) / count;
        const local = (i + 0.5) / length;
        const rotation = (grouped ? i : index) * GOLDEN_ANGLE;
        const angle = grouped ? phase + sector * ((rotation / TAU) % 1) : rotation;
        const height = 1 - 2 * (grouped ? local : progress);
        let point: Vec3;
        switch (form) {
          case "ring":
            point = polar(trackRadius(index, tracks, radius, ringBandwidth), progress * TAU);
            break;
          case "spiral":
            point = polar(radius * Math.sqrt(progress), turns * Math.sqrt(progress) * TAU);
            break;
          case "helix": {
            const angle = turns * progress * TAU;
            point = flat
              ? polar(radius * (0.18 + 0.82 * progress), angle)
              : [42 * Math.cos(angle), (progress - 0.5) * 120, 42 * Math.sin(angle)];
            break;
          }
          case "sphere":
            point = flat
              ? polar(radius * Math.sqrt(grouped ? local : progress), angle)
              : polar(radius * Math.sqrt(1 - height * height), angle, 0, 0, radius * height);
            break;
          case "disc":
            point = polar(radius * Math.sqrt(grouped ? local : progress), angle);
            break;
          case "cloud": {
            const distance = radius * volumeRadius(grouped ? i : index);
            point = flat
              ? polar(radius * Math.sqrt(grouped ? local : progress), angle)
              : polar(distance * Math.sqrt(1 - height * height), angle, 0, 0, distance * height * 0.45);
            break;
          }
        }
        layout.positions.set(node.memory_id, point);
      });
      const progress = (start + slots / 2) / count;
      const angle = form === "spiral" ? turns * Math.sqrt(progress) * TAU : (form === "helix" ? turns : 1) * progress * TAU;
      const adjacent = Math.max(0.08, sector / 4);
      if (form === "helix" && !flat) {
        const y = (progress - 0.5) * 120;
        annotate(group, [51 * Math.cos(angle), y, 51 * Math.sin(angle)], [47 * Math.cos(angle), y, 47 * Math.sin(angle)], 3.2);
      } else {
        annotate(group, polar(86, angle - adjacent), polar(80, angle), Math.min(3.2, Math.max(0.3, radius * sector * 0.18)));
      }
      start += slots;
    }
  }

  function constellations() {
    const { columns, rows } = tiles(entries.length, 1.8, 1);
    const largest = entries.reduce((max, { nodes }) => Math.max(max, nodes.length), 0);
    // Expand the field with density so dust stays sparse at the actual node size.
    const radius = Math.max(24, 0.85 * Math.sqrt(largest));
    const width = radius * 2.65;
    const height = radius * 2.42;
    const skyWidth = Math.max(width, (columns + 0.5) * width);
    const skyHeight = rows * height;

    function skyPoint([x, y]: Vec3): Vec3 {
      const curve = 1 - (x / (skyWidth / 2)) ** 2 - (y / (skyHeight / 2)) ** 2;
      return [x, y, flat ? 0 : radius * 0.58 * curve];
    }

    entries.forEach((group, index) => {
      const row = Math.floor(index / columns);
      const inRow = Math.min(columns, entries.length - row * columns);
      const x = (index % columns - (inRow - 1) / 2) * width + (rows === 1 ? 0 : (row % 2 - 0.5) * width * 0.45);
      const y = ((rows - 1) / 2 - row) * height + radius * 0.2 * Math.sin(index * GOLDEN_ANGLE);
      const ranked = [...group.nodes].sort((a, b) =>
        unit(b.value) - unit(a.value) || a.memory_id.localeCompare(b.memory_id));
      const starCount = Math.min(ranked.length, Math.max(7, Math.min(12, Math.round(Math.log2(ranked.length)))));
      const stars = ranked.slice(0, starCount);
      const dust = ranked.slice(starCount);
      const phase = TAU * seed(stars[0]?.memory_id ?? String(group.source.index));
      const starRadius = radius * 0.69;
      const points = stars.map((node, i) => {
        const hash = seed(node.memory_id);
        const angle = phase + TAU * (i + (hash - 0.5) * 0.86) / starCount;
        const distance = starRadius * (0.12 + 0.88 * seed(`radius:${node.memory_id}`));
        const point = skyPoint(polar(distance, angle, x, y));
        layout.positions.set(node.memory_id, point);
        layout.sizes.set(node.memory_id, 1.9 - 0.55 * i / starCount);
        return point;
      });
      dust.forEach((node, i) => {
        const angle = phase + TAU * seed(`dust:${node.memory_id}`);
        const progress = (i + 0.5) / dust.length;
        // Taper density toward an uneven edge so the dust fades into the surrounding sky.
        const edge = 1 + 0.18 * Math.cos(2 * angle + phase) + 0.12 * Math.sin(3 * angle + phase);
        const distance = radius * edge * Math.sqrt(1 - Math.sqrt(1 - progress));
        layout.positions.set(node.memory_id, skyPoint(polar(distance, angle, x, y)));
        layout.sizes.set(node.memory_id, 0.35);
      });

      // Prim's algorithm on the small set of stars. Dust never participates in the figure.
      const [first, ...remaining] = points;
      if (first) {
        const distance = (a: Vec3, b: Vec3) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;
        const candidates = remaining.map((point) => ({ point, from: first, weight: distance(first, point) }));
        while (candidates.length > 0) {
          const next = candidates.reduce((best, candidate) => candidate.weight < best.weight ? candidate : best);
          guide("link", next.from, next.point);
          candidates.splice(candidates.indexOf(next), 1);
          for (const candidate of candidates) {
            const weight = distance(next.point, candidate.point);
            if (weight < candidate.weight) {
              candidate.weight = weight;
              candidate.from = next.point;
            }
          }
        }
      }

      annotate(group, skyPoint([x, y + radius * 1.1, 0]), skyPoint([x + radius * 1.1, y, 0]), 3.2);
    });
  }

  /**
   * Solar system: one sun (the whole memory) in the center, one planet per group on its own
   * orbit (biggest groups closest), each planet a dense cloud of its memories (a sphere in 3D, a
   * disc in 2D). Orbits lie flat around the sun (XZ plane in 3D, XY in 2D).
   */
  function solarSystem() {
    const planets = [...entries].sort((a, b) => b.nodes.length - a.nodes.length || a.source.index - b.source.index);
    const n = planets.length;
    const total = planets.reduce((sum, p) => sum + p.source.count, 0);
    const maxCount = Math.max(1, ...planets.map((p) => p.nodes.length));
    const inner = n === 1 ? 0 : 24;
    const outer = 92;
    const step = n > 1 ? (outer - inner) / (n - 1) : 0;
    // Plane of the orbits: horizontal in 3D, the screen in 2D.
    const at = (r: number, angle: number, height = 0): Vec3 =>
      flat ? [r * Math.cos(angle), r * Math.sin(angle), 0] : [r * Math.cos(angle), height, r * Math.sin(angle)];
    const circle = (r: number, segments: number, cx: Vec3 = [0, 0, 0]) => {
      for (let k = 0; k < segments; k++) {
        const a0 = (TAU * k) / segments;
        const a1 = (TAU * (k + 1)) / segments;
        const p0 = at(r, a0);
        const p1 = at(r, a1);
        guide("orbit", [p0[0] + cx[0], p0[1] + cx[1], p0[2] + cx[2]], [p1[0] + cx[0], p1[1] + cx[1], p1[2] + cx[2]]);
      }
    };

    if (n > 1) {
      // The sun: drawn by the overlay as a glowing sphere; the title sits just above it.
      layout.sun = { radius: 4.2, color: null };
      if (showGroups) label("group", showCounts ? `Tu memoria · ${total}` : "Tu memoria", [0, flat ? 7.5 : 7.5, 0]);
    }
    const orbitals: NonNullable<CustomGraphLayout["orbitals"]> = [];

    planets.forEach((planet, i) => {
      const orbit = inner + i * step;
      if (orbit > 0) circle(orbit, 96);
      // Spread planets around the sun so none line up behind another.
      const angle = i * 2.399963 + 0.6;
      const center = at(orbit, angle);
      const count = planet.nodes.length;
      // Cloud radius grows with the planet's share, bounded by the gap to the next orbit.
      const room = n > 1 ? Math.min(step * 0.42, 13) : 34;
      const body = Math.max(2.2, room * Math.sqrt(count / maxCount));
      // Node spacing inside the cloud (volume per node in 3D, area per node in 2D).
      const pitch = flat
        ? Math.sqrt((Math.PI * body * body) / Math.max(1, count))
        : Math.cbrt(((4 / 3) * Math.PI * body ** 3) / Math.max(1, count));
      const size = Math.min(1, blockNodeSize(pitch));
      planet.nodes.forEach((node, k) => {
        const t = (k + 0.5) / count;
        let p: Vec3;
        if (flat) {
          // Sunflower disc: even density, no rings.
          const r = body * Math.sqrt(t);
          p = [center[0] + r * Math.cos(k * GOLDEN_ANGLE), center[1] + r * Math.sin(k * GOLDEN_ANGLE), 0];
        } else {
          // Fibonacci directions at radii filling the sphere's volume evenly.
          const y = 1 - 2 * t;
          const ring = Math.sqrt(Math.max(0, 1 - y * y));
          const r = body * volumeRadius(k);
          p = [
            center[0] + r * ring * Math.cos(k * GOLDEN_ANGLE),
            center[1] + r * y,
            center[2] + r * ring * Math.sin(k * GOLDEN_ANGLE),
          ];
        }
        layout.positions.set(node.memory_id, p);
        layout.sizes.set(node.memory_id, variableSize ? (layout.sizes.get(node.memory_id) ?? 1) * size : size);
      });
      const { label: name, count: real, color } = planet.source;
      const labelIndices: number[] = [];
      if (showGroups) {
        labelIndices.push(layout.labels.length);
        label("group", showCounts ? `${name} · ${real}` : name, [center[0], center[1] + body + 3, center[2]], "center", color);
      }
      if (orbit > 0) {
        // Kepler-like: inner planets revolve faster (innermost ≈ one turn per minute).
        orbitals.push({
          members: planet.nodes.map((node) => node.memory_id),
          speed: 0.105 * (inner / orbit) ** 1.5,
          labels: labelIndices,
        });
      }
      const folded = real - planet.source.shown;
      if (folded > 0) {
        layout.bubbles.push({
          group: planet.source.index,
          position: [center[0] + body + 2.5, center[1], center[2]],
          count: folded,
          radius: Math.min(3, 0.75 + 0.65 * Math.log1p(folded)),
          color,
        });
      }
    });
    if (orbitals.length > 0) layout.orbitals = orbitals;
  }

  switch (arrange.kind) {
    case "grid": grid(false, arrange.within ?? "pile"); break;
    case "timeline": timeline(); break;
    case "focus":
    case "rings": rings(); break;
    case "tree": tree(); break;
    case "compare": grid(true, "pile"); break;
    case "pairs": pairGrid(); break;
    case "shape": shape(arrange.form, arrange.group_by != null); break;
    case "orbits": solarSystem(); break;
    case "constellations": constellations(); break;
    case "scene": break;
  }

  if (colors.size > 0) layout.colors = colors;
  if (arrange.kind === "scene") layoutScene(graph, layout);
  // These arrangements have their own guides. Resolved links would obscure their structure.
  if (!layout.orbitals && arrange.kind !== "constellations" && arrange.kind !== "tree" && arrange.kind !== "pairs") {
    for (const link of links ?? []) {
      const a = layout.positions.get(link.a);
      const b = layout.positions.get(link.b);
      if (a && b) guide("link", a, b);
    }
  }
  layout.bounds = frame(layout);
  return layout;
};
