# Cobalt — Custom Graph Spec (v1, contract v1.25.0)

Source of truth: `crates/cobalt-core/src/graph.rs`, mirrored in `src/types/contracts.ts`.
For the background and the user's decisions, see `docs/GRAPH_REDESIGN.md`.

## 1. Two flows

| | Temporary graph | Saved graph ("Mis gráficos") |
|---|---|---|
| Who creates it | Only the AI assigned to Cobalt's chat | ANY of the user's AIs (local, cloud, MCP clients, the chat) |
| When | To visualize an answer ("muéstrame…") | Only when the user asks for a new graph |
| Tool | assistant `show_graph(spec)` | MCP `create_graph(spec, replace?)` (optional tool, toggled in Conectores) and the same tool in the assistant |
| Stored | Never | Yes (schema v8, table `saved_graphs`), living recipe |
| Listed | No | In the same graph picker as the built-in layouts |
| Exportable | No | Yes, `.cobalt-graph` file (spec JSON) |
| Exit | On close, section change or another graph: smooth morph, every node back to its position, no cuts | Same as any layout switch |

A saved graph is a **living recipe**. It stores the spec, never a snapshot. Relative ranges
(`this_week`…) are resolved each time it opens, and new memories appear automatically.

## 2. The spec

```jsonc
{
  "version": 1,                         // always 1
  "id": "proyectos-esta-semana",        // a-z 0-9 -, 1–48 chars
  "title": "Proyectos de esta semana",  // 1–80 chars, user's language
  "description": "…",                   // optional, ≤ 300 chars
  "view": "3d",                         // 3d | 2d (2d never spins)
  "filter": {                           // all optional; empty = everything
    "projects": ["Cobalt", "global"],   // names or UUIDs; "global" = no project
    "categories": ["decision"], "source_types": ["pdf"], "clients": ["claude-code"],
    "range": { "preset": "this_week" }, // or { "since": "2026-11-01", "until": "2026-12-01" }
    "query": "facturación", "include_archived": false
  },
  "arrange": { "kind": "grid", "rows": "project", "columns": "weekday", "within": "pile" },
  "size":  { "by": "fixed" },           // fixed | usage | tokens | recency | relevance
  "color": { "by": "theme" },           // theme | category | project | source_type | client | age
  "labels": { "groups": true, "axes": true, "counts": true },
  "dividers": { "rows": true, "columns": false },
  "edges": "none",                      // none | real | similar
  "motion": "slow_spin",                // still | slow_spin | drift
  "max_nodes_per_group": null           // omit = draw every node; 10–20000 caps each group
}
```

Range presets: `today`, `yesterday`, `this_week` (Monday-based), `last_week`, `this_month`,
`last_month`, `this_year`, `last_7_days`, `last_30_days`, `last_90_days`.

Dimensions: `project`, `category`, `source_type`, `client`, `folder` (top-level folder in the
project), `day`, `weekday`, `week`, `month`, `year`, `cluster` (v1.34.0: semantic topic, see §6.1).

### 2.1 Arrangements (`arrange.kind`)

| kind | Fields | What it shows |
|---|---|---|
| `grid` | `rows?`, `columns?` (≥ 1, different), `within` | Rows × columns by any two fields (projects × weekdays, category × month…) |
| `timeline` | `by` (day\|week\|month), `lanes?` (non-time) | Evolution along a time axis, optionally one lane per project/category |
| `focus` | `center` {`memory_id` \| `query`}, `rings` 2–8 | Everything related to one memory or topic, closest in the center |
| `rings` | `by` (age\|usage\|relevance\|tokens), `rings` 2–8 | Concentric rings: recent or most used in the center |
| `tree` | — | Project → folders → files → chunks |
| `compare` | `left`, `right` (ranges), `by?` (non-time) | Two periods side by side |
| `pairs` | `show` (conflicts\|duplicates\|both) | Contradictions / duplicates facing each other |
| `shape` | `form` (sphere\|spiral\|disc\|ring\|helix\|cloud), `group_by?` | Ambient form of all selected nodes |
| `orbits` | `by` (non-time) | Solar system: one planet per group, nodes orbiting |
| `constellations` | `group_by?` | Clusters of related nodes joined by faint lines |

### 2.2 Free scenes (`kind: "scene"`, v1.28.0)

A scene lets an AI draw any picture: a city, a real tree, a map, a building and so on. It
composes **shapes filled with memories**, plus free lines.

```jsonc
{ "kind": "scene",
  "elements": [
    // A city: one building per folder on a street grid, height by memory count.
    { "shape": "box", "position": [0, 0, 0], "size": [160, 50, 160],
      "each": "folder", "layout": "grid", "streets": true },
    // A park with everything else.
    { "shape": "disc", "position": [0, -25, 110], "size": [50, 1, 50], "members": { "rest": true }, "label": "Parque" }
  ],
  "lines": [ { "points": [[-90, -25, 95], [90, -25, 95]], "label": "Avenida" } ] }
```

**Element fields:**
- **`shape`:** `box`, `cylinder`, `sphere`, `disc`, `ring`, `line`, `spiral`, `helix`, `cloud` or
  `cone`.
- **`position`:** the center, as `[x, y, z]`. Space spans about −100…100 and y is up.
- **`size`:** width, height and depth. For `line`, the vector to the end point.
- **`label`, `color`.**
- **`members`, which memories fill the shape** (use one option):
  - `{ dimension, value }`: memories whose field equals `value`;
  - `{ rest: true }`: everything left over (at most one element).
- **Generator, one copy of the shape per value of a field** (≤ 60 copies; smaller values merge
  into "Otros"):
  - **`each`:** the field that creates one copy per value;
  - **`layout`:** `grid`, `row`, `circle` or `rings`;
  - **`scale_by_count`:** default true, so taller or bigger means more memories;
  - **`streets`:** draws the grid gaps as streets.

**Resolution order:** elements that pick by value first, then generators, then `rest`. Elements
without members are decorative.

**Limits:**
- 1–200 elements and up to 300 lines.
- **Decorations:** elements without members or `each` (cars, lights, trees) are built from real
  memories too.
  - Each one takes as many leftover memories as its volume holds at a node spacing of 0.7, between
    6 and 400.
  - All decorations together take at most a quarter of the free memories.
  - Only when none are left is a decoration drawn as a thin outline in its color.
- Lines have 2–64 points.
- Coordinates must lie within ±150.

The resolved graph carries each group's shape in `ResolvedGroup.slot` and the polylines in
`ResolvedGraph.lines`. The UI fills each shape with tidy, evenly spaced nodes.

### 2.3 Validation

`GraphSpec::validate` rejects unknown fields anywhere: no code, shaders or URLs are accepted. It
reports **every** problem at once, in plain sentences an AI can fix in one retry, for example:
`invalid graph: id must be 1–48 characters…; grid rows and columns must be different fields`.
`normalized()` makes defaults explicit (2D graphs never spin).

## 3. Resolution (`resolve_graph`)

The backend turns a spec into a `ResolvedGraph`. It decides what to draw, not where.
- **Ranges:** relative ranges are anchored at `as_of`, in the user's local time zone.
- **Filter and search:**
  - the filter uses the active branch;
  - archived memories are skipped unless `include_archived` is set;
  - encrypted memories are skipped;
  - `query` uses the normal hybrid search, without recording hits.
- **Axes:** `rows`/`columns` list the axis values in display order, with plain labels:
  - weekdays start on Monday;
  - projects are listed by node count;
  - time ticks cover the whole range, including empty days, so the grid is complete.
- **Groups:** one per cell, lane, ring, planet, cluster or tree node.
  - `count` is the number of matching memories in the group.
  - `shown` is at most `max_nodes_per_group`. The highest-value nodes are drawn and the rest
    fold into the group's bubble.
  - `notes` explains any grouping in plain words.
- **Nodes:** `value` is the metric normalized to 0..1: the ring for `focus`/`rings`, the position
  for `timeline`, the size for `size.by`.
- **`pairs`:** comes from the conflict/duplicate detectors (`find_conflicts`, `find_duplicates`).
- **`links`:** `edges: similar` and `constellations` add faint links, at most 3 per node, between
  drawn nodes only.
- **Budget:** a resolution returns ≤ 5,000 drawn nodes in total. Beyond that, groups fold more and
  `notes` says so.

## 4. Commands, tools, storage (planned in this version)

- IPC:
  - `resolve_graph({ spec }) → ResolvedGraph`;
  - `list_saved_graphs() → SavedGraph[]`;
  - `save_graph({ spec, replace }) → SavedGraph`;
  - `delete_saved_graph({ id })`;
  - `export_saved_graph({ id, path })`;
  - `import_saved_graph({ path }) → SavedGraph`.
- Event `cobalt://graph-show`: `{ spec, temporary: bool, source_client }`. The UI switches to the
  graph with a morph.
- Assistant tools:
  - `show_graph({ spec })` (temporary);
  - `create_graph({ spec, replace? })` (saved; only when the user asked for a new graph).
- MCP: optional tool `create_graph`.
  - It stores the graph and emits `graph-show`, but only when the Cobalt app runs.
  - `replace: true` updates a saved graph with the same `id` (changing a saved graph never creates
    a copy).
- Storage, schema v8: `saved_graphs(id TEXT PRIMARY KEY, spec_json TEXT NOT NULL CHECK
  (json_valid(spec_json)), created_by TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT
  NOT NULL)`. The migration is additive (one new table), so it runs without a snapshot.

### 4.1 Store trait `GraphRepository` (backend only, not exposed over IPC)

- `graph_rows(GraphRowQuery) → GraphRow[]`.
  - Returns active, readable memories without content: project, source document and file path,
    category, source type and client, status, created and updated times, hits, reuses, relevance
    and tokens.
  - Filters: projects (plus global), categories, source types, clients, activity range, an
    optional id set, archived memories.
  - Rows come newest first and are capped by `limit`.
- `graph_links(ids, max_per_node) → GraphLink[]`: the strongest semantic edges whose two ends are
  in `ids`.
- `list_saved_graphs`, `get_saved_graph(id)`, `save_graph(graph, replace)`,
  `delete_saved_graph(id)`.
  - Saving an existing id without `replace` is a `Conflict`.
  - With `replace`, `created_at` and `created_by` are kept.

## 5. Rendering rules (UI)

- **Layout work** is computed in the layout worker; nothing renders while the graph is unseen.
- **Morphs:**
  - opening and closing a graph morphs every node from and to its current position, eased, with
    no cuts;
  - prefers-reduced-motion is respected, with a short crossfade instead.
- **Bubbles** show their count and open on click into the group's full list.
- **A click on a node** opens its inspector, as in the brain view.
- **Labels and dividers** follow the active theme's colors and fonts, and are readable in 2D and
  3D.

## 6. Spec v2 — design (partly implemented: §6.1 `cluster` and §6.2 since v1.34.0)

Goal: one view format for everything the user explores (built-in layouts, custom graphs and the
control panel), able to grow from 12,000 to millions of memories. Version 2 **extends** this spec
instead of adding a second format: everything above stays valid (`"version": 1` specs keep
loading), saved graphs, export/import and graphs created by AIs keep working.

### 6.1 What changes in the spec

```jsonc
{
  "version": 2,
  // …all v1 fields…
  "order": { "by": "count", "dir": "desc" },  // NEW: count | name | age | usage | relevance | tokens
  "detail": "auto"                             // NEW: auto | groups | all (see 6.3)
}
```

- New dimension **`cluster`** (**implemented in v1.34.0**): semantic clusters computed from the
  real embeddings (deterministic k-means in the store, k = 4–24 from the number of memories),
  labelled "Topic N: word · word · word" with the words that best tell each cluster apart.
  Usable anywhere a dimension is accepted; memories without an embedding go to "No vector".
- `rings` gains **`spokes?`** (a non-time dimension): angle by group, radius by metric (a wheel).
- New arrangements:

| kind | Fields | What it shows |
|---|---|---|
| `calendar` | `year?` | One cell per day, nodes piled by intensity; 3D raises busy days |
| `bars` | `by` (dimension), `metric` (count\|usage\|tokens) | One bar per group, built from the real nodes |
| `ranking` | `by` (dimension), `metric`, `over` (day\|week\|month) | Position of each group over time |
| `flow` | `from`, `to` (dimensions) | Bands from one field to another (e.g. client → project) |

- Swapping axes is a UI action (it rewrites `rows`/`columns`), not a spec field.

How the requested shapes map to Cobalt: grid → `grid`; wheel → `rings` + `spokes`; spheres →
`orbits`; clusters → `constellations` with `group_by: "cluster"`; folders → `tree`; timeline →
`timeline`; calendar, bars, ranking, flow → new kinds above.

### 6.2 Rust → frontend transfer

Unchanged principle: **Rust decides what to draw (filter, groups, values); the layout worker
decides where.** Grid, timeline, calendar and bars positions are O(n) arithmetic, cheap in the
worker, and keeping them there keeps morphs smooth without a round trip.

What changes is the payload (**implemented in v1.34.0** as IPC `resolve_graph_packed`, encoder
`cobalt_core::graph_pack`, decoder `src/lib/graphPack.ts`; `resolve_graph` stays for tools):
`resolve_graph` keeps returning the small JSON part (spec, axes,
groups, labels, notes, totals) and the nodes move to a binary buffer (`tauri::ipc::Response`),
read with `DataView`, little-endian, every column 4-byte aligned:

| Bytes / column | Type | Notes |
|---|---|---|
| header (16 bytes) | `"CGB1"`, `u32 count`, `u32 json_len`, `u32 0` | `json_len` is padded with spaces to a multiple of 8 |
| JSON head | UTF-8 | the `ResolvedGraph` with `nodes: []` |
| `ids` | `count × 16 bytes` | UUID bytes, for click → inspector |
| `time` | `count × f64` | ms since the Unix epoch, `NaN` = none |
| `group` | `count × u32` | index into the JSON `groups` |
| `value` | `count × f32` | metric 0..1 (ring, timeline position, size) |
| `color` | `count × u32` | `0x01RRGGBB` = `#rrggbb`, `0` = the theme decides |
| `flags` | `count × u8` | bit 0 = `right` (compare) |

Stored 3D positions (galaxy / vector map) and per-profile budgets (§6.3) are not in v1.34.0.
The UI discards an answer when a newer graph was requested meanwhile.

### 6.3 Scale and level of detail

- The drawn budget comes from the performance profile instead of a fixed 5,000: Eco 20,000,
  Balanced 75,000, High 250,000 nodes.
- `detail: "auto"`: when the selection exceeds the budget, the first answer draws one point per
  group (size ∝ log of its count); zooming into a group or filtering requests its nodes
  (`resolve_graph_group`), paged like the vector map.
- `groups` always draws aggregates; `all` ignores the budget (only for strong PCs, with a warning).

### 6.4 Rendering

- One `THREE.Points` draw call for all nodes, as today.
- Transitions move to the vertex shader: `aPosFrom`, `aPosTo` and a `uMorph` uniform with ease
  in-out. A new view started mid-transition first captures the current interpolated positions
  as the new `aPosFrom`, so nothing jumps.
- Click → inspector (text and source) and the search shortcut reuse what exists (FTS5 search,
  node inspector).

### 6.5 Phases

1. This design (spec v2, transfer, level of detail).
2. Binary transfer + `cluster` dimension (done in v1.34.0). The shader morph moved after the
   benchmarks: today 54 places read the CPU positions during a transition (edges, labels,
   volumetric nodes), so it only moves to the GPU if phase 4 shows the CPU morph is a bottleneck.
3. Control panel that edits the spec (done): the graph editor in 3D Layouts
   (`custom/GraphEditor.tsx`, pure helpers in `custom/specEdit.ts`, store `graphEditor.ts`) edits
   constellations, grid (swap axes), timeline, rings, orbits and tree; dates, projects, color,
   size, view, counts and links; undo/redo (Ctrl+Z / Ctrl+Y); save, save changes and import.
   Each edit is shown live. Every spec it can produce passes `GraphSpec::validate`
   (`specEdit.selfcheck.ts` + `editor_specs_are_valid`).
4. Benchmarks with 12,000 and 1,000,000 synthetic nodes; report the bottlenecks.
5. `calendar`, `bars`, `ranking`, `flow` and `rings.spokes`.
6. Natural language: the assistant already creates graphs; its tool schema learns the v2 fields.
