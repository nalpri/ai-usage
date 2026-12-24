//! What of a report's support fits in the first answer that a page waits for.
//!
//! The lists grow in a fixed order, each as far as it fits. An item that does not fit is left out, and a shorter one after
//! it may still be admitted. The counts of what is left out are a part of the answer too, so each decision takes the size
//! that the answer would have if every list ended there.

use ai_usage_domain::json_output::stringify;
use ai_usage_domain::usage_row::MAX_EXACT_INTEGER;
use ai_usage_store::StoreFailure;
use ai_usage_store::report_support::{MAX_SUPPORT_ITEMS, ReportSupport};
use serde_json::{Map, Value, json};

use super::stored::StoredSupport;
use super::support_fingerprint;

const MAX_BYTES: usize = 512 * 1024;
/// The text that the report was filtered by may be as long as somebody wrote it.
const MAX_PROJECT_BYTES: usize = 4096;

/// The members of the answer, each list as long as [`MAX_BYTES`] allows.
pub(super) fn project(revision: &str, support: ReportSupport) -> Result<Value, StoreFailure> {
    let ReportSupport {
        dates,
        harnesses,
        machines,
        provider_rows,
        stored,
    } = support;
    let stored = StoredSupport::of(stored)?;
    let mut draft = Draft::new(revision, &stored);
    draft.dates = json!(dates.map(|[first, last]| json!({ "first": first, "last": last })));
    // These counts have a length too, so they stand before anything is admitted.
    draft.harnesses.omitted = harnesses.omitted;
    draft.machines.omitted = machines.omitted;
    draft.provider_rows.omitted = provider_rows.omitted;
    if let Some(machines) = stored.seen_machines() {
        draft.admit_seen_machines(machines);
    }
    if draft.is_hopeless() {
        return Err(too_large());
    }

    draft.admit(
        |draft| &mut draft.harnesses,
        harnesses.items.into_iter().map(Value::from),
    );
    let machines = machines.items.into_iter();
    draft.admit(
        |draft| &mut draft.machines,
        machines.map(|machine| json!({ "label": machine.label, "value": machine.id })),
    );
    let rows = provider_rows.items.into_iter();
    draft.admit(
        |draft| &mut draft.provider_rows,
        rows.map(|row| Value::Object(row.into_members())),
    );
    let providers = stored.providers().into_iter().flatten();
    draft.admit(|draft| &mut draft.providers, providers.cloned());
    let warnings = stored.warnings().into_iter().flatten();
    draft.admit(|draft| &mut draft.warnings, warnings.cloned());

    if !draft.fits() {
        return Err(too_large());
    }
    if !is_answer(&stored, draft.seen_machines.omitted) {
        return Err(StoreFailure::corrupt("Report revision support cannot be answered with"));
    }
    Ok(draft.answer(|list| Value::Array(list.items.clone())))
}

fn too_large() -> StoreFailure {
    StoreFailure::corrupt("The fixed focused bootstrap fields exceed the served bootstrap byte budget")
}

/// Whether the answer may say what the support does. These rules are not of every support that is stored.
fn is_answer(stored: &StoredSupport, omitted_machines: u64) -> bool {
    let analytics = stored.member("analytics");
    let means = [
        "averageDurationMs",
        "costPer100Lines",
        "meanCost",
        "medianCost",
        "totalCost",
    ];
    let is_of_this_report =
        |freshness: &Map<String, Value>| freshness.get("observedAt") == Some(stored.member("generatedAt"));
    means
        .iter()
        .all(|name| analytics[*name].as_f64().is_none_or(|mean| mean >= 0.0))
        && stored.machine_freshness().is_none_or(is_of_this_report)
        && omitted_machines <= MAX_EXACT_INTEGER
}

struct Draft<'a> {
    revision: &'a str,
    stored: &'a StoredSupport,
    analytics: Value,
    dates: Value,
    filters: Value,
    is_project_omitted: bool,
    /// Not one machine fits, so the answer does not say that any was seen.
    is_freshness_omitted: bool,
    seen_machines: List,
    harnesses: List,
    machines: List,
    provider_rows: List,
    providers: List,
    warnings: List,
}

/// The items of one list that are admitted so far.
#[derive(Default)]
struct List {
    items: Vec<Value>,
    /// Of the items and the commas between them.
    bytes: usize,
    omitted: u64,
    /// Whether an item counts as omitted until it is admitted. Otherwise it does once it is refused.
    is_counted_ahead: bool,
}

impl List {
    fn counted_ahead(count: u64) -> Self {
        Self {
            omitted: count,
            is_counted_ahead: true,
            ..Self::default()
        }
    }

    fn push(&mut self, item: Value) {
        self.bytes += stringify(&item).len() + usize::from(!self.items.is_empty());
        self.items.push(item);
    }
}

impl<'a> Draft<'a> {
    fn new(revision: &'a str, stored: &'a StoredSupport) -> Self {
        let count = |list: Option<&Vec<Value>>| list.map_or(0, Vec::len) as u64;
        let mut analytics = stored.member("analytics").clone();
        for groups in ["byHarness", "byModel", "byProvider"] {
            analytics[groups] = json!([]);
        }
        let mut filters = stored.member("filters").clone();
        let is_project_omitted = filters["project"]
            .as_str()
            .is_some_and(|project| project.len() > MAX_PROJECT_BYTES);
        if is_project_omitted {
            filters["project"] = Value::Null;
        }
        Self {
            revision,
            stored,
            analytics,
            dates: Value::Null,
            filters,
            is_project_omitted,
            is_freshness_omitted: false,
            seen_machines: List::counted_ahead(stored.omitted_machines() + count(stored.seen_machines())),
            harnesses: List::default(),
            machines: List::default(),
            provider_rows: List::default(),
            providers: List::counted_ahead(count(stored.providers())),
            warnings: List::counted_ahead(count(stored.warnings())),
        }
    }

    fn admit_seen_machines(&mut self, machines: &[Value]) {
        let has_room = self.fits();
        if has_room {
            self.admit(|draft| &mut draft.seen_machines, machines.iter().cloned());
        }
        self.is_freshness_omitted = !has_room || (self.seen_machines.items.is_empty() && !machines.is_empty());
    }

    fn admit(&mut self, list_of: fn(&mut Self) -> &mut List, items: impl Iterator<Item = Value>) {
        for item in items.take(MAX_SUPPORT_ITEMS) {
            let list = list_of(self);
            let bytes = list.bytes;
            list.push(item);
            if list.is_counted_ahead {
                list.omitted -= 1;
            }
            if !self.fits() {
                let list = list_of(self);
                list.items.pop();
                list.bytes = bytes;
                list.omitted += 1;
            }
        }
    }

    fn fits(&self) -> bool {
        self.bytes() <= MAX_BYTES
    }

    /// Whether it is so large that no item needs to be tried, each of which would write the whole of it once more. Close to
    /// the limit nothing is said: a refused item can make the answer a byte shorter.
    fn is_hopeless(&self) -> bool {
        self.bytes() > 2 * MAX_BYTES
    }

    fn bytes(&self) -> usize {
        let lists = [
            &self.seen_machines,
            &self.harnesses,
            &self.machines,
            &self.provider_rows,
            &self.providers,
            &self.warnings,
        ];
        let items: usize = lists.into_iter().map(|list| list.bytes).sum();
        stringify(&self.answer(|_| json!([]))).len() + items
    }

    fn answer(&self, items: impl Fn(&List) -> Value) -> Value {
        let mut support = json!({
            "analytics": self.analytics,
            "filters": self.filters,
            "generatedAt": self.stored.member("generatedAt"),
            "omittedRows": self.stored.member("omittedRows"),
            "timeZone": self.stored.member("timeZone"),
        });
        if let Some(status) = self.stored.provider_status() {
            support["datasets"] = json!({
                "providerStatus": {
                    "generatedAt": status.get("generatedAt"),
                    "providers": items(&self.providers),
                    "schemaVersion": status.get("schemaVersion"),
                },
            });
        }
        if self.stored.warnings().is_some() {
            support["warnings"] = items(&self.warnings);
        }
        let options = [&self.harnesses, &self.machines, &self.provider_rows];
        json!({
            "dateDomain": self.dates,
            "filterOptions": {
                "harness": items(&self.harnesses),
                "machine": items(&self.machines),
                "truncated": options.into_iter().any(|list| list.omitted > 0),
            },
            "machineFreshness": self.machine_freshness(items(&self.seen_machines)),
            "providerRows": items(&self.provider_rows),
            "requestFingerprint": support_fingerprint(self.revision),
            "revision": self.revision,
            "support": support,
            "truncation": {
                "filterProjectOmitted": u8::from(self.is_project_omitted),
                // An instant is always short enough.
                "filterSinceOmitted": 0,
                "harnessOptionsOmitted": self.harnesses.omitted,
                "machineOptionsOmitted": self.machines.omitted,
                "providerRowsOmitted": self.provider_rows.omitted,
                "providerStatusesOmitted": self.providers.omitted,
                "warningsOmitted": self.warnings.omitted,
            },
        })
    }

    fn machine_freshness(&self, machines: Value) -> Value {
        let Some(stored) = self.stored.machine_freshness() else {
            return json!({
                "kind": "unavailable",
                "observedAt": self.stored.member("generatedAt"),
                "omittedMachines": 0,
                "reason": "not-captured",
                "skippedRows": 0,
            });
        };
        if self.stored.seen_machines().is_none() {
            return Value::Object(stored.clone());
        }
        let mut freshness = json!({
            "observedAt": stored.get("observedAt"),
            "omittedMachines": self.seen_machines.omitted,
            "skippedRows": stored.get("skippedRows"),
        });
        if self.is_freshness_omitted {
            freshness["kind"] = json!("unavailable");
            freshness["reason"] = json!("bootstrap-budget");
        } else {
            freshness["kind"] = json!("available");
            freshness["machines"] = machines;
        }
        freshness
    }
}

#[cfg(test)]
mod tests {
    use ai_usage_store::report_support::{Beginning, Machine};

    use super::super::stored::tests::support_with;
    use super::*;

    fn none<T>() -> Beginning<T> {
        left_out(0)
    }

    fn left_out<T>(omitted: u64) -> Beginning<T> {
        Beginning {
            items: Vec::new(),
            omitted,
        }
    }

    fn bootstrap(harnesses: Beginning<String>, machines: Beginning<Machine>, members: &Value) -> Value {
        let support = ReportSupport {
            dates: None,
            harnesses,
            machines,
            provider_rows: none(),
            stored: support_with(members),
        };
        project("revision", support).unwrap()
    }

    fn size(bootstrap: &Value) -> usize {
        stringify(bootstrap).len()
    }

    fn warnings(messages: &[usize]) -> Value {
        let warnings: Vec<_> = messages
            .iter()
            .map(|length| json!({ "message": "a".repeat(*length) }))
            .collect();
        json!({ "warnings": warnings })
    }

    #[test]
    fn a_list_grows_to_the_last_byte() {
        let without = bootstrap(none(), none(), &warnings(&[]));
        // The count of what is left out keeps its one digit.
        let room = MAX_BYTES - size(&without) - r#"{"message":""}"#.len();
        let full = bootstrap(none(), none(), &warnings(&[room]));
        assert_eq!(size(&full), MAX_BYTES);
        assert_eq!(full["truncation"]["warningsOmitted"], 0);

        let over = bootstrap(none(), none(), &warnings(&[room + 1]));
        assert_eq!(over["support"]["warnings"], json!([]));
        assert_eq!(over["truncation"]["warningsOmitted"], 1);
    }

    #[test]
    fn a_short_item_is_admitted_after_a_long_one() {
        let answer = bootstrap(none(), none(), &warnings(&[1, MAX_BYTES, 2]));
        assert_eq!(
            answer["support"]["warnings"],
            json!([{ "message": "a" }, { "message": "aa" }])
        );
        assert_eq!(answer["truncation"]["warningsOmitted"], 1);
    }

    #[test]
    fn what_comes_first_takes_the_room_of_what_comes_after() {
        let long = "a".repeat(300_000);
        let harnesses = Beginning {
            items: vec![long.clone(), "b".to_owned()],
            omitted: 7,
        };
        let machines = Beginning {
            items: vec![Machine {
                id: "machine".to_owned(),
                label: long.clone(),
            }],
            omitted: 0,
        };
        let answer = bootstrap(harnesses, machines, &json!({}));
        assert_eq!(answer["filterOptions"]["harness"], json!([long, "b"]));
        assert_eq!(answer["filterOptions"]["machine"], json!([]));
        assert_eq!(answer["filterOptions"]["truncated"], true);
        assert_eq!(answer["truncation"]["harnessOptionsOmitted"], 7);
        assert_eq!(answer["truncation"]["machineOptionsOmitted"], 1);
    }

    #[test]
    fn no_list_has_more_than_a_hundred_items() {
        let answer = bootstrap(none(), none(), &warnings(&[1; 130]));
        assert_eq!(answer["support"]["warnings"].as_array().unwrap().len(), 100);
        assert_eq!(answer["truncation"]["warningsOmitted"], 30);
    }

    #[test]
    fn a_project_filter_that_is_too_long_is_left_out() {
        for (length, omitted) in [(4096, 0), (4097, 1)] {
            let project = "a".repeat(length);
            let filters = json!({ "limit": null, "minTokens": 0, "project": project, "since": null, "sort": "cost" });
            let answer = bootstrap(none(), none(), &json!({ "filters": filters }));
            assert_eq!(answer["support"]["filters"]["project"].is_null(), omitted == 1);
            assert_eq!(answer["truncation"]["filterProjectOmitted"], omitted);
        }
    }

    fn freshness(label_lengths: &[usize]) -> Value {
        let machines: Vec<_> = label_lengths
            .iter()
            .enumerate()
            .map(|(index, length)| json!({ "id": format!("machine-{index}"), "label": "a".repeat(*length), "lastSeenAt": "2026-07-01T00:00:00.000Z" }))
            .collect();
        json!({ "machineFreshness": {
            "kind": "available", "machines": machines, "observedAt": "2026-07-15T11:59:00.000Z", "omittedMachines": 2, "skippedRows": 5,
        } })
    }

    #[test]
    fn the_machines_say_that_they_are_missing_once_none_fits() {
        let some = bootstrap(none(), none(), &freshness(&[MAX_BYTES, 3]));
        assert_eq!(some["machineFreshness"]["kind"], "available");
        assert_eq!(some["machineFreshness"]["omittedMachines"], 3);

        let answer = bootstrap(none(), none(), &freshness(&[MAX_BYTES, MAX_BYTES]));
        assert_eq!(
            answer["machineFreshness"],
            json!({
                "kind": "unavailable", "observedAt": "2026-07-15T11:59:00.000Z", "omittedMachines": 4, "reason": "bootstrap-budget", "skippedRows": 5,
            })
        );
        let empty = bootstrap(none(), none(), &freshness(&[]));
        assert_eq!(empty["machineFreshness"]["kind"], "available");
    }

    #[test]
    fn a_seen_machine_is_measured_beside_the_counts_of_what_the_store_leaves_out() {
        // The two counts are two bytes longer than zeros, and `true` is one shorter than `false`.
        let with = |label: usize| bootstrap(left_out(30), left_out(30), &freshness(&[1, label]));
        let room = MAX_BYTES - size(&with(1)) + 1;
        let full = with(room);
        assert_eq!(size(&full), MAX_BYTES);
        assert_eq!(full["machineFreshness"]["omittedMachines"], 2);
        // One byte more, and it is left out instead of the whole answer.
        assert_eq!(with(room + 1)["machineFreshness"]["omittedMachines"], 3);
    }

    fn with_an_instant_of(digits: usize) -> Value {
        let generated_at = format!("2026-07-01T00:00:00.{}Z", "1".repeat(digits));
        let status = json!({ "generatedAt": generated_at, "providers": [], "schemaVersion": 1 });
        support_with(&json!({ "datasets": { "providerStatus": status } }))
    }

    #[test]
    fn only_a_support_far_above_the_limit_is_given_up_before_its_lists_are_tried() {
        for (digits, hopeless) in [(1, false), (MAX_BYTES + 1, false), (2 * MAX_BYTES, true)] {
            let stored = StoredSupport::of(with_an_instant_of(digits)).unwrap();
            assert_eq!(Draft::new("revision", &stored).is_hopeless(), hopeless, "{digits}");
        }
    }

    #[test]
    fn a_support_that_cannot_be_answered_with_fails_the_read() {
        let mut other_time = freshness(&[1]);
        other_time["machineFreshness"]["observedAt"] = json!("2026-07-01T00:00:00.000Z");
        let mut below_zero = support_with(&json!({}));
        below_zero["analytics"]["meanCost"] = json!(-1);
        let too_large = [MAX_BYTES, 2 * MAX_BYTES].map(with_an_instant_of);
        let damaged = [support_with(&other_time), below_zero];
        for stored in damaged.into_iter().chain(too_large) {
            let support = ReportSupport {
                dates: None,
                harnesses: none(),
                machines: none(),
                provider_rows: none(),
                stored,
            };
            assert!(project("revision", support).is_err());
        }
    }
}
