//! One task by itself: its Sessions with those that they started, and everything that happened to it.

use std::collections::HashSet;

use ai_usage_domain::instant::Instant;
use ai_usage_domain::text::cut;
use ai_usage_domain::work_reading::{StartedBy, TaskSource, TaskSourceState};
use ai_usage_domain::work_thread::{LinkKind, MAX_LINKS, ThreadEvent, ThreadLink};
use ai_usage_store::text_order::TextOrder;
use ai_usage_store::work::facts;
use ai_usage_store::work::sessions::{Evidence, LinkedSession};
use ai_usage_store::work::threads;
use ai_usage_store::{StoreError, StoreSnapshot};

use super::gathering::{Found, Gathered, Gathering};
use super::history::{StepOf, title_of};
use super::requests::Request;
use super::sources::{self, Runs, SourceStatus};
use super::tree::{Node, began_at};
use super::{MAX_TEXT, Reference, Row, reading};

#[derive(Clone, Debug)]
pub struct Detail {
    pub generated_at: Instant,
    /// As the list has it, but for the last activity: here it is read from what follows.
    pub row: Row,
    /// The task that this one is combined into. It still reads as if it were alone.
    pub combined_into: Option<Reference>,
    /// What it was linked to, the last one that was detached first.
    pub detached: Vec<ThreadLink>,
    /// The linked Sessions, the one that began last first.
    pub sessions: Vec<Episode>,
    /// The entries of its history, the oldest one first.
    pub events: Vec<ThreadEvent>,
    /// What happened to its pull requests, the oldest step first.
    pub steps: Vec<StepOf>,
    pub sources: Vec<SourceStatus>,
    /// The entries that no version can read any more.
    pub skipped_events: u64,
}

/// What one Session did for the task.
#[derive(Clone, Debug)]
pub struct Episode {
    pub key: String,
    pub machine_id: String,
    pub harness: String,
    pub id: String,
    pub title: Option<String>,
    pub project: Option<String>,
    pub origin: Option<StartedBy>,
    /// The Session that started it.
    pub started_by: Option<Starter>,
    pub started_at: Instant,
    pub ended_at: Option<Instant>,
    /// How long the model worked, in milliseconds.
    pub active_ms: Option<f64>,
    pub first_prompt: Option<String>,
    /// The start of what it reported last.
    pub result: Option<String>,
    pub requests: Vec<Request>,
    /// `None` for a harness of which nobody checked how to.
    pub resume: Option<Resume>,
    pub children: Vec<Self>,
}

#[derive(Clone, Debug)]
pub struct Starter {
    pub harness: String,
    pub title: Option<String>,
}

/// How the operator goes on with a Session in a terminal.
#[derive(Clone, Debug)]
pub struct Resume {
    pub command: String,
    /// The directory in which the harness finds it.
    pub directory: Option<String>,
}

impl Episode {
    /// The milliseconds between its start and its end. `None` when it ended before it began.
    pub fn span_ms(&self) -> Option<u64> {
        let span = self.ended_at?.ms() - self.started_at.ms();
        u64::try_from(span).ok()
    }

    /// What it still waits for, in one text.
    pub fn question(&self) -> Option<String> {
        let pending = self.requests.iter().filter(|request| request.is_pending());
        let texts: Vec<&str> = pending.map(|request| request.text.as_str()).collect();
        Some(cut(&texts.join(" · "), MAX_TEXT).into_owned()).filter(|question| !question.is_empty())
    }
}

/// The task with this identity, as it is at `now`.
pub fn detail(snapshot: &StoreSnapshot, id: &str, now: Instant) -> Result<Option<Detail>, StoreError> {
    let Some(thread) = threads::one(snapshot, id)? else {
        return Ok(None);
    };
    let machine_id = thread.machine_id.clone();
    let mut gathered = Gathered::read(snapshot, vec![(thread, None)])?;
    let runs = facts::runs(snapshot)?;
    let Some(task) = gathered.tasks.pop() else {
        return Ok(None);
    };
    let found = snapshot.read("queryWorkThreadDetail", |_| {
        task.assemble(&gathered.facts, now, &TextOrder::new()?)
    })?;
    Ok(Some(detail_of(
        task,
        found,
        gathered.skipped_events,
        (&runs, &machine_id),
        now,
    )))
}

/// The task with what was found of it, and with what the sources did when they last ran on a machine.
pub(super) fn detail_of(
    task: Gathering,
    found: Found,
    skipped_events: u64,
    (runs, machine_id): (&Runs, &str),
    now: Instant,
) -> Detail {
    let mut detached: Vec<ThreadLink> = task.links.iter().filter(|link| !link.is_active()).cloned().collect();
    detached.sort_by(|left, right| (right.detached_at, &right.id).cmp(&(left.detached_at, &left.id)));
    let mut sources = sources::of_tasks(runs, machine_id, std::slice::from_ref(&found));
    let omitted: HashSet<TaskSource> = detached
        .iter()
        .skip(MAX_LINKS)
        .map(|link| source_of(link.kind))
        .collect();
    for source in sources.iter_mut().filter(|source| omitted.contains(&source.source)) {
        note_omitted(source);
    }
    detached.truncate(MAX_LINKS);

    let sessions = found.tree.roots.iter();
    let sessions = sessions
        .filter_map(|root| episode(root, &found, &task.evidence))
        .collect();
    Detail {
        generated_at: now,
        combined_into: task.combined_into,
        detached,
        sessions,
        events: task.events,
        steps: found.steps,
        row: Row {
            reading: reading::read(&found.task, &sources, now),
            task: found.task,
        },
        sources,
        skipped_events,
    }
}

/// The source that tells of what a link leads to.
const fn source_of(kind: LinkKind) -> TaskSource {
    match kind {
        LinkKind::PullRequest => TaskSource::Github,
        LinkKind::JiraIssue => TaskSource::Jira,
        LinkKind::Session => TaskSource::Sessions,
        LinkKind::Branch => TaskSource::Checkouts,
    }
}

fn note_omitted(source: &mut SourceStatus) {
    const OMITTED: &str = "Older detached links are omitted from this history.";
    if source.state == TaskSourceState::Ok {
        source.state = TaskSourceState::Truncated;
    }
    source.message = Some(match source.message.take().filter(|message| !message.is_empty()) {
        Some(message) => format!("{message} {OMITTED}"),
        None => OMITTED.to_owned(),
    });
}

/// `None` for a Session without a start, which the tree does not have.
fn episode(node: &Node, found: &Found, evidence: &Evidence) -> Option<Episode> {
    let session = evidence.sessions.get(node.session)?;
    let key = session.key();
    let desktop = session.desktop.as_ref();
    let short = |text: &str| cut(text, MAX_TEXT).into_owned();
    let requests = found.task.requests.iter();
    let children = node.children.iter();
    Some(Episode {
        machine_id: session.machine_id.clone(),
        harness: session.harness.clone(),
        id: session.id.clone(),
        title: title_of(session),
        project: session.project.as_deref().map(short),
        origin: origin_of(session, found.tree.delegated.contains(&key)),
        started_by: found.tree.parent(node.session).and_then(|parent| {
            let parent = evidence.sessions.get(parent)?;
            Some(Starter {
                harness: parent.harness.clone(),
                title: title_of(parent),
            })
        }),
        started_at: began_at(session)?,
        ended_at: desktop.map(|desktop| desktop.last_activity_at).or(session.ended_at),
        active_ms: session.active_ms,
        first_prompt: session.first_prompt.as_deref().map(short),
        result: desktop.and_then(|desktop| desktop.last_report.as_deref()).map(short),
        requests: requests.filter(|request| request.session_key == key).cloned().collect(),
        resume: resume_of(session),
        children: children.filter_map(|child| episode(child, found, evidence)).collect(),
        key,
    })
}

fn origin_of(session: &LinkedSession, is_delegated: bool) -> Option<StartedBy> {
    if is_delegated {
        return Some(StartedBy::Delegated);
    }
    match session.origin.as_deref()? {
        "human" => Some(StartedBy::Human),
        "subagent" | "delegated" => Some(StartedBy::Delegated),
        "classifier" | "automated-review" => Some(StartedBy::AutomatedReview),
        _ => None,
    }
}

fn resume_of(session: &LinkedSession) -> Option<Resume> {
    let program = match session.harness.as_str() {
        "claude" => "claude --resume",
        "codex" => "codex resume",
        _ => return None,
    };
    let of_desktop = session.desktop.as_ref();
    let of_desktop = of_desktop.map(|desktop| desktop.worktree.as_ref().unwrap_or(&desktop.cwd));
    Some(Resume {
        // As a shell takes it, whatever the identity holds.
        command: format!("{program} '{}'", session.id.replace('\'', r"'\''")),
        directory: of_desktop.or(session.checkout.as_ref()).cloned(),
    })
}
