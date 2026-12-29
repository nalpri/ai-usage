//! What the usage store tells: the context of some work, and the delegations so far. No engine is needed for that.
//!
//! The store is opened for each call and is never made. While a client talks, the engine may make it, upgrade it or put
//! another one in its place.

#[cfg(test)]
mod tests;

use std::path::PathBuf;

use ai_usage_domain::instant::Instant;
use ai_usage_domain::json_output::stringify;
use ai_usage_domain::usage_row::exact_count;
use ai_usage_platform::clock::Clock;
use ai_usage_store::delegations::{Query, read_delegation_job, read_delegation_jobs};
use ai_usage_work::context::{self, Scope};
use ai_usage_work::delegation::view;
use ai_usage_work::issues::Here;
use jiff::tz::TimeZone;
use serde::Deserialize;
use serde_json::{Number, Value, json};

use crate::tools::{LONGEST_ANSWER, RETRIEVED_DATA, failed, succeeded};

/// Where a client does not say how many jobs it wants, as the definition of the tool tells it.
const USUAL_JOBS: usize = 20;
const LIVE: [&str; 3] = ["requested", "starting", "running"];

pub(crate) struct Store {
    pub(crate) path: PathBuf,
    pub(crate) clock: Clock,
    pub(crate) zone: TimeZone,
}

impl Store {
    /// The result of `work.context`, for arguments that its definition allows.
    pub(crate) fn work_context(&self, arguments: &Value) -> String {
        let asked = WorkContext::deserialize(arguments).ok().and_then(WorkContext::scope);
        let read = asked.map(|(scope, days)| {
            let here = Here {
                machine: None,
                zone: &self.zone,
            };
            context::read(&self.path, &scope, here, self.now(), days)
        });
        let code = match &read {
            None => "invalid-input",
            Some(read) if read["kind"] == "success" => {
                let context = &read["value"];
                let payload =
                    json!({ "contentRole": "retrieved-data", "notice": RETRIEVED_DATA, "workContext": context });
                return succeeded(&stringify(&payload), "Work context");
            }
            Some(read) => read["failure"]["code"].as_str().unwrap_or("unavailable"),
        };
        failed(&format!("Work context retrieval failed ({code})."))
    }

    /// The result of `delegation.status`.
    pub(crate) fn job(&self, id: &str) -> String {
        let (now, page) = (self.now(), read_delegation_job(&self.path, id));
        told("status", &page, || {
            let job = view::project(&page["job"], evaluations(&page), now, 0).ok()?;
            let payload = json!({ "contentRole": "retrieved-data", "job": job, "notice": RETRIEVED_DATA });
            Some(stringify(&payload))
        })
    }

    /// The result of `delegation.list`.
    pub(crate) fn jobs(&self, arguments: &Value) -> String {
        let limit = arguments["limit"].as_number().and_then(exact_count);
        let mut query = Query {
            limit: limit.map_or(Some(USUAL_JOBS), |limit| usize::try_from(limit).ok()),
            ..Query::default()
        };
        if arguments["liveOnly"] == true {
            query.states = LIVE.map(str::to_owned).into();
        }
        let (now, page) = (self.now(), read_delegation_jobs(&self.path, &query));
        told("list", &page, || {
            let summary_of = |job| view::summary_json(&view::project(job, evaluations(&page), now, 0).ok()?).ok();
            let summaries: Option<Vec<String>> = page["jobs"].as_array()?.iter().map(summary_of).collect();
            Some(newest(&summaries?, &page))
        })
    }

    fn now(&self) -> Instant {
        self.clock.now().into()
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct WorkContext {
    branches: Option<Vec<String>>,
    checkout_path: Option<String>,
    checkout_paths: Option<Vec<String>>,
    project_label: Option<String>,
    since_days: Option<Number>,
}

impl WorkContext {
    /// The one scope that is named, if there is one, and the days if they are told. Whether each of several checkouts has
    /// its branch is for the read to check.
    fn scope(self) -> Option<(Scope, Option<i64>)> {
        let days = self.since_days.as_ref().and_then(exact_count);
        let scope = match (
            self.checkout_path,
            self.checkout_paths,
            self.project_label,
            self.branches,
        ) {
            (None, None, Some(project_label), None) => Scope::ProjectLabel { project_label },
            (Some(checkout_path), None, None, None) => Scope::Checkout {
                checkout_path,
                branch: None,
            },
            (Some(checkout_path), None, None, Some(mut branches)) if branches.len() == 1 => Scope::Checkout {
                checkout_path,
                branch: branches.pop(),
            },
            (None, Some(checkout_paths), None, branches) => Scope::Checkouts {
                checkout_paths,
                branches,
            },
            _ => return None,
        };
        Some((scope, days.and_then(|days| i64::try_from(days).ok())))
    }
}

/// The result of a call that read jobs. Where there is nothing to tell, only a code says why: what an error of the store
/// says may name a path.
fn told(operation: &str, page: &Value, payload: impl FnOnce() -> Option<String>) -> String {
    let code = match page["kind"].as_str() {
        Some("ok") => match payload() {
            Some(payload) => return succeeded(&payload, "Delegation"),
            None => "unavailable",
        },
        kind => kind.unwrap_or("unavailable"),
    };
    failed(&format!("Delegation {operation} failed ({code})."))
}

fn evaluations(page: &Value) -> &[Value] {
    page["evaluations"].as_array().map_or(&[], Vec::as_slice)
}

/// The first summaries that fit into one answer, each of them whole, and how many do not.
fn newest(summaries: &[String], page: &Value) -> String {
    let payload = |jobs: &[String], omitted: usize| {
        format!(
            r#"{{"contentRole":"retrieved-data","jobs":[{}],"notice":"{RETRIEVED_DATA}","omitted":{omitted},"skipped":{},"truncated":{}}}"#,
            jobs.join(","),
            page["skipped"],
            page["truncated"],
        )
    };
    // No other number of them has more digits.
    let mut length = payload(&[], summaries.len()).len();
    let mut kept = 0;
    for summary in summaries {
        length += summary.len() + usize::from(kept > 0);
        if length > LONGEST_ANSWER {
            break;
        }
        kept += 1;
    }
    let (kept, omitted) = summaries.split_at(kept);
    payload(kept, omitted.len())
}
