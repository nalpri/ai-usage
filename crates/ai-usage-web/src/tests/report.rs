//! The current revision of the report. `tests/golden/report.js` says how the TypeScript application answered.

use ai_usage_domain::json_output::{canonical, sha256_hex};
use axum::http::StatusCode;
use serde_json::{Value, json};
use tempfile::TempDir;

use super::{Server, Store, answer_of};
use crate::announcements::tests::reader;

fn sessions() -> Value {
    serde_json::from_str(include_str!("../../tests/golden/sessions.json")).unwrap()
}

#[tokio::test]
async fn the_current_revision_is_told_as_the_typescript_application_tells_it() {
    let sessions = sessions();
    let golden: Value = serde_json::from_str(include_str!("../../tests/golden/report.json")).unwrap();
    for exchange in golden["exchanges"].as_array().unwrap() {
        let mut store = Store::new(&sessions, exchange["store"].as_str().unwrap());
        if let Some(name) = exchange["change"].as_str() {
            let changes = golden["changes"].as_array().unwrap();
            let change = changes.iter().find(|change| change["name"] == name).unwrap();
            store = store.change(change["statement"].as_str().unwrap());
        }
        let server = Server::of(store).await;
        let path = format!("/api/v1/report/{}", exchange["operation"].as_str().unwrap());
        let question = exchange["question"].as_str().unwrap();
        let (status, _, body) = answer_of(server.post(&path, question)).await;
        let context = format!("{}: {path} {question}", exchange["change"]);
        assert_eq!(status.as_u16(), exchange["status"], "{context}: {body}");
        server.told.assert(&path, exchange, &context);
        if let Some(expected) = exchange.get("answer") {
            assert_eq!(canonical(&body), canonical(expected), "{context}");
        } else {
            assert_eq!(body["bootstrap"]["truncation"], exchange["truncation"], "{context}");
            assert_eq!(canonical(&body).len(), exchange["bytes"], "{context}");
            assert_eq!(sha256_hex(&canonical(&body)), exchange["digest"], "{context}");
        }
    }
}

#[tokio::test]
async fn a_revision_that_is_named_has_the_support_of_the_current_one() {
    let server = Server::of(Store::new(&sessions(), "varied")).await;
    let (_, _, current) = answer_of(server.post("/api/v1/report/revisionBootstrap", "{}")).await;
    let support = async |revision: &str| {
        let question = json!({ "revision": revision }).to_string();
        answer_of(server.post("/api/v1/report/focusedSupport", &question)).await
    };
    let (status, _, body) = support("revision-current").await;
    assert_eq!(status, StatusCode::OK);
    let data = &current["bootstrap"];
    let fingerprint = &data["requestFingerprint"];
    assert_eq!(
        body,
        json!({ "data": data, "ok": true, "requestFingerprint": fingerprint, "revision": "revision-current" })
    );
    let (status, _, body) = support("revision-gone").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["ok"], false);
    assert_eq!(body["error"]["tag"], "RevisionExpired");
}

#[tokio::test]
async fn a_machine_without_a_store_has_no_report() {
    let directory = TempDir::new().unwrap();
    let missing = directory.path().join("usage-store.sqlite");
    let server = Server::start(missing.clone(), reader("http://127.0.0.1:1/", || 0)).await;
    for operation in ["revisionManifest", "revisionBootstrap"] {
        let (status, _, body) = answer_of(server.post(&format!("/api/v1/report/{operation}"), "{}")).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(
            body,
            json!({
                "error": {
                    "message": "Report data is unavailable.",
                    "reason": "no-store",
                    "tag": "RevisionUnavailable",
                },
                "ok": false,
                "requestFingerprint": "report-manifest:v1:{}",
            })
        );
    }
    // Reading makes no store.
    assert!(!missing.exists());
}
