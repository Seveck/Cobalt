//! The in-app assistant, with provider adapters and a local confirmation boundary.

mod credentials;
mod engine;
pub mod help;
pub mod provider;
mod tools;

pub use credentials::Providers;
pub use engine::{Assistant, AssistantEvents, SendRequest, StartedTurn};
