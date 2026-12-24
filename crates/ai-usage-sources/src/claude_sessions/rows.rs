//! The rows of the Sessions.

use ai_usage_domain::instant::Instant;
use ai_usage_domain::text::cut;
use ai_usage_domain::usage_row::{
    Cost, DelegatedSession, Duration, OriginProvenance, RowSource, SessionOrigin, TitleSource, UsageRow, UsageRowInput,
};

use super::checkouts::{Checkouts, last_name};
use super::lineage::Kin;
use super::prompt_history::OldSession;
use super::transcript::Session;

const HARNESS: &str = "Claude Code";
const HARNESS_KEY: &str = "claude";
const MAX_ID_UNITS: usize = 8;

/// Who is paid for the work.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum Provider {
    Api,
    Subscription,
}

/// What a row is made of.
pub(super) struct Entry {
    pub(super) id: String,
    pub(super) parent: Option<String>,
    pub(super) work: Work,
}

pub(super) enum Work {
    Known(Box<Session>),
    /// The transcript is gone.
    Forgotten(OldSession),
}

impl Provider {
    const fn name(self) -> &'static str {
        match self {
            Self::Api => "Claude API",
            Self::Subscription => "Claude sub",
        }
    }
}

impl Entry {
    pub(super) fn kin(&self) -> Kin<'_> {
        let kin = Kin {
            id: &self.id,
            parent: self.parent.as_deref(),
            children: &[],
            children_beside: &[],
            is_incomplete: false,
        };
        match &self.work {
            Work::Known(session) => Kin {
                children: &session.children,
                children_beside: &session.children_beside,
                is_incomplete: session.is_lineage_incomplete,
                ..kin
            },
            Work::Forgotten(_) => kin,
        }
    }

    pub(super) fn row(self, provider: Provider, checkouts: &mut Checkouts, now: Instant) -> UsageRow {
        let Self { id, parent, work } = self;
        let source = RowSource {
            harness_key: HARNESS_KEY.to_owned(),
            parent_source_session_id: parent.map(Some),
            source_session_id: Some(id),
            ..RowSource::default()
        };
        let input = UsageRowInput {
            harness: HARNESS.to_owned(),
            provider: provider.name().to_owned(),
            ..UsageRowInput::default()
        };
        let input = match work {
            Work::Known(session) => known(*session, source, input, provider, checkouts),
            Work::Forgotten(session) => forgotten(session, source, input),
        };
        input.normalize(now)
    }
}

fn known(
    session: Session,
    source: RowSource,
    input: UsageRowInput,
    provider: Provider,
    checkouts: &mut Checkouts,
) -> UsageRowInput {
    let checkout = checkouts.of(&session.workplace);
    let vcs = checkout.versions(&session.workplace);
    let model = session.main_model().to_owned();
    let delegated = session.codex_threads.into_iter().map(|thread| DelegatedSession {
        harness: "codex".to_owned(),
        source_session_id: thread,
    });
    let delegated: Vec<DelegatedSession> = delegated.collect();
    UsageRowInput {
        name: session.name,
        title_source: Some(session.title_source),
        origin: Some(if session.is_agent {
            SessionOrigin::Subagent
        } else {
            SessionOrigin::Human
        }),
        project: checkout.project,
        date: Some(session.start),
        end_date: Some(session.end),
        duration: session
            .active_ms
            .map_or(Duration::Unknown, |ms| Duration::Measured(milliseconds(ms))),
        model,
        models: Some(session.segments.iter().map(|segment| segment.model.clone()).collect()),
        model_segments: session.segments,
        tokens: session.tokens.counts(),
        cost: match provider {
            Provider::Api => Cost::AtApiPrices,
            Provider::Subscription => Cost::Charged(Some(0.0)),
        },
        calls: session.calls as u64,
        turns: session.requests as u64,
        tools: session.tools as u64,
        subagent: Some(session.is_agent),
        partial: Some(session.is_partial),
        source: RowSource {
            launch_mode: session.launch_mode,
            delegated_sessions: (!delegated.is_empty()).then_some(delegated),
            source_path: Some(session.workplace.last_folder),
            vcs,
            ..source
        },
        ..input
    }
}

/// Only that the person asked for something is known, so the row says that its usage is not.
fn forgotten(session: OldSession, source: RowSource, input: UsageRowInput) -> UsageRowInput {
    let id = source.source_session_id.as_deref().unwrap_or_default();
    UsageRowInput {
        name: format!("claude {}", cut(id, MAX_ID_UNITS)),
        title_source: Some(TitleSource::Id),
        origin_provenance: Some(OriginProvenance::OriginDegraded),
        project: session.folder.as_deref().map(last_name).unwrap_or_default().to_owned(),
        date: Some(session.start),
        end_date: Some(session.end),
        model: "usage unavailable".to_owned(),
        cost: Cost::Charged(None),
        turns: session.requests,
        usage_unavailable: Some(true),
        source: RowSource {
            source_path: Some(session.folder),
            ..source
        },
        ..input
    }
}

#[expect(
    clippy::cast_precision_loss,
    reason = "between two dates there are less than 2^53 milliseconds"
)]
const fn milliseconds(ms: i64) -> f64 {
    ms as f64
}
