//! What a client asks the engine to do.

use std::collections::HashSet;

use ai_usage_config::catalogue::{SourceGroup, SourceId};
use ai_usage_config::sections::project_aliases::ProjectAlias;
use ai_usage_config::sections::project_groups::{ProjectGroup, ProjectSelector};
use ai_usage_domain::work_command::WorkThreadCommand;
use serde::Serialize;
use serde_json::{Map, Value};

use crate::bounds;
use crate::document::Document;
use crate::error::ContractError;
use crate::identity::{ConfirmationToken, DocumentDigest, HandoffId, ProjectSourceReference, PublicationRevision};
use crate::javascript::{trimmed, units};
use crate::reading::{Field, Members, Read, each, flag, hold, list, object, read, shaped, text, within_size, word};
use crate::vocabulary::vocabulary;
use crate::work_thread;

const CAMPAIGN_KEY: usize = 64 * 1024;
const CAMPAIGN_LABEL_UNITS: usize = 256;

vocabulary! {
    /// The commands of protocol version 5.
    pub enum CommandName {
        CancelDelegation = "cancel-delegation",
        CollectFreshQuota = "collect-fresh-quota",
        CollectFreshReport = "collect-fresh-report",
        ConfirmMerge = "confirm-merge",
        DetectAll = "detect-all",
        ImportCursor = "import-cursor",
        PreviewMerge = "preview-merge",
        Publish = "publish",
        QualifyDelegation = "qualify-delegation",
        QualifyReviewRouting = "qualify-review-routing",
        RecordDelegationEvaluation = "record-delegation-evaluation",
        ReleaseReviewReservation = "release-review-reservation",
        ReplaceProjectAliases = "replace-project-aliases",
        ReplaceProjectGroups = "replace-project-groups",
        ReplaceProjectGroupsByReference = "replace-project-groups-by-reference",
        RunAllEnabled = "run-all-enabled",
        RunSource = "run-source",
        SetCampaignLabelOverride = "set-campaign-label-override",
        SetMachineLabel = "set-machine-label",
        SetSourceEnabled = "set-source-enabled",
        StartDelegation = "start-delegation",
        StartReviewAttempt = "start-review-attempt",
        StopReviewAttempt = "stop-review-attempt",
        UpdateDelegationConfig = "update-delegation-config",
        WorkThread = "work-thread",
    }
}

vocabulary! {
    /// A harness whose Sessions are collected.
    pub enum Harness {
        Claude = "claude",
        Codex = "codex",
        Opencode = "opencode",
        Cursor = "cursor",
    }
}

vocabulary! {
    pub enum QualificationPurpose {
        Delegation = "delegation",
        Simulation = "simulation",
    }
}

vocabulary! {
    /// Who may record an evaluation by a command. The engine records its own checks without one.
    pub enum EvaluationAuthor {
        CallingModel = "calling-model",
        Operator = "operator",
    }
}

/// The file a merge or an import reads.
#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "kebab-case", rename_all_fields = "camelCase")]
pub enum FileInput {
    /// A file the web server received and left in the engine's inbox.
    InboxHandoff { handoff_id: HandoffId },
    /// A file the person at the terminal named.
    OperatorFile { file_path: String },
}

/// The Session a review is about.
#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewTarget {
    /// The Claude Desktop session that declared the transcript, when it is known.
    pub desktop_session_id: Option<String>,
    pub harness: String,
    pub source_session_id: String,
}

/// A project group whose sources the browser only knows by reference.
#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
pub struct ProjectGroupReference {
    pub id: String,
    pub name: String,
    pub sources: Vec<ProjectSourceReference>,
}

/// The one thing a review may do.
#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum ReviewAction {
    ReadOnlyReview,
}

/// The requests, selections, evaluations and settings of delegation are read by the engine, which answers what is wrong
/// with them. Here they are objects of a bounded size.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(tag = "command", rename_all = "kebab-case", rename_all_fields = "camelCase")]
pub enum Command {
    CancelDelegation {
        job_id: String,
    },
    CollectFreshQuota,
    /// Reads the Sessions of one harness, or of all of them, and publishes a report.
    CollectFreshReport {
        harness: Option<Harness>,
        include_cursor: bool,
    },
    ConfirmMerge {
        confirmation_token: ConfirmationToken,
        document_digest: DocumentDigest,
        input: FileInput,
    },
    DetectAll,
    ImportCursor {
        input: FileInput,
    },
    PreviewMerge {
        input: FileInput,
    },
    Publish,
    QualifyDelegation {
        purpose: QualificationPurpose,
        request: Map<String, Value>,
    },
    QualifyReviewRouting {
        target: ReviewTarget,
    },
    RecordDelegationEvaluation {
        author: EvaluationAuthor,
        author_label: Option<String>,
        evaluation: Map<String, Value>,
        job_id: String,
    },
    /// The person declares that the review of a lost attempt no longer runs.
    ReleaseReviewReservation {
        attempt_id: String,
    },
    ReplaceProjectAliases {
        project_aliases: Vec<ProjectAlias>,
    },
    ReplaceProjectGroups {
        project_groups: Vec<ProjectGroup>,
    },
    ReplaceProjectGroupsByReference {
        project_groups: Vec<ProjectGroupReference>,
        /// The publication the references were read in.
        revision: PublicationRevision,
    },
    RunAllEnabled,
    RunSource {
        source_id: SourceId,
    },
    SetCampaignLabelOverride {
        campaign_key: String,
        /// `None` takes the label back.
        label: Option<String>,
    },
    SetMachineLabel {
        label: String,
    },
    SetSourceEnabled {
        enabled: bool,
        source_id: SourceId,
    },
    StartDelegation {
        idempotency_key: String,
        request: Map<String, Value>,
        selection: Map<String, Value>,
    },
    StartReviewAttempt {
        action: ReviewAction,
        candidate_id: String,
        target: ReviewTarget,
    },
    StopReviewAttempt {
        attempt_id: String,
    },
    /// Writes the sections that are there. At least one is.
    UpdateDelegationConfig {
        #[serde(skip_serializing_if = "Option::is_none")]
        delegation: Option<Map<String, Value>>,
        #[serde(skip_serializing_if = "Option::is_none")]
        executors: Option<Vec<Value>>,
        expected_revision: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        review_targets: Option<Vec<Value>>,
    },
    WorkThread {
        input: WorkThreadCommand,
    },
}

impl Command {
    pub const fn name(&self) -> CommandName {
        match self {
            Self::CancelDelegation { .. } => CommandName::CancelDelegation,
            Self::CollectFreshQuota => CommandName::CollectFreshQuota,
            Self::CollectFreshReport { .. } => CommandName::CollectFreshReport,
            Self::ConfirmMerge { .. } => CommandName::ConfirmMerge,
            Self::DetectAll => CommandName::DetectAll,
            Self::ImportCursor { .. } => CommandName::ImportCursor,
            Self::PreviewMerge { .. } => CommandName::PreviewMerge,
            Self::Publish => CommandName::Publish,
            Self::QualifyDelegation { .. } => CommandName::QualifyDelegation,
            Self::QualifyReviewRouting { .. } => CommandName::QualifyReviewRouting,
            Self::RecordDelegationEvaluation { .. } => CommandName::RecordDelegationEvaluation,
            Self::ReleaseReviewReservation { .. } => CommandName::ReleaseReviewReservation,
            Self::ReplaceProjectAliases { .. } => CommandName::ReplaceProjectAliases,
            Self::ReplaceProjectGroups { .. } => CommandName::ReplaceProjectGroups,
            Self::ReplaceProjectGroupsByReference { .. } => CommandName::ReplaceProjectGroupsByReference,
            Self::RunAllEnabled => CommandName::RunAllEnabled,
            Self::RunSource { .. } => CommandName::RunSource,
            Self::SetCampaignLabelOverride { .. } => CommandName::SetCampaignLabelOverride,
            Self::SetMachineLabel { .. } => CommandName::SetMachineLabel,
            Self::SetSourceEnabled { .. } => CommandName::SetSourceEnabled,
            Self::StartDelegation { .. } => CommandName::StartDelegation,
            Self::StartReviewAttempt { .. } => CommandName::StartReviewAttempt,
            Self::StopReviewAttempt { .. } => CommandName::StopReviewAttempt,
            Self::UpdateDelegationConfig { .. } => CommandName::UpdateDelegationConfig,
            Self::WorkThread { .. } => CommandName::WorkThread,
        }
    }

    /// The command as whoever reads it gets it, such as with a label that is trimmed.
    pub(crate) fn as_read(&self) -> Result<Self, ContractError> {
        let value = serde_json::to_value(self).map_err(|_| ContractError::invalid("A command has no JSON."))?;
        Self::read(&value)
    }

    /// Reads a command the browser sent. The browser never names a path and never starts a delegation.
    pub fn read_from_web(value: &Value) -> Result<Self, ContractError> {
        let command = Self::read(value)?;
        match command.refusal_from_web() {
            Some(message) => Err(ContractError::invalid(message)),
            None => Ok(command),
        }
    }

    fn refusal_from_web(&self) -> Option<&'static str> {
        match self {
            Self::ConfirmMerge { input, .. } | Self::ImportCursor { input } | Self::PreviewMerge { input } => {
                matches!(input, FileInput::OperatorFile { .. })
                    .then_some("Web usage engine commands cannot name operator file paths.")
            }
            Self::ReplaceProjectGroups { project_groups } => project_groups
                .iter()
                .flat_map(|group| &group.sources)
                .any(|selector| selector.source_path.is_some())
                .then_some("Web usage engine project groups cannot name source paths."),
            Self::ReplaceProjectAliases { .. } => {
                Some("Web usage engine commands cannot replace path-bearing project aliases.")
            }
            Self::StartDelegation { .. } => Some("Web usage engine commands cannot start a delegation."),
            Self::CancelDelegation { .. }
            | Self::CollectFreshQuota
            | Self::CollectFreshReport { .. }
            | Self::DetectAll
            | Self::Publish
            | Self::QualifyDelegation { .. }
            | Self::QualifyReviewRouting { .. }
            | Self::RecordDelegationEvaluation { .. }
            | Self::ReleaseReviewReservation { .. }
            | Self::ReplaceProjectGroupsByReference { .. }
            | Self::RunAllEnabled
            | Self::RunSource { .. }
            | Self::SetCampaignLabelOverride { .. }
            | Self::SetMachineLabel { .. }
            | Self::SetSourceEnabled { .. }
            | Self::StartReviewAttempt { .. }
            | Self::StopReviewAttempt { .. }
            | Self::UpdateDelegationConfig { .. }
            | Self::WorkThread { .. } => None,
        }
    }
}

/// The sources a fresh report reads: the Sessions that were asked for, and the savings that go with them.
pub fn fresh_report_sources(harness: Option<Harness>, include_cursor: bool) -> Vec<SourceId> {
    let is_asked_for = |source: &SourceId| match source.definition().group {
        SourceGroup::Sessions { harness: of_source } => {
            harness.is_none_or(|harness| harness.as_str() == of_source)
                && (include_cursor || of_source != Harness::Cursor.as_str())
        }
        SourceGroup::ProviderUsage | SourceGroup::Enrichments => false,
    };
    let mut sources: Vec<SourceId> = SourceId::ALL.into_iter().filter(is_asked_for).collect();
    if !sources.is_empty() {
        sources.push(SourceId::RtkSavings);
    }
    sources
}

impl Document for Command {
    fn read(value: &Value) -> Result<Self, ContractError> {
        within_size(value, bounds::COMMAND, "Usage engine command")?;
        let Some(name) = value.get("command").and_then(Value::as_str) else {
            return Err(ContractError::invalid("Usage engine command must be an object."));
        };
        let Some(name) = CommandName::parse(name) else {
            return Err(ContractError::invalid("Usage engine command kind is unknown."));
        };
        // The browser shows the refusals of these two, so they have sentences of their own.
        if name == CommandName::ReplaceProjectGroupsByReference {
            return project_groups_by_reference(value);
        }
        if name == CommandName::SetCampaignLabelOverride {
            return campaign_label(value);
        }
        read(value, &format!("Usage engine {name} command is invalid"), |field| {
            command(name, field)
        })
    }
}

fn command(name: CommandName, field: &Field<'_>) -> Read<Command> {
    let with = |names: &[&str]| {
        let names: Vec<&str> = names.iter().copied().chain(["command"]).collect();
        field.members(&names)
    };
    Ok(match name {
        CommandName::CancelDelegation => Command::CancelDelegation {
            job_id: with(&["jobId"])?.required("jobId", identifier())?,
        },
        CommandName::CollectFreshQuota => with(&[]).map(|_| Command::CollectFreshQuota)?,
        CommandName::CollectFreshReport => {
            let members = with(&["harness", "includeCursor"])?;
            Command::CollectFreshReport {
                harness: members.nullable("harness", word)?,
                include_cursor: members.required("includeCursor", flag)?,
            }
        }
        CommandName::ConfirmMerge => {
            let members = with(&["confirmationToken", "documentDigest", "input"])?;
            Command::ConfirmMerge {
                confirmation_token: members.required("confirmationToken", shaped)?,
                document_digest: members.required("documentDigest", shaped)?,
                input: members.required("input", file_input)?,
            }
        }
        CommandName::DetectAll => with(&[]).map(|_| Command::DetectAll)?,
        CommandName::ImportCursor => Command::ImportCursor {
            input: with(&["input"])?.required("input", file_input)?,
        },
        CommandName::PreviewMerge => Command::PreviewMerge {
            input: with(&["input"])?.required("input", file_input)?,
        },
        CommandName::Publish => with(&[]).map(|_| Command::Publish)?,
        CommandName::QualifyDelegation => {
            let members = with(&["purpose", "request"])?;
            Command::QualifyDelegation {
                purpose: members.required("purpose", word)?,
                request: members.required("request", object)?,
            }
        }
        CommandName::QualifyReviewRouting => Command::QualifyReviewRouting {
            target: with(&["target"])?.required("target", review_target)?,
        },
        CommandName::RecordDelegationEvaluation => {
            let members = with(&["author", "authorLabel", "evaluation", "jobId"])?;
            Command::RecordDelegationEvaluation {
                author: members.required("author", word)?,
                author_label: members.nullable("authorLabel", text(bounds::MESSAGE))?,
                evaluation: members.required("evaluation", object)?,
                job_id: members.required("jobId", identifier())?,
            }
        }
        CommandName::ReleaseReviewReservation => Command::ReleaseReviewReservation {
            attempt_id: with(&["attemptId"])?.required("attemptId", identifier())?,
        },
        CommandName::ReplaceProjectAliases => Command::ReplaceProjectAliases {
            project_aliases: with(&["projectAliases"])?
                .required("projectAliases", each(bounds::PROJECT_ALIASES, project_alias))?,
        },
        CommandName::ReplaceProjectGroups => Command::ReplaceProjectGroups {
            project_groups: project_groups(&with(&["projectGroups"])?)?,
        },
        CommandName::RunAllEnabled => with(&[]).map(|_| Command::RunAllEnabled)?,
        CommandName::RunSource => Command::RunSource {
            source_id: with(&["sourceId"])?.required("sourceId", word)?,
        },
        CommandName::SetMachineLabel => Command::SetMachineLabel {
            label: with(&["label"])?.required("label", text(bounds::MESSAGE))?,
        },
        CommandName::SetSourceEnabled => {
            let members = with(&["enabled", "sourceId"])?;
            Command::SetSourceEnabled {
                enabled: members.required("enabled", flag)?,
                source_id: members.required("sourceId", word)?,
            }
        }
        CommandName::StartDelegation => {
            let members = with(&["idempotencyKey", "request", "selection"])?;
            Command::StartDelegation {
                idempotency_key: members.required("idempotencyKey", idempotency_key)?,
                request: members.required("request", object)?,
                selection: members.required("selection", object)?,
            }
        }
        CommandName::StartReviewAttempt => {
            let members = with(&["action", "candidateId", "target"])?;
            members.is("action", "read-only-review")?;
            Command::StartReviewAttempt {
                action: ReviewAction::ReadOnlyReview,
                candidate_id: members.required("candidateId", identifier())?,
                target: members.required("target", review_target)?,
            }
        }
        CommandName::StopReviewAttempt => Command::StopReviewAttempt {
            attempt_id: with(&["attemptId"])?.required("attemptId", identifier())?,
        },
        CommandName::UpdateDelegationConfig => delegation_config(&with(&[
            "delegation",
            "executors",
            "expectedRevision",
            "reviewTargets",
        ])?)?,
        CommandName::WorkThread => Command::WorkThread {
            input: with(&["input"])?.required("input", work_thread::command)?,
        },
        CommandName::ReplaceProjectGroupsByReference | CommandName::SetCampaignLabelOverride => {
            return field.refused("Expected another command");
        }
    })
}

fn identifier() -> impl Fn(&Field<'_>) -> Read<String> {
    text(bounds::REVIEW_IDENTIFIER)
}

fn idempotency_key(field: &Field<'_>) -> Read<String> {
    let key = field.text()?;
    let is_plain = |byte: u8| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b':' | b'-');
    if !(8..=128).contains(&key.len()) || !key.bytes().all(is_plain) {
        return field.refused("Expected 8 to 128 plain characters");
    }
    Ok(key.to_owned())
}

fn review_target(field: &Field<'_>) -> Read<ReviewTarget> {
    let members = field.members(&["desktopSessionId", "harness", "sourceSessionId"])?;
    Ok(ReviewTarget {
        desktop_session_id: members.loose("desktopSessionId", identifier())?,
        harness: members.required("harness", text(bounds::MESSAGE))?,
        source_session_id: members.required("sourceSessionId", identifier())?,
    })
}

fn file_input(field: &Field<'_>) -> Read<FileInput> {
    let kinds = field.any_members()?;
    match kinds.required("kind", Field::text)? {
        "inbox-handoff" => {
            let members = field.members(&["handoffId", "kind"])?;
            Ok(FileInput::InboxHandoff {
                handoff_id: members.required("handoffId", shaped)?,
            })
        }
        "operator-file" => {
            let members = field.members(&["filePath", "kind"])?;
            let file_path = members.required("filePath", text(bounds::FILE_PATH))?;
            hold(
                &members,
                "filePath",
                !file_path.contains('\0'),
                "Expected a path without NUL",
            )?;
            Ok(FileInput::OperatorFile { file_path })
        }
        _ => kinds.refused("kind", "Expected a known word"),
    }
}

fn delegation_config(members: &Members<'_>) -> Read<Command> {
    let delegation = members.optional("delegation", object)?;
    let executors = members.optional("executors", list)?;
    let review_targets = members.optional("reviewTargets", list)?;
    let expected_revision = members.required("expectedRevision", text(bounds::DELEGATION_REVISION))?;
    hold(
        members,
        "delegation",
        delegation.is_some() || executors.is_some() || review_targets.is_some(),
        "Expected a section to write",
    )?;
    Ok(Command::UpdateDelegationConfig {
        delegation,
        executors,
        expected_revision,
        review_targets,
    })
}

fn project_alias(field: &Field<'_>) -> Read<ProjectAlias> {
    let members = field.members(&["match", "name"])?;
    Ok(ProjectAlias {
        matches: members.required("match", each(bounds::PROJECT_ALIAS_MATCHES, text(bounds::FILE_PATH)))?,
        name: members.required("name", text(bounds::MESSAGE))?,
    })
}

fn project_groups(members: &Members<'_>) -> Read<Vec<ProjectGroup>> {
    let groups = members.required("projectGroups", each(bounds::PROJECT_GROUPS, project_group))?;
    let ids: HashSet<&str> = groups.iter().map(|group| group.id.as_str()).collect();
    let has_shared_source = groups.iter().enumerate().any(|(index, group)| {
        let mut later = groups.iter().skip(index + 1).flat_map(|group| &group.sources);
        later.any(|theirs| group.sources.iter().any(|ours| ours.overlaps(theirs)))
    });
    hold(
        members,
        "projectGroups",
        ids.len() == groups.len() && !has_shared_source,
        "Expected distinct groups without a source in common",
    )?;
    Ok(groups)
}

fn project_group(field: &Field<'_>) -> Read<ProjectGroup> {
    let members = field.members(&["id", "name", "sources"])?;
    let group = ProjectGroup {
        id: members.required("id", text(bounds::MESSAGE))?,
        name: members.required("name", text(bounds::MESSAGE))?,
        sources: members.required("sources", each(usize::MAX, project_selector))?,
    };
    hold(&members, "sources", !group.sources.is_empty(), "Expected a source")?;
    Ok(group)
}

fn project_selector(field: &Field<'_>) -> Read<ProjectSelector> {
    let members = field.members(&["gitRemote", "machineId", "project", "sourcePath"])?;
    let selector = ProjectSelector {
        git_remote: members.optional("gitRemote", text(bounds::FILE_PATH))?,
        machine_id: members.optional("machineId", text(bounds::FILE_PATH))?,
        project: members.optional("project", text(bounds::FILE_PATH))?,
        source_path: members.optional("sourcePath", text(bounds::FILE_PATH))?,
    };
    if selector == ProjectSelector::default() {
        return field.refused("Expected something to match");
    }
    Ok(selector)
}

/// The editor of project groups shows the refusal, so each fault has its sentence, and the first one in this order is
/// told: the members of the command, each group in turn, the revision.
fn project_groups_by_reference(value: &Value) -> Result<Command, ContractError> {
    let refused = |message: &str| Err(ContractError::invalid(message));
    let Some(command) = exactly(value, ["command", "projectGroups", "revision"]) else {
        return refused("Usage engine replace-project-groups-by-reference command contains unknown fields.");
    };
    let groups = command.get("projectGroups").and_then(Value::as_array);
    let Some(groups) = groups.filter(|groups| groups.len() <= bounds::PROJECT_GROUPS) else {
        return refused("Usage engine project group references are invalid or exceed their limit.");
    };
    let mut project_groups: Vec<ProjectGroupReference> = Vec::with_capacity(groups.len());
    for group in groups {
        let group = project_group_reference(group, &project_groups)?;
        project_groups.push(group);
    }
    let revision = command.get("revision").and_then(Value::as_str);
    match revision.map(PublicationRevision::parse) {
        Some(Ok(revision)) => Ok(Command::ReplaceProjectGroupsByReference {
            project_groups,
            revision,
        }),
        _ => refused("Usage engine publication revision is invalid."),
    }
}

fn project_group_reference(
    value: &Value,
    earlier: &[ProjectGroupReference],
) -> Result<ProjectGroupReference, ContractError> {
    let refused = |message: &str| Err(ContractError::invalid(message));
    let Some(group) = exactly(value, ["id", "name", "sources"]) else {
        return refused("Usage engine project group reference contains unknown or missing fields.");
    };
    let named = |member: &str| {
        let text = group.get(member).and_then(Value::as_str);
        text.filter(|text| !text.is_empty() && text.len() <= bounds::MESSAGE)
    };
    let sources = group.get("sources").and_then(Value::as_array);
    let Some(sources) = sources.filter(|sources| !sources.is_empty()) else {
        return refused("Usage engine project group source references are invalid.");
    };
    let Some(id) = named("id") else {
        return refused("Project group ID is invalid or exceeds its byte limit.");
    };
    if earlier.iter().any(|group| group.id == id) {
        return refused("Usage engine project group reference IDs must be unique.");
    }
    let mut references = Vec::with_capacity(sources.len());
    for source in sources {
        match source.as_str().map(ProjectSourceReference::parse) {
            Some(Ok(reference)) => references.push(reference),
            _ => return refused("Usage engine project source reference is invalid."),
        }
    }
    if references.iter().collect::<HashSet<_>>().len() != references.len() {
        return refused("Usage engine project group source references must be unique.");
    }
    let Some(name) = named("name") else {
        return refused("Project group name is invalid or exceeds its byte limit.");
    };
    Ok(ProjectGroupReference {
        id: id.to_owned(),
        name: name.to_owned(),
        sources: references,
    })
}

fn exactly<'a, const COUNT: usize>(value: &'a Value, names: [&str; COUNT]) -> Option<&'a Map<String, Value>> {
    let members = value.as_object()?;
    let has_them = members.len() == COUNT && names.iter().all(|name| members.contains_key(*name));
    has_them.then_some(members)
}

/// The page that renames a campaign shows the refusal, so each fault has its sentence.
fn campaign_label(value: &Value) -> Result<Command, ContractError> {
    let refused = |message: String| Err(ContractError::invalid(message));
    let Some(command) = exactly(value, ["campaignKey", "command", "label"]) else {
        return refused("Invalid campaign label mutation: expected exactly campaignKey and label".to_owned());
    };
    let campaign_key = command.get("campaignKey").and_then(Value::as_str);
    let Some(campaign_key) = campaign_key.filter(|key| !key.is_empty()) else {
        return refused("Invalid campaign label override: campaignKey must be a non-empty string".to_owned());
    };
    if campaign_key.len() > CAMPAIGN_KEY {
        return refused(format!(
            "Invalid campaign label override: campaignKey exceeds {CAMPAIGN_KEY} bytes"
        ));
    }
    let label = match command.get("label") {
        Some(Value::Null) => None,
        Some(Value::String(label)) => Some(trimmed(label).to_owned()),
        _ => return refused("Invalid campaign label override: label must be a string".to_owned()),
    };
    if label.as_deref() == Some("") {
        return refused("Invalid campaign label override: label must not be empty".to_owned());
    }
    if label
        .as_deref()
        .is_some_and(|label| units(label) > CAMPAIGN_LABEL_UNITS)
    {
        return refused(format!(
            "Invalid campaign label override: label exceeds {CAMPAIGN_LABEL_UNITS} characters"
        ));
    }
    Ok(Command::SetCampaignLabelOverride {
        campaign_key: campaign_key.to_owned(),
        label,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_fresh_report_reads_the_sessions_asked_for_and_their_savings() {
        use SourceId::{ClaudeSessions, CodexSessions, CursorSessions, OpencodeSessions, RtkSavings};
        for (harness, include_cursor, expected) in [
            (
                None,
                true,
                vec![
                    ClaudeSessions,
                    CodexSessions,
                    OpencodeSessions,
                    CursorSessions,
                    RtkSavings,
                ],
            ),
            (
                None,
                false,
                vec![ClaudeSessions, CodexSessions, OpencodeSessions, RtkSavings],
            ),
            (Some(Harness::Codex), true, vec![CodexSessions, RtkSavings]),
            (Some(Harness::Cursor), true, vec![CursorSessions, RtkSavings]),
            (Some(Harness::Cursor), false, vec![]),
        ] {
            assert_eq!(fresh_report_sources(harness, include_cursor), expected);
        }
    }
}
