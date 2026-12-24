//! What snapshots say beside their Sessions, as one. The Rust counterpart of `mergedSnapshotDatasets` and
//! `mergeProviderStatusDatasets` of `packages/report-core`.

use ai_usage_domain::instant::Instant;
use ai_usage_domain::json_input::ExactJson;
use ai_usage_domain::json_output::stringify;
use ai_usage_domain::quota::instant::instant_ms;
use indexmap::IndexMap;
use indexmap::map::Entry;
use serde_json::Value;

use super::spelled;

pub(super) const PROVIDER_STATUS: &str = "providerStatus";
/// A JavaScript object keeps no member under this name.
const NO_MEMBER: &str = "__proto__";

#[derive(Debug, Default)]
pub(super) struct Datasets {
    /// By their names as JSON: when the snapshot was made, and the text.
    others: IndexMap<String, (Instant, String)>,
    /// By the machine and the provider.
    states: IndexMap<String, Dated>,
    /// When the newest of the states were put together.
    states_at: Option<Dated>,
}

/// JSON of some moment. No moment is before or after one that is none.
#[derive(Debug)]
struct Dated {
    at: Option<i64>,
    json: String,
}

impl Dated {
    fn of(json: &ExactJson, holder: &Value, value: &Value) -> Self {
        Self {
            at: holder.get("generatedAt").and_then(Value::as_str).and_then(instant_ms),
            json: json.spelled(&stringify(value)).into_owned(),
        }
    }

    fn is_since(&self, other: &Self) -> bool {
        self.at.zip(other.at).is_some_and(|(at, other)| at >= other)
    }
}

impl Datasets {
    /// Adds the ones of a snapshot, which were judged. The newest snapshot wins, and the last of two that are equally new.
    pub(super) fn add(&mut self, datasets: &ExactJson, generated_at: Instant) {
        let members = datasets.value().as_object().into_iter().flatten();
        for (name, value) in members.filter(|(name, _)| *name != NO_MEMBER) {
            if name == PROVIDER_STATUS {
                self.add_states(datasets, value);
                continue;
            }
            let name = datasets.spelled(&stringify(&Value::from(name.as_str()))).into_owned();
            let is_newer = |(at, _): &(Instant, String)| generated_at >= *at;
            if self.others.get(&name).is_none_or(is_newer) {
                let json = datasets.spelled(&stringify(value)).into_owned();
                self.others.insert(name, (generated_at, json));
            }
        }
    }

    fn add_states(&mut self, json: &ExactJson, status: &Value) {
        let at = Dated::of(json, status, status.get("generatedAt").unwrap_or(&Value::Null));
        if self.states_at.as_ref().is_none_or(|newest| at.is_since(newest)) {
            self.states_at = Some(at);
        }
        for provider in status.get("providers").and_then(Value::as_array).into_iter().flatten() {
            let [machine, key] = ["machineId", "key"].map(|name| spelled(json, provider.get(name)));
            let state = Dated::of(json, provider, provider);
            match self.states.entry(format!("{machine}|{key}")) {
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

    /// All of them as one object, the states of the providers last.
    pub(super) fn json(&self) -> String {
        let others = self.others.iter().map(|(name, (_, json))| format!("{name}:{json}"));
        let mut members: Vec<String> = others.collect();
        if let Some(at) = self.states_at.as_ref().filter(|_| !self.states.is_empty()) {
            let states: Vec<&str> = self.states.values().map(|state| state.json.as_str()).collect();
            members.push(format!(
                r#""{PROVIDER_STATUS}":{{"schemaVersion":1,"generatedAt":{},"providers":[{}]}}"#,
                at.json,
                states.join(",")
            ));
        }
        format!("{{{}}}", members.join(","))
    }
}
