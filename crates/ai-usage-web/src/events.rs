//! What the log of events says of the requests. The words are those of `apps/web/src`:
//! `lib/server/rpc/procedure-observation.server.ts` and `server/revision-query-runner.server.ts`.

use std::error::Error;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Instant;

use ai_usage_contract::operation::{Access, Operation};
use ai_usage_contract::read::ReadErrorTag;
use ai_usage_contract::refusal::{Code, Family, Refusal};
use ai_usage_control::execution::CompletionError;
use ai_usage_platform::event_log::{Cause, EventLog, Execution, Note, Outcome, Step, Within};
use uuid::Uuid;

use crate::announcements::AnnouncementError;
use crate::operation::Failure;
use crate::question::{Question, Told};
use crate::work_routing::Named;
use crate::work_threads::{UnreadTasks, UnrecordedCommand};

/// A request whose body is JSON. It is not known yet whether the operation can read it.
pub(crate) fn begin<O: Operation>(log: &EventLog) -> Execution {
    let transport = match O::ACCESS {
        Access::Query => "query",
        Access::Mutation => "mutation",
    };
    log.begin("web.rpc")
        .with("caller", "http")
        .with("procedure", Note::text(&format!("/{}", O::ID.replace('.', "/"))))
        .with("transport", transport)
}

/// Ends the event of a request that was refused.
pub(crate) fn refused(mut event: Execution, refusal: &Refusal, cause: Option<&(dyn Error + Send + Sync + 'static)>) {
    event.note("status", u64::from(refusal.status()));
    event.note("rpcErrorCode", refusal.code().as_str());
    if let Some(reason) = refusal.reason() {
        event.note("rpcErrorReason", reason);
    }
    let outcome = if refusal.is_expected() {
        Outcome::Degraded
    } else {
        Outcome::Failure
    };
    let own = match refusal.code() {
        // What the contract does not allow, in a request or in an answer, is an error without a name there.
        Code::Listener(_) => Cause::new("Error"),
        Code::Family(family) => Cause::new("ORPCError").with_code(family.as_str()),
    };
    event.end(outcome, Some(cause.map_or(own, cause_of)));
}

/// The name that the log has for an error. Most of them have none of their own.
fn cause_of(cause: &(dyn Error + Send + Sync + 'static)) -> Cause {
    match cause.downcast_ref::<CompletionError>() {
        Some(CompletionError::Command(error)) => {
            return Cause::new("UsageEngineCommandCompletionError").with_code(error.code().as_str());
        }
        Some(CompletionError::Engine(error)) => {
            return Cause::new("UsageEngineControlError").with_code(error.code().as_str());
        }
        None => {}
    }
    if let Some(named) = cause.downcast_ref::<Named>() {
        return named.cause();
    }
    if cause.is::<UnrecordedCommand>() {
        return Cause::new("ORPCError").with_code(Family::Unavailable.as_str());
    }
    if cause.is::<UnreadTasks>() {
        return Cause::new("WorkThreadServiceUnavailableError");
    }
    Cause::new(
        cause
            .downcast_ref::<AnnouncementError>()
            .map_or("Error", AnnouncementError::name),
    )
}

/// The part of it that reads the store, on a thread that knows nothing of whoever asked.
#[derive(Clone)]
pub(crate) struct Reading {
    step: Arc<Mutex<Option<Step>>>,
    begun: Instant,
}

impl Reading {
    /// It has done its work, whatever came of it.
    pub(crate) fn end(&self) {
        if let Some(mut step) = self.take() {
            step.note("sqliteReadMs", self.begun.elapsed());
            step.end(Outcome::Success);
        }
    }

    fn take(&self) -> Option<Step> {
        self.step.lock().unwrap_or_else(PoisonError::into_inner).take()
    }
}

const QUERY_FAILED: &str = "query-failed";

/// The read of a list of Sessions, which has an event beside the one of its request. Nobody ends it when the client leaves,
/// and it tells that.
pub(crate) struct ListEvent {
    /// Until it is told.
    event: Option<Execution>,
    reading: Reading,
    within: Within,
}

impl Drop for ListEvent {
    fn drop(&mut self) {
        if let Some(mut event) = self.event.take() {
            // The thread still reads, and what it did not end is no part of the event.
            drop(self.reading.take());
            event.note("failureKind", QUERY_FAILED);
        }
    }
}

/// What was asked of a list, and what it held.
pub(crate) struct Listed {
    /// Under way until the answer is written.
    pub(crate) parsing: Step,
    pub(crate) has_cursor: bool,
    pub(crate) has_more: bool,
    pub(crate) items: u64,
    pub(crate) page_size: u64,
    pub(crate) sessions: u64,
}

/// Whether a revision has the form that the engine gives them: a UUID with its hyphens.
pub(crate) fn is_published(revision: &str) -> bool {
    revision.len() == uuid::fmt::Hyphenated::LENGTH && Uuid::try_parse(revision).is_ok()
}

impl ListEvent {
    pub(crate) fn begin(log: &EventLog, question: &Question) -> Self {
        let mut event = log
            .begin("web.sessions.read")
            .with("fingerprint", Note::text(&question.fingerprint));
        // The contract takes other names too, and what somebody made up is no matter of the log.
        if is_published(&question.revision) {
            event.note("revision", Note::text(&question.revision));
        }
        Self {
            reading: Reading {
                step: Arc::new(Mutex::new(Some(event.step("revision.execute")))),
                begun: Instant::now(),
            },
            within: event.within(),
            event: Some(event),
        }
    }

    pub(crate) fn within(&self) -> Within {
        self.within.clone()
    }

    pub(crate) fn reading(&self) -> Reading {
        self.reading.clone()
    }

    pub(crate) fn end<O: Operation>(mut self, listed: Option<Listed>, told: &Result<Told<O>, Failure>) {
        // Nothing was read when the store could not be opened.
        self.reading.end();
        let Some(mut event) = self.event.take() else {
            return;
        };
        let failure = match told {
            Ok((_, failure)) => *failure,
            // The list is one, and only the answer around it is too large.
            Err(_) if listed.is_some() => None,
            Err(_) => Some(ReadErrorTag::QueryFailed),
        };
        if let Some(failure) = failure {
            let kind = match failure {
                ReadErrorTag::QueryFailed => QUERY_FAILED,
                ReadErrorTag::RevisionExpired => "revision-expired",
            };
            event.note("failureKind", kind);
            // What was listed for an answer that is too large is no part of it: the event ends before that step does.
            return event.end(Outcome::Failure, None);
        }
        if let Some(listed) = listed {
            event.note("hasCursor", listed.has_cursor);
            event.note("hasMore", listed.has_more);
            event.note("itemCount", listed.items);
            event.note("pageSize", listed.page_size);
            event.note("queryKind", "sessions");
            event.note("sessionCount", listed.sessions);
            listed.parsing.end(Outcome::Success);
        }
        event.end(Outcome::Success, None);
    }
}
