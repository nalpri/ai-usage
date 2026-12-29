//! One job and the judgments about it, as the store read them. Status comes from the full history.
//! Use [`stringify`] to write the same bytes as the bound counts.
//! A lone surrogate read as U+FFFD costs three bytes here and six in JavaScript, so this view may keep more.

use ai_usage_domain::instant::Instant;
use ai_usage_domain::json_output::stringify;
use ai_usage_domain::review::JobState;
use ai_usage_domain::text::{CutText, cut};
use ai_usage_domain::text_order::{TextOrder, TextOrderError};
use ai_usage_domain::usage_row::MAX_EXACT_INTEGER;
use serde_json::{Value, json};

use super::stored::object_id;

const MAX_BYTES: i64 = 64 * 1024;
const MAX_EVALUATIONS: usize = 20;
const MAX_EXCLUDED: usize = 12;
const SUMMARY_UNITS: usize = 300;

#[derive(Debug, thiserror::Error)]
pub enum ViewError {
    #[error("reservedBytes must be a non-negative safe integer, got {0}.")]
    Reservation(i64),
    #[error(transparent)]
    Order(#[from] TextOrderError),
    #[error("Unknown delegation job state")]
    State,
    #[error("The delegation job view stays at {bytes} bytes after every reduction, over its bound of {bound}{detail}.")]
    Bound {
        job_id: String,
        bound: i64,
        bytes: usize,
        detail: String,
    },
}

/// The job and evaluations are the checked rows of `ai_usage_store::delegations`. The latter may be for a whole page.
pub fn project(job: &Value, evaluations: &[Value], now: Instant, reserved_bytes: i64) -> Result<Value, ViewError> {
    let reserved = u64::try_from(reserved_bytes).ok().filter(|n| *n <= MAX_EXACT_INTEGER);
    if reserved.is_none() {
        return Err(ViewError::Reservation(reserved_bytes));
    }
    let bound = MAX_BYTES - reserved_bytes;
    let budget = usize::try_from(bound).unwrap_or_default();
    let mut view = whole(job, evaluations, now)?;
    if fits(&view, budget) {
        return Ok(view);
    }
    for &(path, counter) in STEPS {
        let length = view.pointer(path).map_or(0, length);
        let pinned = path == ACCEPTANCES && !view["evaluations"]["acceptance"].is_null();
        let available = length.saturating_sub(usize::from(pinned));
        if available == 0 {
            continue;
        }
        let candidate = |n| drop_entries(&view, path, counter, n, pinned);
        let removed = smallest_cut(available, |n| fits(&candidate(n), budget));
        view = candidate(removed);
        if fits(&view, budget) {
            return Ok(view);
        }
    }

    // The initial cap includes notes from other jobs but excludes the generated refusal message.
    // Applying that cap can already shorten the message, even with zero units subtracted.
    let longest = evaluations
        .iter()
        .map(|e| &e["note"])
        .chain([
            &job["request"]["objective"],
            &job["failureReason"],
            &job["result"]["excerpt"],
            &job["result"]["review"]["summary"],
            &job["result"]["review"]["coverage"]["reviewed"],
            &job["selection"]["note"],
        ])
        .filter_map(Value::as_str)
        .map(|s| s.encode_utf16().count())
        .max()
        .unwrap_or_default()
        .max(1);
    let removed = smallest_cut(longest - 1, |n| fits(&clip(&view, longest - n), budget));
    let view = clip(&view, longest - removed);
    let bytes = stringify(&view).len();
    if bytes > budget {
        let detail = if reserved_bytes == 0 {
            String::new()
        } else {
            format!(" ({MAX_BYTES} bytes less {reserved_bytes} reserved)")
        };
        return Err(ViewError::Bound {
            job_id: string(&job["jobId"]).to_owned(),
            bytes,
            bound,
            detail,
        });
    }
    Ok(view)
}

fn fits(view: &Value, budget: usize) -> bool {
    stringify(view).len() <= budget
}

// Follow the reference's probes in order. The first omission can add more bytes to the notes than it saves.
fn smallest_cut(available: usize, fits: impl Fn(usize) -> bool) -> usize {
    if available == 0 || fits(0) {
        return 0;
    }
    if !fits(available) {
        return available;
    }
    let (mut low, mut high) = (0, available);
    while high - low > 1 {
        let middle = usize::midpoint(low, high);
        if fits(middle) {
            high = middle;
        } else {
            low = middle;
        }
    }
    high
}

fn string(value: &Value) -> &str {
    value.as_str().unwrap_or_default()
}

fn items(value: &Value) -> &[Value] {
    value.as_array().map_or(&[], Vec::as_slice)
}

fn length(value: &Value) -> usize {
    items(value).len()
}

fn whole(job: &Value, evaluations: &[Value], now: Instant) -> Result<Value, ViewError> {
    let state = JobState::parse(string(&job["state"])).ok_or(ViewError::State)?;
    let live = matches!(state, JobState::Requested | JobState::Starting | JobState::Running);
    let held = live || (state == JobState::Lost && job["releasedAt"].is_null());
    let executed = match state {
        JobState::Requested | JobState::Refused | JobState::Abstained => "not-run",
        JobState::Starting | JobState::Running => "running",
        JobState::Finished => "succeeded",
        JobState::Cancelled => "cancelled",
        JobState::Failed => "failed",
        JobState::Lost => "unknown",
    };
    let age = Instant::parse(string(&job["updatedAt"]))
        .filter(|_| live)
        .map(|at| (now.ms_since(at) / 1000.0).floor().max(0.0));
    let request = &job["request"];
    let result = &job["result"];
    let review = &result["review"];
    let refusal = job["refusalReason"].as_str().map(|reason| {
        let message = job["failureReason"]
            .as_str()
            .map_or_else(|| format!("refused: {reason}"), str::to_owned);
        json!({"message":message,"reason":reason})
    });
    let route = (!job["routeId"].is_null()).then(|| {
        json!({
            "accountScope":job["accountScope"], "context":job["context"], "effort":job["effort"],
            "harness":job["executorHarness"], "harnessVersion":job["harnessVersion"],
            "modelRequested":job["modelRequested"], "modelResolved":job["modelResolved"].as_str().unwrap_or("unknown"),
            "poolId":job["poolId"], "routeId":job["routeId"]
        })
    });
    let result = (!result.is_null()).then(|| {
        json!({
            "checks":items(&review["checks"]), "coverage":review["coverage"], "excerpt":result["excerpt"],
            "findings":items(&review["findings"]), "kind":result["kind"], "limits":items(&review["limits"]),
            "summary":review["summary"]
        })
    });
    let mut counts = Value::Object(LABELS.iter().map(|(key, _)| ((*key).to_owned(), json!(0))).collect());
    let judgments = listed(job, evaluations, &mut counts)?;
    let status = json!({
        "accepted":judgments["acceptance"]["verdict"].as_str().unwrap_or("pending"),
        "executed":executed,
        "verified":judgments["verifications"][0]["verdict"].as_str().unwrap_or("not-verified")
    });
    let mut view = json!({
        "attemptNumber":job["attemptNumber"], "cancelRequestedAt":job["cancelRequestedAt"], "endedAt":job["endedAt"],
        "evaluations":judgments, "executedScope":job["executedScope"],
        "failure":refusal.is_none().then_some(&job["failureReason"]), "frozenScope":job["scope"],
        "guarantee":job["guarantee"], "heartbeatAgeSeconds":age, "jobId":job["jobId"], "live":live,
        "machineId":job["machineId"], "nativeSessionId":job["nativeSessionId"], "notes":notes(job, held),
        "qualification":qualification(&job["qualification"]), "refusal":refusal,
        "request":{
            "action":request["action"], "checkoutPath":request["checkout"]["path"],
            "constraints":request["constraints"], "criteria":request["criteria"], "objective":request["objective"],
            "scope":request["scope"], "taskCategory":request["taskCategory"]
        },
        "requestedAt":job["requestedAt"],
        "reservation":{"evidence":job["releaseEvidence"], "held":held, "releasedAt":job["releasedAt"]},
        "result":result, "retryOf":job["retryOf"], "route":route, "selection":job["selection"],
        "startedAt":job["startedAt"], "state":state, "status":status, "truncation":counts,
        "updatedAt":job["updatedAt"], "usage":job["usage"]
    });
    // The store checks nested facts but leaves the keys in the order they were written.
    view.sort_all_objects();
    omissions(&mut view);
    Ok(view)
}

fn listed(job: &Value, evaluations: &[Value], counts: &mut Value) -> Result<Value, ViewError> {
    let order = TextOrder::new()?;
    let mut ordered: Vec<_> = evaluations.iter().filter(|e| e["jobId"] == job["jobId"]).collect();
    ordered.sort_by(|a, b| {
        let compare = |key: &str| order.compare(string(&b[key]), string(&a[key]));
        compare("recordedAt").then_with(|| compare("evaluationId"))
    });
    let mut automated = Vec::new();
    let mut verifications = Vec::new();
    let mut acceptances = Vec::new();
    for evaluation in ordered {
        if evaluation["author"] == "automated-check" {
            automated.push(evaluation);
        } else if evaluation["kind"] == "verification" {
            verifications.push(evaluation);
        } else {
            acceptances.push(evaluation);
        }
    }
    let total = verifications.len() + acceptances.len();
    let operator = acceptances.iter().position(|e| e["author"] == "operator");
    if let Some(position) = operator.filter(|p| *p >= MAX_EVALUATIONS) {
        acceptances.drain(MAX_EVALUATIONS - 1..position);
    }
    acceptances.truncate(MAX_EVALUATIONS);
    verifications.truncate(MAX_EVALUATIONS);
    counts["evaluations"] = json!(total - verifications.len() - acceptances.len());
    counts["automatedChecks"] = json!(automated.len().saturating_sub(MAX_EVALUATIONS));
    automated.truncate(MAX_EVALUATIONS);
    let views = |rows: Vec<&Value>| {
        rows.into_iter()
            .map(|row| {
                json!({
                    "author": row["author"],
                    "authorLabel": row["authorLabel"],
                    "checks": row["checks"],
                    "evaluationId": row["evaluationId"],
                    "kind": row["kind"],
                    "note": row["note"],
                    "recordedAt": row["recordedAt"],
                    "verdict": row["verdict"]
                })
            })
            .collect::<Vec<_>>()
    };
    let acceptances = views(acceptances);
    Ok(json!({
        "acceptance":acceptances.iter().find(|e| e["author"] == "operator"),
        "acceptances":acceptances, "automatedChecks":views(automated), "verifications":views(verifications)
    }))
}

/// A job keeps an opaque snapshot, even when it could no longer be cited for a launch.
fn qualification(q: &Value) -> Option<Value> {
    q.as_object()?;
    let mut excluded = items(&q["routes"])
        .iter()
        .filter(|route| route["admissible"] == false && route["routeId"].is_string());
    let shown: Vec<_> = excluded
        .by_ref()
        .take(MAX_EXCLUDED)
        .map(|route| {
            let blockers: Vec<_> = items(&route["blockers"]).iter().filter_map(Value::as_str).collect();
            json!({"blockers":blockers,"routeId":route["routeId"]})
        })
        .collect();
    Some(json!({
        "admissibleRoutes":length(&q["admissibleRouteIds"]), "catalogRevision":q["versions"]["catalogRevision"].as_str(),
        "excludedRoutes":shown, "omittedExcludedRoutes":excluded.count(), "policyRevision":q["versions"]["policyRevision"].as_str(),
        "qualificationId":q["qualificationId"], "qualifiedAt":q["qualifiedAt"].as_str()
    }))
}

fn notes(job: &Value, held: bool) -> Vec<String> {
    let mut notes = vec![
        "A finished execution is not a verification: the result is the worker's statement until a verification records whether it holds.".to_owned(),
        "A verification is not an acceptance: only an acceptance records that the result was accepted, rejected or taken over.".to_owned(),
    ];
    if job["state"] == "lost" {
        let reservation = if held {
            "is held until release evidence is recorded".to_owned()
        } else {
            format!(
                "was released ({})",
                job["releaseEvidence"].as_str().unwrap_or("evidence recorded")
            )
        };
        notes.push(format!(
            "The engine lost contact with this job and nothing was relaunched; its reservation {reservation}."
        ));
    }
    if !job["routeId"].is_null() && !job["startedAt"].is_null() && job["modelResolved"].is_null() {
        notes.push("The harness did not report which model ran: the requested model is shown and the resolved model is unknown.".to_owned());
    }
    if job["executedScope"]["truncated"] == true {
        notes.push("The worker received a truncated patch; its review is partial by construction.".to_owned());
    }
    notes
}

const LABELS: &[(&str, &str)] = &[
    ("automatedChecks", "automated checks"),
    ("characters", "free-text characters"),
    ("constraints", "constraints"),
    ("criteria", "criteria"),
    ("evaluationChecks", "evaluation checks"),
    ("evaluations", "evaluations"),
    ("evidence", "evidence entries"),
    ("findings", "findings"),
    ("guaranteeControls", "guarantee controls"),
    ("guaranteeLimits", "guarantee limits"),
    ("notReviewed", "notReviewed entries"),
    ("rationale", "rationale lines"),
    ("resultChecks", "result checks"),
    ("resultLimits", "result limits"),
    ("scopeFiles", "scope files"),
];

fn omissions(view: &mut Value) {
    let omitted: Vec<_> = LABELS
        .iter()
        .filter_map(|&(key, label)| {
            let n = view["truncation"][key].as_u64()?;
            (n > 0).then(|| format!("{n} {label}"))
        })
        .collect();
    if let Some(notes) = view["notes"].as_array_mut() {
        if notes
            .last()
            .is_some_and(|note| string(note).starts_with("This view omitted "))
        {
            notes.pop();
        }
        if !omitted.is_empty() {
            notes.push(json!(format!(
                "This view omitted {} to stay under its byte bound; the store keeps the whole record.",
                omitted.join(", ")
            )));
        }
    }
}

const ACCEPTANCES: &str = "/evaluations/acceptances";
const STEPS: &[(&str, &str)] = &[
    ("/executedScope/files", "scopeFiles"),
    ("/request/criteria", "criteria"),
    ("/request/constraints", "constraints"),
    ("/qualification/excludedRoutes", "omittedExcludedRoutes"),
    ("/selection/rationale", "rationale"),
    ("/evaluations/verifications", "evaluations"),
    (ACCEPTANCES, "evaluations"),
    ("/evaluations/automatedChecks", "automatedChecks"),
    ("/result/findings", "findings"),
    // The reference next counts evidence on remaining findings. Reaching here means none remain.
    ("/result/coverage/notReviewed", "notReviewed"),
    ("/result/checks", "resultChecks"),
    ("/result/limits", "resultLimits"),
    ("/guarantee/controls", "guaranteeControls"),
    ("/guarantee/limits", "guaranteeLimits"),
    // By now only the latest operator acceptance can have checks.
    ("/evaluations/acceptances/0/checks", "evaluationChecks"),
];

fn drop_entries(view: &Value, path: &str, counter: &str, n: usize, pinned: bool) -> Value {
    let mut next = view.clone();
    if let Some(list) = next.pointer_mut(path).and_then(Value::as_array_mut) {
        let keep = list.len() - n;
        if pinned {
            let operator = &view["evaluations"]["acceptance"];
            if !list.iter().take(keep).any(|e| e == operator) {
                list.truncate(keep - 1);
                list.push(operator.clone());
            }
        }
        list.truncate(keep);
    }
    if counter == "evaluationChecks" {
        next["evaluations"]["acceptance"] = next["evaluations"]["acceptances"][0].clone();
    }
    let counts = if counter == "omittedExcludedRoutes" {
        &mut next["qualification"]
    } else {
        &mut next["truncation"]
    };
    counts[counter] = json!(counts[counter].as_u64().unwrap_or_default() + n as u64);
    omissions(&mut next);
    next
}

fn clip(view: &Value, cap: usize) -> Value {
    let mut next = view.clone();
    let mut characters = 0;
    for path in [
        "/request/objective",
        "/failure",
        "/refusal/message",
        "/result/excerpt",
        "/result/summary",
        "/result/coverage/reviewed",
        "/selection/note",
        "/evaluations/acceptances/0/note",
    ] {
        if let Some(Value::String(text)) = next.pointer_mut(path) {
            // Keep both units when the cap falls inside a pair.
            let mut units = 0;
            for (end, ch) in text.char_indices() {
                if units >= cap {
                    characters += text.encode_utf16().count() - units;
                    text.truncate(end);
                    break;
                }
                units += ch.len_utf16();
            }
        }
    }
    next["evaluations"]["acceptance"] = next["evaluations"]["acceptances"][0].clone();
    next["truncation"]["characters"] = json!(characters);
    omissions(&mut next);
    next
}

/// The list keeps full frozen object ids and shortens only the revisions the caller supplied.
/// A half character at the end of a summary or failure becomes U+FFFD. Use [`summary_json`] on the wire.
pub fn summarize(view: &Value) -> Value {
    let request = &view["request"];
    let scope = &request["scope"];
    let short = |v: &Value| {
        v.as_str()
            .map(|s| if object_id(v) { s.get(..12).unwrap_or(s) } else { s })
            .map(str::to_owned)
    };
    let (base, head) = match scope["kind"].as_str() {
        Some("commit") => (None, short(&scope["commit"])),
        Some("range") => (short(&scope["base"]), short(&scope["head"])),
        _ => (None, None),
    };
    let route = &view["route"];
    let result = &view["result"];
    let finding_count = (result["kind"] == "review")
        .then(|| length(&result["findings"]) as u64 + view["truncation"]["findings"].as_u64().unwrap_or_default());
    let brief = |v: &Value| v.as_str().map(|s| cut(s, SUMMARY_UNITS).into_owned());
    json!({
        "checkoutPath":request["checkoutPath"], "endedAt":view["endedAt"], "failure":brief(&view["failure"]),
        "findingCount":finding_count, "frozenScope":view["frozenScope"], "jobId":view["jobId"], "live":view["live"],
        "refusalReason":view["refusal"]["reason"], "requestedAt":view["requestedAt"], "resultKind":result["kind"],
        "route":(!route.is_null()).then(|| json!({"context":route["context"],"harness":route["harness"],
            "modelRequested":route["modelRequested"],"modelResolved":route["modelResolved"]})),
        "scope":{"base":base,"head":head,"kind":scope["kind"]}, "state":view["state"], "status":view["status"],
        "summary":brief(&result["summary"])
    })
}

/// JSON.stringify escapes the first unit of a pair when String.slice left it at the end of a text.
pub fn summary_json(view: &Value) -> Result<String, serde_json::Error> {
    let summary = summarize(view);
    let mut fields = Vec::new();
    if let Value::Object(members) = summary {
        for (key, value) in members {
            let original = match key.as_str() {
                "summary" => view["result"]["summary"].as_str(),
                "failure" => view["failure"].as_str(),
                _ => None,
            };
            let json = match original {
                Some(text) => CutText::new(text, SUMMARY_UNITS).json()?,
                None => stringify(&value),
            };
            fields.push(format!(r#""{key}":{json}"#));
        }
    }
    Ok(format!("{{{}}}", fields.join(",")))
}
