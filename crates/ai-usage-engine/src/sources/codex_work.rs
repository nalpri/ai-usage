//! What the Sessions of Codex asked the person, on its way from the rollouts to the store.

use std::sync::Arc;

use ai_usage_domain::work_observation::WorkObservation;
use ai_usage_store::StoreError;
use ai_usage_store_writer::StoreWriter;
use ai_usage_store_writer::codex_work::{CodexWorkPass, MAX_SESSIONS};

use super::{Host, Run, RunFailure};
use crate::events;

/// What a pass over the rollouts found.
pub(super) struct CodexWork {
    pub(super) pass: CodexWorkPass,
    pub(super) sessions: Vec<WorkObservation>,
}

/// Begins a pass, before it is known whether there is a rollout: a pass that is not completed tells of no Session what it
/// did not ask.
pub(super) async fn begin(host: &Arc<Host>, run: &Run) -> Result<CodexWorkPass, RunFailure> {
    let machine_id = host.machine.of_rows().id;
    write(host, run, move |writer| CodexWorkPass::begin(writer, &machine_id)).await
}

/// Runs `work` on the store, unless the run was stopped by the time that it has its turn.
async fn write<T: Send + 'static>(
    host: &Arc<Host>,
    run: &Run,
    work: impl FnOnce(&mut StoreWriter) -> Result<T, StoreError> + Send + 'static,
) -> Result<T, RunFailure> {
    let cancellation = run.cancellation.clone();
    let work = move |writer: &mut StoreWriter| {
        if cancellation.is_cancelled() {
            return Ok(None);
        }
        work(writer).map(Some)
    };
    host.write(work).await?.ok_or(RunFailure::Stopped)
}

impl CodexWork {
    /// Records all Sessions, in as many parts as it takes, then completes the pass. It fails when the store refused one of
    /// them, since nobody would know that its questions are missing.
    pub(super) async fn store(self, host: &Arc<Host>, run: &Run) -> Result<(), RunFailure> {
        let Self { mut pass, sessions } = self;
        let mut sessions = sessions.into_iter();
        let now = host.clock.now();
        let mut has_refused = false;
        loop {
            let part: Vec<WorkObservation> = sessions.by_ref().take(MAX_SESSIONS).collect();
            if part.is_empty() {
                break;
            }
            let record = move |writer: &mut StoreWriter| {
                let refused = pass.record(writer, &part, now)?;
                Ok((pass, refused > 0))
            };
            let (recorded, has_refused_some) = write(host, run, record).await?;
            pass = recorded;
            has_refused |= has_refused_some;
        }
        if has_refused {
            return Err(RunFailure::Failed(events::observation_refused()));
        }
        write(host, run, move |writer| pass.complete(writer)).await
    }
}

#[cfg(test)]
mod tests {
    use std::pin::pin;

    use ai_usage_config::catalogue::SourceId;
    use ai_usage_domain::instant::Instant;
    use ai_usage_domain::work_observation::WorkFormat;
    use futures_util::poll;

    use super::*;
    use crate::sources::fixture::{Fixture, run_of};

    fn asked_nothing(session_id: String) -> WorkObservation {
        WorkObservation {
            format: WorkFormat::CodexV1,
            source_session_id: session_id,
            originator: None,
            source: None,
            thread_source: None,
            forked_from_id: None,
            last_event_at: Instant::from_ms(0).unwrap(),
            latest_user_message_at: None,
            requests: Vec::new(),
            omitted_requests: 0,
            rejected_records: 0,
        }
    }

    /// How many Sessions are recorded, and whether the pass is complete.
    fn recorded(machine: &Fixture) -> (usize, bool) {
        let store = rusqlite::Connection::open(machine.path("store/usage.sqlite")).unwrap();
        let query = "SELECT (SELECT count(*) FROM codex_work_observations), complete
                     FROM codex_work_collection_coverage WHERE source_session_id = ''";
        store
            .query_row(query, [], |row| Ok((row.get(0)?, row.get(1)?)))
            .unwrap()
    }

    #[tokio::test]
    async fn a_pass_is_complete_when_every_part_of_it_is_recorded() {
        let machine = Fixture::new().await;
        let (run, _progress) = run_of(SourceId::CodexSessions);
        let mut sessions: Vec<WorkObservation> = (0..=MAX_SESSIONS)
            .map(|index| asked_nothing(format!("session-{index}")))
            .collect();
        let pass = begin(&machine.host, &run).await.unwrap();
        assert_eq!(recorded(&machine), (0, false));
        let work = CodexWork {
            pass,
            sessions: sessions.clone(),
        };
        work.store(&machine.host, &run).await.unwrap();
        assert_eq!(recorded(&machine), (MAX_SESSIONS + 1, true));

        // One that is refused leaves out nothing of the parts after it.
        sessions.first_mut().unwrap().source_session_id = " ".to_owned();
        sessions.push(asked_nothing("another".to_owned()));
        let pass = begin(&machine.host, &run).await.unwrap();
        let work = CodexWork { pass, sessions };
        let refused = work.store(&machine.host, &run).await;
        assert_eq!(refused, Err(RunFailure::Failed(events::observation_refused())));
        assert_eq!(recorded(&machine), (MAX_SESSIONS + 2, false));
    }

    /// The store is busy when `step` asks for it, and the run is stopped before that is over.
    async fn stopped_while_it_waits(machine: &Fixture, run: &Run, step: impl Future<Output = Result<(), RunFailure>>) {
        let turn = machine.turn().await;
        let mut step = pin!(step);
        assert!(poll!(step.as_mut()).is_pending());
        run.cancellation.cancel();
        turn.end().await;
        assert_eq!(step.await, Err(RunFailure::Stopped));
    }

    #[tokio::test]
    async fn a_pass_that_is_stopped_is_not_complete() {
        let machine = Fixture::new().await;
        let (run, _progress) = run_of(SourceId::CodexSessions);
        let pass = begin(&machine.host, &run).await.unwrap();
        let sessions = Vec::new();
        CodexWork { pass, sessions }.store(&machine.host, &run).await.unwrap();
        // A pass that never begins leaves the one before it as it was.
        stopped_while_it_waits(&machine, &run, async { begin(&machine.host, &run).await.map(drop) }).await;
        assert_eq!(recorded(&machine), (0, true));

        for sessions in [Vec::new(), vec![asked_nothing("one".to_owned())]] {
            let (run, _progress) = run_of(SourceId::CodexSessions);
            let pass = begin(&machine.host, &run).await.unwrap();
            let work = CodexWork { pass, sessions };
            stopped_while_it_waits(&machine, &run, work.store(&machine.host, &run)).await;
            assert_eq!(recorded(&machine), (0, false));
        }
    }
}
