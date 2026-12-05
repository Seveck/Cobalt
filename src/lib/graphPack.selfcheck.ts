/**
 * Cross-language check of the packed graph format. Produce the input with
 *   COBALT_GRAPH_PACK_DUMP=/tmp/g.bin cargo test -p cobalt-core packed_graph_round_trips
 * then run: npx tsx src/lib/graphPack.selfcheck.ts /tmp/g.bin
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { unpackResolvedGraph } from "./graphPack";

const file = process.argv[2];
assert.ok(file, "usage: graphPack.selfcheck.ts <packed file>");
const raw = readFileSync(file);
const graph = unpackResolvedGraph(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength));

assert.equal(graph.total_nodes, 3);
assert.deepEqual(graph.rows, [{ key: "a", label: "Á ñ" }]);
assert.deepEqual(graph.notes, ["nota"]);
assert.equal(graph.nodes.length, 2);
assert.deepEqual(graph.nodes[0], {
  memory_id: "00000000-0000-0000-0000-000000000001",
  group: 0,
  value: 0.5,
  time: "2025-12-03T22:13:20.123Z",
  right: false,
  color: "#1a2b3c",
});
assert.deepEqual(graph.nodes[1], {
  memory_id: "ffffffff-ffff-ffff-ffff-ffffffffffff",
  group: 7,
  value: 1,
  time: null,
  right: true,
  color: null,
});
// Same input as the number-array IPC fallback.
assert.deepEqual(unpackResolvedGraph(Array.from(raw)), graph);
console.log("graphPack selfcheck ok");
