//! The bounded view, proposed judgments and strict qualification reader against the TypeScript application.

use ai_usage_domain::json_input::from_str;
use ai_usage_domain::json_output::{sha256_hex, stringify, to_string};
use ai_usage_domain::review::EvaluationAuthor;
use ai_usage_domain::vocabulary::Vocabulary as _;
use ai_usage_work::delegation::evaluation::EvaluationInput;
use ai_usage_work::delegation::request::Request;
use ai_usage_work::delegation::stored::{self, StoredQualification};
use ai_usage_work::delegation::view::{project, summarize, summary_json};
use serde_json::{Value, json};

use super::{Decision, JobRefusal, Refusal, Selection, decision_value, instant, qualify, sound, vectors};

const VECTORS: &str = include_str!("../golden/delegation-views.json");
const STEPS: &[&str] = &[
    "scopeFiles",
    "criteria",
    "constraints",
    "excludedRoutes",
    "rationale",
    "verifications",
    "acceptances",
    "automatedChecks",
    "findings",
    "notReviewed",
    "resultChecks",
    "resultLimits",
    "guaranteeControls",
    "guaranteeLimits",
    "evaluationChecks",
    "characters",
];

#[test]
fn every_reachable_cut_occurs_alone_and_after_its_predecessors() {
    let vectors = vectors::all(VECTORS);
    let cuts: Vec<_> = vectors
        .iter()
        .filter(|v| v.kind == "view")
        .map(|v| &v.expected["cuts"])
        .collect();
    for (index, key) in STEPS.iter().enumerate() {
        assert!(cuts.contains(&&json!([key])), "alone: {key}");
        assert!(cuts.contains(&&json!(&STEPS[..=index])), "after the others: {key}");
    }
    assert!(
        vectors
            .iter()
            .filter_map(|v| v.expected["view"].as_str())
            .any(|json| from_str::<Value>(json).unwrap()["request"]["objective"] == "😀")
    );
}

#[test]
fn job_views_and_summaries_are_the_same_bytes() {
    compare_views(&vectors::all(VECTORS));
}

fn compare_views(vectors: &[vectors::Vector]) {
    let mut total = 0;
    for vector in vectors.iter().filter(|v| v.kind == "view") {
        total += 1;
        let d = &vector.document;
        let expected = &vector.expected;
        let now = instant(&d["now"]);
        let reserved = d["reserved"].as_i64().unwrap();
        let result = project(&d["job"], d["evaluations"].as_array().unwrap(), now, reserved);
        if let Some(message) = expected["error"].as_str() {
            assert_eq!(result.unwrap_err().to_string(), message);
            continue;
        }
        let view = result.unwrap();
        let bytes = stringify(&view);
        assert!(i64::try_from(bytes.len()).unwrap() + reserved <= 65536);
        assert_eq!(view["truncation"]["evidence"], 0);
        assert_eq!(bytes, expected["view"].as_str().unwrap(), "view {total}");
        let summary = expected["summary"].as_str().unwrap();
        assert_eq!(summary_json(&view).unwrap(), summary, "summary {total}");
        assert_eq!(stringify(&summarize(&view)), stringify(&from_str(summary).unwrap()));
    }
    assert!(total > 0);
}

#[test]
fn proposals_take_the_author_from_the_edge_and_refuse_every_issue_in_order() {
    compare_proposals(&vectors::all(VECTORS));
}

fn compare_proposals(vectors: &[vectors::Vector]) {
    let mut total = 0;
    for vector in vectors.iter().filter(|v| v.kind == "evaluation") {
        total += 1;
        let d = &vector.document;
        let edge = &d["edge"];
        let author = EvaluationAuthor::parse(edge["author"].as_str().unwrap()).unwrap();
        let result = EvaluationInput::read(&d["value"], author, edge["authorLabel"].as_str());
        let expected = vector.expected.as_str().unwrap();
        let actual = match result {
            Ok(evaluation) => {
                if let Some(label) = &evaluation.author_label {
                    let quoted = label.json().unwrap();
                    assert!(expected.contains(&format!(r#""authorLabel":{quoted},"#)));
                }
                json!({"evaluation": evaluation, "kind": "ok"})
            }
            Err(issues) => json!({"issues": issues, "kind": "invalid"}),
        };
        assert_eq!(
            stringify(&actual),
            stringify(&from_str(expected).unwrap()),
            "proposal {total}"
        );
    }
    assert!(total > 0);
}

#[test]
fn qualifications_are_read_whole_or_refused() {
    compare_qualifications(&vectors::all(VECTORS));
}

fn compare_qualifications(vectors: &[vectors::Vector]) {
    let base = vectors.iter().find(|v| v.kind == "base").unwrap();
    let stored = StoredQualification::read(&base.document).unwrap();
    assert_eq!(stringify(stored.document()), stringify(&base.expected));
    let mut total = 0;
    for vector in vectors.iter().filter(|v| v.kind == "qualification") {
        total += 1;
        let mut document = base.document.clone();
        let changes = vector.document.as_object().unwrap();
        for (path, value) in changes {
            if path == "remove" {
                let (parent, key) = value.as_str().unwrap().rsplit_once('/').unwrap();
                document
                    .pointer_mut(parent)
                    .unwrap()
                    .as_object_mut()
                    .unwrap()
                    .remove(key)
                    .unwrap();
            } else if let Some(member) = document.pointer_mut(path) {
                *member = value.clone();
            } else {
                let (parent, key) = path.rsplit_once('/').unwrap();
                document.pointer_mut(parent).unwrap()[key] = value.clone();
            }
        }
        let actual = StoredQualification::read(&document).map(|q| sha256_hex(&stringify(q.document())));
        assert_eq!(
            json!(actual),
            vector.expected,
            "mutation {total} at {:?}",
            changes.keys().collect::<Vec<_>>()
        );
    }
    assert!(total > 0);
}

#[test]
#[ignore = "needs the dependencies of the TypeScript application"]
fn more_views_from_typescript() {
    let generated = vectors::others("make-delegation-views.js", "100");
    let vectors = vectors::all(&generated);
    compare_views(&vectors);
    compare_proposals(&vectors);
    compare_qualifications(&vectors);
}

#[test]
fn stored_expiry_follows_canonical_text_even_for_signed_years() {
    compare_launches("expiry");
}

#[test]
fn stored_choices_match_every_launch_outcome() {
    compare_launches("stored");
}

fn compare_launches(kind: &str) {
    let vectors = vectors::all(include_str!("../golden/delegation-launches.json"));
    let cases: Vec<_> = vectors.iter().filter(|v| v.kind == kind).collect();
    assert!(!cases.is_empty());
    let mut differences = Vec::new();
    for (index, vector) in cases.iter().enumerate() {
        let d = &vector.document;
        let cited = StoredQualification::read(&d["cited"]);
        let fresh = qualify(&d["fresh"]);
        let digest = Request::read(&d["request"]).unwrap().digest();
        let selection = Selection::read(&d["selection"]).unwrap();
        let actual = decision_value(stored::decide(
            &selection,
            cited.as_ref(),
            &fresh,
            &digest,
            instant(&d["now"]),
        ));
        if stringify(&actual) != stringify(&vector.expected) {
            differences.push(format!(
                "{kind} {index} at {} until {}: expected {}, got {actual}",
                d["now"], d["cited"]["validUntil"], vector.expected
            ));
        }
    }
    assert!(differences.is_empty(), "{}", differences.join("\n"));
    if kind == "stored" {
        for reason in JobRefusal::ALL {
            assert!(
                cases.iter().any(|v| v.expected["reason"] == reason.as_str()),
                "{reason:?}"
            );
        }
        for outcome in ["allowed", "abstained"] {
            assert!(cases.iter().any(|v| v.expected["kind"] == outcome), "{outcome}");
        }
    }
}

#[test]
fn a_launch_reads_back_even_what_this_qualifier_wrote() {
    for (path_length, alternate) in [(300, false), (301, false), (300, true)] {
        let mut question = sound("qualification");
        question["checkout"]["admittedBy"] = json!(format!("/{}", "x".repeat(path_length - 1)));
        if alternate {
            question["declarations"][0]["alternateModels"] = json!(["m".repeat(256)]);
        }
        let made = qualify(&question);
        let id = made.admissible_route_ids.iter().max_by_key(|s| s.len()).unwrap();
        assert_eq!(id.len() > 300, alternate);
        let selection = Selection::read(&json!({"kind":"choice","qualificationId":made.qualification_id,
            "routeId":id,"selectorVersion":"test"}))
        .unwrap();
        let bytes = to_string(&made).unwrap();
        let written: Value = from_str(&bytes).unwrap();
        let read = StoredQualification::read(&written);
        let fresh = qualify(&question);
        let decision = stored::decide(
            &selection,
            read.as_ref(),
            &fresh,
            &made.request.digest,
            made.qualified_at,
        );
        if alternate || path_length > 300 {
            assert!(read.is_none());
            assert!(matches!(
                decision,
                Decision::Refused(Refusal {
                    reason: JobRefusal::QualificationUnknown,
                    ..
                })
            ));
        } else {
            assert_eq!(stringify(read.unwrap().document()), bytes);
            assert!(matches!(decision, Decision::Allowed(_)));
        }
    }
}
