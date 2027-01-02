//! Sessions of several projects, and what pages and programs ask an engine about projects and Campaigns.
#![allow(
    dead_code,
    unreachable_pub,
    clippy::unwrap_used,
    reason = "each test binary uses a part of it, and a fixture that cannot be made fails its test"
)]

use std::error::Error;

use ai_usage_config::catalogue::SourceId;
use ai_usage_control::client::PROTOCOL_HEADER;
use ai_usage_control::identity::CommandId;
use ai_usage_domain::json_output::{pretty, sha256_hex};
use reqwest::{Client, Method};
use rusqlite::Connection;
use serde_json::{Value, json};
use tokio::time::timeout;

use crate::support::{LONGEST, Machine};

pub const SETTINGS: &str = "home/.config/ai-usage/config.json";
pub const FAILED: &str = "command-failed: The usage engine command could not be completed.";
pub const STALE: &str = "project-groups-stale: The project groups changed after they were read.";

/// Codex had a Session of one answer in each of these directories.
pub fn works_in(machine: &Machine, directories: &[&str]) {
    let place = machine.path("home/.codex/sessions/2026/05/01");
    std::fs::create_dir_all(&place).unwrap();
    for (index, directory) in directories.iter().enumerate() {
        let id = format!("session-{index}");
        let used = json!({ "input_tokens": 100, "cached_input_tokens": 0, "output_tokens": 10, "total_tokens": 110 });
        let info = json!({ "total_token_usage": used, "last_token_usage": used });
        let records = [
            (
                "session_meta",
                json!({ "id": id, "cwd": directory, "originator": "codex_cli_rs", "source": "cli" }),
            ),
            (
                "turn_context",
                json!({ "turn_id": "turn-1", "model": "gpt-5", "cwd": directory }),
            ),
            (
                "event_msg",
                json!({ "type": "user_message", "message": "Water the beds" }),
            ),
            ("event_msg", json!({ "type": "token_count", "info": info })),
        ];
        let line = |(kind, payload): (&str, Value)| {
            let record = json!({ "timestamp": "2026-05-01T10:00:00.000Z", "type": kind, "payload": payload });
            format!("{record}\n")
        };
        let history = place.join(format!("rollout-2026-05-01T10-00-00-{id}.jsonl"));
        std::fs::write(history, records.map(line).concat()).unwrap();
    }
}

/// Waits for the report that has those Sessions.
pub async fn is_collected(machine: &Machine) {
    machine.ran(SourceId::CodexSessions).await;
    ask(machine, &json!({ "command": "publish" })).await.unwrap();
}

/// The place that the Sessions of a directory come from, as a report names it.
pub fn at(directory: &str) -> Value {
    json!({ "machineId": "10000000-0000-4000-8000-000000000001", "sourcePath": directory })
}

pub fn group(name: &str, sources: &[Value]) -> Value {
    json!({ "id": name.to_lowercase(), "name": name, "sources": sources })
}

/// What a page calls a selector.
pub fn reference(selector: &Value) -> String {
    let member = |name: &str| selector[name].as_str().unwrap_or_default();
    let key = json!([
        member("machineId"),
        member("sourcePath"),
        member("project").to_lowercase(),
        member("gitRemote"),
    ]);
    format!("project-source:{}", sha256_hex(&key.to_string()))
}

/// A page that was made from this revision saves these groups.
pub fn saved(revision: &str, groups: &[Value]) -> Value {
    let mut groups = groups.to_vec();
    for source in groups
        .iter_mut()
        .flat_map(|group| group["sources"].as_array_mut().unwrap())
    {
        *source = json!(reference(source));
    }
    json!({ "command": "replace-project-groups-by-reference", "projectGroups": groups, "revision": revision })
}

/// A program replaces the groups, whatever they are.
pub fn replaced(groups: &[Value]) -> Value {
    json!({ "command": "replace-project-groups", "projectGroups": groups })
}

pub fn aliased(directory: &str, name: &str) -> Value {
    json!({ "command": "replace-project-aliases", "projectAliases": [{ "match": [directory], "name": name }] })
}

pub fn labelled(campaign_key: &str, label: Option<&str>) -> Value {
    json!({ "command": "set-campaign-label-override", "campaignKey": campaign_key, "label": label })
}

/// What the engine says of a command: that it is done, or the code and the words of its refusal or failure. A client puts
/// words of its own in their place, so they are read as they come.
pub async fn ask(machine: &Machine, command: &Value) -> Result<(), String> {
    let failure = timeout(LONGEST, failure(machine, command)).await.unwrap();
    let error = failure.map_err(|error| error.to_string())?;
    let word = |name: &str| error[name].as_str().unwrap();
    if error.is_null() {
        Ok(())
    } else {
        Err(format!("{}: {}", word("code"), word("message")))
    }
}

/// Null for a command that is done.
async fn failure(machine: &Machine, command: &Value) -> Result<Value, Box<dyn Error>> {
    let way = std::fs::read(machine.path("state/rendezvous.json"))?;
    let way: Value = serde_json::from_slice(&way)?;
    let http = Client::builder().no_proxy().build()?;
    let asking = |method: Method, path: &str| {
        let request = http.request(method, format!("http://127.0.0.1:{}{path}", way["port"]));
        let request = request.bearer_auth(way["token"].as_str().unwrap());
        request.header(PROTOCOL_HEADER, "5")
    };
    // The command may be done before the engine answers it.
    let following = asking(Method::GET, "/v1/events").header("accept", "text/event-stream");
    let mut events = following.send().await?.error_for_status()?;
    let command_id = json!(CommandId::random());
    let body = json!({ "command": command, "commandId": command_id, "protocolVersion": 5 });
    let taking = asking(Method::POST, "/v1/commands").header("content-type", "application/json");
    let taken = taking.body(body.to_string()).send().await?;
    let (status, taken) = (taken.status(), taken.text().await?);
    if !status.is_success() {
        return Err(format!("{status}: {taken}").into());
    }
    let mut taken: Value = serde_json::from_str(&taken)?;
    if taken["ok"] == false {
        return Ok(taken["error"].take());
    }
    let mut told = Vec::new();
    while let Some(more) = events.chunk().await? {
        told.extend_from_slice(&more);
        let told = String::from_utf8_lossy(&told);
        // The last event may not be whole yet.
        let whole = told.rsplit_once("\n\n").map_or("", |(whole, _)| whole);
        for event in whole.lines().filter_map(|line| line.strip_prefix("data: ")) {
            let mut event: Value = serde_json::from_str(event)?;
            if event["completion"]["commandId"] == command_id {
                return Ok(event["completion"]["error"].take());
            }
        }
    }
    Err("the engine is gone".into())
}

/// The report that is served.
pub async fn revision(machine: &Machine) -> String {
    let status = machine.status().await;
    status.current_publication().unwrap().revision.to_string()
}

/// The names of the projects in it.
pub fn projects(machine: &Machine) -> Vec<String> {
    let store = Connection::open(machine.path(machine.database)).unwrap();
    let support = "SELECT support_json FROM served_report_support JOIN served_report_current USING (revision)";
    let support: String = store.query_row(support, [], |row| row.get(0)).unwrap();
    let support: Value = serde_json::from_str(&support).unwrap();
    let projects = support["projectGroups"].as_array().unwrap().iter();
    projects
        .map(|project| project["name"].as_str().unwrap().to_owned())
        .collect()
}

pub fn settings(machine: &Machine) -> String {
    std::fs::read_to_string(machine.path(SETTINGS)).unwrap()
}

/// The file that says this.
pub fn written(settings: &Value) -> String {
    format!("{}\n", pretty(settings.as_object().unwrap()))
}
