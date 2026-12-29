//! Delegation transitions and the smaller set of columns writable on release.
use crate::reviews::{Assignments, Field, Update, bounded, quoted_prefix};
use ai_usage_domain::{
    json_output::stringify,
    review::{JobRefusal, JobResultKind, JobState},
};
use serde::Deserialize;
use serde_json::{Value, json};

#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
pub struct Patch {
    pub state: Field<JobState>,
    pub started_at: Field<Option<String>>,
    pub executed_scope: Field<Option<Value>>,
    pub guarantee: Field<Option<Value>>,
    pub refusal_reason: Field<Option<JobRefusal>>,
    #[serde(flatten)]
    pub outcome: Outcome,
}

#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
pub struct Outcome {
    pub ended_at: Field<Option<String>>,
    pub exit_code: Field<Option<i64>>,
    pub failure_reason: Field<Option<String>>,
    pub harness_version: Field<Option<String>>,
    pub model_resolved: Field<Option<String>>,
    pub native_session_id: Field<Option<String>>,
    pub pid: Field<Option<i64>>,
    pub result: Field<Option<JobResult>>,
    pub usage: Field<Option<Value>>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct JobResult {
    pub excerpt: Option<String>,
    pub kind: JobResultKind,
    pub review: Option<Value>,
}

impl JobResult {
    fn stored(&self) -> String {
        let excerpt = self
            .excerpt
            .as_deref()
            .map_or_else(|| "null".into(), |s| quoted_prefix(s, 4000));
        let kind = stringify(&json!(self.kind));
        let review = stringify(&json!(self.review));
        format!(r#"{{"excerpt":{excerpt},"kind":{kind},"review":{review}}}"#)
    }
}

impl Assignments for Patch {
    fn apply(&self, u: &mut Update) {
        u.field("started_at", &self.started_at);
        u.json("executed_scope_json", &self.executed_scope);
        u.json("guarantee_json", &self.guarantee);
        if let Field::Set(reason) = self.refusal_reason {
            u.set("refusal_reason", reason.map(|r| r.as_str().to_owned()));
        }
        self.outcome.apply(u);
    }
}

impl Assignments for Outcome {
    fn apply(&self, u: &mut Update) {
        u.field("ended_at", &self.ended_at);
        u.field("exit_code", &self.exit_code);
        u.field("harness_version", &self.harness_version);
        u.field("model_resolved", &self.model_resolved);
        u.field("native_session_id", &self.native_session_id);
        u.field("pid", &self.pid);
        u.json("usage_json", &self.usage);
        if let Field::Set(text) = &self.failure_reason {
            u.set("failure_reason", bounded(text.as_deref(), 2000));
        }
        if let Field::Set(result) = &self.result {
            u.set("result_kind", result.as_ref().map(|r| r.kind.as_str().to_owned()));
            u.set("result_json", result.as_ref().map(JobResult::stored));
        }
    }
}
