//! Exercise the real executor, including the machine it reads and both logs the engine writes.

mod story;
mod support;

use std::fs;

use ai_usage_domain::json_input;
use rusqlite::Connection;
use serde_json::{Value, json};
use support::Machine;

#[tokio::test]
async fn delegation_commands_use_the_machine_and_reach_both_logs() {
    let suite: Value = json_input::from_str_apart(include_str!("golden/delegation-settings.json")).unwrap();
    let steps = suite["steps"].as_array().unwrap();
    let duplicate = steps
        .iter()
        .find(|step| {
            let entries = &step["command"]["executors"];
            entries[0]["machineId"].is_null() && entries[1]["machineId"] == suite["machine"]["id"]
        })
        .unwrap();
    let evaluation = steps
        .iter()
        .find(|step| step["command"]["jobId"] == "finished" && step["completion"]["output"]["evaluationId"].is_number())
        .unwrap();
    let machine = Machine::new("exit 3");
    let directory = machine.path("home/.config/ai-usage");
    fs::write(directory.join("machine.json"), suite["machine"].to_string()).unwrap();
    for step in [duplicate, evaluation] {
        let id = &step["completion"]["commandId"];
        let command = &step["command"];
        let file = directory.join("config.json");
        fs::write(&file, step["before"].as_str().unwrap()).unwrap();
        // The first start made the store. Only the second command needs a job.
        if command["jobId"].is_string() {
            let db = Connection::open(machine.path(machine.database)).unwrap();
            db.execute(suite["seed"].as_str().unwrap(), ["finished"]).unwrap();
        }
        let request = json!({ "command": command, "commandId": id, "protocolVersion": 5 });
        let ran = machine.run(&["once", &request.to_string()]).await;
        assert!(ran.status.success(), "{ran:?}");
        let answer: Value = serde_json::from_slice(&ran.stdout).unwrap();
        let mut output = answer["completion"]["output"].clone();
        if let Some(random) = output["evaluationId"].as_str() {
            uuid::Uuid::try_parse(random).unwrap();
            output["evaluationId"] = step["completion"]["output"]["evaluationId"].clone();
        }
        assert_eq!(output, step["completion"]["output"]);
        assert_eq!(fs::read_to_string(file).unwrap(), step["after"]);
        let words = support::own_words(std::str::from_utf8(&ran.stderr).unwrap());
        let lines = words
            .strip_prefix(support::NOTHING_LEFT)
            .unwrap()
            .lines()
            .collect::<Vec<_>>();
        assert_eq!(json!(lines), step["log"]);
        let events = story::events(&machine);
        let matching = events
            .iter()
            .filter(|event| event["boundary"] == "engine.command" && event["annotations"]["commandId"] == *id)
            .collect::<Vec<_>>();
        assert_eq!(matching.len(), 1);
        assert_eq!(matching[0]["annotations"]["command"], command["command"]);
        assert_eq!(matching[0]["outcome"], "success");
    }
}
