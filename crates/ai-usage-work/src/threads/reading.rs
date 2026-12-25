//! What is left of a task, whose turn it is and since when. The counterpart of `work-thread-situation.ts` of
//! `packages/report-core`.
//!
//! Facts can suggest that a task is over. Only the operator ends it.

use std::collections::HashSet;
use std::sync::LazyLock;

use ai_usage_domain::instant::Instant;
use ai_usage_domain::work_fact::{
    CheckoutObservation, CheckoutOutcome, Mergeable, Observation, PullRequestChecks, PullRequestObservation,
    PullRequestRole, PullRequestState, StatusCategory,
};
use ai_usage_domain::work_reading::{
    RemainderKind, RemainderSource, RequestEvidence, TaskAction, TaskBand, TaskHint, TaskSource, TaskSourceState,
    Verdict, WaitBasis,
};
use ai_usage_domain::work_thread::{FollowState, LinkKind, TaskIntent};
use regex::Regex;

use super::requests::Request;
use super::{Fact, MarkOf, STALE_AFTER_MS, SourceStatus, Task};

/// Computed for each answer, and never stored.
#[derive(Clone, Debug)]
pub struct Reading {
    pub band: TaskBand,
    pub situation: Situation,
    pub waits_since: WaitsSince,
}

#[derive(Clone, Debug)]
pub struct Situation {
    pub hint: TaskHint,
    pub reason: Reason,
    pub action: TaskAction,
    pub remainders: Vec<Remainder>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Reason {
    /// The first remainder of this kind.
    Left(RemainderKind),
    /// Something else than a remainder.
    Other(Verdict),
}

/// Something that is left to do, or that is not known.
#[derive(Clone, Debug)]
pub struct Remainder {
    /// The key of what it is about.
    pub key: String,
    pub observed_at: Option<Instant>,
    pub source: RemainderSource,
    pub what: Left,
}

#[derive(Clone, Debug)]
pub enum Left {
    Request(Box<Request>),
    LocalFiles {
        modified: Option<u64>,
        staged: Option<u64>,
        untracked: Option<u64>,
    },
    UnpushedCommits(u64),
    /// As GitHub counts them. An ordinary comment is none.
    UnresolvedThreads(u64),
    MergeConflict {
        base: Option<String>,
    },
    BehindBase {
        base: Option<String>,
    },
    /// The last look failed, and how.
    Unavailable(&'static str),
    FailingChecks,
    PendingChecks,
    ChangesRequested,
    ReviewRequested,
    TeamReviewRequested,
    AwaitingReview,
    DraftPullRequest,
    ReadyToMerge,
    OpenPullRequest,
    JiraOpen,
    JiraAfterMerge,
    Stale,
    Unknown,
}

impl Left {
    fn request(&self) -> Option<&Request> {
        if let Self::Request(request) = self {
            return Some(request);
        }
        None
    }
}

impl Remainder {
    pub const fn kind(&self) -> RemainderKind {
        match &self.what {
            Left::Request(_) => RemainderKind::NativeRequest,
            Left::LocalFiles { .. } => RemainderKind::LocalFiles,
            Left::UnpushedCommits(_) => RemainderKind::UnpushedCommits,
            Left::UnresolvedThreads(_) => RemainderKind::UnresolvedThreads,
            Left::MergeConflict { .. } => RemainderKind::MergeConflict,
            Left::BehindBase { .. } => RemainderKind::BehindBase,
            Left::Unavailable(_) => RemainderKind::Unavailable,
            Left::FailingChecks => RemainderKind::FailingChecks,
            Left::PendingChecks => RemainderKind::PendingChecks,
            Left::ChangesRequested => RemainderKind::ChangesRequested,
            Left::ReviewRequested => RemainderKind::ReviewRequested,
            Left::TeamReviewRequested => RemainderKind::TeamReviewRequested,
            Left::AwaitingReview => RemainderKind::AwaitingReview,
            Left::DraftPullRequest => RemainderKind::DraftPullRequest,
            Left::ReadyToMerge => RemainderKind::ReadyToMerge,
            Left::OpenPullRequest => RemainderKind::OpenPullRequest,
            Left::JiraOpen => RemainderKind::JiraOpen,
            Left::JiraAfterMerge => RemainderKind::JiraAfterMerge,
            Left::Stale => RemainderKind::Stale,
            Left::Unknown => RemainderKind::Unknown,
        }
    }
}

/// When the wait of now began.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct WaitsSince {
    pub at: Instant,
    pub basis: WaitBasis,
}

/// How the pull requests of a task ended.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum Settled {
    /// At least one of them was merged.
    Merged,
    Closed,
}

pub(super) fn read(task: &Task, sources: &[SourceStatus], now: Instant) -> Reading {
    let mut remainders = remainders(task, now);
    remainders.extend(of_session_source(task, sources, now));
    let situation = situation(task, remainders);
    let waits_since = waits_since(task, &situation);
    Reading {
        band: band(task, &situation, waits_since.at, now),
        situation,
        waits_since,
    }
}

const fn is_stale(at: Instant, now: Instant) -> bool {
    now.ms() - at.ms() > STALE_AFTER_MS
}

/// The remainders about one thing of one source.
struct About<'task> {
    key: &'task str,
    source: RemainderSource,
    remainders: &'task mut Vec<Remainder>,
}

impl About<'_> {
    fn left(&mut self, observed_at: Option<Instant>, what: Left) {
        self.remainders.push(Remainder {
            key: self.key.to_owned(),
            observed_at,
            source: self.source,
            what,
        });
    }

    /// The last look that found something. What was wrong with the last look, or with the age of that one, is left.
    fn observed<'fact, T: Observation>(&mut self, fact: &'fact Fact<T>, now: Instant) -> Option<&'fact T> {
        match fact.last() {
            None => self.left(None, Left::Unknown),
            Some(last) if !last.is_observed() => {
                self.left(Some(last.observed_at()), Left::Unavailable(last.outcome()));
            }
            Some(_) => {}
        }
        let observed = fact.observed()?;
        if is_stale(observed.observed_at(), now) {
            self.left(Some(observed.observed_at()), Left::Stale);
        }
        Some(observed)
    }
}

fn remainders(task: &Task, now: Instant) -> Vec<Remainder> {
    let mut remainders: Vec<Remainder> = requests_of(task)
        .map(|request| Remainder {
            key: request.key.clone(),
            observed_at: Some(request.asked_at),
            source: RemainderSource::Sessions,
            what: Left::Request(Box::new(request.clone())),
        })
        .collect();
    let unknown = |key: &str, source| Remainder {
        key: key.to_owned(),
        observed_at: None,
        source,
        what: Left::Unknown,
    };
    if !task.are_requests_whole {
        remainders.push(unknown(&task.thread.id, RemainderSource::Sessions));
    }
    of_checkouts(task, now, &mut remainders);
    of_pull_requests(task, now, &mut remainders);
    of_jira_issues(task, now, &mut remainders);
    // Everything else that is linked has a fact, even where nobody looked yet.
    let branches = task.links.iter().filter(|link| link.kind == LinkKind::Branch);
    remainders.extend(
        branches
            .filter(|link| !task.checkouts.iter().any(|checkout| checkout.fact.key == link.key))
            .map(|link| unknown(&link.key, RemainderSource::Local)),
    );
    // One that another linked Session started is among those that were started. So the numbers can tell that one is
    // missing, and not which.
    let linked = task.links.iter().filter(|link| link.kind == LinkKind::Session).count();
    if linked as u64 > task.session_count + task.delegated_count {
        remainders.push(unknown(&task.thread.id, RemainderSource::Sessions));
    }
    remainders
}

/// Whether a directory held work that is nowhere else.
fn held_work(observed: &CheckoutObservation) -> bool {
    let counts = [observed.modified, observed.staged, observed.untracked, observed.ahead];
    observed.is_dirty == Some(true) || counts.into_iter().flatten().any(|count| count > 0)
}

fn of_checkouts(task: &Task, now: Instant, remainders: &mut Vec<Remainder>) {
    for fact in task.checkouts.iter().map(|checkout| &checkout.fact) {
        let mut about = About {
            key: &fact.key,
            source: RemainderSource::Local,
            remainders,
        };
        let is_gone = |last: &&CheckoutObservation| last.outcome == CheckoutOutcome::Missing;
        if let Some(gone) = fact.last().filter(is_gone) {
            // That it is gone was found, so what it held before is history. Only where the work went is not known.
            if fact.observed().is_some_and(held_work) {
                about.left(Some(gone.observed_at), Left::Unavailable(gone.outcome.as_str()));
            }
            continue;
        }
        let Some(observed) = about.observed(fact, now) else {
            continue;
        };
        let at = Some(observed.observed_at);
        let CheckoutObservation {
            modified,
            staged,
            untracked,
            ahead,
            is_dirty,
            ..
        } = *observed;
        let files = [modified, staged, untracked];
        if is_dirty == Some(true) || files.into_iter().flatten().any(|count| count > 0) {
            about.left(
                at,
                Left::LocalFiles {
                    modified,
                    staged,
                    untracked,
                },
            );
        }
        if let Some(ahead) = ahead.filter(|ahead| *ahead > 0) {
            about.left(at, Left::UnpushedCommits(ahead));
        }
        if is_dirty.is_none() || ahead.is_none() || files.contains(&None) {
            about.left(at, Left::Unknown);
        }
    }
}

fn of_pull_requests(task: &Task, now: Instant, remainders: &mut Vec<Remainder>) {
    for fact in &task.pull_requests {
        let mut about = About {
            key: &fact.key,
            source: RemainderSource::Github,
            remainders,
        };
        let Some(observed) = about.observed(fact, now) else {
            continue;
        };
        let at = Some(observed.observed_at);
        match observed.state {
            None => about.left(at, Left::Unknown),
            Some(PullRequestState::Merged | PullRequestState::Closed) => {}
            Some(PullRequestState::Open) => {
                for what in of_open(observed) {
                    about.left(at, what);
                }
            }
        }
    }
}

/// What is left of a pull request that is open.
fn of_open(observed: &PullRequestObservation) -> Vec<Left> {
    // The conflicts, the checks and the draft of somebody else are the work of that person.
    match observed.role {
        Some(PullRequestRole::ReviewRequested) => return vec![Left::ReviewRequested],
        Some(PullRequestRole::TeamReviewRequested) => return vec![Left::TeamReviewRequested],
        Some(PullRequestRole::Author) | None => {}
    }
    let decision = observed.review_decision.as_deref();
    let merge_state = observed.merge_state.as_deref();
    let base = || observed.base.clone();
    let mut left = Vec::new();
    if decision == Some("CHANGES_REQUESTED") {
        left.push(Left::ChangesRequested);
    }
    match observed.checks {
        Some(PullRequestChecks::Failure) => left.push(Left::FailingChecks),
        Some(PullRequestChecks::Pending) => left.push(Left::PendingChecks),
        Some(PullRequestChecks::Success | PullRequestChecks::Unknown) | None => {}
    }
    if observed.mergeable == Some(Mergeable::Conflicting) || merge_state == Some("DIRTY") {
        left.push(Left::MergeConflict { base: base() });
    }
    if merge_state == Some("BEHIND") {
        left.push(Left::BehindBase { base: base() });
    }
    if let Some(unresolved) = observed.unresolved_threads.filter(|count| *count > 0) {
        left.push(Left::UnresolvedThreads(unresolved));
    }
    if decision == Some("REVIEW_REQUIRED") {
        left.push(Left::AwaitingReview);
    }
    if observed.is_draft == Some(true) {
        left.push(Left::DraftPullRequest);
    }
    let is_ready = observed.is_draft == Some(false)
        && observed.checks == Some(PullRequestChecks::Success)
        && observed.mergeable == Some(Mergeable::Mergeable)
        && merge_state == Some("CLEAN")
        && observed.unresolved_threads == Some(0)
        && decision.is_none_or(|decision| decision == "APPROVED");
    if is_ready {
        left.push(Left::ReadyToMerge);
    }
    if left.is_empty() {
        left.push(Left::OpenPullRequest);
    }
    left
}

fn of_jira_issues(task: &Task, now: Instant, remainders: &mut Vec<Remainder>) {
    // While a pull request is open, an issue that is not done is what one expects, and no step of its own.
    let has_open = task.pull_requests.iter().any(|fact| {
        let observed = fact.observed();
        observed.is_some_and(|observed| observed.state == Some(PullRequestState::Open))
    });
    let is_merged = settled(task) == Some(Settled::Merged);
    for fact in &task.jira_issues {
        let mut about = About {
            key: &fact.key,
            source: RemainderSource::Jira,
            remainders,
        };
        let Some(observed) = about.observed(fact, now) else {
            continue;
        };
        let what = match observed.category {
            None | Some(StatusCategory::Unknown) => Left::Unknown,
            Some(StatusCategory::Todo | StatusCategory::InProgress) if observed.is_handed_off && is_merged => {
                Left::JiraAfterMerge
            }
            Some(StatusCategory::Todo | StatusCategory::InProgress) if !has_open => Left::JiraOpen,
            Some(StatusCategory::Todo | StatusCategory::InProgress | StatusCategory::Done) => continue,
        };
        about.left(Some(observed.observed_at), what);
    }
}

/// The requests that wait for the operator because of this task. What a Session of Claude reports can be about several pull
/// requests, and is then not what comes next here. It stays with the Session.
fn requests_of(task: &Task) -> impl Iterator<Item = &Request> {
    static NUMBER: LazyLock<Regex> = LazyLock::new(|| pattern(r"#([0-9]+)(?-u:\b)"));
    static ADDRESS: LazyLock<Regex> = LazyLock::new(|| {
        // The blanks of JavaScript, which are not quite those of Unicode.
        let part = r"(?:[^\s/\u{feff}]|\u{85})+";
        pattern(&format!(r"https?://({part}/{part}/{part}/pull/[0-9]+)(?-u:\b)"))
    });
    let known = || {
        let looks = task.pull_requests.iter();
        looks.filter_map(|fact| fact.observed().or_else(|| fact.last()))
    };
    let numbers: HashSet<String> = known().map(|look| look.number.to_string()).collect();
    let addresses: HashSet<String> = known()
        .map(|look| format!("{}/{}/pull/{}", look.host, look.repository, look.number).to_lowercase())
        .collect();
    task.requests.iter().filter(move |request| {
        if !request.is_pending() {
            return false;
        }
        if request.evidence != RequestEvidence::DesktopDeclaration || numbers.is_empty() {
            return true;
        }
        let named = |pattern: &Regex, known: &HashSet<String>| {
            let mut names = pattern.captures_iter(&request.text).filter_map(|found| found.get(1));
            names.all(|name| known.contains(&name.as_str().to_lowercase()))
        };
        named(&NUMBER, &numbers) && named(&ADDRESS, &addresses)
    })
}

#[expect(clippy::expect_used, reason = "Each pattern is fixed and a test compiles it.")]
fn pattern(pattern: &str) -> Regex {
    Regex::new(pattern).expect("a pattern that is right")
}

/// How the pull requests of the task ended. `None` when it has none, and when one is open or may be.
fn settled(task: &Task) -> Option<Settled> {
    let mut settled = None;
    for fact in &task.pull_requests {
        match fact.observed()?.state? {
            PullRequestState::Merged => settled = Some(Settled::Merged),
            // It can be opened again, so an older look does not tell.
            PullRequestState::Closed if fact.is_current() => settled = settled.or(Some(Settled::Closed)),
            PullRequestState::Closed | PullRequestState::Open => return None,
        }
    }
    settled
}

/// Whether anything of the task was ever read.
fn has_evidence(task: &Task) -> bool {
    task.session_count + task.delegated_count > 0
        || task.checkouts.iter().any(|checkout| checkout.fact.observed().is_some())
        || task.pull_requests.iter().any(|fact| fact.observed().is_some())
        || task.jira_issues.iter().any(|fact| fact.observed().is_some())
}

/// Whether what is known of the pull requests that were closed is of a look that succeeded and is not old.
fn are_closed_ones_read(task: &Task, remainders: &[Remainder]) -> bool {
    let is_closed = |key: &str| {
        let mut facts = task.pull_requests.iter().filter(|fact| fact.key == key);
        facts.any(|fact| {
            let observed = fact.observed();
            observed.is_some_and(|observed| observed.state == Some(PullRequestState::Closed))
        })
    };
    !remainders.iter().any(|remainder| {
        remainder.source == RemainderSource::Github && remainder.kind().is_unread() && is_closed(&remainder.key)
    })
}

fn situation(task: &Task, remainders: Vec<Remainder>) -> Situation {
    let (hint, reason, action) = judged(task, &remainders);
    Situation {
        hint,
        reason,
        action,
        remainders,
    }
}

/// What is known decides. What is not known decides only where nothing else does, except that a directory that nobody
/// could read keeps a task from being over.
fn judged(task: &Task, remainders: &[Remainder]) -> (TaskHint, Reason, TaskAction) {
    let first = remainders.iter().map(Remainder::kind).min();
    let is_from = |source| remainders.iter().any(|remainder| remainder.source == source);
    match task.thread.follow_state {
        FollowState::Done => {
            return (
                TaskHint::Done,
                Reason::Other(Verdict::FollowUpEnded),
                TaskAction::Reopen,
            );
        }
        FollowState::Waiting => {
            let is_asked = |remainder: &Remainder| remainder.kind() == RemainderKind::NativeRequest;
            if !remainders.iter().any(is_asked) {
                return (
                    TaskHint::Waiting,
                    Reason::Other(Verdict::ExplicitWait),
                    TaskAction::CopyContext,
                );
            }
        }
        FollowState::Following => {}
    }
    // The kinds that say what is not known come after all others.
    if first.is_none_or(RemainderKind::is_unread) {
        let changes_nothing = matches!(task.thread.intent, Some(TaskIntent::Analysis | TaskIntent::Review));
        if first.is_none() && changes_nothing && has_evidence(task) {
            return (
                TaskHint::ReadyToClose,
                Reason::Other(Verdict::NoRemainder),
                TaskAction::EndFollowUp,
            );
        }
        let ended = match settled(task) {
            Some(Settled::Merged) if are_closed_ones_read(task, remainders) => {
                Some(Reason::Other(Verdict::MergedComplete))
            }
            Some(Settled::Closed) if !is_from(RemainderSource::Github) => Some(Reason::Other(Verdict::ClosedUnmerged)),
            Some(Settled::Merged | Settled::Closed) | None => None,
        };
        if let Some(reason) = ended {
            // It may hold commits or files that are nowhere else.
            if is_from(RemainderSource::Local) {
                return (
                    TaskHint::Undecided,
                    Reason::Other(Verdict::UnreadCheckout),
                    TaskAction::CopyContext,
                );
            }
            return (TaskHint::ReadyToClose, reason, TaskAction::EndFollowUp);
        }
    }
    let Some(first) = first else {
        return (
            TaskHint::Undecided,
            Reason::Other(Verdict::NextStep),
            TaskAction::CopyContext,
        );
    };
    let hint = match first {
        RemainderKind::PendingChecks | RemainderKind::AwaitingReview | RemainderKind::JiraAfterMerge => {
            TaskHint::Waiting
        }
        RemainderKind::TeamReviewRequested
        | RemainderKind::Unavailable
        | RemainderKind::Stale
        | RemainderKind::Unknown => TaskHint::Undecided,
        RemainderKind::MergeConflict
        | RemainderKind::UnresolvedThreads
        | RemainderKind::ChangesRequested
        | RemainderKind::FailingChecks
        | RemainderKind::ReviewRequested
        | RemainderKind::NativeRequest
        | RemainderKind::LocalFiles
        | RemainderKind::UnpushedCommits
        | RemainderKind::JiraOpen
        | RemainderKind::DraftPullRequest
        | RemainderKind::ReadyToMerge
        | RemainderKind::BehindBase
        | RemainderKind::OpenPullRequest => TaskHint::ToResume,
    };
    let source = remainders.iter().find(|remainder| remainder.kind() == first);
    let action = match source.map(|remainder| remainder.source) {
        _ if first == RemainderKind::NativeRequest => TaskAction::ResumeSession,
        Some(RemainderSource::Github) => TaskAction::OpenPullRequest,
        Some(RemainderSource::Jira) => TaskAction::OpenJira,
        Some(RemainderSource::Local | RemainderSource::Sessions) | None => TaskAction::CopyContext,
    };
    (hint, Reason::Left(first), action)
}

/// What the state of the source of Sessions means for a task that has some.
fn of_session_source(task: &Task, sources: &[SourceStatus], now: Instant) -> Option<Remainder> {
    let link = task.links.iter().find(|link| link.kind == LinkKind::Session);
    if link.is_none() && task.session_count == 0 && task.delegated_count == 0 {
        return None;
    }
    let source = sources.iter().find(|status| status.source == TaskSource::Sessions);
    let last_run_at = source.and_then(|source| source.last_run_at);
    let what = match (source.map(|source| source.state), last_run_at) {
        (Some(TaskSourceState::Ok), Some(at)) if is_stale(at, now) => Left::Stale,
        (Some(TaskSourceState::Ok), Some(_)) => return None,
        (Some(TaskSourceState::Ok) | None, _) => Left::Unknown,
        (Some(state), _) => Left::Unavailable(state.as_str()),
    };
    Some(Remainder {
        key: link.map_or(&task.thread.id, |link| &link.key).clone(),
        observed_at: last_run_at,
        source: RemainderSource::Sessions,
        what,
    })
}

/// By the dates of the sources, and never by the one of a look.
fn waits_since(task: &Task, situation: &Situation) -> WaitsSince {
    let observed = || task.pull_requests.iter().filter_map(Fact::observed);
    let merged = || observed().filter_map(|look| look.merged_at).max();
    let closed = || observed().filter_map(|look| look.closed_at).max();
    let (at, basis) = match situation.reason {
        Reason::Other(Verdict::MergedComplete) => (merged(), WaitBasis::Merged),
        Reason::Other(Verdict::ClosedUnmerged) => (closed(), WaitBasis::Closed),
        Reason::Other(Verdict::UnreadCheckout) => match merged() {
            Some(at) => (Some(at), WaitBasis::Merged),
            None => (closed(), WaitBasis::Closed),
        },
        Reason::Left(RemainderKind::NativeRequest) => {
            let asked = situation
                .remainders
                .iter()
                .filter_map(|remainder| Some(remainder.what.request()?.asked_at));
            (asked.min(), WaitBasis::Asked)
        }
        Reason::Left(kind) => of_remainder(task, situation, kind),
        Reason::Other(Verdict::FollowUpEnded)
        | Reason::Other(Verdict::ExplicitWait)
        | Reason::Other(Verdict::NoRemainder)
        | Reason::Other(Verdict::NextStep) => (None, WaitBasis::Activity),
    };
    at.map_or(
        WaitsSince {
            at: task.last_activity_at,
            basis: WaitBasis::Activity,
        },
        |at| WaitsSince { at, basis },
    )
}

fn of_remainder(task: &Task, situation: &Situation, kind: RemainderKind) -> (Option<Instant>, WaitBasis) {
    let first = situation.remainders.iter().find(|remainder| remainder.kind() == kind);
    let Some(first) = first else {
        return (None, WaitBasis::Activity);
    };
    if first.source == RemainderSource::Github {
        let steps = task.marks.iter().filter(|mark| match &mark.of {
            MarkOf::PullRequest { key, .. } => *key == first.key,
            MarkOf::Session { .. } | MarkOf::FollowState => false,
        });
        let opened_at = || {
            let mut facts = task.pull_requests.iter().filter(|fact| fact.observed().is_some());
            facts.find(|fact| fact.key == first.key)?.observed()?.created_at
        };
        return (
            steps.map(|mark| mark.at).max().or_else(opened_at),
            WaitBasis::PullRequest,
        );
    }
    if matches!(kind, RemainderKind::LocalFiles | RemainderKind::UnpushedCommits) {
        let facts = task.checkouts.iter().map(|checkout| &checkout.fact);
        let commits = facts
            .filter(|fact| fact.key == first.key && fact.is_current())
            .filter_map(|fact| fact.observed()?.last_commit_at);
        return (commits.max(), WaitBasis::LastCommit);
    }
    (None, WaitBasis::Activity)
}

fn band(task: &Task, situation: &Situation, waits_since: Instant, now: Instant) -> TaskBand {
    match situation.hint {
        TaskHint::Done => return TaskBand::Done,
        TaskHint::ReadyToClose => return TaskBand::ToTidy,
        TaskHint::ToResume | TaskHint::Waiting | TaskHint::Undecided => {}
    }
    // A commit of today is an activity, however old the last Session is.
    let is_silent = is_stale(waits_since.max(task.last_activity_at), now);
    let is_left_behind = matches!(
        situation.reason,
        Reason::Left(RemainderKind::LocalFiles | RemainderKind::JiraOpen) | Reason::Other(Verdict::UnreadCheckout)
    );
    if (is_left_behind || is_silent) && settled(task).is_some() {
        return TaskBand::ToTidy;
    }
    if is_silent {
        return TaskBand::Dormant;
    }
    if situation.hint == TaskHint::ToResume {
        return TaskBand::Yours;
    }
    TaskBand::InFlight
}
