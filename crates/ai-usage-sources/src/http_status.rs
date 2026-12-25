//! The HTTP status in what a program of a provider prints when it was refused.

use ai_usage_domain::usage_row::exact_count;
use serde_json::Value;

/// The status that a body holds under one of its usual names: itself, or the part of it that tells of the error.
pub(crate) fn http_status(body: &Value) -> Option<u16> {
    [Some(body), body.get("error"), body.get("response")]
        .into_iter()
        .flatten()
        .flat_map(|part| ["status", "statusCode", "httpStatus", "code"].map(|name| part.get(name)))
        .flatten()
        .find_map(status_of)
}

/// A number, or a text of three digits.
fn status_of(value: &Value) -> Option<u16> {
    let status = match value {
        Value::String(text) if text.len() == 3 && text.bytes().all(|byte| byte.is_ascii_digit()) => text.parse().ok(),
        Value::Number(number) => exact_count(number).and_then(|status| u16::try_from(status).ok()),
        Value::String(_) | Value::Null | Value::Bool(_) | Value::Array(_) | Value::Object(_) => None,
    };
    status.filter(|status| (100..=599).contains(status))
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn a_status_has_one_of_its_usual_names() {
        for (body, expected) in [
            (json!({ "status": "404", "code": 500 }), Some(404)),
            (json!({ "status": "gone", "statusCode": 401 }), Some(401)),
            (
                json!({ "error": { "code": 403 }, "response": { "status": 404 } }),
                Some(403),
            ),
            (json!({ "response": { "httpStatus": "599" } }), Some(599)),
            (json!({ "status": 401.0 }), Some(401)),
            (json!({ "status": 4.04e2 }), Some(404)),
            (json!({ "status": 99 }), None),
            (json!({ "status": 600 }), None),
            (json!({ "status": "0404" }), None),
            (json!({ "status": "+40" }), None),
            (json!({ "message": "Not Found" }), None),
            (json!([404]), None),
            (json!(null), None),
        ] {
            assert_eq!(http_status(&body), expected, "{body}");
        }
    }
}
