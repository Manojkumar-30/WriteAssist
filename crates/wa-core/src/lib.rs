//! Core engine: provider interfaces, ranking and orchestration.

mod orchestrator;
mod provider;
mod ranking;

pub use orchestrator::{AnalyseError, Limits, Orchestrator};
pub use provider::{
    AiProvider, GrammarProvider, ProviderError, RewriteGoal, RewriteRequest, RewriteResponse,
};
pub use ranking::rank;
