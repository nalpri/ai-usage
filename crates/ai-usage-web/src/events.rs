//! What the log of events says of the requests. The words are those of `apps/web/src`:
//! `lib/server/rpc/procedure-observation.server.ts` and `server/revision-query-runner.server.ts`.

use std::error::Error;
use std::time::Instant;

use ai_usage_contract::operation::{Access, Operation};
use ai_usage_contract::read::ReadErrorTag;
use ai_usage_contract::refusal::{Code, Refusal};
use ai_usage_control::execution::CompletionError;
use ai_usage_platform::event_log::{Cause, EventLog, Execution, Note, Outcome, Step, Within};
use ai_usage_store::StoreError;

use crate::announcements::AnnouncementError;
use crate::operation::Failure;
use crate::question::{Question, Told};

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
    if let Some(error) = cause.downcast_ref::<StoreError>() {
        return Cause::new("UsageStoreError")
            .with_code(error.reason().as_str())
            .with_operation(error.operation());
    }
    match cause.downcast_ref::<CompletionError>() {
        Some(CompletionError::Command(error)) => {
            return Cause::new("UsageEngineCommandCompletionError").with_code(error.code().as_str());
        }
        Some(CompletionError::Engine(error)) => {
            return Cause::new("UsageEngineControlError").with_code(error.code().as_str());
        }
        None => {}
    }
    Cause::new(
        cause
            .downcast_ref::<AnnouncementError>()
            .map_or("Error", AnnouncementError::name),
    )
}

/// The part of it that reads the store. It ends when it is dropped, as it does with a store that cannot be opened, and
/// has done its work whatever came of it.
pub(crate) struct Reading {
    step: Option<Step>,
    begun: Instant,
}

impl Drop for Reading {
    fn drop(&mut self) {
        if let Some(mut step) = self.step.take() {
            step.note("sqliteReadMs", self.begun.elapsed());
            step.end(Outcome::Success);
        }
    }
}

/// The read of a list of Sessions, which has an event beside the one of its request.
pub(crate) struct ListEvent(Execution);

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

impl ListEvent {
    pub(crate) fn begin(log: &EventLog, question: &Question) -> Self {
        Self(
            log.begin("web.sessions.read")
                .with("fingerprint", Note::text(&question.fingerprint))
                .with("revision", Note::text(&question.revision)),
        )
    }

    pub(crate) fn within(&self) -> Within {
        self.0.within()
    }

    pub(crate) fn reading(&self) -> Reading {
        Reading {
            step: Some(self.0.step("revision.execute")),
            begun: Instant::now(),
        }
    }

    pub(crate) fn end<O: Operation>(self, listed: Option<Listed>, told: &Result<Told<O>, Failure>) {
        let Self(mut event) = self;
        let failure = match told {
            Ok((_, failure)) => *failure,
            Err(_) => Some(ReadErrorTag::QueryFailed),
        };
        if let Some(failure) = failure {
            let kind = match failure {
                ReadErrorTag::QueryFailed => "query-failed",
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
