//! The lists of Sessions that a page asks of one published revision: its campaigns page by page, the Sessions of a
//! campaign, the ones before and after a Session, and one alone. The Rust counterpart of the server's half of
//! `packages/report-core/src/session-query.ts` and of `session-pagination.ts`.
//!
//! An answer names the question it belongs to by a fingerprint, and so does the cursor that leads to the next page. Pages
//! that are open and links that were kept hold both, so neither ever changes for the same question.

mod cache;
mod perf;

use ai_usage_domain::json_output::stringify;
use ai_usage_domain::served_row::fnv1a64;
use ai_usage_domain::text::{trimmed, utf16_order};
use ai_usage_domain::usage_row::SessionOrigin;
use ai_usage_store::served::ServedRevision;
use ai_usage_store::session_filter::{LocalTimeCell, SessionFilter, SessionSort};
use ai_usage_store::session_read::{
    self, CampaignChildren, ServedCampaign, SessionNeighbors, SessionSource, SessionTotals,
};
use ai_usage_store::session_row::SessionRow;
use ai_usage_store::text_order::TextOrder;
use ai_usage_store::{StoreError, StoreFailure, StoreSnapshot};
use serde_json::{Map, Value, json};

use cache::{Cache, ListIdentity};
use perf::{Counter, Phase};
pub use perf::{SessionPerf, SessionPerfReport};

const CURSOR: &str = "sq1";
const MAX_SAFE_INTEGER: u64 = (1 << 53) - 1;

#[derive(Debug, thiserror::Error)]
pub enum SessionReadError {
    #[error(transparent)]
    Store(#[from] StoreError),
    #[error("Session query cursor does not match the requested revision and query")]
    Cursor,
    /// The rows of the store do not answer what was asked.
    #[error("{0}")]
    Answer(&'static str),
}

/// A list of Sessions, in the one form that its fingerprint is made of.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SessionQuery {
    revision: String,
    filter: SessionFilter,
    /// Never empty, and each field once.
    sort: Vec<SessionSort>,
    page_size: u32,
    cursor: Option<String>,
}

impl SessionQuery {
    /// The values of the filter may be in any order, repeated and with spaces around them.
    pub fn new(
        revision: String,
        mut filter: SessionFilter,
        sort: Vec<SessionSort>,
        page_size: u32,
        cursor: Option<String>,
    ) -> Self {
        for values in [
            &mut filter.campaign_keys,
            &mut filter.harnesses,
            &mut filter.machine_ids,
            &mut filter.model_keys,
            &mut filter.project_keys,
            &mut filter.providers,
        ] {
            normalize(values);
        }
        filter.origins.sort_by_key(|origin| origin_name(*origin));
        filter.origins.dedup();
        filter.text = trimmed(&filter.text).to_lowercase();
        Self {
            revision,
            filter,
            sort,
            page_size,
            cursor,
        }
    }

    pub fn revision(&self) -> &str {
        &self.revision
    }

    /// Names the pages of this list.
    pub fn page_fingerprint(&self) -> String {
        format!("session-query-v1:{}", fnv1a64(&self.scope()))
    }

    pub fn children_fingerprint(&self, campaign_key: &str) -> String {
        let scope = format!("{campaign_key}\n{}", self.scope());
        format!("session-campaign-children-v2:{}", fnv1a64(&scope))
    }

    pub fn neighbors_fingerprint(&self, row_id: &str) -> String {
        format!(
            "session-neighbor-v1:{}",
            fnv1a64(&format!("{row_id}\n{}", self.scope()))
        )
    }

    /// Everything that decides what the list holds, but for the revision and the place in it.
    fn scope(&self) -> String {
        let SessionFilter {
            campaign_keys,
            harnesses,
            local_time,
            machine_ids,
            model_keys,
            origins,
            project_keys,
            providers,
            text,
            from,
            to,
        } = &self.filter;
        let mut fields = Map::new();
        for (name, values) in [
            ("campaign", campaign_keys),
            ("provider", providers),
            ("model", model_keys),
            ("project", project_keys),
        ] {
            match values.as_slice() {
                [] => {}
                [value] => {
                    fields.insert(name.to_owned(), json!(value));
                }
                values => {
                    fields.insert(name.to_owned(), json!(values));
                }
            }
        }
        let mut filters = Map::new();
        filters.insert("fields".to_owned(), Value::Object(fields));
        filters.insert("harness".to_owned(), json!(harnesses));
        if let Some(LocalTimeCell { hour, weekday }) = local_time {
            filters.insert("localTimeCell".to_owned(), json!({ "hour": hour, "weekday": weekday }));
        }
        filters.insert("machine".to_owned(), json!(machine_ids));
        let origins: Vec<&str> = origins.iter().map(|origin| origin_name(*origin)).collect();
        filters.insert("origin".to_owned(), json!(origins));
        filters.insert("query".to_owned(), json!(text));
        let sort: Vec<Value> = self
            .sort
            .iter()
            .map(|SessionSort { field, is_descending }| json!({ "desc": is_descending, "id": field.as_str() }))
            .collect();
        stringify(&json!({
            "filters": filters,
            "pageSize": self.page_size,
            "range": { "from": from, "to": to },
            "sort": sort,
        }))
    }

    /// How many entries of the list come before the page.
    fn offset(&self, fingerprint: &str) -> Result<u64, SessionReadError> {
        let Some(cursor) = &self.cursor else {
            return Ok(0);
        };
        let mut parts = cursor.split('.');
        let (Some(CURSOR), Some(scope), Some(offset), None) = (parts.next(), parts.next(), parts.next(), parts.next())
        else {
            return Err(SessionReadError::Cursor);
        };
        if scope != self.cursor_scope(fingerprint) || offset.is_empty() {
            return Err(SessionReadError::Cursor);
        }
        offset.bytes().try_fold(0_u64, |offset, digit| {
            let digit = match digit {
                b'0'..=b'9' => digit - b'0',
                b'a'..=b'z' => digit - b'a' + 10,
                _ => return Err(SessionReadError::Cursor),
            };
            Some(offset * 36 + u64::from(digit))
                .filter(|offset| *offset <= MAX_SAFE_INTEGER)
                .ok_or(SessionReadError::Cursor)
        })
    }

    fn next_cursor(&self, fingerprint: &str, offset: u64) -> String {
        format!(
            "{CURSOR}.{}.{}",
            self.cursor_scope(fingerprint),
            base36(offset + u64::from(self.page_size))
        )
    }

    fn cursor_scope(&self, fingerprint: &str) -> String {
        fnv1a64(&format!("{}\n{fingerprint}", self.revision))
    }
}

/// Without the spaces around them, each once, in the order that JavaScript compares texts in.
fn normalize(values: &mut Vec<String>) {
    for value in values.iter_mut() {
        *value = trimmed(value).to_owned();
    }
    values.sort_by(|left, right| utf16_order(left, right));
    values.dedup();
}

const fn origin_name(origin: SessionOrigin) -> &'static str {
    match origin {
        SessionOrigin::Human => "human",
        SessionOrigin::Subagent => "subagent",
        SessionOrigin::Classifier => "classifier",
    }
}

fn base36(mut number: u64) -> String {
    let mut digits = Vec::new();
    loop {
        digits.push(
            u32::try_from(number % 36)
                .ok()
                .and_then(|digit| char::from_digit(digit, 36)),
        );
        number /= 36;
        if number == 0 {
            return digits.into_iter().rev().flatten().collect();
        }
    }
}

/// One page of the campaigns of a list.
#[derive(Clone, Debug, PartialEq)]
pub struct SessionPage {
    /// In the whole list.
    pub totals: SessionTotals,
    pub campaigns: Vec<ServedCampaign>,
    /// `None` on the last page.
    pub next_cursor: Option<String>,
}

/// One page of the Sessions of a campaign.
#[derive(Clone, Debug, PartialEq)]
pub struct ChildrenPage {
    pub children: CampaignChildren,
    pub next_cursor: Option<String>,
}

/// Reads the lists, and keeps the order of the last ones: SQLite sorts a whole list to give any page of it.
#[derive(Debug, Default)]
pub struct SessionLists {
    cache: Cache,
    perf: SessionPerf,
}

impl SessionLists {
    /// Measures its own work when `perf` does.
    pub fn new(perf: SessionPerf) -> Self {
        Self {
            cache: Cache::default(),
            perf,
        }
    }

    pub const fn perf(&self) -> &SessionPerf {
        &self.perf
    }

    /// `now` is in milliseconds since 1970, here and below.
    pub fn page(
        &self,
        snapshot: &StoreSnapshot,
        query: &SessionQuery,
        now: i64,
    ) -> Result<SessionPage, SessionReadError> {
        let fingerprint = query.page_fingerprint();
        let offset = query.offset(&fingerprint)?;
        let (totals, campaigns, has_more) = read(snapshot, query.revision(), now, |revision, order| {
            let identity = self.perf.measure(Phase::Identity, || ListIdentity {
                revision: query.revision.clone(),
                capture_fingerprint: revision.manifest().capture_fingerprint.clone(),
                list: fingerprint.clone(),
            });
            self.perf.count(Counter::IdentityChecks);
            let totals = self.totals(revision, query, &identity)?;
            let items = self.items(revision, query, identity)?;
            let page = self.perf.measure(Phase::Slice, || {
                let from = usize::try_from(offset).unwrap_or(usize::MAX).min(items.len());
                let rest = items.get(from..).unwrap_or_default();
                rest.get(..query.page_size as usize).unwrap_or(rest)
            });
            let campaigns = self.perf.measure(Phase::Materialize, || {
                session_read::campaign_rows(revision, &query.filter, page, order)
            })?;
            let shown = offset.saturating_add(page.len() as u64);
            Ok((totals, campaigns, shown < items.len() as u64))
        })?;
        require_covered(totals.campaigns, totals.sessions, campaigns.len())?;
        if campaigns.iter().any(|campaign| !campaign.is_whole()) {
            return Err(SessionReadError::Answer(
                "A campaign does not have the number of Sessions that its rows name",
            ));
        }
        Ok(SessionPage {
            totals,
            campaigns,
            next_cursor: has_more.then(|| query.next_cursor(&fingerprint, offset)),
        })
    }

    /// Only a further page takes the totals that were counted for an earlier one.
    fn totals(
        &self,
        revision: &ServedRevision<'_>,
        query: &SessionQuery,
        identity: &ListIdentity,
    ) -> Result<SessionTotals, StoreFailure> {
        if query.cursor.is_some()
            && let Some(totals) = self.cache.totals(identity)
        {
            self.perf.count(Counter::TotalsCacheHits);
            return Ok(totals);
        }
        self.perf.count(Counter::TotalsCacheMisses);
        let totals = self
            .perf
            .measure(Phase::Count, || session_read::session_totals(revision, &query.filter))?;
        self.cache.keep_totals(identity.clone(), totals);
        Ok(totals)
    }

    fn items(
        &self,
        revision: &ServedRevision<'_>,
        query: &SessionQuery,
        identity: ListIdentity,
    ) -> Result<cache::Items, StoreFailure> {
        if let Some(items) = self.cache.items(&identity) {
            self.perf.count(Counter::ProjectionCacheHits);
            return Ok(items);
        }
        self.perf.count(Counter::ProjectionCacheMisses);
        let items = self.perf.measure(Phase::Projection, || {
            session_read::campaign_items(revision, &query.filter, &query.sort)
        })?;
        Ok(self.cache.keep_items(identity, items))
    }
}

/// The Sessions of one campaign that a list shows below its root, page by page.
pub fn campaign_children(
    snapshot: &StoreSnapshot,
    query: &SessionQuery,
    campaign_key: &str,
    now: i64,
) -> Result<ChildrenPage, SessionReadError> {
    let fingerprint = query.children_fingerprint(campaign_key);
    let offset = query.offset(&fingerprint)?;
    let children = read(snapshot, query.revision(), now, |revision, order| {
        let window = (query.page_size, offset);
        session_read::campaign_children(revision, campaign_key, &query.filter, &query.sort, window, order)
    })?;
    require_covered(children.shown, children.matched, children.rows.len())?;
    if children
        .root
        .as_ref()
        .is_some_and(|root| root.campaign_key() != campaign_key)
    {
        return Err(SessionReadError::Answer(
            "campaign children result root has a mismatched campaign key",
        ));
    }
    Ok(ChildrenPage {
        next_cursor: children.has_more.then(|| query.next_cursor(&fingerprint, offset)),
        children,
    })
}

/// The Sessions before and after one, or `None` when the list does not have it.
pub fn session_neighbors(
    snapshot: &StoreSnapshot,
    query: &SessionQuery,
    row_id: &str,
    now: i64,
) -> Result<Option<SessionNeighbors>, SessionReadError> {
    read(snapshot, query.revision(), now, |revision, order| {
        session_read::session_neighbors(revision, row_id, &query.filter, &query.sort, order)
    })
    .map_err(SessionReadError::from)
}

/// What names one Session. The identity of a row changes while the Session goes on, so a link also names the Session as
/// its harness does.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct SessionReference<'a> {
    pub revision: &'a str,
    pub row_id: &'a str,
    pub source: Option<SessionSource<'a>>,
}

impl SessionReference<'_> {
    pub fn fingerprint(&self) -> String {
        match self.source {
            None => format!("session-lookup-v1:{}", fnv1a64(self.row_id)),
            Some(source) => {
                let names = json!([self.row_id, source.machine_id, source.harness, source.source_session_id]);
                format!("session-lookup-source-v1:{}", fnv1a64(&stringify(&names)))
            }
        }
    }

    fn names(&self, row: &SessionRow) -> bool {
        let sessions = row.members().get("campaignTotalCount").and_then(Value::as_f64);
        row.text("rowId") == Some(self.row_id)
            || self.source.is_some_and(|source| {
                // A row that stands for a campaign is no Session.
                sessions.is_none_or(|sessions| sessions <= 1.0)
                    && row.text("harness") == Some(source.harness)
                    && row.source_text("machineId") == Some(source.machine_id)
                    && row.source_text("sourceSessionId") == Some(source.source_session_id)
            })
    }
}

/// The row with that identity, or else the only one of that source.
pub fn session(
    snapshot: &StoreSnapshot,
    reference: SessionReference<'_>,
    now: i64,
) -> Result<Option<SessionRow>, SessionReadError> {
    let found = read(snapshot, reference.revision, now, |revision, order| {
        let found = session_read::session_by_id(revision, reference.row_id, order)?;
        match reference.source {
            Some(source) if found.is_none() => session_read::session_of_source(revision, source, order),
            _ => Ok(found),
        }
    })?;
    if found.as_ref().is_some_and(|row| !reference.names(row)) {
        return Err(SessionReadError::Answer(
            "session lookup result.row does not match the requested identity",
        ));
    }
    Ok(found)
}

fn read<T>(
    snapshot: &StoreSnapshot,
    revision: &str,
    now: i64,
    read: impl FnOnce(&ServedRevision<'_>, &TextOrder) -> Result<T, StoreFailure>,
) -> Result<T, StoreError> {
    ServedRevision::read(snapshot, Some(revision), now, |revision| {
        read(revision, &TextOrder::new()?)
    })
}

/// A page never holds more than what was counted. The Sessions of a campaign can: its automated reviews are shown, and
/// only the Sessions that pass the filter are counted as such. The TypeScript application gives no answer then.
fn require_covered(items: u64, sessions: u64, shown: usize) -> Result<(), SessionReadError> {
    let shown = shown as u64;
    if items < shown || sessions < shown {
        return Err(SessionReadError::Answer(
            "The counts of a list are smaller than the page it returned",
        ));
    }
    Ok(())
}
