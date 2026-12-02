//! Fail-closed privacy rules. The browser mirror is `packages/contracts/src/privacy.ts`;
//! both run `fixtures/privacy-fields.json`.

use serde::{Deserialize, Serialize};
use wa_contracts::{FieldDescriptor, FieldIdentity};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DenyReason {
    Password,
    UnknownSafety,
    UnsupportedField,
    ReadOnly,
    SensitiveHint,
    PrivateContext,
    BlockedApplication,
    BlockedDomain,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Decision {
    Allow,
    Deny(DenyReason),
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Policy {
    pub blocked_apps: Vec<String>,
    pub blocked_domains: Vec<String>,
    pub allow_private_context: bool,
}

const SENSITIVE_AUTOCOMPLETE: &[&str] = &["current-password", "new-password", "one-time-code"];

const SENSITIVE_TOKENS: &[&str] = &[
    "password",
    "passwd",
    "pwd",
    "passcode",
    "passphrase",
    "otp",
    "totp",
    "mfa",
    "pin",
    "cvv",
    "cvc",
    "ssn",
    "iban",
    "secret",
    "token",
    "credential",
    "credentials",
    "aadhaar",
    "passport",
];

const SENSITIVE_PHRASES: &[&str] = &[
    "one time",
    "verification code",
    "security code",
    "auth code",
    "card number",
    "credit card",
    "debit card",
    "account number",
    "routing number",
    "api key",
    "apikey",
    "private key",
    "social security",
    "recovery phrase",
    "seed phrase",
];

/// Splits `cardCVV_input` into ` card cvv input ` so matching respects word boundaries.
fn normalise(hint: &str) -> String {
    let mut out = String::from(" ");
    let mut previous_lower = false;
    for c in hint.chars() {
        if c.is_alphanumeric() {
            if c.is_uppercase() && previous_lower {
                out.push(' ');
            }
            previous_lower = c.is_lowercase();
            out.extend(c.to_lowercase());
        } else {
            previous_lower = false;
            if !out.ends_with(' ') {
                out.push(' ');
            }
        }
    }
    if !out.ends_with(' ') {
        out.push(' ');
    }
    out
}

fn looks_sensitive(hint: &str) -> bool {
    let normalised = normalise(hint);
    normalised
        .split_whitespace()
        .any(|t| SENSITIVE_TOKENS.contains(&t))
        || SENSITIVE_PHRASES
            .iter()
            .any(|p| normalised.contains(&format!(" {p} ")))
}

pub fn evaluate_field(field: &FieldDescriptor, policy: &Policy) -> Decision {
    use Decision::Deny;
    let input_type = field
        .input_type
        .as_deref()
        .unwrap_or("")
        .to_ascii_lowercase();
    if field.is_password == Some(true) || input_type == "password" {
        return Deny(DenyReason::Password);
    }
    if field.is_password.is_none() {
        return Deny(DenyReason::UnknownSafety);
    }
    if field.is_private_context && !policy.allow_private_context {
        return Deny(DenyReason::PrivateContext);
    }
    match field.kind.as_str() {
        "textarea" | "contenteditable" | "document" => {}
        "input" if matches!(input_type.as_str(), "" | "text" | "search") => {}
        _ => return Deny(DenyReason::UnsupportedField),
    }
    if field.read_only {
        return Deny(DenyReason::ReadOnly);
    }
    let autocomplete = field
        .autocomplete
        .as_deref()
        .unwrap_or("")
        .to_ascii_lowercase();
    if autocomplete
        .split_whitespace()
        .any(|t| t.starts_with("cc-") || SENSITIVE_AUTOCOMPLETE.contains(&t))
    {
        return Deny(DenyReason::SensitiveHint);
    }
    if field.kind == "input" {
        let numeric = matches!(
            field.input_mode.as_deref(),
            Some("numeric" | "decimal" | "tel")
        );
        let short = field.max_length.is_some_and(|n| n > 0 && n <= 8);
        if numeric || short {
            return Deny(DenyReason::SensitiveHint);
        }
    }
    let hints = [&field.name, &field.id, &field.label, &field.placeholder];
    if hints.into_iter().flatten().any(|h| looks_sensitive(h)) {
        return Deny(DenyReason::SensitiveHint);
    }
    Decision::Allow
}

/// `example.com` blocks itself and its subdomains, never `notexample.com`.
pub fn domain_matches(domain: &str, rule: &str) -> bool {
    let domain = domain.trim().trim_end_matches('.').to_ascii_lowercase();
    let rule = rule
        .trim()
        .trim_start_matches("*.")
        .trim_end_matches('.')
        .to_ascii_lowercase();
    !rule.is_empty() && (domain == rule || domain.ends_with(&format!(".{rule}")))
}

pub fn evaluate(identity: &FieldIdentity, field: &FieldDescriptor, policy: &Policy) -> Decision {
    if policy
        .blocked_apps
        .iter()
        .any(|a| a.trim().eq_ignore_ascii_case(&identity.app_id))
    {
        return Decision::Deny(DenyReason::BlockedApplication);
    }
    if let Some(domain) = &identity.domain
        && policy
            .blocked_domains
            .iter()
            .any(|r| domain_matches(domain, r))
    {
        return Decision::Deny(DenyReason::BlockedDomain);
    }
    evaluate_field(field, policy)
}

#[cfg(test)]
mod tests {
    use super::*;
    use wa_contracts::FieldSource;

    #[derive(Deserialize)]
    struct Case {
        name: String,
        field: FieldDescriptor,
        allow: bool,
    }

    #[test]
    fn shared_field_fixtures() {
        let cases: Vec<Case> =
            serde_json::from_str(include_str!("../../../fixtures/privacy-fields.json")).unwrap();
        for c in cases {
            let allowed = evaluate_field(&c.field, &Policy::default()) == Decision::Allow;
            assert_eq!(allowed, c.allow, "{}", c.name);
        }
    }

    #[test]
    fn blocklists_apply() {
        let policy = Policy {
            blocked_apps: vec!["KeePass.exe".into()],
            blocked_domains: vec!["bank.com".into()],
            ..Policy::default()
        };
        let field = FieldDescriptor {
            kind: "textarea".into(),
            is_password: Some(false),
            ..FieldDescriptor::default()
        };
        let mut identity = FieldIdentity {
            source: FieldSource::Browser,
            app_id: "chrome".into(),
            domain: Some("login.bank.com".into()),
            field_id: "f".into(),
        };
        assert_eq!(
            evaluate(&identity, &field, &policy),
            Decision::Deny(DenyReason::BlockedDomain)
        );
        identity.domain = Some("notbank.com".into());
        assert_eq!(evaluate(&identity, &field, &policy), Decision::Allow);
        identity.app_id = "keepass.exe".into();
        assert_eq!(
            evaluate(&identity, &field, &policy),
            Decision::Deny(DenyReason::BlockedApplication)
        );
    }
}
