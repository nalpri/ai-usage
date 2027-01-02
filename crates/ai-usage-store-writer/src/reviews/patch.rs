//! A late outcome can fill in execution facts without changing the state or the launch scope.
use super::{Assignments, Field, Update, bounded};
use ai_usage_domain::{
    json_output::stringify,
    review::{AttemptResultKind, AttemptState},
};
use serde::Deserialize;
use serde_json::{Value, json};

#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
pub struct Patch {
    pub state: Field<AttemptState>,
    pub started_at: Field<Option<String>>,
    pub scope: Field<Option<Value>>,
    pub guarantee: Field<Option<Value>>,
    #[serde(flatten)]
    pub outcome: Outcome,
}

#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
pub struct Outcome {
    pub duration_ms: Field<Option<i64>>,
    pub ended_at: Field<Option<String>>,
    pub exit_code: Field<Option<i64>>,
    pub failure_reason: Field<Option<String>>,
    pub native_session_id: Field<Option<String>>,
    pub native_turn_id: Field<Option<String>>,
    pub num_turns: Field<Option<i64>>,
    pub pid: Field<Option<i64>>,
    pub result_excerpt: Field<Option<String>>,
    pub result_kind: Field<Option<AttemptResultKind>>,
    pub stop_confirmed_at: Field<Option<String>>,
    pub stop_requested_at: Field<Option<String>>,
    pub validations: Field<Vec<String>>,
}

impl Assignments for Patch {
    fn apply(&self, u: &mut Update) {
        u.field("started_at", &self.started_at);
        u.json("scope_json", &self.scope);
        u.json("guarantee_json", &self.guarantee);
        self.outcome.apply(u);
    }
}

impl Assignments for Outcome {
    fn apply(&self, u: &mut Update) {
        u.field("duration_ms", &self.duration_ms);
        u.field("ended_at", &self.ended_at);
        u.field("exit_code", &self.exit_code);
        u.field("native_session_id", &self.native_session_id);
        u.field("native_turn_id", &self.native_turn_id);
        u.field("num_turns", &self.num_turns);
        u.field("pid", &self.pid);
        u.field("stop_confirmed_at", &self.stop_confirmed_at);
        u.field("stop_requested_at", &self.stop_requested_at);
        if let Field::Set(text) = &self.failure_reason {
            u.set("failure_reason", bounded(text.as_deref(), 512));
        }
        if let Field::Set(text) = &self.result_excerpt {
            u.set("result_excerpt", bounded(text.as_deref(), 4000));
        }
        if let Field::Set(kind) = self.result_kind {
            u.set("result_kind", kind.map(|k| k.as_str().to_owned()));
        }
        if let Field::Set(values) = &self.validations {
            u.set("validations_json", stringify(&json!(&values[..values.len().min(32)])));
        }
    }
}
