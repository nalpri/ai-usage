//! What the Sessions of Codex asked the person, on its way from the rollouts to the store.

use std::sync::Arc;

use ai_usage_domain::work_observation::WorkObservation;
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
pub(super) async fn begin(host: &Arc<Host>) -> Result<CodexWorkPass, RunFailure> {
    let machine_id = host.machine.of_rows().id;
    host.write(move |writer| CodexWorkPass::begin(writer, &machine_id))
        .await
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
            run.go_on()?;
            let (recorded, has_refused_some) = host.write(record).await?;
            pass = recorded;
            has_refused |= has_refused_some;
        }
        if has_refused {
            return Err(RunFailure::Failed(events::observation_refused()));
        }
        run.go_on()?;
        host.write(move |writer| pass.complete(writer)).await
    }
}

#[cfg(test)]
mod tests {
    use ai_usage_config::catalogue::SourceId;
    use ai_usage_domain::instant::Instant;
    use ai_usage_domain::work_observation::WorkFormat;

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
        let pass = begin(&machine.host).await.unwrap();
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
        let pass = begin(&machine.host).await.unwrap();
        let work = CodexWork { pass, sessions };
        let refused = work.store(&machine.host, &run).await;
        assert_eq!(refused, Err(RunFailure::Failed(events::observation_refused())));
        assert_eq!(recorded(&machine), (MAX_SESSIONS + 2, false));
    }

    #[tokio::test]
    async fn a_pass_that_is_stopped_is_not_complete() {
        let machine = Fixture::new().await;
        let (run, _progress) = run_of(SourceId::CodexSessions);
        run.cancellation.cancel();
        for sessions in [Vec::new(), vec![asked_nothing("one".to_owned())]] {
            let pass = begin(&machine.host).await.unwrap();
            let work = CodexWork { pass, sessions };
            assert_eq!(work.store(&machine.host, &run).await, Err(RunFailure::Stopped));
            assert_eq!(recorded(&machine), (0, false));
        }
    }
}
