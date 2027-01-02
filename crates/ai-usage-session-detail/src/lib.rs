//! What the history of a tool says of one Session, read when a page asks for it. The Rust counterpart of
//! `local-machine/session-detail`, and of what `packages/report-core/src/session-detail.ts` holds a detail to.
//!
//! This crate is the only way from the web server to `ai-usage-sources`, and it leaves one read open: [`read`] takes a home,
//! one of three tools and the identity of a Session there. It gives a detail of that very Session that keeps every rule of
//! the page, or nothing, or an error without a path or a text.
//!
//! `ai-usage-web` depends on it. The CLI and the MCP server never do, directly or not. It reaches neither the usage database
//! nor the engine: what a report says of the Session comes from the caller, as [`Facts`].
//! `tools/check-rust-boundaries.ts` holds which crate reaches which, and the list of what is public here.
//!
//! The rest is for a review to see. Nothing of the sources is exported again, also not through a trait or a macro: that list
//! does not have those. What a history holds is private, so no type that carries a part of it can be printed for debugging.

mod detail;
mod facts;
#[cfg(test)]
mod tests;
mod values;

use std::path::Path;

use ai_usage_platform::clock::Clock;
use ai_usage_sources::codex_sessions::session_analysis;
use serde_json::Value;
use tokio_util::sync::CancellationToken;

pub use detail::SessionDetail;
pub use facts::{Consistency, Facts, Field, NotCompared};

/// A tool whose history tells the chronology of a Session.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Harness {
    Claude,
    Codex,
    OpenCode,
}

impl Harness {
    /// The tool that a row of the report has this key for.
    pub fn of_key(key: &str) -> Option<Self> {
        match key {
            "claude" => Some(Self::Claude),
            "codex" => Some(Self::Codex),
            "opencode" => Some(Self::OpenCode),
            _ => None,
        }
    }

    pub const fn label(self) -> &'static str {
        match self {
            Self::Claude => "Claude Code",
            Self::Codex => "Codex",
            Self::OpenCode => "OpenCode",
        }
    }
}

/// Why nothing is told of a Session whose history may be there.
#[derive(Clone, Copy, Debug, Eq, PartialEq, thiserror::Error)]
pub enum Unread {
    #[error("the read of the history was given up")]
    Cancelled,
    /// A file that cannot be read as it should be, or a detail that breaks a rule or is of another Session.
    #[error("the history cannot be read safely")]
    Unreadable,
}

impl Unread {
    /// No `From`: a trait would tell everybody of an error of the sources.
    fn of_sources(error: &session_analysis::Error) -> Self {
        match error {
            session_analysis::Error::Cancelled => Self::Cancelled,
            session_analysis::Error::Unreadable | session_analysis::Error::TooLarge => Self::Unreadable,
        }
    }
}

/// A Session as the history of its tool tells it on this machine.
pub struct LocalSession {
    pub detail: SessionDetail,
    pub facts: Facts,
}

/// Reads the history that `harness` keeps below `home`, up to the end or until it is cancelled. `None` when it knows no such
/// Session. It holds the thread that calls it for as long as the history is long.
pub fn read(
    home: &Path,
    harness: Harness,
    source_session_id: &str,
    clock: &Clock,
    cancellation: &CancellationToken,
) -> Result<Option<LocalSession>, Unread> {
    let harness = match harness {
        Harness::Claude => session_analysis::Harness::Claude,
        Harness::Codex => session_analysis::Harness::Codex,
        Harness::OpenCode => session_analysis::Harness::OpenCode,
    };
    let analysis = session_analysis::read(home, harness, source_session_id, clock, cancellation);
    analysis
        .map_err(|error| Unread::of_sources(&error))?
        .map(|analysis| checked(analysis, source_session_id).ok_or(Unread::Unreadable))
        .transpose()
}

/// `None` when it breaks a rule, or is of another Session than the one asked for.
///
/// In each tool both identities are the same to the letter, so nothing else is let through. Codex writes the identity into
/// the file. One that only has it in its name was passed over by then, as in TypeScript. Claude Code names the file after
/// it. The records there may name another Session, as those of an agent name its parent, and no detail goes by them. In
/// OpenCode it is a key of the database. For these two the sources give back what they were asked for.
fn checked(mut analysis: Value, source_session_id: &str) -> Option<LocalSession> {
    let mut taken = |name: &str| analysis.get_mut(name).map(Value::take);
    let facts = Facts::of_history(taken("projection")?)?;
    let detail = SessionDetail::checked(taken("detail")?)?;
    detail
        .is_of(source_session_id)
        .then_some(LocalSession { detail, facts })
}
