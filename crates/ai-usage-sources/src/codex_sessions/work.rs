//! What a history file says of the progress of its Session, for the Work view.

use std::borrow::Cow;
use std::collections::HashSet;
use std::sync::LazyLock;

use ai_usage_domain::instant::Instant;
use ai_usage_domain::json_input;
use ai_usage_domain::json_output::stringify;
use ai_usage_domain::text::{cut, is_blank, is_longer, trimmed};
use ai_usage_domain::work_observation::{
    MAX_ID_UNITS, MAX_QUESTION_UNITS, MAX_QUESTIONS, MAX_REQUESTS, WorkFormat, WorkObservation, WorkQuestion,
    WorkRequest, WorkTool,
};
use regex::Regex;
use serde_json::Value;

use super::fields::{is, is_object, object};
use crate::pattern::pattern;

/// Follows the requests of a Session while its records are read.
#[derive(Default)]
pub(super) struct WorkObserver {
    observation: Option<WorkObservation>,
}

impl WorkObserver {
    pub(super) fn finish(self) -> Option<WorkObservation> {
        self.observation
    }

    /// Whether a record is the outcome of a request, from its beginning.
    pub(super) fn awaits(&self, beginning: &str) -> bool {
        static OUTCOME: LazyLock<Regex> =
            LazyLock::new(|| pattern(r#""type"\s*:\s*"(?:function_call_output|custom_tool_call_output)""#));
        static CALL: LazyLock<Regex> = LazyLock::new(|| pattern(r#""call_id"\s*:\s*"([^"\\]+)""#));
        let Some(observation) = &self.observation else {
            return false;
        };
        !observation.requests.is_empty()
            && OUTCOME.is_match(beginning)
            && CALL
                .captures(beginning)
                .and_then(|found| found.get(1))
                .is_some_and(|call| request_of(observation, call.as_str()).is_some())
    }

    /// Counts a request or an outcome that has no date, and is lost.
    pub(super) fn visit_undated(&mut self, event: &Value, is_owned: bool) {
        let Some(observation) = self.observation.as_mut().filter(|_| is_owned) else {
            return;
        };
        let Some(payload) = object(event, "payload").filter(|_| is(event, "type", "response_item")) else {
            return;
        };
        let is_request = is_call(payload) && tool_of(payload).is_some();
        let is_awaited = || {
            let call = payload.get("call_id").and_then(Value::as_str);
            call.is_some_and(|call| request_of(observation, call).is_some())
        };
        if is_request || (is_outcome(payload) && is_awaited()) {
            observation.rejected_records += 1;
        }
    }

    pub(super) fn visit(&mut self, event: &Value, payload: &Value, at: Instant, is_owned: bool) {
        if self.observation.is_none() && is(event, "type", "session_meta") {
            self.observation = begun(payload, at);
        }
        let Some(observation) = self.observation.as_mut().filter(|_| is_owned) else {
            return;
        };
        observation.last_event_at = observation.last_event_at.max(at);
        let is_item = is(event, "type", "response_item");
        let is_message = (is_item && is(payload, "type", "message") && is(payload, "role", "user"))
            || (is(event, "type", "event_msg") && is(payload, "type", "user_message"));
        if is_message {
            observation.latest_user_message_at = observation.latest_user_message_at.max(Some(at));
        }
        if !is_item {
            return;
        }
        if let Some(tool) = tool_of(payload).filter(|_| is_call(payload)) {
            observe_request(observation, tool, payload, at);
        } else if is_outcome(payload) {
            observe_outcome(observation, payload, at);
        }
    }
}

fn begun(meta: &Value, at: Instant) -> Option<WorkObservation> {
    let source = match meta.get("source") {
        Some(source) if is_object(source) => description(Some(&Value::String(stringify(source)))),
        source => description(source),
    };
    Some(WorkObservation {
        format: WorkFormat::CodexV1,
        source_session_id: identifier(meta.get("id"))?.to_owned(),
        originator: description(meta.get("originator")),
        source,
        thread_source: description(meta.get("thread_source")),
        forked_from_id: ["forked_from_id", "forked_from", "forked_from_thread_id"]
            .into_iter()
            .find_map(|name| identifier(meta.get(name)))
            .map(str::to_owned),
        last_event_at: at,
        latest_user_message_at: None,
        requests: Vec::new(),
        omitted_requests: 0,
        rejected_records: 0,
    })
}

fn observe_request(observation: &mut WorkObservation, tool: WorkTool, payload: &Value, at: Instant) {
    let present = |name| payload.get(name).filter(|value| !value.is_null());
    let arguments = present("arguments").or_else(|| payload.get("input")).and_then(decoded);
    let questions = arguments.and_then(|arguments| questions_of(&arguments, tool));
    let (Some(call_id), Some(questions)) = (identifier(payload.get("call_id")), questions) else {
        observation.rejected_records += 1;
        return;
    };
    if request_of(observation, call_id).is_some() {
        return;
    }
    observation.requests.push(WorkRequest {
        call_id: call_id.to_owned(),
        tool,
        asked_at: at,
        acknowledged_at: None,
        rejected_at: None,
        questions,
    });
    if observation.requests.len() > MAX_REQUESTS {
        observation.requests.remove(0);
        observation.omitted_requests += 1;
    }
}

fn observe_outcome(observation: &mut WorkObservation, payload: &Value, at: Instant) {
    static UNAVAILABLE: LazyLock<Regex> = LazyLock::new(|| {
        pattern(
            r"^(?:Error:\s*)?request_user_input(?:_async)? is (?:unavailable|not available) in [^\n\r\u{2028}\u{2029}]+ mode\.?$",
        )
    });
    let call = payload.get("call_id").and_then(Value::as_str);
    let request = observation
        .requests
        .iter_mut()
        .find(|request| Some(request.call_id.as_str()) == call);
    let Some(request) = request.filter(|request| at >= request.asked_at) else {
        return;
    };
    let output = payload.get("output").and_then(decoded);
    let output = output.as_deref().unwrap_or(&Value::Null);
    // Only the synchronous tool tells which question is answered. That a request was taken, that the person writes
    // later or that the task ends says nothing of the answers.
    let answers = object(output, "answers").filter(|_| request.tool == WorkTool::RequestUserInput);
    if let Some(answers) = answers {
        for question in &mut request.questions {
            let answer = question.id.as_ref().and_then(|id| answers.get(id));
            let texts = answer
                .and_then(|answer| answer.get("answers"))
                .and_then(Value::as_array);
            let is_answered = texts.is_some_and(|texts| !texts.is_empty() && texts.iter().all(has_text));
            if is_answered {
                question.answered_at = Some(at);
            }
        }
        if request.questions.iter().any(|question| question.answered_at.is_some()) {
            request.acknowledged_at = request.acknowledged_at.or(Some(at));
            request.rejected_at = None;
        }
    } else if output.get("accepted") == Some(&Value::Bool(true)) {
        request.acknowledged_at = request.acknowledged_at.or(Some(at));
        request.rejected_at = None;
    } else if request.acknowledged_at.is_none() {
        let is_refused = is_object(output) && output.get("error").is_some_and(has_text);
        let written = payload.get("output").and_then(Value::as_str).unwrap_or_default();
        if is_refused || UNAVAILABLE.is_match(trimmed(written)) {
            request.rejected_at = Some(at);
        }
    }
}

fn request_of<'a>(observation: &'a WorkObservation, call: &str) -> Option<&'a WorkRequest> {
    observation.requests.iter().find(|request| request.call_id == call)
}

fn is_call(payload: &Value) -> bool {
    is(payload, "type", "function_call") || is(payload, "type", "custom_tool_call")
}

fn is_outcome(payload: &Value) -> bool {
    is(payload, "type", "function_call_output") || is(payload, "type", "custom_tool_call_output")
}

fn tool_of(payload: &Value) -> Option<WorkTool> {
    match payload.get("name")?.as_str()? {
        "request_user_input" | "functions.request_user_input" => Some(WorkTool::RequestUserInput),
        "request_user_input_async" | "functions.request_user_input_async" => Some(WorkTool::RequestUserInputAsync),
        _ => None,
    }
}

/// All of the questions, or nothing: what cannot be read may be the one that waits.
fn questions_of(arguments: &Value, tool: WorkTool) -> Option<Vec<WorkQuestion>> {
    let asked = arguments.get("questions")?.as_array()?;
    if !(1..=MAX_QUESTIONS).contains(&asked.len()) {
        return None;
    }
    let mut ids = HashSet::new();
    asked
        .iter()
        .map(|question| {
            let (id, words) = match tool {
                WorkTool::RequestUserInput => (Some(identifier(question.get("id"))?), "question"),
                WorkTool::RequestUserInputAsync => (None, "title"),
            };
            let is_new = id.is_none_or(|id| ids.insert(id));
            let is_secret = question.get("isSecret") == Some(&Value::Bool(true));
            let text = if is_secret {
                "Private question (text not collected)".to_owned()
            } else {
                on_one_line(question.get(words)?.as_str()?)?
            };
            is_new.then(|| WorkQuestion {
                id: id.map(str::to_owned),
                text: cut(&text, MAX_QUESTION_UNITS).into_owned(),
                text_truncated: is_longer(&text, MAX_QUESTION_UNITS),
                answered_at: None,
            })
        })
        .collect()
}

/// A value, or the one that its text holds.
fn decoded(value: &Value) -> Option<Cow<'_, Value>> {
    match value.as_str() {
        Some(text) => json_input::from_str(text).ok().map(Cow::Owned),
        None => Some(Cow::Borrowed(value)),
    }
}

fn identifier(value: Option<&Value>) -> Option<&str> {
    let id = value?.as_str()?;
    let is_identifier = !id.is_empty() && !is_longer(id, MAX_ID_UNITS) && !id.contains(is_gap);
    is_identifier.then_some(id)
}

fn description(value: Option<&Value>) -> Option<String> {
    on_one_line(value?.as_str()?).filter(|text| !is_longer(text, MAX_ID_UNITS))
}

fn has_text(value: &Value) -> bool {
    value.as_str().is_some_and(|text| !trimmed(text).is_empty())
}

fn on_one_line(text: &str) -> Option<String> {
    let words: Vec<&str> = text.split(is_gap).filter(|word| !word.is_empty()).collect();
    (!words.is_empty()).then(|| words.join(" "))
}

fn is_gap(character: char) -> bool {
    is_blank(character) || character.is_control()
}
