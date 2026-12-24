//! Stored usage rows: which are accepted and what an older one becomes, against the verdicts of the TypeScript code in
//! `golden/usage-rows.json`.
#![allow(
    clippy::indexing_slicing,
    clippy::panic,
    clippy::unwrap_used,
    reason = "the helpers of these tests fail with the test"
)]

use ai_usage_domain::json_output::{canonical, sha256_hex};
use ai_usage_store::text_order::TextOrder;
use ai_usage_store::usage_row::{MigratedRow, RtkSavings, UsageRow};
use serde_json::{Value, json};

fn golden() -> Value {
    serde_json::from_str(include_str!("golden/usage-rows.json")).unwrap()
}

/// Changes one member of the row, or removes it.
fn change(row: &mut Value, place: &[&str], value: &Value, removed: &Value) {
    let (last, parents) = place.split_last().unwrap();
    let parent = parents.iter().fold(row, |object, name| {
        if object.is_array() {
            &mut object[name.parse::<usize>().unwrap()]
        } else {
            &mut object[*name]
        }
    });
    if let Some(items) = parent.as_array_mut() {
        let index: usize = last.parse().unwrap();
        if value == removed {
            items.remove(index);
        } else {
            items[index] = value.clone();
        }
    } else if value == removed {
        parent.as_object_mut().unwrap().shift_remove(*last);
    } else {
        parent[*last] = value.clone();
    }
}

/// Gives the row the digests of its members, so that only its rules are judged.
fn sealed(mut row: Value) -> String {
    let digest = |value: &Value| sha256_hex(&canonical(value));
    if let Some(source) = row["source"].as_object() {
        let part = |name: &str| row.get(name).cloned();
        let path = [source.get("sourcePath"), source.get("artifactPath")];
        let mut identity = json!({
            "models": part("models").filter(|models| !models.is_null()).unwrap_or_else(|| json!([])),
            "sourcePath": path.into_iter().flatten().find(|path| !path.is_null()),
        });
        // A member that is absent is absent from the digest too.
        for name in ["activeDate", "harness", "model", "name", "project", "provider"] {
            if let Some(member) = part(name) {
                identity[name] = member;
            }
        }
        let session = source
            .get("sourceSessionId")
            .and_then(Value::as_str)
            .map_or_else(|| digest(&identity), str::to_owned);
        let text = |name: &str| source.get(name).and_then(Value::as_str).unwrap_or_default();
        let key = format!("v1:{}:{}:{session}", text("machineId"), text("harnessKey"));
        for name in ["date", "endDate", "tokenTotal"] {
            if let Some(member) = part(name) {
                identity[name] = member;
            }
        }
        identity["vcs"] = source.get("vcs").cloned().unwrap_or_default();
        row["sourceFingerprint"] = digest(&identity).into();
        row["rowKey"] = key.into();
    }
    row["contentHash"] = digest(&row).into();
    row.to_string()
}

#[test]
fn each_member_takes_the_values_that_the_typescript_code_takes() {
    let golden = golden();
    let order = TextOrder::new().unwrap();
    let mut differences = Vec::new();
    let mut judged = 0;
    for (place, verdicts) in golden["verdicts"].as_object().unwrap() {
        let names: Vec<&str> = place.split(' ').collect();
        let values = golden["values"].as_array().unwrap();
        for (value, expected) in values.iter().zip(verdicts.as_str().unwrap().chars()) {
            let mut row = golden["row"].clone();
            change(&mut row, &names, value, &golden["removed"]);
            if UsageRow::parse(&sealed(row), &order).is_some() != (expected == '1') {
                differences.push(format!("{place} = {value}: expected {expected}"));
            }
            judged += 1;
        }
    }
    assert_eq!(differences, <[&str; 0]>::default());
    assert_eq!(judged, 1365);
}

#[test]
fn members_agree_as_the_typescript_code_wants_them_to() {
    let golden = golden();
    let order = TextOrder::new().unwrap();
    let mut differences = Vec::new();
    for case in golden["changes"].as_array().unwrap() {
        let mut row = golden["row"].clone();
        for edit in case["change"].as_array().unwrap() {
            let place: Vec<&str> = edit[0]
                .as_array()
                .unwrap()
                .iter()
                .map(|name| name.as_str().unwrap())
                .collect();
            change(&mut row, &place, &edit[1], &golden["removed"]);
        }
        if UsageRow::parse(&sealed(row), &order).is_some() != case["isValid"] {
            differences.push(case.to_string());
        }
    }
    assert_eq!(differences, <[&str; 0]>::default());
}

#[test]
fn no_address_is_made_of_half_a_character() {
    let order = TextOrder::new().unwrap();
    let golden = golden();
    let verdicts = golden["cuts"].as_array().unwrap().iter().map(|case| {
        let is_valid = UsageRow::parse(case["text"].as_str().unwrap(), &order).is_some();
        (json!(is_valid), case["isValid"].clone())
    });
    let (given, expected): (Vec<_>, Vec<_>) = verdicts.unzip();
    assert_eq!(given, expected);
    assert!(expected.contains(&json!(true)) && expected.contains(&json!(false)));
}

#[test]
fn a_row_of_before_the_source_control_context_becomes_the_one_of_the_typescript_code() {
    let order = TextOrder::new().unwrap();
    for case in golden()["texts"].as_array().unwrap() {
        let text = |name: &str| case[name].as_str().unwrap();
        let row = UsageRow::parse(text("text"), &order).unwrap();
        // Neither form passes for the other.
        assert!(UsageRow::parse_before_vcs(text("text"), &order).is_none());
        assert!(UsageRow::parse(text("beforeVcs"), &order).is_none());

        let migrated = UsageRow::parse_before_vcs(text("beforeVcs"), &order).unwrap().migrated;
        let expected: Value =
            serde_json::from_str(&text("migrated").replace("\\ud83d", "").replace("\\ude00", "")).unwrap();
        assert_eq!(
            migrated,
            MigratedRow {
                source_fingerprint: expected["sourceFingerprint"].as_str().unwrap().to_owned(),
                content_hash: expected["contentHash"].as_str().unwrap().to_owned(),
                json: text("migrated").to_owned(),
            }
        );
        assert!(UsageRow::parse(&migrated.json, &order).is_some());

        let savings = case["savings"].as_object().map(|savings| RtkSavings {
            content_hash: savings["contentHash"].as_str().unwrap().to_owned(),
            json: savings["json"].as_str().unwrap().to_owned(),
        });
        assert_eq!(row.rtk_savings(), savings);
    }
}

#[test]
fn a_changed_row_and_a_text_that_is_no_row_are_refused() {
    let order = TextOrder::new().unwrap();
    let golden = golden();
    let row = golden["texts"][0]["text"].as_str().unwrap();
    assert!(UsageRow::parse(row, &order).is_some());
    for (from, to) in [
        ("\"calls\":3", "\"calls\":4"),
        ("v1:machine-a", "v1:machine-b"),
        ("\"status\":\"active\"", "\"status\":\"deleted\""),
        ("\"turns\":2", "\"turns\":2.5"),
        ("}", "} "),
        ("{\"activeDate\"", "{\"activeDate"),
    ] {
        assert!(row.contains(from));
        let is_same_json = to == "} ";
        assert_eq!(
            UsageRow::parse(&row.replace(from, to), &order).is_some(),
            is_same_json,
            "{to}"
        );
    }
    for text in ["", "null", "[]", "{}", "1e999", "\"text\""] {
        assert!(UsageRow::parse(text, &order).is_none(), "{text}");
        assert!(UsageRow::parse_before_vcs(text, &order).is_none(), "{text}");
    }
}
