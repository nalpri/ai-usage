//! The messages of the protocol: JSON-RPC 2.0, one JSON text on a line.
//!
//! The answers are those of the TypeScript SDK that clients talk to today, to the text of its errors. Where it stays
//! silent, so does [`Message::read`].

use ai_usage_domain::json_input::{self, is_out_of_range};
use ai_usage_domain::json_output::stringify;
use serde::Serialize;
use serde_json::{Map, Value, json};

const MEMBERS: [&str; 4] = ["id", "jsonrpc", "method", "params"];
const LARGEST_INTEGER: f64 = 9_007_199_254_740_991.0;
/// So many levels of a message are read. The answer is the same without the rest: a call whose arguments go deeper has more
/// elements than are taken.
const LEVELS: usize = 100;

/// What a client calls a request: `1` and `"1"` are two of them.
#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(untagged)]
pub(crate) enum RequestId {
    Number(i64),
    Text(String),
}

impl RequestId {
    pub(crate) fn read(value: &Value) -> Option<Self> {
        if let Some(text) = value.as_str() {
            return Some(Self::Text(text.to_owned()));
        }
        let number = value.as_f64()?;
        #[expect(
            clippy::cast_possible_truncation,
            reason = "a whole number that a double holds exactly fits"
        )]
        is_integer(number).then_some(Self::Number(number as i64))
    }
}

/// JavaScript knows one kind of number: `1.0` and `1e0` are 1.
pub(crate) fn is_integer(number: f64) -> bool {
    number.fract() == 0.0 && number.abs() <= LARGEST_INTEGER
}

pub(crate) struct Message {
    /// Only a request has one, and only a request is answered.
    pub(crate) id: Option<RequestId>,
    pub(crate) method: String,
    /// An object, if there are any.
    pub(crate) params: Option<Value>,
}

impl Message {
    /// A request or a notification. Everything else is nothing: a text that is no JSON, a batch, an answer to a request
    /// that nobody sent, a member that the protocol does not know.
    pub(crate) fn read(line: &[u8]) -> Option<Self> {
        let message = json_input::down_to(&String::from_utf8_lossy(line), LEVELS).ok()?;
        let members = object(&message)?;
        let is_known = |name: &String| MEMBERS.contains(&name.as_str());
        if !members.keys().all(is_known) || message["jsonrpc"] != "2.0" {
            return None;
        }
        let id = match members.get("id") {
            Some(id) => Some(RequestId::read(id)?),
            None => None,
        };
        let params = members.get("params");
        if params.is_some_and(|params| !object(params).is_some_and(has_valid_meta)) {
            return None;
        }
        Some(Self {
            id,
            method: message["method"].as_str()?.to_owned(),
            params: params.cloned(),
        })
    }
}

/// The members of an object. A number out of range is held as an object, and is none.
pub(crate) fn object(value: &Value) -> Option<&Map<String, Value>> {
    value.as_object().filter(|_| !is_out_of_range(value))
}

fn has_valid_meta(params: &Map<String, Value>) -> bool {
    let Some(meta) = params.get("_meta") else {
        return true;
    };
    let is_token = |token: &Value| RequestId::read(token).is_some();
    let names_a_task = |task: &Value| task["taskId"].is_string();
    object(meta).is_some_and(|meta| {
        meta.get("progressToken").is_none_or(is_token)
            && meta
                .get("io.modelcontextprotocol/related-task")
                .is_none_or(names_a_task)
    })
}

/// The codes of JSON-RPC that are told.
#[derive(Clone, Copy)]
pub(crate) enum ErrorCode {
    MethodNotFound = -32601,
    InvalidParams = -32602,
    Internal = -32603,
}

pub(crate) struct Failure {
    code: ErrorCode,
    message: String,
    data: Option<Value>,
}

impl Failure {
    pub(crate) fn new(code: ErrorCode, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
            data: None,
        }
    }

    pub(crate) fn with_data(self, data: Value) -> Self {
        Self {
            data: Some(data),
            ..self
        }
    }
}

/// The line that answers a request. A result is JSON already.
pub(crate) fn answer(id: &RequestId, outcome: Result<String, Failure>) -> Vec<u8> {
    let mut line = match outcome {
        Ok(result) => format!(
            r#"{{"result":{result},"jsonrpc":"2.0","id":{}}}"#,
            stringify(&json!(id))
        ),
        Err(Failure { code, message, data }) => {
            let mut error = json!({ "code": code as i32, "message": message });
            if let Some(data) = data {
                error["data"] = data;
            }
            stringify(&json!({ "jsonrpc": "2.0", "id": id, "error": error }))
        }
    };
    line.push('\n');
    line.into_bytes()
}
