//! The sources that this engine does not collect yet. Each one looks for its input all the same: where there is none,
//! nothing is missing, and where there is one, the engine says that it leaves it out.
//!
//! A source that gets a module of its own leaves this one.

use std::sync::Arc;

use ai_usage_config::catalogue::SourceId;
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
            (SourceId::GithubPullRequests, "programs/gh"),
            (SourceId::JiraIssues, "programs/acli"),
        ] {
            let machine = Fixture::new().await;
            let host = machine.with_programs("programs");
            assert_eq!(availability(&host, id), Availability::NotDetected, "{id}");
            write(&machine.path(input));
            assert_eq!(availability(&host, id), Availability::Unsupported, "{input}");
        }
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
        let source = NotPorted::new(SourceId::JiraIssues, Arc::clone(&machine.host), jira_issues);
        let (run, _progress) = run_of(SourceId::JiraIssues);
        assert_eq!(Arc::new(source).run(run).await, Err(RunFailure::InputGone));
    }
}
