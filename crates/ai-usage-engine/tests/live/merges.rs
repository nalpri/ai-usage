//! Files of other machines, given to both engines.

use std::sync::Arc;

use ai_usage_control::command::{Command, FileInput};
use ai_usage_control::identity::{ConfirmationToken, DocumentDigest};
use ai_usage_control::output::Output;
use serde_json::{Value, json};

use crate::handed::{ask, confirm, files, hand, inbox, is_called, named, preview};
use crate::support::{Machine, answering};
use crate::{rows_of, serve, story};

/// The proof holds for one store with its dates, so it is another one for each engine.
fn without_proof(answer: &Value) -> Value {
    let mut answer = answer.clone();
    if let Some(token) = answer.pointer_mut("/Ok/confirmationToken") {
        assert!(token.take().as_str().unwrap().starts_with("v1."));
    }
    answer
}

/// The dates of the moment. Those of the files are all of June 2026.
pub(crate) fn without_dates(mut rows: Vec<Vec<String>>) -> Vec<Vec<String>> {
    // A digest may begin with the same digits.
    let is_date = |column: &str| {
        let year = column.strip_prefix("Text(\"20");
        year.is_some_and(|rest| rest.as_bytes().get(2) == Some(&b'-'))
    };
    for column in rows.iter_mut().flatten() {
        if is_date(column) && !column.starts_with("Text(\"2026-06") {
            "a date".clone_into(column);
        }
    }
    rows
}

/// The rows and the machines of the store, without the dates of the moment and without where a row is.
fn stored(machine: &Machine) -> Vec<Vec<Vec<String>>> {
    ["usage_rows", "usage_row_enrichments", "usage_machine_fleet_order"]
        .into_iter()
        .map(|table| without_dates(rows_of(machine, table)))
        .collect()
}

/// What an engine does with every file of the golden sequences, one after the other, and with what is no such file.
async fn story_of(is_reference: bool) -> (Vec<Value>, Vec<String>, Vec<Vec<Vec<String>>>) {
    let machine = Arc::new(Machine::new(&answering()));
    is_called(&machine, "machine-a");
    let engine = serve(&machine, is_reference).await;
    let mut told = Vec::new();
    let mut last: Option<(ConfirmationToken, DocumentDigest)> = None;
    for (index, (file, _)) in files().iter().enumerate() {
        let id = format!("file-{index}");
        let previewed = preview(&machine, hand(&machine, &id, file)).await;
        assert!(!inbox(&machine, &id).exists(), "{id}");
        told.push(without_proof(&json!(previewed)));
        let Ok(previewed) = previewed else {
            continue;
        };
        let (mut token, mut digest) = (previewed.confirmation_token, previewed.document_digest);
        if let Some((other_token, other_digest)) = last.replace((token.clone(), digest.clone())) {
            // Now and then with what belongs to the file before.
            if index % 5 == 1 {
                token = other_token;
            } else if index % 5 == 2 {
                digest = other_digest;
            }
        }
        for _ in 0..=usize::from(index % 4 == 0) {
            told.push(json!(
                confirm(&machine, hand(&machine, &id, file), &token, &digest).await
            ));
            assert!(!inbox(&machine, &id).exists(), "{id}");
        }
    }
    let good = files().into_iter().find(|(_, refusal)| refusal.is_none()).unwrap().0;
    let (token, digest) = last.unwrap();
    for (id, bytes) in [
        ("empty", Vec::new()),
        ("bytes", vec![b'"', 0xff, b'"']),
        ("marked", [b"\xef\xbb\xbf", good.as_bytes()].concat()),
        ("deep", ["{\"rows\":", &"[".repeat(100_000)].concat().into_bytes()),
        ("nothing", b"null".to_vec()),
    ] {
        told.push(without_proof(&json!(
            preview(&machine, hand(&machine, id, &bytes)).await
        )));
        told.push(json!(
            confirm(&machine, hand(&machine, id, &bytes), &token, &digest).await
        ));
        assert!(!inbox(&machine, id).exists(), "{id}");
    }
    told.push(json!(preview(&machine, named("missing")).await));
    hand(&machine, "twice", &good);
    std::fs::hard_link(inbox(&machine, "twice"), machine.path("elsewhere")).unwrap();
    told.push(json!(preview(&machine, named("twice")).await));
    told.push(json!(confirm(&machine, named("twice"), &token, &digest).await));
    assert!(inbox(&machine, "twice").exists());
    for file_path in ["a file.json", "missing.json", ".", "state/inbox"] {
        std::fs::write(machine.path("a file.json"), &good).unwrap();
        let input = FileInput::OperatorFile {
            file_path: file_path.to_owned(),
        };
        told.push(without_proof(&json!(preview(&machine, input).await)));
        assert!(machine.path("a file.json").exists());
    }
    told.push(json!(ask(&machine, Command::Publish).await));
    assert_eq!(engine.stop().await.0, Some(0));
    let events = story::events(&machine).into_iter();
    let events = events.filter(|event| {
        let command = event["annotations"]["command"].as_str();
        matches!(command, Some("confirm-merge" | "preview-merge")) || event["boundary"] == "handoff.cleanup"
    });
    (
        told,
        events.map(|event| story::summary(&event)).collect(),
        stored(&machine),
    )
}

#[tokio::test]
#[ignore = "runs the TypeScript engine, which needs bun and the installed packages"]
async fn both_engines_take_in_the_same_files() {
    let (expected, expected_events, expected_store) = story_of(true).await;
    let (told, events, store) = story_of(false).await;
    for (index, (told, expected)) in told.iter().zip(&expected).enumerate() {
        assert_eq!(told, expected, "answer {index}");
    }
    assert_eq!(told.len(), expected.len());
    for (index, (event, expected)) in events.iter().zip(&expected_events).enumerate() {
        assert_eq!(event, expected, "event {index}");
    }
    assert_eq!(events.len(), expected_events.len());
    assert_eq!(store, expected_store);
    let is_taken_in = |answer: &&Value| **answer == json!(Ok::<_, ()>(Output::None));
    assert!(told.iter().filter(is_taken_in).count() > 20);
}
