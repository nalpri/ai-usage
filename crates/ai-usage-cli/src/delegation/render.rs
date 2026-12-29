//! What an operator sees. JSON carries the full views, including in a list.
use crate::fields::{count, items, joined, text as s};
use serde_json::Value;

pub(super) fn text(value: &Value) -> String {
    if value.get("jobs").is_some() {
        return list(value);
    }
    if value.get("routes").is_some() {
        return qualification(value);
    }
    if value.get("status").is_some() {
        return job(value);
    }
    if let Some(job) = value.get("job") {
        if job.is_null() {
            return refusal(&value["refusal"], "Refused");
        }
        let id = s(&job["jobId"]);
        let reused = if job["reused"] == true {
            " (reused: an earlier submission carried this key)"
        } else {
            ""
        };
        return format!(
            "Job {id} · {}{reused}\nFollow it with: ai-usage delegation status {id}",
            s(&job["state"])
        );
    }
    let state = value["state"]
        .as_str()
        .map_or_else(String::new, |state| format!(" (state {state})"));
    format!("Cancel {}: {}{state}", s(&value["jobId"]), s(&value["result"]))
}

fn refusal(value: &Value, label: &str) -> String {
    format!("{label}: {} — {}", s(&value["reason"]), s(&value["message"]))
}

fn route(view: &Value) -> String {
    let route = &view["route"];
    if route.is_null() {
        return if view["state"] == "abstained" {
            "none (abstained)"
        } else {
            "none"
        }
        .into();
    }
    let context = route["context"].as_str().map_or_else(String::new, |c| format!(", {c}"));
    format!(
        "{} ({} {} → {}{context})",
        s(&route["routeId"]),
        route["harness"].as_str().unwrap_or("harness unknown"),
        route["modelRequested"].as_str().unwrap_or("model unknown"),
        s(&route["modelResolved"])
    )
}

fn list(page: &Value) -> String {
    let jobs = items(&page["jobs"]);
    let more = if page["truncated"] == true {
        ", more not shown"
    } else {
        ""
    };
    let missing = match count(&page["skipped"]) {
        0 => String::new(),
        1 => ", 1 stored row not readable".into(),
        n => format!(", {n} stored rows not readable"),
    };
    let mut lines = vec![format!("Delegation jobs ({}{more}{missing})", jobs.len())];
    if jobs.is_empty() {
        lines.push("  none".into());
    }
    for view in jobs {
        let status = &view["status"];
        lines.push(format!(
            "{}  {:9}  {}  {}  executed={} verified={} accepted={}",
            s(&view["jobId"]),
            s(&view["state"]),
            s(&view["requestedAt"]),
            route(view),
            s(&status["executed"]),
            s(&status["verified"]),
            s(&status["accepted"])
        ));
    }
    lines.join("\n")
}

fn commits(scope: &Value) -> String {
    let n = count(&scope["commitCount"]);
    format!("{n} commit{}", if n == 1 { "" } else { "s" })
}

fn frozen(scope: &Value) -> String {
    if scope.is_null() {
        return "none recorded".into();
    }
    let (head, base, name, n) = (
        s(&scope["headSha"]),
        s(&scope["baseSha"]),
        s(&scope["headRef"]),
        commits(scope),
    );
    if scope["kind"] == "commit" {
        let against = if scope["base"] == "empty-tree" {
            "the empty tree"
        } else {
            "its first parent"
        };
        format!("commit {head} ({name}) against {against} {base} · {n}")
    } else {
        format!(
            "range {base}..{head} ({}..{name}) · {n}",
            scope["baseRef"].as_str().unwrap_or("base")
        )
    }
}

fn result(value: &Value) -> String {
    if value.is_null() {
        return "none yet".into();
    }
    let kind = s(&value["kind"]);
    if let Some(summary) = value["summary"].as_str() {
        let n = items(&value["findings"]).len();
        return format!("{kind} — {summary} ({n} finding{})", if n == 1 { "" } else { "s" });
    }
    value["excerpt"]
        .as_str()
        .map_or_else(|| kind.into(), |excerpt| format!("{kind} — {excerpt}"))
}

fn job(view: &Value) -> String {
    let heartbeat = if view["live"] == true {
        let age = view["heartbeatAgeSeconds"]
            .as_f64()
            .map_or_else(|| "—".into(), |age| age.to_string());
        format!(" (heartbeat {age} s ago)")
    } else {
        String::new()
    };
    let request = &view["request"];
    let scope = &request["scope"];
    let asked = if scope["kind"] == "commit" {
        format!("commit {}", s(&scope["commit"]))
    } else {
        format!("range {}..{}", s(&scope["base"]), s(&scope["head"]))
    };
    let mut lines = vec![
        format!("Job {} · {}{heartbeat}", s(&view["jobId"]), s(&view["state"])),
        format!(
            "Requested {} · started {} · ended {}",
            s(&view["requestedAt"]),
            s(&view["startedAt"]),
            s(&view["endedAt"])
        ),
        format!(
            "Request: {} · {} · {} · {asked}",
            s(&request["action"]),
            s(&request["taskCategory"]),
            s(&request["checkoutPath"])
        ),
        format!("Scope frozen: {}", frozen(&view["frozenScope"])),
        format!("Route: {}", route(view)),
    ];
    if let Some(session) = view["nativeSessionId"].as_str() {
        lines.push(format!("Worker session: {session}"));
    }
    let status = &view["status"];
    lines.extend([
        format!("Executed: {}", s(&status["executed"])),
        format!("Verified: {}", s(&status["verified"])),
        format!("Accepted: {}", s(&status["accepted"])),
        format!("Result: {}", result(&view["result"])),
    ]);
    if !view["refusal"].is_null() {
        lines.push(refusal(&view["refusal"], "Refusal"));
    }
    if let Some(reason) = view["failure"].as_str() {
        lines.push(format!("Failure: {reason}"));
    }
    if let Some(at) = view["cancelRequestedAt"].as_str() {
        lines.push(format!("Cancel requested {at}"));
    }
    lines.extend(items(&view["notes"]).iter().map(|note| format!("  · {}", s(note))));
    lines.join("\n")
}

fn routes(lines: &mut Vec<String>, routes: &[&Value]) {
    if routes.is_empty() {
        lines.push("  none".into());
    }
    for r in routes {
        let effort = r["effort"].as_str().map_or_else(String::new, |e| format!(" {e}"));
        let hint = if r["orderHint"].is_null() {
            String::new()
        } else {
            format!(" · tie-break {}", count(&r["orderHint"]))
        };
        lines.push(format!(
            "  - {}  {}/{}{effort} · {} · pool {}{hint}",
            s(&r["routeId"]),
            s(&r["harness"]),
            r["model"].as_str().unwrap_or("model unknown"),
            r["context"].as_str().unwrap_or("context undeclared"),
            s(&r["poolId"])
        ));
        for (key, sign) in [("advantages", "+"), ("limits", "-")] {
            lines.extend(items(&r[key]).iter().map(|item| format!("      {sign} {}", s(item))));
        }
        if r["admissible"] == false {
            let why = items(&r["exclusions"])
                .iter()
                .chain(items(&r["missing"]))
                .map(s)
                .collect::<Vec<_>>()
                .join("; ");
            lines.push(format!("      excluded ({}): {why}", joined(&r["blockers"])));
        }
    }
}

fn qualification(q: &Value) -> String {
    let versions = &q["versions"];
    let checkout = &q["checkout"];
    let scope = &q["scope"];
    let mut lines = vec![
        format!(
            "Qualification {} ({}) · {}",
            s(&q["qualificationId"]),
            s(&q["purpose"]),
            s(&q["outcome"])
        ),
        format!(
            "Valid until {} · policy {} · catalog {}",
            s(&q["validUntil"]),
            s(&versions["policyRevision"]),
            s(&versions["catalogRevision"])
        ),
        if checkout.is_null() {
            "Checkout: not resolved".into()
        } else {
            format!(
                "Checkout: {} (admitted by {})",
                s(&checkout["path"]),
                checkout["admittedBy"].as_str().unwrap_or("no review target")
            )
        },
        if scope.is_null() {
            "Scope: not frozen".into()
        } else {
            format!(
                "Scope: {} {:.12}..{:.12} ({})",
                s(&scope["kind"]),
                s(&scope["baseSha"]),
                s(&scope["headSha"]),
                commits(scope)
            )
        },
    ];
    if !q["refusal"].is_null() {
        lines.push(refusal(&q["refusal"], "Refusal"));
    }
    let (allowed, excluded): (Vec<_>, Vec<_>) = items(&q["routes"]).iter().partition(|r| r["admissible"] == true);
    lines.push(format!(
        "Admissible routes ({}) — choose by judgment of the task; the tie-break is not a judgment:",
        allowed.len()
    ));
    routes(&mut lines, &allowed);
    let more = match count(&q["omittedRoutes"]) {
        0 => String::new(),
        n => format!(", {n} more not shown"),
    };
    lines.push(format!("Excluded routes ({}{more}):", excluded.len()));
    routes(&mut lines, &excluded);
    let rules = items(&q["appliedRules"]);
    if !rules.is_empty() {
        lines.push("Rules applied:".into());
        for rule in rules {
            let assumed = if rule["applies"] == "assumed" { ", assumed" } else { "" };
            lines.push(format!(
                "  - {} ({}{assumed}): {}",
                s(&rule["id"]),
                s(&rule["effect"]),
                s(&rule["reason"])
            ));
        }
    }
    let assumptions = items(&q["assumptions"]);
    if !assumptions.is_empty() {
        lines.push("Assumptions:".into());
        lines.extend(assumptions.iter().map(|a| format!("  - {}", s(a))));
    }
    lines.join("\n")
}
