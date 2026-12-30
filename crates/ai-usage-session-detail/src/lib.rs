//! What the history of a tool says of one Session, read when a page asks for it. The Rust counterpart of
//! `local-machine/session-detail`, and of what `packages/report-core/src/session-detail.ts` holds a detail to.
//!
//! This crate is the only way from the web server to `ai-usage-sources`, and it leaves one read open: [`read`] takes a home,
//! one of three tools and the identity of a Session there. It gives a detail that keeps every rule of the page, or nothing,
//! or an error without a path or a text.
//!
//! `ai-usage-web` depends on it. The CLI and the MCP server never do, directly or not. It reaches neither the usage database
//! nor the engine: what a report says of the Session comes from the caller, as [`Facts`].
//! `tools/check-rust-boundaries.ts` holds which crate reaches which.
//!
//! The rest is for a review to see. Nothing of the sources is exported again. What a history holds is private, so no type
//! that carries a part of it can be printed for debugging.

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
    /// A file that cannot be read as it should be, or a detail that breaks a rule.
    #[error("the history cannot be read safely")]
    Unreadable,
}

impl From<session_analysis::Error> for Unread {
    fn from(error: session_analysis::Error) -> Self {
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
    let analysis = session_analysis::read(home, harness, source_session_id, clock, cancellation)?;
    analysis
        .map(|analysis| checked(analysis).ok_or(Unread::Unreadable))
        .transpose()
}

fn checked(mut analysis: Value) -> Option<LocalSession> {
    let mut taken = |name: &str| analysis.get_mut(name).map(Value::take);
    Some(LocalSession {
        facts: Facts::of_history(taken("projection")?)?,
        detail: SessionDetail::checked(taken("detail")?)?,
    })
}
