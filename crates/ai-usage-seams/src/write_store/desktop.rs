//! A look at the registry of Claude Desktop, with the members of `ClaudeDesktopSessionObservation` in
//! `packages/report-core` that the suites need.

use ai_usage_domain::desktop_session::{DesktopSession, Format, LastTurn, SweepCoverage, TitleSource, TurnStatus};
use ai_usage_domain::instant::Instant;
use serde::Deserialize;
use serde_json::Map;

use crate::SeamError;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Sweep {
    collected_at: Instant,
    completeness: Completeness,
    machine_id: String,
    observations: Vec<Observation>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Completeness {
    files_parsed: u64,
    files_seen: u64,
    rejected: u64,
    truncated: bool,
    unsupported: u64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Observation {
    account_directory: String,
    archived: bool,
    cli_session_id: String,
    created_at: Instant,
    cwd: String,
    desktop_session_id: String,
    file_modified_at: Instant,
    file_path: String,
    format: KnownFormat,
    last_activity_at: Instant,
    machine_id: String,
    observed_at: Instant,
    organization_directory: String,
    title: String,
    title_source: KnownTitleSource,
    turn_summary: Option<Turn>,
}

#[derive(Deserialize)]
enum KnownFormat {
    #[serde(rename = "claude-desktop-session-v1")]
    V1,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum KnownTitleSource {
    Auto,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Turn {
    detail: String,
    needs_action: Option<String>,
    status: String,
    summarizes_uuid: Option<String>,
}

impl Sweep {
    pub(super) fn read(self) -> Result<(String, Vec<DesktopSession>, SweepCoverage, Instant), SeamError> {
        let Completeness {
            files_parsed,
            files_seen,
            rejected,
            truncated,
            unsupported,
        } = self.completeness;
        let coverage = SweepCoverage {
            files_seen,
            files_parsed,
            unsupported,
            rejected,
            is_partial: truncated,
        };
        let sessions = self.observations.into_iter().map(Observation::read);
        Ok((
            self.machine_id,
            sessions.collect::<Result<_, _>>()?,
            coverage,
            self.collected_at,
        ))
    }
}

impl Turn {
    fn read(self) -> Result<LastTurn, SeamError> {
        let status =
            TurnStatus::of(&self.status).ok_or_else(|| SeamError::Step(format!("no turn is {}", self.status)))?;
        Ok(LastTurn {
            detail: self.detail,
            needs_action: self.needs_action,
            status,
            summarizes_uuid: self.summarizes_uuid,
        })
    }
}

impl Observation {
    /// What it does not say is what an older file of Claude Desktop leaves out.
    fn read(self) -> Result<DesktopSession, SeamError> {
        let KnownFormat::V1 = self.format;
        let KnownTitleSource::Auto = self.title_source;
        Ok(DesktopSession {
            account_directory: self.account_directory,
            archived: self.archived,
            branch: None,
            cli_session_id: self.cli_session_id,
            completed_turns: None,
            created_at: self.created_at,
            cwd: self.cwd,
            declared_pull_requests: Vec::new(),
            desktop_session_id: self.desktop_session_id,
            effort: None,
            file_modified_at: self.file_modified_at,
            file_path: self.file_path,
            format: Format::V1,
            last_activity_at: self.last_activity_at,
            last_turn_report: None,
            latest_user_frame_at: None,
            machine_id: self.machine_id,
            model: None,
            observed_at: self.observed_at,
            open_suggestions: Vec::new(),
            organization_directory: self.organization_directory,
            origin_cwd: None,
            prior_cli_session_ids: Vec::new(),
            resolved_suggestions: Map::new(),
            side_session_notes: Vec::new(),
            source_branch: None,
            spawned_from: None,
            title: self.title,
            title_source: TitleSource::Auto,
            last_turn: self.turn_summary.map(Turn::read).transpose()?,
            unsupported_reason: None,
            worktree_path: None,
            wrap_up_description: None,
            written_branches: Vec::new(),
        })
    }
}
