//! What Claude Desktop keeps of its Sessions, in the store. The counterpart of the import of
//! `claude-desktop-session-store.ts` in `packages/usage-store`.
//!
//! There is one row for each Session, and Desktop writes its file again at every turn. So the row is what the last look
//! found, and only what the Session [declared](declarations) of its turns has a history.
//!
//! No report shows any of it but the title, so nothing but another title makes another report.

mod declarations;
pub(crate) mod rule;
pub(crate) mod stored;

use ai_usage_domain::desktop_session::{DesktopSession, SweepCoverage};
use ai_usage_domain::instant::Instant;
use ai_usage_domain::json_output::to_string;
use ai_usage_store::{StoreError, StoreErrorReason, StoreFailure};
use rusqlite::{Connection, OptionalExtension as _, named_params, params};

use crate::StoreWriter;
use crate::projection::DesktopTitles;
use crate::rows::advance_generation;
use declarations::Declarations;

const RECORD: &str = "importClaudeDesktopSessions";

/// Says that a look at the registry began. However it ends, the one before it is not taken for the latest any more.
pub fn begin_sweep(writer: &mut StoreWriter, machine_id: &str, now: Instant) -> Result<(), StoreError> {
    let nothing_yet = SweepCoverage {
        is_partial: true,
        ..SweepCoverage::default()
    };
    writer.transaction(RECORD, |store| Ok(cover(store, machine_id, &nothing_yet, now)?))
}

/// What an import made another in the store.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct ImportedSweep {
    /// A Session of Claude Code has another title than before, so the report is out of date.
    pub has_other_titles: bool,
    /// A Session is new, or its file is not the one of the last look.
    pub has_other_sessions: bool,
}

/// Stores what a look found.
pub fn import_sweep(
    writer: &mut StoreWriter,
    machine_id: &str,
    (sessions, coverage): (&[DesktopSession], &SweepCoverage),
    now: Instant,
) -> Result<ImportedSweep, StoreError> {
    writer.transaction(RECORD, |store| {
        let before = DesktopTitles::read(store)?;
        let declarations = Declarations::of(store);
        let mut has_other_sessions = false;
        for session in sessions {
            let kept = keep(store, session, now)?;
            has_other_sessions |= kept == Kept::Anew;
            if kept == Kept::AsItWas && declarations.has_current(session)? {
                continue;
            }
            declarations.go_on(session)?;
        }
        cover(store, machine_id, coverage, now)?;
        let has_other_titles = !DesktopTitles::read(store)?.name_the_same(&before);
        if has_other_titles {
            advance_generation(store)?;
        }
        Ok(ImportedSweep {
            has_other_titles,
            has_other_sessions,
        })
    })
}

#[derive(Clone, Copy, Eq, PartialEq)]
enum Kept {
    /// The file is the one of the last look.
    AsItWas,
    Anew,
}

fn keep(store: &Connection, session: &DesktopSession, now: Instant) -> Result<Kept, StoreFailure> {
    let digest = session.digest().map_err(|error| not_json(&error))?;
    let is_as_it_was = store
        .prepare_cached(
            "SELECT content_hash = ? AND file_modified_at = ? FROM claude_desktop_sessions
             WHERE machine_id = ? AND desktop_session_id = ?",
        )?
        .query_row(
            params![
                digest,
                session.file_modified_at.to_string(),
                session.machine_id,
                session.desktop_session_id
            ],
            |row| row.get(0),
        )
        .optional()?;
    if is_as_it_was == Some(true) {
        store
            .prepare_cached(
                "UPDATE claude_desktop_sessions SET observed_at = ? WHERE machine_id = ? AND desktop_session_id = ?",
            )?
            .execute(params![
                session.observed_at.to_string(),
                session.machine_id,
                session.desktop_session_id
            ])?;
        return Ok(Kept::AsItWas);
    }
    write(store, session, &digest, now)?;
    Ok(Kept::Anew)
}

fn write(store: &Connection, session: &DesktopSession, digest: &str, now: Instant) -> Result<(), StoreFailure> {
    let turn = session.last_turn.as_ref();
    let origin = session.spawned_from.as_ref();
    let (text, now) = (|instant: Instant| instant.to_string(), now.to_string());
    store
        .prepare_cached(
            "INSERT INTO claude_desktop_sessions (
               machine_id, desktop_session_id, account_directory, organization_directory, cli_session_id,
               prior_cli_session_ids_json, file_path, file_modified_at, observed_at, format, unsupported_reason,
               content_hash, title, title_source, created_at, last_activity_at, archived, completed_turns, model, effort,
               cwd, origin_cwd, worktree_path, branch, source_branch, written_branches_json, status_category,
               status_detail, needs_action, summarizes_uuid, wrap_up_description, last_turn_report,
               spawned_from_session_id, spawned_from_task_id, spawned_from_title, spawned_from_side_session,
               open_suggestions_json, resolved_suggestions_json, declared_pull_requests_json, side_session_notes_json,
               first_imported_at, last_imported_at, latest_user_frame_at
             ) VALUES (
               :machine_id, :desktop_session_id, :account_directory, :organization_directory, :cli_session_id,
               :prior_cli_session_ids, :file_path, :file_modified_at, :observed_at, :format, :unsupported_reason,
               :content_hash, :title, :title_source, :created_at, :last_activity_at, :archived, :completed_turns, :model,
               :effort, :cwd, :origin_cwd, :worktree_path, :branch, :source_branch, :written_branches, :status_category,
               :status_detail, :needs_action, :summarizes_uuid, :wrap_up_description, :last_turn_report,
               :spawned_from_session_id, :spawned_from_task_id, :spawned_from_title, :spawned_from_side_session,
               :open_suggestions, :resolved_suggestions, :declared_pull_requests, :side_session_notes,
               :now, :now, :latest_user_frame_at
             )
             ON CONFLICT(machine_id, desktop_session_id) DO UPDATE SET
               account_directory = excluded.account_directory,
               organization_directory = excluded.organization_directory,
               cli_session_id = excluded.cli_session_id,
               prior_cli_session_ids_json = excluded.prior_cli_session_ids_json,
               file_path = excluded.file_path,
               file_modified_at = excluded.file_modified_at,
               observed_at = excluded.observed_at,
               format = excluded.format,
               unsupported_reason = excluded.unsupported_reason,
               content_hash = excluded.content_hash,
               title = excluded.title,
               title_source = excluded.title_source,
               created_at = excluded.created_at,
               last_activity_at = excluded.last_activity_at,
               archived = excluded.archived,
               completed_turns = excluded.completed_turns,
               model = excluded.model,
               effort = excluded.effort,
               cwd = excluded.cwd,
               origin_cwd = excluded.origin_cwd,
               worktree_path = excluded.worktree_path,
               branch = excluded.branch,
               source_branch = excluded.source_branch,
               written_branches_json = excluded.written_branches_json,
               status_category = excluded.status_category,
               status_detail = excluded.status_detail,
               needs_action = excluded.needs_action,
               summarizes_uuid = excluded.summarizes_uuid,
               wrap_up_description = excluded.wrap_up_description,
               last_turn_report = excluded.last_turn_report,
               spawned_from_session_id = excluded.spawned_from_session_id,
               spawned_from_task_id = excluded.spawned_from_task_id,
               spawned_from_title = excluded.spawned_from_title,
               spawned_from_side_session = excluded.spawned_from_side_session,
               open_suggestions_json = excluded.open_suggestions_json,
               resolved_suggestions_json = excluded.resolved_suggestions_json,
               declared_pull_requests_json = excluded.declared_pull_requests_json,
               side_session_notes_json = excluded.side_session_notes_json,
               last_imported_at = excluded.last_imported_at,
               latest_user_frame_at = excluded.latest_user_frame_at",
        )?
        .execute(named_params! {
            ":machine_id": session.machine_id,
            ":desktop_session_id": session.desktop_session_id,
            ":account_directory": session.account_directory,
            ":organization_directory": session.organization_directory,
            ":cli_session_id": session.cli_session_id,
            ":prior_cli_session_ids": json(&session.prior_cli_session_ids)?,
            ":file_path": session.file_path,
            ":file_modified_at": text(session.file_modified_at),
            ":observed_at": text(session.observed_at),
            ":format": session.format.as_str(),
            ":unsupported_reason": session.unsupported_reason,
            ":content_hash": digest,
            ":title": session.title,
            ":title_source": session.title_source.as_str(),
            ":created_at": text(session.created_at),
            ":last_activity_at": text(session.last_activity_at),
            ":archived": session.archived,
            ":completed_turns": session.completed_turns,
            ":model": session.model,
            ":effort": session.effort,
            ":cwd": session.cwd,
            ":origin_cwd": session.origin_cwd,
            ":worktree_path": session.worktree_path,
            ":branch": session.branch,
            ":source_branch": session.source_branch,
            ":written_branches": json(&session.written_branches)?,
            ":status_category": turn.map(|turn| turn.status.as_str()),
            ":status_detail": turn.map(|turn| &turn.detail),
            ":needs_action": turn.and_then(|turn| turn.needs_action.as_ref()),
            ":summarizes_uuid": turn.and_then(|turn| turn.summarizes_uuid.as_ref()),
            ":wrap_up_description": session.wrap_up_description,
            ":last_turn_report": session.last_turn_report,
            ":spawned_from_session_id": origin.map(|origin| &origin.session_id),
            ":spawned_from_task_id": origin.and_then(|origin| origin.task_id.as_ref()),
            ":spawned_from_title": origin.and_then(|origin| origin.title.as_ref()),
            ":spawned_from_side_session": origin.and_then(|origin| origin.side_session),
            ":open_suggestions": json(&session.open_suggestions)?,
            ":resolved_suggestions": json(&session.resolved_suggestions)?,
            ":declared_pull_requests": json(&session.declared_pull_requests)?,
            ":side_session_notes": json(&session.side_session_notes)?,
            ":now": now,
            ":latest_user_frame_at": session.latest_user_frame_at.map(text),
        })?;
    Ok(())
}

/// How much of the registry the last look read.
fn cover(store: &Connection, machine_id: &str, coverage: &SweepCoverage, now: Instant) -> Result<(), rusqlite::Error> {
    store
        .prepare_cached(
            "INSERT INTO claude_desktop_collection_state (
               machine_id, collected_at, files_seen, files_parsed, unsupported, rejected, truncated
             ) VALUES (?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(machine_id) DO UPDATE SET
               collected_at = excluded.collected_at,
               files_seen = excluded.files_seen,
               files_parsed = excluded.files_parsed,
               unsupported = excluded.unsupported,
               rejected = excluded.rejected,
               truncated = excluded.truncated",
        )?
        .execute(params![
            machine_id,
            now.to_string(),
            coverage.files_seen,
            coverage.files_parsed,
            coverage.unsupported,
            coverage.rejected,
            coverage.is_partial,
        ])
        .map(drop)
}

pub(crate) fn json(part: &impl serde::Serialize) -> Result<String, StoreFailure> {
    to_string(part).map_err(|error| not_json(&error))
}

fn not_json(error: &serde_json::Error) -> StoreFailure {
    StoreFailure::stated(StoreErrorReason::StorageFailure, error.to_string())
}
