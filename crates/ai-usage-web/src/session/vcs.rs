//! A lookup on the source machine. Only the identity of a published row comes from the caller.

mod gh;

use ai_usage_contract::session::{
    SessionVcsResolveRequest, SessionVcsResolveResponse, SessionVcsResolveUnavailableReason as Reason,
    SessionVcsUnavailable, SessionVcsUnavailableStatus, Vcs, VcsContext,
};
use ai_usage_domain::pull_request::GITHUB;
use ai_usage_platform::clock::Clock;
use ai_usage_store::local_machine::local_machine;
use ai_usage_store::served::ServedRevision;
use ai_usage_store::source_row::SourceRow;
use ai_usage_store::text_order::TextOrder;
use ai_usage_store::{StoreError, StoreSnapshot};
use serde_json::Value;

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
    let revision = request.revision.as_str();
    ServedRevision::read_when(snapshot, Some(revision), || clock.now().as_millisecond(), |_| Ok(()))?;
    // The presentation row has neither the authority nor the original source. Both reads use the same transaction.
    let anchor = snapshot.read("session-detail-anchor", |connection| {
        let mut statement = connection.prepare(
            "SELECT ordinal, source_authority, source_row_json FROM served_report_rows
             WHERE revision = ? AND row_id = ? ORDER BY ordinal LIMIT 2",
        )?;
        let mut rows = statement.query((revision, &request.row_id))?;
        let Some(row) = rows.next()? else {
            return Ok(None);
        };
        let authority: String = row.get(1)?;
        let order = TextOrder::new()?;
        let source = SourceRow::parse(row.get(0)?, request.row_id.clone(), &row.get::<_, String>(2)?, &order)?;
        let is_told = rows.next()?.is_none() && can_tell_models(&source, &order);
        Ok(is_told.then_some((authority, source)))
    })?;
    Ok(local_head(snapshot, anchor))
}

/// The TypeScript application reads the whole anchor of the page first, and refuses one whose models it cannot tell: a name
/// that is too long, or two that sort as one. Nothing is told of several models without a segment for each.
fn can_tell_models(row: &SourceRow, order: &TextOrder) -> bool {
    let list = |name: &str| row.member(name).and_then(Value::as_array);
    let mut models: Vec<&str> = match list("modelSegments") {
        Some(segments) => segments
            .iter()
            .filter_map(|segment| segment.get("model")?.as_str())
            .collect(),
        None if list("models").is_some_and(|models| models.len() > 1) => Vec::new(),
        None => row.member("model").and_then(Value::as_str).into_iter().collect(),
    };
    models.sort_by(|left, right| order.compare(left, right));
    models
        .iter()
        .all(|model| row.stored(model).encode_utf16().count() <= 256)
        && models.windows(2).all(|pair| order.compare(pair[0], pair[1]).is_lt())
}

fn local_head(snapshot: &StoreSnapshot, anchor: Option<(String, SourceRow)>) -> Result<Head, Reason> {
    let missing = Reason::ProvenanceUnavailable;
    let (authority, row) = anchor.ok_or(missing)?;
    for (name, maximum) in [("machineId", 512), ("sourceSessionId", 512), ("harnessKey", 256)] {
        if row
            .source_text(name)
            .is_some_and(|text| text.encode_utf16().count() > maximum)
        {
            return Err(missing);
        }
    }
    match authority.as_str() {
        "local-observed" => {}
        "portable-opaque" => return Err(Reason::NotLocal),
        _ => return Err(missing),
    }
    let source = row.member("source").ok_or(missing)?;
    let machine = source.get("machineId").and_then(Value::as_str).ok_or(missing)?;
    // SQLite holds U+FFFD for half of a character, so a name with one is not the name that it has for this machine.
    if row.stored(machine) != machine || local_machine(snapshot).map_err(|_| Reason::NotLocal)?.id != machine {
        return Err(Reason::NotLocal);
    }
    let context = source.get("vcs").ok_or(missing)?;
    let mut vcs: VcsContext = serde_json::from_value(context.clone()).map_err(|_| missing)?;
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
