//! What Claude Desktop names for the sources of Work to look at, and which of them something new of it wakes.

use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex, PoisonError};

use ai_usage_config::catalogue::SourceId;
use ai_usage_control::source_control::Warning;
use ai_usage_domain::jira_issue::IssueKey;
use ai_usage_domain::pull_request::PullRequestLink;
use ai_usage_store::StoreError;
use ai_usage_store_writer::StoreWriter;
use ai_usage_store_writer::checkouts::desktop_checkouts;
use ai_usage_store_writer::jira_issues::desktop_issues;
use ai_usage_store_writer::pull_requests::{Linked, desktop_links};
use jiff::Timestamp;

/// The sources that look at what it names, in the order in which they are woken.
pub(super) const WOKEN: [SourceId; 3] = [
    SourceId::CheckoutsStatus,
    SourceId::GithubPullRequests,
    SourceId::JiraIssues,
];

/// What Claude Desktop named that the last run of each source knew, if that run did what it was to do. Nobody knows
/// anything until there was one, so an engine that starts looks at everything.
#[derive(Clone, Default)]
pub(super) struct LookedAt(Arc<Mutex<HashMap<SourceId, HashSet<String>>>>);

impl LookedAt {
    pub(super) fn note(&self, source: SourceId, named: HashSet<String>) {
        let mut known = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        known.insert(source, named);
    }

    /// The sources that lack one of these.
    pub(super) fn wakes(&self, named: &Named) -> Vec<SourceId> {
        let known = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        let lacks_any = |(source, named): &(SourceId, &HashSet<String>)| {
            known.get(source).is_none_or(|known| !named.is_subset(known))
        };
        let named = [&named.directories, &named.pull_requests, &named.issues];
        let named = WOKEN.into_iter().zip(named);
        named.filter(lacks_any).map(|(source, _)| source).collect()
    }
}

/// What it names for each of the sources.
pub(super) struct Named {
    directories: HashSet<String>,
    pull_requests: HashSet<String>,
    issues: HashSet<String>,
}

pub(super) fn named(writer: &mut StoreWriter, machine_id: &str, now: Timestamp) -> Result<Named, StoreError> {
    Ok(Named {
        directories: HashSet::from_iter(desktop_checkouts(writer, machine_id, now)?),
        pull_requests: pull_requests_in(&desktop_links(writer, machine_id, now)?),
        issues: issues_in(&desktop_issues(writer, machine_id, now)?.keys),
    })
}

/// That a Session says of a pull request which is listed already that it is its own is something new too.
pub(super) fn pull_requests_in(linked: &Linked) -> HashSet<String> {
    let declared = linked.declared.iter();
    let declared = declared.map(|declared| format!("{} is of {}", declared.pull_request, declared.session));
    linked.links.iter().map(PullRequestLink::key).chain(declared).collect()
}

pub(super) fn issues_in(keys: &[IssueKey]) -> HashSet<String> {
    keys.iter().map(IssueKey::to_string).collect()
}

/// What the store holds of Claude Desktop cannot be read.
pub(super) fn unread() -> Warning {
    let message = "Claude Desktop sessions could not be read; only served and injected inputs were observed this run.";
    Warning {
        code: "desktop-sessions-unread".to_owned(),
        message: Some(message.to_owned()),
    }
}

/// Nobody can tell which of the pull requests that it names were merged.
pub(super) fn merged_unread() -> Warning {
    let message = "Stored pull request observations could not be read; merged pull requests are re-observed this run.";
    Warning {
        code: "merged-links-unread".to_owned(),
        message: Some(message.to_owned()),
    }
}
