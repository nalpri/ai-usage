//! One registry row. A bad member costs the whole observation, and counts once.
use ai_usage_domain::desktop_session::{
    DeclaredPullRequest, DesktopSession, Format, LastTurn, MAX_DETAIL, MAX_ID, MAX_LIST, MAX_NOTES, MAX_PATH,
    MAX_REPORT, MAX_SHORT, RESOLUTIONS, SideNote, SpawnOrigin, Suggestion, TitleSource, TurnStatus,
};
use ai_usage_domain::instant::Instant;
use ai_usage_domain::text::{is_longer, trimmed};
use serde_json::Value;

use crate::work::record::{Record, text_within};

// Unlike the timestamp columns, a date inside a stored JSON object may be a number.
fn embedded_date(r: Record<'_>, name: &str) -> Option<Instant> {
    if let Some(ms) = r.get(name).as_f64() {
        #[expect(clippy::cast_possible_truncation, reason = "Date discards fractional milliseconds")]
        return Instant::from_ms(ms as i64);
    }
    r.instant(name)
}

fn list<T>(r: Record<'_>, name: &str, most: usize, item: impl Fn(&Value) -> Option<T>) -> Option<Vec<T>> {
    let value = r.json(name)?;
    let items = value.as_array()?;
    if items.len() > most {
        return None;
    }
    items.iter().map(item).collect()
}

fn names(r: Record<'_>, name: &str, most: usize) -> Option<Vec<String>> {
    list(r, name, MAX_LIST, |v| {
        text_within(v, most)
            .filter(|s| !trimmed(s).is_empty())
            .map(str::to_owned)
    })
}

pub(super) fn observation(r: Record<'_>) -> Option<DesktopSession> {
    let resolved = r.json("resolved_suggestions_json")?;
    let mut resolved = resolved.as_object()?.clone();
    if resolved.len() > MAX_LIST
        || resolved.iter().any(|(id, v)| {
            id.is_empty() || is_longer(id, MAX_ID) || !v.as_str().is_some_and(|s| RESOLUTIONS.contains(&s))
        })
    {
        return None;
    }
    resolved.shift_remove("__proto__");
    Some(DesktopSession {
        account_directory: r.named("account_directory", MAX_ID)?,
        archived: r.is_one("archived")?,
        branch: r.maybe_text("branch", MAX_SHORT)?,
        cli_session_id: r.named("cli_session_id", MAX_ID)?,
        completed_turns: r.maybe("completed_turns", Record::count)?,
        created_at: r.instant("created_at")?,
        cwd: r.named("cwd", MAX_PATH)?,
        declared_pull_requests: list(r, "declared_pull_requests_json", MAX_LIST, |v| {
            let p = r.within(v)?;
            Some(DeclaredPullRequest {
                base_ref: p.maybe_text("baseRef", MAX_SHORT)?,
                branch: p.maybe_text("branch", MAX_SHORT)?,
                host: p.named("host", MAX_SHORT)?,
                number: p.positive("number")?,
                own: p.maybe("own", Record::flag)?,
                repository: p.named("repository", MAX_SHORT)?,
                state: p.named("state", MAX_SHORT)?,
                url: p.maybe_text("url", MAX_PATH)?,
            })
        })?,
        desktop_session_id: r.named("desktop_session_id", MAX_ID)?,
        effort: r.maybe_text("effort", MAX_SHORT)?,
        file_modified_at: r.instant("file_modified_at")?,
        file_path: r.named("file_path", MAX_PATH)?,
        format: match r.get("format").as_str()? {
            "claude-desktop-session-v1" => Format::V1,
            "unsupported" => Format::Unsupported,
            _ => return None,
        },
        last_activity_at: r.instant("last_activity_at")?,
        last_turn_report: r.maybe_text("last_turn_report", MAX_REPORT)?,
        latest_user_frame_at: r.maybe("latest_user_frame_at", Record::instant)?,
        machine_id: r.named("machine_id", MAX_ID)?,
        model: r.maybe_text("model", MAX_SHORT)?,
        observed_at: r.instant("observed_at")?,
        open_suggestions: list(r, "open_suggestions_json", MAX_LIST, |v| {
            let s = r.within(v)?;
            Some(Suggestion {
                created_at: s.maybe("createdAt", embedded_date)?,
                expires_at: s.maybe("expiresAt", embedded_date)?,
                id: s.named("id", MAX_ID)?,
                title: s.named("title", MAX_SHORT)?,
                tldr: s.maybe_text("tldr", MAX_DETAIL)?,
            })
        })?,
        organization_directory: r.named("organization_directory", MAX_ID)?,
        origin_cwd: r.maybe_text("origin_cwd", MAX_PATH)?,
        prior_cli_session_ids: names(r, "prior_cli_session_ids_json", MAX_ID)?,
        resolved_suggestions: resolved,
        side_session_notes: list(r, "side_session_notes_json", MAX_NOTES, |v| {
            let n = r.within(v)?;
            Some(SideNote {
                at: embedded_date(n, "at")?,
                report: n.text("report", MAX_REPORT)?,
                session_id: n.named("sessionId", MAX_ID)?,
                title: n.text("title", MAX_SHORT)?,
            })
        })?,
        source_branch: r.maybe_text("source_branch", MAX_SHORT)?,
        spawned_from: r.maybe("spawned_from_session_id", |r, name| {
            Some(SpawnOrigin {
                session_id: r.named(name, MAX_ID)?,
                side_session: r.is_one("spawned_from_side_session"),
                task_id: r.maybe_text("spawned_from_task_id", MAX_ID)?,
                title: r.maybe_text("spawned_from_title", MAX_SHORT)?,
            })
        })?,
        title: r.text("title", MAX_SHORT)?,
        title_source: match r.get("title_source").as_str()? {
            "auto" => TitleSource::Auto,
            "tool" => TitleSource::Tool,
            "unknown" => TitleSource::Unknown,
            _ => return None,
        },
        last_turn: r.maybe("status_category", |r, name| {
            Some(LastTurn {
                status: TurnStatus::of(r.get(name).as_str()?)?,
                detail: r.text("status_detail", MAX_DETAIL)?,
                needs_action: r.maybe_text("needs_action", MAX_DETAIL)?,
                summarizes_uuid: r.maybe_text("summarizes_uuid", MAX_ID)?,
            })
        })?,
        unsupported_reason: r.maybe_text("unsupported_reason", MAX_DETAIL)?,
        worktree_path: r.maybe_text("worktree_path", MAX_PATH)?,
        wrap_up_description: r.maybe_text("wrap_up_description", MAX_REPORT)?,
        written_branches: names(r, "written_branches_json", MAX_SHORT)?,
    })
}
