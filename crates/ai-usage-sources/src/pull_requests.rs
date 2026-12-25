//! What GitHub says of pull requests, asked of `gh` with the logins that it keeps. The counterpart of
//! `github-pull-requests.ts` and `github-pull-request-discovery.ts` in `packages/local-collectors`.
//!
//! `gh` gives the token of a login once for each batch, and the calls after that have it in the variable `GH_TOKEN`: it is
//! in no argument, and nothing here prints or stores it. What `gh` writes on its standard error is thrown away, so the
//! exit code and the standard output alone tell why something failed.

mod answers;
mod look;
mod search;

use std::time::Duration;

use ai_usage_domain::pull_request::GITHUB;
use ai_usage_domain::text::trimmed;
use ai_usage_platform::process::bounded::{Completed, ProcessLimits, run};
use ai_usage_platform::process::environment::Environment;
use ai_usage_platform::process::{ProcessCommand, ProcessError};
use tokio_util::sync::CancellationToken;

pub use self::look::look_at;
pub use self::search::{Found, SearchFailure, SearchOutcome, search};

/// The client of GitHub, which holds the tokens of its logins.
pub const GH: &str = "gh";
/// For each call.
const LIMITS: ProcessLimits = ProcessLimits {
    output_bytes: 1024 * 1024,
    time: Duration::from_secs(10),
};
/// `gh` asks nobody anything, writes no colours, starts no pager and looks for no newer version of itself.
const VARIABLES: [(&str, &str); 5] = [
    ("CLICOLOR", "0"),
    ("GH_NO_UPDATE_NOTIFIER", "1"),
    ("GH_PAGER", "cat"),
    ("GH_PROMPT_DISABLED", "1"),
    ("NO_COLOR", "1"),
];
/// On Linux the tokens may be in the keyring of the desktop, which this leads to. It is an address and no secret.
const KEYRING: &str = "DBUS_SESSION_BUS_ADDRESS";
const TOKEN: &str = "GH_TOKEN";
/// `gh` ends with it when nobody is signed in.
const SIGNED_OUT: i32 = 4;

/// `gh` as one login.
struct Gh<'a> {
    /// In which it is looked for.
    environment: &'a Environment,
    /// What it is given.
    given: Environment,
    cancellation: &'a CancellationToken,
}

impl<'a> Gh<'a> {
    fn new(environment: &'a Environment, cancellation: &'a CancellationToken) -> Self {
        let mut given = environment.bounded();
        for (name, value) in VARIABLES {
            given = given.with(name, value);
        }
        if let Some(address) = environment.get(KEYRING).filter(|address| !address.is_empty()) {
            given = given.with(KEYRING, address);
        }
        Self {
            environment,
            given,
            cancellation,
        }
    }

    fn with(self, name: &str, value: &str) -> Self {
        Self {
            given: self.given.with(name, value),
            ..self
        }
    }

    async fn ask(&self, arguments: &[&str]) -> Result<Completed<()>, ProcessError> {
        let command = ProcessCommand {
            program: self.environment.find(GH).ok_or(ProcessError::Unavailable)?,
            arguments: arguments.iter().map(|argument| (*argument).to_owned()).collect(),
            directory: None,
            environment: self.given.clone(),
        };
        run(&command, LIMITS, self.cancellation, |_| None).await
    }

    /// The token of a login, or of the active one. It is asked for even then: `gh` may find it now and miss it in a later
    /// call. An answer without one is empty.
    async fn token(&self, login: Option<&str>) -> Result<Completed<()>, ProcessError> {
        let mut arguments = vec!["auth", "token"];
        arguments.extend(login.into_iter().flat_map(|login| ["--user", login]));
        arguments.extend(["--hostname", GITHUB]);
        let mut answer = self.ask(&arguments).await?;
        if answer.exit_code == 0 {
            answer.output = trimmed(&answer.output).to_owned();
        }
        Ok(answer)
    }
}

/// How the messages name what went wrong with a call.
const fn trouble(error: ProcessError) -> &'static str {
    match error {
        ProcessError::Unavailable | ProcessError::Refused => "unavailable",
        ProcessError::TimedOut => "timeout",
        ProcessError::OutputLimit => "output-limit",
        ProcessError::Signalled
        | ProcessError::OutputHeld
        | ProcessError::Undecodable
        | ProcessError::Closed
        | ProcessError::Cancelled => "failed",
    }
}
