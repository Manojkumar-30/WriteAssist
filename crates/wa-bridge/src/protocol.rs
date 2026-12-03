//! Browser ↔ desktop protocol. Mirrored by `packages/contracts/src/bridge.ts`; both
//! run `fixtures/bridge-messages.json`.
//!
//! The method list is the whole attack surface a browser has: there is deliberately
//! no command, filesystem, URL or generic settings access.

use serde::{Deserialize, Serialize};
use wa_contracts::{AnalysisResult, FieldDescriptor, TextSnapshot};

pub const BRIDGE_VERSION: u32 = 1;
/// Largest message accepted from a browser.
pub const MAX_REQUEST_BYTES: usize = 256 * 1024;
/// Chrome and Edge refuse larger messages from a native host.
pub const MAX_RESPONSE_BYTES: usize = 1024 * 1024;
pub const MAX_ID_CHARS: usize = 64;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RequestEnvelope {
    pub v: u32,
    pub id: String,
    pub body: Request,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Browser {
    Chrome,
    Edge,
    Chromium,
}

impl Browser {
    pub fn app_id(self) -> &'static str {
        match self {
            Self::Chrome => "chrome",
            Self::Edge => "msedge",
            Self::Chromium => "chromium",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Page {
    Overview,
    Settings,
    Help,
}

// One message exists at a time and is consumed at once; boxing would only add noise.
#[allow(clippy::large_enum_variant)]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(
    tag = "method",
    content = "params",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum Request {
    Hello {
        versions: Vec<u32>,
        browser: Browser,
        extension_version: String,
    },
    Status {},
    Analyse {
        field: FieldDescriptor,
        snapshot: TextSnapshot,
    },
    Cancel {
        target: String,
    },
    SetPaused {
        paused: bool,
    },
    SetSiteBlocked {
        domain: String,
        blocked: bool,
    },
    AddWord {
        word: String,
    },
    IgnoreRule {
        rule_id: String,
    },
    SetPreferences {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        language: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        debounce_ms: Option<u32>,
    },
    ShowApp {
        page: Page,
    },
    /// Handled by the native host itself: starts the installed desktop app.
    LaunchApp {},
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ResponseEnvelope {
    pub v: u32,
    pub id: String,
    pub outcome: Outcome,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Outcome {
    Ok(Reply),
    Error(BridgeError),
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Preferences {
    pub language: String,
    pub debounce_ms: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StatusReply {
    pub app_version: String,
    pub grammar_ready: bool,
    pub paused: bool,
    pub detail: String,
    pub preferences: Preferences,
    pub blocked_domains: Vec<String>,
}

#[allow(clippy::large_enum_variant)]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", content = "data", rename_all = "camelCase")]
pub enum Reply {
    Welcome {
        protocol: u32,
        #[serde(rename = "appVersion")]
        app_version: String,
    },
    Status(StatusReply),
    Analysis(AnalysisResult),
    Done {},
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ErrorCode {
    UnsupportedVersion,
    InvalidRequest,
    DesktopUnavailable,
    Paused,
    Blocked,
    Superseded,
    Cancelled,
    Busy,
    TooLarge,
    Grammar,
    Internal,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BridgeError {
    pub code: ErrorCode,
    pub message: String,
}

impl BridgeError {
    pub fn new(code: ErrorCode, message: impl ToString) -> Self {
        Self {
            code,
            message: message.to_string(),
        }
    }
}

impl ResponseEnvelope {
    pub fn ok(id: impl Into<String>, reply: Reply) -> Self {
        Self {
            v: BRIDGE_VERSION,
            id: id.into(),
            outcome: Outcome::Ok(reply),
        }
    }

    pub fn error(id: impl Into<String>, code: ErrorCode, message: impl ToString) -> Self {
        Self {
            v: BRIDGE_VERSION,
            id: id.into(),
            outcome: Outcome::Error(BridgeError::new(code, message)),
        }
    }
}

fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= MAX_ID_CHARS
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b':'))
}

/// Parses and validates a request. On failure returns the response to send back.
#[allow(clippy::result_large_err)]
pub fn parse_request(bytes: &[u8]) -> Result<RequestEnvelope, ResponseEnvelope> {
    if bytes.len() > MAX_REQUEST_BYTES {
        return Err(ResponseEnvelope::error(
            "",
            ErrorCode::TooLarge,
            "message too large",
        ));
    }
    match serde_json::from_slice::<RequestEnvelope>(bytes) {
        Ok(envelope) if valid_id(&envelope.id) && envelope.v == BRIDGE_VERSION => Ok(envelope),
        Ok(envelope) if valid_id(&envelope.id) => Err(ResponseEnvelope::error(
            envelope.id,
            ErrorCode::UnsupportedVersion,
            "unsupported protocol version",
        )),
        _ => {
            // Echo the id only if it is well formed, so the caller can fail fast.
            let id = serde_json::from_slice::<serde_json::Value>(bytes)
                .ok()
                .and_then(|v| v.get("id")?.as_str().map(str::to_owned))
                .filter(|id| valid_id(id))
                .unwrap_or_default();
            // The parser's message is dropped: it can quote user text.
            Err(ResponseEnvelope::error(
                id,
                ErrorCode::InvalidRequest,
                "the message does not match the protocol",
            ))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(Deserialize)]
    struct Case {
        name: String,
        direction: String,
        valid: bool,
        message: serde_json::Value,
    }

    #[test]
    fn shared_protocol_fixtures() {
        let cases: Vec<Case> =
            serde_json::from_str(include_str!("../../../fixtures/bridge-messages.json")).unwrap();
        for case in cases {
            let bytes = serde_json::to_vec(&case.message).unwrap();
            let ok = if case.direction == "request" {
                parse_request(&bytes).is_ok()
            } else {
                serde_json::from_slice::<ResponseEnvelope>(&bytes).is_ok()
            };
            assert_eq!(ok, case.valid, "{}", case.name);
        }
    }

    #[test]
    fn rejects_oversized_messages_without_echoing_content() {
        let big = vec![b' '; MAX_REQUEST_BYTES + 1];
        let Err(reply) = parse_request(&big) else {
            panic!("accepted");
        };
        assert!(matches!(reply.outcome, Outcome::Error(e) if e.code == ErrorCode::TooLarge));
        let Err(reply) = parse_request(br#"{"v":1,"id":"a","body":"my secret text"}"#) else {
            panic!("accepted");
        };
        assert!(!serde_json::to_string(&reply).unwrap().contains("secret"));
    }
}
