//! The configuration of Codex. Only Codex writes it: it is asked what it has, told what to add, and asked again.

use std::path::Path;
use std::time::Duration;

use ai_usage_control::client::CancellationToken;
use ai_usage_domain::json_input;
use ai_usage_platform::process::ProcessCommand;
use ai_usage_platform::process::bounded::{ProcessLimits, run};
use ai_usage_platform::process::environment::Environment;
use serde_json::{Value, json};

use super::file::{Directory, Seen, look, require_same};
use super::{Failure, Registered, SERVER, alone};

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
    if let Some(server) = registered()? {
        return Ok(if is_ours(&server, program) {
            Registered::Unchanged
        } else {
            Registered::NameTaken
        });
    }
    directory.require_same()?;
    require_same(&configuration, seen)?;
    ask(&["mcp", "add", SERVER, "--", program])?;
    let server = registered()?;
    if server.is_some_and(|server| is_ours(&server, program)) {
        Ok(Registered::Created)
    } else {
        Err(Failure::Other)
    }
}

/// The server that Codex knows by the name of this one.
fn registered() -> Result<Option<Value>, Failure> {
    let servers = json_input::from_str(&ask(&["mcp", "list", "--json"])?);
    let servers: Value = servers.map_err(|_| Failure::Other)?;
    let servers = servers.as_array().ok_or(Failure::Other)?;
    Ok(servers.iter().find(|server| server["name"] == SERVER).cloned())
}

fn is_ours(server: &Value, program: &str) -> bool {
    let transport = &server["transport"];
    server["enabled"] == true
        && transport["type"] == "stdio"
        && transport["command"] == program
        && transport["args"] == json!([])
}

fn ask(arguments: &[&str]) -> Result<String, Failure> {
    let environment = Environment::of_this_process();
    let command = ProcessCommand {
        program: environment.find("codex").ok_or(Failure::Other)?,
        arguments: arguments.iter().map(|argument| (*argument).to_owned()).collect(),
        directory: None,
        environment,
    };
    let ended = crate::runtime()?.block_on(run(&command, LIMITS, &CancellationToken::new(), |_| None::<()>));
    let answer = ended.ok().filter(|answer| answer.exit_code == 0);
    answer.map(|answer| answer.output).ok_or(Failure::Other)
}
