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
use tokio::task::yield_now;

use super::file::{Directory, Seen, look, require_same};
use super::{Answer, Failure, Registered, SERVER, alone, starts_the_earlier_server};

/// The exit codes that say which signal it was.
const INTERRUPTED: u8 = 128 + 2;
const TERMINATED: u8 = 128 + 15;

/// Each time that Codex is asked something.
const LIMITS: ProcessLimits = ProcessLimits {
    output_bytes: 1024 * 1024,
    time: Duration::from_secs(60),
};

/// What people call its configuration.
const FILE: &str = "config.toml of Codex";

pub(super) fn register(home: &Path, state: &Path, program: &str) -> Result<Answer, Failure> {
    // Something else than Codex may have been named by mistake.
    if !home.ends_with(".codex") {
        return Err(Failure::Other);
    }
    let directory = Directory::look(home).map_err(|_| Failure::Other)?;
    alone(state, &directory, || register_in(&directory, program))
}

fn register_in(directory: &Directory, program: &str) -> Result<Answer, Failure> {
    let configuration = directory.path.join("config.toml");
    let seen = look(&configuration)?;
    if seen == Seen::SomethingElse {
        return Err(Failure::Other);
    }
    let mut codex = Codex::new(Environment::of_this_process())?;
    let servers = codex.servers()?;
    let setting = format!(
        "command = {} in it, take its args away and have it enabled",
        json!(program)
    );
    let has_earlier = servers.iter().any(|server| {
        server["name"] != SERVER && server["enabled"] == true && starts_the_earlier_server(&server["transport"])
    });
    let answer = |registered| Answer::of(registered, has_earlier.then_some(FILE), &setting);
    if let Some(server) = ours(&servers) {
        return Ok(if is_ours(server, program) {
            answer(Registered::Unchanged)
        } else {
            Answer::name_taken(FILE, &format!("[mcp_servers.{SERVER}]"), &setting)
        });
    }
    directory.require_same()?;
    require_same(&configuration, seen)?;
    codex.ask(&["mcp", "add", SERVER, "--", program])?;
    if ours(&codex.servers()?).is_some_and(|server| is_ours(server, program)) {
        Ok(answer(Registered::Created))
    } else {
        Err(Failure::Other)
    }
}

/// The server that Codex knows by the name of this one.
fn ours(servers: &[Value]) -> Option<&Value> {
    servers.iter().find(|server| server["name"] == SERVER)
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
    environment: Environment,
    interrupt: Signal,
    runtime: Runtime,
    terminate: Signal,
}

impl Codex {
    fn new(environment: Environment) -> Result<Self, Failure> {
        let runtime = crate::runtime()?;
        let entered = runtime.enter();
        let [interrupt, terminate] = [SignalKind::interrupt(), SignalKind::terminate()].map(signal);
        drop(entered);
        Ok(Self {
            environment,
            interrupt: interrupt?,
            runtime,
            terminate: terminate?,
        })
    }

    /// The servers that it knows.
    fn servers(&mut self) -> Result<Vec<Value>, Failure> {
        match json_input::from_str(&self.ask(&["mcp", "list", "--json"])?) {
            Ok(Value::Array(servers)) => Ok(servers),
            Ok(_) | Err(_) => Err(Failure::Other),
        }
    }

    fn ask(&mut self, arguments: &[&str]) -> Result<String, Failure> {
        let Self {
            environment,
            interrupt,
            runtime,
            terminate,
        } = self;
        let command = ProcessCommand {
            program: environment.find("codex").ok_or(Failure::Other)?,
            arguments: arguments.iter().map(|argument| (*argument).to_owned()).collect(),
            directory: None,
            environment: environment.clone(),
        };
        runtime.block_on(async {
            // A signal may have come since the last question. The runtime hears of it here, before Codex is started again.
            yield_now().await;
            let is_stopped = CancellationToken::new();
            let mut asked = pin!(run(&command, LIMITS, &is_stopped, |_| None::<()>));
            let exit_code = tokio::select! {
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

#[cfg(test)]
mod tests {
    use std::fs::{self, Permissions};
    use std::os::unix::fs::PermissionsExt as _;

    use rustix::process::{Signal, getpid, kill_process};
    use tempfile::TempDir;

    use super::*;

    /// The system may be late to hand a signal over, so there are several tries.
    #[test]
    fn codex_is_not_started_after_a_signal() {
        let programs = TempDir::new().unwrap();
        let codex = programs.path().join("codex");
        // It cannot be started, and whoever tries is told so at once.
        fs::write(&codex, "#!/nowhere\n").unwrap();
        fs::set_permissions(&codex, Permissions::from_mode(0o700)).unwrap();
        for (signal, told) in [(Signal::INT, INTERRUPTED), (Signal::TERM, TERMINATED)] {
            let is_heard = |_| {
                let mut codex = Codex::new(Environment::default().with("PATH", programs.path())).unwrap();
                // It comes between two questions.
                drop(codex.ask(&[]));
                kill_process(getpid(), signal).unwrap();
                matches!(codex.ask(&[]), Err(Failure::Stopped { exit_code }) if exit_code == told)
            };
            assert!((0..100).any(is_heard), "{told}");
        }
    }
}
