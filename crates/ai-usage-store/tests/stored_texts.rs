//! The texts whose digests the store keeps, against what the TypeScript code wrote in `golden/`.
#![allow(clippy::unwrap_used, reason = "the helpers of these tests fail with the test")]

use std::cmp::Ordering;

use ai_usage_domain::json_input::{self, ExactJson};
use ai_usage_domain::json_output::{canonical, sha256_hex, stringify};
use ai_usage_store::quota_observation::{fingerprint, instant_ms, parse, reset_credits_text};
use ai_usage_store::text_order::TextOrder;
use serde_json::{Value, json};

fn golden(text: &str) -> Value {
    serde_json::from_str(text).unwrap()
}

#[test]
fn json_is_written_as_javascript_writes_it() {
    for case in golden(include_str!("golden/json-texts.json")).as_array().unwrap() {
        let text = case["text"].as_str().unwrap();
        let value: Value = json_input::from_str(text).unwrap();
        assert_eq!(stringify(&value), case["stringified"], "{text}");
        assert_eq!(canonical(&value), case["canonical"], "{text}");
        assert_eq!(sha256_hex(&canonical(&value)), case["digest"], "{text}");
    }
}

#[test]
fn texts_are_ordered_as_locale_compare_orders_them() {
    let golden = golden(include_str!("golden/text-order.json"));
    let names: Vec<&str> = golden["names"]
        .as_array()
        .unwrap()
        .iter()
        .map(|name| name.as_str().unwrap())
        .collect();
    let order = TextOrder::new().unwrap();
    let mut differences = Vec::new();
    for (left, row) in names.iter().zip(golden["order"].as_array().unwrap()) {
        for (right, expected) in names.iter().zip(row.as_str().unwrap().chars()) {
            let compared = match order.compare(left, right) {
                Ordering::Less => '-',
                Ordering::Equal => '0',
                Ordering::Greater => '+',
            };
            if compared != expected {
                differences.push(format!("{left:?} {compared} {right:?}, expected {expected}"));
            }
        }
    }
    assert!(differences.is_empty(), "{differences:#?}");
}

/// Bun has the data of Unicode 17 and answers the reverse. When the two agree, the note in `text_order` can go.
#[test]
fn a_sign_that_unicode_moved_is_a_known_difference() {
    let order = TextOrder::new().unwrap();
    assert_eq!(order.compare("\u{20c2}", "z"), Ordering::Less);
}

#[test]
fn a_quota_observation_is_accepted_and_hashed_as_before() {
    for case in golden(include_str!("golden/quota-observations.json"))
        .as_array()
        .unwrap()
    {
        let exact = match case["text"].as_str() {
            Some(text) => ExactJson::read(text).unwrap(),
            None => case["value"].clone().into(),
        };
        let value = exact.value();
        assert_eq!(case["fingerprint"], json!(fingerprint(&exact).unwrap()), "{value}");
        let Some(observation) = parse(value) else {
            continue;
        };
        assert_eq!(case["windows"], observation.windows.len(), "{value}");
        assert_eq!(case["resetCredits"], json!(reset_credits_text(&exact)), "{value}");
    }
}

/// What the sources hand over, as `make-quota.js` of `ai-usage-domain` writes it from the normalizers of the reference.
#[test]
fn a_normalized_observation_comes_back_as_it_was() {
    let golden = golden(include_str!("../../ai-usage-domain/tests/golden/quota.json"));
    for case in golden["observations"].as_array().unwrap() {
        // Its reset is in the year 10000. The strict parser of the reference refuses it too.
        let is_refused = case["name"] == "instants past every date";
        let Some(observation) = parse(&case["expected"]) else {
            assert!(is_refused || case["expected"].is_null(), "{case}");
            continue;
        };
        assert!(!is_refused, "{case}");
        assert_eq!(
            serde_json::to_string(&observation).unwrap(),
            case["expected"].to_string(),
            "{}",
            case["name"]
        );
    }
}

#[test]
fn an_instant_counts_from_1970() {
    assert_eq!(instant_ms("1970-01-01T00:00:00.000Z"), Some(0));
    assert_eq!(instant_ms("1969-12-31T23:59:59.999Z"), Some(-1));
    assert_eq!(instant_ms("2026-07-15T10:00:00.250Z"), Some(1_784_109_600_250));
    assert_eq!(instant_ms("-000001-12-31T23:59:59.999Z"), Some(-62_167_219_200_001));
    assert_eq!(instant_ms("9999-12-31T23:59:59.999Z"), Some(253_402_300_799_999));
    assert_eq!(instant_ms("+010000-01-01T00:00:00.000Z"), Some(253_402_300_800_000));
    assert_eq!(instant_ms("+275760-09-13T00:00:00.001Z"), None);
}
