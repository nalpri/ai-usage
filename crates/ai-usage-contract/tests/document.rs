//! The approved description of the API is the one its types make.
#![allow(clippy::unwrap_used, reason = "the helpers of these tests fail with the test")]

use ai_usage_contract::openapi::document;

const APPROVED: &str = include_str!("../../../packages/api-client/openapi.json");

#[test]
fn the_approved_description_is_the_one_the_types_make() {
    let made = serde_json::to_value(document()).unwrap();
    let approved: serde_json::Value = serde_json::from_str(APPROVED).unwrap();
    assert!(
        made == approved,
        "packages/api-client/openapi.json is not up to date. Run `bun run generate:api`, and read what it changes."
    );
}
