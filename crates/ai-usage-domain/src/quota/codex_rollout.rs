//! The limits that Codex writes into a rollout with the answers of a model: what the provider said while a Session ran.

mod line;

use std::collections::HashSet;

use jiff::Timestamp;
use jiff::tz::TimeZone;
use serde_json::{Map, Value, json};

use super::codex::PROVIDER;
use super::instant::instant_text;
use super::observation::{QuotaConfidence, QuotaObservation, QuotaSource, QuotaSourceMode, QuotaState};
use super::payload::{instant_ms_of, instant_of_seconds, is_blank, members, number, percent, remaining_percent};
use super::window::{QuotaWindow, QuotaWindowScope, WindowDuration};
use crate::json_input::{ExactJson, Halves};
use line::Line;

pub const SOURCE_KEY: &str = "codex-rollout";

/// More windows than this are no reading of an account.
const MAX_WINDOWS: usize = 256;

/// Reads the lines of the rollouts of one machine.
#[derive(Clone, Debug)]
pub struct RolloutLimits {
    machine_id: String,
    machine_label: Option<String>,
    from: Timestamp,
    /// Of the machine: an instant that is written without an offset is a time of this zone.
    time_zone: TimeZone,
}

impl RolloutLimits {
    /// What was said before `from` is left out. `None` for a machine without a name, whose readings nobody could tell from
    /// those of another one.
    pub fn new(
        machine_id: String,
        machine_label: Option<String>,
        from: Timestamp,
        time_zone: TimeZone,
    ) -> Option<Self> {
        if is_blank(&machine_id) {
            return None;
        }
        Some(Self {
            machine_id,
            machine_label: machine_label.filter(|label| !is_blank(label)),
            from,
            time_zone,
        })
    }

    /// Since when a reading counts.
    pub const fn from(&self) -> Timestamp {
        self.from
    }

    /// The reading that a line holds, a [`QuotaObservation`] as JSON. `None` for nearly every line, and for a reading of
    /// which every window has started again before it was written: Codex repeats the last one it had.
    pub fn read(&self, line: &str) -> Option<ExactJson> {
        if !may_hold_limits(line) {
            return None;
        }
        let observation = |line, halves| self.observation_of(line, halves).map(|observation| json!(observation));
        ExactJson::made_of(line, observation).ok()?
    }

    fn observation_of(&self, line: Line, halves: Halves) -> Option<QuotaObservation> {
        let Line { timestamp, payload } = line;
        let said_at = instant_ms_of(timestamp.as_ref(), &self.time_zone)?;
        let observed_at = instant_text(said_at).filter(|text| has_plain_year(text))?;
        if said_at < self.from.as_millisecond() {
            return None;
        }
        let limits = members(payload.limits.as_ref()).or_else(|| members(payload.info.limits.as_ref()))?;
        let root = members(limits.get("rate_limit"));
        let windows = self.windows_of(limits, root, halves)?;
        let mut resets = windows.iter().filter_map(|window| window.resets_at.as_ref()).peekable();
        // Both are written with a year of four digits, so their texts are in the order of time.
        if resets.peek().is_some() && resets.all(|reset| *reset <= observed_at) {
            return None;
        }
        let is_whole = !windows.is_empty() && windows.iter().all(|window| !window.blocked);
        let plan = root.and_then(|root| said(root.get("plan_type")));
        Some(QuotaObservation {
            account_scope: None,
            machine_id: self.machine_id.clone(),
            machine_label: self.machine_label.clone(),
            observed_at,
            plan: plan.or_else(|| said(limits.get("plan_type"))),
            provider_generated_at: None,
            provider_key: PROVIDER.key.to_owned(),
            provider_label: PROVIDER.label.to_owned(),
            reset_credits: None,
            source: QuotaSource {
                confidence: QuotaConfidence::Historical,
                key: SOURCE_KEY.to_owned(),
                mode: QuotaSourceMode::Backfill,
            },
            state: if is_whole { QuotaState::Ok } else { QuotaState::Partial },
            windows,
        })
    }

    /// The windows of the account, then the ones of single models. Of two with one name, the first one counts.
    fn windows_of(
        &self,
        limits: &Map<String, Value>,
        root: Option<&Map<String, Value>>,
        halves: Halves,
    ) -> Option<Vec<QuotaWindow>> {
        let account = root.unwrap_or(limits);
        let mut windows = self.pair_of(account, None);
        for limits in [Some(account), root.map(|_| limits)].into_iter().flatten() {
            let additional = limits.get("additional_rate_limits").and_then(Value::as_array);
            for (index, item) in additional.into_iter().flatten().enumerate() {
                let Some(item) = members(Some(item)) else {
                    continue;
                };
                let name = ["limit_name", "model", "group", "name"]
                    .into_iter()
                    .find_map(|member| said(item.get(member)))
                    .unwrap_or_else(|| format!("additional-{}", index + 1));
                // A window has the name that the store keeps, or two of them would be one in there.
                let name = halves.stored(&name);
                windows.extend(self.pair_of(members(item.get("rate_limit")).unwrap_or(item), Some(&name)));
            }
        }
        let mut ids = HashSet::new();
        windows.retain(|window| ids.insert(window.id.clone()));
        (windows.len() <= MAX_WINDOWS).then_some(windows)
    }

    /// The short window and the long one, of a model or of the whole account.
    fn pair_of(&self, limits: &Map<String, Value>, model: Option<&str>) -> Vec<QuotaWindow> {
        let slots = [
            ("primary", "primary_window", "5h"),
            ("secondary", "secondary_window", "Weekly"),
        ];
        let window_of = |(slot, long_name, length): (&str, &str, &str)| {
            let raw = members(
                limits
                    .get(long_name)
                    .filter(|raw| !raw.is_null())
                    .or_else(|| limits.get(slot)),
            )?;
            let duration = duration_of(raw);
            let used_percent = percent(raw.get("used_percent"));
            Some(QuotaWindow {
                blocked: is_refused(limits) || is_refused(raw) || used_percent == Some(100.0),
                group: match model {
                    Some(model) => Some(model.to_owned()),
                    None => duration.and_then(WindowDuration::group).map(str::to_owned),
                },
                id: model.map_or_else(|| slot.to_owned(), |model| format!("{model}:{slot}")),
                label: said(raw.get("label"))
                    .or_else(|| said(raw.get("title")))
                    .or_else(|| duration.and_then(WindowDuration::label))
                    .unwrap_or_else(|| model.map_or_else(|| length.to_owned(), |model| format!("{model} {slot}"))),
                limit_seconds: duration.map(WindowDuration::seconds),
                remaining_percent: remaining_percent(used_percent),
                resets_at: ["reset_at", "resets_at"]
                    .into_iter()
                    .find_map(|member| self.reset_of(raw.get(member))),
                scope: if model.is_some() {
                    QuotaWindowScope::Model
                } else {
                    QuotaWindowScope::Global
                },
                used_percent,
            })
        };
        slots.into_iter().filter_map(window_of).collect()
    }

    fn reset_of(&self, value: Option<&Value>) -> Option<String> {
        instant_of_seconds(value, &self.time_zone).filter(|text| has_plain_year(text))
    }
}

/// Whether the line may have a member called `rate_limits`, by its name or with a letter of it escaped. To parse them all
/// would take most of the time.
fn may_hold_limits(line: &str) -> bool {
    const NAME: &str = "rate_limits";
    let is_letter = |digits: &str| u8::from_str_radix(digits, 16).is_ok_and(|letter| NAME.as_bytes().contains(&letter));
    line.contains(NAME)
        || line.match_indices(r"\u00").any(|(at, escape)| {
            line.get(at + escape.len()..at + escape.len() + 2)
                .is_some_and(is_letter)
        })
}

/// Of the three members that tell it, the first one that is there counts, even when nothing can be read in it.
fn duration_of(window: &Map<String, Value>) -> Option<WindowDuration> {
    let seconds = window
        .get("limit_window_seconds")
        .or_else(|| window.get("window_seconds"));
    match seconds {
        Some(_) => WindowDuration::of_seconds(number(seconds)),
        None => WindowDuration::of_minutes(number(window.get("window_minutes"))),
    }
}

fn is_refused(limits: &Map<String, Value>) -> bool {
    let is = |member: &str, expected: bool| limits.get(member) == Some(&Value::Bool(expected));
    is("limit_reached", true) || is("allowed", false) || is("blocked", true)
}

/// A text that is not blank, as it was written.
fn said(value: Option<&Value>) -> Option<String> {
    let text = value?.as_str()?;
    (!is_blank(text)).then(|| text.to_owned())
}

/// Whether the year has four digits. The clients accept no other.
fn has_plain_year(instant: &str) -> bool {
    instant.len() == "2026-07-15T10:00:00.000Z".len()
}
