//! The fingerprints of a report: two reports with the same one say the same.
//!
//! One is for the clients, and leaves out what only this machine knows. The private one covers that too, and decides
//! whether a new revision is needed. Both are the SHA-256 of a JSON text whose members are in the order `localeCompare`
//! gives them, and both leave out when the report was made.

use std::cell::RefCell;
use std::collections::HashMap;

use ai_usage_domain::json_input::ExactJson;
use ai_usage_domain::json_output::stringify;
use ai_usage_store::StoreFailure;
use ai_usage_store::text_order::TextOrder;
use serde_json::{Map, Value};
use sha2::{Digest as _, Sha256};
use uuid::Uuid;

/// Digests a report whose rows come one by one.
pub(super) struct CaptureDigest {
    public: Unfinished,
    private: Unfinished,
    order: MemberOrder,
    authorities: String,
    row_count: u64,
    rows_bytes: u64,
}

/// What came of all the rows.
#[derive(Debug)]
pub(super) struct Digested {
    pub(super) capture_fingerprint: String,
    pub(super) private_capture_fingerprint: String,
    pub(super) row_count: u64,
    /// The size of the rows as one JSON list.
    pub(super) rows_bytes: u64,
}

/// The digest of a text that is known but for the rows in the middle of it.
struct Unfinished {
    digest: Sha256,
    after: String,
}

impl CaptureDigest {
    /// `support` is the report without its rows, and `local_context` what only this machine knows.
    pub(super) fn begin(support: &Map<String, Value>, local_context: &Value) -> Result<Self, StoreFailure> {
        let order = MemberOrder::new()?;
        let mut report = support.clone();
        report.shift_remove("generatedAt");
        if let Some(Value::Object(freshness)) = report.get_mut("machineFreshness") {
            freshness.shift_remove("observedAt");
        }
        let public = order.around_rows(report.clone())?;
        report.insert("localContext".to_owned(), local_context.clone());
        let (before, after) = order.around_rows(report)?;
        let private = (
            format!("{{\"payload\":{before}"),
            format!("{after},\"rowSourceAuthorities\":["),
        );
        Ok(Self {
            public: Unfinished::between(public),
            private: Unfinished::between(private),
            order,
            authorities: String::new(),
            row_count: 0,
            rows_bytes: 2,
        })
    }

    /// Adds the next row, as the JSON text that is stored.
    pub(super) fn add(&mut self, row_json: &str, source_authority: &str) -> Result<(), serde_json::Error> {
        let row = ExactJson::read(row_json)?;
        let sorted = self.order.text(row.value());
        let separator = if self.row_count == 0 { "" } else { "," };
        for unfinished in [&mut self.public, &mut self.private] {
            unfinished.digest.update(separator);
            unfinished.digest.update(row.spelled(&sorted).as_bytes());
        }
        self.authorities
            .push_str(&format!("{separator}{}", Value::from(source_authority)));
        self.row_count += 1;
        let length = separator.len() + row_json.len();
        self.rows_bytes = self
            .rows_bytes
            .saturating_add(u64::try_from(length).unwrap_or(u64::MAX));
        Ok(())
    }

    pub(super) fn finish(mut self) -> Digested {
        self.private.after.push_str(&self.authorities);
        self.private.after.push_str("]}");
        Digested {
            capture_fingerprint: self.public.finish(),
            private_capture_fingerprint: self.private.finish(),
            row_count: self.row_count,
            rows_bytes: self.rows_bytes,
        }
    }
}

impl Unfinished {
    fn between((before, after): (String, String)) -> Self {
        Self {
            digest: Sha256::new_with_prefix(before),
            after,
        }
    }

    fn finish(self) -> String {
        hex::encode(self.digest.chain_update(self.after).finalize())
    }
}

/// The order `localeCompare` gives the names of members. The rows of a report have the same few names, so each is
/// compared with the others once.
struct MemberOrder {
    order: TextOrder,
    /// The names seen so far, each with its place among them. Two that compare as equal share theirs.
    places: RefCell<HashMap<String, usize>>,
}

impl MemberOrder {
    fn new() -> Result<Self, StoreFailure> {
        Ok(Self {
            order: TextOrder::new()?,
            places: RefCell::default(),
        })
    }

    /// The integer names come first, wherever they are in this order.
    fn text(&self, value: &Value) -> String {
        stringify(&self.sorted(value))
    }

    fn sorted(&self, value: &Value) -> Value {
        match value {
            Value::Object(members) => {
                let mut members: Vec<(&String, &Value)> = members.iter().collect();
                self.sort(&mut members);
                let members = members.into_iter();
                Value::Object(
                    members
                        .map(|(name, member)| (name.clone(), self.sorted(member)))
                        .collect(),
                )
            }
            Value::Array(items) => Value::Array(items.iter().map(|item| self.sorted(item)).collect()),
            Value::Null | Value::Bool(_) | Value::Number(_) | Value::String(_) => value.clone(),
        }
    }

    /// The text of the report before its first row, and after its last one.
    fn around_rows(&self, mut report: Map<String, Value>) -> Result<(String, String), StoreFailure> {
        let rows = Uuid::new_v4().to_string();
        report.insert("rows".to_owned(), Value::from(rows.as_str()));
        let text = self.text(&Value::Object(report));
        text.split_once(&format!("\"{rows}\""))
            .map(|(before, after)| (format!("{before}["), format!("]{after}")))
            .ok_or_else(|| StoreFailure::corrupt("Served report support has no place for its rows"))
    }

    fn sort(&self, members: &mut [(&String, &Value)]) {
        let mut places = self.places.borrow_mut();
        if members.iter().any(|(name, _)| !places.contains_key(*name)) {
            let mut names: Vec<String> = places.drain().map(|(name, _)| name).collect();
            names.extend(members.iter().map(|(name, _)| (*name).clone()));
            names.sort_by(|left, right| self.order.compare(left, right));
            let mut place = 0;
            let mut previous: Option<&String> = None;
            for name in &names {
                if previous.is_some_and(|previous| self.order.compare(previous, name).is_ne()) {
                    place += 1;
                }
                previous = Some(name);
                places.insert(name.clone(), place);
            }
        }
        members.sort_by_key(|(name, _)| places.get(*name));
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn digest(support: &Value, context: &Value, rows: &[(&str, &str)]) -> (String, String) {
        let mut digest = CaptureDigest::begin(support.as_object().unwrap(), context).unwrap();
        for (row, authority) in rows {
            digest.add(row, authority).unwrap();
        }
        let digested = digest.finish();
        assert_eq!(digested.row_count, u64::try_from(rows.len()).unwrap());
        (digested.capture_fingerprint, digested.private_capture_fingerprint)
    }

    /// `servedReportCaptureFingerprints` of `packages/usage-store/src/served-report-store.ts` gave the expected ones for
    /// the same input.
    #[test]
    fn a_report_has_the_fingerprints_of_the_typescript_application() {
        let support = json!({
            "generatedAt": "2026-07-01T10:00:00.000Z",
            "timeZone": "Europe/Paris",
            "analytics": {"b": 1.5, "B": 2, "a": [{"z": null, "10": 1, "9": 2}]},
            "machineFreshness": {"kind": "available", "observedAt": "2026-07-01T10:00:00.000Z", "machines": []},
        });
        let context = json!({"machine": {"id": "m", "label": "Desk"}, "projectAliases": [], "projectGroupConfigs": []});
        let rows = [
            (r#"{"name":"Cut \ud83d","tokIn":1,"é":1,"e":2,"f":3}"#, "local-observed"),
            (r#"{"name":"b","tokIn":2.50}"#, "portable-opaque"),
        ];
        let expected = (
            "9cbd3246b9898c0ef13b932481054816424180a7e4a7b6c753c82f1fcdbce1a7".to_owned(),
            "2a600a3135b751bea932cc461da79bfbbff79ad975cf64647ccb1d94176e9adb".to_owned(),
        );
        assert_eq!(digest(&support, &context, &rows), expected);
        let empty = (
            "3293cc0e2e97c006f20463a83c2912f21ed4a00f302a3986dfb3e5d6ca954e74".to_owned(),
            "740e9fad61f3536183ad50b948b5b98541b79c7c34c28c021f03c9a0533bb68b".to_owned(),
        );
        assert_eq!(digest(&support, &context, &[]), empty);
    }

    /// As above, for a report that is digested in many pieces, and for values that JSON writes in another way.
    #[test]
    fn a_large_report_and_odd_values_have_the_fingerprints_of_the_typescript_application() {
        let rows: Vec<String> = (0..4000)
            .map(|index| format!(r#"{{"name":"Session {index} {}","tokIn":{index}}}"#, "x".repeat(200)))
            .collect();
        let authorities = ["local-observed", "portable-opaque"].into_iter().cycle();
        let rows: Vec<_> = rows.iter().map(String::as_str).zip(authorities).collect();
        let expected = (
            "21e251a93c5efed1cb06752d9999fe69cd078eb4c564b4580bd2c91f783c51cd".to_owned(),
            "ebd611f70da952f37db4f813ebede096871ee33e0298d22d12add5b77292b1d1".to_owned(),
        );
        assert_eq!(digest(&json!({"timeZone": "UTC"}), &json!({}), &rows), expected);

        let row = concat!(
            r#"{"2":2,"10":10,"zero":0,"large":1e+21,"small":1e-7,"sum":0.30000000000000004,"list":[null,null],"#,
            r#""cut":"a\ud83d","É":1,"e":2,"nested":{"b":[],"a":{}}}"#,
        );
        let support = json!({"timeZone": "UTC", "large": 1e21, "zero": 0});
        let context = json!({"line": "\u{2028}\u{1}\""});
        let expected = (
            "1cc93d736e1b2d306e00624b68e596a02d99e23b87e6597006a7c849c5f4635a".to_owned(),
            "f9bdb176173b0d14ec91fe79d9e2495128bb0eb13bc2ad0bf2c98ea95462b2fa".to_owned(),
        );
        assert_eq!(digest(&support, &context, &[(row, "local-observed")]), expected);
    }

    #[test]
    fn when_a_report_was_made_does_not_count() {
        let report = |at: &str| json!({"generatedAt": at, "machineFreshness": {"observedAt": at, "omittedMachines": 0}, "omittedRows": 0});
        let context = json!({});
        let first = digest(&report("2026-07-01T10:00:00.000Z"), &context, &[]);
        assert_eq!(digest(&report("2026-07-02T10:00:00.000Z"), &context, &[]), first);

        // What only this machine knows changes the private one alone.
        let other = digest(&report("2026-07-01T10:00:00.000Z"), &json!({"machine": 1}), &[]);
        assert_eq!(other.0, first.0);
        assert_ne!(other.1, first.1);
    }
}
