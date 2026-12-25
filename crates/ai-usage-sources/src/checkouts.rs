//! What Git says of directories. The counterpart of `checkout-status.ts` in `packages/local-collectors`.
//!
//! Git is asked two questions, `status` and `log -1`, and no other. It is told to take no lock that it can do without, to
//! start no monitor of the files and no maintenance, and to ask neither a remote nor a person. What remains is what it does
//! for everybody who asks this: it starts the programs that the configuration of the repository names as filters of the
//! changed files or, where its log shows signatures, to check them, and it may date the shared part of a split index anew.
//! No file of a checkout is read here.

use std::io;
use std::path::Path;
use std::sync::LazyLock;
use std::time::Duration;

use ai_usage_domain::checkout::{Checkout, CheckoutLook, MAX_PATH, Untold};
use ai_usage_domain::instant::Instant;
use ai_usage_domain::quota::instant::instant_ms_in;
use ai_usage_domain::text::{is_longer, trimmed};
use ai_usage_platform::clock::Clock;
use ai_usage_platform::process::bounded::{Completed, ProcessLimits, run};
use ai_usage_platform::process::environment::Environment;
use ai_usage_platform::process::{ProcessCommand, ProcessError};
use ai_usage_platform::time_zone;
use regex::Regex;
use tokio_util::sync::CancellationToken;

use crate::pattern::pattern;

pub const GIT: &str = "git";
/// For each question.
const LIMITS: ProcessLimits = ProcessLimits {
    output_bytes: 1024 * 1024,
    time: Duration::from_secs(5),
};
/// Git writes no index, asks nobody for a password, and in a partial clone fetches nothing that it lacks. It speaks
/// English.
const VARIABLES: [(&str, &str); 4] = [
    ("GIT_NO_LAZY_FETCH", "1"),
    ("GIT_OPTIONAL_LOCKS", "0"),
    ("GIT_TERMINAL_PROMPT", "0"),
    ("LC_ALL", "C"),
];
/// Nor does it start a monitor of the files, or tidy the repository up.
const SETTINGS: [&str; 7] = [
    "--no-optional-locks",
    "-c",
    "core.fsmonitor=false",
    "-c",
    "maintenance.auto=false",
    "-c",
    "gc.auto=0",
];
/// Also that of other failures of Git before it looks at the files.
const NO_REPOSITORY: i32 = 128;

static OBJECT_ID: LazyLock<Regex> = LazyLock::new(|| pattern(r"^(?:[0-9a-f]{40}|[0-9a-f]{64})\z"));
static DISTANCE: LazyLock<Regex> = LazyLock::new(|| pattern(r"^\+([0-9]+) -([0-9]+)\z"));

/// Looks at these directories, one after the other. The paths are absolute. One that is too long to be stored is passed
/// over.
///
/// Whatever is wrong with one of them is what the look at it found. `None` when it was stopped.
pub async fn look_at(
    paths: &[String],
    environment: &Environment,
    machine_id: &str,
    clock: &Clock,
    cancellation: &CancellationToken,
) -> Option<Vec<CheckoutLook>> {
    let mut bounded = environment.bounded();
    for (name, value) in VARIABLES {
        bounded = bounded.with(name, value);
    }
    let git = Git {
        environment,
        bounded,
        cancellation,
    };
    let mut looks = Vec::with_capacity(paths.len());
    for path in paths.iter().filter(|path| !is_longer(path, MAX_PATH)) {
        let looked_at = clock.now().into();
        looks.push(CheckoutLook {
            machine_id: machine_id.to_owned(),
            path: path.clone(),
            looked_at,
            found: git.look_at(path).await,
        });
        if cancellation.is_cancelled() {
            return None;
        }
    }
    Some(looks)
}

struct Git<'a> {
    /// In which it is looked for.
    environment: &'a Environment,
    /// What it is given.
    bounded: Environment,
    cancellation: &'a CancellationToken,
}

impl Git<'_> {
    async fn look_at(&self, path: &str) -> Result<Checkout, Untold> {
        is_directory(path).await?;
        let status = ["status", "--porcelain=v2", "--branch", "--untracked-files=normal"];
        let status = self.ask(path, &status).await.map_err(|error| match error {
            ProcessError::TimedOut => Untold::Timeout,
            ProcessError::Unavailable
            | ProcessError::Refused
            | ProcessError::OutputLimit
            | ProcessError::Signalled
            | ProcessError::OutputHeld
            | ProcessError::Undecodable
            | ProcessError::Closed
            | ProcessError::Cancelled => Untold::Invalid,
        })?;
        let checkout = match status.exit_code {
            0 => checkout_of(&status.output).ok_or(Untold::Invalid)?,
            NO_REPOSITORY => return Err(Untold::NotARepository),
            _ => return Err(Untold::Invalid),
        };
        // Without a commit there is no last one.
        if checkout.head.is_none() {
            return Ok(checkout);
        }
        let last_commit_at = match self.ask(path, &["log", "-1", "--format=%cI"]).await {
            Err(ProcessError::TimedOut) => return Err(Untold::Timeout),
            Ok(log) if log.exit_code == 0 => {
                instant_ms_in(trimmed(&log.output), &time_zone::of_host()).and_then(Instant::from_ms)
            }
            Ok(_) | Err(_) => None,
        };
        Ok(Checkout {
            last_commit_at,
            ..checkout
        })
    }

    async fn ask(&self, path: &str, question: &[&str]) -> Result<Completed<()>, ProcessError> {
        let directory = ["-C", path];
        let arguments = SETTINGS.iter().chain(&directory).chain(question);
        let command = ProcessCommand {
            program: self.environment.find(GIT).ok_or(ProcessError::Unavailable)?,
            arguments: arguments.map(|argument| (*argument).to_owned()).collect(),
            directory: None,
            environment: self.bounded.clone(),
        };
        run(&command, LIMITS, self.cancellation, |_| None).await
    }
}

/// Whether there is a directory, wherever a link leads to.
async fn is_directory(path: &str) -> Result<(), Untold> {
    match tokio::fs::metadata(Path::new(path)).await {
        Ok(found) if found.is_dir() => Ok(()),
        Err(error) if error.kind() == io::ErrorKind::PermissionDenied => Err(Untold::Denied),
        Ok(_) | Err(_) => Err(Untold::Missing),
    }
}

/// Reads what `git status --porcelain=v2 --branch` writes. `None` when there is anything that is not described there, so
/// that a Git of another kind makes no wrong count.
fn checkout_of(status: &str) -> Option<Checkout> {
    let mut checkout = Checkout::default();
    let (mut has_head, mut has_branch) = (false, false);
    for line in status.lines() {
        if let Some(head) = line.strip_prefix("# branch.oid ") {
            checkout.head = match head {
                "(initial)" => None,
                head => Some(OBJECT_ID.is_match(head).then(|| head.to_owned())?),
            };
            has_head = true;
        } else if let Some(branch) = line.strip_prefix("# branch.head ") {
            checkout.branch = Some(branch)
                .filter(|name| !matches!(*name, "" | "(detached)"))
                .map(str::to_owned);
            has_branch = true;
        } else if let Some(upstream) = line.strip_prefix("# branch.upstream ") {
            checkout.upstream = Some(upstream).filter(|name| !name.is_empty()).map(str::to_owned);
        } else if let Some(distance) = line.strip_prefix("# branch.ab ") {
            let distance = DISTANCE.captures(distance)?;
            // One that is out of range is no count that is stored either.
            let count = |index| {
                distance
                    .get(index)
                    .map(|count| count.as_str().parse().unwrap_or(u64::MAX))
            };
            (checkout.ahead, checkout.behind) = (count(1), count(2));
        } else if line.starts_with("1 ") || line.starts_with("2 ") {
            let (is_staged, is_modified) = columns_of(line)?;
            checkout.staged += u64::from(is_staged);
            checkout.modified += u64::from(is_modified);
        } else if line.starts_with("u ") {
            checkout.modified += 1;
        } else if line.starts_with("? ") {
            checkout.untracked += 1;
        } else if !(line.is_empty() || line.starts_with("# ") || line.starts_with("! ")) {
            return None;
        }
    }
    (has_head && has_branch).then_some(checkout)
}

/// Whether a file differs in the index, and whether it differs in the directory.
fn columns_of(line: &str) -> Option<(bool, bool)> {
    let columns = line.split(' ').nth(1)?;
    if columns.encode_utf16().count() != 2 {
        return None;
    }
    Some((!columns.starts_with('.'), !columns.ends_with('.')))
}

#[cfg(test)]
mod tests {
    use serde_json::{Value, json};

    use super::*;

    /// As the TypeScript reader names it: files in conflict are apart there, until they are counted with the others.
    fn compare(answers: &str) {
        let answers: Vec<(String, Value)> = serde_json::from_str(answers).unwrap();
        assert!(answers.iter().any(|(_, expected)| expected.is_null()));
        assert!(answers.iter().any(|(_, expected)| expected.is_object()));
        for (answer, expected) in answers {
            let read = checkout_of(&answer).map(|checkout| {
                let of = |name: &str| &expected[name];
                let conflicts = of("unmerged").as_u64().unwrap_or(0);
                json!({
                    "ahead": checkout.ahead, "behind": checkout.behind, "branch": checkout.branch,
                    "headSha": checkout.head, "modified": checkout.modified - conflicts, "staged": checkout.staged,
                    "unmerged": conflicts, "untracked": checkout.untracked, "upstream": checkout.upstream,
                })
            });
            assert_eq!(read.unwrap_or(Value::Null), expected, "{answer:?}");
        }
    }

    #[test]
    fn an_answer_of_git_is_read_as_the_typescript_reader_reads_it() {
        compare(include_str!("../tests/golden/checkout-answers.json"));
        // One that no number can hold is still one that is not stored.
        let far = |ahead: &str| format!("# branch.oid (initial)\n# branch.head main\n# branch.ab +{ahead} -1\n");
        assert_eq!(checkout_of(&far("99999999999999999999")).unwrap().ahead, Some(u64::MAX));
    }

    #[test]
    #[ignore = "needs the dependencies of the TypeScript application"]
    fn other_answers_are_read_alike() {
        let seed = std::env::var("SEED").unwrap_or_else(|_| std::process::id().to_string());
        eprintln!("SEED={seed}");
        let generator = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/golden/make-checkout-answers.js");
        let home = tempfile::TempDir::new().unwrap();
        let made = std::process::Command::new("bun")
            .arg(generator)
            .args([&seed, "5000"])
            .env("HOME", home.path())
            .output()
            .unwrap();
        assert!(made.status.success(), "{}", String::from_utf8_lossy(&made.stderr));
        compare(std::str::from_utf8(&made.stdout).unwrap());
    }
}
