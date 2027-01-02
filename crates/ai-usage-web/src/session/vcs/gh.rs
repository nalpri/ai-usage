//! One bounded invocation of gh per lookup. No diagnostic from the program is an error of the server.
//!
//! The TypeScript application also takes a gh from a relative entry of the `PATH`. Here none is searched, as for any other
//! program.

use std::time::Duration;

use ai_usage_contract::number::Count;
use ai_usage_contract::session::{
    SessionVcsAvailable, SessionVcsAvailableStatus, SessionVcsResolveUnavailableReason as Reason, VcsPullRequest,
};
use ai_usage_domain::json_input;
use ai_usage_domain::pull_request::GITHUB;
use ai_usage_domain::text_order::TextOrder;
use ai_usage_platform::process::bounded::{ProcessLimits, run};
use ai_usage_platform::process::environment::Environment;
use ai_usage_platform::process::{ProcessCommand, ProcessError};
use serde::Deserialize;
use serde_json::Value;
use tokio::sync::Semaphore;
use tokio_util::sync::CancellationToken;
use url::Url;

use super::Head;

const MAX_PULL_REQUESTS: usize = 16;
const MAX_OUTPUT: usize = 256 * 1024;
/// At once. The next one waits for its turn. The TypeScript application starts as many as it is asked for.
const MAX_LOOKUPS: usize = 4;

pub(crate) struct PullRequests {
    environment: Environment,
    deadline: Duration,
    turns: Semaphore,
}

impl Default for PullRequests {
    fn default() -> Self {
        Self::new(&Environment::of_this_process(), Duration::from_secs(5))
    }
}

impl PullRequests {
    pub(crate) fn new(environment: &Environment, deadline: Duration) -> Self {
        Self {
            environment: environment.bounded(),
            deadline,
            turns: Semaphore::new(MAX_LOOKUPS),
        }
    }

    pub(super) async fn resolve(
        &self,
        head: Head,
        stopping: &CancellationToken,
    ) -> Result<SessionVcsAvailable, Reason> {
        let unavailable = Reason::ResolverUnavailable;
        let turn = stopping.run_until_cancelled(self.turns.acquire()).await;
        let _turn = turn.and_then(Result::ok).ok_or(unavailable)?;
        let program = self.environment.find("gh").ok_or(unavailable)?;
        let limit = MAX_PULL_REQUESTS.to_string();
        let arguments = [
            "pr",
            "list",
            "--repo",
            &head.owner_path,
            "--head",
            &head.branch,
            "--state",
            "all",
            "--limit",
            &limit,
            "--json",
            "number,url",
        ];
        let command = ProcessCommand {
            program,
            arguments: arguments.into_iter().map(str::to_owned).collect(),
            directory: None,
            environment: self.environment.clone(),
        };
        let limits = ProcessLimits {
            output_bytes: MAX_OUTPUT,
            time: self.deadline,
        };
        // Dropping the request drops the process group, including any descendants holding the pipes open.
        let completed = match run::<()>(&command, limits, stopping, |_| None).await {
            Ok(completed) if completed.exit_code == 0 => completed,
            Err(ProcessError::TimedOut) => return Err(Reason::TimedOut),
            _ => return Err(unavailable),
        };
        let repository = Url::parse(&head.web_url).map_err(|_| unavailable)?;
        let pull_requests = answers(&completed.output, &repository, &head.owner_path).ok_or(unavailable)?;
        if pull_requests.is_empty() {
            return Err(Reason::NotFound);
        }
        Ok(SessionVcsAvailable {
            pull_requests,
            repository_url: canonical(repository),
            status: SessionVcsAvailableStatus::Available,
        })
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Entry {
    number: Count,
    url: String,
}

fn answers(output: &str, repository: &Url, owner_path: &str) -> Option<Vec<VcsPullRequest>> {
    let Value::Array(entries) = json_input::from_str(output).ok()? else {
        return None;
    };
    if entries.len() > MAX_PULL_REQUESTS {
        return None;
    }
    let path = repository.path().strip_suffix('/').unwrap_or(repository.path());
    if path.is_empty() {
        return None;
    }
    let mut pull_requests = Vec::new();
    for entry in entries {
        // serde also takes a list, of the values of the members in their order.
        if !entry.is_object() {
            return None;
        }
        let Entry { number, url } = serde_json::from_value(entry).ok()?;
        let url = Url::parse(&url).ok()?;
        if number.get() == 0
            || url.scheme() != "https"
            || url.host_str() != Some(GITHUB)
            || !url.username().is_empty()
            || url.password().is_some()
            || !url.query().unwrap_or_default().is_empty()
            || !url.fragment().unwrap_or_default().is_empty()
            || url.path() != format!("{path}/pull/{}", number.get())
            || url.as_str().len() > 2048
        {
            return None;
        }
        pull_requests.push(VcsPullRequest {
            number: Some(number),
            observed_at: None,
            provenance: None,
            repository: Some(owner_path.to_owned()),
            url: canonical(url),
        });
    }
    let order = TextOrder::new().ok()?;
    pull_requests.sort_by(|left, right| order.compare(&left.url, &right.url));
    pull_requests.dedup_by(|left, right| left.url == right.url);
    Some(pull_requests)
}

/// URL retains a trailing question mark or hash even when its query or fragment is empty.
fn canonical(mut url: Url) -> String {
    url.set_query(None);
    url.set_fragment(None);
    url.into()
}

#[cfg(test)]
mod tests {
    use std::future::poll_fn;
    use std::pin::pin;
    use std::task::Poll;

    use super::*;

    fn head() -> Head {
        Head {
            branch: "main".to_owned(),
            owner_path: "fixture/project".to_owned(),
            web_url: "https://github.com/fixture/project".to_owned(),
        }
    }

    async fn is_waiting<F: Future>(mut lookup: std::pin::Pin<&mut F>) -> bool {
        poll_fn(|context| Poll::Ready(lookup.as_mut().poll(context).is_pending())).await
    }

    /// Without a gh on the `PATH`, a lookup ends as soon as it has its turn.
    #[tokio::test]
    async fn a_fifth_lookup_waits_and_one_that_leaves_gives_its_turn_to_the_next() {
        let pull_requests = PullRequests::new(&Environment::default(), Duration::from_secs(5));
        let stopping = CancellationToken::new();
        let mut places: Vec<_> = (0..4).map(|_| pull_requests.turns.try_acquire().unwrap()).collect();
        let mut fifth = Box::pin(pull_requests.resolve(head(), &stopping));
        let mut sixth = pin!(pull_requests.resolve(head(), &stopping));
        assert!(is_waiting(fifth.as_mut()).await);
        assert!(is_waiting(sixth.as_mut()).await);
        drop(fifth);
        assert!(is_waiting(sixth.as_mut()).await);
        drop(places.pop());
        let ended = poll_fn(|context| Poll::Ready(sixth.as_mut().poll(context))).await;
        assert!(matches!(ended, Poll::Ready(Err(Reason::ResolverUnavailable))));
    }
}
