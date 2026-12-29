//! Work attention in one snapshot. Desktop declarations and Codex campaigns have separate budgets.
//! JSON members follow the insertion order of the report, including the evidence cited by a reading.
mod codex;
mod desktop;
mod external;
mod interpretation;

use crate::issues::Here;
use ai_usage_config::catalogue::SourceId;
use ai_usage_domain::desktop_session::DesktopSession;
use ai_usage_domain::instant::Instant;
use ai_usage_domain::json_output::sha256_hex;
use ai_usage_domain::text::{trimmed, utf16_order};
use ai_usage_domain::work_link::jira_issues_in;
use ai_usage_store::work::facts::{self, Names, Run};
pub use ai_usage_store::work::sessions::attention::Selection;
use ai_usage_store::work::sessions::attention::{self as sessions, Family};
use ai_usage_store::{StoreError, StoreErrorReason, StoreFailure, StoreSnapshot};
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use std::path::Path;

const DAY: i64 = 86_400_000;
const MAX_FACTS: usize = 64;
const MAX_READINGS: usize = 16;
pub(crate) const MAX_ROOTS: usize = 200;

#[derive(Clone, Copy, Debug)]
pub struct Query<'a> {
    pub here: Here<'a>,
    pub now: Instant,
    pub scope: Selection<'a>,
    pub limit: usize,
    pub since_days: i64,
    pub stale_after_ms: i64,
}

impl<'a> Query<'a> {
    pub fn new(here: Here<'a>, now: Instant) -> Self {
        Self {
            here,
            now,
            scope: Selection::All,
            limit: 100,
            since_days: 30,
            stale_after_ms: 7 * DAY,
        }
    }

    pub(crate) fn since(self) -> Result<Instant, &'static str> {
        if !(1..=MAX_ROOTS).contains(&self.limit) {
            return Err("limit must be an integer between 1 and 200");
        }
        if !(1..=3650).contains(&self.since_days) {
            return Err("sinceDays must be an integer between 1 and 3650");
        }
        let since = Instant::from_ms(self.now.ms() - self.since_days * DAY)
            .ok_or("now must leave the start of the sinceDays window a valid date")?;
        if !(1..=9_007_199_254_740_991).contains(&self.stale_after_ms) {
            return Err("staleAfterMs must be a positive integer");
        }
        Ok(since)
    }
}

fn digest(text: &str) -> String {
    sha256_hex(text).chars().take(16).collect()
}

fn string<'a>(v: &'a Value, k: &str) -> &'a str {
    v[k].as_str().unwrap_or_default()
}

fn basename(path: &str) -> &str {
    path.trim_end_matches('/').rsplit('/').next().unwrap_or_default()
}

fn reading(kind: &str, evidence: &[&str], text: &str, uncertainty: &str) -> Value {
    json!({
        "evidence": evidence,
        "kind": kind,
        "text": text,
        "uncertainty": uncertainty,
    })
}

fn distinct<T: Copy + std::hash::Hash + Eq>(values: impl Iterator<Item = T>) -> Vec<T> {
    let mut seen = HashSet::new();
    values.filter(|v| seen.insert(*v)).collect()
}

fn checkout(s: &DesktopSession) -> &str {
    s.worktree_path.as_deref().unwrap_or(&s.cwd)
}

fn paths(f: &Family) -> Vec<&str> {
    distinct(f.members().filter_map(|m| m.checkout.as_deref()))
}

fn names<'a>(
    sessions: impl Iterator<Item = &'a DesktopSession> + Clone,
    other: impl Iterator<Item = &'a str>,
) -> Names<'a> {
    let mut seen = HashSet::new();
    let requests = sessions
        .clone()
        .flat_map(|s| &s.declared_pull_requests)
        .filter(|p| seen.insert((trimmed(&p.host).to_lowercase(), trimmed(&p.repository), p.number)))
        .map(|p| (p.host.as_str(), p.repository.as_str(), p.number))
        .collect();
    let paths = distinct(sessions.clone().map(checkout).chain(other));
    let issues = distinct(
        sessions
            .flat_map(|s| {
                s.written_branches
                    .iter()
                    .chain(&s.branch)
                    .chain(&s.source_branch)
                    .chain(s.declared_pull_requests.iter().filter_map(|p| p.branch.as_ref()))
            })
            .flat_map(|b| jira_issues_in(b)),
    );
    Names {
        requests,
        paths,
        issues,
    }
}

fn rank(v: &Value) -> usize {
    match string(v, "attention") {
        "human-request" => 0,
        "external-wait" => 1,
        "optional-lead" => 2,
        "none" => 3,
        _ => 4,
    }
}

fn compare(a: &Value, b: &Value) -> std::cmp::Ordering {
    let date = |key: &str| string(&b["age"], key).cmp(string(&a["age"], key));
    rank(a)
        .cmp(&rank(b))
        .then_with(|| {
            if rank(a) == 0 {
                a["reconsidered"]
                    .as_bool()
                    .cmp(&b["reconsidered"].as_bool())
                    .then_with(|| date("declaredAt"))
            } else {
                std::cmp::Ordering::Equal
            }
        })
        .then_with(|| date("lastActivityAt"))
        .then_with(|| {
            utf16_order(
                string(&a["key"], "sourceSessionId"),
                string(&b["key"], "sourceSessionId"),
            )
        })
}

fn coverage(runs: &[Run], machine: Option<&str>, source: SourceId) -> Value {
    let run = runs
        .iter()
        .find(|r| r.source == source && machine.is_none_or(|m| m == r.machine_id));
    let disabled = run.is_some_and(|r| r.is_disabled);
    let mut result = json!({});
    if source != SourceId::CheckoutsStatus {
        result["disabled"] = json!(disabled);
    }
    result["failed"] = json!(run.map_or(0, |r| r.failed));
    result["lastRunAt"] = json!(run.map(|r| r.ran_at));
    result["observed"] = json!(run.map_or(0, |r| r.observed));
    if source == SourceId::JiraIssues {
        result["reason"] = json!(run.filter(|_| disabled).and_then(|r| r.message.as_ref()));
    }
    result
}

fn checked_since(path: &Path, input: Query<'_>) -> Result<Instant, StoreError> {
    input.since().map_err(|why| {
        StoreError::reading(
            "queryWorkAttention",
            path,
            StoreFailure::stated(StoreErrorReason::InvalidInput, why),
        )
    })
}

/// Invalid bounds take precedence even when there is no store yet.
pub fn read(path: &Path, input: Query<'_>) -> Result<Value, StoreError> {
    let since = checked_since(path, input)?;
    read_in(&StoreSnapshot::open(path)?, input, since)
}

/// Share a snapshot with other reads that must see the same served revision.
pub fn query(snapshot: &StoreSnapshot, input: Query<'_>) -> Result<Value, StoreError> {
    read_in(snapshot, input, checked_since(snapshot.path(), input)?)
}

pub(crate) fn read_in(snapshot: &StoreSnapshot, input: Query<'_>, since: Instant) -> Result<Value, StoreError> {
    let Here { machine, zone } = input.here;
    let mut registry = sessions::registry(snapshot, machine, input.scope, zone)?;
    let report = sessions::report(
        snapshot,
        &registry,
        machine,
        input.scope,
        since,
        input.limit.min(20),
        zone,
    )?;
    let work = codex::observations(snapshot, &report, zone)?;
    let wanted = names(registry.sessions.iter(), report.families.iter().flat_map(paths));
    let looks = facts::external(snapshot, machine, &wanted, zone)?;
    let (runs, _) = facts::runs_in(snapshot, zone)?;
    registry.read_history(snapshot, machine, zone)?;
    Ok(assemble(input, since, &registry, report, &work, &looks, &runs))
}

pub(crate) fn smallest(input: Query<'_>, since: Instant) -> Value {
    assemble(
        input,
        since,
        &sessions::Registry::default(),
        sessions::Report::default(),
        &HashMap::new(),
        &facts::External::default(),
        &[],
    )
}

fn assemble(
    input: Query<'_>,
    since: Instant,
    registry: &sessions::Registry,
    mut report: sessions::Report,
    work: &HashMap<String, ai_usage_store::work::requests::CodexWork>,
    looks: &facts::External,
    runs: &[Run],
) -> Value {
    let machine = input.here.machine;
    let unread = report.total.saturating_sub(report.families.len());
    report.families.retain(|f| machine.is_none_or(|m| m == f.root.machine));
    let families = &report.families;
    let desktop = desktop::Desktop::new(registry, &report, input);
    let mut groups = desktop.groups();
    let total = groups.len();
    let mut index = external::Index::new(looks, &groups);
    index.count(&groups, families);
    // A dated window never hides a request or an external wait.
    groups.retain(|g| g.latest >= since || rank(&desktop.root(g, &index)) <= 1);
    index.count(&groups, families);
    let mut roots: Vec<_> = groups.iter().map(|g| desktop.root(g, &index)).collect();
    let joined = roots.iter().filter(|r| !r["session"].is_null()).count();
    let unmatched = if report.revision.is_some() {
        roots.len() - joined
    } else {
        0
    };
    roots.extend(
        families
            .iter()
            .map(|f| codex::root(f, work, &index, input.now, report.generated_at)),
    );
    roots.sort_by(compare);
    let truncated = roots.len() > input.limit || registry.page_cut || unread > 0;
    roots.truncate(input.limit);
    let read = registry.sessions.len();
    let campaigns = families.len() + unread;
    json!({
        "coverage": {
            "checkouts": coverage(runs, machine, SourceId::CheckoutsStatus),
            "jira": coverage(runs, machine, SourceId::JiraIssues),
            "pullRequests": coverage(runs, machine, SourceId::GithubPullRequests),
            "codexSessions": {
                "campaignsInWindow": campaigns,
                "campaignsRead": families.len(),
            },
            "desktopSessions": {
                "collectedAt": registry.collected_at,
                "filesParsed": registry.files_parsed,
                "filesSeen": registry.files_seen,
                "truncated": registry.truncated,
                "unsupported": registry.unsupported,
                "refusedRows": registry.skipped,
                "sessionsRead": read,
                "sessionsStored": registry.stored.max(read),
            },
            "sessions": {
                "joined": joined,
                "revision": report.revision,
                "unmatched": unmatched,
            },
            "window": {
                "excludedRoots": total - groups.len(),
                "sinceDays": input.since_days,
            },
        },
        "generatedAt": input.now,
        "machineId": machine,
        "roots": roots,
        "totalRoots": total + campaigns,
        "truncated": truncated,
    })
}
