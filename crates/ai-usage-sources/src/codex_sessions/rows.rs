//! From what was read of a Session to its row.

use ai_usage_domain::instant::Instant;
use ai_usage_domain::pricing::rates_for;
use ai_usage_domain::usage_row::{
    Cost, Duration, LaunchMode, ModelSegment, OriginProvenance, RowSource, SessionOrigin, TitleSource, TokenCounts,
    UNSEGMENTED_MODELS, UsageRow, UsageRowInput,
};

use super::lineage::{Owner, Sessions};
use super::session::{CodexSession, SubagentKind, Tokens};

/// A Session and what the other ones say of it.
pub(super) struct Entry {
    session: CodexSession,
    /// The Session that it comes from counts its work.
    is_counted_by_root: bool,
    /// Its own plan pays for it, or the one of the Session that started it.
    is_subscription: bool,
    has_children: bool,
}

/// What an [`Entry`] is made of, before the Session is taken from its file.
pub(super) struct Place {
    pub(super) index: usize,
    owner: Owner,
    tokens: Tokens,
    is_subscription: bool,
}

impl Place {
    /// `None` when nobody can say yet whose the work is.
    pub(super) fn new(
        index: usize,
        session: &CodexSession,
        sessions: &Sessions<'_>,
        is_unread: &impl Fn(&str) -> bool,
    ) -> Option<Self> {
        let (owner, tokens) = sessions.owner(session, is_unread);
        let parent = session.parent.as_deref().and_then(|parent| sessions.get(parent));
        (owner != Owner::Unknown).then(|| Self {
            index,
            owner,
            tokens,
            is_subscription: session.is_subscription || parent.is_some_and(|parent| parent.is_subscription),
        })
    }

    pub(super) fn entry(self, mut session: CodexSession, has_children: bool) -> Entry {
        session.tokens = self.tokens;
        Entry {
            session,
            is_counted_by_root: self.owner == Owner::Root,
            is_subscription: self.is_subscription,
            has_children,
        }
    }
}

impl Entry {
    pub(super) fn row(self, now: Instant) -> UsageRow {
        let Self {
            session,
            is_counted_by_root,
            is_subscription,
            has_children,
        } = self;
        let origin = match session.subagent {
            Some(SubagentKind::Worker) => Some(SessionOrigin::Subagent),
            Some(SubagentKind::Guardian | SubagentKind::Review) => Some(SessionOrigin::Classifier),
            None if session.thread_source.as_deref() == Some("user") => Some(SessionOrigin::Human),
            None => None,
        };
        let is_subagent = origin == Some(SessionOrigin::Subagent);
        let title_source = match (&session.agent_name, &session.title) {
            (Some(_), _) if is_subagent => TitleSource::AgentRole,
            (_, Some(_)) => TitleSource::FirstPrompt,
            (_, None) => TitleSource::Id,
        };
        let (model_segments, tokens) = if is_counted_by_root {
            (Vec::new(), TokenCounts::default())
        } else {
            (segments(&session, now), session.tokens.counts())
        };
        let input = UsageRowInput {
            harness: "Codex".to_owned(),
            provider: if is_subscription { "Codex sub" } else { "Codex API" }.to_owned(),
            title_source: Some(title_source),
            origin,
            origin_provenance: origin.is_none().then_some(OriginProvenance::OriginAbsent),
            project: session
                .directory
                .as_deref()
                .map(last_name)
                .unwrap_or_default()
                .to_owned(),
            date: session.start,
            end_date: session.end,
            duration: Duration::Measured(milliseconds(session.active_ms)),
            models: Some(session.models),
            model_segments,
            tokens,
            cost: if is_subscription {
                Cost::Charged(Some(0.0))
            } else {
                Cost::AtApiPrices
            },
            // Only for a Session whose work another one counts. The segments say it otherwise.
            cost_approx: Some(0.0),
            cost_known: Some(true),
            calls: 1,
            turns: session.turns,
            tools: session.tools,
            subagent: Some(is_subagent || has_children),
            partial: Some(session.is_partial),
            usage_unavailable: Some(is_counted_by_root || !session.has_usage),
            source: RowSource {
                harness_key: "codex".to_owned(),
                launch_mode: session.launched_from.map(|program| match program.as_str() {
                    "exec" => LaunchMode::Exec,
                    _ => LaunchMode::Interactive,
                }),
                parent_source_session_id: session.parent.map(Some),
                // A Session that judges another one is no part of its work, and belongs to it all the same.
                root_source_session_id: (origin == Some(SessionOrigin::Classifier))
                    .then_some(session.reviewed)
                    .flatten()
                    .map(Some),
                source_path: Some(session.directory),
                vcs: session.vcs,
                source_session_id: session.id.clone(),
                ..RowSource::default()
            },
            name: session
                .agent_name
                .or(session.title)
                .or_else(|| session.id.map(|id| format!("codex {id}")))
                .unwrap_or_else(|| "codex".to_owned()),
            model: session.model,
            ..UsageRowInput::default()
        };
        input.normalize(now)
    }
}

#[expect(
    clippy::cast_precision_loss,
    reason = "between two dates there are less than 2^53 milliseconds"
)]
const fn milliseconds(ms: i64) -> f64 {
    ms as f64
}

/// The last name of a path, or the path when it has none.
fn last_name(path: &str) -> &str {
    let named = path.trim_end_matches('/');
    let name = named.rsplit('/').next().filter(|name| !name.is_empty());
    name.unwrap_or(path)
}

/// The work of each model, at the prices of its time.
fn segments(session: &CodexSession, now: Instant) -> Vec<ModelSegment> {
    if !session.phases.is_empty() && session.phase_tokens() == session.tokens {
        let mut segments: Vec<ModelSegment> = Vec::new();
        for phase in &session.phases {
            let work = segment(&phase.model, phase.tokens, phase.end);
            match segments.iter_mut().find(|segment| segment.model == phase.model) {
                Some(segment) => segment.add(&work),
                None => segments.push(work),
            }
        }
        return segments;
    }
    // Something was used that no phase tells. Which model did it is known when there was only one.
    let model = if session.phases.is_empty() {
        &session.model
    } else {
        let phases = session.phases.iter().map(|phase| &phase.model);
        let mut models = session.models.iter().chain(phases);
        let first = models.next().unwrap_or(&session.model);
        if models.all(|other| other == first) {
            first
        } else {
            UNSEGMENTED_MODELS
        }
    };
    vec![segment(model, session.tokens, session.end.unwrap_or(now))]
}

fn segment(model: &str, tokens: Tokens, at: Instant) -> ModelSegment {
    let rates = rates_for(model, at);
    let counts = tokens.counts();
    ModelSegment {
        cost_approx: rates.map_or(0.0, |rates| rates.cost(&counts)),
        cost_known: rates.is_some() || tokens.total() == 0,
        tok_cr: counts.cache_read,
        tok_cw: counts.cache_write,
        tok_in: counts.input,
        tok_out: counts.output,
        ..ModelSegment::empty(model.to_owned())
    }
}
