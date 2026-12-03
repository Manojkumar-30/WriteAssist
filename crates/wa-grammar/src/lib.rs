//! LanguageTool integration. Text is only ever sent to a loopback address, with
//! proxies and redirects disabled, so it cannot leave the machine by this path.

mod client;
mod runtime;

pub use client::{LanguageTool, loopback_url};
pub use runtime::{Runtime, RuntimeError, Started};
