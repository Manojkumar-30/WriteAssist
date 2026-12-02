//! Runs the synthetic evaluation set against a real LanguageTool server.
//!
//! `cargo test -p wa-grammar --test live -- --ignored --nocapture`
//! Set `WRITEASSIST_LT_URL` to use a server other than `http://127.0.0.1:8081`.

use serde::Deserialize;
use std::time::Instant;
use wa_core::GrammarProvider;
use wa_grammar::LanguageTool;

#[derive(Deserialize)]
struct Set {
    cases: Vec<Case>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Case {
    id: String,
    text: String,
    must_flag: Vec<String>,
}

#[tokio::test]
#[ignore = "needs a running LanguageTool server"]
async fn evaluation_set_against_real_server() {
    let url =
        std::env::var("WRITEASSIST_LT_URL").unwrap_or_else(|_| "http://127.0.0.1:8081".to_owned());
    let engine = LanguageTool::new(&url).unwrap();
    engine.health().await.expect("LanguageTool is not running");
    let set: Set =
        serde_json::from_str(include_str!("../../../fixtures/writing-evaluation.json")).unwrap();
    let mut failures = Vec::new();
    for case in set.cases {
        let started = Instant::now();
        let found = engine.check(&case.text, "en-US").await.unwrap();
        let originals: Vec<&str> = found.iter().map(|s| s.original.as_str()).collect();
        println!(
            "{:<22} {:>5} ms  {originals:?}",
            case.id,
            started.elapsed().as_millis()
        );
        for expected in &case.must_flag {
            if !originals.iter().any(|o| o == expected) {
                failures.push(format!(
                    "{}: expected {expected:?}, got {originals:?}",
                    case.id
                ));
            }
        }
        // Every reported range must apply cleanly to the analysed text.
        for suggestion in found.iter().filter(|s| s.replacement.is_some()) {
            wa_text::apply_suggestion(&case.text, 1, 1, suggestion, None).unwrap();
        }
    }
    assert!(failures.is_empty(), "{failures:#?}");
}
