//! What the linked Sessions asked the operator: the questions that Codex recorded, and what Claude Desktop says of the
//! turns of its Sessions.

use std::collections::{HashMap, HashSet};

use ai_usage_domain::desktop_session::{Declaration, MAX_DECLARATIONS, MAX_DETAIL, MAX_ID, Superseded, TurnStatus};
use ai_usage_domain::instant::Instant;
use ai_usage_domain::text::is_blank;
use ai_usage_domain::work_observation::{
    MAX_ID_UNITS, MAX_QUESTION_UNITS, MAX_QUESTIONS, MAX_REQUESTS, WorkFormat, WorkObservation, WorkQuestion,
    WorkRequest, WorkTool,
};
use rusqlite::params;
use serde_json::Value;

use super::json_list;
use super::record::Record;
use super::threads::each;
use crate::schema::has_table;
use crate::{StoreError, StoreErrorReason, StoreFailure, StoreSnapshot};

/// The Sessions that are asked for at once.
pub const MAX_SESSIONS: usize = 500;

#[derive(Clone, Debug, Default)]
pub struct CodexWork {
    /// What each Session recorded, and when that was read.
    pub of_session: HashMap<String, (WorkObservation, Instant)>,
    /// The Sessions whose records were not all read at the last look.
    pub incomplete: HashSet<String>,
    /// The records that no version can read any more.
    pub skipped: u64,
}

pub fn codex_work(snapshot: &StoreSnapshot, machine_id: &str, sessions: &[&str]) -> Result<CodexWork, StoreError> {
    codex_work_in(snapshot, machine_id, sessions, &ai_usage_platform::time_zone::of_host())
}

pub fn codex_work_in(
    snapshot: &StoreSnapshot,
    machine_id: &str,
    sessions: &[&str],
    zone: &jiff::tz::TimeZone,
) -> Result<CodexWork, StoreError> {
    snapshot.read("queryCodexWorkObservations", |store| {
        if sessions.is_empty() {
            return Ok(CodexWork::default());
        }
        let is_id = |id: &&str| is_said(id, MAX_ID_UNITS);
        if sessions.len() > MAX_SESSIONS || !sessions.iter().all(is_id) || !is_id(&machine_id) {
            let message = "Invalid or over-bound Codex work identity filter";
            return Err(StoreFailure::stated(StoreErrorReason::InvalidInput, message));
        }
        if !has_table(store, "codex_work_observations")? {
            let message = "Codex request evidence requires the current store schema";
            return Err(StoreFailure::stated(StoreErrorReason::SchemaTooOld, message));
        }
        let wanted = json_list(sessions)?;
        let read = super::threads::each_in(
            store,
            "SELECT source_session_id, observed_at, observation_json FROM codex_work_observations
             WHERE machine_id = ? AND source_session_id IN (SELECT value FROM json_each(?))",
            params![machine_id, wanted],
            zone,
            |columns, zone| {
                let record = Record::of(columns, zone);
                let observed = || {
                    let observation = observation_of(record, &record.json("observation_json")?)?;
                    let observed_at = record.instant("observed_at")?;
                    let is_sound = record.get("source_session_id") == observation.source_session_id.as_str()
                        && observation.last_event_at <= observed_at;
                    is_sound.then_some((observation, observed_at))
                };
                Ok(observed())
            },
        )?;
        let mut work = CodexWork::default();
        for observed in read {
            match observed {
                Some(observed) => {
                    work.of_session.insert(observed.0.source_session_id.clone(), observed);
                }
                None => work.skipped += 1,
            }
        }
        let mut complete: HashSet<String> = HashSet::new();
        if has_table(store, "codex_work_collection_coverage")? {
            let mut statement = store.prepare(
                "SELECT member.source_session_id FROM codex_work_collection_coverage member
                 JOIN codex_work_collection_coverage collection ON collection.machine_id = member.machine_id
                   AND collection.source_session_id = '' AND collection.collection_id = member.collection_id
                   AND collection.complete = 1
                 WHERE member.machine_id = ? AND member.complete = 1
                   AND member.source_session_id IN (SELECT value FROM json_each(?))",
            )?;
            let rows = statement.query_map(params![machine_id, wanted], |row| row.get(0))?;
            complete = rows.collect::<Result<_, _>>()?;
        }
        work.incomplete = sessions
            .iter()
            .filter(|id| !(complete.contains(**id) && work.of_session.contains_key(**id)))
            .map(|id| (*id).to_owned())
            .collect();
        Ok(work)
    })
}

fn observation_of(record: Record<'_>, stored: &Value) -> Option<WorkObservation> {
    let fields = record.whole(
        stored,
        &[
            "format",
            "sourceSessionId",
            "originator",
            "source",
            "threadSource",
            "forkedFromId",
            "lastEventAt",
            "latestUserMessageAt",
            "requests",
            "omittedRequests",
            "rejectedRecords",
        ],
    )?;
    if fields.get("format") != "codex-work-v1" {
        return None;
    }
    let requests = fields.list("requests", MAX_REQUESTS)?.iter();
    let observation = WorkObservation {
        format: WorkFormat::CodexV1,
        source_session_id: said(fields, "sourceSessionId")?,
        originator: fields.maybe("originator", said)?,
        source: fields.maybe("source", said)?,
        thread_source: fields.maybe("threadSource", said)?,
        forked_from_id: fields.maybe("forkedFromId", said)?,
        last_event_at: fields.instant("lastEventAt")?,
        latest_user_message_at: fields.maybe("latestUserMessageAt", Record::instant)?,
        requests: requests
            .map(|request| request_of(fields, request))
            .collect::<Option<_>>()?,
        omitted_requests: fields.count("omittedRequests")?,
        rejected_records: fields.count("rejectedRecords")?,
    };
    let is_past = |at: Option<Instant>| at.is_none_or(|at| at <= observation.last_event_at);
    let calls: HashSet<&str> = observation
        .requests
        .iter()
        .map(|request| request.call_id.as_str())
        .collect();
    let is_consistent = is_past(observation.latest_user_message_at)
        && calls.len() == observation.requests.len()
        && observation.requests.iter().all(|request| {
            is_past(Some(request.asked_at))
                && is_past(request.acknowledged_at)
                && is_past(request.rejected_at)
                && request.questions.iter().all(|question| is_past(question.answered_at))
        });
    is_consistent.then_some(observation)
}

fn request_of(record: Record<'_>, stored: &Value) -> Option<WorkRequest> {
    let names = ["callId", "tool", "askedAt", "acknowledgedAt", "rejectedAt", "questions"];
    let fields = record.whole(stored, &names)?;
    let questions = fields.list("questions", MAX_QUESTIONS)?.iter().map(|question| {
        let question = fields.whole(question, &["id", "text", "textTruncated", "answeredAt"])?;
        Some(WorkQuestion {
            id: question.maybe("id", said)?,
            text: question
                .text("text", MAX_QUESTION_UNITS)
                .filter(|text| is_said(text, MAX_QUESTION_UNITS))?,
            text_truncated: question.flag("textTruncated")?,
            answered_at: question.maybe("answeredAt", Record::instant)?,
        })
    });
    let request = WorkRequest {
        call_id: said(fields, "callId")?,
        tool: match fields.get("tool").as_str()? {
            "request_user_input" => WorkTool::RequestUserInput,
            "request_user_input_async" => WorkTool::RequestUserInputAsync,
            _ => return None,
        },
        asked_at: fields.instant("askedAt")?,
        acknowledged_at: fields.maybe("acknowledgedAt", Record::instant)?,
        rejected_at: fields.maybe("rejectedAt", Record::instant)?,
        questions: questions.collect::<Option<_>>()?,
    };
    let is_later = |at: Option<Instant>| at.is_none_or(|at| at >= request.asked_at);
    let ids: Vec<&str> = request
        .questions
        .iter()
        .filter_map(|question| question.id.as_deref())
        .collect();
    let named = match request.tool {
        WorkTool::RequestUserInput => request.questions.len(),
        WorkTool::RequestUserInputAsync => 0,
    };
    let is_consistent = !request.questions.is_empty()
        && is_later(request.acknowledged_at)
        && is_later(request.rejected_at)
        && !(request.rejected_at.is_some() && request.acknowledged_at.is_some())
        && ids.len() == named
        && ids.iter().collect::<HashSet<_>>().len() == ids.len()
        && request.questions.iter().all(|question| {
            question.answered_at.is_none()
                || (question.id.is_some() && request.rejected_at.is_none() && is_later(question.answered_at))
        });
    is_consistent.then_some(request)
}

/// An identity of Codex.
fn said(record: Record<'_>, name: &str) -> Option<String> {
    record
        .text(name, MAX_ID_UNITS)
        .filter(|text| is_said(text, MAX_ID_UNITS))
}

fn is_said(text: &str, most: usize) -> bool {
    !text.chars().all(is_blank) && !ai_usage_domain::text::is_longer(text, most) && !text.chars().any(char::is_control)
}

/// What the Sessions of Claude Desktop said of their turns, the oldest one first in each, by the identity that Desktop
/// gives the Session. And how many of these no version can read any more.
pub fn declarations(
    snapshot: &StoreSnapshot,
    machine_id: &str,
    desktop_ids: &[&str],
) -> Result<(HashMap<String, Vec<Declaration>>, u64), StoreError> {
    history(
        snapshot,
        Some(machine_id),
        desktop_ids,
        &ai_usage_platform::time_zone::of_host(),
        |_, session| session,
    )
}

pub(super) fn history_sql(machine: Option<&str>) -> String {
    let on_machine = if machine.is_some() { "AND machine_id = ?2" } else { "" };
    format!(
        "SELECT * FROM claude_desktop_turn_declarations
             WHERE desktop_session_id IN (SELECT value FROM json_each(?1)) {on_machine}
             ORDER BY machine_id, desktop_session_id, declared_at, declaration_key LIMIT ?3"
    )
}

/// Without a machine filter the page budget still counts distinct Desktop ids.
pub(super) fn history<K: Eq + std::hash::Hash>(
    snapshot: &StoreSnapshot,
    machine_id: Option<&str>,
    desktop_ids: &[&str],
    zone: &jiff::tz::TimeZone,
    key: impl Fn(String, String) -> K,
) -> Result<(HashMap<K, Vec<Declaration>>, u64), StoreError> {
    snapshot.read("queryClaudeDesktopTurnDeclarations", |store| {
        let is_named = |id: &str| !id.chars().all(is_blank);
        if desktop_ids.len() > MAX_SESSIONS
            || !desktop_ids.iter().all(|id| is_named(id))
            || !machine_id.is_none_or(is_named)
        {
            let message = "Claude Desktop declaration query bounds are invalid";
            return Err(StoreFailure::stated(StoreErrorReason::InvalidInput, message));
        }
        let (mut of_session, mut skipped) = (HashMap::<_, Vec<_>>::new(), 0);
        if desktop_ids.is_empty() {
            return Ok((of_session, skipped));
        }
        if !has_table(store, "claude_desktop_turn_declarations")? {
            let message = "The usage store has not been upgraded for the declaration history yet; it is upgraded at \
                           the next engine start";
            return Err(StoreFailure::stated(StoreErrorReason::SchemaTooOld, message));
        }
        let read = super::threads::each_in(
            store,
            &history_sql(machine_id),
            params![
                json_list(desktop_ids)?,
                machine_id,
                desktop_ids.len() * MAX_DECLARATIONS
            ],
            zone,
            |columns, zone| Ok(declaration_of(Record::of(columns, zone))),
        )?;
        for declaration in read {
            match declaration {
                Some((machine, session, declaration)) => {
                    of_session.entry(key(machine, session)).or_default().push(declaration);
                }
                None => skipped += 1,
            }
        }
        Ok((of_session, skipped))
    })
}

fn declaration_of(record: Record<'_>) -> Option<(String, String, Declaration)> {
    let machine = record.named("machine_id", MAX_ID)?;
    let superseded_at = record.maybe("superseded_at", Record::instant)?;
    let superseded_by = record.maybe_text("superseded_by_key", MAX_ID)?;
    let declaration = Declaration {
        key: record.named("declaration_key", MAX_ID)?,
        status: TurnStatus::of(record.get("status_category").as_str()?)?,
        detail: record.text("status_detail", MAX_DETAIL)?,
        needs_action: record.maybe_text("needs_action", MAX_DETAIL)?,
        declared_at: record.instant("declared_at")?,
        first_observed_at: record.instant("first_observed_at")?,
        replied_at: record.maybe("replied_at", Record::instant)?,
        superseded: match (superseded_at, superseded_by) {
            (Some(at), Some(by)) => Some(Superseded { at, by }),
            (None, None) => None,
            (Some(_), None) | (None, Some(_)) => return None,
        },
    };
    Some((machine, record.named("desktop_session_id", MAX_ID)?, declaration))
}

/// The last look at the registry of Claude Desktop.
#[derive(Clone, Copy, Debug)]
pub struct Sweep {
    pub at: Instant,
    /// Whether it read every file of it.
    pub is_whole: bool,
}

pub fn desktop_sweep(snapshot: &StoreSnapshot, machine_id: &str) -> Result<Option<Sweep>, StoreError> {
    snapshot.read("queryClaudeDesktopCollectionState", |store| {
        let states = each(
            store,
            "SELECT * FROM claude_desktop_collection_state WHERE machine_id = ?",
            [machine_id],
            |columns, zone| {
                let record = Record::of(columns, zone);
                let sweep = || {
                    let (seen, parsed) = (record.count("files_seen")?, record.count("files_parsed")?);
                    let unread = record.count("unsupported")? + record.count("rejected")?;
                    Some(Sweep {
                        at: record.instant("collected_at")?,
                        is_whole: seen > 0 && parsed >= seen && unread == 0 && record.count("truncated") != Some(1),
                    })
                };
                Ok(sweep())
            },
        )?;
        Ok(states.into_iter().flatten().next())
    })
}
