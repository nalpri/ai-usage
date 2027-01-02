//! A lookup on the source machine. Only the identity of a published row comes from the caller.

mod gh;

use ai_usage_contract::session::{
    SessionVcsResolveRequest, SessionVcsResolveResponse, SessionVcsResolveUnavailableReason as Reason,
    SessionVcsUnavailable, SessionVcsUnavailableStatus, Vcs, VcsContext,
};
use ai_usage_domain::pull_request::GITHUB;
use ai_usage_platform::clock::Clock;
use ai_usage_store::served::ServedRevision;
use ai_usage_store::session_anchor::{Locality, SessionAnchor};
use ai_usage_store::{StoreError, StoreSnapshot};

use crate::operation::{Answer, Encoded, Failure};
use crate::services::Services;

pub(crate) use gh::PullRequests;

impl Answer<Vcs> for Services {
    async fn answer(&self, request: SessionVcsResolveRequest) -> Result<Encoded<Vcs>, Failure> {
        let clock = self.clock;
        let read = self
            .read_served(move |snapshot| head_of(snapshot, &request, clock))
            .await?;
        // Release the snapshot and the reader's turn before asking GitHub.
        let result = match read {
            Ok(Ok(head)) => self.pull_requests.resolve(head, &self.stopping).await,
            Ok(Err(reason)) => Err(reason),
            Err(_) => Err(Reason::ProvenanceUnavailable),
        };
        let answer = match result {
            Ok(found) => SessionVcsResolveResponse::Available(found),
            Err(reason) => SessionVcsResolveResponse::Unavailable(SessionVcsUnavailable {
                reason,
                status: SessionVcsUnavailableStatus::Unavailable,
            }),
        };
        Encoded::of(&answer)
    }
}

struct Head {
    branch: String,
    owner_path: String,
    web_url: String,
}

fn head_of(
    snapshot: &StoreSnapshot,
    request: &SessionVcsResolveRequest,
    clock: Clock,
) -> Result<Result<Head, Reason>, StoreError> {
    let revision = Some(request.revision.as_str());
    let now = || clock.now().as_millisecond();
    let anchor = ServedRevision::read_when(snapshot, revision, now, |revision| {
        SessionAnchor::read(revision, &request.row_id)
    })?;
    Ok(local_head(snapshot, anchor))
}

fn local_head(snapshot: &StoreSnapshot, anchor: Option<SessionAnchor>) -> Result<Head, Reason> {
    let missing = Reason::ProvenanceUnavailable;
    let anchor = anchor.ok_or(missing)?;
    match anchor.locality(snapshot) {
        Locality::Local => {}
        Locality::NotLocal | Locality::UnknownHere => return Err(Reason::NotLocal),
        Locality::Untold => return Err(missing),
    }
    let mut vcs: VcsContext = serde_json::from_value(anchor.vcs.ok_or(missing)?).map_err(|_| missing)?;
    let repository = vcs.repository.ok_or(missing)?;
    let branch = vcs.branches.pop().ok_or(missing)?.name;
    if repository.host != GITHUB {
        return Err(Reason::RepositoryUnsupported);
    }
    Ok(Head {
        branch,
        owner_path: repository.owner_path,
        web_url: repository.web_url.ok_or(Reason::RepositoryUnsupported)?,
    })
}
