//! An engine that is started for one command and ends with it.

use std::future::pending;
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
use rustix::process::{Pid, Signal, kill_process, kill_process_group};
use serde_json::Value;
use tokio::io::{AsyncRead, AsyncReadExt as _};
use tokio::process::Child;
use tokio::time::{sleep, timeout};
use tokio_util::sync::CancellationToken;

use super::startup::{StartupDiagnostic, Watcher};
use super::{Engine, EngineError, require_ready};

/// How long an engine that was told to stop may take to leave the store in order.
const GRACE: Duration = Duration::from_secs(1);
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
    let mut process = Foreground::start(engine, &request)?;
    let ended = tokio::select! {
        biased;
        () = cancelled.cancelled() => Err(EngineError::Cancelled),
        () = sleep(longest) => Err(EngineError::TimedOut),
        ended = process.ended() => ended,
    };
    let is_cancelled = cancelled.is_cancelled();
    process
        .stop(if is_cancelled { Signal::INT } else { Signal::TERM })
        .await;
    if is_cancelled {
        return Err(EngineError::Cancelled);
    }
    answer_of(ended?, &request)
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

/// The engine as a child that leads a process group of its own. Ctrl-C in a terminal reaches this program alone, which
/// passes it on once: an engine that is told twice leaves at once, and its lock stays behind.
struct Foreground {
    child: Child,
    /// `None` once the child is reaped, since the system may then give its number to another process.
    leader: Option<Pid>,
}

impl Foreground {
    fn start(engine: &Engine<'_>, request: &CommandRequest) -> Result<Self, EngineError> {
        let request = request.to_json().map_err(|_| EngineError::Unavailable)?;
        let paths = engine.paths;
        let child = tokio::process::Command::new(&engine.program)
            .arg("once")
            .arg(request)
            .current_dir(&paths.working_directory)
            .env("AI_USAGE_DATABASE_PATH", &paths.database)
            .env("AI_USAGE_ENGINE_STATE_DIR", &paths.state)
            .env("AI_USAGE_HOME", &paths.home)
            .env("AI_USAGE_ROOT_DIR", &paths.installation)
            .env("AI_USAGE_TEMP_ROOT", &paths.temporary_root)
            .env("HOME", &paths.home)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .process_group(0)
            .kill_on_drop(true)
            .spawn()
            .map_err(|_| EngineError::Unavailable)?;
        let leader = child.id().and_then(|id| i32::try_from(id).ok()).and_then(Pid::from_raw);
        Ok(Self { child, leader })
    }

    /// Waits until the engine ended and closed both outputs.
    async fn ended(&mut self) -> Result<Ended, EngineError> {
        // Both stay with the child: an engine that is told to stop before this ends still has something to say.
        let (output, errors) = (&mut self.child.stdout, &mut self.child.stderr);
        let answer = async {
            let mut answer = Vec::new();
            each_chunk(output.as_mut(), |chunk| {
                answer.extend_from_slice(chunk);
                if answer.len() > bounds::FOREGROUND_OUTCOME {
                    return Err(EngineError::AnswerTooLarge);
                }
                Ok(())
            })
            .await?;
            Ok::<_, EngineError>(answer)
        };
        let diagnostic = async {
            let mut watcher = Watcher::default();
            each_chunk(errors.as_mut(), |chunk| {
                watcher.read(chunk);
                Ok(())
            })
            .await?;
            Ok(watcher.finish())
        };
        let (answer, diagnostic) = tokio::try_join!(answer, diagnostic)?;
        let status = self.child.wait().await.map_err(|_| EngineError::Unavailable)?;
        self.leader = None;
        Ok(Ended {
            is_success: status.success(),
            answer,
            diagnostic,
        })
    }

    /// Asks an engine that still runs to stop, and kills it with all that it started when it does not.
    async fn stop(mut self, signal: Signal) {
        let Some(leader) = self.leader else {
            return;
        };
        // Nobody listens to its last words any more, but an engine whose words find no reader dies of them, and leaves the
        // store as it is.
        let (mut output, mut errors) = (self.child.stdout.take(), self.child.stderr.take());
        let unheard = async {
            let _are_read = tokio::join!(
                each_chunk(output.as_mut(), |_| Ok(())),
                each_chunk(errors.as_mut(), |_| Ok(()))
            );
            pending::<()>().await;
        };
        // The one failure is that it is gone.
        let _is_told = kill_process(leader, signal);
        let has_stopped = tokio::select! {
            stopped = timeout(GRACE, self.child.wait()) => stopped.is_ok(),
            () = unheard => false,
        };
        if !has_stopped {
            let _is_killed = kill_process_group(leader, Signal::KILL);
            let _status = self.child.wait().await;
        }
        self.leader = None;
    }
}

impl Drop for Foreground {
    fn drop(&mut self) {
        if let Some(leader) = self.leader {
            let _is_killed = kill_process_group(leader, Signal::KILL);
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
