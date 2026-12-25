//! What the server tells the log of events, compared with what the TypeScript application told of the same questions.

use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use ai_usage_platform::clock::Clock;
use ai_usage_platform::event_log::copy::{Copying, Format, Level};
use ai_usage_platform::event_log::{Console, EventLog, Losses, Origin, Outcome};
use jiff::Timestamp;
use serde_json::{Value, json};
use tokio::time::{sleep, timeout};

use crate::events::is_published;

/// The events that a server told since the last look.
#[derive(Clone, Default)]
pub(crate) struct Told(Arc<Mutex<Vec<Value>>>);

impl Console for Told {
    fn copy(&self, line: &str, _: Outcome) -> bool {
        self.0.lock().unwrap().push(serde_json::from_str(line).unwrap());
        true
    }

    fn say(&self, _: &str) {}

    fn lost(&self, _: Instant) -> Losses {
        Losses::default()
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
        let mut expected = exchange.get("events").unwrap_or(&usual).clone();
        for event in expected.as_array_mut().unwrap() {
            // The TypeScript application writes every name of a revision, and whoever asks can make one up.
            let notes = event[NOTES].as_object_mut().unwrap();
            if notes
                .get("revision")
                .is_some_and(|name| !is_published(name.as_str().unwrap()))
            {
                notes.shift_remove("revision");
            }
        }
        assert_eq!(json!(told), expected, "{context}");
    }

    /// Waits until so many requests were told of, and gives the events of each. All of them are for the same.
    pub(crate) async fn assert_each(&self, times: usize, path: &str, exchange: &Value) {
        let events = exchange["events"].as_array().unwrap().len();
        let is_told = async {
            while self.0.lock().unwrap().len() < times * events {
                sleep(Duration::from_millis(10)).await;
            }
        };
        timeout(Duration::from_secs(20), is_told).await.unwrap();
        let mut told = self.take();
        // They come in any order, but for those of one request.
        told.sort_by_key(|event| event["boundary"].to_string());
        assert_eq!(told.len(), times * events, "{told:?}");
        for request in 0..times {
            let one = (0..events).rev().map(|event| told[event * times + request].clone());
            *self.0.lock().unwrap() = one.collect();
            self.assert(path, exchange, &format!("request {request}"));
        }
    }
}

/// The place of the notes in an event as [`shortened`] gives it.
const NOTES: usize = 3;

fn shortened(mut event: Value, procedure: &str) -> Value {
    if event["boundary"] == "web.rpc" {
        let notes = event["annotations"].as_object_mut().unwrap();
        let mut taken = |name| notes.shift_remove(name).unwrap();
        assert_eq!([taken("caller"), taken("procedure")], ["http", procedure]);
        let transport = taken("transport");
        if transport != "query" {
            notes.insert("transport".to_owned(), transport);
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
