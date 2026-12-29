//! Git reads shared by admission, delegation and review. Errors include only checked refs and object ids.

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

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub enum Reviewed {
    Commit(String),
    Range(String, String),
}
impl Reviewed {
    fn kind(&self) -> &'static str {
        match self {
            Self::Commit(_) => "commit",
            Self::Range(..) => "range",
        }
    }
}
impl std::fmt::Display for Reviewed {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Commit(head) => write!(f, "commit {head}"),
            Self::Range(base, head) => write!(f, "range {base}..{head}"),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum ScopeError {
    #[error("the checkout path must be absolute")]
    RelativePath,
    #[error("the checkout path is not a directory on this machine or cannot be resolved")]
    CheckoutUnavailable,
    #[error("git rev-parse --show-toplevel {0}; the checkout cannot be resolved")]
    TopLevel(&'static str),
    #[error("the checkout path is not inside a git work tree")]
    NotWorkTree,
    #[error("the repository top level cannot be resolved to a canonical directory")]
    Canonical,
    #[error(r#"a revision must match the request pattern and must not start with "-""#)]
    InvalidRevision,
    #[error("git rev-parse {0}; {1} cannot be resolved")]
    Resolve(&'static str, String),
    #[error("{0} does not resolve to a commit in this checkout")]
    Revision(String),
    #[error("the parents of {0} cannot be read")]
    Parents(String),
    #[error("git merge-base {0}; the range cannot be checked")]
    Ancestry(&'static str),
    #[error("{base} ({base_sha}) is not an ancestor of {head} ({head_sha})")]
    NonAncestor {
        base: String,
        base_sha: String,
        head: String,
        head_sha: String,
    },
    #[error("the commits of {0}..{1} cannot be counted")]
    Count(String, String),
    #[error("{0} and {1} resolve to the same commit {2}; the range is empty")]
    EmptyRange(String, String, String),
    #[error("git {0} {1}")]
    GitFailed(&'static str, &'static str),
    #[error("git {0} answered more than {1} bytes")]
    OutputLimit(&'static str, usize),
    #[error("git {0} answered something that is not UTF-8 text")]
    NotText(&'static str),
    #[error("the checkout has no commit to review (HEAD does not resolve to a commit)")]
    NoCommit,
    #[error("the frozen revision does not name two object ids of one format")]
    InvalidPair,
    #[error("git rev-parse --show-prefix failed")]
    Prefix,
    #[error("git cat-file could not read commit {0}")]
    Commit(String),
    #[error("commit {0} names an unreadable parent")]
    Parent(String),
    #[error("the frozen base {0} is not the first parent of commit {1}")]
    WrongBase(String, String),
    #[error("the patch of {0} exceeds {1} bytes; review a smaller {kind}", kind=.0.kind())]
    TooLarge(Reviewed, usize),
    #[error("the patch of {0} contains a NUL byte; it cannot be passed to the review as text")]
    Nul(Reviewed),
    #[error("{0} changes no file against its base; nothing to review")]
    Empty(Reviewed),
    #[error("{0} changes only binary files; nothing textual to review")]
    BinaryOnly(Reviewed),
    #[error("blob-not-local: {count} blob{} of {reviewed} or its base {} not in the local object store (partial clone); the review never fetches: fetch them yourself (git fetch) or review another checkout", if *count==1 {""} else {"s"}, if *count==1 {"is"} else {"are"})]
    BlobNotLocal { reviewed: Reviewed, count: usize },
    #[error("git diff-tree could not compare {0} and {1}")]
    Compare(String, String),
    #[error("git status failed; whether the working tree matches the commit is unknown")]
    Status,
    #[error("HEAD moved from {0} to {1} while the review was prepared; start the review again")]
    Moved(String, String),
    #[error("the scope of {0} does not satisfy its own contract")]
    Contract(Reviewed),
}

// Keep the wire classification separate from the details used to render a message.
impl Serialize for ScopeError {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(match self {
            Self::RelativePath
            | Self::CheckoutUnavailable
            | Self::TopLevel(_)
            | Self::NotWorkTree
            | Self::Canonical => "checkout-unavailable",
            Self::InvalidRevision
            | Self::Resolve(..)
            | Self::Revision(_)
            | Self::Parents(_)
            | Self::Ancestry(_)
            | Self::NonAncestor { .. }
            | Self::Count(..)
            | Self::EmptyRange(..) => "scope-unavailable",
            Self::BinaryOnly(_) => "binary-only",
            Self::BlobNotLocal { .. } => "blob-not-local",
            Self::Empty(_) => "empty",
            Self::Moved(..) => "moved",
            Self::NoCommit => "no-commit",
            Self::NotText(_) | Self::Nul(_) => "not-text",
            Self::OutputLimit(..) | Self::TooLarge(..) => "too-large",
            Self::GitFailed(..)
            | Self::InvalidPair
            | Self::Prefix
            | Self::Commit(_)
            | Self::Parent(_)
            | Self::WrongBase(..)
            | Self::Compare(..)
            | Self::Status
            | Self::Contract(_) => "git-failed",
        })
    }
}

pub(super) fn failure(error: ProcessError) -> &'static str {
    match error {
        ProcessError::OutputLimit => "output-limit",
        ProcessError::TimedOut => "timed-out",
        ProcessError::Undecodable => "not-text",
        ProcessError::OutputHeld => "stdio-held",
        ProcessError::Unavailable | ProcessError::Refused => "unavailable",
        ProcessError::Signalled | ProcessError::Cancelled | ProcessError::Closed => "signalled",
    }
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
    pub(super) async fn text(&self, args: &[&str], bytes: usize) -> Option<String> {
        let answer = self.read(args, bytes).await.ok()?;
        (answer.exit_code == 0).then_some(answer.output)
    }

    pub(super) async fn scope_read(
        &self,
        command: &'static str,
        args: &[&str],
        bytes: usize,
    ) -> Result<Completed<()>, ScopeError> {
        let mut full = vec![command];
        full.extend_from_slice(args);
        self.read(&full, bytes).await.map_err(|error| match error {
            ProcessError::OutputLimit => ScopeError::OutputLimit(command, bytes),
            ProcessError::Undecodable => ScopeError::NotText(command),
            ProcessError::Signalled => {
                ScopeError::GitFailed(command, "ended without an exit code (killed by a signal)")
            }
            ProcessError::OutputHeld => {
                ScopeError::GitFailed(command, "exited but a child process kept its output open")
            }
            other @ (ProcessError::Unavailable
            | ProcessError::Refused
            | ProcessError::TimedOut
            | ProcessError::Closed
            | ProcessError::Cancelled) => ScopeError::GitFailed(command, failure(other)),
        })
    }

    pub(super) async fn dirty(&self) -> Result<bool, ScopeError> {
        match self
            .scope_read(
                "status",
                &[
                    "--porcelain=v1",
                    "-z",
                    "--untracked-files=no",
                    "--ignore-submodules=dirty",
                ],
                SMALL,
            )
            .await
        {
            Ok(answer) if answer.exit_code == 0 => Ok(!answer.output.is_empty()),
            Ok(_) => Err(ScopeError::Status),
            Err(ScopeError::OutputLimit(..) | ScopeError::NotText(_)) => Ok(true),
            Err(error) => Err(error),
        }
    }

    pub(super) async fn head(&self) -> Result<String, ScopeError> {
        let answer = self
            .scope_read(
                "rev-parse",
                &["--verify", "--quiet", "--end-of-options", "HEAD^{commit}"],
                4096,
            )
            .await?;
        let sha = answer.output.trim();
        if answer.exit_code != 0 || !object_id(sha) {
            return Err(ScopeError::NoCommit);
        }
        Ok(sha.to_owned())
    }
    pub(super) async fn resolve(&self, name: &str) -> Result<String, ScopeError> {
        if name.starts_with('-')
            || !(1..=256).contains(&name.len())
            || !name
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"._/@{}^~+-".contains(&b))
        {
            return Err(ScopeError::InvalidRevision);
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
            .map_err(|e| ScopeError::Resolve(failure(e), name.into()))?;
        let sha = answer.output.trim();
        if answer.exit_code != 0 || !object_id(sha) {
            return Err(ScopeError::Revision(name.into()));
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
