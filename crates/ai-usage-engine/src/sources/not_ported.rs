//! The sources that this engine does not collect yet. Each one looks for its input all the same: where there is none,
//! nothing is missing, and where there is one, the engine says that it leaves it out.
//!
//! A source that gets a module of its own leaves this one.

use std::sync::Arc;

use ai_usage_config::catalogue::SourceId;
use ai_usage_config::error::ConfigError;
use ai_usage_control::source_control::{Availability, Reason, ReasonCode};
use futures_util::future::BoxFuture;

use super::{Detection, Host, Lane, Run, RunFailure, RunResult, Source};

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

pub(super) fn cursor(host: &Host) -> Detection {
    has_used_cursor(host).map_or_else(|_| Detection::with(Availability::Misconfigured), found)
}

/// Its database is there, or an export of its usage: where the configuration says, or one that the application keeps.
fn has_used_cursor(host: &Host) -> Result<bool, ConfigError> {
    let settings = host.files.read_effective()?.cursor.unwrap_or_default();
    let configured = settings.usage_export_paths.into_iter().flatten();
    let mut configured = configured.chain(settings.usage_export_dir);
    let kept = host.files.resolve(".ai-usage/cursor-exports");
    Ok(host.has_any([|paths| paths.cursor.state])
        || configured.any(|path| host.files.resolve(&path).exists())
        || kept.read_dir().is_ok_and(|mut exports| exports.next().is_some()))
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
    use std::os::unix::fs::PermissionsExt as _;
    use std::path::Path;

    use serde_json::json;

    use super::*;
    use crate::sources::all;
    use crate::sources::fixture::{Fixture, run_of};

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
            (
                SourceId::CursorSessions,
                ".config/Cursor/User/globalStorage/state.vscdb",
            ),
            (SourceId::CursorSessions, ".ai-usage/cursor-exports/usage.csv"),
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
            // The application may have made it for exports that never came.
            fs::create_dir_all(machine.path(".ai-usage/cursor-exports")).unwrap();
            assert_eq!(availability(&host, id), Availability::NotDetected, "{id}");
            write(&machine.path(input));
            assert_eq!(availability(&host, id), Availability::Unsupported, "{input}");
        }
    }

    #[tokio::test]
    async fn exports_that_the_configuration_hides_are_not_said_to_be_missing() {
        let machine = Fixture::new().await;
        fs::write(machine.host.files.installation_config(), "{").unwrap();
        let expected = Availability::Misconfigured;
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
