//! What the TypeScript parsers accept, refuse and answer, and what is accepted, refused and written here. The answers
//! are recorded by `golden/record.js`, which describes the format of a line.

#![allow(
    clippy::panic,
    clippy::unwrap_used,
    reason = "a line that cannot be read fails the test"
)]

use std::collections::BTreeMap;

use ai_usage_control::command::Command;
use ai_usage_control::completion::Completion;
use ai_usage_control::document::Document;
use ai_usage_control::envelope::{CancellationResult, CommandRequest, CommandResult, ErrorResponse, ForegroundOutcome};
use ai_usage_control::error::{ContractError, Refusal};
use ai_usage_control::event::Event;
use ai_usage_control::identity::{
    CommandId, EventId, HandoffId, InstanceId, ProjectSourceReference, PublicationRevision, ReplayCursor, TargetId,
};
use ai_usage_control::rendezvous::Rendezvous;
use ai_usage_control::source_control::{ReportPublished, Snapshot, SourceEntry};
use ai_usage_control::status::Status;
use ai_usage_domain::json_input;
use serde_json::{Value, json};

#[derive(Debug, PartialEq)]
enum Answer {
    Accepted(Value),
    Refused { reason: String, message: Option<String> },
}

struct Case {
    parser: String,
    value: Value,
    answer: Answer,
}

fn recorded() -> Vec<Case> {
    let mut bases: BTreeMap<String, Vec<String>> = BTreeMap::new();
    let mut cases = Vec::new();
    for line in include_str!("golden/parsers.jsonl").lines() {
        let line: Value = serde_json::from_str(line).unwrap();
        let parser = line["parser"].as_str().unwrap().to_owned();
        let bases = bases.entry(parser.clone()).or_default();
        let text = changed(bases, &line["value"]);
        if line["value"].is_string() {
            bases.push(text.clone());
        }
        let value: Value = json_input::from_str(&expanded(&text)).unwrap();
        let answer = if let Some(reason) = line["refused"].as_str() {
            Answer::Refused {
                reason: reason.to_owned(),
                message: line["message"].as_str().map(str::to_owned),
            }
        } else if line.get("document").is_some() {
            let document = changed(&[text], &line["document"]);
            Answer::Accepted(json_input::from_str(&expanded(&document)).unwrap())
        } else {
            Answer::Accepted(value.clone())
        };
        cases.push(Case { parser, value, answer });
    }
    cases
}

/// A text on its own, or what it changes in a base.
fn changed(bases: &[String], written: &Value) -> String {
    if let Some(text) = written.as_str() {
        return text.to_owned();
    }
    let index = |place: usize| usize::try_from(written[place].as_u64().unwrap()).unwrap();
    let base = &bases[index(0)];
    let (head, tail) = (index(1), base.len() - index(3));
    [
        base.get(..head).unwrap(),
        written[2].as_str().unwrap(),
        base.get(tail..).unwrap(),
    ]
    .concat()
}

/// Writes each `<x*160>` out.
fn expanded(text: &str) -> String {
    let run = |part: &str| {
        let (letter, rest) = part.split_once('*')?;
        let (count, rest) = rest.split_once('>')?;
        let is_run = letter.len() == 1 || letter == "\\u00e9";
        Some((letter.repeat(count.parse().ok().filter(|_| is_run)?), rest.to_owned()))
    };
    let mut parts = text.split('<');
    let mut whole = parts.next().unwrap().to_owned();
    for part in parts {
        match run(part) {
            Some((letters, rest)) => whole.extend([letters, rest]),
            None => whole.extend(["<", part]),
        }
    }
    whole
}

type Outcome = Result<Value, ContractError>;

fn rewritten<D: Document>(value: &Value) -> Outcome {
    let written = D::read(value)?.to_json()?;
    Ok(serde_json::from_str(&written).unwrap())
}

/// The value of an identifier, which a member of a document is refused without.
fn identified<T: ToString>(value: &Value, parse: fn(&str) -> Result<T, ContractError>) -> Outcome {
    let text = value.as_str().unwrap_or_default();
    Ok(Value::from(parse(text)?.to_string()))
}

/// A value where the protocol has it, and then the same place of what was written.
fn within<D: Document>(document: &Value, pointer: &str) -> Outcome {
    let written = rewritten::<D>(document)?;
    Ok(written.pointer(pointer).unwrap().clone())
}

fn output(command: &str, value: &Value) -> Outcome {
    let completion = json!({
        "command": command,
        "commandId": "command-1",
        "completedAt": "2026-07-29T12:00:00.000Z",
        "output": value,
        "state": "succeeded",
    });
    within::<Completion>(&completion, "/output")
}

fn answer(parser: &str, value: &Value) -> Outcome {
    match parser {
        "parseReportPublishedEvent" => rewritten::<ReportPublished>(value),
        "parseSourceControlSnapshot" => rewritten::<Snapshot>(value),
        "parseSourceControlEntryView" => rewritten::<SourceEntry>(value),
        "parseUsageEngineCommand" | "parseUsageEngineProjectGroupReferenceCommand" => rewritten::<Command>(value),
        "parseWebUsageEngineCommand" => {
            Command::read_from_web(value).map(|command| serde_json::to_value(command).unwrap())
        }
        "parseUsageEngineCommandCompletion" => rewritten::<Completion>(value),
        "parseUsageEngineCommandRequest" => rewritten::<CommandRequest>(value),
        "parseUsageEngineCommandResult" => rewritten::<CommandResult>(value),
        "parseUsageEngineCommandCancellationResult" => rewritten::<CancellationResult>(value),
        "parseUsageEngineErrorResponse" => rewritten::<ErrorResponse>(value),
        "parseUsageEngineEvent" => rewritten::<Event>(value),
        "parseUsageEngineForegroundOutcome" => rewritten::<ForegroundOutcome>(value),
        "parseUsageEngineStatus" => rewritten::<Status>(value),
        "parseUsageEngineCommandId" => identified(value, CommandId::parse),
        "parseUsageEngineEventId" => identified(value, EventId::parse),
        "parseUsageEngineHandoffId" => identified(value, HandoffId::parse),
        "parseUsageEngineInstanceId" => identified(value, InstanceId::parse),
        "parseUsageEngineTargetId" => identified(value, TargetId::parse),
        "parseUsageEngineRendezvous" => Rendezvous::read(value).map(|rendezvous| {
            let mut document: Value = serde_json::from_str(&rendezvous.document()).unwrap();
            document["token"] = json!(format!("{:?}", rendezvous.token));
            document
        }),
        "parseUsageEngineProjectSourceReference" => identified(value, ProjectSourceReference::parse),
        "parseUsageEnginePublicationRevision" => identified(value, PublicationRevision::parse),
        "parseUsageEngineReplayCursor" => ReplayCursor::parse(value.as_str().unwrap_or_default()).map(|cursor| {
            let kind = match cursor {
                ReplayCursor::Engine(_) => "engine",
                ReplayCursor::Snapshot(_) => "snapshot",
            };
            json!({ "eventId": cursor.event_id(), "kind": kind, "replaySequence": cursor.sequence() })
        }),
        "parseUsageEngineEventSequence" => {
            let event = json!({
                "completion": {
                    "command": "detect-all",
                    "commandId": "command-1",
                    "completedAt": "2026-07-29T12:00:00.000Z",
                    "output": { "kind": "none" },
                    "state": "succeeded",
                },
                "event": "command-completed",
                "eventId": "engine:1",
                "instanceId": "11111111-1111-4111-8111-111111111111",
                "sequence": value,
            });
            within::<Event>(&event, "/sequence")
        }
        "parseUsageEngineProtocolVersion" => {
            let error = json!({ "code": "engine-busy", "message": "Busy." });
            within::<ErrorResponse>(
                &json!({ "error": error, "ok": false, "protocolVersion": value }),
                "/protocolVersion",
            )
        }
        "parseWorkThreadCommand" => within::<Command>(&json!({ "command": "work-thread", "input": value }), "/input"),
        "parseRoutingQualification" => {
            let answer = json!({ "kind": "routing-qualification", "qualification": value });
            output("qualify-review-routing", &answer).map(|written| written["qualification"].clone())
        }
        "parseUsageEngineCollectionOutput" => output("collect-fresh-report", value),
        "parseUsageEngineCursorImportOutput" => output("import-cursor", value),
        "parseUsageEngineDelegationCancelOutput" => output("cancel-delegation", value),
        "parseUsageEngineDelegationConfigOutput" => output("update-delegation-config", value),
        "parseUsageEngineDelegationEvaluationOutput" => output("record-delegation-evaluation", value),
        "parseUsageEngineDelegationQualificationOutput" => output("qualify-delegation", value),
        "parseUsageEngineDelegationStartOutput" => output("start-delegation", value),
        "parseUsageEngineMachineOutput" => output("set-machine-label", value),
        "parseUsageEngineMergePreviewOutput" => output("preview-merge", value),
        "parseUsageEnginePublicationOutput" => output("publish", value),
        "parseUsageEngineReviewAttemptOutput" => output("start-review-attempt", value),
        "parseUsageEngineReviewAttemptStopOutput" => output("stop-review-attempt", value),
        "parseUsageEngineReviewReservationReleaseOutput" => output("release-review-reservation", value),
        "parseUsageEngineRoutingQualificationOutput" => output("qualify-review-routing", value),
        "parseUsageEngineWorkThreadOutput" => output("work-thread", value),
        other => panic!("nothing here answers for {other}"),
    }
}

/// It reads the text of an origin. Here an origin is a port, and nothing reads it from a text.
const NOT_HERE: &str = "parseUsageEngineLoopbackOrigin";

/// The differences there are on purpose.
fn is_known(case: &Case, answer: &Answer) -> bool {
    match (case.parser.as_str(), answer) {
        // Either travels inside a status or an event only, which name their engine and refuse another one there. A bare
        // one could name anything in TypeScript.
        ("parseReportPublishedEvent" | "parseSourceControlSnapshot", Answer::Refused { message, .. }) => {
            message.as_ref().unwrap().contains(": instanceId Expected")
        }
        // The reader of one command. Here the web reads a command and matches the one it takes.
        ("parseUsageEngineProjectGroupReferenceCommand", Answer::Accepted(command)) => {
            command["command"] != "replace-project-groups-by-reference"
        }
        // Here it is a day or an instant with its offset, and one that exists. TypeScript takes whatever `Date.parse`
        // takes: the 30 February it was given is the 2 March.
        ("parseWorkThreadCommand", Answer::Refused { message, .. }) => {
            message.as_ref().unwrap().contains(": input.waitingOn.since Expected")
        }
        _ => false,
    }
}

#[test]
fn every_value_is_judged_as_the_typescript_parser_judges_it() {
    let cases = recorded();
    assert!(cases.len() > 4000, "{} cases were recorded", cases.len());
    let mut differences = Vec::new();
    let mut known = 0;
    for case in cases.iter().filter(|case| case.parser != NOT_HERE) {
        let answer = match answer(&case.parser, &case.value) {
            Ok(document) => Answer::Accepted(document),
            Err(error) => Answer::Refused {
                reason: match error.reason() {
                    Refusal::InvalidContract => "invalid-contract",
                    Refusal::ProtocolMismatch => "protocol-mismatch",
                }
                .to_owned(),
                message: Some(error.to_string()),
            },
        };
        let is_same = match (&answer, &case.answer) {
            (Answer::Accepted(ours), Answer::Accepted(theirs)) => ours == theirs,
            (
                Answer::Refused { reason, message },
                Answer::Refused {
                    reason: their_reason,
                    message: their_message,
                },
            ) => {
                // The parsers of `report-core` give no reason. Their errors become invalid contracts one level up.
                (reason == their_reason || their_reason == "invalid" && reason == "invalid-contract")
                    && (their_message.is_none() || message == their_message)
            }
            _ => false,
        };
        if !is_same && is_known(case, &answer) {
            known += 1;
        } else if !is_same {
            differences.push(format!(
                "{} {}\n  TypeScript: {:?}\n  here:       {answer:?}",
                case.parser, case.value, case.answer
            ));
        }
    }
    assert!(
        differences.is_empty(),
        "{} of {} differ:\n{}",
        differences.len(),
        cases.len(),
        differences.join("\n")
    );
    assert_eq!(known, 13);
}
