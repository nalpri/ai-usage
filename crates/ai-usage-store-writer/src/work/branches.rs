//! The branches that Sessions worked on, and the tasks that hold them.
//!
//! A task holds the head branch of a pull request it follows. A branch that somebody worked on, and that no task knows,
//! goes to the one open task of the issue it names, or becomes a task. What is over a limit waits for the next report,
//! and the result says so.

use std::collections::{HashMap, HashSet};

use ai_usage_domain::instant::Instant;
use ai_usage_domain::quota::instant::instant_ms_in;
use ai_usage_domain::text::{cut, trimmed};
use ai_usage_domain::work_link::{BranchKey, JiraIssueKey, is_branch_name, jira_issues_in};
use ai_usage_domain::work_thread::{LinkProvenance, MAX_TITLE, TaskIntent, WorkThread};
use ai_usage_platform::time_zone;
use ai_usage_store::work::threads::{answering_for, invalid};
use ai_usage_store::work::tickets::Followers;
use ai_usage_store::{StoreError, StoreFailure};
use jiff::Timestamp;
use rusqlite::{Connection, OptionalExtension as _, params};

use super::session_branches::{Indexed, index};
use super::threads::{Happened, Linked, NewThread};
use super::threads::{has_room, is_known, link, note};
use crate::StoreWriter;

const RECONCILE: &str = "reconcileWorkBranches";

/// Branches that many people merge into, so that none is the work of one task.
pub(super) const SHARED_BRANCHES: [&str; 5] = ["main", "master", "develop", "development", "trunk"];

/// Work that began longer than this before the first run makes no task, then or later.
const NEW_TASK_WINDOW_MS: i64 = 21 * 24 * 60 * 60 * 1000;
const MAX_NEW_TASKS: usize = 25;
const MAX_HEADS: usize = 500;
const MAX_CANDIDATES: usize = 500;

/// What the machine and its configuration say about branches.
pub struct BranchFacts<'facts> {
    pub machine_id: &'facts str,
    /// The names that remotes are written with, and the hosts they stand for. A name that comes again keeps its place among
    /// the others and stands for the later host.
    pub host_aliases: Vec<(String, String)>,
    /// The branches that are nobody's own work, beside the usual ones.
    pub shared_branches: &'facts [String],
    /// The default branch of the clone that holds a folder, when it is known.
    pub default_branch_of: &'facts dyn Fn(&str) -> Option<String>,
}

/// What a look at the branches did.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct WorkBranches {
    /// Branches that a task holds since, because its pull request comes from it or because it names its issue.
    pub linked: u64,
    /// Tasks that were made.
    pub created: u64,
    /// Titles of Claude Desktop that were not used, because what is stored of their Session cannot be read.
    pub desktop_titles_skipped: u64,
    /// Whether the index of the branches was made.
    pub is_indexed: bool,
    /// Branches that nobody has a task for, because they are shared or belong to a pull request.
    pub suppressed: u64,
    /// Whether something is left for the next time, because of a limit.
    pub is_truncated: bool,
}

/// Brings the branches of the report that is served to the tasks, in one transaction. Nothing happens without a report.
pub fn reconcile_branches(
    writer: &mut StoreWriter,
    facts: &BranchFacts<'_>,
    now: Timestamp,
) -> Result<WorkBranches, StoreError> {
    let now = Instant::from(now);
    writer.transaction(RECONCILE, |store| {
        let revision: Option<String> = store
            .query_row(
                "SELECT revision FROM served_report_current JOIN served_report_revisions USING (revision)
                 WHERE singleton = 1 AND complete = 1",
                [],
                |row| row.get(0),
            )
            .optional()?;
        let Some(revision) = revision else {
            return Ok(WorkBranches::default());
        };
        // Two spellings of a name are two names until here, each in its place.
        let aliases = last_hosts(facts.host_aliases.iter().cloned()).into_iter();
        let aliases = last_hosts(aliases.map(|(alias, host)| (alias.to_lowercase(), host.to_lowercase())));
        let mut done = WorkBranches::default();
        if let Indexed::Now { desktop_titles_skipped } = index(store, &revision, &aliases, now)? {
            done.is_indexed = true;
            done.desktop_titles_skipped = desktop_titles_skipped;
        }
        let mut reconciliation = Reconciliation {
            store,
            facts,
            now,
            done,
        };
        reconciliation.hold_heads()?;
        reconciliation.place_branches(&revision)?;
        Ok(reconciliation.done)
    })
}

/// Whether a look at the branches of this report came to its end. All that it did is undone when it does not.
pub fn has_reconciled_branches(writer: &mut StoreWriter, revision: &str) -> Result<bool, StoreError> {
    writer.transaction(RECONCILE, |store| {
        let built = "SELECT EXISTS (SELECT 1 FROM work_session_branch_builds WHERE revision = ?)";
        Ok(store.query_row(built, [revision], |row| row.get(0))?)
    })
}

/// Each name once, where it came first, with the host that it was given last.
fn last_hosts(names: impl Iterator<Item = (String, String)>) -> Vec<(String, String)> {
    let mut hosts = HashMap::new();
    let mut order = Vec::new();
    for (name, host) in names {
        if hosts.insert(name.clone(), host).is_none() {
            order.push(name);
        }
    }
    order.iter().filter_map(|name| hosts.remove_entry(name)).collect()
}

struct Reconciliation<'run> {
    store: &'run Connection,
    facts: &'run BranchFacts<'run>,
    now: Instant,
    done: WorkBranches,
}

impl Reconciliation<'_> {
    fn is_shared(&self, branch: &str) -> bool {
        SHARED_BRANCHES.contains(&branch) || self.facts.shared_branches.iter().any(|shared| shared == branch)
    }

    /// Gives the head branch of each pull request that is followed to its task. The branch of a fork has another
    /// repository, which GitHub may not have said yet.
    fn hold_heads(&mut self) -> Result<(), StoreFailure> {
        let mut statement = self.store.prepare(
            "WITH latest AS (
               SELECT lower(host) AS host, lower(repository) AS repository, number, head_ref, cross_repository,
                 ROW_NUMBER() OVER (
                   PARTITION BY lower(host), lower(repository), number ORDER BY observed_at DESC, id DESC
                 ) AS rank
               FROM pull_request_observations WHERE machine_id = ?1 AND outcome = 'observed'
             )
             SELECT link.thread_id, link.link_key, latest.host, latest.repository, latest.head_ref
             FROM work_thread_links link
             JOIN work_threads thread ON thread.thread_id = link.thread_id AND thread.machine_id = ?1
             JOIN latest ON latest.rank = 1
               AND lower(link.link_key) = latest.host || '/' || latest.repository || '#' || latest.number
             WHERE link.kind = 'pull-request' AND link.detached_at IS NULL AND latest.cross_repository = 0
               AND latest.head_ref IS NOT NULL
             ORDER BY link.created_at, link.link_id LIMIT ?2",
        )?;
        let heads = statement
            .query_map(params![self.facts.machine_id, limit(MAX_HEADS)], |row| {
                Ok(Head {
                    thread_id: row.get(0)?,
                    pull_request: row.get(1)?,
                    host: row.get(2)?,
                    repository: row.get(3)?,
                    branch: row.get(4)?,
                })
            })?
            .collect::<Result<Vec<_>, _>>()?;
        self.done.is_truncated |= heads.len() > MAX_HEADS;
        for head in heads.iter().take(MAX_HEADS) {
            let key = BranchKey {
                host: &head.host,
                repository: &head.repository,
                branch: &head.branch,
            }
            .to_string();
            if !is_branch_name(&head.branch)
                || self.is_shared(&head.branch)
                || BranchKey::parse(&key).is_none()
                || is_known(self.store, Linked::Branch(&key))?
            {
                continue;
            }
            let thread = answering_for(self.store, &head.thread_id)?.ok_or_else(|| invalid("PR task"))?;
            if !has_room(self.store, &thread.id)? {
                self.done.is_truncated = true;
                continue;
            }
            let reason = format!("Head branch of {}", head.pull_request);
            self.declare(&thread, &key, &reason)?;
        }
        Ok(())
    }

    /// Links a branch to a task that is there.
    fn declare(&mut self, thread: &WorkThread, key: &str, reason: &str) -> Result<(), StoreFailure> {
        let linked = Linked::Branch(key);
        link(self.store, &thread.id, linked, LinkProvenance::Declared, self.now)?;
        note(
            self.store,
            &thread.id,
            Happened::Linked {
                key,
                reason: Some(reason),
            },
            self.now,
        )?;
        self.done.linked += 1;
        Ok(())
    }

    /// Finds a task for each branch that somebody worked on and that no task knows.
    fn place_branches(&mut self, revision: &str) -> Result<(), StoreFailure> {
        let since = self.window()?;
        let machine_id = self.facts.machine_id;
        // Its pull request has a task, or will have. That one is to hold the branch.
        let heads = self.texts(
            "SELECT DISTINCT lower(host) || '/' || lower(repository) || '@' || head_ref FROM pull_request_observations
             WHERE machine_id = ? AND outcome = 'observed' AND head_ref IS NOT NULL
               AND (cross_repository IS NULL OR cross_repository = 0)",
        )?;
        let open_bases = self.texts(
            "WITH latest AS (
               SELECT lower(host) AS host, lower(repository) AS repository, base_ref, state,
                 ROW_NUMBER() OVER (
                   PARTITION BY lower(host), lower(repository), number ORDER BY observed_at DESC, id DESC
                 ) AS rank
               FROM pull_request_observations WHERE machine_id = ? AND outcome = 'observed'
             )
             SELECT host || '/' || repository || '@' || base_ref FROM latest
             WHERE rank = 1 AND state = 'OPEN' AND base_ref IS NOT NULL",
        )?;
        let mut statement = self.store.prepare(
            "WITH ranked AS (
               SELECT link_key, started_at, repository_label, title, source_path,
                 ROW_NUMBER() OVER (PARTITION BY link_key ORDER BY started_at, session_id) AS rank
               FROM work_session_branches
               WHERE revision = ? AND machine_id = ? AND role = 'interactive' AND started_at >= ?
             )
             SELECT link_key, started_at, repository_label, title, source_path FROM ranked
             WHERE rank = 1 ORDER BY started_at, link_key LIMIT ?",
        )?;
        let mut rows = statement.query(params![revision, machine_id, since, limit(MAX_CANDIDATES)])?;
        let zone = time_zone::of_host();
        let mut candidates = Vec::new();
        while let Some(row) = rows.next()? {
            let began_at: String = row.get(1)?;
            candidates.push(Candidate {
                key: row.get(0)?,
                began_at: instant_ms_in(&began_at, &zone)
                    .and_then(Instant::from_ms)
                    .ok_or_else(|| StoreFailure::corrupt("Invalid stored work thread branch session start"))?,
                repository: row.get(2)?,
                title: row.get(3)?,
                folder: row.get(4)?,
            });
        }
        self.done.is_truncated |= candidates.len() > MAX_CANDIDATES;
        let mut defaults = HashMap::new();
        let mut new_tasks = 0;
        for candidate in candidates.iter().take(MAX_CANDIDATES) {
            let Some(branch) = BranchKey::parse(&candidate.key) else {
                continue;
            };
            if is_known(self.store, Linked::Branch(&candidate.key))? {
                continue;
            }
            let mut is_default = || {
                let Some(folder) = &candidate.folder else {
                    return false;
                };
                let default = defaults
                    .entry(folder.as_str())
                    .or_insert_with(|| (self.facts.default_branch_of)(folder));
                default.as_deref() == Some(branch.branch)
            };
            let place = format!("{}/{}@{}", branch.host, branch.repository, branch.branch);
            if self.is_shared(branch.branch) || is_default() || open_bases.contains(&place) || heads.contains(&place) {
                self.done.suppressed += 1;
                continue;
            }
            let issue = match jira_issues_in(branch.branch)[..] {
                [issue] => Some(Issue::new(issue)),
                _ => None,
            };
            let followers = match &issue {
                Some(issue) => Followers::of_issue(self.store, machine_id, &issue.key)?,
                None => Followers::default(),
            };
            if let (Some(issue), [follower]) = (&issue, &followers.open[..])
                && has_room(self.store, &follower.id)?
            {
                self.declare(follower, &candidate.key, &issue.reason())?;
                continue;
            }
            if new_tasks == MAX_NEW_TASKS {
                self.done.is_truncated = true;
                continue;
            }
            // A task that was ended is not opened again, and several open ones are the operator's to combine.
            let is_free = followers.open.is_empty() && !followers.has_done;
            self.create(candidate, branch, issue.filter(|_| is_free))?;
            new_tasks += 1;
        }
        Ok(())
    }

    /// Since when work makes a task. It is fixed at the first run, so that older work never makes one later.
    fn window(&self) -> Result<String, StoreFailure> {
        let earliest = Instant::from_ms(self.now.ms() - NEW_TASK_WINDOW_MS)
            .ok_or_else(|| StoreFailure::corrupt("The clock is outside the dates that can be stored"))?;
        self.store.execute(
            "INSERT OR IGNORE INTO work_branch_reconciliation (machine_id, creation_cutoff_at) VALUES (?, ?)",
            params![self.facts.machine_id, earliest.to_string()],
        )?;
        Ok(self.store.query_row(
            "SELECT creation_cutoff_at FROM work_branch_reconciliation WHERE machine_id = ?",
            [self.facts.machine_id],
            |row| row.get(0),
        )?)
    }

    /// The texts that a query about the pull requests of this machine finds.
    fn texts(&self, query: &str) -> Result<HashSet<String>, StoreFailure> {
        let mut statement = self.store.prepare(query)?;
        let texts = statement.query_map([self.facts.machine_id], |row| row.get(0))?;
        Ok(texts.collect::<Result<_, _>>()?)
    }

    /// Makes a task of a branch, dated when the work began. It follows the issue that the branch names.
    fn create(
        &mut self,
        candidate: &Candidate,
        branch: BranchKey<'_>,
        issue: Option<Issue<'_>>,
    ) -> Result<(), StoreFailure> {
        let began_at = candidate.began_at;
        let title = candidate
            .title
            .as_deref()
            .map(trimmed)
            .filter(|title| !title.is_empty());
        let thread = NewThread {
            machine_id: self.facts.machine_id,
            title: &cut(title.unwrap_or(branch.branch), MAX_TITLE),
            objective: None,
            project: Some(&cut(&candidate.repository, MAX_TITLE)),
            intent: Some(TaskIntent::Change),
            origin: Some(Linked::Branch(&candidate.key)),
            began_at,
        }
        .store(self.store, self.now)?;
        let key = &candidate.key;
        link(
            self.store,
            &thread,
            Linked::Branch(key),
            LinkProvenance::TaskOrigin,
            began_at,
        )?;
        let reason = format!("Sessions recorded branch {}", branch.branch);
        note(
            self.store,
            &thread,
            Happened::Created { reason: Some(&reason) },
            began_at,
        )?;
        if let Some(issue) = issue {
            let linked = Linked::JiraIssue(&issue.key);
            link(self.store, &thread, linked, LinkProvenance::Declared, began_at)?;
            let happened = Happened::Linked {
                key: &issue.key,
                reason: Some(&issue.reason()),
            };
            note(self.store, &thread, happened, began_at)?;
        }
        self.done.created += 1;
        Ok(())
    }
}

/// The branch that a followed pull request comes from.
struct Head {
    thread_id: String,
    pull_request: String,
    host: String,
    repository: String,
    branch: String,
}

/// A branch that somebody worked on, as the first Session on it says.
struct Candidate {
    key: String,
    began_at: Instant,
    /// As the harness wrote it.
    repository: String,
    title: Option<String>,
    folder: Option<String>,
}

/// The one issue of Jira that a branch names.
struct Issue<'branch> {
    name: &'branch str,
    key: String,
}

impl<'branch> Issue<'branch> {
    fn new(name: &'branch str) -> Self {
        Self {
            name,
            key: JiraIssueKey::of_default_site(name).to_string(),
        }
    }

    fn reason(&self) -> String {
        format!("Branch names {}", self.name)
    }
}

/// One more than are used, to know whether there are more.
fn limit(most: usize) -> u64 {
    u64::try_from(most).unwrap_or(u64::MAX).saturating_add(1)
}
