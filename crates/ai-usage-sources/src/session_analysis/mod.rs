//! Local chronology, read only on request. Neither prompts nor turns belong in a collection cache.
mod activity;
pub(super) mod codex;

use crate::input::HistoryError;
use ai_usage_domain::instant::Instant;
use ai_usage_domain::text_order::TextOrder;
use ai_usage_domain::usage_row::{ModelSegment, TokenCounts};
use ai_usage_platform::clock::Clock;
use serde_json::{Value, json};
use std::path::Path;
use tokio_util::sync::CancellationToken;

#[derive(Clone, Copy, Debug)]
pub enum Harness {
    Codex,
    Claude,
    OpenCode,
}

/// Errors crossing this boundary carry no input, path or SQLite diagnostic.
#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum Error {
    #[error("the local history could not be read")]
    Unreadable,
    #[error("the local history read was cancelled")]
    Cancelled,
    #[error("the detail exceeds the response budget")]
    TooLarge,
}

impl From<HistoryError> for Error {
    fn from(error: HistoryError) -> Self {
        if error.is_cancelled() {
            Self::Cancelled
        } else {
            Self::Unreadable
        }
    }
}

pub(crate) type Analysis = Result<Option<Value>, Error>;

/// Read the source identified by a local report row. Missing or unsupported identifiers give no detail.
pub fn read(
    home: &Path,
    harness: Harness,
    id: &str,
    clock: &Clock,
    cancel: &CancellationToken,
) -> Result<Option<Value>, Error> {
    check(cancel)?;
    let result = match harness {
        Harness::Codex => codex::read(home, id, cancel),
        Harness::Claude => crate::claude_sessions::read_analysis(home, id, cancel),
        Harness::OpenCode => crate::opencode_sessions::analysis::read(home, id, cancel),
    };
    check(cancel)?;
    let Some(mut analysis) = result? else { return Ok(None) };
    let detail = &mut analysis["detail"];
    detail["observedAt"] = json!(Instant::from(clock.now()));
    if ai_usage_domain::json_output::to_vec(detail)
        .map_err(|_| Error::Unreadable)?
        .len()
        > 2 * 1024 * 1024
    {
        return Err(Error::TooLarge);
    }
    check(cancel)?;
    Ok(Some(analysis))
}

pub(crate) fn check(cancel: &CancellationToken) -> Result<(), Error> {
    if cancel.is_cancelled() {
        Err(Error::Cancelled)
    } else {
        Ok(())
    }
}

pub(crate) fn tokens(t: TokenCounts) -> Value {
    json!({
        "cacheRead": t.cache_read,
        "cacheWrite": t.cache_write,
        "input": t.input,
        "output": t.output,
        "total": t.total(),
    })
}

pub(crate) fn segments(mut items: Vec<ModelSegment>) -> Result<Vec<Value>, Error> {
    let order = TextOrder::new().map_err(|_| Error::Unreadable)?;
    items.sort_by(|a, b| order.compare(&a.model, &b.model));
    Ok(items
        .iter()
        .map(|s| json!({"model":s.model,"tokens":tokens(s.tokens())}))
        .collect())
}

pub(crate) fn fact(status: &str, count: Option<u64>, reasons: &[&str]) -> Value {
    json!({"status":status,"omittedCount":count,"reasons":reasons})
}
pub(crate) fn complete() -> Value {
    fact("complete", Some(0), &[])
}
pub(crate) fn unavailable(reason: &str) -> Value {
    fact("unavailable", None, &[reason])
}
pub(crate) fn grouping(omitted: u64, malformed: u64, oversized: u64) -> Value {
    let mut reasons = Vec::new();
    for (count, reason) in [
        (omitted, "turn-budget"),
        (malformed, "record-malformed"),
        (oversized, "record-oversized"),
    ] {
        if count > 0 {
            reasons.push(reason);
        }
    }
    if reasons.is_empty() {
        complete()
    } else {
        fact("partial", Some(omitted + malformed + oversized), &reasons)
    }
}

pub(crate) fn prefix(text: &str, limit: usize) -> &str {
    text.get(..text.floor_char_boundary(limit)).unwrap_or_default()
}

/// Both JSONL readers decode a byte slice and drop its last replacement character.
/// This also drops a literal replacement character exactly at a cut.
pub(crate) fn prompt_prefix(text: &str, limit: usize, truncated: bool) -> &str {
    let kept = prefix(text, limit);
    if truncated && kept.len() == limit {
        kept.strip_suffix('\u{fffd}').unwrap_or(kept)
    } else {
        kept
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used, reason = "a test that stops says where")]
mod tests {
    use super::*;
    use crate::jsonl::snapshot::{AFTER_OPEN, BEFORE_REPLAY};
    use std::fs::{self, File};
    use std::io::{BufWriter, Write as _};
    use tempfile::TempDir;

    fn replace(path: &Path) {
        let other = path.with_extension("other");
        fs::copy(path, &other).unwrap();
        fs::rename(other, path).unwrap();
    }

    fn shorten(path: &Path) {
        File::options().write(true).open(path).unwrap().set_len(1).unwrap();
    }

    fn append(path: &Path) {
        let mut file = File::options().append(true).create(true).open(path).unwrap();
        if path.ends_with("session.jsonl") {
            writeln!(
                file,
                r#"{{"type":"user","uuid":"late","timestamp":"2026-01-02T00:00:00Z","message":{{"content":"Later"}}}}"#
            )
            .unwrap();
        } else {
            task(&mut file, 1_800_000_000_000);
        }
    }

    fn task(out: &mut impl std::io::Write, at: i64) {
        writeln!(
            out,
            r#"{{"timestamp":{at},"payload":{{"type":"task_started","turn_id":"t"}}}}
{{"timestamp":{at},"type":"turn_context","payload":{{"model":"gpt-5.5","turn_id":"t"}}}}
{{"timestamp":{},"payload":{{"type":"task_complete","turn_id":"t"}}}}"#,
            at + 1
        )
        .unwrap();
    }

    fn replay(harness: Harness, change: fn(&Path)) -> Analysis {
        let tmp = TempDir::new().unwrap();
        let name = match harness {
            Harness::Claude => ".claude/projects/p/session.jsonl",
            Harness::Codex => ".codex/sessions/rollout-session.jsonl",
            Harness::OpenCode => unreachable!(),
        };
        let path = tmp.path().join(name);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        if matches!(harness, Harness::Claude) {
            fs::write(
                &path,
                concat!(
                    r#"{"type":"user","uuid":"q","timestamp":"2026-01-01T00:00:00Z","message":{"content":"First"}}"#,
                    "\n"
                ),
            )
            .unwrap();
        } else {
            let mut out = BufWriter::new(File::create(&path).unwrap());
            writeln!(
                out,
                r#"{{"type":"session_meta","timestamp":1780000000000,"payload":{{"id":"session"}}}}"#
            )
            .unwrap();
            // The final task makes the order uncertain after the window has filled.
            for i in (0..=65_536).rev() {
                task(&mut out, 1_780_000_000_000 + i * 2);
            }
            out.flush().unwrap();
        }
        BEFORE_REPLAY.set(Some(change));
        let answer = read(
            tmp.path(),
            harness,
            "session",
            &Clock::frozen(jiff::Timestamp::UNIX_EPOCH),
            &CancellationToken::new(),
        );
        assert!(BEFORE_REPLAY.take().is_none(), "expected a replay");
        answer
    }

    #[test]
    fn claude_replays_only_the_original_prefix() {
        let answer = replay(Harness::Claude, append).unwrap().unwrap();
        assert_eq!(answer["detail"]["prompts"].as_array().unwrap().len(), 1);
        assert!(answer["detail"]["prompts"][0]["text"] == "First");
        for change in [replace, shorten] {
            assert_eq!(replay(Harness::Claude, change).err(), Some(Error::Unreadable));
        }
    }

    /// Its launch is written to the transcript after the part that is read.
    #[test]
    fn an_agent_that_starts_during_the_read_is_left_to_the_next_one() {
        let tmp = TempDir::new().unwrap();
        let project = tmp.path().join(".claude/projects/p");
        let agents = project.join("session/subagents");
        fs::create_dir_all(&agents).unwrap();
        fs::write(agents.join("agent-early.meta.json"), r#"{"description":"Early"}"#).unwrap();
        fs::write(
            project.join("session.jsonl"),
            concat!(
                r#"{"type":"user","uuid":"q","timestamp":"2026-01-01T00:00:00Z","message":{"content":"First"}}"#,
                "\n"
            ),
        )
        .unwrap();
        let shown = || {
            let clock = Clock::frozen(jiff::Timestamp::UNIX_EPOCH);
            let answer = read(
                tmp.path(),
                Harness::Claude,
                "session",
                &clock,
                &CancellationToken::new(),
            );
            let answer = answer.unwrap().unwrap();
            let children = answer["detail"]["children"].as_array().unwrap();
            children
                .iter()
                .map(|child| child["label"].to_string())
                .collect::<Vec<_>>()
        };
        AFTER_OPEN.set(Some(|path| {
            let late = path.with_extension("").join("subagents/agent-late.meta.json");
            fs::write(late, r#"{"description":"Late"}"#).unwrap();
        }));
        assert_eq!(shown(), [r#""Early""#]);
        assert!(AFTER_OPEN.take().is_none(), "expected a read");
        assert_eq!(shown(), [r#""Early""#, r#""Late""#]);
    }

    #[test]
    fn a_directory_that_cannot_be_listed_and_comes_during_the_read_changes_nothing() {
        use std::os::unix::fs::PermissionsExt as _;
        let tmp = TempDir::new().unwrap();
        let project = tmp.path().join(".claude/projects/p");
        fs::create_dir_all(project.join("session")).unwrap();
        append(&project.join("session.jsonl"));
        AFTER_OPEN.set(Some(|path| {
            let agents = path.with_extension("").join("subagents");
            fs::create_dir(&agents).unwrap();
            fs::set_permissions(&agents, fs::Permissions::from_mode(0o000)).unwrap();
        }));
        let clock = Clock::frozen(jiff::Timestamp::UNIX_EPOCH);
        let answer = read(
            tmp.path(),
            Harness::Claude,
            "session",
            &clock,
            &CancellationToken::new(),
        );
        assert!(AFTER_OPEN.take().is_none(), "expected a read");
        fs::set_permissions(project.join("session/subagents"), fs::Permissions::from_mode(0o700)).unwrap();
        assert_eq!(answer.unwrap().unwrap()["detail"]["prompts"][0]["text"], "Later");
    }

    #[test]
    fn codex_replays_only_the_original_prefix() {
        let answer = replay(Harness::Codex, append).unwrap().unwrap();
        assert_eq!(answer["projection"]["durationMs"], 65_537);
        for change in [replace, shorten] {
            assert_eq!(replay(Harness::Codex, change).err(), Some(Error::Unreadable));
        }
    }
}
