//! What a stored value of the Work view may be. Every reader of a row judges the whole row by such rules, and takes nothing
//! of one that breaks any of them.

use ai_usage_domain::desktop_session::{MAX_DETAIL, MAX_ID, MAX_LIST, MAX_PATH, MAX_REPORT, MAX_SHORT, RESOLUTIONS};
use ai_usage_domain::instant::Instant;
use ai_usage_domain::quota::instant::instant_ms_in;
use ai_usage_domain::text::trimmed;
use ai_usage_domain::work_link::is_jira_issue_key;
use jiff::Timestamp;
use jiff::tz::TimeZone;
use rusqlite::Row;
use rusqlite::types::ValueRef;
use serde_json::Value;

const MAX_COUNT: f64 = 9_007_199_254_740_991.0;
/// The instants that JavaScript knows are no further from 1970, in milliseconds.
const MAX_INSTANT: f64 = 8.64e15;

/// What a value may be. The lengths are in UTF-16 units.
pub(crate) enum Rule {
    Text(usize),
    /// A text that is not blank.
    Named(usize),
    /// The name of a person, and never an address.
    Person(usize),
    Word(&'static [&'static str]),
    /// The key of an issue of Jira.
    IssueKey,
    /// 0 or 1.
    Bit,
    Flag,
    Count,
    Positive,
    Instant,
    /// An instant as `Date.toISOString` writes it, with or without its milliseconds.
    Utc,
    /// Nothing is fine too.
    Maybe(&'static Rule),
    List(&'static Rule, usize),
    /// Members that are not named here say nothing.
    Members(&'static [(&'static str, Rule)]),
    /// How each suggestion ended, by its id.
    Resolutions,
}

pub(crate) const MAYBE_SHORT: Rule = Rule::Maybe(&Rule::Text(MAX_SHORT));
pub(crate) const MAYBE_DETAIL: Rule = Rule::Maybe(&Rule::Text(MAX_DETAIL));
pub(crate) const MAYBE_ID: Rule = Rule::Maybe(&Rule::Text(MAX_ID));
pub(crate) const MAYBE_PATH: Rule = Rule::Maybe(&Rule::Text(MAX_PATH));
pub(crate) const MAYBE_REPORT: Rule = Rule::Maybe(&Rule::Text(MAX_REPORT));
pub(crate) const MAYBE_INSTANT: Rule = Rule::Maybe(&Rule::Instant);
pub(crate) const MAYBE_UTC: Rule = Rule::Maybe(&Rule::Utc);

impl Rule {
    pub(crate) fn accepts(&self, value: &Value, zone: &TimeZone) -> bool {
        let units = |text: &str| text.encode_utf16().count();
        let is_count = |least: f64| {
            let count = value.as_f64();
            count.is_some_and(|count| count.fract() == 0.0 && (least..=MAX_COUNT).contains(&count))
        };
        match self {
            Self::Text(most) => value.as_str().is_some_and(|text| units(text) <= *most),
            Self::Named(most) => value
                .as_str()
                .is_some_and(|text| units(text) <= *most && !trimmed(text).is_empty()),
            Self::Person(most) => {
                Self::Named(*most).accepts(value, zone) && !value.as_str().is_some_and(|name| name.contains('@'))
            }
            Self::Word(words) => value.as_str().is_some_and(|text| words.contains(&text)),
            Self::IssueKey => {
                let is_key = |key: &str| units(key) <= MAX_SHORT && is_jira_issue_key(&format!("jira:default/{key}"));
                value.as_str().is_some_and(is_key)
            }
            // Only 1 says yes, and any other number says no.
            Self::Bit => value.is_number(),
            Self::Flag => value.is_boolean(),
            Self::Count => is_count(0.0),
            Self::Positive => is_count(1.0),
            Self::Instant => match value.as_str() {
                Some(text) => instant_ms_in(text, zone).is_some(),
                None => value.as_f64().is_some_and(|ms| ms.abs() <= MAX_INSTANT),
            },
            Self::Utc => value.as_str().is_some_and(is_utc),
            Self::Maybe(rule) => value.is_null() || rule.accepts(value, zone),
            Self::List(rule, most) => value
                .as_array()
                .is_some_and(|items| items.len() <= *most && items.iter().all(|item| rule.accepts(item, zone))),
            Self::Members(rules) => value.as_object().is_some_and(|members| {
                let of = |name: &str| members.get(name).unwrap_or(&Value::Null);
                rules.iter().all(|(name, rule)| rule.accepts(of(name), zone))
            }),
            Self::Resolutions => value.as_object().is_some_and(|resolved| {
                let is_resolution = |(id, resolution): (&String, &Value)| {
                    !id.is_empty()
                        && units(id) <= MAX_ID
                        && resolution
                            .as_str()
                            .is_some_and(|resolution| RESOLUTIONS.contains(&resolution))
                };
                resolved.len() <= MAX_LIST && resolved.iter().all(is_resolution)
            }),
        }
    }
}

fn is_utc(text: &str) -> bool {
    let written = text.parse().ok().map(|at: Timestamp| Instant::from(at).to_string());
    written.is_some_and(|written| {
        let is_short = || {
            text.strip_suffix('Z')
                .is_some_and(|text| written.strip_suffix(".000Z") == Some(text))
        };
        written == text || is_short()
    })
}

/// Whether each of these columns has a value that its rule accepts.
pub(crate) fn keeps(row: &Row<'_>, rules: &[(&str, Rule)], zone: &TimeZone) -> Result<bool, rusqlite::Error> {
    for (column, rule) in rules {
        if !rule.accepts(&value_of(row.get_ref(*column)?), zone) {
            return Ok(false);
        }
    }
    Ok(true)
}

/// A blob is no value of any rule.
pub(crate) fn value_of(stored: ValueRef<'_>) -> Value {
    match stored {
        ValueRef::Null => Value::Null,
        ValueRef::Integer(number) => Value::from(number),
        ValueRef::Real(number) => Value::from(number),
        ValueRef::Text(text) => Value::from(String::from_utf8_lossy(text)),
        ValueRef::Blob(_) => Value::Array(Vec::new()),
    }
}
