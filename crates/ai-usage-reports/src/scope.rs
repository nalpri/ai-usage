//! What a question about a report looks at: the Sessions of one revision that a filter keeps, in the one form that
//! fingerprints are made of.

use ai_usage_domain::text::{trimmed, utf16_order};
use ai_usage_domain::usage_row::SessionOrigin;
use ai_usage_store::session_filter::{LocalTimeCell, SessionFilter};
use ai_usage_store::{StoreError, StoreErrorReason};
use serde_json::{Map, Value, json};

/// Why a question about a revision has no answer.
#[derive(Debug, thiserror::Error)]
pub enum ReadError {
    #[error(transparent)]
    Store(#[from] StoreError),
    #[error("Session query cursor does not match the requested revision and query")]
    Cursor,
    /// The rows of the store do not answer what was asked.
    #[error("{0}")]
    Answer(&'static str),
}

impl ReadError {
    /// Whether the revision is not kept any more, or never was. The current one has the answer.
    pub fn is_of_gone_revision(&self) -> bool {
        matches!(self, Self::Store(error) if matches!(
            error.reason(),
            StoreErrorReason::RevisionExpired | StoreErrorReason::RevisionUnavailable
        ))
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ReportScope {
    revision: String,
    filter: SessionFilter,
}

impl ReportScope {
    /// The values of the filter may be in any order, repeated and with spaces around them.
    pub fn new(revision: String, filter: SessionFilter) -> Self {
        Self {
            revision,
            filter: normalized(filter),
        }
    }

    pub fn revision(&self) -> &str {
        &self.revision
    }

    pub const fn filter(&self) -> &SessionFilter {
        &self.filter
    }

    /// Everything of the filter but its period.
    pub(crate) fn filters(&self) -> Value {
        let filter = &self.filter;
        let mut fields = Map::new();
        for (name, values) in [
            ("campaign", &filter.campaign_keys),
            ("provider", &filter.providers),
            ("model", &filter.model_keys),
            ("project", &filter.project_keys),
        ] {
            match values.as_slice() {
                [] => {}
                [value] => {
                    fields.insert(name.to_owned(), json!(value));
                }
                values => {
                    fields.insert(name.to_owned(), json!(values));
                }
            }
        }
        let mut filters = Map::new();
        filters.insert("fields".to_owned(), Value::Object(fields));
        filters.insert("harness".to_owned(), json!(filter.harnesses));
        if let Some(LocalTimeCell { hour, weekday }) = filter.local_time {
            filters.insert("localTimeCell".to_owned(), json!({ "hour": hour, "weekday": weekday }));
        }
        filters.insert("machine".to_owned(), json!(filter.machine_ids));
        let origins: Vec<&str> = filter.origins.iter().map(|origin| origin_name(*origin)).collect();
        filters.insert("origin".to_owned(), json!(origins));
        filters.insert("query".to_owned(), json!(filter.text));
        Value::Object(filters)
    }

    pub(crate) fn range(&self) -> Value {
        json!({ "from": self.filter.from, "to": self.filter.to })
    }

    /// The scope as the fingerprint of a question about the report holds it. The order of the members counts.
    pub(crate) fn identity(&self) -> Value {
        json!({ "filters": self.filters(), "range": self.range(), "revision": self.revision })
    }
}

/// The filter in the one form that everything that asks for the same has.
pub(crate) fn normalized(mut filter: SessionFilter) -> SessionFilter {
    for values in [
        &mut filter.campaign_keys,
        &mut filter.harnesses,
        &mut filter.machine_ids,
        &mut filter.model_keys,
        &mut filter.project_keys,
        &mut filter.providers,
    ] {
        normalize(values);
    }
    filter.origins.sort_by_key(|origin| origin_name(*origin));
    filter.origins.dedup();
    filter.text = trimmed(&filter.text).to_lowercase();
    filter
}

/// Without the spaces around them, each once, in the order that JavaScript compares texts in.
fn normalize(values: &mut Vec<String>) {
    for value in values.iter_mut() {
        *value = trimmed(value).to_owned();
    }
    values.sort_by(|left, right| utf16_order(left, right));
    values.dedup();
}

const fn origin_name(origin: SessionOrigin) -> &'static str {
    match origin {
        SessionOrigin::Human => "human",
        SessionOrigin::Subagent => "subagent",
        SessionOrigin::Classifier => "classifier",
    }
}
