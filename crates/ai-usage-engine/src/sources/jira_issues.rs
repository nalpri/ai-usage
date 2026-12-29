//! What Jira says of the issues that somebody works on, for the Work view: those that tasks name, those that the branches
//! of their pull requests and of Claude Desktop name, and those that the login of `acli` has.
//!
//! A run looks at a few of them. It remembers which ones are left before its first look, so that the next one goes on where
//! it was stopped. No report shows any of it, so it asks for no publication, and the log does not count it as a change. The
//! tasks that wait for another status follow what is found.

#[cfg(test)]
mod beside_typescript;

use std::collections::HashSet;
use std::sync::Arc;

use ai_usage_config::catalogue::SourceId;
use ai_usage_config::error::ConfigError;
use ai_usage_config::sections::jira::JiraSettings;
use ai_usage_control::source_control::{Availability, Progress, ProgressPhase, Reason, ReasonCode, Warning};
use ai_usage_domain::instant::Instant;
use ai_usage_domain::jira_issue::{IssueKey, IssueLook};
use ai_usage_domain::jira_sync::{Changes, Checkpoint, LastLooks, MAX_FOLLOWED, Question, Scope};
use ai_usage_domain::text::trimmed;
use ai_usage_domain::unseen::Unseen;
use ai_usage_platform::clock::Clock;
use ai_usage_sources::client_answers::{SearchFailure, SearchOutcome};
use ai_usage_sources::jira_issues::{ACLI, ChangesUnknown, Found, NOT_INSTALLED, assigned, changed_since, look_at};
use ai_usage_store::StoreError;
use ai_usage_store_writer::StoreWriter;
use ai_usage_store_writer::jira_issues::{
    Left, branch_issues, checkpoint, desktop_issues, import_looks, last_looks, record_checkpoint, task_issues,
};
use ai_usage_store_writer::pull_requests::{desktop_links, without_merged};
use ai_usage_store_writer::work::{Waiting, end_waits_for_issues, note_assigned, waiting_for_issues};
use ai_usage_store_writer::work_runs::{WorkFactRun, record_run};
use futures_util::future::BoxFuture;
use jiff::Timestamp;

use super::desktop_targets::{self, LookedAt, issues_in};
use super::session_rows::count;
use super::{Detection, Host, Lane, Run, RunFailure, RunReport, RunResult, Source, blocking};

pub(super) const SOURCE: SourceId = SourceId::JiraIssues;
const SWITCHED_OFF: &str = "jira.enabled is false in the local config.";
const MISSING: &str = "The Atlassian CLI (acli) was not found on PATH, so Jira issues cannot be observed.";
/// The links of tasks that one run reads: those to issues, and those to pull requests.
const MAX_LINKS: usize = 200;
/// How a run ends for which `acli` is not there any more.
const GONE: (ReasonCode, &str) = (ReasonCode::InputMissing, NOT_INSTALLED);

pub(super) struct JiraIssues {
    host: Arc<Host>,
    looked_at: LookedAt,
}

/// What keeps a run from knowing everything that it is to look at, in the order in which this is told.
enum Trouble {
    /// Nobody knows which issues the login has.
    Assigned(SearchFailure),
    /// What the last run left cannot be read. This one looks at everything again instead, so nothing has failed.
    Checkpoint,
    /// There are more issues than are followed at once.
    Scope,
    /// Nobody knows for certain what changed.
    Changes(ChangesUnknown),
}

impl Trouble {
    fn warning(&self) -> Warning {
        let of_search = |search: &str, failure: &SearchFailure| {
            let code = format!("jira-{search}-{}", failure.outcome.as_str());
            warning(&code, &*failure.message)
        };
        match self {
            Self::Assigned(failure) => of_search("discovery", failure),
            Self::Checkpoint => {
                let message =
                    "The stored Jira synchronization checkpoint could not be read; a full check runs and replaces it.";
                warning("jira-checkpoint-reset", message)
            }
            Self::Scope => {
                let message = "Jira synchronization scope exceeds 500 tickets; additional tickets may be omitted.";
                warning("jira-scope-truncated", message)
            }
            Self::Changes(ChangesUnknown::Failed(failure)) => of_search("changes", failure),
            Self::Changes(ChangesUnknown::Truncated) => {
                let message = "Jira change search was incomplete; the last complete checkpoint is retained.";
                warning("jira-changes-truncated", message)
            }
        }
    }

    const fn is_failure(&self) -> bool {
        !matches!(self, Self::Checkpoint)
    }

    fn has_no_login(&self) -> bool {
        match self {
            Self::Assigned(failure) | Self::Changes(ChangesUnknown::Failed(failure)) => {
                failure.outcome == SearchOutcome::Unauthenticated
            }
            Self::Checkpoint | Self::Scope | Self::Changes(ChangesUnknown::Truncated) => false,
        }
    }
}

fn warning(code: &str, message: impl Into<String>) -> Warning {
    Warning {
        code: code.to_owned(),
        message: Some(message.into()),
    }
}

/// What Claude Desktop names.
struct OfDesktop {
    /// `None` when nobody can read it.
    issues: Option<Vec<IssueKey>>,
    /// What cannot be read of it.
    unread: Option<Warning>,
}

impl OfDesktop {
    /// No issue depends on the pull requests that it names beside them. The TypeScript engine reads both for each of its
    /// sources, and has each one tell when nobody knows which of these were merged.
    fn read(writer: &mut StoreWriter, machine_id: &str, now: Timestamp) -> Self {
        let named = desktop_issues(writer, machine_id, now);
        let (Ok(issues), Ok(pull_requests)) = (named, desktop_links(writer, machine_id, now)) else {
            return Self {
                issues: None,
                unread: Some(desktop_targets::unread()),
            };
        };
        let open = without_merged(writer, machine_id, pull_requests.links);
        Self {
            issues: Some(issues.keys),
            unread: open.is_err().then(desktop_targets::merged_unread),
        }
    }
}

/// What the store knows once it was asked which issues the login has.
struct Known {
    scope: Scope,
    last: LastLooks,
    /// Whether what the last run left cannot be read.
    is_unreadable: bool,
    /// Whether something may name more issues than are known here.
    has_more: bool,
}

impl Known {
    /// Those of tasks come first, then those of their branches, those of Claude Desktop, and the ones that were found.
    /// `found` is `None` when nobody knows which ones the login has.
    fn read(
        writer: &mut StoreWriter,
        machine_id: &str,
        of_desktop: Vec<IssueKey>,
        found: Option<Found>,
    ) -> Result<Self, StoreError> {
        let of_tasks = task_issues(writer, machine_id, MAX_LINKS)?;
        let of_branches = branch_issues(writer, machine_id, MAX_LINKS)?;
        let is_searched = found.is_some();
        let found = found.unwrap_or_default();
        let named = of_tasks.keys.into_iter().chain(of_branches.keys);
        let named = named.chain(of_desktop).chain(found.keys);
        let mut seen = HashSet::new();
        let mut named: Vec<IssueKey> = named.filter(|key| seen.insert(key.clone())).collect();
        let is_truncated = of_tasks.is_truncated || of_branches.is_truncated || found.is_truncated;
        let has_more = is_truncated || named.len() > MAX_FOLLOWED;
        named.truncate(MAX_FOLLOWED);
        let (previous, is_unreadable) = match checkpoint(writer, machine_id)? {
            Left::Nothing => (None, false),
            Left::Checkpoint(previous) => (Some(previous), false),
            Left::Unreadable => (None, true),
        };
        let scope = Scope::new(previous, &named, is_searched && !has_more);
        let last = if scope.needs_last_looks() {
            last_looks(writer, machine_id, &scope.followed)?
        } else {
            LastLooks::default()
        };
        Ok(Self {
            scope,
            last,
            is_unreadable,
            has_more,
        })
    }
}

/// What a run is to look at, and what it learned on the way there.
struct Plan {
    /// With all that is left to look at.
    checkpoint: Checkpoint,
    /// Those that the login has. `None` when nobody knows.
    found: Option<Found>,
    /// Whether something may name more issues than this run knows of.
    has_more: bool,
    troubles: Vec<Trouble>,
}

/// What a run found, for the store.
struct Looked {
    machine_id: String,
    clock: Clock,
    plan: Plan,
    /// At those that come next in the plan.
    looks: Vec<IssueLook>,
    waiting: Vec<Waiting>,
    has_more_waits: bool,
    /// What cannot be read of Claude Desktop.
    unread: Option<Warning>,
}

impl Looked {
    /// Stores the looks, and then what follows from them, each for itself: what fails leaves what came before it. Nothing is
    /// done with an issue until the look at it is stored.
    fn store(self, writer: &mut StoreWriter) -> Result<RunReport, StoreError> {
        let (machine_id, looks) = (&*self.machine_id, &*self.looks);
        let Plan {
            checkpoint,
            found,
            has_more,
            troubles,
        } = self.plan;
        import_looks(writer, looks)?;
        let unproven = end_waits_for_issues(writer, machine_id, &self.waiting, looks, self.clock.now())?;
        let has_untried = checkpoint.pending.len() > looks.len();
        // That there is no such issue is an answer. After anything else that went wrong it is tried again.
        let told = looks
            .iter()
            .filter(|look| matches!(look.found, Ok(_) | Err(Unseen::NotFound)))
            .map(|look| look.key.clone());
        let left = checkpoint.after(&told.collect());
        record_checkpoint(writer, machine_id, &left)?;
        // A search that failed says nothing of what the login has.
        if let Some(found) = found {
            note_assigned(writer, machine_id, &found.keys, !found.is_truncated, self.clock.now())?;
        }

        let observed = looks.iter().filter(|look| look.found.is_ok()).count();
        let unseen_as = |why| {
            looks
                .iter()
                .filter(|look| look.found.as_ref().err() == Some(&why))
                .count()
        };
        let [absent, unasked] = [Unseen::NotFound, Unseen::Disabled].map(unseen_as);
        let failed = looks.len() - observed - absent - unasked;
        let is_gone = unasked > 0 && unasked == looks.len();
        let failures = troubles.iter().filter(|trouble| trouble.is_failure()).count();
        let has_no_login = troubles.iter().any(Trouble::has_no_login);
        let troubles: Vec<Warning> = troubles.iter().map(Trouble::warning).collect();
        let details = (failed > 0).then(|| {
            let message = format!("Jira detail reads failed: {failed}.");
            warning("jira-details-incomplete", message)
        });
        let waits = of_waits(self.has_more_waits, unproven);
        let pending = of_pending(left.pending.len());
        let left_out = has_more.then(|| {
            let message = "Jira candidate discovery is incomplete; additional issues may be omitted.";
            warning("jira-issues-truncated", message)
        });

        // The page of Work says it in another order than the state of the source.
        let sentences = left_out.iter().chain(&pending).chain(&troubles).chain(&details);
        let sentences = sentences.chain(&waits).filter_map(|warning| warning.message.as_deref());
        let message = if is_gone {
            NOT_INSTALLED.to_owned()
        } else {
            sentences.collect::<Vec<_>>().join(" ")
        };
        let ran = WorkFactRun {
            machine_id: machine_id.to_owned(),
            ran_at: self.clock.now().into(),
            observed: count(observed),
            failed: count(failures + failed),
            is_disabled: is_gone,
            message: (!message.is_empty()).then_some(message),
            outcome_code: has_no_login.then_some("unauthenticated"),
        };
        record_run(writer, SOURCE.as_str(), &ran)?;
        // What keeps the next looks from an answer is not over in a moment.
        let is_answered = |look: &IssueLook| matches!(look.found, Ok(_) | Err(Unseen::Invalid | Unseen::NotFound));
        let continues_soon = has_untried && observed > 0 && failures == 0 && looks.iter().all(is_answered);
        let warnings = troubles.into_iter().chain(details).chain(self.unread);
        let warnings = warnings.chain(waits).chain(pending).chain(left_out);
        Ok(RunReport {
            input_count: count(looks.len()),
            output_count: count(looks.len()),
            warnings: warnings.collect(),
            continues_soon,
            unavailable: is_gone.then_some(GONE),
            ..RunReport::default()
        })
    }
}

/// What there is to say of the tasks that go on waiting.
fn of_waits(has_more: bool, unproven: u64) -> Vec<Warning> {
    let truncated = has_more.then(|| {
        let message = "Some identified waits exceeded the bounded transition read and remain waiting.";
        warning("work-thread-waits-truncated", message)
    });
    let unproven = (unproven > 0).then(|| {
        let message = format!(
            "Stored observations cannot prove a status change for {unproven} identified waits; they remain waiting."
        );
        warning("jira-wait-unproven", message)
    });
    truncated.into_iter().chain(unproven).collect()
}

/// What there is to say of the issues that are left for the next run.
fn of_pending(left: usize) -> Option<Warning> {
    let tickets = match left {
        0 => return None,
        1 => "ticket",
        _ => "tickets",
    };
    let message = format!("{left} Jira {tickets} awaiting details.");
    Some(warning("jira-sync-pending", message))
}

/// Marks those that the configuration names, by their status, as the next step of somebody else.
fn mark_handed_off(looks: &mut [IssueLook], statuses: &[String]) {
    let plain = |status: &str| trimmed(status).to_lowercase();
    let handed_off: HashSet<String> = statuses.iter().map(|status| plain(status)).collect();
    for issue in looks.iter_mut().filter_map(|look| look.found.as_mut().ok()) {
        let status = issue.status.as_ref();
        issue.is_handed_off = status.is_some_and(|status| handed_off.contains(&plain(&status.name)));
    }
}

impl JiraIssues {
    pub(super) fn new(host: Arc<Host>, looked_at: LookedAt) -> Self {
        Self { host, looked_at }
    }

    /// How the configuration has the issues read. `None` without an `acli` to read them with, whatever it says.
    fn settings(&self) -> Result<Option<JiraSettings>, ConfigError> {
        if self.host.quota.environment.find(ACLI).is_none() {
            return Ok(None);
        }
        let config = self.host.files.read_effective()?;
        Ok(Some(config.jira.unwrap_or_default()))
    }

    async fn collect(self: Arc<Self>, run: Run) -> RunResult {
        run.progress.tell(Progress {
            completed: None,
            message: None,
            phase: ProgressPhase::Discovering,
            total: None,
        });
        let source = Arc::clone(&self);
        let Some(settings) = blocking(SOURCE, move || source.settings()).await?? else {
            self.note_left_out(&run, NOT_INSTALLED).await?;
            return Err(RunFailure::Unavailable(ReasonCode::InputMissing, MISSING));
        };
        if settings.enabled == Some(false) {
            self.note_left_out(&run, SWITCHED_OFF).await?;
            return Err(RunFailure::Unavailable(ReasonCode::PolicyDisabled, SWITCHED_OFF));
        }
        // The others still name some when nobody can read those of Claude Desktop.
        let of_desktop = {
            let (machine_id, clock) = (self.host.machine.of_rows().id, self.host.clock);
            let read = move |writer: &mut StoreWriter| Ok(OfDesktop::read(writer, &machine_id, clock.now()));
            self.host.write(read).await?
        };
        let named = of_desktop.issues.as_deref().map(issues_in);
        let found = assigned(&self.host.quota.environment, &run.cancellation).await;
        let report = match found.ok_or(RunFailure::Stopped)? {
            Err(failure) if failure.outcome == SearchOutcome::Unavailable => {
                self.note_left_out(&run, NOT_INSTALLED).await?;
                RunReport {
                    warnings: of_desktop.unread.into_iter().collect(),
                    unavailable: Some(GONE),
                    ..RunReport::default()
                }
            }
            found => {
                let plan = self.plan(&run, of_desktop.issues.unwrap_or_default(), found).await?;
                self.look(&run, &settings, plan, of_desktop.unread).await?
            }
        };
        if let Some(named) = named {
            self.looked_at.note(SOURCE, named);
        }
        Ok(report)
    }

    /// Finds out what is to be looked at, for which Jira may have to say what changed.
    async fn plan(
        &self,
        run: &Run,
        of_desktop: Vec<IssueKey>,
        found: Result<Found, SearchFailure>,
    ) -> Result<Plan, RunFailure> {
        let host = &self.host;
        let mut troubles = Vec::new();
        let found = match found {
            Ok(found) => Some(found),
            Err(failure) => {
                troubles.push(Trouble::Assigned(failure));
                None
            }
        };
        let known = {
            let (machine_id, found) = (host.machine.of_rows().id, found.clone());
            let read = move |writer: &mut StoreWriter| Known::read(writer, &machine_id, of_desktop, found);
            host.write(read).await?
        };
        let scope = known.scope;
        troubles.extend(known.is_unreadable.then_some(Trouble::Checkpoint));
        troubles.extend(scope.has_more.then_some(Trouble::Scope));
        // It is read before Jira is asked, so what changes meanwhile is part of the next question.
        let now = Instant::from(host.clock.now());
        let cadence = i64::try_from(SOURCE.definition().cadence.as_millis()).unwrap_or(i64::MAX);
        let question = scope.question(now, cadence);
        let mut changes = Changes::default();
        if let Question::ChangedSince(since) = question {
            let environment = &host.quota.environment;
            let told = changed_since(since, now, &scope.followed, environment, &run.cancellation).await;
            let (changed, unknown) = told.ok_or(RunFailure::Stopped)?;
            changes = Changes {
                changed,
                are_incomplete: unknown.is_some(),
            };
            troubles.extend(unknown.map(Trouble::Changes));
        }
        Ok(Plan {
            checkpoint: scope.plan(question, &changes, &known.last, now),
            found,
            has_more: known.has_more,
            troubles,
        })
    }

    /// Remembers what is left to look at, looks at what comes next, and stores what that shows.
    async fn look(&self, run: &Run, settings: &JiraSettings, plan: Plan, unread: Option<Warning>) -> RunResult {
        let host = &self.host;
        let machine_id = host.machine.of_rows().id;
        let next = plan.checkpoint.next();
        let (waiting, has_more_waits) = {
            let (machine_id, checkpoint, next) = (machine_id.clone(), plan.checkpoint.clone(), next.clone());
            let begin = move |writer: &mut StoreWriter| {
                record_checkpoint(writer, &machine_id, &checkpoint)?;
                waiting_for_issues(writer, &machine_id, &next)
            };
            host.write_unless_stopped(run, begin).await?
        };
        let tell = |phase, total: usize| {
            run.progress.tell(Progress {
                completed: Some(0),
                message: None,
                phase,
                total: Some(count(total)),
            });
        };
        tell(ProgressPhase::Reading, plan.checkpoint.pending.len());
        let environment = &host.quota.environment;
        let looks = look_at(&next, environment, &machine_id, &host.clock, &run.cancellation).await;
        let mut looks = looks.ok_or(RunFailure::Stopped)?;
        tell(ProgressPhase::Importing, looks.len());
        mark_handed_off(&mut looks, settings.handed_off_statuses.as_deref().unwrap_or_default());
        let looked = Looked {
            machine_id,
            clock: host.clock,
            plan,
            looks,
            waiting,
            has_more_waits,
            unread,
        };
        let import = move |writer: &mut StoreWriter| looked.store(writer);
        let report = host.write_unless_stopped(run, import).await?;
        run.go_on()?;
        Ok(report)
    }

    /// Notes for the page of Work that nobody looks, and why.
    async fn note_left_out(&self, run: &Run, why: &str) -> Result<(), RunFailure> {
        let ran = WorkFactRun {
            machine_id: self.host.machine.of_rows().id,
            ran_at: self.host.clock.now().into(),
            observed: 0,
            failed: 0,
            is_disabled: true,
            message: Some(why.to_owned()),
            outcome_code: None,
        };
        let record = move |writer: &mut StoreWriter| record_run(writer, SOURCE.as_str(), &ran);
        self.host.write_unless_stopped(run, record).await
    }
}

impl Source for JiraIssues {
    fn id(&self) -> SourceId {
        SOURCE
    }

    /// It waits for Jira most of the time.
    fn lane(&self) -> Lane {
        Lane::Heavy
    }

    fn detect(&self) -> Detection {
        match self.settings() {
            Ok(Some(_)) => Detection::of(true),
            Ok(None) => Detection {
                availability: Availability::NotDetected,
                reason: Reason {
                    code: ReasonCode::InputMissing,
                    message: Some(MISSING.to_owned()),
                },
            },
            Err(_) => Detection::with(Availability::Misconfigured),
        }
    }

    fn run(self: Arc<Self>, run: Run) -> BoxFuture<'static, RunResult> {
        Box::pin(self.collect(run))
    }
}

#[cfg(test)]
mod tests {
    use std::fs::{self, Permissions};
    use std::os::unix::fs::PermissionsExt as _;
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicU32, Ordering};
    use std::time::Duration;

    use ai_usage_domain::work_command::{FollowStateChange, Link, WorkThreadCommand, WorkThreadResult};
    use ai_usage_domain::work_thread::{FollowState, LinkKind, Wait, WaitKind};
    use ai_usage_platform::event_log::Cause;
    use ai_usage_store_writer::work::carry_out;
    use futures_util::poll;
    use rusqlite::Connection;
    use rusqlite::types::Value as Column;
    use rustix::io::Errno;
    use rustix::process::{Pid, test_kill_process};
    use serde_json::{Value, json};

    use super::*;
    use crate::sources::desktop_sessions::DesktopSessions;
    use crate::sources::fixture::{Fixture, run_of};

    /// The two searches, as the program that stands for `acli` calls them.
    const ASSIGNED: &str = "assigned";
    const CHANGED: &str = "changed";

    struct Work {
        machine: Fixture,
        host: Arc<Host>,
        looked_at: LookedAt,
        commands: AtomicU32,
    }

    /// Rows of the store as texts.
    type Rows = Vec<Vec<String>>;

    fn rows(rows: &[&[&str]]) -> Rows {
        let row = |row: &&[&str]| row.iter().map(|text| (*text).to_owned()).collect();
        rows.iter().map(row).collect()
    }

    fn issue(number: u64) -> String {
        format!("KEY-{number}")
    }

    fn link(number: u64) -> String {
        format!("jira:default/KEY-{number}")
    }

    fn time(clock: &str) -> String {
        format!("2026-07-15T{clock}.000Z")
    }

    /// What a run leaves for the next one: until when Jira told of all that changed, when all were looked at, the issues
    /// that it followed, and those that are left to look at.
    fn left(
        [through, full]: [&str; 2],
        followed: impl IntoIterator<Item = u64>,
        pending: impl IntoIterator<Item = u64>,
    ) -> Value {
        json!({
            "checkedThrough": time(through), "fullScanAt": time(full),
            "knownKeys": Value::from_iter(followed.into_iter().map(issue)),
            "pendingKeys": Value::from_iter(pending.into_iter().map(issue)),
        })
    }

    fn warned(report: &RunReport) -> Vec<(&str, &str)> {
        let warned = report.warnings.iter();
        warned
            .map(|warning| (&*warning.code, warning.message.as_deref().unwrap()))
            .collect()
    }

    impl Work {
        async fn new() -> Self {
            let machine = Fixture::new().await;
            let host = machine.with_program("acli");
            Self {
                machine,
                host,
                looked_at: LookedAt::default(),
                commands: AtomicU32::new(1),
            }
        }

        fn goes_on_at(&mut self, clock: &str) {
            self.machine.host = Arc::clone(&self.host);
            self.host = self.machine.at(&time(clock));
        }

        fn configure(&self, jira: &Value) {
            let path = self.host.files.home_config();
            fs::write(&path, json!({ "jira": jira }).to_string()).unwrap();
            fs::set_permissions(path, Permissions::from_mode(0o600)).unwrap();
        }

        /// A file beside `acli`.
        fn file(&self, name: &str) -> PathBuf {
            self.machine.path("programs").join(name)
        }

        /// What `acli` prints when it is asked for this, and how it ends.
        fn answers(&self, name: &str, answer: &Value, code: i32) {
            fs::write(self.file(name), format!("{answer}\n")).unwrap();
            fs::write(self.file(&format!("{name}.code")), format!("{code}\n")).unwrap();
        }

        fn refuses(&self, name: &str, status: u16) {
            self.answers(name, &json!({ "status": status }), 1);
        }

        fn shows(&self, number: u64, status: &str, since: &str) {
            let fields = json!({ "status": { "name": status }, "summary": "Peas", "updated": time(since) });
            self.answers(&issue(number), &json!({ "fields": fields }), 0);
        }

        /// Jira has these issues, and nobody touched them today.
        fn has(&self, numbers: impl IntoIterator<Item = u64>) {
            for number in numbers {
                self.shows(number, "To do", "00:00:00");
            }
        }

        fn finds(&self, search: &str, numbers: impl IntoIterator<Item = u64>) {
            let found = numbers.into_iter().map(|number| json!({ "key": issue(number) }));
            self.answers(search, &found.collect(), 0);
        }

        /// What `acli` was asked since the last time, in the order of the alphabet: it is asked for several issues at once.
        fn asked(&self) -> Vec<String> {
            let path = self.file("asked");
            let asked = fs::read_to_string(&path).unwrap_or_default();
            drop(fs::remove_file(path));
            let mut asked: Vec<String> = asked.lines().map(str::to_owned).collect();
            asked.sort();
            asked
        }

        /// Has `acli` answer this only once it is let go.
        fn holds(&self, name: &str) {
            fs::write(self.file(&format!("{name}.stays")), "").unwrap();
        }

        fn lets_go(&self, name: &str) {
            fs::remove_file(self.file(&format!("{name}.stays"))).unwrap();
        }

        /// Goes on with a run until this many answers are held. Gives the processes that were asked for them.
        async fn until_held(&self, answers: usize, running: &mut BoxFuture<'static, RunResult>) -> Vec<Pid> {
            let staying = self.file("staying");
            loop {
                assert!(poll!(&mut *running).is_pending());
                let processes = fs::read_to_string(&staying).unwrap_or_default();
                if processes.ends_with('\n') && processes.lines().count() == answers {
                    fs::remove_file(&staying).unwrap();
                    let process = |id: &str| Pid::from_raw(id.parse().unwrap()).unwrap();
                    return processes.lines().map(process).collect();
                }
                tokio::time::sleep(Duration::from_millis(1)).await;
            }
        }

        /// Claude Desktop has a Session on this branch.
        fn lists(&self, session: &str, branch: &str) {
            self.lists_with(session, branch, &[]);
        }

        /// The same for a Session with these pull requests.
        fn lists_with(&self, session: &str, branch: &str, pull_requests: &[u64]) {
            let registry = self.machine.path(".config/Claude/claude-code-sessions/account/home");
            fs::create_dir_all(&registry).unwrap();
            let name = format!("local_{session}");
            let listed = pull_requests.iter().map(
                |number| json!({ "host": "github.com", "prNumber": number, "repo": "example/garden", "state": "OPEN" }),
            );
            let written = json!({
                "branch": branch, "cliSessionId": session, "createdAt": 0, "cwd": "/work", "isArchived": false,
                "lastActivityAt": self.host.clock.now().as_millisecond() - 60_000, "prs": Value::from_iter(listed),
                "sessionId": name, "title": "",
            });
            fs::write(registry.join(format!("{name}.json")), written.to_string()).unwrap();
        }

        /// The sources that the registry of Claude Desktop wakes when it is read.
        async fn wakes(&self) -> Vec<SourceId> {
            let (run, _progress) = run_of(SourceId::ClaudeDesktopSessions);
            let source = DesktopSessions::new(Arc::clone(&self.host), self.looked_at.clone());
            let report = Arc::new(source).run(run).await.unwrap();
            assert_eq!(report.warnings, []);
            report.wakes
        }

        /// The operator does this. Gives the task that it is about.
        async fn does(&self, command: impl FnOnce(String) -> WorkThreadCommand) -> Option<String> {
            let id = self.commands.fetch_add(1, Ordering::Relaxed);
            let command = command(format!("00000000-0000-4000-8000-{id:012}"));
            let (machine_id, now) = (self.host.machine.of_rows().id, self.host.clock.now().into());
            let carry_out = move |writer: &mut StoreWriter| carry_out(writer, &machine_id, &command, now);
            match self.host.store.write(carry_out).await.unwrap() {
                WorkThreadResult::Done { thread_id, .. } => thread_id,
                refused @ WorkThreadResult::Refused { .. } => unreachable!("{refused:?}"),
            }
        }

        async fn makes_a_task_of(&self, kind: LinkKind, key: &str) -> String {
            let create = |command_id| WorkThreadCommand::Create {
                command_id,
                intent: None,
                links: vec![Link {
                    key: key.to_owned(),
                    kind,
                }],
                objective: None,
                project_label: None,
                title: key.to_owned(),
            };
            self.does(create).await.unwrap()
        }

        async fn sets(&self, task: &str, to: FollowState, waiting_on: Option<Wait>) {
            let revision = "SELECT follow_revision FROM work_threads WHERE thread_id = ?";
            let revision = self.store().query_row(revision, [task], |row| row.get(0)).unwrap();
            let change = |command_id| {
                WorkThreadCommand::SetFollowState(FollowStateChange {
                    acknowledged_remainders: Vec::new(),
                    command_id,
                    expected_revision: revision,
                    reason: None,
                    thread_id: task.to_owned(),
                    to,
                    waiting_for: waiting_on.is_some().then(|| "An answer".to_owned()),
                    waiting_on,
                })
            };
            self.does(change).await;
        }

        /// The operator waits from now on for another status of the issue.
        async fn waits_for(&self, task: &str, number: u64) {
            let wait = Wait {
                kind: WaitKind::JiraUpdate,
                link_key: link(number),
                since: self.host.clock.now().into(),
            };
            self.sets(task, FollowState::Waiting, Some(wait)).await;
        }

        fn source(&self) -> Arc<JiraIssues> {
            Arc::new(JiraIssues::new(Arc::clone(&self.host), self.looked_at.clone()))
        }

        /// Each time by an engine that knows nothing but what is stored.
        async fn run(&self) -> RunResult {
            let (run, _progress) = run_of(SOURCE);
            self.source().run(run).await
        }

        fn store(&self) -> Connection {
            Connection::open(self.machine.path("store/usage.sqlite")).unwrap()
        }

        /// Nobody can read this table any more.
        fn loses(&self, table: &str) {
            let rename = format!("ALTER TABLE {table} RENAME TO away");
            self.store().execute_batch(&rename).unwrap();
        }

        fn rows(&self, query: &str) -> Rows {
            let store = self.store();
            let mut statement = store.prepare(query).unwrap();
            let columns = statement.column_count();
            let text = |column| match column {
                Column::Null => String::new(),
                Column::Integer(number) => number.to_string(),
                Column::Real(number) => number.to_string(),
                Column::Text(text) => text,
                Column::Blob(_) => unreachable!("{query}"),
            };
            let read = statement.query_map([], |row| (0..columns).map(|at| row.get(at).map(text)).collect());
            read.unwrap().map(Result::unwrap).collect()
        }

        /// The issues that were looked at, in this order, and what each look came to.
        fn looks(&self) -> Rows {
            self.rows("SELECT issue_key, outcome, status FROM jira_issue_observations ORDER BY id")
        }

        /// What is left for the next run.
        fn left(&self) -> Value {
            serde_json::from_str(&self.rows("SELECT state_json FROM jira_sync_state")[0][0]).unwrap()
        }

        /// The last run left this.
        fn leaves(&self, left: &Value) {
            let leave = "INSERT INTO jira_sync_state (machine_id, state_json) VALUES (?, ?)";
            let machine_id = self.host.machine.of_rows().id;
            assert_eq!(self.store().execute(leave, [machine_id, left.to_string()]), Ok(1));
        }

        /// What the last run said of itself: how many it found out something of and of how many not, whether the source is
        /// switched off, and the words for that.
        fn said(&self) -> Rows {
            self.rows(
                "SELECT concat(observed, ' ', failed, ' ', disabled), message, outcome_code FROM work_fact_run_state
                 WHERE source_id = 'jira.issues'",
            )
        }

        /// The issues that the login has, or had, and which of them the operator does not want to see.
        fn intake(&self) -> Rows {
            self.rows("SELECT link_key, assigned, dismissed_at FROM work_jira_intake ORDER BY link_key")
        }

        /// Everything that a run may write.
        fn written(&self) -> [Rows; 4] {
            [
                "jira_issue_observations",
                "jira_sync_state",
                "work_jira_intake",
                "work_fact_run_state",
            ]
            .map(|table| self.rows(&format!("SELECT * FROM {table}")))
        }
    }

    #[tokio::test]
    async fn a_run_looks_at_every_issue_that_is_named_and_says_how_it_did() {
        let work = Work::new().await;
        work.has(1..=4);
        work.finds(ASSIGNED, [4, 1, 2]);
        work.makes_a_task_of(LinkKind::JiraIssue, &link(3)).await;
        work.makes_a_task_of(LinkKind::PullRequest, "github.com/example/garden#1")
            .await;
        let look = "INSERT INTO pull_request_observations
             (machine_id, host, repository, number, observed_at, outcome, head_ref)
             VALUES (?, 'github.com', 'example/garden', 1, '2026-07-15T09:00:00.000Z', 'observed', 'feat/KEY-2')";
        let machine_id = work.host.machine.of_rows().id;
        assert_eq!(work.store().execute(look, [machine_id]), Ok(1));
        work.lists("one", "feat/KEY-1");
        work.wakes().await;
        let (run, mut progress) = run_of(SOURCE);
        let report = work.source().run(run).await.unwrap();
        // No report shows any of it, so nothing is said to have changed.
        let expected = RunReport {
            input_count: 4,
            output_count: 4,
            ..RunReport::default()
        };
        assert_eq!(report, expected);
        let looks = [
            &["KEY-3", "observed", "To do"][..],
            &["KEY-2", "observed", "To do"],
            &["KEY-1", "observed", "To do"],
            &["KEY-4", "observed", "To do"],
        ];
        assert_eq!(work.looks(), rows(&looks));
        assert_eq!(work.left(), left(["10:00:00"; 2], [3, 2, 1, 4], []));
        let intake = [1, 2, 4].map(link);
        let intake = intake.each_ref().map(|link| [&**link, "1", ""]);
        assert_eq!(work.intake(), rows(&intake.each_ref().map(|row| &row[..])));
        assert_eq!(work.said(), rows(&[&["4 0 0", "", ""]]));
        assert_eq!(work.asked(), ["KEY-1", "KEY-2", "KEY-3", "KEY-4", ASSIGNED]);
        let mut told = Vec::new();
        while let Ok((_, progress)) = progress.try_recv() {
            told.push((progress.phase, progress.completed, progress.total));
        }
        let expected = [
            (ProgressPhase::Discovering, None, None),
            (ProgressPhase::Reading, Some(0), Some(4)),
            (ProgressPhase::Importing, Some(0), Some(4)),
        ];
        assert_eq!(told, expected);
    }

    #[tokio::test]
    async fn a_run_without_anything_to_look_at_says_so() {
        let mut work = Work::new().await;
        for clock in ["10:00:00", "10:02:00"] {
            work.goes_on_at(clock);
            assert_eq!(work.run().await, Ok(RunReport::default()));
            assert_eq!(work.said(), rows(&[&["0 0 0", "", ""]]));
            assert_eq!(work.left(), left([clock, "10:00:00"], [], []));
        }
        // Nothing can have changed.
        assert_eq!(work.asked(), [ASSIGNED, ASSIGNED]);
    }

    #[tokio::test]
    async fn what_a_run_leaves_is_looked_at_by_the_next_one() {
        let work = Work::new().await;
        work.has(1..=22);
        work.finds(ASSIGNED, 1..=22);
        let (run, mut progress) = run_of(SOURCE);
        let report = work.source().run(run).await.unwrap();
        let expected = RunReport {
            input_count: 20,
            output_count: 20,
            warnings: vec![warning("jira-sync-pending", "2 Jira tickets awaiting details.")],
            continues_soon: true,
            ..RunReport::default()
        };
        assert_eq!(report, expected);
        assert_eq!(work.left(), left(["10:00:00"; 2], 1..=22, [21, 22]));
        assert_eq!(
            work.said(),
            rows(&[&["20 0 0", "2 Jira tickets awaiting details.", ""]])
        );
        let mut totals = Vec::new();
        while let Ok((_, progress)) = progress.try_recv() {
            totals.extend(progress.total);
        }
        assert_eq!(totals, [22, 20]);
        work.asked();
        let report = work.run().await.unwrap();
        let expected = RunReport {
            input_count: 2,
            output_count: 2,
            ..RunReport::default()
        };
        assert_eq!(report, expected);
        // Nobody asks what changed in the moment since then.
        assert_eq!(work.asked(), ["KEY-21", "KEY-22", ASSIGNED]);
        let followed = (21..=22).chain(1..=20);
        assert_eq!(work.left(), left(["10:00:00"; 2], followed, []));
        assert_eq!(work.said(), rows(&[&["2 0 0", "", ""]]));
    }

    #[tokio::test]
    async fn only_what_changed_is_looked_at_until_all_are_looked_at_again() {
        let mut work = Work::new().await;
        work.has(1..=3);
        work.finds(ASSIGNED, 1..=3);
        work.run().await.unwrap();
        work.asked();
        work.goes_on_at("10:02:00");
        work.finds(CHANGED, [2]);
        let report = work.run().await.unwrap();
        assert_eq!((report.input_count, report.warnings), (1, Vec::new()));
        let question = r#"changed key IN (KEY-1,KEY-2,KEY-3) AND updated >= "-4m" ORDER BY updated ASC"#;
        assert_eq!(work.asked(), ["KEY-2", ASSIGNED, question]);
        assert_eq!(work.left(), left(["10:02:00", "10:00:00"], 1..=3, []));
        work.goes_on_at("16:00:00");
        work.run().await.unwrap();
        assert_eq!(work.asked(), ["KEY-1", "KEY-2", "KEY-3", ASSIGNED]);
        assert_eq!(work.left(), left(["16:00:00"; 2], 1..=3, []));
    }

    /// The question goes back to the last answer that told all.
    #[tokio::test]
    async fn what_changed_is_asked_again_until_jira_tells_all_of_it() {
        let refused = |status: u16| (json!({ "status": status }), 1);
        let cut = "Jira change search was incomplete; the last complete checkpoint is retained.";
        let odd = "Jira change search scope or response is invalid";
        for ((answer, code), outcome, message, outcome_code) in [
            (
                refused(403),
                "unauthenticated",
                "acli discovery unauthenticated (exit 1)",
                "unauthenticated",
            ),
            (refused(404), "not-found", "acli discovery not-found (exit 1)", ""),
            (refused(500), "network", "acli discovery network (exit 1)", ""),
            ((json!([{ "key": "KEY-9" }]), 0), "invalid", odd, ""),
            (
                (json!({ "issues": [{ "key": "KEY-2" }], "total": 2 }), 0),
                "truncated",
                cut,
                "",
            ),
        ] {
            let mut work = Work::new().await;
            work.has(1..=2);
            work.finds(ASSIGNED, 1..=2);
            work.run().await.unwrap();
            work.goes_on_at("10:02:00");
            work.answers(CHANGED, &answer, code);
            let report = work.run().await.unwrap();
            assert_eq!(warned(&report), [(&*format!("jira-changes-{outcome}"), message)]);
            assert_eq!(work.said(), rows(&[&["0 1 0", message, outcome_code]]));
            assert_eq!(work.left(), left(["10:00:00"; 2], 1..=2, []), "{outcome}");
            work.asked();
            work.goes_on_at("10:04:00");
            work.finds(CHANGED, [1]);
            work.run().await.unwrap();
            let question = r#"changed key IN (KEY-1,KEY-2) AND updated >= "-6m" ORDER BY updated ASC"#;
            assert_eq!(work.asked(), ["KEY-1", ASSIGNED, question], "{outcome}");
            assert_eq!(work.left(), left(["10:04:00", "10:00:00"], 1..=2, []));
        }
    }

    #[tokio::test]
    async fn only_a_search_that_found_all_says_which_issues_are_not_named_any_more() {
        let left_out = "Jira candidate discovery is incomplete; additional issues may be omitted.";
        for (answer, code, followed, still_assigned, told, said) in [
            (json!([{ "key": "KEY-1" }]), 0, 1, "0", None, "0 0 0"),
            (
                json!({ "issues": [{ "key": "KEY-1" }], "total": 2 }),
                0,
                2,
                "1",
                Some(("jira-issues-truncated", left_out)),
                "0 0 0",
            ),
            (
                json!({ "status": 401 }),
                1,
                2,
                "1",
                Some((
                    "jira-discovery-unauthenticated",
                    "acli discovery unauthenticated (exit 1)",
                )),
                "0 1 0",
            ),
            (
                json!({ "status": 500 }),
                1,
                2,
                "1",
                Some(("jira-discovery-network", "acli discovery network (exit 1)")),
                "0 1 0",
            ),
            (
                json!({}),
                0,
                2,
                "1",
                Some((
                    "jira-discovery-invalid",
                    "acli returned an unexpected issue search shape",
                )),
                "0 1 0",
            ),
        ] {
            let mut work = Work::new().await;
            work.has(1..=2);
            work.finds(ASSIGNED, 1..=2);
            work.run().await.unwrap();
            work.goes_on_at("10:02:00");
            work.answers(ASSIGNED, &answer, code);
            let report = work.run().await.unwrap();
            assert_eq!(warned(&report), Vec::from_iter(told), "{answer}");
            assert_eq!(
                work.left(),
                left(["10:02:00", "10:00:00"], 1..=followed, []),
                "{answer}"
            );
            let [first, second] = [1, 2].map(link);
            let intake = rows(&[&[&first, "1", ""], &[&second, still_assigned, ""]]);
            assert_eq!(work.intake(), intake, "{answer}");
            let message = told.map_or("", |(_, message)| message);
            let outcome_code = if answer["status"] == 401 { "unauthenticated" } else { "" };
            assert_eq!(work.said(), rows(&[&[said, message, outcome_code]]));
        }
    }

    /// The links are those of one task, which has more than one run reads.
    #[tokio::test]
    async fn that_tasks_name_more_than_is_read_is_told() {
        for (kind, start, looked_at) in [
            ("jira-issue", "jira:default/KEY-", 20),
            ("pull-request", "github.com/example/garden#", 1),
        ] {
            let work = Work::new().await;
            let task = work.makes_a_task_of(LinkKind::JiraIssue, &link(1)).await;
            let more =
                "WITH RECURSIVE more (number) AS (SELECT 2 UNION ALL SELECT number + 1 FROM more WHERE number < 202)
                 INSERT INTO work_thread_links (link_id, thread_id, kind, link_key, provenance, created_at)
                 SELECT format('00000000-0000-4000-8000-%012d', number), ?, ?, ? || number, 'user',
                   '2026-07-15T09:00:00.000Z' FROM more";
            assert_eq!(work.store().execute(more, [&*task, kind, start]), Ok(201));
            let report = work.run().await.unwrap();
            assert_eq!(report.input_count, looked_at);
            assert_eq!(warned(&report).last().unwrap().0, "jira-issues-truncated", "{kind}");
        }
    }

    /// It waits for its cadence otherwise. That it left something is no reason to go on while nobody has an answer.
    #[tokio::test]
    async fn a_run_goes_on_soon_unless_something_keeps_it_from_an_answer() {
        type Hindrance<'a> = &'a dyn Fn(&Work);
        let each =
            |refuse: fn(&Work, &str)| move |work: &Work| (1..=21).for_each(|number| refuse(work, &issue(number)));
        let unreadable = |work: &Work, name: &str| work.answers(name, &json!([]), 0);
        let hindrances: [(&str, Hindrance<'_>, bool); 10] = [
            ("nothing is wrong", &|_| {}, true),
            ("one is not there", &|work| work.refuses("KEY-1", 404), true),
            ("one cannot be read", &|work| unreadable(work, "KEY-1"), true),
            ("none can be read", &each(unreadable), false),
            ("Jira has no answer for one", &|work| work.refuses("KEY-1", 500), false),
            (
                "nobody is signed in",
                &each(|work, name| work.refuses(name, 401)),
                false,
            ),
            (
                "nobody knows whose they are",
                &|work| work.refuses(ASSIGNED, 500),
                false,
            ),
            (
                "not all are found",
                &|work| work.answers(ASSIGNED, &json!({ "issues": [], "total": 1 }), 0),
                true,
            ),
            ("nobody knows what changed", &|work| work.refuses(CHANGED, 500), false),
            (
                "more changed than is told",
                &|work| work.answers(CHANGED, &json!({ "issues": [], "total": 1 }), 0),
                false,
            ),
        ];
        for (name, hinder, continues_soon) in hindrances {
            let work = Work::new().await;
            work.has(1..=21);
            work.finds(ASSIGNED, 1..=21);
            // Long enough ago to ask what changed.
            work.leaves(&left(["09:50:00", "09:00:00"], 1..=21, 1..=21));
            hinder(&work);
            let report = work.run().await.unwrap();
            assert_eq!(report.input_count, 20, "{name}");
            assert_eq!(report.continues_soon, continues_soon, "{name}");
        }
    }

    #[tokio::test]
    async fn each_look_that_shows_nothing_is_told_and_taken_again_unless_there_is_no_issue() {
        let mut work = Work::new().await;
        work.has(1..=5);
        work.refuses("KEY-2", 404);
        work.refuses("KEY-3", 500);
        work.answers("KEY-4", &json!([]), 0);
        work.finds(ASSIGNED, 1..=4);
        let report = work.run().await.unwrap();
        let [details, pending] = ["Jira detail reads failed: 2.", "2 Jira tickets awaiting details."];
        let expected = [("jira-details-incomplete", details), ("jira-sync-pending", pending)];
        assert_eq!(warned(&report), expected);
        assert_eq!((report.input_count, report.output_count), (4, 4));
        let looks = [
            &["KEY-1", "observed", "To do"][..],
            &["KEY-2", "not-found", ""],
            &["KEY-3", "network", ""],
            &["KEY-4", "invalid", ""],
        ];
        assert_eq!(work.looks(), rows(&looks));
        assert_eq!(work.said(), rows(&[&["1 2 0", &format!("{pending} {details}"), ""]]));
        assert_eq!(work.left(), left(["10:00:00"; 2], 1..=4, [3, 4]));

        // One that nobody has tried yet comes first.
        work.goes_on_at("10:02:00");
        work.finds(ASSIGNED, 1..=5);
        work.has([3]);
        let report = work.run().await.unwrap();
        let expected = [
            ("jira-details-incomplete", "Jira detail reads failed: 1."),
            ("jira-sync-pending", "1 Jira ticket awaiting details."),
        ];
        assert_eq!(warned(&report), expected);
        let looks = [
            &["KEY-5", "observed", "To do"][..],
            &["KEY-3", "observed", "To do"],
            &["KEY-4", "invalid", ""],
        ];
        assert_eq!(work.looks()[4..], rows(&looks));
        assert_eq!(work.left(), left(["10:02:00", "10:00:00"], [3, 4, 1, 2, 5], [4]));
    }

    #[tokio::test]
    async fn an_issue_in_a_status_of_somebody_else_is_marked() {
        let work = Work::new().await;
        work.configure(&json!({ "handedOffStatuses": [" In review ", "ÜBERGEBEN"] }));
        for (number, status) in (1..).zip(["IN REVIEW", "übergeben ", "Review"]) {
            work.shows(number, status, "00:00:00");
        }
        work.answers("KEY-4", &json!({ "fields": { "summary": "Peas" } }), 0);
        work.finds(ASSIGNED, 1..=4);
        work.run().await.unwrap();
        let marked = "SELECT issue_key, handed_off FROM jira_issue_observations ORDER BY id";
        let expected = rows(&[&["KEY-1", "1"], &["KEY-2", "1"], &["KEY-3", ""], &["KEY-4", ""]]);
        assert_eq!(work.rows(marked), expected);
    }

    /// Of the second one no look from the time of the wait says that it had another status before.
    #[tokio::test]
    async fn a_task_that_waits_is_followed_again_once_a_look_shows_another_status() {
        let mut work = Work::new().await;
        work.has(1..=2);
        let one = work.makes_a_task_of(LinkKind::JiraIssue, &link(1)).await;
        let other = work.makes_a_task_of(LinkKind::JiraIssue, &link(2)).await;
        work.waits_for(&one, 1).await;
        work.run().await.unwrap();
        work.goes_on_at("10:01:00");
        work.waits_for(&other, 2).await;
        work.goes_on_at("10:04:00");
        for number in [1, 2] {
            work.shows(number, "Done", "10:03:00");
        }
        work.finds(CHANGED, 1..=2);
        let report = work.run().await.unwrap();
        let message = "Stored observations cannot prove a status change for 1 identified waits; they remain waiting.";
        assert_eq!(warned(&report), [("jira-wait-unproven", message)]);
        let tasks = "SELECT title, follow_state, waiting_for FROM work_threads ORDER BY title";
        let [first, second] = [1, 2].map(link);
        let expected = [&[&*first, "following", ""], &[&*second, "waiting", "An answer"]];
        assert_eq!(work.rows(tasks), rows(&expected.map(|row| &row[..])));
        assert_eq!(work.said(), rows(&[&["2 0 0", message, ""]]));
    }

    #[tokio::test]
    async fn what_the_operator_does_while_jira_answers_stays() {
        let mut work = Work::new().await;
        work.has(1..=5);
        work.finds(ASSIGNED, [5]);
        let mut tasks = Vec::new();
        for number in 1..=4 {
            let task = work.makes_a_task_of(LinkKind::JiraIssue, &link(number)).await;
            work.waits_for(&task, number).await;
            tasks.push(task);
        }
        work.run().await.unwrap();
        work.goes_on_at("10:04:00");
        for number in 1..=4 {
            work.shows(number, "Done", "10:03:00");
        }
        work.finds(CHANGED, 1..=4);
        work.holds("KEY-4");
        let (run, _progress) = run_of(SOURCE);
        let mut running = work.source().run(run);
        work.until_held(1, &mut running).await;
        work.sets(&tasks[0], FollowState::Done, None).await;
        work.sets(&tasks[1], FollowState::Following, None).await;
        work.sets(&tasks[2], FollowState::Following, None).await;
        work.waits_for(&tasks[2], 3).await;
        let dismiss = |command_id| WorkThreadCommand::DismissIntake {
            command_id,
            dismissed: true,
            key: link(5),
        };
        work.does(dismiss).await;
        work.lets_go("KEY-4");
        assert_eq!(running.await.unwrap().warnings, []);
        let of_tasks = "SELECT title, follow_state, follow_revision, json_extract(waiting_on_json, '$.since')
             FROM work_threads ORDER BY title";
        let (now, links) = (time("10:04:00"), [1, 2, 3, 4, 5].map(link));
        let expected = [
            [&*links[0], "done", "3", ""],
            [&links[1], "following", "3", ""],
            [&links[2], "waiting", "4", &now],
            // Nobody touched this one, whose wait is over.
            [&links[3], "following", "3", ""],
        ];
        assert_eq!(work.rows(of_tasks), rows(&expected.each_ref().map(|row| &row[..])));
        assert_eq!(work.intake(), rows(&[&[&links[4], "1", &now]]));
    }

    /// At each question that a run has, and while it looks at several issues at once.
    #[tokio::test]
    async fn a_run_that_is_stopped_while_it_asks_writes_nothing_more_and_ends_what_it_started() {
        for held in [&[ASSIGNED][..], &[CHANGED], &["KEY-1", "KEY-2", "KEY-3"]] {
            let mut work = Work::new().await;
            work.has(1..=3);
            work.finds(ASSIGNED, 1..=3);
            work.run().await.unwrap();
            work.goes_on_at("10:02:00");
            work.finds(CHANGED, 1..=3);
            for number in 1..=3 {
                work.shows(number, "Done", "10:01:00");
            }
            for name in held {
                work.holds(name);
            }
            let (run, _progress) = run_of(SOURCE);
            let cancellation = run.cancellation.clone();
            let mut running = work.source().run(run);
            let processes = work.until_held(held.len(), &mut running).await;
            let written = work.written();
            cancellation.cancel();
            assert_eq!(running.await, Err(RunFailure::Stopped), "{held:?}");
            for process in processes {
                assert_eq!(test_kill_process(process), Err(Errno::SRCH), "{held:?}");
            }
            assert_eq!(work.written(), written, "{held:?}");
            // The next one finds out what this one did not.
            for name in held {
                work.lets_go(name);
            }
            work.run().await.unwrap();
            let looks = [1, 2, 3].map(issue);
            let looks = looks.each_ref().map(|key| [&**key, "observed", "Done"]);
            assert_eq!(
                work.looks()[3..],
                rows(&looks.each_ref().map(|look| &look[..])),
                "{held:?}"
            );
            assert_eq!(work.left(), left(["10:02:00", "10:00:00"], 1..=3, []));
        }
    }

    /// By then Jira is only asked what changed after the question of the run that was given up. `tests/live/issues.rs` has
    /// engines that are killed.
    #[tokio::test]
    async fn what_a_run_that_was_given_up_had_not_looked_at_is_looked_at_by_the_next_one() {
        let mut work = Work::new().await;
        work.has(1..=5);
        work.finds(ASSIGNED, 1..=5);
        work.run().await.unwrap();
        work.goes_on_at("10:02:00");
        work.finds(CHANGED, [2, 4]);
        for number in [2, 4] {
            work.shows(number, "Done", "10:01:00");
        }
        work.holds("KEY-4");
        let (run, _progress) = run_of(SOURCE);
        let mut running = work.source().run(run);
        let processes = work.until_held(1, &mut running).await;
        drop(running);
        let is_over = async {
            while test_kill_process(processes[0]) != Err(Errno::SRCH) {
                tokio::time::sleep(Duration::from_millis(1)).await;
            }
        };
        tokio::time::timeout(Duration::from_secs(5), is_over).await.unwrap();
        assert_eq!(work.left(), left(["10:02:00", "10:00:00"], 1..=5, [2, 4]));

        work.lets_go("KEY-4");
        work.asked();
        work.goes_on_at("10:06:00");
        work.finds(CHANGED, []);
        work.run().await.unwrap();
        let question = r#"changed key IN (KEY-2,KEY-4,KEY-1,KEY-3,KEY-5) AND updated >= "-6m" ORDER BY updated ASC"#;
        assert_eq!(work.asked(), ["KEY-2", "KEY-4", ASSIGNED, question]);
        let looks = rows(&[&["KEY-2", "observed", "Done"], &["KEY-4", "observed", "Done"]]);
        assert_eq!(work.looks()[5..], looks);
    }

    #[tokio::test]
    async fn a_run_that_is_stopped_while_the_import_waits_stores_no_look() {
        let work = Work::new().await;
        work.has([1]);
        work.finds(ASSIGNED, [1]);
        let (run, mut progress) = run_of(SOURCE);
        let cancellation = run.cancellation.clone();
        let mut running = work.source().run(run);
        let turn = work.machine.until_it_imports(&mut running, &mut progress).await;
        cancellation.cancel();
        turn.end().await;
        assert_eq!(running.await, Err(RunFailure::Stopped));
        assert_eq!((work.looks(), work.intake(), work.said()), Default::default());
        assert_eq!(work.left(), left(["10:00:00"; 2], [1], [1]));
    }

    /// Jira has said what changed by then, and the store is busy with something else.
    #[tokio::test]
    async fn a_run_that_is_stopped_before_it_remembers_what_is_left_leaves_what_the_last_one_did() {
        let mut work = Work::new().await;
        work.has([1]);
        work.finds(ASSIGNED, [1]);
        work.run().await.unwrap();
        work.goes_on_at("10:02:00");
        work.finds(CHANGED, [1]);
        work.holds(CHANGED);
        let (run, _progress) = run_of(SOURCE);
        let cancellation = run.cancellation.clone();
        let mut running = work.source().run(run);
        let processes = work.until_held(1, &mut running).await;
        let written = work.written();
        let turn = work.machine.turn().await;
        work.lets_go(CHANGED);
        // It goes on as soon as the process is gone.
        let mut rounds = 0;
        while rounds < 10 {
            assert!(poll!(&mut running).is_pending());
            tokio::time::sleep(Duration::from_millis(1)).await;
            rounds += u32::from(test_kill_process(processes[0]).is_err());
        }
        cancellation.cancel();
        turn.end().await;
        assert_eq!(running.await, Err(RunFailure::Stopped));
        assert_eq!(work.written(), written);
    }

    /// The page of Work shows what a run says of itself, in another order than the state of the source.
    #[tokio::test]
    async fn all_that_may_go_wrong_is_told_in_its_order() {
        let mut work = Work::new().await;
        work.goes_on_at("10:02:00");
        work.leaves(&left(["10:00:00"; 2], 101..=600, []));
        work.refuses(ASSIGNED, 500);
        work.refuses(CHANGED, 401);
        // Jira says nothing of the others. More tasks wait for this one than a run reads, and nobody can read what Claude
        // Desktop names.
        work.shows(1, "Done", "10:01:30");
        let (machine_id, link, since) = (work.host.machine.of_rows().id, link(1), time("10:01:00"));
        let wait = json!({ "kind": "jira-update", "linkKey": link, "since": since });
        let waiting = format!(
            "WITH RECURSIVE task (number) AS (SELECT 1 UNION ALL SELECT number + 1 FROM task WHERE number < 501)
             INSERT INTO work_threads (thread_id, machine_id, title, origin, follow_state, follow_revision, waiting_for,
               waiting_on_json, created_at, updated_at, last_activity_at)
             SELECT format('00000000-0000-4000-8000-%012d', number), '{machine_id}', 'Peas', 'user', 'waiting', 1,
               'An answer', '{wait}', '{since}', '{since}', '{since}' FROM task;
             INSERT INTO work_thread_links (link_id, thread_id, kind, link_key, provenance, created_at)
             SELECT thread_id, thread_id, 'jira-issue', '{link}', 'user', '{since}' FROM work_threads;
             ALTER TABLE claude_desktop_sessions RENAME TO away;"
        );
        work.store().execute_batch(&waiting).unwrap();
        let report = work.run().await.unwrap();
        let (network, login) = (
            "acli discovery network (exit 1)",
            "acli discovery unauthenticated (exit 1)",
        );
        let scope = "Jira synchronization scope exceeds 500 tickets; additional tickets may be omitted.";
        let desktop =
            "Claude Desktop sessions could not be read; only served and injected inputs were observed this run.";
        let [details, pending] = ["Jira detail reads failed: 19.", "499 Jira tickets awaiting details."];
        let more_waits = "Some identified waits exceeded the bounded transition read and remain waiting.";
        let waits = "Stored observations cannot prove a status change for 500 identified waits; they remain waiting.";
        let expected = [
            ("jira-discovery-network", network),
            ("jira-scope-truncated", scope),
            ("jira-changes-unauthenticated", login),
            ("jira-details-incomplete", details),
            ("desktop-sessions-unread", desktop),
            ("work-thread-waits-truncated", more_waits),
            ("jira-wait-unproven", waits),
            ("jira-sync-pending", pending),
        ];
        assert_eq!(warned(&report), expected);
        let message = [pending, network, scope, login, details, more_waits, waits].join(" ");
        assert_eq!(work.said(), rows(&[&["1 22 0", &message, "unauthenticated"]]));
    }

    /// Everything is looked at again instead.
    #[tokio::test]
    async fn that_nobody_can_read_what_the_last_run_left_is_no_failure() {
        let work = Work::new().await;
        work.has([1]);
        work.refuses("KEY-2", 500);
        work.answers(
            ASSIGNED,
            &json!({ "issues": [{ "key": "KEY-1" }, { "key": "KEY-2" }], "total": 3 }),
            0,
        );
        work.leaves(&json!("nothing"));
        let report = work.run().await.unwrap();
        let reset = "The stored Jira synchronization checkpoint could not be read; a full check runs and replaces it.";
        let [details, pending] = ["Jira detail reads failed: 1.", "1 Jira ticket awaiting details."];
        let left_out = "Jira candidate discovery is incomplete; additional issues may be omitted.";
        let expected = [
            ("jira-checkpoint-reset", reset),
            ("jira-details-incomplete", details),
            ("jira-sync-pending", pending),
            ("jira-issues-truncated", left_out),
        ];
        assert_eq!(warned(&report), expected);
        assert_eq!(work.asked(), ["KEY-1", "KEY-2", ASSIGNED]);
        let message = [left_out, pending, reset, details].join(" ");
        assert_eq!(work.said(), rows(&[&["1 1 0", &message, ""]]));
        assert_eq!(work.left(), left(["10:00:00"; 2], [1, 2], [2]));
    }

    #[tokio::test]
    async fn a_run_goes_on_soon_although_nobody_can_read_what_the_last_one_left() {
        let work = Work::new().await;
        work.has(1..=21);
        work.finds(ASSIGNED, 1..=21);
        work.leaves(&json!({ "knownKeys": [] }));
        let report = work.run().await.unwrap();
        assert_eq!(warned(&report)[0].0, "jira-checkpoint-reset");
        assert!(report.continues_soon);
    }

    #[tokio::test]
    async fn nobody_is_asked_when_the_configuration_says_so() {
        let work = Work::new().await;
        work.configure(&json!({ "enabled": false }));
        assert!(work.source().detect().is_detected());
        assert_eq!(
            work.run().await,
            Err(RunFailure::Unavailable(ReasonCode::PolicyDisabled, SWITCHED_OFF))
        );
        assert_eq!(work.said(), rows(&[&["0 0 1", SWITCHED_OFF, ""]]));
        assert_eq!(work.asked(), Vec::<String>::new());
    }

    #[tokio::test]
    async fn a_run_that_is_stopped_says_nothing_of_the_source_that_is_switched_off() {
        let work = Work::new().await;
        work.configure(&json!({ "enabled": false }));
        let (run, _progress) = run_of(SOURCE);
        run.cancellation.cancel();
        assert_eq!(work.source().run(run).await, Err(RunFailure::Stopped));
        assert_eq!(work.said(), Rows::new());
    }

    #[tokio::test]
    async fn a_configuration_that_cannot_be_read_is_told_and_nothing_is_written() {
        let work = Work::new().await;
        work.configure(&json!({ "enabled": "yes" }));
        assert_eq!(work.source().detect().availability, Availability::Misconfigured);
        let refused = Cause::new("LocalHistoryError").with_operation("readAiUsageConfig");
        assert_eq!(work.run().await, Err(RunFailure::Misconfigured(refused)));
        assert_eq!((work.written(), work.asked()), Default::default());
    }

    #[tokio::test]
    async fn a_machine_without_acli_is_told_so() {
        let work = Work::new().await;
        assert!(work.source().detect().is_detected());
        // Without it nobody asks what the configuration says.
        work.configure(&json!({ "enabled": "yes" }));
        fs::remove_file(work.file("acli")).unwrap();
        let missing = "The Atlassian CLI (acli) was not found on PATH, so Jira issues cannot be observed.";
        let expected = Detection {
            availability: Availability::NotDetected,
            reason: Reason {
                code: ReasonCode::InputMissing,
                message: Some(missing.to_owned()),
            },
        };
        assert_eq!(work.source().detect(), expected);
        let gone = RunFailure::Unavailable(ReasonCode::InputMissing, missing);
        assert_eq!(work.run().await, Err(gone));
        assert_eq!(work.said(), rows(&[&["0 0 1", "acli not installed", ""]]));
    }

    /// Nobody can start it, so it is not there. What could not be read of Claude Desktop is told all the same.
    #[tokio::test]
    async fn an_acli_that_cannot_be_started_is_none() {
        for (table, unread) in [
            ("claude_desktop_sessions", desktop_targets::unread()),
            ("pull_request_observations", desktop_targets::merged_unread()),
        ] {
            let mut work = Work::new().await;
            work.lists_with("one", "feat/KEY-1", &[1]);
            work.wakes().await;
            fs::create_dir(work.machine.path("elsewhere")).unwrap();
            let program = work.machine.path("elsewhere/acli");
            fs::write(&program, "#!/nowhere/sh\n").unwrap();
            fs::set_permissions(program, Permissions::from_mode(0o755)).unwrap();
            work.host = work.machine.with_programs("elsewhere");
            work.loses(table);
            let report = work.run().await.unwrap();
            let expected = RunReport {
                warnings: vec![unread],
                unavailable: Some((ReasonCode::InputMissing, "acli not installed")),
                ..RunReport::default()
            };
            assert_eq!(report, expected);
            assert_eq!(work.said(), rows(&[&["0 0 1", "acli not installed", ""]]));
            assert_eq!(work.rows("SELECT * FROM jira_sync_state"), Rows::new());
        }
    }

    /// The issues that it names are looked at all the same. Nobody asks when it names no pull request.
    #[tokio::test]
    async fn that_nobody_knows_which_pull_requests_of_claude_desktop_were_merged_is_told() {
        for (pull_requests, expected) in [(&[][..], vec![]), (&[1, 2], vec![desktop_targets::merged_unread()])] {
            let work = Work::new().await;
            work.has([1]);
            work.lists_with("one", "feat/KEY-1", pull_requests);
            work.wakes().await;
            work.loses("pull_request_observations");
            let report = work.run().await.unwrap();
            assert_eq!(report.warnings, expected);
            assert_eq!(work.looks(), rows(&[&["KEY-1", "observed", "To do"]]));
            // It is nothing that the page of Work shows, nor that keeps the source from being woken.
            assert_eq!(work.said(), rows(&[&["1 0 0", "", ""]]));
            work.lists_with("one", "feat/KEY-1", &[1, 3]);
            assert!(!work.wakes().await.contains(&SOURCE));
        }
    }

    #[tokio::test]
    async fn an_acli_that_goes_away_during_a_run_leaves_everything_to_the_next_one() {
        let work = Work::new().await;
        work.finds(ASSIGNED, 1..=2);
        work.holds(ASSIGNED);
        let (run, _progress) = run_of(SOURCE);
        let mut running = work.source().run(run);
        work.until_held(1, &mut running).await;
        fs::remove_file(work.file("acli")).unwrap();
        work.lets_go(ASSIGNED);
        let report = running.await.unwrap();
        let expected = RunReport {
            input_count: 2,
            output_count: 2,
            warnings: vec![warning("jira-sync-pending", "2 Jira tickets awaiting details.")],
            unavailable: Some((ReasonCode::InputMissing, "acli not installed")),
            ..RunReport::default()
        };
        assert_eq!(report, expected);
        assert_eq!(
            work.looks(),
            rows(&[&["KEY-1", "disabled", ""], &["KEY-2", "disabled", ""]])
        );
        assert_eq!(work.said(), rows(&[&["0 0 1", "acli not installed", ""]]));
        assert_eq!(work.left(), left(["10:00:00"; 2], 1..=2, 1..=2));
    }

    #[tokio::test]
    async fn only_an_issue_that_no_run_knew_wakes_the_source() {
        const OTHERS: [SourceId; 2] = [SourceId::CheckoutsStatus, SourceId::GithubPullRequests];
        const ALL: [SourceId; 3] = [OTHERS[0], OTHERS[1], SOURCE];
        let work = Work::new().await;
        work.lists("one", "feat/KEY-1");
        // Nobody looked at any before the first run.
        assert_eq!(work.wakes().await, ALL);
        work.run().await.unwrap();
        work.lists("two", "fix/KEY-1");
        assert_eq!(work.wakes().await, OTHERS);
        work.lists("two", "fix/KEY-2");
        assert_eq!(work.wakes().await, ALL);
        // A run that fails may have looked at none.
        work.loses("work_fact_run_state");
        assert!(matches!(work.run().await, Err(RunFailure::Failed(_))));
        work.lists("one", "feat/KEY-2");
        assert_eq!(work.wakes().await, ALL);
    }
}
