//! # cobalt-mcp
//!
//! The single Cobalt daemon and its interfaces:
//! - [`daemon::Daemon`]: sole writer, write queue, read-only mode, live events, status.
//! - [`tools`]: the 7 MCP tools of `docs/MCP_SPEC.md` (scrubber + firewall + telemetry).
//! - [`protocol::Session`]: MCP JSON-RPC session shared by every transport.
//! - [`socket`]: authenticated local socket + the `cobalt --mcp-stdio` bridge.
//! - [`http`]: MCP streamable HTTP + legacy SSE, REST API with OpenAPI/Swagger, WebSocket.

pub mod capture;
pub mod capture_install;
pub mod connectors;
mod context_cost;
pub mod daemon;
pub mod graphs;
pub mod http;
mod liveness;
pub mod news;
mod preferences;
pub mod project;
pub mod proposals;
pub mod protocol;
mod render;
pub mod setup;
pub mod shaping;
pub mod socket;
pub mod tools;
pub mod uninstall;
mod writes;

pub use daemon::{Daemon, DaemonEvent, EventSink, NullSink};
pub use project::ClientContext;
pub use protocol::Session;
