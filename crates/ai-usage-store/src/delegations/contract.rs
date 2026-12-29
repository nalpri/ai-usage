//! Stored jobs keep refused requests readable, even for an action this version cannot run.
//! Executed facts, selections and reviews have closed shapes.

use crate::reviews::contract::{
    count, exact, harness, instant, integer, line, lines, list, normalize, nullable, one, only, patch, releasable,
    revision, uuid,
};
use ai_usage_domain::text::trimmed;
use serde_json::{Value, json};

const STATES: &[&str] = &[
    "requested",
    "starting",
    "running",
    "failed",
    "finished",
    "cancelled",
    "abstained",
    "refused",
    "lost",
];
const REFUSALS: &[&str] = &[
    "invalid-request",
    "action-unsupported",
    "scope-unsupported",
    "scope-unavailable",
    "scope-changed",
    "checkout-unavailable",
    "checkout-not-admitted",
    "no-admissible-route",
    "route-not-admissible",
    "qualification-unknown",
    "qualification-expired",
    "qualification-mismatch",
    "policy-changed",
    "identity-changed",
    "target-reserved",
    "pool-busy",
    "attempts-exhausted",
    "idempotency-conflict",
    "executor-unavailable",
    "recursive-delegation",
    "engine-stopping",
];

fn positive(v: &Value) -> bool {
    integer(v) && v.as_f64() > Some(0.0)
}

fn path(v: &Value) -> bool {
    line(v, 4096) && v.as_str().is_some_and(|s| s.starts_with('/'))
}

fn text(v: &Value) -> bool {
    line(v, 256)
}

fn id(v: &Value) -> bool {
    line(v, 512)
}

fn prose(v: &Value, max: usize) -> bool {
    lines(v, max) && v.as_str().is_some_and(|s| !trimmed(s).is_empty())
}

fn entries(v: &Value, length: usize, units: usize) -> bool {
    list(v, length, |s| line(s, units))
}

fn optional(v: &Value, key: &str, test: impl FnOnce(&Value) -> bool) -> bool {
    v.get(key).is_none_or(test)
}

fn request(v: &mut Value) -> bool {
    if v["schemaVersion"].as_f64() != Some(1.0)
        || !text(&v["action"])
        || !text(&v["taskCategory"])
        || !path(&v["checkout"]["path"])
        || !entries(&v["constraints"], 12, 500)
        || !entries(&v["criteria"], 12, 500)
        || !prose(&v["objective"], 2000)
        || !optional(v, "retryOf", id)
    {
        return false;
    }
    let s = &v["scope"];
    let scope = match s["kind"].as_str() {
        Some("commit") if text(&s["commit"]) => json!({"kind":"commit","commit":s["commit"]}),
        Some("range") if text(&s["base"]) && text(&s["head"]) => {
            json!({"kind":"range","base":s["base"],"head":s["head"]})
        }
        Some("commit" | "range") => return false,
        _ if text(&s["kind"]) => json!({"kind":s["kind"]}),
        _ => return false,
    };
    let mut result = json!({"action":v["action"],"checkout":{"path":v["checkout"]["path"]},"constraints":v["constraints"],"criteria":v["criteria"],
        "objective":v["objective"],"schemaVersion":1,"scope":scope,"taskCategory":v["taskCategory"]});
    if let Some(client) = v.get("client") {
        if !client.is_object() {
            return false;
        }
        result["client"] = json!({});
        for (name, n) in [("correlationId", 128), ("name", 64), ("sessionRef", 256)] {
            if let Some(value) = client.get(name) {
                if !line(value, n) {
                    return false;
                }
                result["client"][name] = value.clone();
            }
        }
    }
    if let Some(retry) = v.get("retryOf") {
        result["retryOf"] = retry.clone();
    }
    *v = result;
    true
}

fn selection(v: &Value) -> bool {
    if !uuid(&v["qualificationId"]) || !line(&v["selectorVersion"], 128) {
        return false;
    }
    match v["kind"].as_str() {
        Some("choice") => {
            only(
                v,
                &[
                    "kind",
                    "qualificationId",
                    "selectorVersion",
                    "routeId",
                    "confidence",
                    "rationale",
                ],
            ) && id(&v["routeId"])
                && optional(v, "confidence", |c| {
                    c.as_f64().is_some_and(|n| (0.0..=1.0).contains(&n))
                })
                && optional(v, "rationale", |r| entries(r, 4, 300))
        }
        Some("abstain") => {
            only(v, &["kind", "qualificationId", "selectorVersion", "note", "reason"])
                && one(
                    &v["reason"],
                    &[
                        "keep-with-caller",
                        "no-suitable-route",
                        "insufficient-confidence",
                        "task-unsuitable",
                    ],
                )
                && optional(v, "note", |n| line(n, 500))
        }
        _ => false,
    }
}

fn frozen(v: &Value) -> bool {
    exact(
        v,
        &[
            "base",
            "baseRef",
            "baseSha",
            "commitCount",
            "headRef",
            "headSha",
            "kind",
        ],
    ) && revision(v)
        && positive(&v["commitCount"])
        && nullable(&v["baseRef"], text)
        && text(&v["headRef"])
}

fn executed(v: &Value) -> bool {
    exact(
        v,
        &[
            "fileCount",
            "files",
            "includedBytes",
            "patchBytes",
            "patchSha256",
            "truncated",
            "workingTreeDirty",
        ],
    ) && patch(v, 256, |file| {
        exact(file, &["path", "coverage"]) && line(&file["path"], 1024)
    }) && (v["includedBytes"].as_f64() == v["patchBytes"].as_f64() || v["truncated"] == true)
}

fn guarantee(v: &Value) -> bool {
    exact(v, &["cliVersion", "controls", "effort", "harness", "limits", "model"])
        && text(&v["cliVersion"])
        && harness(&v["harness"])
        && nullable(&v["effort"], text)
        && nullable(&v["model"], text)
        && entries(&v["controls"], 32, 300)
        && entries(&v["limits"], 32, 300)
}

fn usage(v: &Value) -> bool {
    exact(v, &["cachedInputTokens", "inputTokens", "outputTokens", "source"])
        && v["source"] == "harness-reported"
        && ["cachedInputTokens", "inputTokens", "outputTokens"]
            .iter()
            .all(|k| nullable(&v[k], count))
}

fn finding(v: &Value) -> bool {
    exact(v, &["detail", "evidence", "severity", "title"])
        && lines(&v["detail"], 2000)
        && line(&v["title"], 200)
        && one(&v["severity"], &["blocker", "major", "minor", "note"])
        && list(&v["evidence"], 8, |e| {
            exact(e, &["line", "path"]) && nullable(&e["line"], positive) && id(&e["path"])
        })
}

fn review(v: &Value) -> bool {
    exact(v, &["checks", "coverage", "findings", "limits", "summary"])
        && entries(&v["checks"], 20, 300)
        && entries(&v["limits"], 20, 300)
        && exact(&v["coverage"], &["notReviewed", "reviewed"])
        && entries(&v["coverage"]["notReviewed"], 50, 512)
        && lines(&v["coverage"]["reviewed"], 2000)
        && list(&v["findings"], 50, finding)
        && prose(&v["summary"], 4000)
}

fn result(v: &Value) -> bool {
    exact(v, &["excerpt", "kind", "review"])
        && nullable(&v["excerpt"], |s| lines(s, 4000))
        && if v["kind"] == "review" {
            review(&v["review"])
        } else {
            one(&v["kind"], &["unstructured", "error", "timeout", "cancelled"]) && v["review"].is_null()
        }
}

fn key(v: &Value) -> bool {
    v.as_str().is_some_and(|s| {
        (8..=128).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_alphanumeric() || b"._:-".contains(&b))
    })
}

pub(super) fn unreadable(v: &Value) -> Option<Value> {
    releasable(v, "jobId", STATES).then(|| {
        json!({"jobId":v["jobId"],"state":v["state"],"releasedAt":instant(&v["releasedAt"]),
        "launchMarker":id(&v["launchMarker"]).then_some(&v["launchMarker"])})
    })
}
pub(super) fn valid(v: &mut Value) -> bool {
    releasable(v, "jobId", STATES)
        && key(&v["idempotencyKey"])
        && text(&v["machineId"])
        && text(&v["action"])
        && text(&v["taskCategory"])
        && positive(&v["attemptNumber"])
        && positive(&v["traceVersion"])
        && id(&v["requestDigest"])
        && [
            "launchMarker",
            "nativeSessionId",
            "poolId",
            "qualificationId",
            "retryOf",
            "routeId",
        ]
        .iter()
        .all(|k| nullable(&v[k], id))
        && [
            "accountScope",
            "effort",
            "harnessVersion",
            "modelRequested",
            "modelResolved",
        ]
        .iter()
        .all(|k| nullable(&v[k], text))
        && nullable(&v["context"], |s| one(s, &["professional", "personal"]))
        && nullable(&v["executorHarness"], harness)
        && nullable(&v["checkoutPath"], path)
        && nullable(&v["pid"], count)
        && nullable(&v["exitCode"], integer)
        && nullable(&v["failureReason"], |s| lines(s, 2000))
        && (v["state"] == "refused") != v["refusalReason"].is_null()
        && nullable(&v["refusalReason"], |s| one(s, REFUSALS))
        && v["releasedAt"].is_null() == v["releaseEvidence"].is_null()
        && nullable(&v["releaseEvidence"], |e| {
            one(
                e,
                &["process-absent", "outcome-recorded-late", "operator-declared-ended"],
            )
        })
        && nullable(&v["qualification"], |q| {
            q["schemaVersion"].as_f64() == Some(1.0) && id(&q["qualificationId"])
        })
        && nullable(&v["selection"], selection)
        && nullable(&v["scope"], frozen)
        && nullable(&v["executedScope"], executed)
        && nullable(&v["guarantee"], guarantee)
        && nullable(&v["usage"], usage)
        && nullable(&v["result"], result)
        && request(&mut v["request"])
        && !v["requestedAt"].is_null()
        && !v["updatedAt"].is_null()
        && normalize(
            v,
            &[
                "requestedAt",
                "updatedAt",
                "startedAt",
                "endedAt",
                "releasedAt",
                "cancelRequestedAt",
            ],
        )
}

pub(super) fn evaluation(v: &mut Value) -> bool {
    let valid_verdict = match v["kind"].as_str() {
        Some("verification") => one(
            &v["verdict"],
            &["confirmed", "partially-confirmed", "refuted", "inconclusive"],
        ),
        Some("acceptance") => one(&v["verdict"], &["accepted", "rejected", "taken-over"]),
        _ => false,
    };
    valid_verdict
        && id(&v["evaluationId"])
        && id(&v["jobId"])
        && one(&v["author"], &["operator", "calling-model", "automated-check"])
        && nullable(&v["authorLabel"], text)
        && entries(&v["checks"], 12, 300)
        && nullable(&v["note"], |s| lines(s, 2000))
        && !v["recordedAt"].is_null()
        && normalize(v, &["recordedAt"])
}
