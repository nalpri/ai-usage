//! The clients that a review can run with here: which are installed, in which version, and who is signed in to them.
//!
//! An observation helps to choose who reviews. It is no data of a report, so it asks for no publication, and the log does
//! not count it as a change.

use std::sync::Arc;

use ai_usage_config::catalogue::SourceId;
use ai_usage_control::bounds;
use ai_usage_control::source_control::{Progress, ProgressPhase, Warning};
use ai_usage_domain::executor::{ExecutorObservation, ObservationOutcome};
use ai_usage_domain::text::cut;
use ai_usage_sources::executors::{ExecutorError, is_any_installed, observe};
use ai_usage_store_writer::executors::record_observations;
use futures_util::future::BoxFuture;

use super::{Detection, Host, Lane, Run, RunFailure, RunReport, RunResult, Source};
use crate::{events, report};

const SOURCE: SourceId = SourceId::ExecutorsCapabilities;

pub(super) struct ExecutorCapabilities {
    host: Arc<Host>,
}

impl ExecutorCapabilities {
    pub(super) fn new(host: Arc<Host>) -> Self {
        Self { host }
    }

    async fn collect(self: Arc<Self>, run: Run) -> RunResult {
        run.progress.tell(Progress {
            completed: None,
            message: None,
            phase: ProgressPhase::Reading,
            total: None,
        });
        let host = &self.host;
        let source = Arc::clone(&self);
        let looking = tokio::task::spawn_blocking(move || source.detect().is_detected());
        if !looking.await.unwrap_or(false) {
            return Err(RunFailure::InputGone);
        }
        let machine_id = host.machine.current().id;
        let observing = observe(&host.quota.environment, &machine_id, &host.clock, &run.cancellation);
        let observations = observing.await.map_err(|error| match error {
            ExecutorError::Cancelled => RunFailure::Stopped,
            ExecutorError::Unsound => {
                report::source_failed(SOURCE, "observation-unsound");
                RunFailure::Failed(events::observation_refused())
            }
        })?;
        // It may have been stopped while the last client was ended, whose answer was there already.
        run.go_on()?;
        let input_count = u64::try_from(observations.len()).unwrap_or(u64::MAX);
        run.progress.tell(Progress {
            completed: Some(0),
            message: None,
            phase: ProgressPhase::Importing,
            total: Some(input_count),
        });
        let warnings = observations.iter().filter_map(warning_of).collect();
        let output_count = host
            .write(SOURCE, move |writer| record_observations(writer, &observations))
            .await?;
        Ok(RunReport {
            input_count,
            output_count,
            warnings,
            has_changed: false,
            has_stored: false,
            has_to_back_off: false,
        })
    }
}

/// That a client is not installed is a fact, and one that gave no answer is worth a look.
fn warning_of(seen: &ExecutorObservation) -> Option<Warning> {
    match seen.outcome {
        ObservationOutcome::Observed | ObservationOutcome::Unavailable => return None,
        ObservationOutcome::Timeout | ObservationOutcome::Invalid => {}
    }
    let harness = seen.harness.as_str();
    let message = format!("{harness}: {}", seen.auth_evidence);
    Some(Warning {
        code: format!("executor-{harness}-{}", seen.outcome.as_str()),
        message: Some(cut(&message, bounds::MESSAGE).into_owned()),
    })
}

impl Source for ExecutorCapabilities {
    fn id(&self) -> SourceId {
        SOURCE
    }

    /// The clients are the ones that the quota sources ask, so they are not asked by both at once.
    fn lane(&self) -> Lane {
        Lane::Provider
    }

    fn detect(&self) -> Detection {
        Detection::of(is_any_installed(&self.host.quota.environment))
    }

    fn run(self: Arc<Self>, run: Run) -> BoxFuture<'static, RunResult> {
        Box::pin(self.collect(run))
    }
}

#[cfg(test)]
mod tests {
    use std::path::Path;
    use std::time::Duration;

    use ai_usage_domain::executor::{AuthState, ExecutorHarness};
    use jiff::Timestamp;

    use super::*;
    use crate::sources::fixture::{Fixture, run_of};

    #[test]
    fn only_a_client_that_gave_no_answer_is_a_warning() {
        let warning = |outcome, auth_evidence: &str| {
            warning_of(&ExecutorObservation {
                account_fingerprint: None,
                auth_evidence: auth_evidence.to_owned(),
                auth_method: None,
                auth_state: AuthState::Unknown,
                binary_path: None,
                harness: ExecutorHarness::ClaudeCode,
                machine_id: "machine-one".to_owned(),
                observed_at: Timestamp::UNIX_EPOCH.into(),
                outcome,
                version: None,
            })
        };
        assert_eq!(warning(ObservationOutcome::Observed, "answered"), None);
        assert_eq!(warning(ObservationOutcome::Unavailable, "not found"), None);
        let timeout = Warning {
            code: "executor-claude-code-timeout".to_owned(),
            message: Some("claude-code: claude auth status timed-out".to_owned()),
        };
        let evidence = "claude auth status timed-out";
        assert_eq!(warning(ObservationOutcome::Timeout, evidence), Some(timeout));
        let invalid = Warning {
            code: "executor-claude-code-invalid".to_owned(),
            message: Some(format!("claude-code: {}", "é".repeat(227))),
        };
        assert_eq!(warning(ObservationOutcome::Invalid, &"é".repeat(256)), Some(invalid));
    }

    #[tokio::test]
    async fn a_machine_that_has_no_client_any_more_has_no_observation() {
        let machine = Fixture::new().await;
        let source = Arc::new(ExecutorCapabilities::new(machine.with_programs("programs")));
        assert!(!source.detect().is_detected());
        let (run, _progress) = run_of(SOURCE);
        assert_eq!(source.run(run).await, Err(RunFailure::InputGone));
    }

    #[tokio::test]
    async fn a_run_that_is_stopped_stores_nothing() {
        let machine = Fixture::new().await;
        with_a_client(&machine);
        let source = Arc::new(ExecutorCapabilities::new(machine.with_programs("programs")));
        let (run, _progress) = run_of(SOURCE);
        run.cancellation.cancel();
        assert_eq!(source.run(run).await, Err(RunFailure::Stopped));
    }

    #[tokio::test]
    async fn a_run_that_is_stopped_while_its_last_client_ends_stores_nothing() {
        let machine = Fixture::new().await;
        std::fs::create_dir(machine.path("programs")).unwrap();
        let client = Path::new(env!("CARGO_MANIFEST_DIR")).join("../ai-usage-sources/tests/clients/client");
        std::os::unix::fs::symlink(client.canonicalize().unwrap(), machine.path("programs/codex")).unwrap();
        let tools = std::env::var("PATH").unwrap();
        std::fs::write(machine.path("tools"), format!("PATH='{tools}'\n")).unwrap();
        // The app server answers everything, says that it was told to end, and goes on.
        let behaviour = r#"case "$1" in
            --version) say 1.2.3 ;;
            app-server) trap arrive TERM; ask; say '{"id":1,"result":{}}'; ask; ask; say '{"id":2,"result":{"account":null}}'; stay ;;
        esac"#;
        std::fs::write(machine.path("behaviour"), behaviour).unwrap();
        let mut host = machine.with_programs("programs");
        let programs = Arc::get_mut(&mut host).unwrap();
        programs.quota.environment = programs.quota.environment.clone().with("HOME", machine.path(""));
        let source = Arc::new(ExecutorCapabilities::new(host));
        let (run, mut progress) = run_of(SOURCE);
        let cancellation = run.cancellation.clone();
        let is_told_to_end = async {
            while !machine.path("arrived").exists() {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        };
        let running = async {
            let mut running = source.run(run);
            tokio::select! {
                biased;
                () = is_told_to_end => cancellation.cancel(),
                ended = &mut running => panic!("the client never said that it was told to end: {ended:?}"),
            }
            running.await
        };
        let ended = tokio::time::timeout(Duration::from_secs(60), running).await;
        assert_eq!(ended.unwrap(), Err(RunFailure::Stopped));
        let (_, reading) = progress.try_recv().unwrap();
        assert_eq!(reading.phase, ProgressPhase::Reading);
        assert!(progress.try_recv().is_err());
    }

    fn with_a_client(machine: &Fixture) {
        std::fs::create_dir(machine.path("programs")).unwrap();
        std::os::unix::fs::symlink("/bin/sh", machine.path("programs/codex")).unwrap();
    }

    /// The clients are there, and neither can be started: that is an observation of each.
    #[tokio::test]
    async fn a_run_tells_how_far_it_is_and_what_it_stored() {
        let machine = Fixture::new().await;
        with_a_client(&machine);
        let mut host = machine.with_programs("programs");
        let programs = Arc::get_mut(&mut host).unwrap();
        let environment = programs.quota.environment.clone();
        programs.quota.environment = environment.with("AI_USAGE_CODEX_EXECUTABLE", "programs/codex");
        let source = Arc::new(ExecutorCapabilities::new(Arc::clone(&host)));
        let (run, mut progress) = run_of(SOURCE);
        let stored = RunReport {
            input_count: 2,
            output_count: 2,
            ..RunReport::default()
        };
        assert_eq!(source.run(run).await, Ok(stored));
        let mut phases = Vec::new();
        while let Ok((SOURCE, step)) = progress.try_recv() {
            phases.push((step.phase, step.completed, step.total));
        }
        let expected = [
            (ProgressPhase::Reading, None, None),
            (ProgressPhase::Importing, Some(0), Some(2)),
        ];
        assert_eq!(phases, expected);
    }
}
