//! Validation of a stored review. A JSON decoding failure is distinct from a refused shape.

use ai_usage_domain::{
    executor::{ExecutorHarness, is_fingerprint},
    quota::instant::{instant_ms, instant_text},
    review::{AttemptResultKind, AttemptState},
    text::{is_longer, trimmed},
};
use serde_json::{Value, json};
use std::collections::HashSet;

pub fn object_id(s: &str) -> bool {
    matches!(s.len(), 40 | 64) && hex(s)
}

fn hex(s: &str) -> bool {
    s.bytes().all(|c| c.is_ascii_digit() || matches!(c, b'a'..=b'f'))
}
pub(crate) fn uuid(v: &Value) -> bool {
    v.as_str()
        .is_some_and(|s| s.len() == 36 && s.split('-').map(str::len).eq([8, 4, 4, 4, 12]) && s.split('-').all(hex))
}
pub(crate) fn line(v: &Value, n: usize) -> bool {
    v.as_str()
        .is_some_and(|s| !trimmed(s).is_empty() && !is_longer(s, n) && !s.chars().any(char::is_control))
}
pub(crate) fn lines(v: &Value, n: usize) -> bool {
    v.as_str()
        .is_some_and(|s| !is_longer(s, n) && s.chars().all(|c| !c.is_control() || matches!(c, '\t' | '\n' | '\r')))
}
pub(crate) fn one(v: &Value, words: &[&str]) -> bool {
    v.as_str().is_some_and(|s| words.contains(&s))
}
pub(crate) fn only(v: &Value, keys: &[&str]) -> bool {
    v.as_object()
        .is_some_and(|o| o.keys().all(|k| keys.contains(&k.as_str())))
}
pub(crate) fn exact(v: &Value, keys: &[&str]) -> bool {
    only(v, keys) && v.as_object().is_some_and(|o| o.len() == keys.len())
}
pub(crate) fn list(v: &Value, n: usize, test: impl Fn(&Value) -> bool) -> bool {
    v.as_array().is_some_and(|a| a.len() <= n && a.iter().all(test))
}
pub(crate) fn integer(v: &Value) -> bool {
    v.as_f64()
        .is_some_and(|n| n.fract() == 0.0 && n.abs() <= 9_007_199_254_740_991.0)
}
pub(crate) fn count(v: &Value) -> bool {
    integer(v) && v.as_f64() >= Some(0.0)
}
pub(crate) fn nullable(v: &Value, test: impl FnOnce(&Value) -> bool) -> bool {
    v.is_null() || test(v)
}
pub(crate) fn harness(v: &Value) -> bool {
    v.as_str().and_then(ExecutorHarness::parse).is_some()
}
pub(crate) fn instant(v: &Value) -> Option<String> {
    instant_text(instant_ms(v.as_str()?)?)
}
pub(crate) fn normalize(v: &mut Value, fields: &[&str]) -> bool {
    for name in fields {
        if !v[name].is_null() {
            let Some(s) = instant(&v[name]) else { return false };
            v[name] = Value::String(s);
        }
    }
    true
}
pub(crate) fn revision(v: &Value) -> bool {
    let (Some(base), Some(head)) = (v["baseSha"].as_str(), v["headSha"].as_str()) else {
        return false;
    };
    object_id(base)
        && object_id(head)
        && base.len() == head.len()
        && match v["kind"].as_str() {
            Some("range") => v["base"] == "range-base",
            Some("commit") => one(&v["base"], &["first-parent", "empty-tree"]),
            _ => false,
        }
}
pub(crate) fn patch(v: &Value, max_files: usize, file: impl Fn(&Value) -> bool) -> bool {
    let Some(files) = v["files"].as_array() else {
        return false;
    };
    files.len() <= max_files
        && files
            .iter()
            .all(|f| one(&f["coverage"], &["binary", "complete", "omitted", "partial"]) && file(f))
        && ["fileCount", "includedBytes", "patchBytes"]
            .iter()
            .all(|k| count(&v[k]))
        && v["fileCount"].as_f64() >= u32::try_from(files.len()).ok().map(f64::from)
        && v["includedBytes"].as_f64() <= v["patchBytes"].as_f64()
        && v["truncated"].is_boolean()
        && v["workingTreeDirty"].is_boolean()
        && v["patchSha256"].as_str().is_some_and(|s| s.len() == 64 && hex(s))
}

fn fingerprint(v: &Value) -> bool {
    v.as_str().is_some_and(is_fingerprint)
}

/// A declaration that can no longer be read leaves the pool unknown.
pub(super) fn declaration(mut d: Value, machine: &str) -> Option<Value> {
    if !only(
        &d,
        &[
            "accountFingerprint",
            "accountScope",
            "alternateModels",
            "authorization",
            "capabilities",
            "declaredAt",
            "effort",
            "harness",
            "machineId",
            "model",
            "quality",
            "subscription",
            "targets",
        ],
    ) || !harness(&d["harness"])
        || !line(&d["accountScope"], 256)
        || d.get("machineId").is_some_and(|m| !line(m, 256))
        || !one(&d["authorization"], &["allowed", "forbidden"])
        || !one(&d["subscription"], &["verified", "api"])
        || d["quality"] != "review-capable"
        || !nullable(&d["model"], |v| line(v, 256))
        || !nullable(&d["effort"], |v| line(v, 256))
        || d.get("accountFingerprint").is_some_and(|f| !fingerprint(f))
        || !list(&d["targets"], 32, |t| match t["kind"].as_str() {
            Some("any-local-session") => exact(t, &["kind"]),
            Some("project") => exact(t, &["kind", "projectLabel"]) && line(&t["projectLabel"], 256),
            _ => false,
        })
        || d["targets"].as_array()?.is_empty()
    {
        return None;
    }
    let capabilities = d["capabilities"].as_array()?;
    if capabilities.iter().any(|c| c != "read-only-review") {
        return None;
    }
    if !capabilities.is_empty() {
        d["capabilities"] = json!(["read-only-review"]);
    }
    if let Some(alternates) = d.get("alternateModels") {
        if !list(alternates, 8, |a| line(a, 256)) {
            return None;
        }
        if alternates.as_array()?.is_empty() {
            d.as_object_mut()?.remove("alternateModels");
        } else {
            let model = d["model"].as_str()?;
            let mut seen = HashSet::from([trimmed(model).to_lowercase()]);
            for alternate in alternates.as_array()? {
                if !seen.insert(trimmed(alternate.as_str()?).to_lowercase()) {
                    return None;
                }
            }
        }
    }
    let at = d["declaredAt"].as_str()?;
    if at.as_bytes().get(10) != Some(&b'T') || at.len() < 16 {
        return None;
    }
    d["declaredAt"] = Value::String(instant(&d["declaredAt"])?);
    let fields = d.as_object_mut()?;
    fields.entry("machineId").or_insert_with(|| json!(machine));
    fields.entry("model").or_insert(Value::Null);
    fields.entry("effort").or_insert(Value::Null);
    Some(d)
}

fn scope_path(v: &Value) -> bool {
    v.as_str()
        .is_some_and(|s| !s.is_empty() && !is_longer(s, 1024) && !s.chars().any(char::is_control))
}

fn file(f: &Value) -> bool {
    exact(
        f,
        &["additions", "coverage", "deletions", "path", "previousPath", "status"],
    ) && count(&f["additions"])
        && count(&f["deletions"])
        && scope_path(&f["path"])
        && nullable(&f["previousPath"], scope_path)
        && if f["previousPath"].is_null() {
            one(&f["status"], &["added", "deleted", "modified"])
        } else {
            one(&f["status"], &["renamed", "copied"])
        }
}

fn scope(v: &Value) -> bool {
    if !exact(
        v,
        &[
            "base",
            "baseSha",
            "fileCount",
            "files",
            "headSha",
            "includedBytes",
            "includedLines",
            "kind",
            "parentCount",
            "patchBytes",
            "patchLines",
            "patchSha256",
            "repositoryPrefix",
            "subject",
            "truncated",
            "workingTreeDirty",
        ],
    ) || !revision(v)
        || !patch(v, 64, file)
        || !nullable(&v["subject"], |s| line(s, 256))
        || !["includedLines", "parentCount", "patchLines"]
            .iter()
            .all(|k| count(&v[k]))
    {
        return false;
    }
    let prefix = &v["repositoryPrefix"];
    if prefix != ""
        && !(line(prefix, 4096)
            && prefix
                .as_str()
                .and_then(|s| s.strip_suffix('/'))
                .is_some_and(|s| s.split('/').all(|p| !matches!(p, "" | "." | ".."))))
    {
        return false;
    }
    let included = v["includedLines"].as_f64();
    let total = v["patchLines"].as_f64();
    let truncated = included < total || v["includedBytes"].as_f64() < v["patchBytes"].as_f64();
    included <= total
        && v["truncated"] == truncated
        && match v["base"].as_str() {
            Some("empty-tree") => {
                v["parentCount"].as_f64() == Some(0.0)
                    && one(
                        &v["baseSha"],
                        &[
                            "4b825dc642cb6eb9a060e54bf8d69288fbee4904",
                            "6ef19b41225c5369f1c104d45d8d85efa9b057b53b14b4b9b939dd74decc5321",
                        ],
                    )
            }
            Some("first-parent") => v["parentCount"].as_f64() > Some(0.0),
            _ => true,
        }
}

fn distinct(v: &Value, words: &[&str]) -> bool {
    list(v, words.len(), |s| one(s, words))
        && v.as_array()
            .is_some_and(|a| a.iter().collect::<HashSet<_>>().len() == a.len())
}

fn guarantee(g: &Value) -> bool {
    if !line(&g["cliVersion"], 256) || !nullable(&g["effort"], |s| line(s, 256)) {
        return false;
    }
    if g["kind"] == "codex-app-server" {
        return exact(
            g,
            &[
                "accountFingerprint",
                "approvalPolicy",
                "cliVersion",
                "effort",
                "externalTools",
                "kind",
                "managedPolicy",
                "model",
                "networkAccess",
                "sandbox",
            ],
        ) && fingerprint(&g["accountFingerprint"])
            && g["approvalPolicy"] == "never"
            && g["externalTools"] == "disabled"
            && g["managedPolicy"] == "inherited"
            && line(&g["model"], 256)
            && g["networkAccess"] == false
            && g["sandbox"] == "read-only";
    }
    exact(
        g,
        &[
            "cliVersion",
            "effort",
            "managedSettings",
            "model",
            "safeMode",
            "settingSources",
            "tools",
        ],
    ) && one(&g["managedSettings"], &["absent", "present"])
        && nullable(&g["model"], |s| line(s, 256))
        && g["safeMode"].is_boolean()
        && distinct(&g["settingSources"], &["user", "project", "local"])
        && distinct(&g["tools"], &["Read", "Grep", "Glob"])
        && g["tools"].get(0).is_some()
}

pub(crate) fn word<T: ai_usage_domain::vocabulary::Vocabulary>(v: &Value) -> bool {
    v.as_str().and_then(T::from_text).is_some()
}

pub(crate) fn releasable<T: ai_usage_domain::vocabulary::Vocabulary>(v: &Value, id: &str) -> bool {
    line(&v[id], 512)
        && word::<T>(&v["state"])
        && (v["releasedAt"].is_null() || (v["state"] == "lost" && instant(&v["releasedAt"]).is_some()))
}

pub(super) fn unreadable(v: &Value) -> Option<Value> {
    if !releasable::<AttemptState>(v, "attemptId") {
        return None;
    }
    let known = harness(&v["executorHarness"]);
    Some(
        json!({"attemptId":v["attemptId"],"state":v["state"],"endedAt":instant(&v["endedAt"]),
        "executorHarness":known.then_some(&v["executorHarness"]),"releasedAt":instant(&v["releasedAt"]),
        "launchSessionId":(known&&uuid(&v["launchSessionId"])).then_some(&v["launchSessionId"])}),
    )
}

fn target(t: &mut Value) -> bool {
    if !line(&t["sourceSessionId"], 512)
        || !line(&t["harness"], 256)
        || !nullable(&t["desktopSessionId"], |s| line(s, 512))
        || !["projectLabel", "sessionTitle"]
            .iter()
            .all(|k| nullable(&t[k], |s| lines(s, 256)))
    {
        return false;
    }
    let Some(path) = t["checkoutPath"].as_str() else {
        return t["checkoutPath"].is_null() && t["checkoutOrigin"].is_null();
    };
    if !one(
        &t["checkoutOrigin"],
        &["desktop-worktree", "desktop-cwd", "served-session"],
    ) || !line(&t["checkoutPath"], 4096)
        || !path.starts_with('/')
        || path.split('/').any(|p| matches!(p, "." | ".."))
    {
        return false;
    }
    t["checkoutPath"] = json!(format!(
        "/{}",
        path.split('/').filter(|p| !p.is_empty()).collect::<Vec<_>>().join("/")
    ));
    true
}
pub(super) fn valid(v: &mut Value) -> bool {
    releasable::<AttemptState>(v, "attemptId")
        && v["releasedAt"].is_null() == v["releaseEvidence"].is_null()
        && nullable(&v["releaseEvidence"], |e| {
            one(
                e,
                &[
                    "process-absent",
                    "outcome-recorded-late",
                    "operator-declared-ended",
                    "recorded-before-reservations",
                ],
            )
        })
        && v["action"] == "read-only-review"
        && one(&v["acceptance"], &["pending", "accepted", "rejected"])
        && line(&v["machineId"], 256)
        && line(&v["candidateId"], 512)
        && line(&v["idempotencyKey"], 512)
        && harness(&v["executorHarness"])
        && nullable(&v["launchSessionId"], uuid)
        && ["nativeSessionId", "nativeTurnId"]
            .iter()
            .all(|k| nullable(&v[k], |s| line(s, 512)))
        && ["pid", "durationMs", "numTurns"].iter().all(|k| nullable(&v[k], count))
        && nullable(&v["exitCode"], integer)
        && nullable(&v["failureReason"], |s| lines(s, 512))
        && nullable(&v["resultExcerpt"], |s| lines(s, 4000))
        && nullable(&v["resultKind"], word::<AttemptResultKind>)
        && list(&v["validations"], 32, |s| line(s, 512))
        && nullable(&v["scope"], scope)
        && nullable(&v["guarantee"], guarantee)
        && target(&mut v["target"])
        && !v["requestedAt"].is_null()
        && !v["updatedAt"].is_null()
        && normalize(
            v,
            &[
                "requestedAt",
                "updatedAt",
                "startedAt",
                "endedAt",
                "stopRequestedAt",
                "stopConfirmedAt",
                "releasedAt",
            ],
        )
}
