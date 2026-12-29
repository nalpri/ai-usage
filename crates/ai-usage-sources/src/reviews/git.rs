//! Git reads shared by admission, delegation and review. Never return diagnostics or operands.

use std::path::Path;
use std::time::Duration;

use ai_usage_platform::process::bounded::{Completed, ProcessLimits, run};
use ai_usage_platform::process::environment::Environment;
use ai_usage_platform::process::{ProcessCommand, ProcessError};
use serde::Serialize;
use tokio_util::sync::CancellationToken;

pub(super) const SMALL: usize = 1024 * 1024;
const OPTIONS: &[&str] = &[
    "--no-pager",
    "--no-optional-locks",
    "-c",
    "core.quotePath=false",
    "-c",
    "core.fsmonitor=false",
    "-c",
    "color.ui=never",
    "-c",
    "maintenance.auto=false",
    "-c",
    "gc.auto=0",
    "-c",
    "core.hooksPath=/dev/null",
    "-c",
    "protocol.allow=never",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq, thiserror::Error, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum ScopeError {
    #[error("the checkout cannot be resolved")]
    CheckoutUnavailable,
    #[error("git could not read this comparison")]
    GitFailed,
    #[error("the revision does not resolve to a commit")]
    NoCommit,
    #[error("the range is empty or the base is not an ancestor")]
    InvalidRange,
    #[error("the patch is too large")]
    TooLarge,
    #[error("the patch is not text")]
    NotText,
    #[error("the comparison changes no files")]
    Empty,
    #[error("the comparison changes only binary files")]
    BinaryOnly,
    #[error("a required blob is not local")]
    BlobNotLocal,
    #[error("HEAD moved while the review was prepared")]
    Moved,
}

pub(super) struct Git<'a> {
    pub(super) path: &'a Path,
    pub(super) environment: &'a Environment,
}

impl Git<'_> {
    pub(super) async fn read(&self, args: &[&str], bytes: usize) -> Result<Completed<()>, ProcessError> {
        let environment = self
            .environment
            .bounded()
            .with("GIT_NO_LAZY_FETCH", "1")
            .with("GIT_ALLOW_PROTOCOL", "")
            .with("GIT_OPTIONAL_LOCKS", "0")
            .with("GIT_TERMINAL_PROMPT", "0");
        let command = ProcessCommand {
            program: environment.find("git").ok_or(ProcessError::Unavailable)?,
            arguments: OPTIONS.iter().chain(args).map(|s| (*s).to_owned()).collect(),
            directory: Some(self.path.to_owned()),
            environment,
        };
        let time = Duration::from_secs(if args.starts_with(&["diff-tree", "-r", "-p"]) {
            30
        } else {
            10
        });
        run(
            &command,
            ProcessLimits {
                time,
                output_bytes: bytes,
            },
            &CancellationToken::new(),
            |_| None,
        )
        .await
    }
    pub(super) async fn text(&self, args: &[&str], bytes: usize) -> Result<String, ScopeError> {
        match self.read(args, bytes).await {
            Ok(answer) if answer.exit_code == 0 => Ok(answer.output),
            Err(ProcessError::OutputLimit) => Err(ScopeError::TooLarge),
            Err(ProcessError::Undecodable) => Err(ScopeError::NotText),
            _ => Err(ScopeError::GitFailed),
        }
    }

    // Even status may invoke a clean or long-running process filter to compare a tracked file.
    pub(super) async fn dirty(&self) -> Result<bool, ScopeError> {
        let filters = self
            .read(
                &[
                    "config",
                    "--null",
                    "--name-only",
                    "--get-regexp",
                    r"^filter\..*\.(clean|process|required)$",
                ],
                64 * 1024,
            )
            .await
            .map_err(|_| ScopeError::GitFailed)?;
        if !matches!(filters.exit_code, 0 | 1) {
            return Err(ScopeError::GitFailed);
        }
        let mut overrides = Vec::new();
        for key in filters.output.split_terminator('\0') {
            if key.contains(['=', '\n', '\r']) || !key.starts_with("filter.") {
                return Err(ScopeError::GitFailed);
            }
            overrides.push(format!(
                "{key}={}",
                if key.ends_with(".required") { "false" } else { "" }
            ));
        }
        let mut args: Vec<_> = overrides.iter().flat_map(|key| ["-c", key.as_str()]).collect();
        args.extend([
            "status",
            "--porcelain=v1",
            "-z",
            "--untracked-files=no",
            "--ignore-submodules=dirty",
        ]);
        match self.text(&args, SMALL).await {
            Ok(status) => Ok(!status.is_empty()),
            Err(ScopeError::TooLarge | ScopeError::NotText) => Ok(true),
            Err(error) => Err(error),
        }
    }
    pub(super) async fn resolve(&self, name: &str) -> Result<String, ScopeError> {
        if name.starts_with('-')
            || !(1..=256).contains(&name.len())
            || !name
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"._/@{}^~+-".contains(&b))
        {
            return Err(ScopeError::NoCommit);
        }
        let answer = self
            .read(
                &[
                    "rev-parse",
                    "--verify",
                    "--quiet",
                    "--end-of-options",
                    &format!("{name}^{{commit}}"),
                ],
                4096,
            )
            .await
            .map_err(|_| ScopeError::GitFailed)?;
        let sha = answer.output.trim();
        if answer.exit_code != 0 || !object_id(sha) {
            return Err(ScopeError::NoCommit);
        }
        Ok(sha.to_owned())
    }
}

pub(super) fn object_id(sha: &str) -> bool {
    matches!(sha.len(), 40 | 64) && sha.bytes().all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
}
pub(super) fn empty_tree(head: &str) -> &'static str {
    if head.len() == 40 {
        "4b825dc642cb6eb9a060e54bf8d69288fbee4904"
    } else {
        "6ef19b41225c5369f1c104d45d8d85efa9b057b53b14b4b9b939dd74decc5321"
    }
}
