//! One task by itself, with its Sessions and its history.

use ai_usage_domain::work_reading as reading;
use ai_usage_domain::work_thread as thread;
use ai_usage_domain::work_thread::is_id;
use serde::Serialize;
use serde_json::{Map, Value};
use utoipa::ToSchema;

use super::{NativeRequest, PullRequestStep, Task, TaskLink, TaskReference, WorkSource, texts};
use crate::choice::choice;
use crate::number::{Amount, Count};
use crate::operation::{Access, Operation};
use crate::reader::Reader;
use crate::refusal::Family;
use crate::request::{Issue, Request};
use crate::text::Instant;
use crate::word::Word;

type EventKind = Word<thread::EventKind>;
type FollowState = Word<thread::FollowState>;
type StartedBy = Word<reading::StartedBy>;

/// One task by itself.
#[derive(Clone, Copy, Debug)]
pub struct Detail;

impl Operation for Detail {
    const ID: &'static str = "workThreads.detail";
    const SUMMARY: &'static str = "One task with its Sessions and its history, or null when there is no such task.";
    const ACCESS: Access = Access::Query;
    const FAMILIES: &'static [(Family, u16)] = &[(Family::Unavailable, 500)];

    type Request = TaskDetailRequest;
    type Answer = FoundTask;
}

#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TaskDetailRequest {
    /// A UUID in lower case.
    #[schema(pattern = "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")]
    pub thread_id: String,
}

impl Request for TaskDetailRequest {
    const NO_OBJECT: &'static str = "Expected object";

    fn of_members(mut members: Map<String, Value>) -> Result<Self, Vec<Issue>> {
        let mut reader = Reader::default();
        reader.known(&members, &["threadId"]);
        let thread_id = reader.member(&mut members, "threadId", |reader, value| {
            let id = value.as_str().filter(|id| is_id(id)).map(str::to_owned);
            id.or_else(|| reader.reject("Expected a UUID."))
        });
        reader.finish(thread_id.map(|thread_id| Self { thread_id }))
    }
}

/// Null when there is no task with this identity.
#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(transparent)]
pub struct FoundTask(pub Option<TaskDetail>);

#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TaskDetail {
    /// The task that this one is combined into. It still reads as if it were alone.
    #[schema(required)]
    pub combined_into: Option<TaskReference>,
    /// What it was linked to, the last one that was detached first.
    #[schema(max_items = 64)]
    pub detached_links: Vec<TaskLink>,
    /// The linked Sessions, the one that began last first.
    #[schema(max_items = 100)]
    pub episodes: Vec<TaskSession>,
    /// The entries of its history, the oldest one first.
    #[schema(max_items = 500)]
    pub events: Vec<TaskEvent>,
    /// What happened to its pull requests, the oldest one first.
    #[schema(max_items = 192)]
    pub fact_events: Vec<PullRequestEvent>,
    /// The moment for which the task is read.
    pub generated_at: Instant,
    pub row: Task,
    /// The entries of its history that cannot be read.
    pub skipped_events: Count,
    #[schema(max_items = 4)]
    pub sources: Vec<WorkSource>,
}

/// What one Session did for a task. It and all below it are at most a hundred.
#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TaskSession {
    /// How long the model worked, in milliseconds.
    #[schema(required)]
    pub active_ms: Option<Amount>,
    /// The Sessions that it started.
    #[schema(max_items = 20, no_recursion)]
    pub children: Vec<Self>,
    #[schema(required)]
    pub ended_at: Option<Instant>,
    #[schema(required, max_length = 1000)]
    pub first_prompt: Option<String>,
    #[schema(min_length = 1, max_length = 640)]
    pub harness: String,
    /// No source tells it today, so this is null.
    #[schema(required, max_length = 1000)]
    pub last_instruction: Option<String>,
    /// The Session that started it.
    #[schema(required)]
    pub launched_by: Option<SessionStarter>,
    #[schema(min_length = 1, max_length = 640)]
    pub link_key: String,
    #[schema(min_length = 1, max_length = 640)]
    pub machine_id: String,
    #[schema(max_items = 64)]
    pub native_requests: Vec<NativeRequest>,
    #[schema(required)]
    pub origin: Option<StartedBy>,
    #[schema(required, min_length = 1, max_length = 640)]
    pub project_label: Option<String>,
    /// What it still waits for, in one text.
    #[schema(required, max_length = 1000)]
    pub question: Option<String>,
    /// The start of what it reported last.
    #[schema(required, max_length = 1000)]
    pub result: Option<String>,
    pub resume: SessionResume,
    /// Whether it is at work. No source tells it today, so this is null.
    #[schema(required)]
    pub running: Option<bool>,
    #[schema(min_length = 1, max_length = 640)]
    pub source_session_id: String,
    /// The milliseconds between its start and its end.
    #[schema(required)]
    pub span_ms: Option<Count>,
    pub started_at: Instant,
    #[schema(required, max_length = 1000)]
    pub title: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct SessionStarter {
    #[schema(min_length = 1, max_length = 640)]
    pub harness: String,
    #[schema(required, max_length = 1000)]
    pub title: Option<String>,
}

choice!(
    /// How the operator goes on with a Session in a terminal.
    SessionResume by "kind" {
        "cli-resume" => Command(ResumeCommand),
        "none" => None(NoResume),
    }
);

#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct ResumeCommand {
    #[schema(min_length = 1, max_length = 4096)]
    pub command: String,
    /// The directory in which the harness finds the Session. Null when no source names it.
    #[schema(required, min_length = 1, max_length = 4096)]
    pub cwd: Option<String>,
    #[schema(inline)]
    pub kind: CliResume,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "kebab-case")]
pub enum CliResume {
    CliResume,
}

#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct NoResume {
    #[schema(inline)]
    pub kind: NoCommand,
    /// Why, as a sentence.
    #[schema(min_length = 1, max_length = 512)]
    pub reason: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "kebab-case")]
pub enum NoCommand {
    None,
}

/// One entry of the history of a task.
#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TaskEvent {
    /// What the operator saw undone and accepted when the task ended.
    #[schema(schema_with = texts::<16, 512>)]
    pub acknowledged_remainders: Vec<String>,
    pub at: Instant,
    pub event_id: String,
    #[schema(required)]
    pub from_state: Option<FollowState>,
    pub kind: EventKind,
    #[schema(required, min_length = 1, max_length = 640)]
    pub link_key: Option<String>,
    #[schema(required, min_length = 1, max_length = 2000)]
    pub reason: Option<String>,
    /// The task that it happened to. That is another one when it happened to a task that is combined into this one.
    pub thread_id: String,
    #[schema(required)]
    pub to_state: Option<FollowState>,
}

/// Something that happened to a pull request, by the date that GitHub gives.
#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct PullRequestEvent {
    /// Who did it, when GitHub says so.
    #[schema(required, min_length = 1, max_length = 640)]
    pub actor: Option<String>,
    pub at: Instant,
    /// The key of the link to it.
    #[schema(min_length = 1, max_length = 640)]
    pub key: String,
    pub kind: PullRequestStep,
    /// `PR #12`
    #[schema(min_length = 1, max_length = 640)]
    pub label: String,
    #[schema(required, max_length = 1000)]
    pub title: Option<String>,
}
