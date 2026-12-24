//! What a report says of a Session, held to what the TypeScript application says of the same one.
//! `tests/golden/make-session-facts.js` writes the expected values.

#![allow(clippy::unwrap_used, reason = "a test that stops says where")]

use std::path::Path;
use std::process::Command;

use ai_usage_domain::campaigns::{self, CampaignChronology, CampaignFact};
use ai_usage_domain::instant::Instant;
use ai_usage_domain::json_input;
use ai_usage_domain::json_output::{sha256_hex, stringify};
use ai_usage_domain::lineage::{LineageFact, root_session_ids};
use ai_usage_domain::model_identity::{ModelIdentity, group_key};
use ai_usage_domain::pricing::rates_for;
use ai_usage_domain::project::{self, AliasPattern, Selector, SourceFacts};
use ai_usage_domain::provenance::ApiPrice;
use ai_usage_domain::provider;
use ai_usage_domain::served_row::{ProjectAssignment, ServedRow, SortField, SortValue};
use ai_usage_domain::stored_row::{RowMachine, RowStatus, StoredJson, StoredRow};
use ai_usage_domain::time_zone::ReportTimeZone;
use ai_usage_domain::usage_row::{
    Cost, Duration, ModelSegment, OriginProvenance, RowSource, RtkSavings, SessionOrigin, TitleSource, TokenCounts,
    UsageRow, UsageRowInput,
};
use regex::Regex;
use serde::{Deserialize, Deserializer};
use serde_json::{Value, json};

const NEW_LABEL: &str = "Machine “two”";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Golden {
    now: Instant,
    price_dates: Vec<Instant>,
    sort_fields: Vec<String>,
    sessions: Vec<Session>,
    campaigns: Value,
    families: Vec<Family>,
    lineages: Vec<(Vec<RowSource>, Vec<Option<String>>)>,
    models: Vec<Model>,
    labels: Vec<Label>,
    characters: Vec<String>,
    selectors: Vec<Selected>,
    aliases: Vec<(String, String, bool)>,
    instants: Vec<f64>,
    zones: Vec<(String, Option<String>, Value)>,
    providers: Vec<[String; 5]>,
    cut: Cut,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Session {
    input: Input,
    source: RowSource,
    machine: Machine,
    status: String,
    rtk: Option<RtkSavings>,
    desktop_title: Option<String>,
    project: Project,
    stored: String,
    relabeled: Relabeled,
    presented: String,
    /// The length of the served text in UTF-16 units. The presented one begins with it.
    served_units: usize,
    api_price: Value,
    contributions: Value,
    model_keys: Vec<String>,
    sorts: Vec<Value>,
}

#[derive(Deserialize)]
struct Machine {
    id: String,
    label: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Project {
    name: String,
    group_id: String,
    source_id: String,
    raw: String,
}

#[derive(Debug, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
struct Relabeled {
    /// Of the text of the row.
    digest: String,
    active_before: String,
    active_after: String,
    /// Of the text of the row that is deleted afterwards.
    deleted_too: String,
}

/// The input of `normalizeUsageRow`.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Input {
    harness: String,
    provider: String,
    name: String,
    title_source: Option<TitleSource>,
    origin: Option<SessionOrigin>,
    origin_provenance: Option<OriginProvenance>,
    project: Option<String>,
    date: Option<Instant>,
    end_date: Option<Instant>,
    #[serde(default, deserialize_with = "nullable")]
    duration_ms: Option<Option<f64>>,
    model: String,
    pricing_model: Option<String>,
    models: Option<Vec<String>>,
    #[serde(default)]
    model_segments: Vec<ModelSegment>,
    tokens: Tokens,
    cost: PaidCost,
    cost_approx: Option<f64>,
    cost_known: Option<bool>,
    #[serde(default, deserialize_with = "nullable")]
    cost_quota: Option<Option<f64>>,
    calls: u64,
    turns: Option<u64>,
    tools: Option<u64>,
    lines_added: Option<u64>,
    lines_deleted: Option<u64>,
    subagent: Option<bool>,
    partial: Option<bool>,
    usage_unavailable: Option<bool>,
    ambiguous: Option<bool>,
}

#[derive(Deserialize)]
struct Tokens {
    #[serde(rename = "in")]
    input: u64,
    #[serde(rename = "out")]
    output: u64,
    cr: u64,
    cw: u64,
}

#[derive(Deserialize)]
#[serde(tag = "_tag")]
enum PaidCost {
    ApproximateApiCost,
    ActualCost { amount: Option<f64> },
}

#[derive(Deserialize)]
struct Family {
    rows: Vec<Member>,
    expected: Value,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Member {
    date: Option<Instant>,
    end_date: Option<Instant>,
    row_id: String,
    harness_key: String,
    machine_id: Option<String>,
    source_session_id: Option<String>,
    root_source_session_id: Option<String>,
    is_classifier: bool,
}

/// A name, its base, its canonical form, its provider, and the prices with the index of the first date they hold at.
type Model = (String, String, String, Option<String>, Vec<(usize, Option<[f64; 4]>)>);

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Label {
    project: String,
    machine: String,
    source_path: String,
    identity: String,
    label: String,
    source_id: String,
}

#[derive(Deserialize)]
struct Selected {
    source: SelectorMembers,
    selector: SelectorMembers,
    matches: bool,
    label: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SelectorMembers {
    git_remote: Option<String>,
    machine_id: Option<String>,
    project: Option<String>,
    source_path: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Cut {
    stored: String,
    row_id: String,
    row_key: String,
    source_fingerprint: String,
    relabeled: Relabeled,
    relabeled_as_mark: Relabeled,
}

fn nullable<'de, T: Deserialize<'de>, D: Deserializer<'de>>(deserializer: D) -> Result<Option<Option<T>>, D::Error> {
    Option::deserialize(deserializer).map(Some)
}

impl Session {
    fn row(&self, now: Instant) -> UsageRow {
        let input = &self.input;
        UsageRowInput {
            harness: input.harness.clone(),
            provider: input.provider.clone(),
            name: input.name.clone(),
            title_source: input.title_source,
            origin: input.origin,
            origin_provenance: input.origin_provenance,
            project: input.project.clone().unwrap_or_default(),
            source: self.source.clone(),
            date: input.date,
            end_date: input.end_date,
            duration: match input.duration_ms {
                None => Duration::BetweenTheDates,
                Some(None) => Duration::Unknown,
                Some(Some(ms)) => Duration::Measured(ms),
            },
            model: input.model.clone(),
            pricing_model: input.pricing_model.clone(),
            models: input.models.clone(),
            model_segments: input.model_segments.clone(),
            tokens: TokenCounts {
                input: input.tokens.input,
                output: input.tokens.output,
                cache_read: input.tokens.cr,
                cache_write: input.tokens.cw,
            },
            cost: match input.cost {
                PaidCost::ApproximateApiCost => Cost::AtApiPrices,
                PaidCost::ActualCost { amount } => Cost::Charged(amount),
            },
            cost_approx: input.cost_approx,
            cost_known: input.cost_known,
            cost_quota: input.cost_quota,
            calls: input.calls,
            turns: input.turns.unwrap_or(0),
            tools: input.tools.unwrap_or(0),
            lines_added: input.lines_added,
            lines_deleted: input.lines_deleted,
            subagent: input.subagent,
            partial: input.partial,
            usage_unavailable: input.usage_unavailable,
            ambiguous: input.ambiguous,
        }
        .normalize(now)
    }

    fn machine(&self) -> RowMachine {
        RowMachine {
            id: self.machine.id.clone(),
            label: self.machine.label.clone(),
        }
    }
}

fn status(name: &str) -> RowStatus {
    let all = [RowStatus::Active, RowStatus::Superseded, RowStatus::Deleted];
    all.into_iter().find(|status| status.as_str() == name).unwrap()
}

/// What the store does to a row when its machine has another name, and then when its Session is gone.
fn relabel(stored: &str, label: &str) -> Relabeled {
    let mut row = StoredJson::read(stored).unwrap();
    let active_before = row.active_content_hash();
    row.set_machine_label(label);
    let relabeled = row.to_json();
    let active_after = row.active_content_hash();
    let mut deleted = StoredJson::read(&relabeled).unwrap();
    assert_eq!(deleted.content_hash(), row.content_hash());
    deleted.set_status(RowStatus::Deleted);
    Relabeled {
        digest: sha256_hex(&relabeled),
        active_before,
        active_after,
        deleted_too: sha256_hex(&deleted.to_json()),
    }
}

fn price(price: &ApiPrice) -> Value {
    json!([price.known_cost, price.state, price.unpriced_fresh_tokens])
}

/// The text of a value, in which `1` and `1.0` are one number.
fn said(value: &Value) -> String {
    stringify(value)
}

/// The rows as they are stored, and as a report has them.
fn check_sessions(golden: &Golden) {
    let mut served: Vec<ServedRow> = Vec::new();
    for session in &golden.sessions {
        let row = session.row(golden.now);
        let stored = StoredRow::new(row.clone(), &session.machine(), status(&session.status)).unwrap();
        assert_eq!(stored.to_json().unwrap(), session.stored);
        let read = UsageRow::from_stored(&session.stored).unwrap();
        assert_eq!(&read, stored.row());
        let again = StoredJson::read(&session.stored).unwrap();
        assert_eq!(again.content_hash(), stored.content_hash());
        assert_eq!(again.row_key(), stored.row_key());
        assert_eq!(again.source_fingerprint(), stored.source_fingerprint());
        assert_eq!(
            relabel(&session.stored, NEW_LABEL),
            session.relabeled,
            "{}",
            session.stored
        );

        let mut row = read;
        row.rtk = session.rtk;
        if let Some(title) = &session.desktop_title {
            row.set_desktop_title(title);
        }
        served.push(ServedRow {
            row,
            root_source_session_id: None,
            project: ProjectAssignment {
                name: session.project.name.clone(),
                group_id: session.project.group_id.clone(),
                source_id: session.project.source_id.clone(),
                raw: session.project.raw.clone(),
            },
        });
    }
    let lineage: Vec<LineageFact> = served
        .iter()
        .map(|served| LineageFact::from(&served.row.source))
        .collect();
    for (row, root) in served.iter_mut().zip(root_session_ids(&lineage)) {
        row.root_source_session_id = root.map(str::to_owned);
    }

    let fields: Vec<&str> = SortField::ALL.into_iter().map(SortField::as_str).collect();
    assert_eq!(fields, golden.sort_fields);
    for (row, session) in served.iter().zip(&golden.sessions) {
        let presented = row.present();
        assert_eq!(presented.to_json().unwrap(), session.presented);
        let text = row.to_json().unwrap();
        assert_eq!(text.encode_utf16().count(), session.served_units);
        assert!(session.presented.starts_with(text.strip_suffix('}').unwrap()));

        assert_eq!(said(&price(&row.row.api_price().unwrap())), said(&session.api_price));
        let contributions = row.row.contributions().unwrap();
        let contributions = contributions
            .iter()
            .map(|one| json!([one.key, price(&one.price), one.segment]));
        assert_eq!(
            said(&Value::Array(contributions.collect())),
            said(&session.contributions)
        );
        assert_eq!(row.row.model_keys(), session.model_keys);
        for (field, expected) in SortField::ALL.into_iter().zip(&session.sorts) {
            let value = match presented.sort_value(field) {
                SortValue::Number(f64::NEG_INFINITY) => Value::Null,
                SortValue::Number(number) => json!(number),
                SortValue::Text(text) => json!(text),
            };
            assert_eq!(said(&value), said(expected), "{field:?}");
            let is_text = expected.is_string();
            assert_eq!(SortField::TEXTS.contains(&field), is_text, "{field:?}");
        }
    }
    let facts = served.iter().map(|row| {
        let fact = CampaignFact::from(&row.present());
        (fact, row.row.date, row.row.end_date)
    });
    assert_eq!(said(&campaigns_of(&facts.collect::<Vec<_>>())), said(&golden.campaigns));
}

fn campaigns_of(rows: &[(CampaignFact, Option<Instant>, Option<Instant>)]) -> Value {
    let campaigns = match campaigns::group(rows.iter().map(|(fact, ..)| fact.clone())) {
        Ok(campaigns) => campaigns,
        Err(error) => return error.to_string().into(),
    };
    let campaigns = campaigns.iter().map(|campaign| {
        let mut chronology = CampaignChronology::default();
        for index in &campaign.members {
            let (_, start, end) = &rows[*index];
            chronology.add(*start, *end);
        }
        json!({
            "key": campaign.key,
            "root": campaign.root,
            "members": campaign.members,
            "chronology": chronology,
        })
    });
    Value::Array(campaigns.collect())
}

fn check_campaigns(golden: &Golden) {
    for (sources, roots) in &golden.lineages {
        let facts: Vec<LineageFact> = sources.iter().map(LineageFact::from).collect();
        let roots: Vec<Option<&str>> = roots.iter().map(Option::as_deref).collect();
        assert_eq!(root_session_ids(&facts), roots, "{sources:?}");
    }
    for family in &golden.families {
        let facts = family.rows.iter().map(|row| {
            let fact = CampaignFact {
                machine_id: row.machine_id.clone(),
                harness_key: row.harness_key.clone(),
                source_session_id: row.source_session_id.clone(),
                root_source_session_id: row.root_source_session_id.clone(),
                row_id: row.row_id.clone(),
                is_classifier: row.is_classifier,
            };
            (fact, row.date, row.end_date)
        });
        assert_eq!(said(&campaigns_of(&facts.collect::<Vec<_>>())), said(&family.expected));
    }
}

fn check_models(golden: &Golden) {
    for (name, base_id, canonical_id, provider_prefix, prices) in &golden.models {
        let identity = ModelIdentity {
            base_id: base_id.clone(),
            canonical_id: canonical_id.clone(),
            provider_prefix: provider_prefix.clone(),
        };
        assert_eq!(ModelIdentity::parse(name), identity, "{name}");
        assert_eq!(group_key(name), *base_id);
        for (index, at) in golden.price_dates.iter().enumerate() {
            let rates = rates_for(name, *at);
            let rates = rates.map(|rates| [rates.input, rates.output, rates.cache_read, rates.cache_write]);
            let (_, expected) = prices.iter().rfind(|(from, _)| *from <= index).unwrap();
            assert_eq!(rates, *expected, "{name} at {at}");
        }
    }
}

fn check_projects(golden: &Golden) {
    for label in &golden.labels {
        assert_eq!(project::normalize_identity(&label.project), label.identity);
        assert_eq!(project::label_with_machine(&label.project, &label.machine), label.label);
        let source_id = project::source_id(&label.machine, &label.source_path, &label.project);
        assert_eq!(source_id, label.source_id);
    }
    let unassigned = Regex::new(r"\p{Cn}").unwrap();
    let characters = (0..=u32::from(char::MAX)).filter_map(char::from_u32);
    for (character, expected) in characters.zip(&golden.characters) {
        // The tables of the libraries are of several versions of Unicode. This leaves out what the oldest does not know.
        if unassigned.is_match(character.encode_utf8(&mut [0; 4])) {
            continue;
        }
        let identity = project::normalize_identity(&format!("a{character}b"));
        assert_eq!(identity, *expected, "U+{:04X}", u32::from(character));
    }
    for selected in &golden.selectors {
        let SelectorMembers {
            git_remote,
            machine_id,
            project,
            source_path,
        } = &selected.source;
        let source = SourceFacts {
            git_remote: git_remote.as_deref().unwrap(),
            machine_id: machine_id.as_deref().unwrap(),
            project: project.as_deref().unwrap(),
            source_path: source_path.as_deref().unwrap(),
        };
        let selector = Selector {
            git_remote: selected.selector.git_remote.as_deref(),
            machine_id: selected.selector.machine_id.as_deref(),
            project: selected.selector.project.as_deref(),
            source_path: selected.selector.source_path.as_deref(),
        };
        assert_eq!(selector.matches(&source), selected.matches, "{selector:?} {source:?}");
        assert_eq!(selector.label(), selected.label);
    }
    for (pattern, text, matches) in &golden.aliases {
        assert_eq!(
            AliasPattern::new(pattern).matches(text),
            *matches,
            "{pattern:?} {text:?}"
        );
    }
}

#[expect(clippy::cast_possible_truncation, reason = "the instants are whole milliseconds")]
fn check_time_zones(golden: &Golden) {
    for (name, canonical, expected) in &golden.zones {
        let zone = match ReportTimeZone::parse(name) {
            Ok(zone) => zone,
            Err(error) => {
                assert_eq!(
                    (None, &json!(error.to_string())),
                    (canonical.as_deref(), expected),
                    "{name}"
                );
                continue;
            }
        };
        assert_eq!(Some(zone.name()), canonical.as_deref(), "{name}");
        for (at, expected) in golden.instants.iter().zip(expected.as_array().unwrap()) {
            let local = zone.weekday_and_hour(Instant::from_ms(*at as i64).unwrap());
            let hour = u64::from(local.weekday) * 24 + u64::from(local.hour);
            assert!(
                expected.is_null() || *expected == hour,
                "{name} at {at}: {hour} for {expected}"
            );
        }
    }
}

fn check_providers(golden: &Golden) {
    for [harness, provider, key, scope, pair] in &golden.providers {
        assert_eq!(provider::status_key(harness, provider), *key);
        assert_eq!(provider::scope_key(&format!("{key}:account"), "machine-1"), *scope);
        assert_eq!(provider::harness_provider_key(harness, provider), *pair);
    }
}

fn check(golden: &str) {
    let golden: Golden = json_input::from_str(golden).unwrap();
    check_sessions(&golden);
    check_campaigns(&golden);
    check_models(&golden);
    check_projects(&golden);
    check_time_zones(&golden);
    check_providers(&golden);
    let Cut {
        stored,
        row_id,
        row_key,
        source_fingerprint,
        relabeled,
        relabeled_as_mark,
    } = &golden.cut;
    assert_eq!(relabel(stored, NEW_LABEL), *relabeled);
    assert_eq!(relabel(stored, "a\u{fdd0}b"), *relabeled_as_mark);
    let read = StoredJson::read(stored).unwrap();
    assert_eq!(read.row_key(), *row_key);
    assert_eq!(read.source_fingerprint(), *source_fingerprint);
    let served = ServedRow {
        row: UsageRow::from_stored(stored).unwrap(),
        root_source_session_id: None,
        project: ProjectAssignment {
            name: "p".into(),
            group_id: "g".into(),
            source_id: "s".into(),
            raw: "r".into(),
        },
    };
    assert_eq!(served.present().row_id(), row_id);
}

#[test]
fn a_row_that_is_read_back_is_the_one_that_was_written() {
    let golden: Golden = json_input::from_str(include_str!("golden/session-facts.json")).unwrap();
    let session = &golden.sessions[0];
    let mut row = UsageRow::from_stored(&session.stored).unwrap();
    // A character that a name may hold, and the one that stands for half of another.
    row.name = "a \u{fffd} b".to_owned();
    let stored = StoredRow::new(row.clone(), &session.machine(), status(&session.status)).unwrap();
    assert_eq!(UsageRow::from_stored(&stored.to_json().unwrap()).unwrap(), row);
}

#[test]
fn a_counter_is_read_however_it_is_written() {
    let golden: Golden = json_input::from_str(include_str!("golden/session-facts.json")).unwrap();
    let stored = &golden.sessions[0].stored;
    let written = |calls: &str, lines: &str| {
        let mut row: Value = serde_json::from_str(stored).unwrap();
        row["calls"] = json!("CALLS");
        row["linesAdded"] = json!("LINES");
        let text = row.to_string().replace("\"CALLS\"", calls).replace("\"LINES\"", lines);
        UsageRow::from_stored(&text).map(|row| (row.calls, row.lines_added))
    };
    for zero in ["0", "-0", "0.0", "0e0", "-0.0"] {
        assert_eq!(written(zero, zero).unwrap(), (0, Some(0)), "{zero}");
    }
    assert_eq!(written("12.0", "null").unwrap(), (12, None));
    assert_eq!(
        written("1e3", "9007199254740991").unwrap(),
        (1000, Some(9_007_199_254_740_991))
    );
    for no_counter in ["-1", "0.5", "1e16", "\"1\""] {
        assert!(written(no_counter, "0").is_err(), "{no_counter}");
        assert!(written("0", no_counter).is_err(), "{no_counter}");
    }
}

#[test]
fn the_counters_of_rtk_are_read_like_the_other_ones() {
    let names = ["rtkCommandCount", "rtkInputTokens", "rtkOutputTokens", "rtkSavedTokens"];
    let read = |odd: &str, counter: &str| {
        let members = names.map(|name| format!("\"{name}\":{}", if name == odd { counter } else { "7" }));
        let savings: Result<RtkSavings, _> = serde_json::from_str(&format!("{{{}}}", members.join(",")));
        savings.map(|savings| {
            let all = [
                savings.command_count,
                savings.input_tokens,
                savings.output_tokens,
                savings.saved_tokens,
            ];
            names.into_iter().zip(all).find(|(name, _)| *name == odd).unwrap().1
        })
    };
    for name in names {
        for zero in ["0", "-0", "0.0", "0e0"] {
            assert_eq!(read(name, zero).unwrap(), 0, "{name} {zero}");
        }
        for no_counter in ["-1", "0.5", "null"] {
            assert!(read(name, no_counter).is_err(), "{name} {no_counter}");
        }
    }
}

#[test]
fn an_alias_never_takes_a_project_without_a_name() {
    assert!(AliasPattern::new("*").matches("a"));
    assert!(!AliasPattern::new("*").matches(""));
}

#[test]
fn sessions_are_what_the_typescript_application_makes_of_them() {
    check(include_str!("golden/session-facts.json"));
}

/// The same for thousands of other Sessions, every time zone, every character and other models. `SEED` makes the ones of an
/// earlier run again.
#[test]
#[ignore = "runs the TypeScript application, which needs bun and the installed packages"]
fn many_other_sessions_are_too() {
    let seed = std::env::var("SEED").unwrap_or_else(|_| std::process::id().to_string());
    eprintln!("SEED={seed}");
    let directory = Path::new(env!("CARGO_MANIFEST_DIR"));
    let file = Path::new(env!("CARGO_TARGET_TMPDIR")).join(format!("session-facts-{seed}.json"));
    let made = Command::new("bun")
        .arg(directory.join("tests/golden/make-session-facts.js"))
        .args([&seed, "6000"])
        .arg(&file)
        .status()
        .unwrap();
    assert!(made.success());
    let golden = std::fs::read_to_string(&file).unwrap();
    std::fs::remove_file(&file).unwrap();
    check(&golden);
}
