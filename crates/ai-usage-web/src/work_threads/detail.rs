//! `workThreads.detail`.

use ai_usage_contract::number::{Amount, Count};
use ai_usage_contract::word::Word;
use ai_usage_contract::work_threads as contract;
use ai_usage_domain::work_thread::ThreadEvent;
use ai_usage_store::StoreError;
use ai_usage_work::threads::StepOf;
use ai_usage_work::threads::detail::{self, Detail, Episode, Resume};

use super::{all, instant, link_of, maybe, misfit, reference_of, request_of, row_of, source_of, unread};
use crate::operation::{Answer, Encoded, Failure};
use crate::services::Services;

/// The Sessions that one at the top may lead to, with itself.
const MAX_SESSIONS_OF_ROOT: usize = 100;

impl Answer<contract::Detail> for Services {
    async fn answer(&self, request: contract::TaskDetailRequest) -> Result<Encoded<contract::Detail>, Failure> {
        let now = self.clock.now().into();
        let found = self
            .read_served(move |snapshot| detail::detail(snapshot, &request.thread_id, now))
            .await?
            .map_err(|error: StoreError| Failure::new(unread::<contract::Detail>(error.reason()), error))?;
        let answer = maybe(found, detail_of).ok_or_else(misfit::<contract::Detail>)?;
        Encoded::of(&contract::FoundTask(answer))
    }
}

fn detail_of(detail: Detail) -> Option<contract::TaskDetail> {
    if detail.sessions.iter().any(|root| size_of(root) > MAX_SESSIONS_OF_ROOT) {
        return None;
    }
    Some(contract::TaskDetail {
        combined_into: detail.combined_into.map(reference_of),
        detached_links: all(detail.detached, link_of)?,
        episodes: all(detail.sessions, session_of)?,
        events: all(detail.events, event_of)?,
        fact_events: all(detail.steps, step_of)?,
        generated_at: instant(detail.generated_at)?,
        row: row_of(detail.row)?,
        skipped_events: Count::new(detail.skipped_events)?,
        sources: all(detail.sources, source_of)?,
    })
}

fn size_of(session: &Episode) -> usize {
    1 + session.children.iter().map(size_of).sum::<usize>()
}

fn session_of(session: Episode) -> Option<contract::TaskSession> {
    Some(contract::TaskSession {
        active_ms: maybe(session.active_ms, Amount::new)?,
        ended_at: maybe(session.ended_at, instant)?,
        last_instruction: None,
        launched_by: session.started_by.as_ref().map(|starter| contract::SessionStarter {
            harness: starter.harness.clone(),
            title: starter.title.clone(),
        }),
        origin: session.origin.map(Word),
        question: session.question(),
        span_ms: maybe(session.span_ms(), Count::new)?,
        resume: resume_of(session.resume)?,
        running: None,
        started_at: instant(session.started_at)?,
        children: all(session.children, session_of)?,
        first_prompt: session.first_prompt,
        harness: session.harness,
        link_key: session.key,
        machine_id: session.machine_id,
        native_requests: all(session.requests, request_of)?,
        project_label: maybe(session.project, said)?,
        result: session.result,
        source_session_id: session.id,
        title: session.title,
    })
}

/// `None` for an empty text.
fn said(text: String) -> Option<String> {
    (!text.is_empty()).then_some(text)
}

fn resume_of(resume: Option<Resume>) -> Option<contract::SessionResume> {
    let Some(resume) = resume else {
        return Some(contract::SessionResume::None(contract::NoResume {
            kind: contract::NoCommand::None,
            reason: "CLI resume is not verified for this harness.".to_owned(),
        }));
    };
    Some(contract::SessionResume::Command(contract::ResumeCommand {
        command: resume.command,
        cwd: maybe(resume.directory, said)?,
        kind: contract::CliResume::CliResume,
    }))
}

fn event_of(event: ThreadEvent) -> Option<contract::TaskEvent> {
    Some(contract::TaskEvent {
        acknowledged_remainders: event.acknowledged,
        at: instant(event.at)?,
        event_id: event.id,
        from_state: event.from.map(Word),
        kind: Word(event.kind),
        link_key: event.link_key,
        reason: event.reason,
        thread_id: event.thread_id,
        to_state: event.to.map(Word),
    })
}

fn step_of(step: StepOf) -> Option<contract::PullRequestEvent> {
    Some(contract::PullRequestEvent {
        at: instant(step.at)?,
        kind: Word(step.step),
        label: step.name(),
        actor: step.actor,
        key: step.key,
        title: step.title,
    })
}
