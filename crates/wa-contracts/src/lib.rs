//! Wire contracts. The TypeScript mirror lives in `packages/contracts`; both sides
//! are tested against the JSON files in `fixtures/` so they cannot drift silently.
//!
//! All text offsets are **UTF-16 code units**. JavaScript, LanguageTool (Java) and
//! Windows use UTF-16 natively; Rust converts at its own boundary (`wa-text`).

use serde::{Deserialize, Serialize};

/// Bumped on any breaking change to the types in this crate.
pub const PROTOCOL_VERSION: u32 = 1;

/// Half-open range in UTF-16 code units.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct TextRange {
    pub start: u32,
    pub end: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum FieldSource {
    Editor,
    Browser,
    Windows,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FieldIdentity {
    pub source: FieldSource,
    pub app_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub domain: Option<String>,
    pub field_id: String,
}

/// Metadata about a field. Deliberately contains **no field value**, so the privacy
/// decision can be made before any text is read.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct FieldDescriptor {
    /// `input`, `textarea`, `contenteditable`, or a native control type.
    pub kind: String,
    pub input_type: Option<String>,
    pub autocomplete: Option<String>,
    pub name: Option<String>,
    pub id: Option<String>,
    pub label: Option<String>,
    pub placeholder: Option<String>,
    pub input_mode: Option<String>,
    pub max_length: Option<u32>,
    pub read_only: bool,
    /// `None` means the platform could not say; such fields are skipped.
    pub is_password: Option<bool>,
    pub is_private_context: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TextSnapshot {
    pub protocol_version: u32,
    pub field: FieldIdentity,
    /// Monotonically increasing per field; every text change bumps it.
    pub revision: u64,
    pub text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub selection: Option<TextRange>,
    /// BCP-47 code or `auto`.
    pub language: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Category {
    Grammar,
    Spelling,
    Punctuation,
    Capitalization,
    Repetition,
    Clarity,
    Conciseness,
    Vocabulary,
    Tone,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineInfo {
    pub provider: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rule_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Suggestion {
    pub id: String,
    pub range: TextRange,
    pub original: String,
    /// `None` when the engine flags a problem but proposes no fix.
    pub replacement: Option<String>,
    pub alternatives: Vec<String>,
    pub category: Category,
    pub explanation: String,
    pub engine: EngineInfo,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AnalysisResult {
    pub protocol_version: u32,
    pub field: FieldIdentity,
    pub revision: u64,
    pub suggestions: Vec<Suggestion>,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn analysis_result_fixture_round_trips() {
        let raw = include_str!("../../../fixtures/analysis-result.json");
        let parsed: AnalysisResult = serde_json::from_str(raw).unwrap();
        assert_eq!(parsed.protocol_version, PROTOCOL_VERSION);
        let again = serde_json::to_value(&parsed).unwrap();
        let original: serde_json::Value = serde_json::from_str(raw).unwrap();
        assert_eq!(again, original);
    }
}
