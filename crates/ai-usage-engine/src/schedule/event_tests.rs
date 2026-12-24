//! What the schedule tells the log of events of each way in which a run may end.
#![allow(clippy::unwrap_used, reason = "helpers of the tests below")]

use std::sync::Mutex;

use ai_usage_control::source_control::Warning;
use ai_usage_platform::event_log::{Cause, Origin};
use serde_json::{Value, json};

use super::tests::{Fake, MOMENT, Scheduled, Start, pass};
use super::*;
use crate::sources::RunReport;

const CADENCE: Duration = Duration::from_secs(300);

fn events_in(directory: &std::path::Path) -> Vec<Value> {
    let files = std::fs::read_dir(directory).unwrap().map(|entry| entry.unwrap().path());
    let mut files: Vec<_> = files.collect();
    files.sort();
    let texts = files.into_iter().map(|file| std::fs::read_to_string(file).unwrap());
    texts
        .flat_map(|text| text.lines().map(str::to_owned).collect::<Vec<_>>())
        .map(|line| serde_json::from_str(&line).unwrap())
        .collect()
}

#[tokio::test(start_paused = true)]
async fn each_run_says_why_it_was_made_and_how_it_ended() {
    let directory = tempfile::tempdir().unwrap();
    let place = directory.path().join("logs");
    let log = EventLog::start(
        Some(place.clone()),
        None,
        Origin::new("engine", "engine-one", None),
        Clock::frozen("2026-07-15T10:00:00Z".parse().unwrap()),
        std::sync::Arc::clone(crate::report::journal()),
    );
    let warned = RunReport {
        has_changed: true,
        has_stored: true,
        input_count: 3,
        output_count: 2,
        warnings: vec![Warning {
            code: "provider-warning".to_owned(),
            message: Some("What the provider said".to_owned()),
        }],
        ..RunReport::default()
    };
    let refused = Cause::new("UsageStoreError").with_code("busy").with_operation("write");
    // What each run does, in order. One of them never ends, and after the last one there is nothing to read any more.
    let results = Mutex::new(VecDeque::from([
        Some(Ok(RunReport::default())),
        Some(Ok(warned)),
        Some(Err(RunFailure::Failed(refused))),
        None,
        Some(Err(RunFailure::InputGone)),
    ]));
    let source = Fake::new(SourceId::ClaudeUsageLimits, Lane::Provider, move |_| {
        let result = results.lock().unwrap().pop_front().unwrap();
        Box::pin(async {
            match result {
                Some(result) => result,
                None => std::future::pending().await,
            }
        })
    });
    let start = Start {
        log: log.clone(),
        ..Start::default()
    };
    let scheduled = Scheduled::start(start, vec![Arc::clone(&source)]).await;
    pass(MOMENT).await;
    pass(CADENCE).await;
    for _ in 0..3 {
        scheduled.ask(Demand::Run(source.id)).await;
    }
    scheduled.stopping.cancel();
    scheduled.serving.await.unwrap();
    log.finish();

    let mut runs = events_in(&place);
    runs.retain(|event| event["boundary"] == "source.run");
    let told = runs.iter().map(|run| {
        let [step] = run["services"].as_array().unwrap().as_slice() else {
            unreachable!("{run}");
        };
        assert_eq!(step["name"], "source.execute");
        let mut notes = run["annotations"].clone();
        assert!(notes["queueDelayMs"].take().is_u64(), "{run}");
        json!([run["outcome"], step["outcome"], run["error"], notes])
    });
    let expected = [
        json!(["success", "success", null, {
            "queueDelayMs": null, "sourceId": "claude.usage-limits", "trigger": "detection",
            "changed": false, "domainOutcome": "success", "servedProjectionChanged": false,
            "inputCount": 0, "outputCount": 0, "warningsCount": 0,
        }]),
        json!(["degraded", "success", null, {
            "queueDelayMs": null, "sourceId": "claude.usage-limits", "trigger": "cadence",
            "changed": true, "domainOutcome": "warning", "servedProjectionChanged": true,
            "inputCount": 3, "outputCount": 2, "warningsCount": 1, "warningCodes": ["provider-warning"],
            "publicationDataGeneration": 1,
        }]),
        json!(["failure", "failure", {"tag": "UsageStoreError", "code": "busy", "operation": "write"}, {
            "queueDelayMs": null, "sourceId": "claude.usage-limits", "trigger": "manual",
            "changed": false, "domainOutcome": "failed", "servedProjectionChanged": false,
            "failureKind": "source-run-error",
        }]),
        json!(["timed-out", "interrupted", null, {
            "queueDelayMs": null, "sourceId": "claude.usage-limits", "trigger": "manual",
            "changed": false, "domainOutcome": "timed-out", "servedProjectionChanged": false,
            "failureKind": "source-timeout",
        }]),
        json!(["degraded", "success", null, {
            "queueDelayMs": null, "sourceId": "claude.usage-limits", "trigger": "manual",
            "changed": false, "domainOutcome": "skipped", "servedProjectionChanged": false,
            "unavailableCode": "run-unavailable", "inputCount": 0, "outputCount": 0, "warningsCount": 0,
        }]),
    ];
    assert_eq!(told.collect::<Vec<_>>(), expected);
}
