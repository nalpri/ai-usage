//! What the server tells the log of events, compared with what the TypeScript application told of the same questions.

use std::sync::{Arc, Mutex};

use ai_usage_platform::clock::Clock;
use ai_usage_platform::event_log::copy::{Copying, Format, Level};
use ai_usage_platform::event_log::{Console, EventLog, Origin, Outcome};
use jiff::Timestamp;
use serde_json::{Value, json};

/// The events that a server told since the last look.
#[derive(Clone, Default)]
pub(crate) struct Told(Arc<Mutex<Vec<Value>>>);

impl Console for Told {
    fn copy(&self, line: &str, _: Outcome) -> bool {
        self.0.lock().unwrap().push(serde_json::from_str(line).unwrap());
        true
    }

    fn say(&self, _: &str) {}

    fn failed(&self) -> u64 {
        0
    }
}

impl Told {
    pub(crate) fn log(&self) -> EventLog {
        let copying = Copying {
            format: Format::Json,
            level: Level::Debug,
        };
        let origin = Origin::new("web", "a-server", None);
        EventLog::start(
            None,
            Some(copying),
            origin,
            Clock::frozen(Timestamp::UNIX_EPOCH),
            self.clone(),
        )
    }

    pub(crate) fn take(&self) -> Vec<Value> {
        std::mem::take(&mut *self.0.lock().unwrap())
    }

    /// `exchange` is an answer of `tests/golden`, whose events `orpc.js` wrote. One without any has the usual one.
    pub(crate) fn assert(&self, path: &str, exchange: &Value, context: &str) {
        let procedure = path.strip_prefix("/api/v1").unwrap();
        let told: Vec<Value> = self
            .take()
            .into_iter()
            .map(|event| shortened(event, procedure))
            .collect();
        let usual = json!([["web.rpc", "success", null, {}, []]]);
        assert_eq!(json!(told), *exchange.get("events").unwrap_or(&usual), "{context}");
    }
}

fn shortened(mut event: Value, procedure: &str) -> Value {
    if event["boundary"] == "web.rpc" {
        let notes = event["annotations"].as_object_mut().unwrap();
        let mut taken = |name| notes.shift_remove(name).unwrap();
        assert_eq!([taken("caller"), taken("procedure")], ["http", procedure]);
        if notes["transport"] == "query" {
            notes.shift_remove("transport");
        }
    }
    json!([
        event["boundary"],
        event["outcome"],
        event["error"],
        event["annotations"],
        event["services"]
            .as_array()
            .unwrap()
            .iter()
            .map(step_of)
            .collect::<Vec<_>>(),
    ])
}

fn step_of(step: &Value) -> Value {
    let mut notes = step.get("annotations").cloned().unwrap_or_else(|| json!({}));
    if let Some(took) = notes.get_mut("sqliteReadMs") {
        assert!(took.as_f64().unwrap() >= 0.0);
        *took = json!("number");
    }
    let children = step.get("children").and_then(Value::as_array).into_iter().flatten();
    json!([
        step["name"],
        step["outcome"],
        notes,
        children.map(step_of).collect::<Vec<_>>()
    ])
}
