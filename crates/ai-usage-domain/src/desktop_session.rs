//! What Claude Desktop says of a Session of Claude Code, as one look at its registry found it, and what became of the
//! questions that the Session asked. The counterpart of the first facts of `work-attention.ts` and of the end of
//! `work-attention-native.ts` in `packages/report-core`.
//!
//! These facts are for the Work view of this machine. A report takes nothing of them but the title.

use serde::Serialize;
use serde_json::{Map, Value};

use crate::instant::Instant;
use crate::json_output::{sha256_hex, to_string};

/// The lengths are in UTF-16 units.
pub const MAX_DETAIL: usize = 512;
pub const MAX_ID: usize = 512;
/// The items of a list.
pub const MAX_LIST: usize = 64;
pub const MAX_NOTES: usize = 20;
pub const MAX_PATH: usize = 4096;
pub const MAX_REPORT: usize = 1000;
pub const MAX_SHORT: usize = 256;
/// What a Session said of its turns that is kept, the last ones.
pub const MAX_DECLARATIONS: usize = 8;

/// The members are in the order that the TypeScript application writes them in, for the digest of both to be one.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopSession {
    pub account_directory: String,
    pub archived: bool,
    pub branch: Option<String>,
    pub cli_session_id: String,
    pub completed_turns: Option<u64>,
    pub created_at: Instant,
    pub cwd: String,
    pub declared_pull_requests: Vec<DeclaredPullRequest>,
    pub desktop_session_id: String,
    pub effort: Option<String>,
    #[serde(skip)]
    pub file_modified_at: Instant,
    /// Below the home.
    pub file_path: String,
    pub format: Format,
    pub last_activity_at: Instant,
    pub last_turn_report: Option<String>,
    /// When the person last wrote to the Session.
    pub latest_user_frame_at: Option<Instant>,
    pub machine_id: String,
    pub model: Option<String>,
    #[serde(skip)]
    pub observed_at: Instant,
    pub open_suggestions: Vec<Suggestion>,
    pub organization_directory: String,
    pub origin_cwd: Option<String>,
    pub prior_cli_session_ids: Vec<String>,
    /// How each suggestion ended, by its id, in the order of JavaScript.
    pub resolved_suggestions: Map<String, Value>,
    pub side_session_notes: Vec<SideNote>,
    pub source_branch: Option<String>,
    pub spawned_from: Option<SpawnOrigin>,
    pub title: String,
    pub title_source: TitleSource,
    #[serde(rename = "turnSummary")]
    pub last_turn: Option<LastTurn>,
    pub unsupported_reason: Option<String>,
    pub worktree_path: Option<String>,
    pub wrap_up_description: Option<String>,
    pub written_branches: Vec<String>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
pub enum Format {
    #[serde(rename = "claude-desktop-session-v1")]
    V1,
    /// Only what tells the Session from another one was read.
    #[serde(rename = "unsupported")]
    Unsupported,
}

impl Format {
    pub const ALL: [&str; 2] = [Self::V1.as_str(), Self::Unsupported.as_str()];

    pub const fn as_str(self) -> &'static str {
        match self {
            Self::V1 => "claude-desktop-session-v1",
            Self::Unsupported => "unsupported",
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum TitleSource {
    Auto,
    Tool,
    Unknown,
}

impl TitleSource {
    pub const ALL: [&str; 3] = [Self::Auto.as_str(), Self::Tool.as_str(), Self::Unknown.as_str()];

    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Auto => "auto",
            Self::Tool => "tool",
            Self::Unknown => "unknown",
        }
    }
}

/// What the Session said of its last turn.
#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LastTurn {
    pub detail: String,
    /// The question that the person is asked.
    pub needs_action: Option<String>,
    pub status: TurnStatus,
    pub summarizes_uuid: Option<String>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum TurnStatus {
    Blocked,
    Completed,
    ReviewReady,
}

impl TurnStatus {
    pub const ALL: [&str; 3] = [
        Self::Blocked.as_str(),
        Self::Completed.as_str(),
        Self::ReviewReady.as_str(),
    ];

    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Blocked => "blocked",
            Self::Completed => "completed",
            Self::ReviewReady => "review_ready",
        }
    }

    pub fn of(word: &str) -> Option<Self> {
        [Self::Blocked, Self::Completed, Self::ReviewReady]
            .into_iter()
            .find(|status| status.as_str() == word)
    }
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeclaredPullRequest {
    pub base_ref: Option<String>,
    pub branch: Option<String>,
    pub host: String,
    pub number: u64,
    /// Whether the Session made it. Desktop also names the ones that it saw in a shared checkout.
    pub own: Option<bool>,
    pub repository: String,
    pub state: String,
    pub url: Option<String>,
}

/// Work that the Session proposed to start beside it. What it would be told is never read.
#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Suggestion {
    pub created_at: Option<Instant>,
    pub expires_at: Option<Instant>,
    pub id: String,
    pub title: String,
    pub tldr: Option<String>,
}

/// How a suggestion can end.
pub const RESOLUTIONS: [&str; 2] = ["started_notified", "dismissed"];

/// What another Session told this one.
#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SideNote {
    pub at: Instant,
    pub report: String,
    pub session_id: String,
    pub title: String,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SpawnOrigin {
    pub session_id: String,
    pub side_session: Option<bool>,
    pub task_id: Option<String>,
    pub title: Option<String>,
}

impl DesktopSession {
    /// The digest of everything but when the file was changed and read.
    pub fn digest(&self) -> Result<String, serde_json::Error> {
        Ok(sha256_hex(&to_string(self)?))
    }
}

impl LastTurn {
    /// What tells this turn from the others: its own id, or a digest of what it says.
    pub fn key(&self) -> Result<String, serde_json::Error> {
        if let Some(uuid) = &self.summarizes_uuid {
            return Ok(uuid.clone());
        }
        let digest = sha256_hex(&to_string(&(self.status, &self.needs_action, &self.detail))?);
        let start = digest.get(..32).unwrap_or(&digest);
        Ok(format!("content:{start}"))
    }
}

/// How much of the registry one look at it read.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct SweepCoverage {
    pub files_seen: u64,
    pub files_parsed: u64,
    /// Files with a member of an unknown shape.
    pub unsupported: u64,
    /// Files that say nothing.
    pub rejected: u64,
    /// There were too many files, or a directory could not be listed.
    pub is_partial: bool,
}

/// What a Session said of one of its turns, and what came after it.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Declaration {
    pub key: String,
    pub status: TurnStatus,
    pub detail: String,
    pub needs_action: Option<String>,
    /// When the Session was last active, at the first look that found it. It may be later than the declaration was, which
    /// can hide an answer and never makes one up.
    pub declared_at: Instant,
    pub first_observed_at: Instant,
    /// When the person first wrote to the Session afterwards, as far as a look saw it.
    pub replied_at: Option<Instant>,
    pub superseded: Option<Superseded>,
}

/// The declaration that came in place of another one.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Superseded {
    pub at: Instant,
    pub by: String,
}

/// What is known of the declarations of a Session after one more look at it, the last [`MAX_DECLARATIONS`] of them. `None`
/// when it says nothing of its last turn: then what was known stays.
///
/// `known` is in the order of the keys. Of several from one moment the last ones stay.
pub fn declarations_after(
    mut known: Vec<Declaration>,
    session: &DesktopSession,
) -> Result<Option<Vec<Declaration>>, serde_json::Error> {
    let Some(turn) = session.last_turn.as_ref().filter(|_| session.format == Format::V1) else {
        return Ok(None);
    };
    let key = turn.key()?;
    let (now, wrote_at) = (session.last_activity_at, session.latest_user_frame_at);
    let before = known.iter().position(|declaration| declaration.key == key);
    let before = before.map(|at| known.remove(at));
    for other in known.iter_mut().filter(|other| other.superseded.is_none()) {
        // What was written after the next declaration answers that one.
        let reply = wrote_at.filter(|at| is_after(*at, other.declared_at) && !is_after(*at, now));
        other.replied_at = other.replied_at.or(reply);
        other.superseded = Some(Superseded {
            at: now,
            by: key.clone(),
        });
    }
    let declared_at = before.as_ref().map_or(now, |before| before.declared_at);
    let reply = wrote_at.filter(|at| is_after(*at, declared_at));
    // Its words may be written again. Its date stays.
    let current = Declaration {
        key,
        status: turn.status,
        detail: turn.detail.clone(),
        needs_action: turn.needs_action.clone(),
        declared_at,
        first_observed_at: before
            .as_ref()
            .map_or(session.observed_at, |before| before.first_observed_at),
        replied_at: before.and_then(|before| before.replied_at).or(reply),
        superseded: None,
    };
    known.reverse();
    known.sort_by_cached_key(|other| std::cmp::Reverse(other.declared_at.to_string()));
    known.truncate(MAX_DECLARATIONS - 1);
    known.push(current);
    Ok(Some(known))
}

/// In the order of their texts, which is the one of the store. It differs from time only outside of the years 0 to 9999.
fn is_after(left: Instant, right: Instant) -> bool {
    left.to_string() > right.to_string()
}
