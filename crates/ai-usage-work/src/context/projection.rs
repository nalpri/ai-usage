//! Evidence keeps its dates and provenance. Proposal titles stay in the attention page.
use super::{Applied, Value, json};
use ai_usage_domain::text::trimmed;
use std::collections::HashMap;

const MAX_BYTES: usize = 64 * 1024;
const LISTS: [(&str, &str, usize); 7] = [
    ("sessions", "/sessions", 20),
    ("jiraIssues", "/linked/jiraIssues", 10),
    ("checkouts", "/linked/checkouts", 10),
    ("pullRequests", "/linked/pullRequests", 20),
    ("decisions", "/decisions", 20),
    ("threads", "/threads/items", 5),
    ("waits", "/waiting", 20),
];

fn kind(v: &Value) -> &str {
    v["kind"].as_str().unwrap_or_default()
}

fn list<'a>(v: &'a Value, name: &str) -> &'a [Value] {
    v[name].as_array().map_or(&[], Vec::as_slice)
}

fn decision(v: &Value) -> bool {
    matches!(
        kind(v),
        "request-answered"
            | "request-handled-elsewhere"
            | "request-archived"
            | "earlier-request-answered"
            | "earlier-request-superseded"
    )
}

fn date(f: &Value) -> &Value {
    match kind(f) {
        "codex-user-request" => &f["request"]["askedAt"],
        "codex-session-context" => &f["provenance"]["observedAt"],
        "declared-turn" => &f["declaredAt"],
        "declared-pull-request" => &f["lastActivityAt"],
        "pull-request" if !f["mergedAt"].is_null() => &f["mergedAt"],
        "pull-request" | "jira-issue" => &f["updatedAt"],
        "proposal" => &f["createdAt"],
        "side-session-note" | "turn-report" | "wrap-up" => &f["at"],
        _ => &Value::Null,
    }
}

fn reading(v: &Value, facts: &[Value]) -> Value {
    let cited = list(v, "evidence");
    let evidence: Vec<_> = cited
        .iter()
        .take(8)
        .map(|id| {
            let f = facts.iter().rev().find(|f| f["id"] == *id).unwrap_or(&Value::Null);
            json!({
                "at": date(f),
                "id": id,
                "kind": f["kind"],
                "provenance": f["provenance"],
            })
        })
        .collect();
    let count = if cited.len() == 1 {
        "One proposal".into()
    } else {
        format!("{} proposals", cited.len())
    };
    let text = match kind(v) {
        "proposal-open" => json!(format!("{count} open and unanswered (cited by id).")),
        "proposal-expired" => json!(format!("{count} expired in Claude Desktop (cited by id).")),
        "proposal-superseded" => json!(format!(
            "{count} offered before a later message from you, no longer presented as pending (cited by id)."
        )),
        _ => v["text"].clone(),
    };
    json!({
        "evidence": evidence,
        "evidenceOmitted": cited.len() - evidence.len(),
        "kind": v["kind"],
        "text": text,
        "uncertainty": v["uncertainty"],
    })
}

fn observed(f: &Value) -> &str {
    f["provenance"]["observedAt"].as_str().unwrap_or_default()
}

fn key(f: &Value) -> Option<String> {
    let at = observed(f);
    let host = trimmed(f["host"].as_str().unwrap_or_default()).to_lowercase();
    Some(
        match kind(f) {
            "declared-pull-request" => json!(["declared", host, f["repository"], f["number"]]),
            "pull-request" => json!(["github", host, f["repository"], f["number"], at]),
            "checkout-status" => json!(["checkout", f["checkoutPath"], at]),
            "jira-issue" => json!(["jira", f["key"], at]),
            _ => return None,
        }
        .to_string(),
    )
}

fn linked(roots: &[Value]) -> Value {
    let mut positions = HashMap::new();
    let mut entries: Vec<(&Value, Vec<&str>)> = vec![];
    for r in roots {
        for f in list(r, "facts") {
            let Some(k) = key(f) else { continue };
            let i = *positions.entry(k).or_insert_with(|| {
                entries.push((f, vec![]));
                entries.len() - 1
            });
            let (fact, ids) = &mut entries[i];
            if observed(f) > observed(fact) {
                *fact = f;
            }
            if let Some(id) = r["desktopSessionId"].as_str()
                && ids.len() < 5
                && !ids.contains(&id)
            {
                ids.push(id);
            }
        }
    }
    entries.sort_by(|a, b| observed(b.0).cmp(observed(a.0)));
    let (mut checkouts, mut jira, mut requests) = (vec![], vec![], vec![]);
    for (fact, ids) in entries {
        let list = match kind(fact) {
            "checkout-status" => &mut checkouts,
            "jira-issue" => &mut jira,
            _ => &mut requests,
        };
        list.push(json!({ "fact": fact, "roots": ids }));
    }
    json!({ "checkouts": checkouts, "jiraIssues": jira, "pullRequests": requests })
}

pub(super) fn project(dataset: &Value, applied: &Applied, (threads, omitted): (Value, usize)) -> Option<Value> {
    let roots = list(dataset, "roots");
    let (mut sessions, mut decisions, mut waits) = (vec![], vec![], vec![]);
    for r in roots {
        let reference = json!({
            "archived": r["archived"],
            "desktopSessionId": r["desktopSessionId"],
            "key": r["key"],
            "project": r["project"],
            "title": r["title"],
        });
        sessions.push(json!({
            "root": reference,
            "age": r["age"],
            "attention": r["attention"],
            "session": r["session"],
        }));
        let facts = list(r, "facts");
        let interpretations = list(r, "interpretations");
        if r["attention"] == "human-request" || r["attention"] == "external-wait" {
            let open: Vec<_> = interpretations.iter().filter(|v| !decision(v)).collect();
            let readings: Vec<_> = open.iter().take(4).map(|v| reading(v, facts)).collect();
            let provenance = facts
                .iter()
                .find(|f| {
                    kind(f) == "declared-turn"
                        && f["desktopSessionId"] == r["desktopSessionId"]
                        && f["declaredAt"] == r["declared"]["at"]
                })
                .map(|f| &f["provenance"]);
            waits.push(json!({
                "age": r["age"],
                "attention": r["attention"],
                "declared": r["declared"],
                "declaredProvenance": provenance,
                "readings": readings,
                "readingsOmitted": open.len() - readings.len(),
                "reconsidered": r["reconsidered"],
                "root": reference,
            }));
        }
        for v in interpretations.iter().filter(|v| decision(v)) {
            let mut item = reading(v, facts);
            item["root"] = reference.clone();
            let at = r["age"]["lastActivityAt"]
                .as_str()
                .or_else(|| r["age"]["declaredAt"].as_str())
                .unwrap_or_default();
            decisions.push((at, item));
        }
    }
    decisions.sort_by(|a, b| b.0.cmp(a.0));
    let decisions: Vec<_> = decisions.into_iter().map(|(_, d)| d).collect();
    let codex = roots.iter().filter(|r| r["key"]["harness"] == "codex").count();
    let campaigns = &dataset["coverage"]["codexSessions"];
    let read = campaigns["campaignsRead"].as_u64()?;
    let unscoped = if applied.paths.is_empty() {
        0
    } else {
        roots
            .iter()
            .filter(|r| {
                r["project"]["checkoutPath"]
                    .as_str()
                    .is_some_and(|p| !p.starts_with('/'))
            })
            .count()
    };
    let harnesses = json!({
        "claudeDesktop": { "inScope": roots.len() - codex, "reads": "declared-waits" },
        "codex": {
            "campaignsInWindow": campaigns["campaignsInWindow"],
            "campaignsRead": read,
            "cutByPage": read.saturating_sub(codex as u64),
            "inScope": codex,
            "reads": "native-requests",
        },
    });
    let coverage = json!({
        "scopeAppliedBeforeBounds": true,
        "attention": dataset["coverage"],
        "harnesses": harnesses,
        "notes": notes(read > 0),
        "roots": {
            "inScope": roots.len(),
            "read": roots.len(),
            "total": dataset["totalRoots"],
            "unscopedPaths": unscoped,
        },
    });
    let mut result = json!({
        "coverage": coverage,
        "decisions": decisions,
        "sessions": sessions,
        "generatedAt": dataset["generatedAt"],
        "linked": linked(roots),
        "schemaVersion": 2,
        "scope": applied.scope,
        "threads": threads,
        "truncated": dataset["truncated"],
        "truncation": {
            "bytes": false,
            "dataset": dataset["truncated"],
            "omitted": {
                "sessions": 0,
                "checkouts": 0,
                "decisions": 0,
                "jiraIssues": 0,
                "pullRequests": 0,
                "threads": omitted,
                "waits": 0,
            },
        },
        "waiting": waits,
    });
    bound(&mut result)?;
    Some(result)
}

fn bound(result: &mut Value) -> Option<()> {
    for (name, path, max) in LISTS {
        let items = result.pointer_mut(path)?.as_array_mut()?;
        let cut = items.len().saturating_sub(max);
        items.truncate(max);
        let omitted = &mut result["truncation"]["omitted"][name];
        let n = omitted.as_u64()? + cut as u64;
        *omitted = json!(n);
        if n > 0 {
            result["truncated"] = json!(true);
        }
    }
    let mut size = serde_json::to_vec(result).ok()?.len();
    if size <= MAX_BYTES {
        return Some(());
    }
    for (name, path, _) in LISTS {
        while size > MAX_BYTES {
            let items = result.pointer_mut(path)?.as_array_mut()?;
            let Some(item) = items.pop() else { break };
            size -= serde_json::to_vec(&item).ok()?.len() + usize::from(!items.is_empty());
            // Only a real omission permits the shorter flags. An empty answer can still be too large.
            if result["truncation"]["bytes"] == false {
                size -= 1 + usize::from(result["truncated"] == false);
                result["truncation"]["bytes"] = json!(true);
                result["truncated"] = json!(true);
            }
            let count = &mut result["truncation"]["omitted"][name];
            let n = count.as_u64()?;
            size += (n + 1).to_string().len() - n.to_string().len();
            *count = json!(n + 1);
        }
    }
    (size <= MAX_BYTES).then_some(())
}

fn notes(codex: bool) -> Value {
    let first = if codex { 7 } else { 0 };
    let notes = [
        (
            "claude-desktop-only",
            "Waits and sessions represent only Claude Desktop sessions. Claude Code sessions started \
             outside Claude Desktop, and Codex, OpenCode and Cursor sessions, are not among them.",
        ),
        (
            "threads-by-branch-evidence",
            "For a checkout scope, Work threads are listed only as candidates: the threads holding a \
             branch that Claude Code or Codex sessions recorded in the checkout, narrowed to the \
             checkout's last observed branch (or the branch the caller supplied). OpenCode and Cursor \
             record no branch. A new session or branch appears after the engine's next publication. \
             Several candidates are all listed, never chosen; a candidate is not a link, and no follow \
             state changes. A project label resolves no thread.",
        ),
        (
            "declarations-not-transcripts",
            "A declaration is what a session stated at its last turn end, as the Claude Desktop \
             registry recorded it, dated by the session. Codex contributes bounded native structured \
             input requests and exact response identities, not a general transcript or inferred turn \
             status.",
        ),
        (
            "declared-links-only",
            "Pull request, checkout and Jira facts appear only when a session of the family declared \
             the pull request, wrote the Jira key in a branch name, or worked in the checkout.",
        ),
        (
            "scope-before-budget",
            "scopeAppliedBeforeBounds names whether the store selected the explicit scope before its \
             bounded pages; a projection of a supplied dataset only covers that page. Root counts \
             describe that scoped read, not the entire corpus. Native parents are retained when a \
             child matches; previews do not enumerate every family member. Absence from a bounded page \
             is not absence from the corpus.",
        ),
        (
            "activity-window",
            "Desktop roots with nothing pending and no activity within \
             coverage.attention.window.sinceDays are left out; their requests and external waits are \
             kept at any age. Codex request evidence covers only the selected served campaigns and \
             bounded members in that activity window; older or omitted requests may remain pending.",
        ),
        (
            "literal-paths",
            "Checkout paths are compared literally with directory boundaries. Symbolic links are not \
             resolved. Use checkoutPaths to include up to 10 explicitly known worktrees outside a \
             checkout; names, branches and dates never link them. Non-absolute recorded paths are \
             never matched to checkout scopes.",
        ),
        (
            "desktop-waits-codex-sessions",
            "In waits and sessions, Claude Desktop sessions carry their declared waits. Codex \
             sessions include supported native structured requests: acceptance is not a human answer, \
             and only an exact linked response settles its questions. General turn status and runtime \
             approvals remain unknown. Coverage is limited to the selected served campaign members; \
             older or omitted requests may remain pending. Claude Code outside Desktop, OpenCode and \
             Cursor are not represented among waits and sessions.",
        ),
    ];
    Value::Array(
        std::iter::once(notes[first])
            .chain(notes[1..7].iter().copied())
            .map(|(code, text)| json!({ "code": code, "text": text }))
            .collect(),
    )
}
