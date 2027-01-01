//! What the Sessions of a task asked the operator, by the records of their harness and by nothing else. That a tool took a
//! question, or that the operator wrote something later, is no answer.

use std::collections::{HashMap, HashSet};

use ai_usage_domain::desktop_session::{Declaration, MAX_DECLARATIONS, TurnStatus};
use ai_usage_domain::instant::Instant;
use ai_usage_domain::json_output;
use ai_usage_domain::text::{cut, trimmed};
use ai_usage_domain::work_observation::{WorkObservation, WorkQuestion, WorkRequest, WorkTool};
use ai_usage_domain::work_reading::{RequestEvidence, RequestState};
use ai_usage_store::text_order::TextOrder;
use ai_usage_store::work::requests::{self, CodexWork, Sweep};
use ai_usage_store::work::sessions::{Evidence, LinkedSession};
use ai_usage_store::{StoreError, StoreSnapshot};

use super::{MAX_TEXT, STALE_AFTER_MS};

/// The requests of a task that are shown.
const MAX_REQUESTS: usize = 64;
/// The Sessions that are asked for at once.
const BATCH: usize = 100;

#[derive(Clone, Debug)]
pub struct Request {
    pub key: String,
    /// The key of the Session that asks.
    pub session_key: String,
    pub machine_id: String,
    pub harness: String,
    pub session_id: String,
    pub call_id: Option<String>,
    pub question_id: Option<String>,
    pub asked_at: Instant,
    pub answered_at: Option<Instant>,
    pub observed_at: Instant,
    pub text: String,
    pub state: RequestState,
    /// Why it is in this state, as a sentence.
    pub detail: &'static str,
    pub evidence: RequestEvidence,
}

impl Request {
    /// Whether it may still wait for an answer.
    pub const fn is_pending(&self) -> bool {
        matches!(self.state, RequestState::Open | RequestState::Uncertain)
    }
}

/// What one Session asked.
#[derive(Clone, Debug)]
pub(super) struct Asked {
    /// When its records were read. `None` when none were.
    observed_at: Option<Instant>,
    /// Whether it may have asked more than is known.
    is_partial: bool,
    requests: Vec<Request>,
}

impl Asked {
    const NOTHING_READ: Self = Self {
        observed_at: None,
        is_partial: true,
        requests: Vec::new(),
    };
}

/// What each Session of these tasks asked, by its key.
pub(super) fn read<'page>(
    snapshot: &StoreSnapshot,
    evidence: impl Iterator<Item = &'page Evidence>,
) -> Result<HashMap<String, Asked>, StoreError> {
    let mut asked = HashMap::new();
    /// The Sessions of one machine and one harness, with their keys.
    type Group<'page> = ((&'page str, &'page str), Vec<(String, &'page LinkedSession)>);
    let mut groups: Vec<Group<'_>> = Vec::new();
    for session in evidence.flat_map(|evidence| &evidence.sessions) {
        let key = session.key();
        if asked.insert(key.clone(), Asked::NOTHING_READ).is_some() {
            continue;
        }
        let of = (session.machine_id.as_str(), session.harness.as_str());
        match groups.iter_mut().find(|(group, _)| *group == of) {
            Some((_, sessions)) => sessions.push((key, session)),
            None => groups.push((of, vec![(key, session)])),
        }
    }
    for ((machine_id, harness), sessions) in groups {
        match harness {
            "codex" => {
                for batch in sessions.chunks(BATCH) {
                    let ids: Vec<&str> = batch.iter().map(|(_, session)| session.id.as_str()).collect();
                    let work = requests::codex_work(snapshot, machine_id, &ids)?;
                    asked.extend(
                        batch
                            .iter()
                            .map(|(key, session)| (key.clone(), of_codex(key, session, &work))),
                    );
                }
            }
            "claude" => {
                let sweep = requests::desktop_sweep(snapshot, machine_id)?;
                for batch in sessions.chunks(BATCH) {
                    let desktops = batch.iter().filter_map(|(_, session)| session.desktop.as_ref());
                    let ids: Vec<&str> = desktops.map(|desktop| desktop.id.as_str()).collect();
                    let (declared, skipped) = requests::declarations(snapshot, machine_id, &ids)?;
                    asked.extend(batch.iter().map(|(key, session)| {
                        let declared = session.desktop.as_ref().and_then(|desktop| declared.get(&desktop.id));
                        let declared = declared.map(Vec::as_slice).unwrap_or_default();
                        (key.clone(), of_claude(key, session, declared, skipped > 0, sweep))
                    }));
                }
            }
            // Nothing that the other harnesses record tells a question.
            _ => {}
        }
    }
    Ok(asked)
}

/// The same when the records were read at `read_at` and hold no question.
pub(super) fn none<'page>(evidence: impl Iterator<Item = &'page Evidence>, read_at: Instant) -> HashMap<String, Asked> {
    let asked_by = |session: &LinkedSession| match session.harness.as_str() {
        "codex" => Asked {
            observed_at: Some(read_at),
            is_partial: false,
            requests: Vec::new(),
        },
        // Those of Claude need the registry of Desktop, which none of these Sessions is in.
        _ => Asked::NOTHING_READ,
    };
    let sessions = evidence.flat_map(|evidence| &evidence.sessions);
    sessions.map(|session| (session.key(), asked_by(session))).collect()
}

fn of_codex(key: &str, session: &LinkedSession, work: &CodexWork) -> Asked {
    let Some((observation, observed_at)) = work.of_session.get(&session.id) else {
        return Asked::NOTHING_READ;
    };
    let is_cut = |observation: &WorkObservation| {
        let questions = observation.requests.iter().flat_map(|request| &request.questions);
        observation.omitted_requests > 0
            || observation.rejected_records > 0
            || questions.into_iter().any(|question| question.text_truncated)
    };
    let of_question = |request: &WorkRequest, at: usize, question: &WorkQuestion| {
        let (state, detail) = standing_of_codex(request, question);
        let question_name = question.id.as_ref().map_or_else(
            || serde_json::Value::from(at),
            |id| serde_json::Value::from(id.as_str()),
        );
        Request {
            key: json_output::to_string(&(key, &request.call_id, question_name)).unwrap_or_default(),
            session_key: key.to_owned(),
            machine_id: session.machine_id.clone(),
            harness: session.harness.clone(),
            session_id: session.id.clone(),
            call_id: Some(request.call_id.clone()),
            question_id: question.id.clone(),
            asked_at: request.asked_at,
            answered_at: question.answered_at,
            observed_at: *observed_at,
            text: question.text.clone(),
            state,
            detail,
            evidence: match request.tool {
                WorkTool::RequestUserInput => RequestEvidence::CodexUserInput,
                WorkTool::RequestUserInputAsync => RequestEvidence::CodexUserInputAsync,
            },
        }
    };
    let questions = observation.requests.iter().flat_map(|request| {
        let questions = request.questions.iter().enumerate();
        questions.map(move |(at, question)| of_question(request, at, question))
    });
    Asked {
        observed_at: Some(*observed_at),
        is_partial: work.skipped > 0
            || work.incomplete.contains(&session.id)
            || session
                .ended_at
                .is_some_and(|ended_at| observation.last_event_at < ended_at)
            || is_cut(observation),
        requests: questions.collect(),
    }
}

fn standing_of_codex(request: &WorkRequest, question: &WorkQuestion) -> (RequestState, &'static str) {
    if request.rejected_at.is_some() {
        return (
            RequestState::Withdrawn,
            "The native tool rejected this request; presentation is not established.",
        );
    }
    if question.answered_at.is_some() {
        return (
            RequestState::Answered,
            "The native answer identifies this call and question.",
        );
    }
    let detail = if request.acknowledged_at.is_none() {
        "Invocation observed; presentation is not confirmed. No attributable answer is recorded."
    } else {
        "The tool accepted this request. No attributable answer is recorded."
    };
    (RequestState::Open, detail)
}

fn of_claude(
    key: &str,
    session: &LinkedSession,
    declared: &[Declaration],
    is_cut: bool,
    sweep: Option<Sweep>,
) -> Asked {
    let Some(desktop) = &session.desktop else {
        return Asked::NOTHING_READ;
    };
    // What Desktop says is of the last Session that it started, and not of one before it.
    if desktop.cli_session_id != session.id {
        return Asked {
            observed_at: Some(desktop.observed_at),
            ..Asked::NOTHING_READ
        };
    }
    let is_swept = sweep.is_some_and(|sweep| sweep.is_whole && desktop.observed_at >= sweep.at);
    let requests = declared.iter().filter_map(|declaration| {
        let question = action_of(declaration)?;
        let (state, detail) = standing_of_claude(desktop.is_archived, declaration);
        Some(Request {
            key: json_output::to_string(&(key, &desktop.id, &declaration.key)).unwrap_or_default(),
            session_key: key.to_owned(),
            machine_id: session.machine_id.clone(),
            harness: session.harness.clone(),
            session_id: session.id.clone(),
            call_id: None,
            question_id: None,
            asked_at: declaration.declared_at,
            answered_at: None,
            observed_at: desktop.observed_at,
            text: cut(question, MAX_TEXT).into_owned(),
            state,
            detail,
            evidence: RequestEvidence::DesktopDeclaration,
        })
    });
    Asked {
        observed_at: Some(desktop.observed_at),
        is_partial: is_cut
            || !is_swept
            || desktop.is_archived
            || !desktop.is_supported
            || declared.is_empty()
            || declared.len() >= MAX_DECLARATIONS
            || session
                .ended_at
                .is_some_and(|ended_at| desktop.last_activity_at < ended_at),
        requests: requests.collect(),
    }
}

/// What the operator is asked to do. A turn that is ready for a review and asks nothing is a report.
fn action_of(declaration: &Declaration) -> Option<&str> {
    let asks = match declaration.status {
        TurnStatus::Blocked | TurnStatus::ReviewReady => true,
        TurnStatus::Completed => false,
    };
    declaration
        .needs_action
        .as_deref()
        .filter(|action| asks && !trimmed(action).is_empty())
}

fn standing_of_claude(is_archived: bool, declaration: &Declaration) -> (RequestState, &'static str) {
    if is_archived {
        return (
            RequestState::Withdrawn,
            "The session was archived natively; no answer is established.",
        );
    }
    if declaration.superseded.is_some() {
        return (
            RequestState::Uncertain,
            "A later declaration replaced this request; no attributable answer is recorded.",
        );
    }
    let detail = if declaration.replied_at.is_none() {
        "The session declared a request. No attributable answer is recorded."
    } else {
        "A later user message is recorded; it does not identify an answer to this request."
    };
    (RequestState::Open, detail)
}

/// What the Sessions of one task asked, and whether that is everything. `is_cut` when some of its Sessions are left out.
pub(super) fn of_task(
    evidence: &Evidence,
    asked: &HashMap<String, Asked>,
    is_cut: bool,
    now: Instant,
    order: &TextOrder,
) -> (Vec<Request>, bool) {
    let (mut requests, mut known) = (Vec::new(), HashSet::new());
    let mut is_whole = !evidence.is_truncated && !is_cut;
    for session in &evidence.sessions {
        let Some(asked) = asked.get(&session.key()) else {
            is_whole = false;
            continue;
        };
        let is_recent = |at: Instant| now.ms() - at.ms() <= STALE_AFTER_MS;
        is_whole &= !asked.is_partial && asked.observed_at.is_some_and(is_recent);
        let new = asked
            .requests
            .iter()
            .filter(|request| known.insert(request.key.clone()));
        requests.extend(new.cloned());
    }
    requests.sort_by(|left, right| {
        right
            .is_pending()
            .cmp(&left.is_pending())
            .then(right.asked_at.cmp(&left.asked_at))
            .then_with(|| order.compare(&left.key, &right.key))
    });
    is_whole &= requests.len() <= MAX_REQUESTS;
    requests.truncate(MAX_REQUESTS);
    (requests, is_whole)
}
