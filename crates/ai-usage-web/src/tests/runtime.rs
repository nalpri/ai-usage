//! `runtime.reportPerfEnabled`. The words of the TypeScript application for the same requests are compared in
//! `tests/compare/report.js`.

use serde_json::json;

use super::*;

const MEASURED: &str = "/api/v1/runtime/reportPerfEnabled";

#[tokio::test]
async fn a_page_is_told_whether_the_server_measures() {
    let store = || Store::new(&golden(), "varied");
    for (server, is_measured) in [
        (Server::of(store()).await, false),
        (Server::measured(store()).await, true),
    ] {
        let (status, headers, body) = answer_of(server.post(MEASURED, "{}")).await;
        assert_eq!((status, body), (StatusCode::OK, json!(is_measured)));
        assert_eq!(headers["content-type"], "application/json");
        let (status, _, body) = answer_of(server.post(MEASURED, r#"{"more":1}"#)).await;
        assert_eq!((status, code_of(&body)), (StatusCode::BAD_REQUEST, "BAD_REQUEST"));
    }
}
