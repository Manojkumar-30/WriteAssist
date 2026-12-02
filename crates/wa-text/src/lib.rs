//! UTF-16 offset handling and the only sanctioned way to apply a suggestion.

use std::ops::Range;
use wa_contracts::{Suggestion, TextRange};

#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum TextError {
    #[error("range {start}..{end} is out of bounds or splits a surrogate pair")]
    InvalidRange { start: u32, end: u32 },
    #[error("the text changed since it was analysed")]
    Stale,
    #[error("suggestion has no replacement")]
    NoReplacement,
}

pub fn utf16_len(text: &str) -> u32 {
    text.chars().map(|c| c.len_utf16() as u32).sum()
}

/// Converts a UTF-16 offset to a UTF-8 byte offset. `None` if out of bounds or
/// inside a surrogate pair.
pub fn utf16_to_byte(text: &str, offset: u32) -> Option<usize> {
    let mut units = 0u32;
    for (byte, c) in text.char_indices() {
        if units == offset {
            return Some(byte);
        }
        units += c.len_utf16() as u32;
        if units > offset {
            return None;
        }
    }
    (units == offset).then_some(text.len())
}

pub fn byte_range(text: &str, range: TextRange) -> Result<Range<usize>, TextError> {
    let invalid = TextError::InvalidRange {
        start: range.start,
        end: range.end,
    };
    if range.start > range.end {
        return Err(invalid);
    }
    match (
        utf16_to_byte(text, range.start),
        utf16_to_byte(text, range.end),
    ) {
        (Some(s), Some(e)) => Ok(s..e),
        _ => Err(invalid),
    }
}

pub fn slice(text: &str, range: TextRange) -> Result<&str, TextError> {
    Ok(&text[byte_range(text, range)?])
}

/// Applies `suggestion` only if the text under its range is still exactly what was
/// analysed and the revision is unchanged.
pub fn apply_suggestion(
    text: &str,
    current_revision: u64,
    analysed_revision: u64,
    suggestion: &Suggestion,
    replacement: Option<&str>,
) -> Result<String, TextError> {
    if current_revision != analysed_revision {
        return Err(TextError::Stale);
    }
    let bytes = byte_range(text, suggestion.range).map_err(|_| TextError::Stale)?;
    if text[bytes.clone()] != suggestion.original {
        return Err(TextError::Stale);
    }
    let replacement = replacement
        .or(suggestion.replacement.as_deref())
        .ok_or(TextError::NoReplacement)?;
    let mut out = String::with_capacity(text.len() + replacement.len());
    out.push_str(&text[..bytes.start]);
    out.push_str(replacement);
    out.push_str(&text[bytes.end..]);
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use wa_contracts::{Category, EngineInfo};

    #[derive(serde::Deserialize)]
    struct Case {
        name: String,
        text: String,
        start: u32,
        end: u32,
        slice: String,
        replacement: String,
        result: String,
    }

    fn suggestion(range: TextRange, original: &str, replacement: &str) -> Suggestion {
        Suggestion {
            id: "t".into(),
            range,
            original: original.into(),
            replacement: Some(replacement.into()),
            alternatives: vec![],
            category: Category::Grammar,
            explanation: String::new(),
            engine: EngineInfo {
                provider: "test".into(),
                rule_id: None,
                model: None,
            },
        }
    }

    #[test]
    fn shared_offset_fixtures() {
        let cases: Vec<Case> =
            serde_json::from_str(include_str!("../../../fixtures/offsets.json")).unwrap();
        for c in cases {
            let range = TextRange {
                start: c.start,
                end: c.end,
            };
            assert_eq!(slice(&c.text, range).unwrap(), c.slice, "{}", c.name);
            let s = suggestion(range, &c.slice, &c.replacement);
            assert_eq!(
                apply_suggestion(&c.text, 1, 1, &s, None).unwrap(),
                c.result,
                "{}",
                c.name
            );
        }
    }

    #[test]
    fn rejects_surrogate_split_and_out_of_bounds() {
        assert_eq!(utf16_to_byte("😀", 1), None);
        assert_eq!(utf16_to_byte("ab", 3), None);
        assert!(byte_range("ab", TextRange { start: 2, end: 1 }).is_err());
    }

    #[test]
    fn rejects_stale_revision_and_changed_text() {
        let s = suggestion(TextRange { start: 0, end: 3 }, "teh", "the");
        assert_eq!(
            apply_suggestion("teh", 2, 1, &s, None),
            Err(TextError::Stale)
        );
        assert_eq!(
            apply_suggestion("tea", 1, 1, &s, None),
            Err(TextError::Stale)
        );
        assert_eq!(
            apply_suggestion("te", 1, 1, &s, None),
            Err(TextError::Stale)
        );
    }
}
