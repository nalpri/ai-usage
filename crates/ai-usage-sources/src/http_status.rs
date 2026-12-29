//! The HTTP status in what a program of a provider prints when it was refused.

use ai_usage_domain::json_input::down_to;
use ai_usage_domain::usage_row::exact_count;
use serde_json::{Number, Value};

/// What was printed, as deep as a status may lie in it. What is below may be nested as deep as it likes.
pub(crate) fn body_of(answer: &str) -> Option<Value> {
    down_to(answer, 2).ok()
}

/// The status that a body holds under one of its usual names: itself, or the part of it that tells of the error. There is
/// none when the number there is a fraction.
pub(crate) fn http_status(body: &Value) -> Option<u16> {
    exact_count(&stated_status(body)?).and_then(|status| u16::try_from(status).ok())
}

/// The number that stands for the status. The first one in the range of a status is it, also a fraction such as `500.5`:
/// what comes after it is not asked, so that a body that cannot be trusted never says that something is not there.
pub(crate) fn stated_status(body: &Value) -> Option<Number> {
    [Some(body), body.get("error"), body.get("response")]
        .into_iter()
        .flatten()
        .flat_map(|part| ["status", "statusCode", "httpStatus", "code"].map(|name| part.get(name)))
        .flatten()
        .find_map(status_of)
}

/// A number, or a text of three digits.
fn status_of(value: &Value) -> Option<Number> {
    let status = match value {
        Value::String(text) if text.len() == 3 && text.bytes().all(|byte| byte.is_ascii_digit()) => {
            text.parse::<u16>().ok()?.into()
        }
        Value::Number(number) => number.clone(),
        Value::String(_) | Value::Null | Value::Bool(_) | Value::Array(_) | Value::Object(_) => return None,
    };
    let is_in_range = status.as_f64().is_some_and(|status| (100.0..=599.0).contains(&status));
    is_in_range.then_some(status)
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
            // Whatever comes after a fraction is not asked.
            (json!({ "status": 500.5, "code": 404 }), None),
            (json!({ "status": 599.5, "code": 404 }), Some(404)),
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
