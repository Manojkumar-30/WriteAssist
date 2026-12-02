//! Validates, filters, de-overlaps and orders suggestions.

use std::collections::HashSet;
use wa_contracts::{Category, Suggestion, TextRange};

/// Lower wins when two suggestions overlap.
fn priority(category: Category) -> u8 {
    match category {
        Category::Spelling => 0,
        Category::Grammar => 1,
        Category::Repetition => 2,
        Category::Punctuation => 3,
        Category::Capitalization => 4,
        Category::Clarity => 5,
        Category::Conciseness => 6,
        Category::Vocabulary => 7,
        Category::Tone => 8,
    }
}

fn overlaps(a: TextRange, b: TextRange) -> bool {
    (a.start < b.end && b.start < a.end) || a.start == b.start
}

/// `dictionary` holds lower-cased personal words.
pub fn rank(
    text: &str,
    mut input: Vec<Suggestion>,
    dictionary: &HashSet<String>,
) -> Vec<Suggestion> {
    input.retain(|s| {
        // Never trust a range an engine reports: it must match the analysed text.
        wa_text::slice(text, s.range).is_ok_and(|slice| slice == s.original)
            && s.replacement.as_deref() != Some(s.original.as_str())
            && !(s.category == Category::Spelling
                && dictionary.contains(&s.original.to_lowercase()))
    });
    input.sort_by_key(|s| (priority(s.category), s.range.start, s.range.end));
    let mut accepted: Vec<Suggestion> = Vec::with_capacity(input.len());
    for s in input {
        if !accepted.iter().any(|a| overlaps(a.range, s.range)) {
            accepted.push(s);
        }
    }
    accepted.sort_by_key(|s| s.range.start);
    accepted
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use wa_contracts::EngineInfo;

    pub(crate) fn make(start: u32, end: u32, original: &str, category: Category) -> Suggestion {
        Suggestion {
            id: format!("{start}-{end}-{category:?}"),
            range: TextRange { start, end },
            original: original.into(),
            replacement: Some("x".into()),
            alternatives: vec![],
            category,
            explanation: String::new(),
            engine: EngineInfo {
                provider: "test".into(),
                rule_id: None,
                model: None,
            },
        }
    }

    #[test]
    fn keeps_higher_priority_overlap_and_orders_by_position() {
        let text = "teh cat sat";
        let out = rank(
            text,
            vec![
                make(8, 11, "sat", Category::Vocabulary),
                make(0, 7, "teh cat", Category::Clarity),
                make(0, 3, "teh", Category::Spelling),
            ],
            &HashSet::new(),
        );
        let got: Vec<_> = out.iter().map(|s| s.original.as_str()).collect();
        assert_eq!(got, ["teh", "sat"]);
    }

    #[test]
    fn drops_dictionary_words_and_mismatched_ranges() {
        let dictionary = HashSet::from(["kubectl".to_string()]);
        let out = rank(
            "Kubectl works",
            vec![
                make(0, 7, "Kubectl", Category::Spelling),
                make(8, 13, "wrong", Category::Grammar),
                make(8, 99, "works", Category::Grammar),
            ],
            &dictionary,
        );
        assert!(out.is_empty());
    }
}
