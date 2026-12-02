//! Provider interfaces. User text is data: nothing returned by a provider is ever
//! interpreted as a command.

use async_trait::async_trait;
use serde::{Deserialize, Serialize};
use wa_contracts::Suggestion;

#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error, Serialize)]
#[serde(tag = "kind", content = "detail", rename_all = "camelCase")]
pub enum ProviderError {
    #[error("the engine is not reachable: {0}")]
    Unavailable(String),
    #[error("the engine rejected the credentials")]
    Authentication,
    #[error("the engine returned a malformed response: {0}")]
    Malformed(String),
    #[error("the engine timed out")]
    Timeout,
    #[error("the request is not allowed: {0}")]
    NotAllowed(String),
}

#[async_trait]
pub trait GrammarProvider: Send + Sync {
    fn id(&self) -> &'static str;
    async fn check(&self, text: &str, language: &str) -> Result<Vec<Suggestion>, ProviderError>;
    async fn health(&self) -> Result<(), ProviderError>;
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum RewriteGoal {
    Shorten,
    Rephrase,
    Clarify,
    Professional,
    Formal,
    Friendly,
    Polite,
    Paragraph,
    Summarize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RewriteRequest {
    pub text: String,
    pub goal: RewriteGoal,
    pub language: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RewriteResponse {
    pub alternatives: Vec<String>,
    pub explanation: String,
    pub model: String,
}

/// Implemented in Phase 4 (Ollama and optional cloud adapters).
#[async_trait]
pub trait AiProvider: Send + Sync {
    fn id(&self) -> &'static str;
    /// `false` means text leaves the machine and requires explicit opt-in.
    fn is_local(&self) -> bool;
    async fn rewrite(&self, request: &RewriteRequest) -> Result<RewriteResponse, ProviderError>;
    async fn health(&self) -> Result<(), ProviderError>;
}
