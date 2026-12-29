//! What the schedule tells the log of events of each way in which a run may end.
#![allow(clippy::unwrap_used, reason = "helpers of the tests below")]

use std::sync::Mutex;

use ai_usage_control::source_control::{ReasonCode, WARNINGS_OF_A_SOURCE, Warning};
use ai_usage_platform::event_log::{Cause, Origin};
use serde_json::{Value, json};

use super::tests::{Fake, MOMENT, Scheduled, Start, pass};
use super::*;
use crate::sources::RunReport;

const CADENCE: Duration = Duration::from_secs(300);

pub(crate) fn events_in(directory: &std::path::Path) -> Vec<Value> {
    let files = std::fs::read_dir(directory).unwrap().map(|entry| entry.unwrap().path());
    let mut files: Vec<_> = files.collect();
    files.sort();
    let texts = files.into_iter().map(|file| std::fs::read_to_string(file).unwrap());
    texts
        .flat_map(|text| text.lines().map(str::to_owned).collect::<Vec<_>>())
        .map(|line| serde_json::from_str(&line).unwrap())
        .collect()
}

fn log_in(place: &std::path::Path) -> EventLog {
    EventLog::start(
        Some(place.to_owned()),
        None,
        Origin::new("engine", "engine-one", None),
        Clock::frozen("2026-07-15T10:00:00Z".parse().unwrap()),
        Arc::clone(crate::report::journal()),
    )
}

/// RTK is asked because the Sessions changed, and each of its runs has a second event, which has the step.
#[tokio::test(start_paused = true)]
async fn a_run_of_rtk_is_told_twice() {
    let directory = tempfile::tempdir().unwrap();
    let place = directory.path().join("logs");
    let log = log_in(&place);
    let warned = RunReport {
        warnings: vec![Warning {
            code: "metricValidation".to_owned(),
            message: None,
        }],
        ..RunReport::default()
    };
    let refused = Cause::new("UsageStoreError").with_code("busy").with_operation("write");
    let results = Mutex::new(VecDeque::from([
        Some(Ok(RunReport::default())),
        Some(Ok(warned)),
        Some(Err(RunFailure::Failed(refused))),
        None,
        Some(Err(RunFailure::INPUT_GONE)),
    ]));
    let rtk = Fake::new(SourceId::RtkSavings, Lane::Heavy, move |_| {
        let result = results.lock().unwrap().pop_front().unwrap();
        Box::pin(async {
            match result {
                Some(result) => result,
                None => std::future::pending().await,
            }
        })
    });
    let sessions = Fake::new(SourceId::CodexSessions, Lane::Heavy, |_| {
        Box::pin(async {
            Ok(RunReport {
                has_changed: true,
                has_stored: true,
                ..RunReport::default()
            })
        })
    });
    let start = Start {
        log: log.clone(),
        ..Start::default()
    };
    let scheduled = Scheduled::start(start, vec![Arc::clone(&rtk), Arc::clone(&sessions)]).await;
    pass(MOMENT).await;
    let asked = rtk.started();
    // Whoever asks for the Sessions gets them with their savings, so RTK was asked by then.
    for _ in asked..5 {
        scheduled.ask(Demand::Run(sessions.id)).await;
    }
    scheduled.stopping.cancel();
    scheduled.serving.await.unwrap();
    log.finish();

    let events = events_in(&place);
    let of = |boundary: &str| {
        let events = events.iter().filter(|event| event["boundary"] == boundary);
        let events = events.filter(|event| event["annotations"]["sourceId"] == "rtk.savings");
        events.cloned().collect::<Vec<_>>()
    };
    let (runs, enrichments) = (of("source.run"), of("enrichment"));
    let told = enrichments.iter().map(|event| {
        let [step] = event["services"].as_array().unwrap().as_slice() else {
            unreachable!("{event}");
        };
        assert_eq!(step["name"], "source.execute");
        assert_eq!(
            event["annotations"].as_object().unwrap().len() - 2,
            usize::from(!event["annotations"]["failureKind"].is_null())
        );
        json!([
            event["outcome"],
            step["outcome"],
            event["error"],
            event["annotations"]["failureKind"]
        ])
    });
    let expected = [
        json!(["success", "success", null, null]),
        json!(["degraded", "success", null, null]),
        json!(["failure", "failure", {"tag": "UsageStoreError", "code": "busy", "operation": "write"}, "source-run-error"]),
        json!(["timed-out", "interrupted", null, "source-timeout"]),
        json!(["degraded", "success", null, null]),
    ];
    assert_eq!(told.collect::<Vec<_>>(), expected);
    for (run, enrichment) in runs.iter().zip(&enrichments) {
        assert_eq!(run["services"].as_array().map_or(0, Vec::len), 0, "{run}");
        assert_eq!(run["annotations"]["trigger"], enrichment["annotations"]["trigger"]);
        // It let the Sessions be published that it was asked about, and changed nothing itself.
        assert_ne!(run["annotations"]["servedProjectionChanged"], true, "{run}");
        assert!(run["annotations"]["publicationDataGeneration"].is_null(), "{run}");
        assert_eq!(
            (&run["outcome"], &run["error"]),
            (&enrichment["outcome"], &enrichment["error"])
        );
    }
    assert_eq!(runs.len(), 5);
    assert_eq!(runs.last().unwrap()["annotations"]["trigger"], "dependency");
}

#[tokio::test(start_paused = true)]
async fn each_run_says_why_it_was_made_and_how_it_ended() {
    let directory = tempfile::tempdir().unwrap();
    let place = directory.path().join("logs");
    let log = log_in(&place);
    let warned = RunReport {
        has_changed: true,
        has_stored: true,
        input_count: 3,
        output_count: 2,
        // One more than a status tells.
        warnings: std::iter::repeat_n("provider-warning", WARNINGS_OF_A_SOURCE)
            .chain(["another-warning"])
            .map(|code| Warning {
                code: code.to_owned(),
                message: Some("What the provider said".to_owned()),
            })
            .collect(),
        ..RunReport::default()
    };
    let interrupted = RunReport {
        unavailable: Some((ReasonCode::InputMissing, "Not there any more.")),
        input_count: 3,
        output_count: 1,
        warnings: vec![Warning {
            code: "provider-warning".to_owned(),
            message: None,
        }],
        ..RunReport::default()
    };
    let refused = Cause::new("UsageStoreError").with_code("busy").with_operation("write");
    // What each run does, in order. One of them never ends, and after the last two there is nothing to read any more.
    let results = Mutex::new(VecDeque::from([
        Some(Ok(RunReport::default())),
        Some(Ok(warned)),
        Some(Err(RunFailure::Failed(refused))),
        Some(Err(RunFailure::Misconfigured(
            Cause::new("LocalHistoryError").with_operation("readText"),
        ))),
        None,
        Some(Err(RunFailure::INPUT_GONE)),
        Some(Ok(interrupted)),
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
    for _ in 0..4 {
        scheduled.ask(Demand::Run(source.id)).await;
    }
    scheduled.ask(Demand::DetectAndRun(source.id)).await;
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
            "inputCount": 3, "outputCount": 2, "warningsCount": 9, "warningCodes": ["provider-warning"],
            "publicationDataGeneration": 1,
        }]),
        json!(["failure", "failure", {"tag": "UsageStoreError", "code": "busy", "operation": "write"}, {
            "queueDelayMs": null, "sourceId": "claude.usage-limits", "trigger": "manual",
            "changed": false, "domainOutcome": "failed", "servedProjectionChanged": false,
            "failureKind": "source-run-error",
        }]),
        json!(["failure", "failure", {"tag": "LocalHistoryError", "operation": "readText"}, {
            "queueDelayMs": null, "sourceId": "claude.usage-limits", "trigger": "manual",
            "changed": false, "domainOutcome": "failed", "servedProjectionChanged": false,
            "failureKind": "config-invalid",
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
        json!(["degraded", "success", null, {
            "queueDelayMs": null, "sourceId": "claude.usage-limits", "trigger": "manual",
            "changed": false, "domainOutcome": "skipped", "servedProjectionChanged": false,
            "unavailableCode": "input-missing", "inputCount": 3, "outputCount": 1, "warningsCount": 1,
            "warningCodes": ["provider-warning"],
        }]),
    ];
    assert_eq!(told.collect::<Vec<_>>(), expected);
}
