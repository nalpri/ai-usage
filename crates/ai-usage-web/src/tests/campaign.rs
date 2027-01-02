//! The names of campaigns. `tests/golden/campaign-labels.js` says how the TypeScript application answered.

use std::fs::{self, Permissions};
use std::os::unix::fs::{PermissionsExt as _, symlink};
use std::path::Path;

use ai_usage_config::files::ConfigFiles;
use ai_usage_domain::json_output::sha256_hex;
use axum::http::StatusCode;
use serde_json::{Value, json};
use tempfile::TempDir;

use super::{Server, answer_of};

const LABELS: &str = "/api/v1/campaign/labelOverrides";

/// What the configuration file of an exchange holds. A long list is told by what it repeats.
pub(super) fn text_of(exchange: &Value) -> Option<String> {
    let Some(count) = exchange["count"].as_u64() else {
        return exchange["text"].as_str().map(str::to_owned);
    };
    let labels: Vec<Value> = (0..count)
        .map(|index| json!({"campaignKey": format!("campaign-{index}"), "label": exchange["label"]}))
        .collect();
    Some(json!({ "campaignLabelOverrides": labels }).to_string())
}

pub(super) fn save(files: &ConfigFiles, text: &str) {
    write_private(&files.home_config(), text);
}

/// Writes a file that only its owner reads, in a directory of the same kind.
pub(super) fn write_private(file: &Path, text: &str) {
    fs::create_dir_all(file.parent().unwrap()).unwrap();
    fs::set_permissions(file.parent().unwrap(), Permissions::from_mode(0o700)).unwrap();
    fs::write(file, text).unwrap();
    fs::set_permissions(file, Permissions::from_mode(0o600)).unwrap();
}

#[tokio::test]
async fn saved_names_are_told_as_the_typescript_application_tells_them() {
    let home = TempDir::new().unwrap();
    let files = ConfigFiles::new(home.path(), Path::new("/no-installation"));
    // One server for all: each request sees what the file says by then.
    let server = Server::of_configuration(files.clone()).await;
    let golden: Value = serde_json::from_str(include_str!("../../tests/golden/campaign-labels.json")).unwrap();
    for exchange in golden.as_array().unwrap() {
        let name = &exchange["name"];
        if let Some(text) = text_of(exchange) {
            save(&files, &text);
        }
        let (status, _, body) = answer_of(server.post(LABELS, "{}")).await;
        assert_eq!(status.as_u16(), exchange["status"], "{name}: {body}");
        server.told.assert(LABELS, exchange, &name.to_string());
        if let Some(expected) = exchange.get("answer") {
            assert_eq!(body, *expected, "{name}");
        } else {
            assert_eq!(body.to_string().len(), exchange["bytes"], "{name}");
            assert_eq!(sha256_hex(&body.to_string()), exchange["digest"], "{name}");
        }
    }
}

#[tokio::test]
async fn names_are_those_of_the_home_and_never_of_the_installation() {
    let home = TempDir::new().unwrap();
    let installation = TempDir::new().unwrap();
    let files = ConfigFiles::new(home.path(), installation.path());
    let named = |label: &str| json!({ "campaignLabelOverrides": [{ "campaignKey": "one", "label": label }] });
    fs::write(files.installation_config(), named("Of the installation").to_string()).unwrap();
    let server = Server::of_configuration(files.clone()).await;
    let (status, _, body) = answer_of(server.post(LABELS, "{}")).await;
    assert_eq!(
        (status, body),
        (StatusCode::OK, json!({ "campaignLabelOverrides": [] }))
    );
    save(&files, &named("Of the home").to_string());
    let (status, _, body) = answer_of(server.post(LABELS, "{}")).await;
    assert_eq!((status, body), (StatusCode::OK, named("Of the home")));
}

#[tokio::test]
async fn a_file_that_is_somewhere_else_is_not_followed() {
    let home = TempDir::new().unwrap();
    let files = ConfigFiles::new(home.path(), Path::new("/no-installation"));
    save(&files, "{}");
    let elsewhere = home.path().join("config.json");
    fs::rename(files.home_config(), &elsewhere).unwrap();
    symlink(&elsewhere, files.home_config()).unwrap();
    let (status, _, body) = answer_of(Server::of_configuration(files).await.post(LABELS, "{}")).await;
    assert_eq!(status, StatusCode::INTERNAL_SERVER_ERROR);
    assert_eq!(body["error"]["code"], "Unavailable");
}
