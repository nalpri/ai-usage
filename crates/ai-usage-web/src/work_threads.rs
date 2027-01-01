//! `workThreads.list`, and what the answers about the tasks have in common.

mod command;
mod demo;
mod detail;

use std::error::Error;

use ai_usage_contract::bounds;
use ai_usage_contract::choice::Is;
use ai_usage_contract::number::Count;
use ai_usage_contract::operation::Operation;
use ai_usage_contract::refusal::{Family, Refusal};
use ai_usage_contract::text::Instant;
use ai_usage_contract::word::Word;
use ai_usage_contract::work_threads as contract;
use ai_usage_domain::instant::Instant as StoredInstant;
use ai_usage_domain::work_fact::{
    CheckoutObservation, History, JiraComment, JiraIssueObservation, Mergeable, Observation, PullRequestObservation,
};
use ai_usage_domain::work_thread::{ThreadLink, Wait, WorkThread};
use ai_usage_store::work::threads::PageQuery;
use ai_usage_store::work::tickets::{Assigned, Participant, Suggestion};
use ai_usage_store::{StoreError, StoreErrorReason};
use ai_usage_work::threads::reading::{Left, Reading, Reason, Remainder, Situation};
use ai_usage_work::threads::requests::Request;
use ai_usage_work::threads::{
    self, AfterDone, Checkout, Fact, Known, List, Mark, MarkOf, Reference, Row, SourceStatus, Task, Volume,
};

pub(crate) use self::command::UnrecordedCommand;
pub(crate) use self::demo::{Demo, UnreadTask};
use crate::operation::{Answer, Encoded, Failure};
use crate::output::tell_failure;
use crate::report::figures::price;
use crate::services::Services;

impl Answer<contract::List> for Services {
    async fn answer(&self, request: contract::TaskQuery) -> Result<Encoded<contract::List>, Failure> {
        let query = query_of(request);
        let now = self.clock.now().into();
        let list = self
            .read_served(move |snapshot| threads::list(snapshot, &query, now))
            .await?
            .map_err(unread::<contract::List>)?;
        fitting(list_of(list))
    }
}

fn query_of(request: contract::TaskQuery) -> PageQuery {
    PageQuery {
        cursor: request.cursor,
        limit: usize::try_from(request.limit).unwrap_or(usize::MAX),
        project: request.project,
        search: request.search,
        tab: request.tab.0,
    }
}

/// The tasks could not be read, which the page is told.
#[derive(Debug, thiserror::Error)]
#[error(transparent)]
pub(crate) struct UnreadTasks(Box<dyn Error + Send + Sync>);

/// The answer, unless it is past what the contract allows. The page only learns that the output of the server says why, and
/// the log of events does not say more.
fn fitting<Op: Operation>(answer: Option<Op::Answer>) -> Result<Encoded<Op>, Failure> {
    let does_not_fit = |cause: Box<dyn Error + Send + Sync>| {
        tell_failure(Op::ID, &cause.to_string());
        let message = "The task data does not fit what this version can display; its output names the cause.";
        Failure::new(unavailable::<Op>(message), cause)
    };
    let answer = answer.ok_or_else(|| does_not_fit("the store holds something that no answer can name".into()))?;
    bounds::check(&answer).map_err(|unbound| does_not_fit(unbound.into()))?;
    Encoded::of(&answer)
}

fn unavailable<Op: Operation>(message: &'static str) -> Refusal {
    Refusal::of_operation::<Op>(Family::Unavailable, message, None)
}

fn unread<Op: Operation>(error: StoreError) -> Failure {
    let message = if error.reason() == StoreErrorReason::SchemaTooOld {
        "The usage store has not been upgraded for this version yet; the engine upgrades it when it next starts."
    } else {
        "Tasks could not be read from the usage store."
    };
    Failure::new(unavailable::<Op>(message), UnreadTasks(error.into()))
}

/// Everything below is `None` for a number that the contract does not allow.
fn list_of(list: List) -> Option<contract::TaskList> {
    Some(contract::TaskList {
        combine_suggestions: contract::CombineSuggestions {
            truncated: list.suggestions.is_truncated,
            items: each_of(list.suggestions, suggestion_of)?,
        },
        counts: contract::TaskCounts {
            done: Count::new(list.counts.done)?,
            open: Count::new(list.counts.open)?,
        },
        generated_at: instant(list.generated_at)?,
        jira_intake: contract::JiraIntake {
            truncated: list.intake.is_truncated,
            items: each_of(list.intake, assigned_of)?,
        },
        machine_id: list.machine_id,
        next_cursor: list.next_cursor,
        projects: list.projects,
        rows: all(list.rows, row_of)?,
        skipped_events: Count::new(list.skipped_events)?,
        sources: all(list.sources, source_of)?,
    })
}

fn all<T, U>(items: Vec<T>, describe: impl Fn(T) -> Option<U>) -> Option<Vec<U>> {
    items.into_iter().map(describe).collect()
}

/// `None` when there is something and it cannot be described.
fn maybe<T, U>(item: Option<T>, describe: impl FnOnce(T) -> Option<U>) -> Option<Option<U>> {
    match item {
        Some(item) => Some(Some(describe(item)?)),
        None => Some(None),
    }
}

fn instant(at: StoredInstant) -> Option<Instant> {
    Instant::parse(&at.to_string())
}

fn each_of<T, U>(known: Known<T>, describe: impl Fn(T, Option<contract::JiraIssue>) -> Option<U>) -> Option<Vec<U>> {
    all(known.items, |(item, issue)| describe(item, maybe(issue, issue_of)?))
}

fn suggestion_of(suggestion: Suggestion, issue: Option<contract::JiraIssue>) -> Option<contract::CombineSuggestion> {
    Some(contract::CombineSuggestion {
        blockers: suggestion.blockers,
        issue,
        kept_thread_id: suggestion.kept_id,
        participants: all(suggestion.participants, participant_of)?,
        ticket_key: suggestion.ticket_key,
    })
}

fn participant_of(participant: Participant) -> Option<contract::CombineParticipant> {
    Some(contract::CombineParticipant {
        follow_revision: Count::new(participant.thread.revision)?,
        origin: Word(participant.thread.origin),
        pull_request_keys: participant.pull_request_keys,
        session_count: Count::new(participant.session_count)?,
        thread_id: participant.thread.id,
        title: participant.thread.title,
    })
}

fn assigned_of(assigned: Assigned, issue: Option<contract::JiraIssue>) -> Option<contract::JiraIntakeItem> {
    Some(contract::JiraIntakeItem {
        first_seen_at: instant(assigned.first_seen_at)?,
        issue,
        key: assigned.key,
    })
}

fn source_of(status: SourceStatus) -> Option<contract::WorkSource> {
    Some(contract::WorkSource {
        last_run_at: maybe(status.last_run_at, instant)?,
        message: status.message,
        source: Word(status.source),
        state: Word(status.state),
    })
}

fn row_of(Row { task, reading }: Row) -> Option<contract::Task> {
    let Task {
        thread,
        combined,
        links,
        pull_requests,
        jira_issues,
        checkouts,
        marks,
        requests,
        are_requests_whole,
        after_done,
        first_activity_at,
        last_activity_at,
        session_count,
        delegated_count,
        volume,
    } = task;
    Some(contract::Task {
        after_done: maybe(after_done.as_ref(), after_done_of)?,
        combined_threads: combined.into_iter().map(reference_of).collect(),
        delegated_session_count: Count::new(delegated_count)?,
        first_activity_at: instant(first_activity_at)?,
        last_activity_at: instant(last_activity_at)?,
        links: all(links, link_of)?,
        markers: contract::TaskMarkers {
            jira_issues: all(jira_issues, issue_marker_of)?,
            local: all(checkouts, checkout_marker_of)?,
            pull_requests: all(pull_requests, pull_request_marker_of)?,
        },
        marks: all(marks, mark_of)?,
        native_request_coverage: coverage_of(are_requests_whole),
        native_requests: all(requests, request_of)?,
        reading: reading_of(reading)?,
        running_sessions: Count::new(0)?,
        session_count: Count::new(session_count)?,
        thread: thread_of(thread)?,
        volume: volume_of(&volume)?,
    })
}

const fn coverage_of(is_complete: bool) -> contract::Coverage {
    if is_complete {
        contract::Coverage::Complete
    } else {
        contract::Coverage::Partial
    }
}

fn after_done_of(after: &AfterDone) -> Option<contract::AfterDone> {
    Some(contract::AfterDone {
        count: Count::new(after.count)?,
        latest_at: instant(after.last_at)?,
    })
}

fn reference_of(reference: Reference) -> contract::TaskReference {
    contract::TaskReference {
        thread_id: reference.id,
        title: reference.title,
    }
}

fn thread_of(thread: WorkThread) -> Option<contract::TaskThread> {
    Some(contract::TaskThread {
        created_at: instant(thread.created_at)?,
        done_at: maybe(thread.done_at, instant)?,
        done_reason: thread.done_reason,
        follow_revision: Count::new(thread.revision)?,
        follow_state: Word(thread.follow_state),
        intent: thread.intent.map(Word),
        machine_id: thread.machine_id,
        note: thread.note,
        objective: thread.objective,
        origin: Word(thread.origin),
        origin_key: thread.origin_key,
        project_label: thread.project,
        thread_id: thread.id,
        title: thread.title,
        updated_at: instant(thread.updated_at)?,
        waiting_for: thread.waiting_for,
        waiting_on: maybe(thread.waiting_on, wait_of)?,
    })
}

fn wait_of(wait: Wait) -> Option<contract::TaskWait> {
    Some(contract::TaskWait {
        kind: Word(wait.kind),
        link_key: wait.link_key,
        since: instant(wait.since)?,
    })
}

fn link_of(link: ThreadLink) -> Option<contract::TaskLink> {
    Some(contract::TaskLink {
        created_at: instant(link.created_at)?,
        detached_at: maybe(link.detached_at, instant)?,
        key: link.key,
        kind: Word(link.kind),
        link_id: link.id,
        provenance: Word(link.provenance),
        thread_id: link.thread_id,
    })
}

/// The last look, and the last one that succeeded.
fn looks_of<T: Observation + Clone, U>(
    fact: &Fact<T>,
    describe: impl Fn(T) -> Option<U>,
) -> Option<(Option<U>, Option<U>)> {
    Some((
        maybe(fact.last().cloned(), &describe)?,
        maybe(fact.observed().cloned(), &describe)?,
    ))
}

fn issue_marker_of(fact: Fact<JiraIssueObservation>) -> Option<contract::JiraIssueMarker> {
    let (latest, latest_successful) = looks_of(&fact, issue_of)?;
    Some(contract::JiraIssueMarker {
        key: fact.key,
        latest,
        latest_successful,
    })
}

fn checkout_marker_of(checkout: Checkout) -> Option<contract::CheckoutMarker> {
    let (latest, latest_successful) = looks_of(&checkout.fact, checkout_of)?;
    Some(contract::CheckoutMarker {
        checkout_path: checkout.path,
        key: checkout.fact.key,
        last_session_activity_at: maybe(checkout.last_session_activity_at, instant)?,
        latest,
        latest_successful,
        via: Word(checkout.via),
    })
}

fn pull_request_marker_of(fact: Fact<PullRequestObservation>) -> Option<contract::PullRequestMarker> {
    let observed = fact.observed();
    let mergeable = observed
        .and_then(|observed| observed.mergeable)
        .map(|mergeable| match mergeable {
            Mergeable::Mergeable => contract::Mergeability::Mergeable,
            Mergeable::Conflicting => contract::Mergeability::Conflicting,
            Mergeable::Unknown => contract::Mergeability::Unknown,
        });
    let merge_state_status = observed.and_then(|observed| observed.merge_state.clone());
    let role = observed.and_then(|observed| observed.role).map(Word);
    let (latest, latest_successful) = looks_of(&fact, pull_request_of)?;
    Some(contract::PullRequestMarker {
        key: fact.key,
        latest,
        latest_successful,
        mergeable,
        merge_state_status,
        role,
    })
}

fn checkout_of(seen: CheckoutObservation) -> Option<contract::CheckoutStatus> {
    Some(contract::CheckoutStatus {
        ahead: maybe(seen.ahead, Count::new)?,
        behind: maybe(seen.behind, Count::new)?,
        branch: seen.branch,
        checkout_path: seen.path,
        dirty: seen.is_dirty,
        head_sha: seen.head,
        last_commit_at: maybe(seen.last_commit_at, instant)?,
        machine_id: seen.machine_id,
        modified_count: maybe(seen.modified, Count::new)?,
        observed_at: instant(seen.observed_at)?,
        outcome: Word(seen.outcome),
        staged_count: maybe(seen.staged, Count::new)?,
        untracked_count: maybe(seen.untracked, Count::new)?,
        upstream: seen.upstream,
    })
}

fn pull_request_of(seen: PullRequestObservation) -> Option<contract::PullRequest> {
    Some(contract::PullRequest {
        account_label: seen.account,
        base_ref: seen.base,
        checks_rollup: seen.checks.map(Word),
        closed_at: maybe(seen.closed_at, instant)?,
        created_at: maybe(seen.created_at, instant)?,
        cross_repository: seen.is_from_fork,
        discovery_role: seen.role.map(Word),
        draft: seen.is_draft,
        head_ref: seen.head,
        history: maybe(seen.history, history_of)?,
        host: seen.host,
        machine_id: seen.machine_id,
        mergeable: seen.mergeable.map(Word),
        merged_at: maybe(seen.merged_at, instant)?,
        merge_state_status: seen.merge_state,
        number: Count::new(seen.number)?,
        observed_at: instant(seen.observed_at)?,
        outcome: Word(seen.outcome),
        outcome_message: seen.outcome_message,
        repository: seen.repository,
        review_decision: seen.review_decision,
        state: seen.state.map(Word),
        title: seen.title,
        unresolved_review_threads: maybe(seen.unresolved_threads, Count::new)?,
        updated_at: maybe(seen.updated_at, instant)?,
        url: seen.url,
    })
}

fn history_of(history: History) -> Option<contract::PullRequestHistory> {
    Some(contract::PullRequestHistory {
        complete: history.is_complete,
        items: all(history.items, |milestone| {
            Some(contract::PullRequestMilestone {
                actor: milestone.actor,
                at: instant(milestone.at)?,
                kind: Word(milestone.kind),
            })
        })?,
    })
}

fn issue_of(seen: JiraIssueObservation) -> Option<contract::JiraIssue> {
    Some(contract::JiraIssue {
        assignee_label: seen.assignee,
        comment_count: maybe(seen.comment_count, Count::new)?,
        comments: all(seen.comments, comment_of)?,
        handed_off: seen.is_handed_off.then_some(Is),
        key: seen.key,
        machine_id: seen.machine_id,
        observed_at: instant(seen.observed_at)?,
        outcome: Word(seen.outcome),
        outcome_message: seen.outcome_message,
        parent_key: seen.parent,
        sprint: seen.sprint,
        status: seen.status,
        status_category: seen.category.map(Word),
        summary: seen.summary,
        updated_at: maybe(seen.updated_at, instant)?,
        url: seen.url,
    })
}

fn comment_of(comment: JiraComment) -> Option<contract::JiraComment> {
    Some(contract::JiraComment {
        author_label: comment.author,
        created_at: instant(comment.created_at)?,
        excerpt: comment.excerpt,
        id: comment.id,
    })
}

fn mark_of(mark: Mark) -> Option<contract::TaskMark> {
    let (kind, harness, fact, source) = match mark.of {
        MarkOf::Session { harness } => (contract::MarkKind::Session, Some(harness), None, None),
        MarkOf::FollowState => (contract::MarkKind::Event, None, None, None),
        MarkOf::PullRequest { step, key, name } => (
            contract::MarkKind::Event,
            None,
            Some(Word(step)),
            Some(contract::MarkSource { key, label: name }),
        ),
    };
    Some(contract::TaskMark {
        at: instant(mark.at)?,
        fact,
        harness,
        kind,
        label: Some(mark.label),
        source,
    })
}

fn request_of(request: Request) -> Option<contract::NativeRequest> {
    Some(contract::NativeRequest {
        answered_at: maybe(request.answered_at, instant)?,
        asked_at: instant(request.asked_at)?,
        call_id: request.call_id,
        detail: request.detail.to_owned(),
        evidence: Word(request.evidence),
        harness: request.harness,
        key: request.key,
        machine_id: request.machine_id,
        observed_at: instant(request.observed_at)?,
        question_id: request.question_id,
        session_key: request.session_key,
        source_session_id: request.session_id,
        state: Word(request.state),
        text: request.text,
    })
}

fn volume_of(volume: &Volume) -> Option<contract::TaskVolume> {
    Some(contract::TaskVolume {
        api_value: price(volume.price).ok()?,
        coverage: coverage_of(volume.is_complete()),
        incomplete: volume.is_incomplete,
        measured_sessions: Count::new(volume.measured)?,
        partial_sessions: Count::new(volume.partial)?,
        root_owned_sessions: Count::new(volume.owned_by_root)?,
        unmeasured_sessions: Count::new(volume.unmeasured)?,
    })
}

fn reading_of(reading: Reading) -> Option<contract::TaskReading> {
    Some(contract::TaskReading {
        band: Word(reading.band),
        situation: situation_of(reading.situation)?,
        wait_since: contract::WaitSince {
            at: instant(reading.waits_since.at)?,
            basis: Word(reading.waits_since.basis),
        },
    })
}

fn situation_of(situation: Situation) -> Option<contract::TaskSituation> {
    Some(contract::TaskSituation {
        action: Word(situation.action),
        hint: Word(situation.hint),
        reason: match situation.reason {
            Reason::Left(kind) => contract::SituationReason::Left(Word(kind)),
            Reason::Other(verdict) => contract::SituationReason::Other(Word(verdict)),
        },
        remainders: all(situation.remainders, remainder_of)?,
    })
}

fn remainder_of(remainder: Remainder) -> Option<contract::Remainder> {
    let about = contract::About {
        key: remainder.key,
        observed_at: maybe(remainder.observed_at, instant)?,
        source: Word(remainder.source),
    };
    Some(match remainder.what {
        Left::Request(request) => {
            contract::Remainder::NativeRequest(contract::NativeRequestLeft::new(about, Box::new(request_of(*request)?)))
        }
        Left::LocalFiles {
            modified,
            staged,
            untracked,
        } => contract::Remainder::LocalFiles(contract::LocalFilesLeft::new(
            about,
            maybe(modified, Count::new)?,
            maybe(staged, Count::new)?,
            maybe(untracked, Count::new)?,
        )),
        Left::UnpushedCommits(count) => {
            contract::Remainder::UnpushedCommits(contract::UnpushedCommitsLeft::new(about, Count::new(count)?))
        }
        Left::UnresolvedThreads(count) => contract::Remainder::UnresolvedReviewThreads(
            contract::UnresolvedReviewThreadsLeft::new(about, Count::new(count)?),
        ),
        Left::MergeConflict { base } => {
            contract::Remainder::MergeConflict(contract::MergeConflictLeft::new(about, base))
        }
        Left::BehindBase { base } => contract::Remainder::BehindBase(contract::BehindBaseLeft::new(about, base)),
        Left::Unavailable(outcome) => {
            contract::Remainder::SourceUnavailable(contract::SourceUnavailableLeft::new(about, outcome.to_owned()))
        }
        Left::FailingChecks => contract::Remainder::FailingChecks(contract::FailingChecksLeft::new(about)),
        Left::PendingChecks => contract::Remainder::PendingChecks(contract::PendingChecksLeft::new(about)),
        Left::ChangesRequested => contract::Remainder::ChangesRequested(contract::ChangesRequestedLeft::new(about)),
        Left::ReviewRequested => contract::Remainder::ReviewRequested(contract::ReviewRequestedLeft::new(about)),
        Left::TeamReviewRequested => {
            contract::Remainder::TeamReviewRequested(contract::TeamReviewRequestedLeft::new(about))
        }
        Left::AwaitingReview => contract::Remainder::AwaitingReview(contract::AwaitingReviewLeft::new(about)),
        Left::DraftPullRequest => contract::Remainder::DraftPr(contract::DraftPrLeft::new(about)),
        Left::ReadyToMerge => contract::Remainder::ReadyToMerge(contract::ReadyToMergeLeft::new(about)),
        Left::OpenPullRequest => contract::Remainder::OpenPr(contract::OpenPrLeft::new(about)),
        Left::JiraOpen => contract::Remainder::JiraOpen(contract::JiraOpenLeft::new(about)),
        Left::JiraAfterMerge => contract::Remainder::JiraAfterMerge(contract::JiraAfterMergeLeft::new(about)),
        Left::Stale => contract::Remainder::SourceStale(contract::SourceStaleLeft::new(about)),
        Left::Unknown => contract::Remainder::SourceUnknown(contract::SourceUnknownLeft::new(about)),
    })
}
