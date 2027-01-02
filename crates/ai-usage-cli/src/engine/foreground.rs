//! An engine that is started for one command and ends with it.

use std::future::pending;
use std::pin::pin;
use std::process::Stdio;
use std::time::Duration;

use ai_usage_control::bounds;
use ai_usage_control::command::Command;
use ai_usage_control::document::Document as _;
use ai_usage_control::envelope::{CommandRequest, ForegroundOutcome};
use ai_usage_control::execution::Execution;
use ai_usage_control::identity::CommandId;
use ai_usage_control::output::Output;
use ai_usage_domain::json_input;
use ai_usage_platform::process::ProcessCommand;
use ai_usage_platform::process::environment::Environment;
use ai_usage_platform::process::group::ProcessGroup;
use ai_usage_platform::process::session;
use rustix::process::Signal;
use serde_json::Value;
use tokio::io::{AsyncRead, AsyncReadExt as _};
use tokio::process::{ChildStderr, ChildStdout};
use tokio::time::{sleep, timeout};
use tokio_util::sync::CancellationToken;

use super::startup::{BYTE_ORDER_MARK, StartupDiagnostic, Watcher};
use super::{Engine, EngineError, require_ready};

/// How long an engine that was told to stop may take to leave the store in order.
const GRACE: Duration = Duration::from_secs(1);
/// How long what a gone engine wrote may take to be read, when a process that nobody reaches holds its outputs.
const HELD: Duration = Duration::from_secs(5);
const CHUNK: usize = 16 * 1024;

pub(super) async fn run(
    engine: &Engine<'_>,
    command: Command,
    cancelled: &CancellationToken,
) -> Result<Output, EngineError> {
    if cancelled.is_cancelled() {
        return Err(EngineError::Cancelled);
    }
    let longest = Execution::longest(&command);
    let request = CommandRequest {
        command,
        command_id: CommandId::random(),
    };
    let process = Foreground::start(engine, &request)?;
    carry_out(process, &request, sleep(longest), cancelled).await
}

/// Waits for the answer of the engine until it is `too_late`.
async fn carry_out(
    mut process: Foreground,
    request: &CommandRequest,
    too_late: impl Future<Output = ()>,
    cancelled: &CancellationToken,
) -> Result<Output, EngineError> {
    let ended = tokio::select! {
        biased;
        () = cancelled.cancelled() => Err(EngineError::Cancelled),
        () = too_late => Err(EngineError::TimedOut),
        ended = process.ended() => ended,
    };
    let is_cancelled = cancelled.is_cancelled();
    if is_cancelled || ended.is_err() {
        process
            .leave(if is_cancelled { Signal::INT } else { Signal::TERM })
            .await;
    }
    // Whatever is left of its group goes with it, also when the engine itself ended in time.
    let status = process.group.kill().await;
    if is_cancelled {
        return Err(EngineError::Cancelled);
    }
    ended?;
    if status.is_some_and(session::is_not_started) {
        return Err(EngineError::Unavailable);
    }
    let ended = Ended {
        is_success: status.is_some_and(|status| status.success()),
        answer: process.answer,
        diagnostic: process.diagnostics.finish(),
    };
    answer_of(ended, request)
}

struct Ended {
    is_success: bool,
    answer: Vec<u8>,
    diagnostic: Option<StartupDiagnostic>,
}

/// What the engine answered to this request, and nothing that it answered to another one.
fn answer_of(ended: Ended, request: &CommandRequest) -> Result<Output, EngineError> {
    let Ended {
        is_success,
        answer,
        diagnostic,
    } = ended;
    let Some(answer) = std::str::from_utf8(&answer)
        .ok()
        .map(|answer| answer.strip_prefix(BYTE_ORDER_MARK).unwrap_or(answer))
        .and_then(|answer| json_input::from_str::<Value>(answer).ok())
    else {
        return Err(if is_success {
            EngineError::InvalidAnswer
        } else {
            EngineError::Failed(diagnostic)
        });
    };
    match ForegroundOutcome::read(&answer).map_err(|_| EngineError::Unavailable)? {
        ForegroundOutcome::AdmissionRejected { error, .. } => Err(EngineError::Refused(error.message)),
        ForegroundOutcome::CommandCompleted { completion, status } => {
            require_ready(&status)?;
            if completion.command_id != request.command_id || completion.command != request.command.name() {
                return Err(EngineError::AnotherCommand);
            }
            let output = completion
                .outcome
                .map_err(|error| EngineError::Refused(error.message))?;
            if is_success {
                Ok(output)
            } else {
                Err(EngineError::Failed(diagnostic))
            }
        }
    }
}

/// The engine as a child that leads a session of its own. Ctrl-C in a terminal reaches this program alone, which passes it
/// on once: an engine that is told twice leaves at once, and its lock stays behind. A client of the engine that asks for
/// the terminal finds none.
struct Foreground {
    group: ProcessGroup,
    output: Option<ChildStdout>,
    errors: Option<ChildStderr>,
    answer: Vec<u8>,
    diagnostics: Watcher,
}

impl Foreground {
    fn start(engine: &Engine<'_>, request: &CommandRequest) -> Result<Self, EngineError> {
        let request = request.to_json().map_err(|_| EngineError::Unavailable)?;
        let paths = engine.paths;
        let command = ProcessCommand {
            program: engine.program.clone(),
            arguments: vec!["once".to_owned(), request],
            directory: Some(paths.working_directory.clone()),
            environment: Environment::of_this_process()
                .with("AI_USAGE_DATABASE_PATH", &paths.database)
                .with("AI_USAGE_ENGINE_STATE_DIR", &paths.state)
                .with("AI_USAGE_HOME", &paths.home)
                .with("AI_USAGE_ROOT_DIR", &paths.installation)
                .with("AI_USAGE_TEMP_ROOT", &paths.temporary_root)
                .with("HOME", &paths.home),
        };
        let group = ProcessGroup::start_session(&command, Stdio::null(), Stdio::piped())
            .map_err(|_| EngineError::Unavailable)?;
        Ok(Self::of(group))
    }

    fn of(mut group: ProcessGroup) -> Self {
        Self {
            output: group.take_output(),
            errors: group.take_errors(),
            group,
            answer: Vec::new(),
            diagnostics: Watcher::default(),
        }
    }

    /// Listens until the engine ended. What it started ends with it.
    async fn ended(&mut self) -> Result<(), EngineError> {
        let (group, answer, diagnostics) = (&mut self.group, &mut self.answer, &mut self.diagnostics);
        let listening = async {
            tokio::try_join!(
                each_chunk(self.output.as_mut(), |chunk| {
                    answer.extend_from_slice(chunk);
                    if answer.len() > bounds::FOREGROUND_OUTCOME {
                        return Err(EngineError::AnswerTooLarge);
                    }
                    Ok(())
                }),
                each_chunk(self.errors.as_mut(), |chunk| {
                    diagnostics.read(chunk);
                    Ok(())
                }),
            )
        };
        let mut listening = pin!(listening);
        tokio::select! {
            heard = &mut listening => {
                heard?;
                group.ended().await;
            }
            () = group.ended() => {
                // A process that it left behind holds the outputs open, and has nothing to add to the answer.
                group.signal(Signal::KILL);
                // One that left the group as well is not waited for. What the engine wrote was read before.
                if let Ok(heard) = timeout(HELD, listening).await {
                    heard?;
                }
            }
        }
        Ok(())
    }

    /// Asks an engine that still runs to stop. Its answer is not wanted any more, but it is listened to: an engine whose
    /// last words find no reader dies of them, and leaves the store as it is.
    async fn leave(&mut self, signal: Signal) {
        self.group.tell(signal);
        let unheard = async {
            let _are_read = tokio::join!(
                each_chunk(self.output.as_mut(), |_| Ok(())),
                each_chunk(self.errors.as_mut(), |_| Ok(()))
            );
            pending::<()>().await;
        };
        tokio::select! {
            // It is killed when it takes longer.
            _is_on_time = timeout(GRACE, self.group.ended()) => {}
            () = unheard => {}
        }
    }
}

/// Reads until the other side closes. An output that cannot be read has nothing more to give either.
async fn each_chunk(
    source: Option<&mut (impl AsyncRead + Unpin)>,
    mut take: impl FnMut(&[u8]) -> Result<(), EngineError>,
) -> Result<(), EngineError> {
    let Some(source) = source else {
        return Ok(());
    };
    let mut chunk = vec![0; CHUNK];
    loop {
        let read = source.read(&mut chunk).await.unwrap_or(0);
        match chunk.get(..read) {
            None | Some([]) => return Ok(()),
            Some(bytes) => take(bytes)?,
        }
    }
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::path::Path;
    use std::time::Instant;

    use rustix::process::{Pid, test_kill_process};

    use super::*;

    /// A script or a timer would wait for ever for a command that waits for ever.
    #[tokio::test]
    async fn an_engine_that_never_answers_is_told_to_stop_and_then_killed() {
        let place = tempfile::tempdir().unwrap();
        let at = |name: &str| place.path().join(name);
        let silent = ProcessCommand {
            program: Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/process/silent-engine"),
            arguments: vec!["once".to_owned()],
            directory: None,
            environment: Environment::of_this_process().with("AI_USAGE_TEMP_ROOT", place.path()),
        };
        let group = ProcessGroup::start_with_os_error(&silent, Stdio::null(), Stdio::piped()).unwrap();
        let engine = Pid::from_raw(group.pid().unwrap().cast_signed()).unwrap();
        // It listens by then, and has heard nothing.
        let too_late = async {
            while !at("listens").exists() {
                sleep(Duration::from_millis(5)).await;
            }
            assert!(!at("told").exists());
        };
        let request = CommandRequest {
            command: Command::Publish,
            command_id: CommandId::random(),
        };
        let never = CancellationToken::new();
        let begun = Instant::now();
        let ended = carry_out(Foreground::of(group), &request, too_late, &never);
        let ended = timeout(Duration::from_secs(60), ended).await.unwrap();
        assert!(matches!(ended, Err(EngineError::TimedOut)), "{ended:?}");
        assert!(begun.elapsed() >= GRACE, "it got no time to stop");
        assert_eq!(fs::read_to_string(at("told")).unwrap(), "TERM\n");
        assert!(test_kill_process(engine).is_err(), "it still runs");
    }
}
