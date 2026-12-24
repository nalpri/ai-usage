//! The allowance of an OpenCode Go subscription, from the command line of OpenCode 2.2.0 and later.
//!
//! The client asks the OpenCode Console with the sign-in it keeps. `--standalone` runs a private server for the one
//! request: the shared one can belong to an older OpenCode Desktop, which does not know the operation. The operation is
//! experimental, by its own name.

use std::path::PathBuf;
use std::time::Duration;

use ai_usage_domain::json_input::from_str;
use ai_usage_domain::quota::opencode::{account_identity, observe};
use ai_usage_domain::quota::reading::Reading;
use ai_usage_platform::process::bounded::{ProcessLimits, run};
use ai_usage_platform::process::environment::Environment;
use ai_usage_platform::process::{ProcessCommand, ProcessError};
use serde_json::Value;
use tokio_util::sync::CancellationToken;

use super::{QuotaError, QuotaErrorReason, QuotaHost, QuotaReading, account_scope};

const EXECUTABLE: &str = "opencode";
const ARGUMENTS: [&str; 3] = ["api", "--standalone", "experimental.usage.limits"];

/// No colour, and nothing of what a server starts for a person who works with it.
const SETTINGS: [&str; 4] = [
    "NO_COLOR",
    "OPENCODE_DISABLE_AUTOUPDATE",
    "OPENCODE_DISABLE_FILEWATCHER",
    "OPENCODE_DISABLE_MODELS_FETCH",
];

/// A private server takes some seconds to start, and OpenCode gives its own requests fifteen. With room for both, a
/// console that does not answer ends as a failure of OpenCode and not as a kill.
const LIMITS: ProcessLimits = ProcessLimits {
    output_bytes: 256 * 1024,
    time: Duration::from_secs(25),
};

/// The one thing read in the diagnostics: a client older than the operation says that it does not know it.
struct UnknownOperation;

pub(super) fn find_executable(environment: &Environment) -> Option<PathBuf> {
    environment.find(EXECUTABLE)
}

pub(super) async fn read(
    host: &QuotaHost,
    reading: Reading,
    cancellation: &CancellationToken,
) -> Result<QuotaReading, QuotaError> {
    let program = find_executable(&host.environment).ok_or_else(|| failure_of(ProcessError::Unavailable))?;
    let command = ProcessCommand {
        program,
        arguments: ARGUMENTS.map(str::to_owned).to_vec(),
        directory: Some(host.empty_directory.clone()),
        environment: SETTINGS.iter().fold(host.environment.bounded(), |environment, name| {
            environment.with(name, "1")
        }),
    };
    let completed = run(&command, LIMITS, cancellation, |errors| {
        errors.contains("Operation not found").then_some(UnknownOperation)
    })
    .await
    .map_err(failure_of)?;
    match (completed.exit_code, completed.judged_errors) {
        (0, _) => observation_of(&completed.output, reading),
        (_, Some(UnknownOperation)) => Err(QuotaError::new(
            QuotaErrorReason::Unsupported,
            "The installed OpenCode CLI predates the usage-limits route (2.2.0).",
        )),
        (code, None) => Err(QuotaError::new(
            QuotaErrorReason::Protocol,
            format!("The OpenCode usage-limits read exited with code {code}."),
        )),
    }
}

fn observation_of(output: &str, reading: Reading) -> Result<QuotaReading, QuotaError> {
    let malformed = |message: &'static str| QuotaError::new(QuotaErrorReason::MalformedResult, message);
    let output = output.strip_prefix('\u{feff}').unwrap_or(output);
    let response: Value =
        from_str(output).map_err(|_| malformed("The OpenCode usage-limits read returned no JSON."))?;
    let data = response
        .get("data")
        .ok_or_else(|| malformed("The OpenCode usage-limits response has no data member."))?;
    if data.is_null() {
        return Err(QuotaError::new(
            QuotaErrorReason::AuthRequired,
            "OpenCode is not signed in to the OpenCode Console.",
        ));
    }
    let reading = Reading {
        account_scope: account_identity(data).map(|identity| account_scope(&identity)),
        ..reading
    };
    let observation =
        observe(reading, data).ok_or_else(|| malformed("The OpenCode usage limits could not be normalised."))?;
    Ok(QuotaReading {
        observation,
        client_version: None,
    })
}

fn failure_of(error: ProcessError) -> QuotaError {
    match error {
        ProcessError::Cancelled => QuotaError::aborted(),
        ProcessError::Unavailable | ProcessError::Refused => QuotaError::new(
            QuotaErrorReason::Unsupported,
            "The OpenCode CLI is unavailable on the bounded PATH.",
        ),
        ProcessError::TimedOut => {
            QuotaError::new(QuotaErrorReason::Timeout, "The OpenCode usage-limits read timed out.")
        }
        ProcessError::OutputLimit
        | ProcessError::Signalled
        | ProcessError::OutputHeld
        | ProcessError::Undecodable
        | ProcessError::Closed => QuotaError::new(
            QuotaErrorReason::Protocol,
            format!("The OpenCode usage-limits read failed: {error}."),
        ),
    }
}
