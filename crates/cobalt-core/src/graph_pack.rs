//! Binary form of a [`ResolvedGraph`] for the desktop UI (contract v1.34.0, `docs/GRAPH_SPEC.md`
//! §6.2): the small parts stay JSON, the nodes become columns, so large graphs are not
//! serialized and parsed as tens of thousands of JSON objects.
//!
//! Layout (little-endian; every column starts aligned to its element size):
//!
//! | Bytes | Content |
//! |---|---|
//! | 0..4 | magic `CGB1` |
//! | 4..8 | `u32` node count `n` |
//! | 8..12 | `u32` JSON length `j` (padded with spaces to a multiple of 8) |
//! | 12..16 | reserved, 0 |
//! | 16.. | JSON of the graph with `nodes: []` |
//! | then | `ids`: `n × 16` UUID bytes |
//! | then | `time`: `n × f64` ms since the Unix epoch, `NaN` = none |
//! | then | `group`: `n × u32` |
//! | then | `value`: `n × f32` |
//! | then | `color`: `n × u32`, `0x01RRGGBB` = `#rrggbb`, `0` = theme decides |
//! | then | `flags`: `n × u8`, bit 0 = `right` |

use crate::error::{CobaltError, Result};
use crate::graph::{ResolvedGraph, ResolvedNode};

pub const PACK_MAGIC: &[u8; 4] = b"CGB1";
const HEADER: usize = 16;
const HAS_COLOR: u32 = 0x0100_0000;

fn color_bits(color: Option<&str>) -> u32 {
    color
        .and_then(|c| c.strip_prefix('#'))
        .filter(|h| h.len() == 6)
        .and_then(|h| u32::from_str_radix(h, 16).ok())
        .map_or(0, |rgb| HAS_COLOR | rgb)
}

/// Encodes `graph` (consumed: its nodes move into the columns).
pub fn pack_resolved_graph(mut graph: ResolvedGraph) -> Result<Vec<u8>> {
    let nodes = std::mem::take(&mut graph.nodes);
    let n = nodes.len();
    let count = u32::try_from(n).map_err(|_| CobaltError::InvalidInput("too many nodes".into()))?;
    let mut json = serde_json::to_vec(&graph)?;
    while json.len() % 8 != 0 {
        json.push(b' ');
    }
    let json_len =
        u32::try_from(json.len()).map_err(|_| CobaltError::InvalidInput("graph too big".into()))?;

    let mut out = Vec::with_capacity(HEADER + json.len() + n * 37);
    out.extend_from_slice(PACK_MAGIC);
    out.extend_from_slice(&count.to_le_bytes());
    out.extend_from_slice(&json_len.to_le_bytes());
    out.extend_from_slice(&0u32.to_le_bytes());
    out.extend_from_slice(&json);
    for node in &nodes {
        out.extend_from_slice(node.memory_id.as_bytes());
    }
    for node in &nodes {
        let ms = node.time.map_or(f64::NAN, |t| t.timestamp_millis() as f64);
        out.extend_from_slice(&ms.to_le_bytes());
    }
    for node in &nodes {
        out.extend_from_slice(&node.group.to_le_bytes());
    }
    for node in &nodes {
        out.extend_from_slice(&(node.value as f32).to_le_bytes());
    }
    for node in &nodes {
        out.extend_from_slice(&color_bits(node.color.as_deref()).to_le_bytes());
    }
    out.extend(nodes.iter().map(|node| u8::from(node.right)));
    Ok(out)
}

/// Decodes [`pack_resolved_graph`] output (tests and tooling; the UI decodes in TypeScript).
pub fn unpack_resolved_graph(bytes: &[u8]) -> Result<ResolvedGraph> {
    let bad = || CobaltError::InvalidInput("invalid packed graph".into());
    let u32_at = |at: usize| -> Result<u32> {
        let b = bytes.get(at..at + 4).ok_or_else(bad)?;
        Ok(u32::from_le_bytes([b[0], b[1], b[2], b[3]]))
    };
    if bytes.get(..4) != Some(PACK_MAGIC.as_slice()) {
        return Err(bad());
    }
    let n = u32_at(4)? as usize;
    let json_len = u32_at(8)? as usize;
    let json = bytes.get(HEADER..HEADER + json_len).ok_or_else(bad)?;
    let mut graph: ResolvedGraph = serde_json::from_slice(json)?;
    let ids = HEADER + json_len;
    let times = ids + n * 16;
    let groups = times + n * 8;
    let values = groups + n * 4;
    let colors = values + n * 4;
    let flags = colors + n * 4;
    if bytes.len() != flags + n {
        return Err(bad());
    }
    graph.nodes = (0..n)
        .map(|i| -> Result<ResolvedNode> {
            let id: [u8; 16] = bytes[ids + i * 16..ids + i * 16 + 16]
                .try_into()
                .map_err(|_| bad())?;
            let t = &bytes[times + i * 8..times + i * 8 + 8];
            let ms = f64::from_le_bytes(t.try_into().map_err(|_| bad())?);
            let v = &bytes[values + i * 4..values + i * 4 + 4];
            let color = u32_at(colors + i * 4)?;
            Ok(ResolvedNode {
                memory_id: uuid::Uuid::from_bytes(id),
                group: u32_at(groups + i * 4)?,
                value: f64::from(f32::from_le_bytes(v.try_into().map_err(|_| bad())?)),
                time: (!ms.is_nan())
                    .then(|| chrono::DateTime::from_timestamp_millis(ms as i64))
                    .flatten(),
                right: bytes[flags + i] & 1 == 1,
                color: (color & HAS_COLOR != 0).then(|| format!("#{:06x}", color & 0x00ff_ffff)),
            })
        })
        .collect::<Result<_>>()?;
    Ok(graph)
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;
    use crate::graph::{AxisTick, GraphSpec};

    fn sample() -> ResolvedGraph {
        let spec: GraphSpec =
            serde_json::from_value(crate::graph::tests::projects_by_weekday()).unwrap();
        let t = chrono::DateTime::from_timestamp_millis(1_764_800_000_123).unwrap();
        ResolvedGraph {
            spec,
            as_of: t,
            total_nodes: 3,
            rows: vec![AxisTick {
                key: "a".into(),
                label: "Á ñ".into(),
            }],
            columns: Vec::new(),
            groups: Vec::new(),
            nodes: vec![
                ResolvedNode {
                    memory_id: uuid::Uuid::from_u128(1),
                    group: 0,
                    value: 0.5,
                    time: Some(t),
                    right: false,
                    color: Some("#1a2b3c".into()),
                },
                ResolvedNode {
                    memory_id: uuid::Uuid::from_u128(u128::MAX),
                    group: 7,
                    value: 1.0,
                    time: None,
                    right: true,
                    color: None,
                },
            ],
            pairs: Vec::new(),
            links: Vec::new(),
            notes: vec!["nota".into()],
            lines: Vec::new(),
        }
    }

    #[test]
    fn packed_graph_round_trips() {
        let graph = sample();
        let bytes = pack_resolved_graph(graph.clone()).unwrap();
        assert_eq!(&bytes[..4], PACK_MAGIC);
        // Columns are aligned: the f64 time column starts on a multiple of 8.
        let json_len = u32::from_le_bytes(bytes[8..12].try_into().unwrap()) as usize;
        assert_eq!((16 + json_len) % 8, 0);
        assert_eq!(unpack_resolved_graph(&bytes).unwrap(), graph);
        // Cross-language check: `src/lib/graphPack.selfcheck.ts` decodes this same file.
        if let Some(path) = std::env::var_os("COBALT_GRAPH_PACK_DUMP") {
            std::fs::write(path, &bytes).unwrap();
        }
    }

    #[test]
    fn an_empty_graph_packs() {
        let mut graph = sample();
        graph.nodes.clear();
        let bytes = pack_resolved_graph(graph.clone()).unwrap();
        assert_eq!(unpack_resolved_graph(&bytes).unwrap(), graph);
    }

    #[test]
    fn truncated_input_is_rejected() {
        let bytes = pack_resolved_graph(sample()).unwrap();
        assert!(unpack_resolved_graph(&bytes[..bytes.len() - 1]).is_err());
        assert!(unpack_resolved_graph(b"nope").is_err());
    }
}
