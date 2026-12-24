//! The sources that this engine does not collect yet. Each one looks for its input all the same: where there is none,
//! nothing is missing, and where there is one, the engine says that it leaves it out.
//!
//! A source that gets a module of its own leaves this one.

use std::io;
use std::path::Path;
use std::sync::Arc;

use ai_usage_config::catalogue::SourceId;
use ai_usage_control::source_control::{Availability, Reason, ReasonCode};
use futures_util::future::BoxFuture;

use super::{Detection, Host, Lane, Run, RunFailure, RunResult, Source};

/// Entries of the directory in which the application keeps exports of Cursor.
const MOST_EXPORTS: usize = 4096;

pub(super) struct NotPorted {
    id: SourceId,
    host: Arc<Host>,
    look: fn(&Host) -> Detection,
}

impl NotPorted {
    pub(super) fn new(id: SourceId, host: Arc<Host>, look: fn(&Host) -> Detection) -> Self {
        Self { id, host, look }
    }
}

impl Source for NotPorted {
    fn id(&self) -> SourceId {
        self.id
    }

    fn lane(&self) -> Lane {
        Lane::Heavy
    }

    fn detect(&self) -> Detection {
        (self.look)(&self.host)
    }

    /// Nobody asks for it, since the source is never detected.
    fn run(self: Arc<Self>, _run: Run) -> BoxFuture<'static, RunResult> {
        Box::pin(async { Err(RunFailure::InputGone) })
    }
}

fn found(is_there: bool) -> Detection {
    if is_there {
        Detection::with(Availability::Unsupported)
    } else {
        Detection::of(false)
    }
}

/// `missing` says what cannot be observed without the program.
fn program(host: &Host, name: &str, missing: &str) -> Detection {
    if host.quota.environment.find(name).is_some() {
        return found(true);
    }
    Detection {
        availability: Availability::NotDetected,
        reason: Reason {
            code: ReasonCode::InputMissing,
            message: Some(missing.to_owned()),
        },
    }
}

pub(super) fn opencode(host: &Host) -> Detection {
    found(host.has_used_opencode())
}

/// Its database is there, or an export of its usage: where the configuration says, or one that the application keeps.
pub(super) fn cursor(host: &Host) -> Detection {
    let has_kept_one = has_export(&host.files.resolve(".ai-usage/cursor-exports"));
    let (Ok(settings), Ok(has_kept_one)) = (host.files.read_effective(), has_kept_one) else {
        return Detection::with(Availability::Misconfigured);
    };
    let settings = settings.cursor.unwrap_or_default();
    let directory = settings.usage_export_dir.filter(|directory| !directory.is_empty());
    let mut configured = settings.usage_export_paths.into_iter().flatten().chain(directory);
    let is_there = host.has_any([|paths| paths.cursor.state])
        || configured.any(|path| host.files.resolve(&path).exists())
        || has_kept_one;
    found(is_there)
}

/// Whether the application keeps an export in its `directory`, which it makes for the first one. An import that was killed
/// leaves another file there. An export with a name that the application did not give is not one to leave out in silence.
fn has_export(directory: &Path) -> io::Result<bool> {
    let kept = match directory.symlink_metadata() {
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(false),
        kept => kept?,
    };
    // The application makes no link.
    if !kept.is_dir() {
        return Err(io::ErrorKind::NotADirectory.into());
    }
    let mut has_export = false;
    for (index, entry) in directory.read_dir()?.enumerate() {
        let name = entry?.file_name();
        if index == MOST_EXPORTS {
            return Err(io::ErrorKind::InvalidData.into());
        }
        if let Some((name, extension)) = name.as_encoded_bytes().split_last_chunk::<4>()
            && extension.eq_ignore_ascii_case(b".csv")
        {
            if !is_name_of_export(name) {
                return Err(io::ErrorKind::InvalidFilename.into());
            }
            has_export = true;
        }
    }
    Ok(has_export)
}

/// The digest of an export, or the start of it and the name that the file had.
fn is_name_of_export(name: &[u8]) -> bool {
    let is_digest = |digest: &[u8]| digest.iter().all(u8::is_ascii_hexdigit);
    let is_plain = |byte: &u8| byte.is_ascii_alphanumeric() || b"._-".contains(byte);
    match name.split_at_checked(12) {
        Some((digest, [b'-', name @ ..])) => is_digest(digest) && !name.is_empty() && name.iter().all(is_plain),
        _ => name.len() == 64 && is_digest(name),
    }
}

pub(super) fn rtk(host: &Host) -> Detection {
    found(host.has_any([|paths| paths.rtk_history]))
}

pub(super) fn claude_desktop(host: &Host) -> Detection {
    found(host.has_any([|paths| paths.claude.desktop_sessions]))
}

pub(super) fn executors(host: &Host) -> Detection {
    let mut clients = ["claude", "codex"].into_iter();
    found(clients.any(|client| host.quota.environment.find(client).is_some()))
}

pub(super) fn checkouts(host: &Host) -> Detection {
    let missing = "git was not found on PATH, so checkouts cannot be observed.";
    program(host, "git", missing)
}

pub(super) fn pull_requests(host: &Host) -> Detection {
    let missing = "The GitHub CLI (gh) was not found on PATH, so pull requests cannot be observed.";
    program(host, "gh", missing)
}

pub(super) fn jira_issues(host: &Host) -> Detection {
    let missing = "The Atlassian CLI (acli) was not found on PATH, so Jira issues cannot be observed.";
    program(host, "acli", missing)
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::os::unix::fs::{PermissionsExt as _, symlink};
    use std::path::Path;

    use serde_json::json;

    use super::*;
    use crate::sources::all;
    use crate::sources::fixture::{Fixture, run_of};

    const DIGEST: &str = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789ABCDEF";

    fn write(path: &Path) {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, "").unwrap();
        fs::set_permissions(path, fs::Permissions::from_mode(0o755)).unwrap();
    }

    fn availability(host: &Arc<Host>, id: SourceId) -> Availability {
        let source = all(host).into_iter().find(|source| source.id() == id).unwrap();
        source.detect().availability
    }

    #[tokio::test]
    async fn a_source_is_only_left_out_where_its_input_is() {
        for (id, input) in [
            (SourceId::OpencodeSessions, ".local/share/opencode/opencode.db"),
            (SourceId::OpencodeSessions, ".local/share/opencode/opencode-stable.db"),
            (
                SourceId::CursorSessions,
                ".config/Cursor/User/globalStorage/state.vscdb",
            ),
            (
                SourceId::CursorSessions,
                ".ai-usage/cursor-exports/0123456789aB-usage_2.of-May.CSV",
            ),
            (
                SourceId::CursorSessions,
                &format!(".ai-usage/cursor-exports/{DIGEST}.csv"),
            ),
            (SourceId::CursorSessions, "exports/usage.csv"),
            (SourceId::CursorSessions, "one.csv"),
            (SourceId::RtkSavings, ".local/share/rtk/history.db"),
            (
                SourceId::ClaudeDesktopSessions,
                ".config/Claude/claude-code-sessions/one.json",
            ),
            (SourceId::ExecutorsCapabilities, "programs/claude"),
            (SourceId::ExecutorsCapabilities, "programs/codex"),
            (SourceId::CheckoutsStatus, "programs/git"),
            (SourceId::GithubPullRequests, "programs/gh"),
            (SourceId::JiraIssues, "programs/acli"),
        ] {
            let machine = Fixture::new().await;
            let host = machine.with_programs("programs");
            let exports = json!({ "cursor": { "usageExportDir": "exports", "usageExportPaths": ["one.csv"] } });
            fs::write(host.files.installation_config(), exports.to_string()).unwrap();
            // An import was killed.
            write(&machine.path(".ai-usage/cursor-exports/.cursor-1-one.tmp"));
            assert_eq!(availability(&host, id), Availability::NotDetected, "{id}");
            write(&machine.path(input));
            assert_eq!(availability(&host, id), Availability::Unsupported, "{input}");
        }
    }

    #[tokio::test]
    async fn exports_that_cannot_be_looked_for_are_not_said_to_be_missing() {
        type Hide = fn(&Path);
        let hidden: [(&str, Hide); 8] = [
            ("ai-usage.config.json", |path| fs::write(path, "{").unwrap()),
            (".ai-usage/cursor-exports", |path| {
                write(&path.join(format!("{DIGEST}.csv")));
                write(&path.join("usage.csv"));
            }),
            (".ai-usage/cursor-exports", |path| {
                write(&path.join("0123456789ab-.csv"));
            }),
            (".ai-usage/cursor-exports", |path| {
                for index in 0..=MOST_EXPORTS {
                    write(&path.join(format!(".cursor-{index}.tmp")));
                }
            }),
            (".ai-usage/cursor-exports", |path| {
                write(&path.join(format!("{DIGEST}.csv")));
                fs::set_permissions(path, fs::Permissions::from_mode(0o000)).unwrap();
            }),
            (".ai-usage/cursor-exports", |path| symlink("nowhere", path).unwrap()),
            (".ai-usage/cursor-exports", write),
            (".ai-usage", write),
        ];
        for (name, hide) in hidden {
            let machine = Fixture::new().await;
            let path = machine.host.files.resolve(name);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            hide(&path);
            let found = availability(&machine.host, SourceId::CursorSessions);
            if path.is_dir() {
                fs::set_permissions(&path, fs::Permissions::from_mode(0o700)).unwrap();
            }
            assert_eq!(found, Availability::Misconfigured, "{name}");
        }
    }

    #[test]
    fn an_export_has_the_name_that_the_application_gave_it() {
        for (name, is_one) in [
            (DIGEST, true),
            (DIGEST.trim_start_matches('0'), false),
            (&format!("{DIGEST}0"), false),
            (&DIGEST.replace('f', "g"), false),
            ("0123456789ab-a", true),
            ("0123456789ab-A.b_c-0", true),
            ("0123456789ab-", false),
            ("0123456789ab-a b", false),
            ("0123456789ab-é", false),
            ("0123456789ag-a", false),
            ("0123456789a-ab", false),
            ("0123456789ab", false),
            ("", false),
        ] {
            assert_eq!(is_name_of_export(name.as_bytes()), is_one, "{name}");
        }
    }

    /// The directory that the empty name stands for is there.
    #[tokio::test]
    async fn an_empty_name_is_no_directory_of_exports() {
        let machine = Fixture::new().await;
        fs::write(
            machine.host.files.installation_config(),
            json!({ "cursor": { "usageExportDir": "" } }).to_string(),
        )
        .unwrap();
        let expected = Availability::NotDetected;
        assert_eq!(availability(&machine.host, SourceId::CursorSessions), expected);
    }

    #[tokio::test]
    async fn every_source_of_the_catalogue_is_told_once_and_in_its_order() {
        let machine = Fixture::new().await;
        let sources = all(&machine.host);
        let ids: Vec<SourceId> = sources.iter().map(|source| source.id()).collect();
        assert_eq!(ids, SourceId::ALL);
        for source in sources {
            assert!(!source.detect().is_detected(), "{}", source.id());
        }
    }

    #[tokio::test]
    async fn a_run_that_nobody_can_ask_for_stores_nothing() {
        let machine = Fixture::new().await;
        let source = NotPorted::new(SourceId::RtkSavings, Arc::clone(&machine.host), rtk);
        let (run, _progress) = run_of(SourceId::RtkSavings);
        assert_eq!(Arc::new(source).run(run).await, Err(RunFailure::InputGone));
    }
}
