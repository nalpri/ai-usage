//! The quota observations, held to what the TypeScript application reads in the same answers.
//! `tests/golden/make-quota.js` writes the expected values.

use ai_usage_domain::json_input::from_str;
use ai_usage_domain::quota::codex::{is_availability_window, window_model};
use ai_usage_domain::quota::codex_rollout::RolloutLimits;
use ai_usage_domain::quota::observation::QuotaObservation;
use ai_usage_domain::quota::reading::Reading;
use ai_usage_domain::quota::status::{ProviderStatus, QuotaHead, without_superseded_heads};
use ai_usage_domain::quota::{claude, codex, opencode};
use jiff::tz::TimeZone;
use serde::Deserialize;
use serde_json::{Value, json};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Golden {
    observed_at: jiff::Timestamp,
    time_zone: String,
    observations: Vec<Observed>,
    out_of_range: Vec<Extreme>,
    statuses: Vec<Confirmed>,
    window_ids: Vec<WindowId>,
    heads: Vec<Heads>,
}

#[derive(Deserialize)]
struct Observed {
    provider: String,
    name: String,
    answer: Value,
    account: Option<Value>,
    expected: Value,
}

#[derive(Deserialize)]
struct Extreme {
    provider: String,
    text: String,
    expected: Value,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Confirmed {
    provider: String,
    name: String,
    last_observed_at: String,
    expected: Value,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct WindowId {
    id: String,
    is_availability: bool,
    model: Option<String>,
}

#[derive(Deserialize)]
struct Heads {
    heads: Vec<Head>,
    kept: Vec<usize>,
}

#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
struct Head {
    account_scope: Option<String>,
    last_observed_at: String,
    machine_id: String,
    provider_key: String,
}

#[expect(clippy::unwrap_used, reason = "a fixture of this repository")]
fn golden() -> Golden {
    serde_json::from_str(include_str!("golden/quota.json")).unwrap()
}

#[expect(clippy::unwrap_used, reason = "a zone that every host knows")]
fn observe(golden: &Golden, provider: &str, answer: &Value, account: Option<&Value>) -> Option<QuotaObservation> {
    let reading = |account: Option<&str>| Reading {
        account_scope: account.map(str::to_owned),
        machine_id: "machine-one".to_owned(),
        machine_label: Some("Machine one".to_owned()),
        observed_at: golden.observed_at,
        time_zone: TimeZone::get(&golden.time_zone).unwrap(),
    };
    match provider {
        "codex" => codex::observe(reading(Some("account")), answer),
        "claude" => claude::observe(reading(None), answer, account),
        _ => opencode::observe(reading(None), answer),
    }
}

/// Compared as text: the names, their order and the spelling of the numbers count.
#[expect(clippy::unwrap_used, reason = "a value that was just made or read")]
fn text(value: &impl serde::Serialize) -> String {
    serde_json::to_string(value).unwrap()
}

#[test]
fn every_answer_reads_as_the_reference_reads_it() {
    let golden = golden();
    for observed in &golden.observations {
        assert_eq!(
            text(&observe(
                &golden,
                &observed.provider,
                &observed.answer,
                observed.account.as_ref()
            )),
            text(&observed.expected),
            "{}: {}",
            observed.provider,
            observed.name
        );
    }
}

#[test]
fn a_number_out_of_range_reads_as_the_reference_reads_it() {
    let golden = golden();
    for extreme in &golden.out_of_range {
        let answer: Value = from_str(&extreme.text).unwrap();
        let observation = observe(&golden, &extreme.provider, &answer, None);
        assert_eq!(text(&observation), text(&extreme.expected), "{}", extreme.text);
    }
}

/// All three normalizers of the reference refuse it, whatever the client answered.
#[test]
fn a_machine_without_a_name_has_no_observation() {
    let limits = json!({ "rateLimits": {} });
    for (name, is_named) in [("", false), (" \t\u{feff}", false), (" one ", true)] {
        let reading = Reading {
            account_scope: None,
            machine_id: name.to_owned(),
            machine_label: None,
            observed_at: golden().observed_at,
            time_zone: TimeZone::UTC,
        };
        let observations = [
            codex::observe(reading.clone(), &limits),
            claude::observe(reading.clone(), &limits, None),
            opencode::observe(reading, &limits),
        ];
        for observation in observations {
            assert_eq!(
                observation.map(|observation| observation.machine_id),
                is_named.then(|| name.to_owned())
            );
        }
    }
}

#[test]
fn the_latest_observation_is_dated_by_its_last_confirmation() {
    let golden = golden();
    for confirmed in &golden.statuses {
        let is_shown =
            |observed: &&Observed| observed.provider == confirmed.provider && observed.name == confirmed.name;
        let observed = golden.observations.iter().find(is_shown).unwrap();
        let observation = observe(&golden, &observed.provider, &observed.answer, observed.account.as_ref()).unwrap();
        let status = ProviderStatus::of_latest(observation, &confirmed.last_observed_at, &TimeZone::UTC);
        assert_eq!(text(&status), text(&confirmed.expected), "{}", confirmed.name);
    }
}

#[test]
fn the_name_of_a_window_says_its_model() {
    for window in golden().window_ids {
        assert_eq!(
            is_availability_window(&window.id),
            window.is_availability,
            "{}",
            window.id
        );
        assert_eq!(window_model(&window.id), window.model, "{}", window.id);
    }
}

#[test]
fn an_observation_without_an_account_gives_way_to_one_with_it() {
    for Heads { heads, kept } in golden().heads {
        let expected: Vec<Head> = kept.iter().map(|index| heads[*index].clone()).collect();
        let left = without_superseded_heads(heads, &TimeZone::UTC, |head| QuotaHead {
            account_scope: head.account_scope.as_deref(),
            last_observed_at: &head.last_observed_at,
            machine_id: &head.machine_id,
            provider_key: &head.provider_key,
        });
        assert_eq!(left, expected);
    }
}

#[test]
fn a_confirmation_without_an_offset_is_a_time_of_the_machine() {
    let zone = TimeZone::get("America/New_York").unwrap();
    let heads = |without_account: &'static str| {
        let heads = vec![(Some("account"), "2026-07-15T10:00:00.000Z"), (None, without_account)];
        without_superseded_heads(heads, &zone, |(account_scope, last_observed_at)| QuotaHead {
            account_scope: *account_scope,
            last_observed_at,
            machine_id: "machine",
            provider_key: "codex",
        })
        .len()
    };
    // Six in the morning there is ten o'clock in UTC.
    assert_eq!(heads("2026-07-15T06:00:00"), 1);
    assert_eq!(heads("2026-07-15T06:00:01"), 2);
}

#[test]
fn a_machine_with_a_blank_name_has_none_in_the_readings_of_a_rollout() {
    let line = r#"{"timestamp":"2026-07-15T10:00:00Z","payload":{"rate_limits":{"primary":{"used_percent":5}}}}"#;
    let oldest: jiff::Timestamp = "2026-07-01T00:00:00Z".parse().unwrap();
    for (name, expected) in [(" \u{a0}", Value::Null), (" Own ", json!(" Own "))] {
        let limits = RolloutLimits::new("machine".to_owned(), Some(name.to_owned()), oldest, TimeZone::UTC).unwrap();
        assert_eq!(limits.read(line).unwrap().stored_value()["machineLabel"], expected);
    }
}

#[test]
fn a_rollout_of_a_machine_without_a_name_has_no_readings() {
    for (name, has_readings) in [(" \u{a0}", false), ("machine", true)] {
        let limits = RolloutLimits::new(name.to_owned(), None, jiff::Timestamp::UNIX_EPOCH, TimeZone::UTC);
        assert_eq!(limits.is_some(), has_readings, "{name:?}");
    }
}

#[test]
fn a_reading_of_a_rollout_is_found_however_its_name_is_escaped_and_goes_by_its_label() {
    let limits = RolloutLimits::new("machine".to_owned(), None, jiff::Timestamp::UNIX_EPOCH, TimeZone::UTC).unwrap();
    for name in [
        "rate_limits",
        r"rate\u005Flimits",
        r"rate\u005flimits",
        r"\u0072ate_limits",
    ] {
        let line = format!(
            r#"{{"timestamp":"2026-07-15T10:00:00Z","payload":{{"{name}":{{"primary":{{"title":"Title","label":"Label"}}}}}}}}"#
        );
        let reading = limits.read(&line).unwrap_or_else(|| panic!("{name}"));
        assert_eq!(reading.stored_value()["windows"][0]["label"], "Label");
    }
}
