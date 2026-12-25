//! What snapshots say beside their Sessions, as one. The Rust counterpart of `mergedSnapshotDatasets` and
//! `mergeProviderStatusDatasets` of `packages/report-core`.

use std::collections::HashMap;

use ai_usage_domain::instant::Instant;
use ai_usage_domain::json_input::ExactJson;
use ai_usage_domain::json_parts::{items, members, members_as_written};
use ai_usage_domain::quota::instant::instant_ms;
use indexmap::IndexMap;
use indexmap::map::Entry;
use serde_json::Value;

use super::spelled;
use super::written::{order_of, written_again};
use crate::support::stored::{is_provider, is_timestamp};

/// The member that is judged, and the name of it as JSON.
pub(super) const STATES: &str = "providerStatus";
const PROVIDER_STATUS: &str = r#""providerStatus""#;
/// A JavaScript object keeps no member under this name.
const NO_MEMBER: &str = r#""__proto__""#;
/// What a payload no longer has. Older versions exported it.
const RETIRED: &str = r#""cursorCommitAttribution""#;

/// The datasets of one snapshot.
#[derive(Debug, Default)]
pub(super) struct Exported {
    /// Names and values, both as `JSON.stringify` writes them.
    others: Vec<(String, String)>,
    status: Option<Status>,
}

/// The states of providers that were put together at one moment.
#[derive(Debug)]
struct Status {
    at: Dated,
    /// By the machine and the provider.
    states: Vec<(String, Dated)>,
}

/// JSON of some moment. No moment is before or after one that is none.
#[derive(Debug)]
struct Dated {
    at: Option<i64>,
    json: String,
}

impl Exported {
    /// Nothing is known of most of them, so only the states of the providers are judged.
    pub(super) fn read(json: &str) -> Option<Self> {
        let json = written_again(json)?;
        let mut exported = Self::default();
        for (name, value) in members_as_written(&json)? {
            match name {
                NO_MEMBER => {}
                PROVIDER_STATUS => exported.status = Some(Status::read(value)?),
                name => exported.others.push((name.to_owned(), value.to_owned())),
            }
        }
        Some(exported)
    }
}

impl Status {
    fn read(json: &str) -> Option<Self> {
        let mut members: HashMap<String, &str> = members(json)?.into_iter().collect();
        let mut member = |name: &str| members.remove(name);
        let (at, version, providers) = (member("generatedAt")?, member("schemaVersion")?, member("providers")?);
        let moment = ExactJson::read(at).ok()?;
        let version = ExactJson::read(version).ok()?;
        if !(members.is_empty() && is_timestamp(moment.value()) && version.value().as_f64() == Some(1.0)) {
            return None;
        }
        let states = items(providers, usize::MAX)?.into_iter().map(|json| {
            let provider = ExactJson::read(json).ok()?;
            let named = provider.value();
            let [machine, key] = ["machineId", "key"].map(|name| spelled(&provider, named.get(name)));
            is_provider(named).then(|| (format!("{machine}|{key}"), Dated::of(named.get("generatedAt"), json)))
        });
        Some(Self {
            at: Dated::of(Some(moment.value()), at),
            states: states.collect::<Option<_>>()?,
        })
    }
}

impl Dated {
    fn of(moment: Option<&Value>, json: &str) -> Self {
        Self {
            at: moment.and_then(Value::as_str).and_then(instant_ms),
            json: json.to_owned(),
        }
    }

    fn is_since(&self, other: &Self) -> bool {
        self.at.zip(other.at).is_some_and(|(at, other)| at >= other)
    }
}

/// The ones of all snapshots.
#[derive(Debug, Default)]
pub(super) struct Datasets {
    /// By their names: when the snapshot was made, and the value.
    others: IndexMap<String, (Instant, String)>,
    states: IndexMap<String, Dated>,
    /// When the newest of the states were put together.
    states_at: Option<Dated>,
}

impl Datasets {
    /// Adds the ones of a snapshot. The newest snapshot wins, and the last of two that are equally new.
    pub(super) fn add(&mut self, exported: Exported, generated_at: Instant) {
        for (name, json) in exported.others {
            let is_newer = |(at, _): &(Instant, String)| generated_at >= *at;
            if self.others.get(&name).is_none_or(is_newer) {
                self.others.insert(name, (generated_at, json));
            }
        }
        let Some(Status { at, states }) = exported.status else {
            return;
        };
        if self.states_at.as_ref().is_none_or(|newest| at.is_since(newest)) {
            self.states_at = Some(at);
        }
        for (name, state) in states {
            match self.states.entry(name) {
                Entry::Vacant(place) => {
                    place.insert(state);
                }
                Entry::Occupied(mut place) if state.is_since(place.get()) => {
                    place.insert(state);
                }
                Entry::Occupied(_) => {}
            }
        }
    }

    /// All that a payload has of them as one object, the states of the providers last. `None` when there are none.
    pub(super) fn json(&self) -> Option<String> {
        let mut names: Vec<&String> = self.others.keys().filter(|name| *name != RETIRED).collect();
        names.sort_by_key(|name| order_of(name));
        let mut json = String::new();
        let mut push = |parts: &[&str]| {
            json.push(if json.is_empty() { '{' } else { ',' });
            json.extend(parts.iter().copied());
        };
        for name in names {
            if let Some((_, value)) = self.others.get(name) {
                push(&[name, ":", value]);
            }
        }
        if let Some(at) = self.states_at.as_ref().filter(|_| !self.states.is_empty()) {
            let states: Vec<&str> = self.states.values().map(|state| state.json.as_str()).collect();
            let head = format!(
                r#"{PROVIDER_STATUS}:{{"schemaVersion":1,"generatedAt":{},"providers":["#,
                at.json
            );
            push(&[&head, &states.join(","), "]}"]);
        }
        if json.is_empty() {
            return None;
        }
        json.push('}');
        Some(json)
    }
}
