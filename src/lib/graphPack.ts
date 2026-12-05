/**
 * Decoder for `resolve_graph_packed` (contract v1.34.0). Mirrors
 * `crates/cobalt-core/src/graph_pack.rs`: a JSON head (the graph with `nodes: []`) followed by
 * the nodes as little-endian columns.
 */
import type { ResolvedGraph, ResolvedNode, Uuid } from "@/types/contracts";

const MAGIC = 0x31424743; // "CGB1" read as a little-endian u32
const HEADER = 16;
const HAS_COLOR = 0x0100_0000;

const HEX = Array.from({ length: 256 }, (_, n) => n.toString(16).padStart(2, "0"));

function uuidAt(bytes: Uint8Array, offset: number): Uuid {
  let id = "";
  for (let i = 0; i < 16; i += 1) {
    if (i === 4 || i === 6 || i === 8 || i === 10) id += "-";
    id += HEX[bytes[offset + i]!];
  }
  return id;
}

/** Tauri delivers raw bytes as an ArrayBuffer (or a number array on the script IPC fallback). */
export function unpackResolvedGraph(data: ArrayBuffer | number[]): ResolvedGraph {
  const buffer = Array.isArray(data) ? Uint8Array.from(data).buffer : data;
  const view = new DataView(buffer);
  const bytes = new Uint8Array(buffer);
  if (buffer.byteLength < HEADER || view.getUint32(0, true) !== MAGIC) {
    throw new Error("Invalid packed graph");
  }
  const n = view.getUint32(4, true);
  const jsonLen = view.getUint32(8, true);
  const ids = HEADER + jsonLen;
  const times = ids + n * 16;
  const groups = times + n * 8;
  const values = groups + n * 4;
  const colors = values + n * 4;
  const flags = colors + n * 4;
  if (buffer.byteLength !== flags + n) throw new Error("Invalid packed graph");

  const head = JSON.parse(
    new TextDecoder().decode(bytes.subarray(HEADER, HEADER + jsonLen)),
  ) as ResolvedGraph;
  const nodes = new Array<ResolvedNode>(n);
  for (let i = 0; i < n; i += 1) {
    const ms = view.getFloat64(times + i * 8, true);
    const color = view.getUint32(colors + i * 4, true);
    nodes[i] = {
      memory_id: uuidAt(bytes, ids + i * 16),
      group: view.getUint32(groups + i * 4, true),
      value: view.getFloat32(values + i * 4, true),
      time: Number.isNaN(ms) ? null : new Date(ms).toISOString(),
      right: (bytes[flags + i]! & 1) === 1,
      color: color & HAS_COLOR ? `#${(color & 0xffffff).toString(16).padStart(6, "0")}` : null,
    };
  }
  head.nodes = nodes;
  return head;
}
