//! An exact link names a fact. Only a retained fact may be evidence.
use super::{
    DAY, Family, HashMap, Instant, MAX_READINGS, Value, desktop::Group, digest, json, paths, reading, string, trimmed,
};
use ai_usage_domain::text::{cut, last_name};
use ai_usage_domain::work_fact::{CheckoutObservation, JiraIssueObservation, Observation, PullRequestObservation};
use ai_usage_store::work::facts::{External, Latest};

type Pr<'a> = (&'a str, String, &'a str, u64);
fn key<'a>(machine: &'a str, host: &str, repo: &'a str, n: u64) -> Pr<'a> {
    (machine, trimmed(host).to_lowercase(), trimmed(repo), n)
}

pub(super) struct Index<'a> {
    requests: HashMap<Pr<'a>, &'a Latest<PullRequestObservation>>,
    checkouts: HashMap<(&'a str, &'a str), &'a Latest<CheckoutObservation>>,
    issues: HashMap<(&'a str, &'a str), &'a Latest<JiraIssueObservation>>,
    activity: HashMap<(&'a str, &'a str), (Instant, &'a str)>,
    shared: HashMap<(&'a str, &'a str), usize>,
}

fn observations<T: Observation>(latest: &Latest<T>) -> impl Iterator<Item = &T> {
    latest
        .observed
        .iter()
        .filter(|_| !latest.last.is_observed())
        .chain([&latest.last])
}

fn provenance(machine: &str, at: Instant, source: &str, complete: bool) -> Value {
    json!({
        "coverage": if complete { "complete" } else { "partial" },
        "machineId": machine,
        "observedAt": at,
        "source": source,
    })
}

impl<'a> Index<'a> {
    pub(super) fn new(looks: &'a External, groups: &[Group<'a>]) -> Self {
        let mut activity = HashMap::new();
        for g in groups {
            for &issue in &g.names.issues {
                let entry = activity
                    .entry((g.root.machine_id.as_str(), issue))
                    .or_insert((g.latest, g.root.title.as_str()));
                if g.latest > entry.0 {
                    *entry = (g.latest, &g.root.title);
                }
            }
        }
        Self {
            requests: looks
                .requests
                .iter()
                .map(|l| {
                    let p = &l.last;
                    (key(&p.machine_id, &p.host, &p.repository, p.number), l)
                })
                .collect(),
            checkouts: looks
                .checkouts
                .iter()
                .map(|l| ((l.last.machine_id.as_str(), l.last.path.as_str()), l))
                .collect(),
            issues: looks
                .issues
                .iter()
                .map(|l| ((l.last.machine_id.as_str(), l.last.key.as_str()), l))
                .collect(),
            activity,
            shared: HashMap::new(),
        }
    }

    pub(super) fn count(&mut self, groups: &[Group<'a>], families: &'a [Family]) {
        self.shared.clear();
        for g in groups {
            for &path in &g.names.paths {
                *self.shared.entry((&g.root.machine_id, path)).or_default() += 1;
            }
        }
        for f in families {
            for path in paths(f) {
                *self.shared.entry((&f.root.machine, path)).or_default() += 1;
            }
        }
    }

    pub(super) fn checkouts(&self, m: &str, owner: &str, paths: &[&str]) -> Vec<Value> {
        let mut items = vec![];
        for &path in paths {
            let Some(item) = self.checkouts.get(&(m, path)) else {
                continue;
            };
            for o in observations(item) {
                let id = format!("{owner}:checkout:{}@{}", digest(path), o.observed_at);
                items.push(json!({
                    "ahead": o.ahead,
                    "behind": o.behind,
                    "branch": o.branch,
                    "checkoutPath": path,
                    "dirty": o.is_dirty,
                    "id": id,
                    "kind": "checkout-status",
                    "lastCommitAt": o.last_commit_at,
                    "modifiedCount": o.modified,
                    "outcome": o.outcome,
                    "provenance": provenance(m, o.observed_at, "local-checkout", failure(o.outcome()).is_none()),
                    "stagedCount": o.staged,
                    "untrackedCount": o.untracked,
                }));
            }
        }
        items
    }

    pub(super) fn add(&self, g: &Group<'_>, facts: &mut Vec<Value>) {
        let m = g.root.machine_id.as_str();
        let owner = &g.root.desktop_session_id;
        for &(host, repo, n) in &g.names.requests {
            let Some(item) = self.requests.get(&key(m, host, repo, n)) else {
                continue;
            };
            for o in observations(item) {
                let id = format!("{owner}:gh:{}/{}#{}@{}", o.host, o.repository, n, o.observed_at);
                facts.push(json!({
                    "accountLabel": o.account,
                    "checksRollup": o.checks,
                    "draft": o.is_draft,
                    "host": o.host,
                    "id": id,
                    "kind": "pull-request",
                    "mergedAt": o.merged_at,
                    "number": n,
                    "outcome": o.outcome,
                    "provenance": provenance(m, o.observed_at, "github", o.is_observed()),
                    "repository": o.repository,
                    "reviewDecision": o.review_decision,
                    "state": o.state,
                    "updatedAt": o.updated_at,
                    "url": o.url,
                }));
            }
        }
        facts.extend(self.checkouts(m, owner, &g.names.paths));
        for &issue in &g.names.issues {
            let Some(item) = self.issues.get(&(m, issue)) else {
                continue;
            };
            let since = self.activity[&(m, issue)].0;
            for o in observations(item) {
                let count = o
                    .is_observed()
                    .then(|| o.comments.iter().filter(|c| c.created_at > since).count());
                let newest = o.comments.iter().map(|c| c.created_at).max();
                facts.push(json!({
                    "commentCount": o.comment_count,
                    "id": format!("{owner}:jira:{issue}@{}", o.observed_at),
                    "key": issue,
                    "kind": "jira-issue",
                    "newCommentsSince": count,
                    "newestCommentAt": newest,
                    "outcome": o.outcome,
                    "provenance": provenance(m, o.observed_at, "jira", o.is_observed()),
                    "status": o.status,
                    "statusCategory": o.category,
                    "updatedAt": o.updated_at,
                    "url": null,
                }));
            }
        }
    }

    pub(super) fn interpret(&self, facts: &[Value], now: Instant) -> Vec<Value> {
        facts
            .iter()
            .filter_map(|f| {
                let at = seen(f);
                let stale = old(at, now);
                match string(f, "kind") {
                    "pull-request" => github(f, at, stale),
                    "checkout-status" => checkout(
                        f,
                        at,
                        stale,
                        self.shared
                            .get(&(string(&f["provenance"], "machineId"), string(f, "checkoutPath")))
                            .copied()
                            .unwrap_or(1),
                    ),
                    _ => None,
                }
            })
            .take(MAX_READINGS)
            .collect()
    }

    pub(super) fn jira(&self, g: &Group<'_>, facts: &[Value], now: Instant) -> Vec<Value> {
        let standing = standing(facts);
        let mut results = vec![];
        for f in facts.iter().filter(|f| f["kind"] == "jira-issue") {
            let issue = string(f, "key");
            let at = seen(f);
            let outcome = string(f, "outcome");
            let unknown = "The ticket state is unknown from this observation; an earlier successful read, if any, \
                           is the last known state.";
            if outcome != "observed" {
                results.push(match outcome {
                    "unauthenticated" => gap(
                        f,
                        &format!("Jira rejected the read of {issue} as unauthenticated at {at}."),
                        "Action: sign in to Jira (acli jira auth login). Until then the ticket state is unknown; \
                         an earlier successful read, if any, is the last known state.",
                    ),
                    "disabled" => gap(
                        f,
                        &format!("{issue} could not be read at {at}: the Atlassian CLI (acli) is not installed."),
                        unknown,
                    ),
                    _ => gap(
                        f,
                        &format!("{issue} could not be read from Jira at {at} ({outcome})."),
                        unknown,
                    ),
                });
                continue;
            }
            let count = f["newCommentsSince"].as_u64().unwrap_or_default();
            let latest = g.latest;
            if count > 0 {
                let (last, title) = self.activity[&(g.root.machine_id.as_str(), issue)];
                let comments = if count == 1 {
                    "1 comment".into()
                } else {
                    format!("{count} comments")
                };
                let newest = f["newestCommentAt"].as_str().unwrap_or("undated");
                results.push(if latest >= last {
                    interpret(
                        f,
                        "jira-reply-arrived",
                        &format!(
                            "{comments} arrived on {issue} after this session family's last activity ({latest}); \
                            no resumption observed."
                        ),
                        &format!(
                            "You may have read them in Jira; this view cannot tell. \
                            Newest comment {newest}, observed {at}."
                        ),
                    )
                } else {
                    interpret(
                        f,
                        "jira-reply-elsewhere",
                        &format!(
                            "{comments} arrived on {issue} after the latest activity on this key ({last}); the most \
                            recent family on this key is “{title}”, which carries the request."
                        ),
                        &format!(
                            "This family last worked on {issue} at {latest}; whether the reply concerns it is not \
                            known. Newest comment {newest}, observed {at}."
                        ),
                    )
                });
            }
            if old(at, now) {
                if count == 0 {
                    let status = f["status"].as_str().unwrap_or("in an unknown status");
                    results.push(gap(
                        f,
                        &format!("{issue} was {status} when last observed at {at}; nothing fresher."),
                        &stale_note(at),
                    ));
                }
            } else if f["statusCategory"] == "todo"
                && let Some(pr) = &standing
            {
                let status = f["status"].as_str().unwrap_or("To Do");
                results.push(interpret(
                    f,
                    "jira-status-differs",
                    &format!(
                        "{issue} is still To Do (Jira status {status}, observed {at}) while {pr}; a different \
                         status is not automatically an error."
                    ),
                    "Whether the ticket should follow the pull request is a team convention this view does \
                     not know; both are dated reads, not current states.",
                ));
            }
        }
        results.truncate(MAX_READINGS);
        results
    }
}

fn seen(f: &Value) -> &str {
    string(&f["provenance"], "observedAt")
}

fn old(at: &str, now: Instant) -> bool {
    Instant::parse(at).is_some_and(|t| t.ms() < now.ms() - DAY)
}

fn stale_note(at: &str) -> String {
    format!("last observation {at}; current state unknown")
}

fn interpret(f: &Value, kind: &str, text: &str, note: &str) -> Value {
    reading(kind, &[string(f, "id")], &cut(text, 512), &cut(note, 512))
}

fn gap(f: &Value, text: &str, note: &str) -> Value {
    interpret(f, "coverage-gap", text, note)
}
pub(super) fn label(f: &Value) -> String {
    format!("{}#{}", string(f, "repository"), f["number"])
}

fn standing(facts: &[Value]) -> Option<String> {
    for kind in ["pull-request", "declared-pull-request"] {
        for f in facts.iter().filter(|f| f["kind"] == kind) {
            let state = string(f, "state").to_uppercase();
            if !matches!(state.as_str(), "OPEN" | "MERGED") {
                continue;
            }
            let (source, at) = if kind == "pull-request" {
                if f["outcome"] != "observed" {
                    continue;
                }
                ("GitHub", f["updatedAt"].as_str().unwrap_or_else(|| seen(f)))
            } else {
                ("the session declared", seen(f))
            };
            return Some(format!("{} is {state} ({source} {at})", label(f)));
        }
    }
    None
}

fn github(f: &Value, at: &str, stale: bool) -> Option<Value> {
    let name = label(f);
    let outcome = string(f, "outcome");
    let state = f["state"].as_str().unwrap_or("in an unknown state");
    if outcome == "unauthenticated" {
        let owner = string(f, "repository").split('/').next().unwrap_or_default();
        let action = f["accountLabel"].as_str().map_or_else(
            || format!("sign in gh for {}", string(f, "host")),
            |account| format!("configure github.accounts for {owner} (gh login {account} has no usable token)"),
        );
        return Some(gap(
            f,
            &format!("GitHub rejected the read of {name} as unauthenticated at {at}."),
            &format!("Action: {action}. Until then the pull request state is unknown."),
        ));
    }
    if outcome != "observed" {
        return Some(gap(
            f,
            &format!("{name} could not be read from GitHub at {at} ({outcome})."),
            "The pull request state is unknown from this observation; an earlier successful one, if \
             any, is the last known state.",
        ));
    }
    if state == "MERGED" {
        let updated = f["updatedAt"].as_str().unwrap_or(at);
        return Some(interpret(
            f,
            "pull-request-merged",
            &format!("{name} merged at {updated}; merge does not prove deployment."),
            "Merge is final; what happened after it (deploy, release, revert) is unobserved.",
        ));
    }
    if stale {
        return Some(gap(
            f,
            &format!("{name} was {state} when last observed at {at}; nothing fresher."),
            &stale_note(at),
        ));
    }
    let decision = f["reviewDecision"].as_str().unwrap_or("no review decision");
    let checks = f["checksRollup"].as_str().unwrap_or("unknown");
    (state == "OPEN" && f["draft"] == false && decision != "APPROVED").then(|| {
        interpret(
            f,
            "external-review-pending",
            &format!("{name} is open and awaiting review ({decision}; checks {checks}) as of {at}."),
            &format!(
                "Observed {at} via GitHub; a review or merge since then is not visible until the next observation."
            ),
        )
    })
}

fn failure(outcome: &str) -> Option<&'static str> {
    match outcome {
        "timeout" => Some("git timed out"),
        "invalid" => Some("git status unreadable"),
        "denied" => Some("permission denied"),
        _ => None,
    }
}

fn checkout(f: &Value, at: &str, stale: bool, shared: usize) -> Option<Value> {
    let name = last_name(string(f, "checkoutPath"));
    if let Some(reason) = failure(string(f, "outcome")) {
        return Some(gap(
            f,
            &format!("Checkout {name} could not be read at {at}: {reason}."),
            "Local changes, if any, are unknown from this observation.",
        ));
    }
    if f["outcome"] != "observed" || f["dirty"] != true {
        return None;
    }
    if stale {
        return Some(gap(
            f,
            &format!("Checkout {name} had uncommitted changes when last observed at {at}; nothing fresher."),
            &stale_note(at),
        ));
    }
    let part = |(k, label): (&str, &str)| f[k].as_u64().filter(|n| *n > 0).map(|n| format!("{n} {label}"));
    let mut parts: Vec<_> = [
        ("stagedCount", "staged"),
        ("modifiedCount", "modified"),
        ("untrackedCount", "untracked"),
    ]
    .into_iter()
    .filter_map(part)
    .collect();
    if parts.is_empty() {
        parts.push("uncommitted changes, counts not reported".into());
    }
    parts.extend([("ahead", "ahead"), ("behind", "behind")].into_iter().filter_map(part));
    let branch = f["branch"].as_str().unwrap_or("a detached HEAD");
    let mut text = format!(
        "{}, observed at {at} on {branch} in {name}; since when is unknown; validation and \
         delivery unobserved.",
        parts.join(" · ")
    );
    let mut note = "The first dirty observation does not date the changes; whether they were tested, \
                    committed or pushed elsewhere is not visible."
        .to_owned();
    if shared > 1 {
        text.push_str(&format!(" Checkout shared by {shared} roots."));
        note.push_str(" The changes may belong to any of the roots sharing this checkout.");
    }
    Some(interpret(f, "local-changes-unvalidated", &text, &note))
}
