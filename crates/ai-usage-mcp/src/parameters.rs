//! What the SDK requires of the parameters of a request. Its errors repeat the issues that its schemas find, so they are
//! found here in the same order and words.

use ai_usage_domain::json_input::{in_order, is_out_of_range};
use serde_json::{Value, json};

use crate::message::object;

pub(crate) enum Shape {
    Text,
    Number,
    Boolean,
    /// An object with any members, each of them of this shape if there is one.
    Record(Option<&'static Self>),
    OneOf(&'static [&'static str]),
    List(&'static Self),
    /// These members, and any others beside them. The name of one that may be missing ends in `?`.
    Object(&'static [(&'static str, Self)]),
    /// Both, and each finds issues of its own.
    Both(&'static [Self; 2]),
}

use Shape::{Boolean, Both, List, Number, Object, OneOf, Record, Text};

const ANYTHING: Shape = Record(None);

pub(crate) const INITIALIZE: Shape = Object(&[
    ("protocolVersion", Text),
    (
        "capabilities",
        Object(&[
            ("experimental?", Record(Some(&ANYTHING))),
            ("sampling?", Object(&[("context?", ANYTHING), ("tools?", ANYTHING)])),
            ("elicitation?", Both(&[ELICITATION, ANYTHING])),
            ("roots?", Object(&[("listChanged?", Boolean)])),
            (
                "tasks?",
                Object(&[("list?", ANYTHING), ("cancel?", ANYTHING), ("requests?", TASK_REQUESTS)]),
            ),
            ("extensions?", Record(Some(&ANYTHING))),
        ]),
    ),
    (
        "clientInfo",
        Object(&[
            ("name", Text),
            ("title?", Text),
            ("icons?", List(&ICON)),
            ("version", Text),
            ("websiteUrl?", Text),
            ("description?", Text),
        ]),
    ),
]);

const ELICITATION: Shape = Object(&[
    ("form?", Both(&[Object(&[("applyDefaults?", Boolean)]), ANYTHING])),
    ("url?", ANYTHING),
]);

const TASK_REQUESTS: Shape = Object(&[
    ("sampling?", Object(&[("createMessage?", ANYTHING)])),
    ("elicitation?", Object(&[("create?", ANYTHING)])),
]);

const ICON: Shape = Object(&[
    ("src", Text),
    ("mimeType?", Text),
    ("sizes?", List(&Text)),
    ("theme?", OneOf(&["light", "dark"])),
]);

pub(crate) const LIST_TOOLS: Shape = Object(&[("cursor?", Text)]);

pub(crate) const CALL_TOOL: Shape = Object(&[
    ("task?", Object(&[("ttl?", Number)])),
    ("name", Text),
    ("arguments?", ANYTHING),
]);

/// What is wrong with the parameters, as the text of an error. Nothing is wrong when there is no text.
pub(crate) fn complaint(shape: &Shape, params: Option<&Value>) -> Option<String> {
    let mut issues = Vec::new();
    find_issues(shape, params, &mut vec![json!("params")], &mut issues);
    if issues.is_empty() {
        return None;
    }
    // These texts hold no number that JavaScript writes otherwise.
    serde_json::to_string_pretty(&issues).ok()
}

fn find_issues(shape: &Shape, value: Option<&Value>, path: &mut Vec<Value>, issues: &mut Vec<Value>) {
    let expected = match shape {
        Text if value.is_some_and(Value::is_string) => return,
        Text => "string",
        Number if value.is_some_and(Value::is_number) => return,
        Number => "number",
        Boolean if value.is_some_and(Value::is_boolean) => return,
        Boolean => "boolean",
        Record(member) => {
            if let Some(members) = value.and_then(object) {
                for (name, value) in in_order(members) {
                    if let Some(member) = member {
                        path.push(json!(name));
                        find_issues(member, Some(value), path, issues);
                        path.pop();
                    }
                }
                return;
            }
            "record"
        }
        OneOf(words) => {
            if !value.and_then(Value::as_str).is_some_and(|word| words.contains(&word)) {
                let options: Vec<String> = words.iter().map(|word| format!("\"{word}\"")).collect();
                let message = format!("Invalid option: expected one of {}", options.join("|"));
                issues.push(json!({ "code": "invalid_value", "values": words, "path": path, "message": message }));
            }
            return;
        }
        List(item) => {
            if let Some(items) = value.and_then(Value::as_array) {
                for (index, value) in items.iter().enumerate() {
                    path.push(json!(index));
                    find_issues(item, Some(value), path, issues);
                    path.pop();
                }
                return;
            }
            "array"
        }
        Object(shapes) => {
            if let Some(members) = value.and_then(object) {
                for (name, shape) in *shapes {
                    let optional = name.strip_suffix('?');
                    let name = optional.unwrap_or(name);
                    let value = members.get(name);
                    if value.is_some() || optional.is_none() {
                        path.push(json!(name));
                        find_issues(shape, value, path, issues);
                        path.pop();
                    }
                }
                return;
            }
            "object"
        }
        Both(shapes) => {
            for shape in *shapes {
                find_issues(shape, value, path, issues);
            }
            return;
        }
    };
    let message = format!("Invalid input: expected {expected}, received {}", kind_of(value));
    issues.push(json!({ "expected": expected, "code": "invalid_type", "path": path, "message": message }));
}

fn kind_of(value: Option<&Value>) -> &'static str {
    match value {
        None => "undefined",
        Some(Value::Null) => "null",
        Some(Value::Bool(_)) => "boolean",
        Some(Value::Number(_)) => "number",
        Some(Value::String(_)) => "string",
        Some(Value::Array(_)) => "array",
        Some(number @ Value::Object(_)) if is_out_of_range(number) => "Infinity",
        Some(Value::Object(_)) => "object",
    }
}
