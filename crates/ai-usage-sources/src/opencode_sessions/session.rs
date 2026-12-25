//! From what was read of a Session to its row.

use ai_usage_domain::instant::Instant;
use ai_usage_domain::text::{cut, single_spaced};
use ai_usage_domain::usage_row::{
    Cost, Duration, OriginProvenance, RowSource, SessionOrigin, TitleSource, UsageRow, UsageRowInput,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::work::Work;

/// What a Session without a title is called: the start of its id.
const SHORT_ID_UNITS: usize = 10;

/// A Session as its database has it.
#[derive(Debug, Deserialize, Serialize)]
pub(super) struct Session {
    pub(super) id: String,
    /// `None` when it has calls and nothing else.
    pub(super) description: Option<Description>,
    pub(super) requests: u64,
    pub(super) tools: u64,
    pub(super) work: Work,
}

#[derive(Debug, Deserialize, Serialize)]
pub(super) struct Description {
    pub(super) parent: Option<String>,
    pub(super) title: String,
    pub(super) folder: String,
    pub(super) lines_added: u64,
    pub(super) lines_deleted: u64,
}

impl Session {
    pub(super) fn folder(&self) -> Option<&str> {
        self.description.as_ref().map(|description| description.folder.as_str())
    }

    /// `versions` is what is known of the repository of its folder.
    pub(super) fn row(self, versions: Option<Value>, now: Instant) -> UsageRow {
        let Self {
            id,
            description,
            requests,
            tools,
            work,
        } = self;
        let lines = description
            .as_ref()
            .map(|description| (description.lines_added, description.lines_deleted));
        let (parent, title, folder) = match description {
            Some(Description {
                parent, title, folder, ..
            }) => (parent, title, Some(folder)),
            None => (None, String::new(), None),
        };
        let (name, title_source) = name_of(&title, &id);
        let is_agent = parent.is_some();
        let input = UsageRowInput {
            harness: "OpenCode".to_owned(),
            provider: work.payee,
            name,
            title_source: Some(title_source),
            origin: is_agent.then_some(SessionOrigin::Subagent),
            origin_provenance: (!is_agent).then_some(OriginProvenance::OriginAbsent),
            project: folder.as_deref().map(last_name).unwrap_or_default().to_owned(),
            date: work.start,
            end_date: work.end,
            duration: Duration::Measured(milliseconds(work.active_ms)),
            model: work.model,
            models: Some(work.segments.iter().map(|segment| segment.model.clone()).collect()),
            model_segments: work.segments,
            cost: Cost::Charged(work.cost),
            calls: work.calls,
            turns: requests,
            tools,
            lines_added: lines.map(|(added, _)| added),
            lines_deleted: lines.map(|(_, deleted)| deleted),
            partial: Some(work.is_partial),
            source: RowSource {
                harness_key: "opencode".to_owned(),
                source_session_id: Some(id),
                parent_source_session_id: parent.map(Some),
                source_path: Some(folder),
                vcs: versions,
                ..RowSource::default()
            },
            ..UsageRowInput::default()
        };
        input.normalize(now)
    }
}

/// A Session keeps the title that OpenCode or an editor began it with until a model finds one.
fn name_of(title: &str, id: &str) -> (String, TitleSource) {
    let title = single_spaced(title);
    let short_id = || cut(id, SHORT_ID_UNITS).into_owned();
    let lower = title.to_ascii_lowercase();
    let is_new = lower
        .strip_prefix("new session")
        .is_some_and(|rest| rest.trim_start_matches(' ').chars().all(|end| matches!(end, '.' | '…')));
    match lower.as_str() {
        "acp" | "acp session" => ("ACP session".to_owned(), TitleSource::Id),
        "" => (short_id(), TitleSource::Id),
        _ if is_new => (short_id(), TitleSource::Id),
        _ => (title, TitleSource::Ai),
    }
}

/// The last name of a path, or the path when it has none.
fn last_name(path: &str) -> &str {
    let name = path.trim_end_matches('/').rsplit('/').next();
    name.filter(|name| !name.is_empty()).unwrap_or(path)
}

#[expect(
    clippy::cast_precision_loss,
    reason = "between two dates there are less than 2^53 milliseconds"
)]
const fn milliseconds(ms: i64) -> f64 {
    ms as f64
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_title_that_says_nothing_is_none() {
        for (title, name, source) in [
            ("Fix  the\n parser ", "Fix the parser", TitleSource::Ai),
            ("New sessions", "New sessions", TitleSource::Ai),
            ("New session . .", "New session . .", TitleSource::Ai),
            ("New ſession", "New ſession", TitleSource::Ai),
            ("ACP sessions", "ACP sessions", TitleSource::Ai),
            ("New Session", "ses_012345", TitleSource::Id),
            ("new session ...…", "ses_012345", TitleSource::Id),
            ("NEW SESSION...", "ses_012345", TitleSource::Id),
            (" ", "ses_012345", TitleSource::Id),
            ("acp", "ACP session", TitleSource::Id),
            ("Acp  Session", "ACP session", TitleSource::Id),
        ] {
            assert_eq!(name_of(title, "ses_0123456789"), (name.to_owned(), source), "{title:?}");
        }
    }
}
