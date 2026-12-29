//! The configuration of Codex. Only Codex writes it: it is asked what it has, told what to add, and asked again.

use std::path::Path;
use std::pin::pin;
use std::time::Duration;

use ai_usage_control::client::CancellationToken;
use ai_usage_domain::json_input;
use ai_usage_platform::process::ProcessCommand;
use ai_usage_platform::process::bounded::{ProcessLimits, run};
use ai_usage_platform::process::environment::Environment;
use serde_json::{Value, json};
use tokio::runtime::Runtime;
use tokio::signal::unix::{Signal, SignalKind, signal};

use super::file::{Directory, Seen, look, require_same};
use super::{Failure, Registered, SERVER, alone};

/// The exit codes that say which signal it was.
const INTERRUPTED: u8 = 128 + 2;
const TERMINATED: u8 = 128 + 15;

/// Each time that Codex is asked something.
const LIMITS: ProcessLimits = ProcessLimits {
    output_bytes: 1024 * 1024,
    time: Duration::from_secs(60),
};

pub(super) fn register(home: &Path, state: &Path, program: &str) -> Result<Registered, Failure> {
    // Something else than Codex may have been named by mistake.
    if !home.ends_with(".codex") {
        return Err(Failure::Other);
    }
    let directory = Directory::look(home).map_err(|_| Failure::Other)?;
    alone(state, &directory, || register_in(&directory, program))
}

fn register_in(directory: &Directory, program: &str) -> Result<Registered, Failure> {
    let configuration = directory.path.join("config.toml");
    let seen = look(&configuration)?;
    if seen == Seen::SomethingElse {
        return Err(Failure::Other);
    }
    let mut codex = Codex::new()?;
    if let Some(server) = codex.registered()? {
        return Ok(if is_ours(&server, program) {
            Registered::Unchanged
        } else {
            Registered::NameTaken
        });
    }
    directory.require_same()?;
    require_same(&configuration, seen)?;
    codex.ask(&["mcp", "add", SERVER, "--", program])?;
    let server = codex.registered()?;
    if server.is_some_and(|server| is_ours(&server, program)) {
        Ok(Registered::Created)
    } else {
        Err(Failure::Other)
    }
}

fn is_ours(server: &Value, program: &str) -> bool {
    let transport = &server["transport"];
    server["enabled"] == true
        && transport["type"] == "stdio"
        && transport["command"] == program
        && transport["args"] == json!([])
}

/// Codex, while it is asked one thing after the other. It is alone in its group, so whoever stops this program from the
/// terminal does not reach it. It is stopped with this program all the same.
struct Codex {
    interrupt: Signal,
    runtime: Runtime,
    terminate: Signal,
}

impl Codex {
    fn new() -> Result<Self, Failure> {
        let runtime = crate::runtime()?;
        let entered = runtime.enter();
        let [interrupt, terminate] = [SignalKind::interrupt(), SignalKind::terminate()].map(signal);
        drop(entered);
        Ok(Self {
            interrupt: interrupt?,
            runtime,
            terminate: terminate?,
        })
    }

    /// The server that it knows by the name of this one.
    fn registered(&mut self) -> Result<Option<Value>, Failure> {
        let servers = json_input::from_str(&self.ask(&["mcp", "list", "--json"])?);
        let servers: Value = servers.map_err(|_| Failure::Other)?;
        let servers = servers.as_array().ok_or(Failure::Other)?;
        Ok(servers.iter().find(|server| server["name"] == SERVER).cloned())
    }

    fn ask(&mut self, arguments: &[&str]) -> Result<String, Failure> {
        let environment = Environment::of_this_process();
        let command = ProcessCommand {
            program: environment.find("codex").ok_or(Failure::Other)?,
            arguments: arguments.iter().map(|argument| (*argument).to_owned()).collect(),
            directory: None,
            environment,
        };
        let Self {
            interrupt,
            runtime,
            terminate,
        } = self;
        runtime.block_on(async {
            let is_stopped = CancellationToken::new();
            let mut asked = pin!(run(&command, LIMITS, &is_stopped, |_| None::<()>));
            let exit_code = tokio::select! {
                // It may have come since the last question.
                biased;
                _ = interrupt.recv() => INTERRUPTED,
                _ = terminate.recv() => TERMINATED,
                ended = &mut asked => {
                    let answer = ended.ok().filter(|answer| answer.exit_code == 0);
                    return answer.map(|answer| answer.output).ok_or(Failure::Other);
                }
            };
            // Nobody else may change the configuration before Codex is gone.
            is_stopped.cancel();
            drop(asked.await);
            Err(Failure::Stopped { exit_code })
        })
    }
}
