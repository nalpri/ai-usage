//! Claude reports a total in its last result. Codex reports a delta per completed turn.

use ai_usage_domain::{
    json_input::from_str,
    text::{cut, single_spaced, trimmed},
};
use regex::Regex;
use serde_json::Value;
use std::sync::LazyLock;

use super::super::printable;
use super::{
    Event, Events, Kind, Limits, Outcome, ResultKind, Termination, Usage, claude,
    codex::Files,
    common::{End, Lines, Stop},
};
use crate::pattern::pattern;

pub(super) const MAX_BYTES: usize = 32 * 1024;

pub(super) fn bound(text: &str) -> &str {
    if text.len() <= MAX_BYTES {
        return text;
    }
    let prefix = text.get(..text.floor_char_boundary(MAX_BYTES)).unwrap_or_default();
    prefix.strip_prefix('\u{feff}').unwrap_or(prefix)
}

fn usage(value: &Value, cached: &str) -> Option<Usage> {
    let cached_input_tokens = claude::count(&value[cached]);
    let input_tokens = claude::count(&value["input_tokens"]);
    let output_tokens = claude::count(&value["output_tokens"]);
    (cached_input_tokens.is_some() || input_tokens.is_some() || output_tokens.is_some()).then_some(Usage {
        cached_input_tokens,
        input_tokens,
        output_tokens,
        source: "harness-reported",
    })
}

fn add(total: &mut Option<u64>, next: Option<u64>) {
    if let Some(n) = next {
        *total = Some(total.unwrap_or_default().saturating_add(n));
    }
}

fn label(value: &Value, limit: usize) -> Option<String> {
    value
        .as_str()
        .map(trimmed)
        .filter(|s| printable(s, limit))
        .map(str::to_owned)
}

#[derive(Default)]
struct Codex {
    session: Option<String>,
    turns: Option<u64>,
    usage: Option<Usage>,
    text: Option<String>,
    failure: Option<(&'static str, Option<String>)>,
}

impl Codex {
    fn accept(&mut self, message: &Value) -> Option<String> {
        match message["type"].as_str() {
            Some("thread.started") if self.session.is_none() => {
                self.session = label(&message["thread_id"], 512);
                return self.session.clone();
            }
            Some("turn.completed") => {
                add(&mut self.turns, Some(1));
                if let Some(next) = usage(&message["usage"], "cached_input_tokens") {
                    if let Some(total) = &mut self.usage {
                        add(&mut total.cached_input_tokens, next.cached_input_tokens);
                        add(&mut total.input_tokens, next.input_tokens);
                        add(&mut total.output_tokens, next.output_tokens);
                    } else {
                        self.usage = Some(next);
                    }
                }
            }
            Some("item.completed") if message["item"]["type"] == "agent_message" => {
                if let Some(text) = message["item"]["text"].as_str() {
                    self.text = Some(text.to_owned());
                }
            }
            Some("turn.failed" | "error") if self.failure.is_none() => {
                let failed = message["type"] == "turn.failed";
                let error = &message["error"];
                let source = if failed && (error.is_object() || error.is_array()) {
                    error
                } else {
                    message
                };
                let name = if failed { "codex turn.failed" } else { "codex error" };
                self.failure = Some((name, source["message"].as_str().map(str::to_owned)));
            }
            _ => {}
        }
        None
    }

    fn reason(&self, code: Option<i32>, prompt: &str) -> Option<String> {
        if let Some((name, detail)) = &self.failure {
            let detail = detail.as_deref().map(clean).unwrap_or_default();
            if detail.is_empty() || echoes(&detail, prompt, self.text.as_deref()) {
                return Some((*name).into());
            }
            return Some(format!("{name}: {}", cut(&detail, 200)));
        }
        let exit = code.map_or_else(|| "null".into(), |n| n.to_string());
        if self.text.is_none() {
            Some(format!("exit {exit} without a final message"))
        } else {
            (code != Some(0)).then(|| format!("exit {exit}"))
        }
    }
}

fn clean(detail: &str) -> String {
    static SECRETS: LazyLock<[Regex; 3]> = LazyLock::new(|| {
        [
            pattern(r"(?-u:\b)(?:sk|rk|pk)-[A-Za-z0-9_-]{8,}"),
            pattern(r"(?i:Bearer)\s+[A-Za-z0-9._~+/=-]+"),
            pattern(r"eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}(?:\.[A-Za-z0-9_-]+)?"),
        ]
    });
    let mut text = detail.replace(char::is_control, " ");
    for shape in SECRETS.iter() {
        text = shape.replace_all(&text, "[redacted]").into_owned();
    }
    single_spaced(&text)
}

// Check before shortening the diagnostic. A long echo could otherwise leave a private prefix.
fn echoes(detail: &str, prompt: &str, answer: Option<&str>) -> bool {
    [Some(prompt), answer].into_iter().flatten().any(|private| {
        let private = clean(private);
        !private.is_empty() && (detail.contains(&private) || private.contains(detail))
    })
}

enum Client {
    Claude(claude::Messages, Option<String>),
    Codex(Codex, Files),
}

pub(super) struct Stream<'a, E> {
    events: &'a E,
    client: Client,
}

impl<E: Events> Lines for Stream<'_, E> {
    async fn line(&mut self, text: &str) {
        let Ok(message) = from_str::<Value>(trimmed(text)) else {
            return;
        };
        let (native_session_id, resolved_model) = match &mut self.client {
            Client::Claude(messages, model) => {
                let reported = label(&message["model"], 256);
                let Some(id) = messages.accept(message) else { return };
                *model = reported;
                (id, model.clone())
            }
            Client::Codex(state, _) => {
                let Some(id) = state.accept(&message) else { return };
                (id, None)
            }
        };
        let _saved = self
            .events
            .record(Event::Init {
                native_session_id,
                resolved_model,
            })
            .await;
    }
}

impl<'a, E> Stream<'a, E> {
    pub(super) fn new(events: &'a E, files: Option<Files>) -> Self {
        let client = match files {
            Some(files) => Client::Codex(Codex::default(), files),
            None => Client::Claude(claude::Messages::default(), None),
        };
        Self { events, client }
    }

    pub(super) fn finish(self, end: End, limits: Limits, requested: Option<Termination>, prompt: &str) -> Outcome {
        let mut outcome = match self.client {
            Client::Claude(mut messages, model) => {
                if let Some(result) = &mut messages.result
                    && let Some(subtype) = result["subtype"].as_str()
                    && (subtype.chars().any(char::is_control) || echoes(subtype, prompt, result["result"].as_str()))
                {
                    result["subtype"] = Value::Null;
                }
                let result = messages.result.as_ref().unwrap_or(&Value::Null);
                Outcome {
                    failure_reason: messages.failure(end, limits),
                    duration_ms: claude::count(&result["duration_ms"]).unwrap_or(end.wall_ms),
                    final_text: result["result"].as_str().map(|text| bound(text).to_owned()),
                    native_session_id: messages.session,
                    num_turns: claude::count(&result["num_turns"]),
                    resolved_model: model,
                    usage: usage(&result["usage"], "cache_read_input_tokens"),
                    kind: Kind::Finished,
                    result_kind: ResultKind::Review,
                    exit_code: end.exit_code,
                }
            }
            Client::Codex(mut state, files) => {
                state.text = state.text.or_else(|| files.last_message());
                Outcome {
                    failure_reason: state.reason(end.exit_code, prompt),
                    duration_ms: end.wall_ms,
                    final_text: state.text.as_deref().map(|text| bound(text).to_owned()),
                    native_session_id: state.session,
                    num_turns: state.turns,
                    resolved_model: None,
                    usage: state.usage,
                    kind: Kind::Finished,
                    result_kind: ResultKind::Review,
                    exit_code: end.exit_code,
                }
            }
        };
        if let Some(stop) = end.stop {
            let (kind, reason) = match stop {
                Stop::Deadline => (ResultKind::Timeout, stop.description(limits)),
                Stop::Overflow => (ResultKind::Error, stop.description(limits)),
                Stop::Shutdown => match requested.unwrap_or(Termination::Shutdown) {
                    Termination::Cancel => (ResultKind::Cancelled, "cancelled by the engine".into()),
                    Termination::Shutdown => (ResultKind::Error, "terminated at engine shutdown".into()),
                    Termination::Timeout => (ResultKind::Timeout, "terminated by the engine (timeout)".into()),
                },
            };
            outcome.failure_reason = Some(reason);
            outcome.result_kind = kind;
        } else if outcome.failure_reason.is_some() {
            outcome.result_kind = ResultKind::Error;
        }
        if outcome.failure_reason.is_some() {
            outcome.kind = Kind::Failed;
        }
        outcome
    }
}
