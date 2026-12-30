//! What a person does to a task. The counterpart of `WorkThreadCommandSchema` in
//! `packages/report-core/src/work-thread.ts`, whose words tell what is wrong with a command.

use std::collections::HashSet;

use ai_usage_domain::instant::Instant;
use ai_usage_domain::quota::instant::instant_ms;
use ai_usage_domain::text::{is_blank, is_longer};
use ai_usage_domain::vocabulary::Vocabulary;
use ai_usage_domain::work_command::{self as domain, FollowStateChange, WorkThreadCommand, WorkThreadFailure};
use ai_usage_domain::work_link::{LinkKey, MAX_KEY};
use ai_usage_domain::work_thread::{
    self as thread, MAX_ACKNOWLEDGED, MAX_COMBINED, MAX_LINKS, MAX_NOTE, MAX_OBJECTIVE, MAX_REASON, MAX_TITLE,
    MAX_WAITING_FOR, is_id,
};
use serde::{Deserialize as _, Serialize};
use serde_json::{Map, Value};
use utoipa::ToSchema;
use utoipa::openapi::schema::{ArrayBuilder, ObjectBuilder, SchemaType, Type};

use super::{TaskWait, texts};
use crate::choice::{Is, choice};
use crate::number::{Count, MAXIMUM_COUNT};
use crate::operation::{Access, Operation};
use crate::reader::Reader;
use crate::refusal::Family;
use crate::request::{Issue, Request};
use crate::word::Word;

type FollowState = Word<thread::FollowState>;
type LinkKind = Word<thread::LinkKind>;
type TaskIntent = Word<thread::TaskIntent>;
type Failure = Word<WorkThreadFailure>;

/// Does something to a task. The engine does it, once for each identity of a command.
#[derive(Clone, Copy, Debug)]
pub struct Command;

impl Operation for Command {
    const ID: &'static str = "workThreads.command";
    const SUMMARY: &'static str = "Writes a task or changes one, and says what it is then or why it stays as it was. The same command again \
         changes nothing more.";
    const ACCESS: Access = Access::Mutation;
    const FAMILIES: &'static [(Family, u16)] = &[
        (Family::Forbidden, 500),
        (Family::InvalidInput, 500),
        (Family::Unavailable, 503),
    ];

    type Request = TaskCommand;
    type Answer = TaskChange;
}

/// A UUID in lower case.
fn identity() -> ObjectBuilder {
    ObjectBuilder::new()
        .schema_type(Type::String)
        .pattern(Some("^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$"))
        .description(Some("A UUID in lower case."))
}

/// The task that an answer is about.
fn identity_or_null() -> ObjectBuilder {
    identity()
        .schema_type(or_null(Type::String))
        .description(Some("Null for a command about an issue that nobody follows yet."))
}

/// The revision of a task, as it was when the person saw it.
fn revision() -> ObjectBuilder {
    ObjectBuilder::new()
        .schema_type(Type::Integer)
        .minimum(Some(1))
        .maximum(Some(MAXIMUM_COUNT))
}

/// The revision of a task that stayed as it was.
fn revision_or_null() -> ObjectBuilder {
    revision().schema_type(or_null(Type::Integer)).description(Some(
        "The revision that the task has. Null when there is no such task, or when the command names none.",
    ))
}

/// The same as [`texts`], for a member that may be null.
pub(crate) fn texts_or_null<const ITEMS: usize, const UNITS: usize>() -> ArrayBuilder {
    ArrayBuilder::from(texts::<ITEMS, UNITS>()).schema_type(or_null(Type::Array))
}

fn or_null(of: Type) -> SchemaType {
    SchemaType::from_iter([of, Type::Null])
}

/// Declares the commands: a type for each, which has an identity, its name and members of its own.
macro_rules! commands {
    ($(
        $(#[$documentation:meta])*
        $value:literal => $variant:ident($name:ident of $op:ident) { $($(#[$attribute:meta])* $member:ident: $type:ty),* $(,)? }
    )+) => {
        choice!(
            /// Something that a person does to a task.
            TaskCommand by "op" { $($value => $variant($name)),+ }
        );

        $(
            $(#[$documentation])*
            #[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
            #[serde(rename_all = "camelCase", deny_unknown_fields)]
            pub struct $name {
                #[schema(schema_with = identity)]
                pub command_id: String,
                #[schema(inline)]
                pub op: $op,
                $($(#[$attribute])* pub $member: $type,)*
            }

            #[derive(Clone, Copy, Debug, PartialEq, Serialize, ToSchema)]
            #[serde(rename_all = "kebab-case")]
            pub enum $op {
                $variant,
            }
        )+
    };
}

commands! {
    /// Writes a new task.
    "create" => Create(NewTask of NewTaskOp) {
        intent: Option<TaskIntent>,
        #[schema(max_items = 64)]
        links: Option<Vec<NewLink>>,
        #[schema(min_length = 1, max_length = 512)]
        objective: Option<String>,
        #[schema(min_length = 1, max_length = 200)]
        project_label: Option<String>,
        #[schema(min_length = 1, max_length = 200)]
        title: String,
    }
    /// Follows a task, waits for something, or ends it.
    "set-follow-state" => SetFollowState(TaskFollowState of TaskFollowStateOp) {
        /// What the person saw undone and accepts.
        #[schema(schema_with = texts_or_null::<16, 512>)]
        acknowledged_remainders: Option<Vec<String>>,
        #[schema(schema_with = revision)]
        expected_revision: Count,
        #[schema(min_length = 1, max_length = 512)]
        reason: Option<String>,
        #[schema(schema_with = identity)]
        thread_id: String,
        to: FollowState,
        /// Only for a task that waits, as the next one is.
        #[schema(min_length = 1, max_length = 256)]
        waiting_for: Option<String>,
        #[schema(value_type = Option<TaskWait>)]
        waiting_on: Option<thread::Wait>,
    }
    /// Links a task to something outside.
    "link" => Link(LinkTask of LinkTaskOp) {
        /// In the form of its kind.
        #[schema(min_length = 1, max_length = 640)]
        key: String,
        kind: LinkKind,
        #[schema(schema_with = identity)]
        thread_id: String,
    }
    /// Takes a link away.
    "detach-link" => DetachLink(DetachTaskLink of DetachTaskLinkOp) {
        #[schema(schema_with = identity)]
        link_id: String,
        #[schema(schema_with = identity)]
        thread_id: String,
    }
    /// Takes a Session away, also one that nobody linked by hand.
    "detach-session" => DetachSession(DetachTaskSession of DetachTaskSessionOp) {
        #[schema(min_length = 1, max_length = 640)]
        key: String,
        #[schema(schema_with = identity)]
        thread_id: String,
    }
    /// Notes something with a task, or takes its note away.
    "set-note" => SetNote(NoteTask of NoteTaskOp) {
        #[schema(min_length = 1, max_length = 2000)]
        note: Option<String>,
        #[schema(schema_with = identity)]
        thread_id: String,
    }
    /// Gives a task another title.
    "rename" => Rename(RenameTask of RenameTaskOp) {
        #[schema(schema_with = identity)]
        thread_id: String,
        #[schema(min_length = 1, max_length = 200)]
        title: String,
    }
    /// Joins the tasks that follow one issue of Jira into one of them.
    "combine" => Combine(CombineTasks of CombineTasksOp) {
        /// As they were when the person saw them, the one that stays among them.
        #[schema(min_items = 2, max_items = 8)]
        participants: Vec<CombinedTask>,
        #[schema(schema_with = identity)]
        thread_id: String,
        #[schema(min_length = 1, max_length = 640)]
        ticket_key: String,
    }
    /// Gives back the tasks that were joined into this one.
    "separate" => Separate(SeparateTask of SeparateTaskOp) {
        #[schema(schema_with = revision)]
        expected_revision: Count,
        #[schema(schema_with = identity)]
        thread_id: String,
    }
    /// Puts an issue of Jira aside that nobody follows yet, or shows it again.
    "dismiss-intake" => DismissIntake(DismissIssue of DismissIssueOp) {
        dismissed: bool,
        #[schema(min_length = 1, max_length = 640)]
        key: String,
    }
}

/// Something outside that a new task is about.
#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct NewLink {
    /// In the form of its kind.
    #[schema(min_length = 1, max_length = 640)]
    pub key: String,
    pub kind: LinkKind,
}

/// One of the tasks that become one.
#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CombinedTask {
    #[schema(schema_with = revision)]
    pub expected_revision: Count,
    #[schema(schema_with = identity)]
    pub thread_id: String,
}

impl Request for TaskCommand {
    const NO_OBJECT: &'static str = concat!(
        r#"Expected { readonly "op": "create", ... } | { readonly "op": "set-follow-state", ... }"#,
        r#" | { readonly "op": "link", ... } | { readonly "op": "detach-link", ... }"#,
        r#" | { readonly "op": "detach-session", ... } | { readonly "op": "set-note", ... }"#,
        r#" | { readonly "op": "rename", ... } | { readonly "op": "combine", ... }"#,
        r#" | { readonly "op": "separate", ... } | { readonly "op": "dismiss-intake", ... }"#,
    );

    fn of_members(members: Map<String, Value>) -> Result<Self, Vec<Issue>> {
        let read = match members.get("op").and_then(Value::as_str) {
            Some("create") => create,
            Some("set-follow-state") => set_follow_state,
            Some("link") => link,
            Some("detach-link") => detach_link,
            Some("detach-session") => detach_session,
            Some("set-note") => set_note,
            Some("rename") => rename,
            Some("combine") => combine,
            Some("separate") => separate,
            Some("dismiss-intake") => dismiss_intake,
            Some(_) | None => return Err(vec![Issue::of_whole(Self::NO_OBJECT)]),
        };
        let mut command = Members {
            members,
            reader: Reader::default(),
        };
        let read = read(&mut command);
        let command = command.reader.finish(read)?;
        match broken_rule(&command) {
            Some(rule) => Err(vec![Issue::of_whole(&format!("Expected {rule}"))]),
            None => Ok(command),
        }
    }
}

/// What the members of a command have to be to each other, once each one is right by itself.
fn broken_rule(command: &TaskCommand) -> Option<&'static str> {
    if let TaskCommand::SetFollowState(change) = command {
        let says_what_for = change.waiting_for.is_some() || change.waiting_on.is_some();
        let is_right = change.to.0 == thread::FollowState::Waiting || !says_what_for;
        return (!is_right).then_some("no waitingFor or waitingOn unless the thread waits");
    }
    if let TaskCommand::Link(link) = command {
        return (!has_form_of(link.kind.0, &link.key)).then_some(KEY_OF_KIND);
    }
    if let TaskCommand::Combine(tasks) = command {
        let threads: HashSet<&String> = tasks.participants.iter().map(|task| &task.thread_id).collect();
        let is_right = threads.len() == tasks.participants.len() && threads.contains(&tasks.thread_id);
        return (!is_right).then_some("distinct participants that include the kept task");
    }
    None
}

const KEY_OF_KIND: &str = "a key of the link kind";

fn has_form_of(kind: thread::LinkKind, key: &str) -> bool {
    LinkKey::parse(kind, key).is_some()
}

/// The members of a command that are not read yet. They are read in the order of the TypeScript application, which names
/// what is wrong in that order.
struct Members {
    members: Map<String, Value>,
    reader: Reader,
}

impl Members {
    /// Notes each member that is not one of `names`.
    fn known(&mut self, names: &[&str]) {
        self.reader.known(&self.members, names);
    }

    fn required<T>(&mut self, name: &str, read: impl FnOnce(&mut Reader, Value) -> Option<T>) -> Option<T> {
        self.reader.member(&mut self.members, name, read)
    }

    /// A member that is null is one that is left out.
    fn loose<T>(&mut self, name: &str, read: impl FnOnce(&mut Reader, Value) -> Option<T>) -> Option<Option<T>> {
        let read = |reader: &mut Reader, value: Value| {
            if value.is_null() {
                return Some(None);
            }
            read(reader, value).map(Some)
        };
        self.reader
            .optional_member(&mut self.members, name, read)
            .map(Option::flatten)
    }

    fn loose_text(&mut self, name: &str, maximum: usize) -> Option<Option<String>> {
        self.loose(name, |reader, value| {
            if value.is_string() {
                return text(maximum)(reader, value);
            }
            reader.refuse("string | null | undefined")
        })
    }

    fn command_id(&mut self) -> Option<String> {
        self.required("commandId", id)
    }

    fn thread_id(&mut self) -> Option<String> {
        self.required("threadId", id)
    }
}

fn create(command: &mut Members) -> Option<TaskCommand> {
    command.known(&[
        "commandId",
        "intent",
        "links",
        "objective",
        "op",
        "projectLabel",
        "title",
    ]);
    let command_id = command.command_id();
    let intent = command.loose("intent", |reader, value| {
        if value.is_string() {
            return word(reader, value);
        }
        reader.refuse(&format!("{} | null | undefined", words::<thread::TaskIntent>()))
    });
    let links = command.loose("links", list(0, MAX_LINKS, new_link));
    let objective = command.loose_text("objective", MAX_OBJECTIVE);
    let project_label = command.loose_text("projectLabel", MAX_TITLE);
    let title = command.required("title", text(MAX_TITLE));
    Some(TaskCommand::Create(NewTask {
        command_id: command_id?,
        op: NewTaskOp::Create,
        intent: intent?,
        links: links?,
        objective: objective?,
        project_label: project_label?,
        title: title?,
    }))
}

fn set_follow_state(command: &mut Members) -> Option<TaskCommand> {
    command.known(&[
        "acknowledgedRemainders",
        "commandId",
        "expectedRevision",
        "op",
        "reason",
        "threadId",
        "to",
        "waitingFor",
        "waitingOn",
    ]);
    let acknowledged = command.loose("acknowledgedRemainders", list(0, MAX_ACKNOWLEDGED, text(MAX_REASON)));
    let command_id = command.command_id();
    let expected_revision = command.required("expectedRevision", expected);
    let reason = command.loose_text("reason", MAX_REASON);
    let thread_id = command.thread_id();
    let to = command.required("to", word);
    let waiting_for = command.loose_text("waitingFor", MAX_WAITING_FOR);
    let waiting_on = command.loose("waitingOn", |reader, value| {
        wait(value).or_else(|| reader.reject("Expected a Work thread wait."))
    });
    Some(TaskCommand::SetFollowState(TaskFollowState {
        command_id: command_id?,
        op: TaskFollowStateOp::SetFollowState,
        acknowledged_remainders: acknowledged?,
        expected_revision: expected_revision?,
        reason: reason?,
        thread_id: thread_id?,
        to: to?,
        waiting_for: waiting_for?,
        waiting_on: waiting_on?,
    }))
}

fn link(command: &mut Members) -> Option<TaskCommand> {
    command.known(&["commandId", "key", "kind", "op", "threadId"]);
    let command_id = command.command_id();
    let key = command.required("key", text(MAX_KEY));
    let kind = command.required("kind", word);
    let thread_id = command.thread_id();
    Some(TaskCommand::Link(LinkTask {
        command_id: command_id?,
        op: LinkTaskOp::Link,
        key: key?,
        kind: kind?,
        thread_id: thread_id?,
    }))
}

fn detach_link(command: &mut Members) -> Option<TaskCommand> {
    command.known(&["commandId", "linkId", "op", "threadId"]);
    let command_id = command.command_id();
    let link_id = command.required("linkId", id);
    let thread_id = command.thread_id();
    Some(TaskCommand::DetachLink(DetachTaskLink {
        command_id: command_id?,
        op: DetachTaskLinkOp::DetachLink,
        link_id: link_id?,
        thread_id: thread_id?,
    }))
}

fn detach_session(command: &mut Members) -> Option<TaskCommand> {
    command.known(&["commandId", "key", "op", "threadId"]);
    let command_id = command.command_id();
    let key = command.required("key", |reader, value| {
        let key = reader.text(value)?;
        key_of(reader, thread::LinkKind::Session, key)
    });
    let thread_id = command.thread_id();
    Some(TaskCommand::DetachSession(DetachTaskSession {
        command_id: command_id?,
        op: DetachTaskSessionOp::DetachSession,
        key: key?,
        thread_id: thread_id?,
    }))
}

fn set_note(command: &mut Members) -> Option<TaskCommand> {
    command.known(&["commandId", "note", "op", "threadId"]);
    let command_id = command.command_id();
    let note = command.loose_text("note", MAX_NOTE);
    let thread_id = command.thread_id();
    Some(TaskCommand::SetNote(NoteTask {
        command_id: command_id?,
        op: NoteTaskOp::SetNote,
        note: note?,
        thread_id: thread_id?,
    }))
}

fn rename(command: &mut Members) -> Option<TaskCommand> {
    command.known(&["commandId", "op", "threadId", "title"]);
    let command_id = command.command_id();
    let thread_id = command.thread_id();
    let title = command.required("title", text(MAX_TITLE));
    Some(TaskCommand::Rename(RenameTask {
        command_id: command_id?,
        op: RenameTaskOp::Rename,
        thread_id: thread_id?,
        title: title?,
    }))
}

fn combine(command: &mut Members) -> Option<TaskCommand> {
    command.known(&["commandId", "op", "participants", "threadId", "ticketKey"]);
    let command_id = command.command_id();
    let participants = command.required("participants", list(2, MAX_COMBINED, participant));
    let thread_id = command.thread_id();
    let ticket_key = command.required("ticketKey", ticket_key);
    Some(TaskCommand::Combine(CombineTasks {
        command_id: command_id?,
        op: CombineTasksOp::Combine,
        participants: participants?,
        thread_id: thread_id?,
        ticket_key: ticket_key?,
    }))
}

fn separate(command: &mut Members) -> Option<TaskCommand> {
    command.known(&["commandId", "expectedRevision", "op", "threadId"]);
    let command_id = command.command_id();
    let expected_revision = command.required("expectedRevision", expected);
    let thread_id = command.thread_id();
    Some(TaskCommand::Separate(SeparateTask {
        command_id: command_id?,
        op: SeparateTaskOp::Separate,
        expected_revision: expected_revision?,
        thread_id: thread_id?,
    }))
}

fn dismiss_intake(command: &mut Members) -> Option<TaskCommand> {
    command.known(&["commandId", "dismissed", "key", "op"]);
    let command_id = command.command_id();
    let dismissed = command.required("dismissed", |reader, value| {
        value.as_bool().or_else(|| reader.refuse("boolean"))
    });
    let key = command.required("key", ticket_key);
    Some(TaskCommand::DismissIntake(DismissIssue {
        command_id: command_id?,
        op: DismissIssueOp::DismissIntake,
        dismissed: dismissed?,
        key: key?,
    }))
}

/// What the application says of a rule that has no words.
const UNNAMED_RULE: &str = "<filter>";

fn id(reader: &mut Reader, value: Value) -> Option<String> {
    let id = reader.text(value)?;
    if is_id(&id) {
        return Some(id);
    }
    reader.refuse(UNNAMED_RULE)
}

/// A text that is not blank, of at most `maximum` UTF-16 units. One can be both.
fn text(maximum: usize) -> impl Fn(&mut Reader, Value) -> Option<String> {
    move |reader, value| {
        let text = reader.text(value)?;
        let fits = !is_longer(&text, maximum);
        if !fits {
            reader.refuse::<()>(&format!("a value with a length of at most {maximum}"));
        }
        if text.chars().all(is_blank) {
            return reader.refuse(UNNAMED_RULE);
        }
        fits.then_some(text)
    }
}

#[expect(clippy::needless_pass_by_value, reason = "it reads as the others do")]
pub(crate) fn word<V: Vocabulary>(reader: &mut Reader, value: Value) -> Option<Word<V>> {
    let word = value.as_str().and_then(V::from_text);
    word.map(Word).or_else(|| reader.refuse(&words::<V>()))
}

fn words<V: Vocabulary>() -> String {
    let words: Vec<String> = V::ALL.iter().map(|word| format!("\"{}\"", word.text())).collect();
    words.join(" | ")
}

fn expected(reader: &mut Reader, value: Value) -> Option<Count> {
    let number = reader.number(&value)?;
    // As `Number.isSafeInteger` has it.
    if number.fract() != 0.0 || number.abs() > 9_007_199_254_740_991.0 {
        reader.reject::<()>("Expected an integer");
    }
    if number < 1.0 {
        return reader.refuse("a value greater than or equal to 1");
    }
    Count::deserialize(value).ok()
}

/// A list whose length counts first. Then the first entry that is wrong is the only one that is told.
fn list<T>(
    minimum: usize,
    maximum: usize,
    read: impl Fn(&mut Reader, Value) -> Option<T>,
) -> impl FnOnce(&mut Reader, Value) -> Option<Vec<T>> {
    move |reader, value| {
        if let Value::Array(values) = value
            && (minimum..=maximum).contains(&values.len())
        {
            return reader.entries_to_a_defect(values, read);
        }
        reader.reject(&format!("Expected a list of {minimum} to {maximum} entries."))
    }
}

fn new_link(reader: &mut Reader, value: Value) -> Option<NewLink> {
    let link = reader.without_defect(|reader| {
        let mut members = reader.object(value, &["key", "kind"])?;
        let key = reader.member(&mut members, "key", text(MAX_KEY));
        let kind: Option<LinkKind> = reader.member(&mut members, "kind", word);
        Some(NewLink { key: key?, kind: kind? })
    })?;
    if has_form_of(link.kind.0, &link.key) {
        return Some(link);
    }
    reader.refuse(KEY_OF_KIND)
}

fn participant(reader: &mut Reader, value: Value) -> Option<CombinedTask> {
    let mut members = reader.object(value, &["expectedRevision", "threadId"])?;
    let expected_revision = reader.member(&mut members, "expectedRevision", expected);
    let thread_id = reader.member(&mut members, "threadId", id);
    Some(CombinedTask {
        expected_revision: expected_revision?,
        thread_id: thread_id?,
    })
}

/// Each rule that a text breaks is told, and what breaks the first ones is no key either.
fn ticket_key(reader: &mut Reader, value: Value) -> Option<String> {
    let written = value.clone();
    let key = text(MAX_KEY)(reader, value);
    match written {
        Value::String(written) => key_of(reader, thread::LinkKind::JiraIssue, written),
        Value::Null | Value::Bool(_) | Value::Number(_) | Value::Array(_) | Value::Object(_) => key,
    }
}

fn key_of(reader: &mut Reader, kind: thread::LinkKind, key: String) -> Option<String> {
    if has_form_of(kind, &key) {
        return Some(key);
    }
    reader.refuse(&format!("a {} key", kind.text()))
}

/// What a task waits for. What is wrong with it is not told apart. Its moment may be written in another form.
fn wait(value: Value) -> Option<thread::Wait> {
    let mut reader = Reader::default();
    let mut members = reader.object(value, &["kind", "linkKey", "since"])?;
    let kind: Option<Word<thread::WaitKind>> = reader.member(&mut members, "kind", word);
    let link_key = reader.member(&mut members, "linkKey", text(MAX_KEY));
    let since = reader.member(&mut members, "since", Reader::text);
    let wait = thread::Wait {
        kind: kind?.0,
        link_key: link_key?,
        since: Instant::from_ms(instant_ms(&since?)?)?,
    };
    reader.finish(Some(wait)).ok()
}

impl From<TaskCommand> for WorkThreadCommand {
    fn from(command: TaskCommand) -> Self {
        match command {
            TaskCommand::Create(new) => Self::Create {
                command_id: new.command_id,
                intent: new.intent.map(|intent| intent.0),
                links: new.links.into_iter().flatten().map(domain::Link::from).collect(),
                objective: new.objective,
                project_label: new.project_label,
                title: new.title,
            },
            TaskCommand::SetFollowState(change) => Self::SetFollowState(FollowStateChange {
                acknowledged_remainders: change.acknowledged_remainders.unwrap_or_default(),
                command_id: change.command_id,
                expected_revision: change.expected_revision.get(),
                reason: change.reason,
                thread_id: change.thread_id,
                to: change.to.0,
                waiting_for: change.waiting_for,
                waiting_on: change.waiting_on,
            }),
            TaskCommand::Link(link) => Self::Link {
                command_id: link.command_id,
                key: link.key,
                kind: link.kind.0,
                thread_id: link.thread_id,
            },
            TaskCommand::DetachLink(link) => Self::DetachLink {
                command_id: link.command_id,
                link_id: link.link_id,
                thread_id: link.thread_id,
            },
            TaskCommand::DetachSession(session) => Self::DetachSession {
                command_id: session.command_id,
                key: session.key,
                thread_id: session.thread_id,
            },
            TaskCommand::SetNote(noted) => Self::SetNote {
                command_id: noted.command_id,
                note: noted.note,
                thread_id: noted.thread_id,
            },
            TaskCommand::Rename(renamed) => Self::Rename {
                command_id: renamed.command_id,
                thread_id: renamed.thread_id,
                title: renamed.title,
            },
            TaskCommand::Combine(tasks) => Self::Combine {
                command_id: tasks.command_id,
                participants: tasks.participants.into_iter().map(domain::Participant::from).collect(),
                thread_id: tasks.thread_id,
                ticket_key: tasks.ticket_key,
            },
            TaskCommand::Separate(task) => Self::Separate {
                command_id: task.command_id,
                expected_revision: task.expected_revision.get(),
                thread_id: task.thread_id,
            },
            TaskCommand::DismissIntake(issue) => Self::DismissIntake {
                command_id: issue.command_id,
                dismissed: issue.dismissed,
                key: issue.key,
            },
        }
    }
}

impl From<NewLink> for domain::Link {
    fn from(link: NewLink) -> Self {
        Self {
            key: link.key,
            kind: link.kind.0,
        }
    }
}

impl From<CombinedTask> for domain::Participant {
    fn from(task: CombinedTask) -> Self {
        Self {
            expected_revision: task.expected_revision.get(),
            thread_id: task.thread_id,
        }
    }
}

choice!(
    /// What came of a command.
    TaskChange by "ok" {
        "true" => Done(ChangedTask),
        "false" => Refused(UnchangedTask),
    }
);

#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ChangedTask {
    /// Whether this command did it. False when there was nothing to do, or when it had been done before.
    pub applied: bool,
    #[schema(schema_with = revision)]
    pub follow_revision: Count,
    #[schema(inline)]
    pub ok: Is<true>,
    #[schema(required, schema_with = identity_or_null)]
    pub thread_id: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct UnchangedTask {
    #[schema(required, schema_with = revision_or_null)]
    pub current_revision: Option<Count>,
    pub failure: Failure,
    /// Why, for the person.
    #[schema(min_length = 1, max_length = 512)]
    pub message: String,
    #[schema(inline)]
    pub ok: Is<false>,
}
