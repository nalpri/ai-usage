//! The Sessions of the tasks of a page: those that are linked, those that a linked branch leads to, and those that one of
//! them started.
//!
//! A Session is found by its identity in the revision that is served, and never by a similar time or directory. One that
//! is found twice is left out, and the evidence says that it is not whole. A Session of Claude Desktop that no revision has
//! yet is known by the registry of Desktop alone.

pub mod attention;
mod branches;
mod evidence;
mod served;

use ai_usage_domain::instant::Instant;
use ai_usage_domain::provenance::ApiPrice;
use ai_usage_domain::work_link::SessionKey;
use ai_usage_domain::work_thread::{LinkKind, MAX_LINKS, ThreadLink};

use super::{MAX_PAGE, read};
use crate::{StoreError, StoreErrorReason, StoreFailure, StoreSnapshot};

/// The Sessions that one of them started and that are shown, and the directories of one branch.
pub const MAX_CHILDREN: usize = 20;
/// The Sessions that the branches of one task lead to, the newest ones.
const MAX_OF_BRANCHES: usize = 60;
/// Texts of a Session.
const MAX_TEXT: usize = 4096;
const MAX_ID: usize = 512;

/// The task whose Sessions are asked for, with the links that hold.
#[derive(Clone, Copy, Debug)]
pub struct Scope<'task> {
    pub thread_id: &'task str,
    /// The machine whose branches and directories count for it. A linked Session names its own.
    pub machine_id: &'task str,
    pub links: &'task [ThreadLink],
}

/// What is known of the Sessions of one task.
#[derive(Clone, Debug)]
pub struct Evidence {
    /// When the served revision was made. `None` when there is none.
    pub generated_at: Option<Instant>,
    pub sessions: Vec<LinkedSession>,
    /// The keys of those that only a branch leads to. They count as linked, though no link of them is stored.
    pub of_branches: Vec<String>,
    pub branch_checkouts: Vec<BranchCheckout>,
    /// Whether a Session that the task should have is left out.
    pub is_truncated: bool,
}

/// A directory in which a Session worked on a linked branch.
#[derive(Clone, Debug)]
pub struct BranchCheckout {
    /// The key of the branch.
    pub key: String,
    pub path: String,
}

#[derive(Clone, Debug)]
pub struct LinkedSession {
    pub machine_id: String,
    pub harness: String,
    /// The identity that the harness gave it.
    pub id: String,
    pub parent_id: Option<String>,
    pub title: String,
    /// The start of the first thing that was asked, when that is what the title is.
    pub first_prompt: Option<String>,
    pub project: Option<String>,
    pub origin: Option<String>,
    pub branch: Option<String>,
    pub checkout: Option<String>,
    pub started_at: Option<Instant>,
    pub ended_at: Option<Instant>,
    pub active_ms: Option<f64>,
    /// The Sessions of Codex that this one started, by its own records.
    pub delegated: Vec<String>,
    /// What Claude Desktop says of it.
    pub desktop: Option<Desktop>,
    /// `None` for one that is not served, or whose counts cannot be read.
    pub volume: Option<Volume>,
    pub campaign: Option<Campaign>,
}

impl LinkedSession {
    /// The key of a link to it.
    pub fn key(&self) -> String {
        self.key_of(&self.harness, &self.id)
    }

    /// The key of the Session that started it, by the records of its harness.
    pub fn parent_key(&self) -> Option<String> {
        self.parent_id.as_deref().map(|id| self.key_of(&self.harness, id))
    }

    /// The key of another Session of the same machine.
    pub fn key_of(&self, harness: &str, session: &str) -> String {
        let machine = &self.machine_id;
        SessionKey {
            machine,
            harness,
            session,
        }
        .to_string()
    }
}

#[derive(Clone, Debug)]
pub struct Desktop {
    /// The identity that Desktop gave it, which stays when Claude Code starts another Session for it.
    pub id: String,
    pub cli_session_id: String,
    pub is_archived: bool,
    /// Whether Desktop writes it in a way that is known.
    pub is_supported: bool,
    pub title: String,
    pub branch: Option<String>,
    pub cwd: String,
    pub worktree: Option<String>,
    pub created_at: Instant,
    pub last_activity_at: Instant,
    pub observed_at: Instant,
    pub last_report: Option<String>,
}

#[derive(Clone, Copy, Debug)]
pub struct Volume {
    pub price: ApiPrice,
    /// Whether some of its columns are only partly known.
    pub is_partial: bool,
    pub is_unavailable: bool,
    /// Whether it may be a fork of Codex whose usage its root counts.
    pub may_be_owned_by_root: bool,
}

/// The Sessions that one Session led to, as the report counts them together.
#[derive(Clone, Debug)]
pub struct Campaign {
    pub key: String,
    pub is_root: bool,
    /// How many Sessions it has, without those that classify others and those that were detached from the task. Only a root
    /// tells it.
    pub members: Option<u64>,
}

/// The Sessions of each of these tasks, in their order.
pub fn evidence(snapshot: &StoreSnapshot, tasks: &[Scope<'_>]) -> Result<Vec<Evidence>, StoreError> {
    read(snapshot, "queryWorkThreadSessionEvidence", |store| {
        let is_sound = tasks.len() <= MAX_PAGE
            && tasks
                .iter()
                .all(|task| !task.machine_id.is_empty() && task.links.len() <= MAX_LINKS);
        if !is_sound {
            return Err(refused("Invalid linked session evidence scope"));
        }
        let mut scopes = Vec::with_capacity(tasks.len());
        for task in tasks {
            let of_kind = |kind| {
                let links = task.links.iter().filter(move |link| link.kind == kind);
                links.map(|link| link.key.as_str()).collect::<Vec<_>>()
            };
            let (linked, branches) = (of_kind(LinkKind::Session), of_kind(LinkKind::Branch));
            let (of_branches, has_more) = branches::sessions(store, task, &branches, &linked)?;
            scopes.push(FullScope {
                thread_id: task.thread_id,
                machine_id: task.machine_id,
                linked,
                branches,
                of_branches,
                has_more,
            });
        }
        let served = served::Served::read(store, &scopes)?;
        scopes.iter().map(|scope| evidence::of(&served, scope)).collect()
    })
}

/// When the served revision was made, for a page that has no task.
pub fn served_at(snapshot: &StoreSnapshot) -> Result<Option<Instant>, StoreError> {
    read(snapshot, "queryWorkThreadSessionEvidence", |store| {
        Ok(served::current(store)?.map(|(_, generated_at)| generated_at))
    })
}

/// The keys of what a task is linked to, with the Sessions that its branches lead to.
struct FullScope<'task> {
    thread_id: &'task str,
    machine_id: &'task str,
    linked: Vec<&'task str>,
    branches: Vec<&'task str>,
    of_branches: Vec<String>,
    /// Whether the branches lead to more Sessions than are read.
    has_more: bool,
}

impl FullScope<'_> {
    fn sessions(&self) -> impl Iterator<Item = &str> {
        self.linked
            .iter()
            .copied()
            .chain(self.of_branches.iter().map(String::as_str))
    }
}

fn refused(message: &str) -> StoreFailure {
    StoreFailure::Stated {
        reason: StoreErrorReason::InvalidInput,
        message: message.to_owned(),
        operation: Some(super::threads::OPERATION),
    }
}
