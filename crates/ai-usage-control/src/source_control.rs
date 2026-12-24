//! What the engine is doing: its Collection sources, its queue and its publications.

use std::collections::HashSet;
use std::time::Duration;

use ai_usage_config::catalogue::SourceId;
use serde::{Serialize, Serializer};
use serde_json::Value;

use crate::bounds::{self, LARGEST_INTEGER, PORTABLE_ROWS};
use crate::document::Document;
use crate::error::ContractError;
use crate::identity::{InstanceId, Instant, PublicationRevision};
use crate::reading::{Field, Read, count, each, flag, hold, read, shaped, text, within_size, word};
use crate::vocabulary::vocabulary;

/// The longest one run of a source may take before the engine stops it.
pub const LONGEST_SOURCE_RUN: Duration = Duration::from_secs(10 * 60);
pub const LARGEST_QUEUE: u64 = 42;
pub const MOST_RUNNING: u64 = 8;
pub const WARNINGS_OF_A_SOURCE: usize = 8;

const MILLISECONDS_OF_A_DAY: u64 = 24 * 60 * 60 * 1000;
/// The longest time that a status tells a source to have waited, in milliseconds.
pub const LONGEST_QUEUE_DELAY: u64 = LARGEST_QUEUE * MILLISECONDS_OF_A_DAY;

vocabulary! {
    pub enum Policy {
        Enabled = "enabled",
        Disabled = "disabled",
    }
}

vocabulary! {
    pub enum Availability {
        Detected = "detected",
        NotDetected = "not-detected",
        Unsupported = "unsupported",
        Misconfigured = "misconfigured",
    }
}

vocabulary! {
    pub enum Lifecycle {
        Dormant = "dormant",
        Scheduled = "scheduled",
        Queued = "queued",
        Running = "running",
        /// Still running, for a source that was disabled meanwhile.
        Pausing = "pausing",
    }
}

vocabulary! {
    pub enum LastOutcome {
        NotRun = "not-run",
        Success = "success",
        Warning = "warning",
        Failed = "failed",
        Skipped = "skipped",
        TimedOut = "timed-out",
    }
}

vocabulary! {
    pub enum ReasonCode {
        None = "none",
        InputMissing = "input-missing",
        InputUnreadable = "input-unreadable",
        UnsupportedPlatform = "unsupported-platform",
        Misconfigured = "misconfigured",
        PolicyDisabled = "policy-disabled",
        StalePolicy = "stale-policy",
        AlreadyPending = "already-pending",
        RunUnavailable = "run-unavailable",
        RunFailed = "run-failed",
        TimedOut = "timed-out",
        ShuttingDown = "shutting-down",
        PartialResults = "partial-results",
    }
}

vocabulary! {
    pub enum ProgressPhase {
        Discovering = "discovering",
        Reading = "reading",
        Normalizing = "normalizing",
        Importing = "importing",
    }
}

vocabulary! {
    pub enum PublicationOutcome {
        NotRun = "not-run",
        Success = "success",
        Failed = "failed",
    }
}

/// Why a source is in its state.
#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
pub struct Reason {
    pub code: ReasonCode,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}

impl Reason {
    fn read(field: &Field<'_>) -> Read<Self> {
        let members = field.members(&["code", "message"])?;
        Ok(Self {
            code: members.required("code", word)?,
            message: members.optional("message", text(bounds::MESSAGE))?,
        })
    }
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
pub struct Progress {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub completed: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
    pub phase: ProgressPhase,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub total: Option<u64>,
}

impl Progress {
    fn read(field: &Field<'_>) -> Read<Self> {
        let members = field.members(&["completed", "message", "phase", "total"])?;
        Ok(Self {
            completed: members.optional("completed", count(0, PORTABLE_ROWS))?,
            message: members.optional("message", text(bounds::MESSAGE))?,
            phase: members.required("phase", word)?,
            total: members.optional("total", count(0, PORTABLE_ROWS))?,
        })
    }
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
pub struct Warning {
    /// Up to 64 ASCII letters, digits, dots, underscores and dashes.
    pub code: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}

impl Warning {
    fn read(field: &Field<'_>) -> Read<Self> {
        let members = field.members(&["code", "message"])?;
        Ok(Self {
            code: members.required("code", |field| {
                let code = field.text()?;
                let is_plain = |byte: u8| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b'-');
                if code.is_empty() || code.len() > 64 || !code.bytes().all(is_plain) {
                    return field.refused("Expected the code of a warning");
                }
                Ok(code.to_owned())
            })?,
            message: members.optional("message", text(bounds::MESSAGE))?,
        })
    }
}

/// One source of the catalogue. Its label and its cadence are the ones of the catalogue. Durations are in milliseconds.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SourceEntry {
    pub id: SourceId,
    pub policy: Policy,
    pub availability: Availability,
    pub lifecycle: Lifecycle,
    pub reason: Reason,
    pub last_outcome: LastOutcome,
    pub last_started_at: Option<Instant>,
    pub last_finished_at: Option<Instant>,
    pub last_success_at: Option<Instant>,
    pub next_due_at: Option<Instant>,
    pub duration_ms: Option<u64>,
    pub queue_delay_ms: Option<u64>,
    pub input_count: Option<u64>,
    pub output_count: Option<u64>,
    pub progress: Option<Progress>,
    pub warnings: Vec<Warning>,
}

impl SourceEntry {
    pub(crate) fn read_field(field: &Field<'_>) -> Read<Self> {
        const MEMBERS: [&str; 18] = [
            "availability",
            "cadenceMs",
            "durationMs",
            "id",
            "inputCount",
            "label",
            "lastFinishedAt",
            "lastOutcome",
            "lastStartedAt",
            "lastSuccessAt",
            "lifecycle",
            "nextDueAt",
            "outputCount",
            "policy",
            "progress",
            "queueDelayMs",
            "reason",
            "warnings",
        ];
        let members = field.members(&MEMBERS)?;
        let entry = Self {
            id: members.required("id", word)?,
            policy: members.required("policy", word)?,
            availability: members.required("availability", word)?,
            lifecycle: members.required("lifecycle", word)?,
            reason: members.required("reason", Reason::read)?,
            last_outcome: members.required("lastOutcome", word)?,
            last_started_at: members.optional("lastStartedAt", shaped)?,
            last_finished_at: members.optional("lastFinishedAt", shaped)?,
            last_success_at: members.optional("lastSuccessAt", shaped)?,
            next_due_at: members.optional("nextDueAt", shaped)?,
            duration_ms: members.optional("durationMs", count(0, MILLISECONDS_OF_A_DAY))?,
            queue_delay_ms: members.optional("queueDelayMs", count(0, LONGEST_QUEUE_DELAY))?,
            input_count: members.optional("inputCount", count(0, PORTABLE_ROWS))?,
            output_count: members.optional("outputCount", count(0, PORTABLE_ROWS))?,
            progress: members.optional("progress", Progress::read)?,
            warnings: members.required("warnings", each(WARNINGS_OF_A_SOURCE, Warning::read))?,
        };
        members.is("label", entry.id.definition().label)?;
        let cadence = members.required("cadenceMs", count(0, LARGEST_INTEGER))?;
        hold(
            &members,
            "cadenceMs",
            cadence == cadence_ms(entry.id),
            "Expected the cadence of the source",
        )?;
        hold(
            &members,
            "lifecycle",
            entry.has_a_possible_lifecycle(),
            "Expected a lifecycle its policy, its availability and its progress allow",
        )?;
        Ok(entry)
    }

    fn has_a_possible_lifecycle(&self) -> bool {
        let is_active = matches!(self.lifecycle, Lifecycle::Running | Lifecycle::Pausing);
        if self.progress.is_some() && !is_active {
            return false;
        }
        match self.lifecycle {
            Lifecycle::Dormant => true,
            Lifecycle::Running => self.policy == Policy::Enabled,
            Lifecycle::Pausing => self.policy == Policy::Disabled,
            Lifecycle::Scheduled | Lifecycle::Queued => {
                self.policy == Policy::Enabled && self.availability == Availability::Detected
            }
        }
    }
}

fn cadence_ms(source: SourceId) -> u64 {
    u64::try_from(source.definition().cadence.as_millis()).unwrap_or(u64::MAX)
}

impl Document for SourceEntry {
    fn read(value: &Value) -> Result<Self, ContractError> {
        within_size(value, bounds::SOURCE_ENTRY, "Source control entry")?;
        read(value, "Source control entry is invalid", Self::read_field)
    }
}

impl Serialize for SourceEntry {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        #[derive(Serialize)]
        #[serde(rename_all = "camelCase")]
        struct Written<'a> {
            availability: Availability,
            cadence_ms: u64,
            #[serde(skip_serializing_if = "Option::is_none")]
            duration_ms: Option<u64>,
            id: &'static str,
            #[serde(skip_serializing_if = "Option::is_none")]
            input_count: Option<u64>,
            label: &'static str,
            #[serde(skip_serializing_if = "Option::is_none")]
            last_finished_at: Option<&'a Instant>,
            last_outcome: LastOutcome,
            #[serde(skip_serializing_if = "Option::is_none")]
            last_started_at: Option<&'a Instant>,
            #[serde(skip_serializing_if = "Option::is_none")]
            last_success_at: Option<&'a Instant>,
            lifecycle: Lifecycle,
            #[serde(skip_serializing_if = "Option::is_none")]
            next_due_at: Option<&'a Instant>,
            #[serde(skip_serializing_if = "Option::is_none")]
            output_count: Option<u64>,
            policy: Policy,
            #[serde(skip_serializing_if = "Option::is_none")]
            progress: Option<&'a Progress>,
            #[serde(skip_serializing_if = "Option::is_none")]
            queue_delay_ms: Option<u64>,
            reason: &'a Reason,
            warnings: &'a [Warning],
        }

        Written {
            availability: self.availability,
            cadence_ms: cadence_ms(self.id),
            duration_ms: self.duration_ms,
            id: self.id.as_str(),
            input_count: self.input_count,
            label: self.id.definition().label,
            last_finished_at: self.last_finished_at.as_ref(),
            last_outcome: self.last_outcome,
            last_started_at: self.last_started_at.as_ref(),
            last_success_at: self.last_success_at.as_ref(),
            lifecycle: self.lifecycle,
            next_due_at: self.next_due_at.as_ref(),
            output_count: self.output_count,
            policy: self.policy,
            progress: self.progress.as_ref(),
            queue_delay_ms: self.queue_delay_ms,
            reason: &self.reason,
            warnings: &self.warnings,
        }
        .serialize(serializer)
    }
}

/// Where the publication of the report stands. A generation counts requests, or changes of what is published.
#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PublicationState {
    pub acknowledged_request_generation: u64,
    /// Whether something changed that no publication holds yet.
    pub dirty: bool,
    pub dirty_generation: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_duration_ms: Option<u64>,
    /// Why the last one failed, for a reason that does not pass by itself.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_failure: Option<String>,
    pub last_outcome: PublicationOutcome,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_published_at: Option<Instant>,
    /// Whether a request or a change waits for a publication.
    pub pending_demand: bool,
    pub published_generation: u64,
    pub queued: bool,
    pub requested_generation: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub revision: Option<PublicationRevision>,
    pub rtk_completed_generation: u64,
    pub rtk_required_generation: u64,
    pub running: bool,
}

impl PublicationState {
    fn read(field: &Field<'_>) -> Read<Self> {
        const MEMBERS: [&str; 15] = [
            "acknowledgedRequestGeneration",
            "dirty",
            "dirtyGeneration",
            "lastDurationMs",
            "lastFailure",
            "lastOutcome",
            "lastPublishedAt",
            "pendingDemand",
            "publishedGeneration",
            "queued",
            "requestedGeneration",
            "revision",
            "rtkCompletedGeneration",
            "rtkRequiredGeneration",
            "running",
        ];
        let members = field.members(&MEMBERS)?;
        let generation = count(0, LARGEST_INTEGER);
        let state = Self {
            acknowledged_request_generation: members.required("acknowledgedRequestGeneration", &generation)?,
            dirty: members.required("dirty", flag)?,
            dirty_generation: members.required("dirtyGeneration", &generation)?,
            last_duration_ms: members.optional("lastDurationMs", count(0, MILLISECONDS_OF_A_DAY))?,
            last_failure: members.optional("lastFailure", text(bounds::MESSAGE))?,
            last_outcome: members.required("lastOutcome", word)?,
            last_published_at: members.optional("lastPublishedAt", shaped)?,
            pending_demand: members.required("pendingDemand", flag)?,
            published_generation: members.required("publishedGeneration", &generation)?,
            queued: members.required("queued", flag)?,
            requested_generation: members.required("requestedGeneration", &generation)?,
            revision: members.optional("revision", shaped)?,
            rtk_completed_generation: members.required("rtkCompletedGeneration", &generation)?,
            rtk_required_generation: members.required("rtkRequiredGeneration", &generation)?,
            running: members.required("running", flag)?,
        };
        let has_change = state.dirty_generation > state.published_generation;
        let has_request = state.requested_generation > state.acknowledged_request_generation;
        for (name, is_coherent, expected) in [
            (
                "acknowledgedRequestGeneration",
                state.acknowledged_request_generation <= state.requested_generation,
                "Expected no acknowledgement of a request to come",
            ),
            (
                "publishedGeneration",
                state.published_generation <= state.dirty_generation,
                "Expected no publication of a change to come",
            ),
            (
                "rtkCompletedGeneration",
                state.rtk_completed_generation <= state.rtk_required_generation,
                "Expected no more savings read than required",
            ),
            (
                "rtkRequiredGeneration",
                state.rtk_required_generation <= state.dirty_generation,
                "Expected no savings required by a change to come",
            ),
            (
                "queued",
                !(state.queued && state.running),
                "Expected a publication queued or running, not both",
            ),
            (
                "lastFailure",
                state.last_failure.is_none() || state.last_outcome == PublicationOutcome::Failed,
                "Expected a reason only when the last publication failed",
            ),
            (
                "dirty",
                state.dirty == has_change,
                "Expected true exactly when a change is unpublished",
            ),
            (
                "pendingDemand",
                state.pending_demand == (has_request || has_change),
                "Expected true exactly when a request or a change waits",
            ),
        ] {
            hold(&members, name, is_coherent, expected)?;
        }
        Ok(state)
    }
}

/// The state of the engine's work. `generation` grows with every change of it.
#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    pub generated_at: Instant,
    pub generation: u64,
    pub instance_id: InstanceId,
    pub publication: PublicationState,
    pub queue_depth: u64,
    pub running_count: u64,
    /// Every source of the catalogue, once.
    pub sources: Vec<SourceEntry>,
}

impl Snapshot {
    fn read_field(field: &Field<'_>) -> Read<Self> {
        const MEMBERS: [&str; 7] = [
            "generatedAt",
            "generation",
            "instanceId",
            "publication",
            "queueDepth",
            "runningCount",
            "sources",
        ];
        let members = field.members(&MEMBERS)?;
        let snapshot = Self {
            generated_at: members.required("generatedAt", shaped)?,
            generation: members.required("generation", count(0, LARGEST_INTEGER))?,
            instance_id: members.required("instanceId", shaped)?,
            publication: members.required("publication", PublicationState::read)?,
            queue_depth: members.required("queueDepth", count(0, LARGEST_QUEUE))?,
            running_count: members.required("runningCount", count(0, MOST_RUNNING))?,
            sources: members.required("sources", each(SourceId::ALL.len(), SourceEntry::read_field))?,
        };
        let having = |lifecycles: &[Lifecycle]| {
            let entries = snapshot.sources.iter();
            as_count(entries.filter(|entry| lifecycles.contains(&entry.lifecycle)).count())
        };
        let active = having(&[Lifecycle::Running, Lifecycle::Pausing]);
        let queued = having(&[Lifecycle::Queued]);
        let named: HashSet<SourceId> = snapshot.sources.iter().map(|entry| entry.id).collect();
        for (name, is_coherent, expected) in [
            (
                "sources",
                named.len() == SourceId::ALL.len(),
                "Expected every source of the catalogue once",
            ),
            (
                "runningCount",
                snapshot.running_count == active,
                "Expected the count of the running and pausing sources",
            ),
            (
                "runningCount",
                active + u64::from(snapshot.publication.running) <= MOST_RUNNING,
                "Expected no more running work than the engine allows",
            ),
            (
                "queueDepth",
                snapshot.queue_depth >= queued + u64::from(snapshot.publication.queued),
                "Expected a queue that holds all the queued work",
            ),
        ] {
            hold(&members, name, is_coherent, expected)?;
        }
        Ok(snapshot)
    }
}

pub(crate) fn as_count(length: usize) -> u64 {
    u64::try_from(length).unwrap_or(u64::MAX)
}

impl Document for Snapshot {
    fn read(value: &Value) -> Result<Self, ContractError> {
        within_size(value, bounds::SNAPSHOT, "Source control snapshot")?;
        read(value, "Source control snapshot is invalid", Self::read_field)
    }
}

/// A report that has just been published.
#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReportPublished {
    pub instance_id: InstanceId,
    pub published_at: Instant,
    pub revision: PublicationRevision,
    /// The generation of the snapshot that shows it.
    pub source_control_generation: u64,
}

impl Document for ReportPublished {
    fn read(value: &Value) -> Result<Self, ContractError> {
        within_size(value, bounds::PUBLICATION_EVENT, "Report publication event")?;
        read(value, "Report publication event is invalid", |field| {
            let members = field.members(&["instanceId", "publishedAt", "revision", "sourceControlGeneration"])?;
            Ok(Self {
                instance_id: members.required("instanceId", shaped)?,
                published_at: members.required("publishedAt", shaped)?,
                revision: members.required("revision", shaped)?,
                source_control_generation: members.required("sourceControlGeneration", count(0, LARGEST_INTEGER))?,
            })
        })
    }
}
