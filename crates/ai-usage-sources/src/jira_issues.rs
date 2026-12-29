//! What Jira says of issues, asked of `acli`, the client of Atlassian, with the login that it keeps. The counterpart of
//! `jira-issues.ts` and `jira-issue-discovery.ts` in `packages/local-collectors`.
//!
//! No secret of Jira is seen here: `acli` keeps its own. What it writes on its standard error is thrown away, so the exit
//! code and the standard output alone tell why something failed. Its options and the shapes of its answers are those that
//! the TypeScript application assumes, from the documentation of Atlassian.

mod answers;
mod look;
mod search;

use std::time::Duration;

use ai_usage_platform::process::bounded::{Completed, ProcessLimits, run};
use ai_usage_platform::process::environment::Environment;
use ai_usage_platform::process::{ProcessCommand, ProcessError};
use tokio_util::sync::CancellationToken;

pub use self::look::look_at;
pub use self::search::{ChangesUnknown, Found, assigned, changed_since};

/// The client of Atlassian.
pub const ACLI: &str = "acli";
/// What a run says when it is not there.
pub const NOT_INSTALLED: &str = "acli not installed";
/// For each call.
const LIMITS: ProcessLimits = ProcessLimits {
    output_bytes: 512 * 1024,
    time: Duration::from_secs(10),
};
/// It asks nobody anything, writes no colours and starts no pager.
const VARIABLES: [(&str, &str); 3] = [("CI", "1"), ("NO_COLOR", "1"), ("PAGER", "cat")];

struct Acli<'a> {
    /// In which it is looked for.
    environment: &'a Environment,
    /// What it is given.
    given: Environment,
    cancellation: &'a CancellationToken,
}

impl<'a> Acli<'a> {
    fn new(environment: &'a Environment, cancellation: &'a CancellationToken) -> Self {
        let given = VARIABLES
            .into_iter()
            .fold(environment.bounded(), |given, (name, value)| given.with(name, value));
        Self {
            environment,
            given,
            cancellation,
        }
    }

    async fn ask(&self, arguments: &[&str]) -> Result<Completed<()>, ProcessError> {
        let command = ProcessCommand {
            program: self.environment.find(ACLI).ok_or(ProcessError::Unavailable)?,
            arguments: arguments.iter().map(|argument| (*argument).to_owned()).collect(),
            directory: None,
            environment: self.given.clone(),
        };
        run(&command, LIMITS, self.cancellation, |_| None).await
    }
}
