//! What this machine can run a review or a delegated task with. Each client that could is asked for its version, and for
//! who is signed in to it, with commands of its own that open no session and send nothing to a model.
//!
//! No credential is read here. An account becomes a digest, and the evidence of an observation is made of exit codes and
//! of words of this program. Two texts are kept as a client writes them, as in the reference: its version, and the word
//! for the way somebody signed in. An address in one of them is stored with it.

use std::ffi::OsStr;
use std::fmt;
use std::sync::LazyLock;
use std::time::Duration;

use ai_usage_domain::executor::{
    AuthState, ExecutorHarness, ExecutorObservation, MAX_AUTH_METHOD, MAX_TEXT, ObservationOutcome,
    claude_account_identity,
};
use ai_usage_domain::json_input::from_str;
use ai_usage_domain::quota::codex::account_identity;
use ai_usage_domain::text::{cut, trimmed};
use ai_usage_platform::clock::Clock;
use ai_usage_platform::process::bounded::{Completed, ProcessLimits, run};
use ai_usage_platform::process::environment::Environment;
use ai_usage_platform::process::{ProcessCommand, ProcessError};
use regex::Regex;
use serde_json::Value;
use tokio_util::sync::CancellationToken;

use crate::codex_app_server::{self, CodexAccount, CodexAppServer, CodexAppServerError};
use crate::pattern::pattern;
use crate::quota::{account_scope, claude};

/// For each question.
const ANSWERS_WITHIN: Duration = Duration::from_secs(5);
/// The same for the app server of Codex, when a job that one account is meant for is about to start.
const NAMES_ACCOUNT_WITHIN: Duration = Duration::from_secs(15);
const MAXIMUM_OUTPUT_BYTES: usize = 64 * 1024;

static VERSION: LazyLock<Regex> = LazyLock::new(|| pattern(r"\d\.\d"));
static LOGGED_IN: LazyLock<Regex> = LazyLock::new(|| pattern("(?i)logged in"));
/// What Codex says of the way in which somebody signed in, and the word for it here. The first one that is found counts: a
/// personal access token is an access token too.
static CODEX_METHODS: LazyLock<[(Regex, &str); 6]> = LazyLock::new(|| {
    [
        ("(?i)api key", "api-key"),
        ("(?i)personal access token", "personal-access-token"),
        ("(?i)access token", "access-token"),
        ("(?i)workload identity", "workload-identity"),
        ("(?i)aws access keys", "aws-access-keys"),
        ("(?i)chatgpt", "chatgpt"),
    ]
    .map(|(said, method)| (pattern(said), method))
});

/// Why there is no observation.
#[derive(Clone, Copy, Debug, Eq, PartialEq, thiserror::Error)]
pub enum ExecutorError {
    #[error("the observation of the clients was cancelled")]
    Cancelled,
    /// A client named its version with a control character in it, or the machine has no name that can be stored.
    #[error("the observation of a client cannot be stored")]
    Unsound,
}

/// Whether a client is there that a review could run with.
pub fn is_any_installed(environment: &Environment) -> bool {
    let mut installations = ExecutorHarness::ALL.map(Installation::of).into_iter();
    installations.any(|installation| environment.find(installation.program).is_some())
}

/// Asks each client in turn, installed or not: that one is missing is an observation too.
///
/// A client gets the home it signs in from, and no other secret of this process. Nothing of it is left when this returns.
pub async fn observe(
    environment: &Environment,
    machine_id: &str,
    clock: &Clock,
    cancellation: &CancellationToken,
) -> Result<Vec<ExecutorObservation>, ExecutorError> {
    let mut observations = Vec::new();
    for harness in ExecutorHarness::ALL {
        let observed_at = clock.now().into();
        let seen = look_at(harness, environment, cancellation).await?;
        let observation = ExecutorObservation {
            account_fingerprint: seen.sign_in.account.map(|identity| account_scope(&identity)),
            auth_evidence: cut(&seen.sign_in.evidence, MAX_TEXT).into_owned(),
            auth_method: seen.sign_in.method,
            auth_state: seen.sign_in.state,
            binary_path: seen.path,
            harness,
            machine_id: machine_id.to_owned(),
            observed_at,
            outcome: seen.sign_in.outcome,
            version: seen.version,
        };
        if !observation.is_sound() {
            return Err(ExecutorError::Unsound);
        }
        observations.push(observation);
    }
    Ok(observations)
}

/// Who is signed in to Claude Code, and how that is known.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ClaudeAccount {
    pub evidence: String,
    /// `None` when nobody is, when the client names no account, and when it did not say.
    pub fingerprint: Option<String>,
}

/// Asks Claude Code who is signed in to it now, as a review would start it, and asks nothing else of any client. What was
/// observed is as old as the last look at the clients, so a review that one account is meant for asks once more.
pub async fn claude_account(environment: &Environment) -> ClaudeAccount {
    let never = CancellationToken::new();
    let answer = match Client::of(ExecutorHarness::ClaudeCode, environment, &never) {
        Ok(client) => client.claude_sign_in().await.map_err(|error| error.to_string()),
        Err(refused) => Err(refused),
    };
    match answer {
        Ok(SignIn { account, evidence, .. }) => ClaudeAccount {
            evidence,
            fingerprint: account.map(|identity| account_scope(&identity)),
        },
        Err(evidence) => ClaudeAccount {
            evidence,
            fingerprint: None,
        },
    }
}

/// Who is signed in to Codex, and how that is known.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CodexSignIn {
    pub evidence: String,
    /// `None` when Codex names no account, and when it was not asked for one.
    pub fingerprint: Option<String>,
    /// The word for the way in which somebody signed in, when there is one for it.
    pub method: Option<String>,
    pub state: AuthState,
}

impl From<SignIn> for CodexSignIn {
    fn from(sign_in: SignIn) -> Self {
        Self {
            evidence: sign_in.evidence,
            fingerprint: sign_in.account.map(|identity| account_scope(&identity)),
            method: sign_in.method,
            state: sign_in.state,
        }
    }
}

/// Asks Codex whether somebody is signed in to it now, and how, as a job would start it. It does not say who that is.
pub async fn codex_sign_in(environment: &Environment) -> CodexSignIn {
    let never = CancellationToken::new();
    let answer = match Client::of(ExecutorHarness::Codex, environment, &never) {
        Ok(client) => client.codex_login_status().await.map_err(|error| error.to_string()),
        Err(refused) => Err(refused),
    };
    let unknown = |evidence| SignIn::unknown(ObservationOutcome::Unavailable, evidence);
    answer.unwrap_or_else(unknown).into()
}

/// Asks the app server of Codex which account is signed in now, for a job that one account is meant for. `None` when it
/// does not say.
pub async fn codex_account(environment: &Environment) -> Option<CodexSignIn> {
    let never = CancellationToken::new();
    let client = Client::of(ExecutorHarness::Codex, environment, &never).ok()?;
    let answer = client.codex_account(NAMES_ACCOUNT_WITHIN).await.ok()?;
    answer.ok().map(CodexSignIn::from)
}

/// How a client is found, and where it signs in from.
struct Installation {
    /// Its name on the `PATH`, unless the variable names another one.
    program: &'static str,
    executable_variable: &'static str,
    home_variable: &'static str,
}

impl Installation {
    const fn of(harness: ExecutorHarness) -> Self {
        match harness {
            ExecutorHarness::ClaudeCode => Self {
                program: "claude",
                executable_variable: claude::EXECUTABLE_VARIABLE,
                home_variable: "CLAUDE_CONFIG_DIR",
            },
            ExecutorHarness::Codex => Self {
                program: "codex",
                executable_variable: codex_app_server::EXECUTABLE_VARIABLE,
                home_variable: codex_app_server::HOME_VARIABLE,
            },
        }
    }
}

/// What was found out about a client.
struct Seen {
    path: Option<String>,
    version: Option<String>,
    sign_in: SignIn,
}

struct SignIn {
    /// The text that names the account. It is personal.
    account: Option<String>,
    evidence: String,
    method: Option<String>,
    outcome: ObservationOutcome,
    state: AuthState,
}

impl SignIn {
    /// Nothing is known of who is signed in.
    const fn unknown(outcome: ObservationOutcome, evidence: String) -> Self {
        Self {
            account: None,
            evidence,
            method: None,
            outcome,
            state: AuthState::Unknown,
        }
    }

    fn signed_out(evidence: String) -> Self {
        Self {
            state: AuthState::LoggedOut,
            ..Self::unknown(ObservationOutcome::Observed, evidence)
        }
    }

    fn signed_in(method: Option<&str>, evidence: String) -> Self {
        Self {
            method: method.map(str::to_owned),
            state: AuthState::LoggedIn,
            ..Self::unknown(ObservationOutcome::Observed, evidence)
        }
    }
}

/// The client cannot be run here.
fn unavailable(evidence: String) -> Seen {
    Seen {
        path: None,
        version: None,
        sign_in: SignIn::unknown(ObservationOutcome::Unavailable, evidence),
    }
}

async fn look_at(
    harness: ExecutorHarness,
    environment: &Environment,
    cancellation: &CancellationToken,
) -> Result<Seen, ExecutorError> {
    let client = match Client::of(harness, environment, cancellation) {
        Ok(client) => client,
        Err(refused) => return Ok(unavailable(refused)),
    };
    let name = client.program.to_string_lossy();
    let path = if name.starts_with('/') {
        Some(name.clone().into_owned())
    } else {
        let found = environment.find(client.program);
        found.map(|path| path.to_string_lossy().into_owned())
    };
    if path.is_none() {
        return Ok(unavailable(format!("{name} binary not found on PATH")));
    }
    let version = match client.version().await? {
        Ok(version) => Ok(version),
        Err(Unanswered::Unavailable) => {
            return Ok(unavailable(format!(
                "{name} --version unavailable to the bounded runner"
            )));
        }
        Err(unanswered) => Err(unanswered),
    };
    let mut sign_in = match harness {
        ExecutorHarness::ClaudeCode => client.claude_sign_in().await?,
        ExecutorHarness::Codex => client.codex_sign_in().await?,
    };
    if sign_in.outcome == ObservationOutcome::Unavailable {
        return Ok(unavailable(format!("{} to the bounded runner", sign_in.evidence)));
    }
    if let Err(unanswered) = &version {
        sign_in.outcome = unanswered.outcome();
        sign_in.evidence = format!("{name} --version {unanswered}; {}", sign_in.evidence);
    }
    Ok(Seen {
        path,
        version: version.ok(),
        sign_in,
    })
}

/// Why a client did not say what it was asked, in the words of the evidence.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum Unanswered {
    Failed,
    NoVersion { exit_code: i32 },
    OutputLimit,
    TimedOut,
    Unavailable,
}

impl fmt::Display for Unanswered {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Failed => formatter.write_str("failed"),
            Self::NoVersion { exit_code } => write!(formatter, "exit {exit_code} without a version"),
            Self::OutputLimit => formatter.write_str("output-limit"),
            Self::TimedOut => formatter.write_str("timed-out"),
            Self::Unavailable => formatter.write_str("unavailable"),
        }
    }
}

impl Unanswered {
    const fn outcome(self) -> ObservationOutcome {
        match self {
            Self::Failed | Self::NoVersion { .. } | Self::OutputLimit => ObservationOutcome::Invalid,
            Self::TimedOut => ObservationOutcome::Timeout,
            Self::Unavailable => ObservationOutcome::Unavailable,
        }
    }
}

/// An installed client, as a review would start it.
struct Client<'observation> {
    program: &'observation OsStr,
    environment: &'observation Environment,
    /// The part of the environment that the client gets.
    bounded: Environment,
    cancellation: &'observation CancellationToken,
}

impl<'observation> Client<'observation> {
    /// An error says why this name of a program is not used. Whether there is one is only known when it is asked.
    fn of(
        harness: ExecutorHarness,
        environment: &'observation Environment,
        cancellation: &'observation CancellationToken,
    ) -> Result<Self, String> {
        let installation = Installation::of(harness);
        let program = environment.get(installation.executable_variable);
        let program = program.unwrap_or(OsStr::new(installation.program));
        let name = program.to_string_lossy();
        if name.contains('/') && !name.starts_with('/') {
            let variable = installation.executable_variable;
            return Err(format!(
                "{variable} must be an absolute path or a bare command name; got \"{name}\""
            ));
        }
        let mut bounded = environment.bounded();
        if let Some(home) = environment
            .get(installation.home_variable)
            .filter(|home| !home.is_empty())
        {
            bounded = bounded.with(installation.home_variable, home);
        }
        Ok(Self {
            program,
            environment,
            bounded,
            cancellation,
        })
    }

    /// Runs one command of the client. It is looked for each time, for it can be replaced or removed at any moment.
    async fn ask(&self, arguments: &[&str]) -> Result<Result<Completed<()>, Unanswered>, ExecutorError> {
        self.ask_and_judge(arguments, |_| None).await
    }

    /// The same, for one whose diagnostics tell something. `judge_errors` says it in words of its own.
    async fn ask_and_judge<Judgement>(
        &self,
        arguments: &[&str],
        judge_errors: impl FnOnce(&str) -> Option<Judgement>,
    ) -> Result<Result<Completed<Judgement>, Unanswered>, ExecutorError> {
        let Some(program) = self.environment.find(self.program) else {
            return Ok(Err(Unanswered::Unavailable));
        };
        let command = ProcessCommand {
            program,
            arguments: arguments.iter().map(|argument| (*argument).to_owned()).collect(),
            directory: None,
            environment: self.bounded.clone(),
        };
        let limits = ProcessLimits {
            output_bytes: MAXIMUM_OUTPUT_BYTES,
            time: ANSWERS_WITHIN,
        };
        let unanswered = match run(&command, limits, self.cancellation, judge_errors).await {
            Ok(completed) => return Ok(Ok(completed)),
            Err(ProcessError::Cancelled) => return Err(ExecutorError::Cancelled),
            Err(ProcessError::Unavailable) => Unanswered::Unavailable,
            Err(ProcessError::TimedOut) => Unanswered::TimedOut,
            Err(ProcessError::OutputLimit) => Unanswered::OutputLimit,
            Err(
                ProcessError::Refused
                | ProcessError::Signalled
                | ProcessError::OutputHeld
                | ProcessError::Undecodable
                | ProcessError::Closed,
            ) => Unanswered::Failed,
        };
        Ok(Err(unanswered))
    }

    async fn version(&self) -> Result<Result<String, Unanswered>, ExecutorError> {
        let answer = self.ask(&["--version"]).await?;
        Ok(answer.and_then(|Completed { exit_code, output, .. }| {
            let line = output.split('\n').map(trimmed).find(|line| !line.is_empty());
            line.filter(|line| exit_code == 0 && VERSION.is_match(line))
                .map(|line| cut(line, MAX_TEXT).into_owned())
                .ok_or(Unanswered::NoVersion { exit_code })
        }))
    }

    /// `claude auth status` answers with JSON. An older client does not know the command, and then nobody can tell who is
    /// signed in: its credentials are not read instead.
    async fn claude_sign_in(&self) -> Result<SignIn, ExecutorError> {
        let Completed { exit_code, output, .. } = match self.ask(&["auth", "status"]).await? {
            Ok(completed) => completed,
            Err(unanswered) => {
                let evidence = format!("claude auth status {unanswered}");
                return Ok(SignIn::unknown(unanswered.outcome(), evidence));
            }
        };
        let output = output.strip_prefix('\u{feff}').unwrap_or(&output);
        let status: Value = from_str(output).unwrap_or_default();
        let Some(is_signed_in) = status.get("loggedIn").and_then(Value::as_bool) else {
            let evidence = if exit_code == 0 {
                "claude auth status exit 0 without a loggedIn field".to_owned()
            } else {
                format!("no non-interactive auth status command (claude auth status exit {exit_code})")
            };
            return Ok(SignIn::unknown(ObservationOutcome::Observed, evidence));
        };
        let method = status.get("authMethod").and_then(Value::as_str).and_then(method_in);
        let named = method.as_ref().map(|method| format!(" authMethod={method}"));
        Ok(SignIn {
            account: is_signed_in.then(|| claude_account_identity(&status)).flatten(),
            evidence: format!(
                "claude auth status exit {exit_code} loggedIn={is_signed_in}{}",
                named.unwrap_or_default()
            ),
            method,
            outcome: ObservationOutcome::Observed,
            state: if is_signed_in {
                AuthState::LoggedIn
            } else {
                AuthState::LoggedOut
            },
        })
    }

    /// `codex login status` says whether somebody is signed in, and the app server says who.
    async fn codex_sign_in(&self) -> Result<SignIn, ExecutorError> {
        let status = self.codex_login_status().await?;
        if status.state != AuthState::LoggedIn {
            return Ok(status);
        }
        let account = self.codex_account(ANSWERS_WITHIN).await?;
        Ok(account.unwrap_or_else(|_| {
            SignIn::unknown(
                ObservationOutcome::Invalid,
                "Codex app-server account identity unavailable".to_owned(),
            )
        }))
    }

    /// The exit code of `codex login status` says whether somebody is signed in. How they did is in its output, and in its
    /// diagnostics when it has no output.
    async fn codex_login_status(&self) -> Result<SignIn, ExecutorError> {
        let answer = self.ask_and_judge(&["login", "status"], codex_method_in).await?;
        let Completed {
            exit_code,
            output,
            judged_errors,
        } = match answer {
            Ok(completed) => completed,
            Err(unanswered) => {
                let evidence = format!("codex login status {unanswered}");
                return Ok(SignIn::unknown(unanswered.outcome(), evidence));
            }
        };
        if exit_code != 0 {
            return Ok(SignIn::signed_out(format!("codex login status exit {exit_code}")));
        }
        let method = codex_method_in(&output).or(judged_errors);
        let mentioned = if LOGGED_IN.is_match(&output) {
            " (output mentions \"Logged in\")"
        } else {
            ""
        };
        let named = method.map(|method| format!(" authMethod={method}"));
        let evidence = format!("codex login status exit 0{mentioned}{}", named.unwrap_or_default());
        Ok(SignIn::signed_in(method, evidence))
    }

    /// Asks the app server who is signed in. It has `answers_within` for each question.
    async fn codex_account(
        &self,
        answers_within: Duration,
    ) -> Result<Result<SignIn, CodexAppServerError>, ExecutorError> {
        let account = match CodexAppServer::start(self.environment, answers_within) {
            Ok(mut server) => {
                let account = self.cancellation.run_until_cancelled(server.read_account()).await;
                server.stop().await;
                account.ok_or(ExecutorError::Cancelled)?
            }
            Err(error) => Err(error),
        };
        Ok(account.map(|account| match account {
            CodexAccount::Nobody => SignIn::signed_out("Codex app-server account/read: signed out".to_owned()),
            CodexAccount::WithoutSubscription { has_key } => SignIn::signed_in(
                has_key.then_some("api-key"),
                "Codex account/read: subscription authentication not established".to_owned(),
            ),
            CodexAccount::Subscription { account, limits } => SignIn {
                account: account_identity(&account, &limits),
                ..SignIn::signed_in(
                    Some("chatgpt"),
                    "Codex app-server account/read and account/rateLimits/read: ChatGPT".to_owned(),
                )
            },
        }))
    }
}

/// How somebody signed in to Codex, as far as it says it in words that are known here.
fn codex_method_in(text: &str) -> Option<&'static str> {
    let named = CODEX_METHODS.iter().find(|(said, _)| said.is_match(text));
    named.map(|(_, method)| *method)
}

/// A sign-in method as Claude Code names it, when it is a short word that can be shown.
fn method_in(text: &str) -> Option<String> {
    let method = cut(trimmed(text), MAX_AUTH_METHOD);
    let can_be_shown = !method.is_empty() && method.chars().all(|character| (' '..='~').contains(&character));
    can_be_shown.then(|| method.into_owned())
}
