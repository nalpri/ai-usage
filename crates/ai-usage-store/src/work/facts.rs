//! What GitHub, Git and Jira were last found to say of what the tasks are linked to, and how each source did when it last
//! ran.
//!
//! Every look at a thing is a row, and only the last ones of each thing are kept. Of each thing two looks count: the last
//! one, and the last one that succeeded.

use std::collections::HashMap;

use ai_usage_config::catalogue::SourceId;
use ai_usage_domain::instant::Instant;
use ai_usage_domain::text::is_longer;
use ai_usage_domain::work_fact::{
    CheckoutObservation, History, JiraComment, JiraIssueObservation, MAX_COMMENT, MAX_COMMENTS, MAX_DETAIL, MAX_ID,
    MAX_MILESTONES, MAX_PATH, MAX_PERSON, MAX_SHORT, Milestone, Observation, PullRequestObservation, jira_page,
};
use ai_usage_domain::work_link::{PullRequestKey, is_jira_issue};
use ai_usage_domain::work_thread::MAX_LINKS;
use jiff::tz::TimeZone;
use serde_json::{Map, Value, json};

use super::record::Record;
use super::threads::each_in;
use super::{MAX_PAGE, json_list};
use crate::{StoreError, StoreErrorReason, StoreFailure, StoreSnapshot};
use ai_usage_platform::time_zone;

/// The things of one kind that are asked for at once: all links of a page.
const MAX_THINGS: usize = MAX_PAGE * MAX_LINKS;
/// The directories are those of the Sessions, and of the ones each of them started.
const MAX_CHECKOUTS: usize = MAX_THINGS * 21;

/// What is known of one thing.
#[derive(Clone, Debug)]
pub struct Latest<T> {
    /// The last look, whether it succeeded or not.
    pub last: T,
    /// The last one that succeeded, which may be the same.
    pub observed: Option<T>,
}

#[derive(Clone, Debug)]
pub struct Facts<T> {
    pub items: Vec<Latest<T>>,
    /// The looks that no version can read any more.
    pub skipped: u64,
}

impl<T> Default for Facts<T> {
    fn default() -> Self {
        Self {
            items: Vec::new(),
            skipped: 0,
        }
    }
}

/// How a source did when it last ran.
#[derive(Clone, Debug)]
pub struct Run {
    pub source: SourceId,
    pub machine_id: String,
    pub ran_at: Instant,
    pub is_disabled: bool,
    pub is_unauthenticated: bool,
    pub observed: u64,
    pub failed: u64,
    pub message: Option<String>,
}

/// The kinds of things, each with its table and the columns that name one of them.
struct Things {
    operation: &'static str,
    table: &'static str,
    /// What names a thing inside the store.
    identity: &'static str,
    most: usize,
    /// The UTF-16 units of a name. A link may be longer, and then nothing is looked for.
    longest: usize,
}

const PULL_REQUESTS: Things = Things {
    operation: "queryLatestPullRequestObservations",
    table: "pull_request_observations",
    identity: "machine_id, LOWER(host), LOWER(repository), number",
    most: MAX_THINGS,
    longest: MAX_ID,
};

const CHECKOUTS: Things = Things {
    operation: "queryLatestCheckoutStatusObservations",
    table: "checkout_status_observations",
    identity: "machine_id, checkout_path",
    most: MAX_CHECKOUTS,
    longest: MAX_PATH,
};

const JIRA_ISSUES: Things = Things {
    operation: "queryLatestJiraIssueObservations",
    table: "jira_issue_observations",
    identity: "machine_id, issue_key",
    most: MAX_THINGS,
    longest: usize::MAX,
};

impl Things {
    /// The last looks at the things of `wanted`, each a list of what names it. The thing that was looked at last is first.
    fn latest<T: Clone + Observation>(
        &self,
        snapshot: &StoreSnapshot,
        wanted: &[Value],
        page: Option<(Option<&str>, &TimeZone)>,
        name_of: impl Fn(&T) -> (String, String),
        of: impl Fn(Record<'_>) -> Option<T>,
    ) -> Result<Facts<T>, StoreError> {
        if wanted.is_empty() {
            return Ok(Facts::default());
        }
        snapshot.read(self.operation, |store| {
            let mut names = wanted
                .iter()
                .filter_map(Value::as_array)
                .flatten()
                .filter_map(Value::as_str);
            if wanted.len() > self.most || names.any(|name| is_longer(name, self.longest)) {
                let message = format!("{} is out of bounds", self.operation);
                return Err(StoreFailure::stated(StoreErrorReason::InvalidInput, message));
            }
            let Self { table, identity, .. } = *self;
            // Tasks name a machine with each link. Attention asks about the same names across machines.
            let identity = if page.is_some() && table == PULL_REQUESTS.table {
                "machine_id, host, repository, number"
            } else {
                identity
            };
            let names = if page.is_some() {
                identity.trim_start_matches("machine_id, ")
            } else {
                identity
            };
            let bound = if page.is_some() { PAGE } else { self.most };
            let machine = page.and_then(|(m, _)| m);
            let on_machine = if machine.is_some() { "machine_id=?2 AND" } else { "" };
            let parts = (0..names.split(", ").count()).map(|at| format!("json_extract(value, '$[{at}]')"));
            let sql = format!(
                "WITH ranked AS (
                   SELECT *,
                     ROW_NUMBER() OVER (PARTITION BY {identity} ORDER BY observed_at DESC, id DESC) AS rank_all,
                     ROW_NUMBER() OVER (
                       PARTITION BY {identity}, outcome = 'observed' ORDER BY observed_at DESC, id DESC
                     ) AS rank_outcome,
                     MAX(observed_at) OVER (PARTITION BY {identity}) AS key_latest
                   FROM {table} WHERE {on_machine} ({names}) IN (SELECT {} FROM json_each(?1))
                 )
                 SELECT * FROM ranked WHERE rank_all = 1 OR (outcome = 'observed' AND rank_outcome = 1)
                 ORDER BY key_latest DESC, {identity}, rank_all LIMIT ?3",
                parts.collect::<Vec<_>>().join(", ")
            );
            let zone = page.map_or_else(time_zone::of_host, |(_, zone)| zone.clone());
            let looks = each_in(
                store,
                &sql,
                rusqlite::params![json_list(wanted)?, machine, 2 * (bound + 1)],
                &zone,
                |columns, zone| {
                    let record = Record::of(columns, zone);
                    Ok((record.count("rank_all") == Some(1), of(record)))
                },
            )?;
            let mut facts = Facts::default();
            let mut places: HashMap<(String, String), usize> = HashMap::new();
            for (is_last, look) in looks {
                let Some(look) = look else {
                    facts.skipped += 1;
                    continue;
                };
                let name = name_of(&look);
                if is_last {
                    places.insert(name, facts.items.len());
                    facts.items.push(Latest {
                        observed: look.is_observed().then(|| look.clone()),
                        last: look,
                    });
                } else if let Some(item) = places.get(&name).and_then(|place| facts.items.get_mut(*place)) {
                    // An older look stands beside the last one, and never for one that cannot be read.
                    item.observed.get_or_insert(look);
                }
            }
            facts.items.truncate(bound);
            Ok(facts)
        })
    }
}

/// What is known of these pull requests, each as a machine saw it.
pub fn pull_requests(
    snapshot: &StoreSnapshot,
    wanted: &[(&str, PullRequestKey<'_>)],
) -> Result<Facts<PullRequestObservation>, StoreError> {
    let wanted: Vec<Value> = wanted
        .iter()
        .map(|(machine, key)| {
            let (host, repository) = (key.host.to_ascii_lowercase(), key.repository.to_ascii_lowercase());
            json!([machine, host, repository, key.number])
        })
        .collect();
    PULL_REQUESTS.latest(
        snapshot,
        &wanted,
        None,
        |look| (look.machine_id.clone(), look.name()),
        pull_request_of,
    )
}

/// What is known of these directories, each with its machine.
pub fn checkouts(snapshot: &StoreSnapshot, wanted: &[(&str, &str)]) -> Result<Facts<CheckoutObservation>, StoreError> {
    let wanted: Vec<Value> = wanted.iter().map(|wanted| json!(wanted)).collect();
    CHECKOUTS.latest(
        snapshot,
        &wanted,
        None,
        |look| (look.machine_id.clone(), look.path.clone()),
        checkout_of,
    )
}

/// What is known of these issues, each as `KEY-1` and with the machine that saw it.
pub fn jira_issues(
    snapshot: &StoreSnapshot,
    wanted: &[(&str, &str)],
) -> Result<Facts<JiraIssueObservation>, StoreError> {
    let wanted: Vec<Value> = wanted.iter().map(|wanted| json!(wanted)).collect();
    JIRA_ISSUES.latest(
        snapshot,
        &wanted,
        None,
        |look| (look.machine_id.clone(), look.key.clone()),
        jira_issue_of,
    )
}

fn pull_request_of(record: Record<'_>) -> Option<PullRequestObservation> {
    let history = if record.is_null("history") {
        None
    } else {
        Some(record.json("history")?)
    };
    Some(PullRequestObservation {
        machine_id: record.named("machine_id", MAX_ID)?,
        host: record.named("host", MAX_SHORT)?,
        repository: record.named("repository", MAX_SHORT)?,
        number: record.positive("number")?,
        observed_at: record.instant("observed_at")?,
        outcome: record.word("outcome")?,
        outcome_message: record.maybe_text("outcome_message", MAX_DETAIL)?,
        account: record.maybe_text("account_label", MAX_SHORT)?,
        state: record.maybe("state", Record::word)?,
        is_draft: record.is_one("draft"),
        review_decision: record.maybe_text("review_decision", MAX_SHORT)?,
        merged_at: record.maybe("merged_at", Record::instant)?,
        updated_at: record.maybe("updated_at", Record::instant)?,
        created_at: record.maybe("created_at", instant_of_github)?,
        closed_at: record.maybe("closed_at", instant_of_github)?,
        title: record.maybe_text("title", MAX_SHORT)?,
        url: record.maybe_text("url", MAX_PATH)?,
        head: record.maybe_text("head_ref", MAX_SHORT)?,
        base: record.maybe_text("base_ref", MAX_SHORT)?,
        checks: record.maybe("checks_rollup", Record::word)?,
        role: record.maybe("discovery_role", Record::word)?,
        mergeable: record.maybe("mergeable", Record::word)?,
        merge_state: record.maybe_text("merge_state_status", MAX_SHORT)?,
        unresolved_threads: record.maybe("unresolved_review_threads", Record::count)?,
        is_from_fork: record.bit("cross_repository"),
        history: match &history {
            Some(history) => Some(history_of(record.within(history)?)?),
            None => None,
        },
    })
}

fn history_of(history: Record<'_>) -> Option<History> {
    let items = history.list("items", MAX_MILESTONES)?.iter().map(|item| {
        let item = history.within(item)?;
        Some(Milestone {
            actor: item.maybe_text("actor", MAX_SHORT)?,
            at: instant_of_github(item, "at")?,
            kind: item.word("kind")?,
        })
    });
    Some(History {
        is_complete: history.flag("complete")?,
        items: items.collect::<Option<_>>()?,
    })
}

/// A time as GitHub writes it, in UTC, with its milliseconds or without them when they are zero.
fn instant_of_github(record: Record<'_>, name: &str) -> Option<Instant> {
    let (text, instant) = (record.get(name).as_str()?, record.instant(name)?);
    let whole = instant.to_string();
    (whole == text || whole.replace(".000Z", "Z") == text).then_some(instant)
}

fn checkout_of(record: Record<'_>) -> Option<CheckoutObservation> {
    Some(CheckoutObservation {
        machine_id: record.named("machine_id", MAX_ID)?,
        path: record.named("checkout_path", MAX_PATH)?,
        observed_at: record.instant("observed_at")?,
        outcome: record.word("outcome")?,
        branch: record.maybe_text("branch", MAX_SHORT)?,
        head: record.maybe_text("head_sha", MAX_SHORT)?,
        upstream: record.maybe_text("upstream", MAX_SHORT)?,
        ahead: record.maybe("ahead", Record::count)?,
        behind: record.maybe("behind", Record::count)?,
        staged: record.maybe("staged_count", Record::count)?,
        modified: record.maybe("modified_count", Record::count)?,
        untracked: record.maybe("untracked_count", Record::count)?,
        last_commit_at: record.maybe("last_commit_at", Record::instant)?,
        is_dirty: record.is_one("dirty"),
        counts_changed_at: record.maybe("counts_changed_at", Record::instant)?,
    })
}

fn jira_issue_of(record: Record<'_>) -> Option<JiraIssueObservation> {
    let issue = |record: Record<'_>, name: &str| record.text(name, MAX_SHORT).filter(|key| is_jira_issue(key));
    let key = issue(record, "issue_key")?;
    let comments = record.json("comments_json")?;
    let comments = comments.as_array().filter(|comments| comments.len() <= MAX_COMMENTS)?;
    let comments = comments.iter().map(|comment| {
        let comment = record.within(comment)?;
        Some(JiraComment {
            id: comment.named("id", MAX_ID)?,
            author: person(comment, "authorLabel")?,
            created_at: comment.instant("createdAt")?,
            excerpt: comment.text("excerpt", MAX_COMMENT)?,
        })
    });
    Some(JiraIssueObservation {
        machine_id: record.named("machine_id", MAX_ID)?,
        observed_at: record.instant("observed_at")?,
        outcome: record.word("outcome")?,
        outcome_message: record.maybe_text("outcome_message", MAX_DETAIL)?,
        status: record.maybe_text("status", MAX_SHORT)?,
        category: record.maybe("status_category", Record::word)?,
        summary: record.maybe_text("summary", MAX_SHORT)?,
        updated_at: record.maybe("updated_at", Record::instant)?,
        assignee: record.maybe("assignee_label", person)?,
        sprint: record.maybe_text("sprint", MAX_SHORT)?,
        parent: record.maybe("parent_key", issue)?,
        comment_count: record.maybe("comment_count", Record::count)?,
        comments: comments.collect::<Option<_>>()?,
        url: record.get("url").as_str().and_then(|url| jira_page(url, &key)),
        is_handed_off: record.is_one("handed_off") == Some(true),
        key,
    })
}

/// The name of somebody, and never an address.
fn person(record: Record<'_>, name: &str) -> Option<String> {
    record.named(name, MAX_PERSON).filter(|person| !person.contains('@'))
}

/// How the sources of facts did when they last ran, in the order of their names, and how many of those cannot be read.
pub fn runs(snapshot: &StoreSnapshot) -> Result<(Vec<Run>, u64), StoreError> {
    runs_in(snapshot, &time_zone::of_host())
}

pub fn runs_in(snapshot: &StoreSnapshot, zone: &TimeZone) -> Result<(Vec<Run>, u64), StoreError> {
    snapshot.read("queryWorkFactRunStates", |store| {
        let read = each_in(
            store,
            "SELECT * FROM work_fact_run_state ORDER BY source_id",
            [],
            zone,
            |columns, zone| Ok(run_of(columns, zone)),
        )?;
        let all = read.len();
        let runs: Vec<Run> = read.into_iter().flatten().collect();
        let skipped = (all - runs.len()) as u64;
        Ok((runs, skipped))
    })
}

fn run_of(columns: &Map<String, Value>, zone: &TimeZone) -> Option<Run> {
    const SOURCES: [SourceId; 3] = [
        SourceId::CheckoutsStatus,
        SourceId::GithubPullRequests,
        SourceId::JiraIssues,
    ];
    let record = Record::of(columns, zone);
    Some(Run {
        source: SourceId::parse(record.get("source_id").as_str()?).filter(|source| SOURCES.contains(source))?,
        machine_id: record.text("machine_id", usize::MAX).filter(|id| !id.is_empty())?,
        ran_at: record.instant("ran_at")?,
        is_disabled: record.bit("disabled")?,
        is_unauthenticated: match record.maybe_text("outcome_code", usize::MAX)?.as_deref() {
            None => false,
            Some("unauthenticated") => true,
            Some(_) => return None,
        },
        observed: record.count("observed")?,
        failed: record.count("failed")?,
        message: record.maybe_text("message", usize::MAX)?,
    })
}

const PAGE: usize = 500;

/// The exact names read from both registries, in first appearance order.
pub struct Names<'a> {
    pub requests: Vec<(&'a str, &'a str, u64)>,
    pub paths: Vec<&'a str>,
    pub issues: Vec<&'a str>,
}
#[derive(Default)]
pub struct External {
    pub requests: Vec<Latest<PullRequestObservation>>,
    pub checkouts: Vec<Latest<CheckoutObservation>>,
    pub issues: Vec<Latest<JiraIssueObservation>>,
}

pub fn external(
    snapshot: &StoreSnapshot,
    machine: Option<&str>,
    names: &Names<'_>,
    zone: &TimeZone,
) -> Result<External, StoreError> {
    let mut result = External::default();
    let page = Some((machine, zone));
    for chunk in names.requests.chunks(PAGE) {
        let keys: Vec<_> = chunk.iter().map(|k| json!(k)).collect();
        result.requests.extend(
            PULL_REQUESTS
                .latest(
                    snapshot,
                    &keys,
                    page,
                    |o| {
                        (
                            o.machine_id.clone(),
                            json!([o.host, o.repository, o.number]).to_string(),
                        )
                    },
                    pull_request_of,
                )?
                .items,
        );
    }
    for chunk in names.paths.chunks(PAGE) {
        if chunk.contains(&"") {
            return Err(StoreError::reading(
                CHECKOUTS.operation,
                snapshot.path(),
                StoreFailure::stated(
                    StoreErrorReason::InvalidInput,
                    "Checkout status observation query is out of bounds",
                ),
            ));
        }
        let keys: Vec<_> = chunk.iter().map(|k| json!([k])).collect();
        result.checkouts.extend(
            CHECKOUTS
                .latest(
                    snapshot,
                    &keys,
                    page,
                    |o| (o.machine_id.clone(), o.path.clone()),
                    checkout_of,
                )?
                .items,
        );
    }
    for chunk in names.issues.chunks(PAGE) {
        let keys: Vec<_> = chunk.iter().map(|k| json!([k])).collect();
        result.issues.extend(
            JIRA_ISSUES
                .latest(
                    snapshot,
                    &keys,
                    page,
                    |o| (o.machine_id.clone(), o.key.clone()),
                    jira_issue_of,
                )?
                .items,
        );
    }
    Ok(result)
}
