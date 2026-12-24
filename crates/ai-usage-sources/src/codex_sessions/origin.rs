//! Who started a Session, as Codex writes it: a word, or an object that is sometimes written as a text.

use std::borrow::Cow;
use std::sync::LazyLock;

use regex::Regex;
use serde_json::Value;

use super::fields::{is, object, object_in, text};
use super::session::SubagentKind;
use crate::pattern::pattern;

pub(super) struct Subagent {
    pub(super) kind: SubagentKind,
    /// Only for one that works for another Session.
    pub(super) parent: Option<String>,
    pub(super) name: Option<String>,
}

impl Subagent {
    pub(super) fn read(source: Option<&Value>) -> Option<Self> {
        let source = source?;
        let source = match source.as_str() {
            Some(written) => Cow::Owned(object_in(written)?),
            None => Cow::Borrowed(source),
        };
        let bare = |kind| Self {
            kind,
            parent: None,
            name: None,
        };
        if is(&source, "subagent", "review") {
            return Some(bare(SubagentKind::Review));
        }
        let subagent = object(&source, "subagent")?;
        if let Some(spawn) = object(subagent, "thread_spawn") {
            return Some(Self {
                kind: SubagentKind::Worker,
                parent: text(spawn, "parent_thread_id").map(str::to_owned),
                name: text(spawn, "agent_nickname")
                    .or_else(|| text(spawn, "agent_role"))
                    .map(str::to_owned),
            });
        }
        is(subagent, "other", "guardian").then(|| bare(SubagentKind::Guardian))
    }
}

/// The Session that a guardian is asked about, which only its request says.
pub(super) fn reviewed_session(request: &str) -> Option<&str> {
    // The last class is what ends a word in a pattern of JavaScript that ignores case.
    static REVIEWED: LazyLock<Regex> = LazyLock::new(|| {
        pattern(
            r"(?i)Reviewed Codex session id:\s*([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:$|[^a-z0-9_])",
        )
    });
    REVIEWED.captures(request)?.get(1).map(|id| id.as_str())
}
