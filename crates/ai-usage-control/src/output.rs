//! What the engine answers when a command succeeded. A refusal the engine decided on is an answer too.

use std::collections::HashSet;

use ai_usage_config::catalogue::SourceId;
use ai_usage_domain::json_output;
use ai_usage_domain::work_command::WorkThreadResult;
use serde::Serialize;
use serde_json::{Map, Value};

use crate::bounds::{self, LARGEST_INTEGER, PORTABLE_BYTES, PORTABLE_ROWS};
use crate::command::CommandName;
use crate::error::ContractError;
use crate::identity::{ConfirmationToken, DocumentDigest, Instant, PublicationRevision};
use crate::javascript::{cut_bytes, units};
use crate::reading::{Field, Members, Read, count, each, flag, hold, object, read, shaped, text, word};
use crate::routing::RoutingQualification;
use crate::source_control::{SourceEntry, as_count};
use crate::vocabulary::{Word, vocabulary};
use crate::work_thread;

const PREVIEW_WARNINGS: usize = 20;
const PREVIEW_WARNING_UNITS: usize = 512;

vocabulary! {
    pub enum JobState {
        Requested = "requested",
        Starting = "starting",
        Running = "running",
        Finished = "finished",
        Failed = "failed",
        Cancelled = "cancelled",
        Refused = "refused",
        Abstained = "abstained",
        Lost = "lost",
    }
}

vocabulary! {
    pub enum JobCancellation {
        Cancelling = "cancelling",
        AlreadyEnded = "already-ended",
        NotFound = "not-found",
        /// Nobody knows whether the job still runs, and the engine stops no process it did not start.
        NotCancellableLost = "not-cancellable-lost",
    }
}

vocabulary! {
    pub enum JobRefusal {
        InvalidRequest = "invalid-request",
        ActionUnsupported = "action-unsupported",
        ScopeUnsupported = "scope-unsupported",
        ScopeUnavailable = "scope-unavailable",
        ScopeChanged = "scope-changed",
        CheckoutUnavailable = "checkout-unavailable",
        CheckoutNotAdmitted = "checkout-not-admitted",
        NoAdmissibleRoute = "no-admissible-route",
        RouteNotAdmissible = "route-not-admissible",
        QualificationUnknown = "qualification-unknown",
        QualificationExpired = "qualification-expired",
        QualificationMismatch = "qualification-mismatch",
        PolicyChanged = "policy-changed",
        IdentityChanged = "identity-changed",
        TargetReserved = "target-reserved",
        PoolBusy = "pool-busy",
        AttemptsExhausted = "attempts-exhausted",
        IdempotencyConflict = "idempotency-conflict",
        ExecutorUnavailable = "executor-unavailable",
        RecursiveDelegation = "recursive-delegation",
        EngineStopping = "engine-stopping",
    }
}

vocabulary! {
    pub enum QualificationOutcome {
        RoutesAvailable = "routes-available",
        NoAdmissibleRoute = "no-admissible-route",
        Refused = "refused",
    }
}

vocabulary! {
    pub enum EvaluationRefusal {
        Invalid = "invalid",
        NotEnded = "not-ended",
        NotFound = "not-found",
    }
}

vocabulary! {
    pub enum ConfigurationWrite {
        Written = "written",
        /// The configuration changed since it was read. Nothing was written.
        RevisionConflict = "revision-conflict",
        Invalid = "invalid",
    }
}

vocabulary! {
    pub enum AttemptState {
        Requested = "requested",
        Starting = "starting",
        Running = "running",
        Finished = "finished",
        Failed = "failed",
        Refused = "refused",
        Lost = "lost",
    }
}

vocabulary! {
    pub enum AttemptRefusal {
        NoDeclaration = "no-declaration",
        TargetNotAllowed = "target-not-allowed",
        RecommendationNotReal = "recommendation-not-real",
        ExecutorUnavailable = "executor-unavailable",
        HarnessUnsupported = "harness-unsupported",
        AttemptAlreadyLive = "attempt-already-live",
        AttemptUnresolved = "attempt-unresolved",
        IdentityChanged = "identity-changed",
        PolicyRefused = "policy-refused",
        ScopeUnavailable = "scope-unavailable",
        TargetReserved = "target-reserved",
        PoolBusy = "pool-busy",
    }
}

vocabulary! {
    pub enum AttemptStop {
        /// The review was asked to stop. It may still run.
        Requested = "requested",
        NotOwned = "not-owned",
        AlreadyEnded = "already-ended",
    }
}

vocabulary! {
    pub enum ReservationRelease {
        NotHeld = "not-held",
        /// A process still carries the mark of the attempt. Nothing was released, and it was not stopped.
        ProcessFound = "process-found",
        Released = "released",
    }
}

vocabulary! {
    /// Why the reservation could be released.
    pub enum ReleaseEvidence {
        OperatorDeclaredEnded = "operator-declared-ended",
        ProcessAbsent = "process-absent",
    }
}

/// A report that is being served.
#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Publication {
    pub published_at: Instant,
    pub revision: PublicationRevision,
}

impl Publication {
    pub(crate) fn read(field: &Field<'_>) -> Read<Self> {
        let members = field.members(&["publishedAt", "revision"])?;
        Ok(Self {
            published_at: members.required("publishedAt", shaped)?,
            revision: members.required("revision", shaped)?,
        })
    }
}

/// Why the engine did not do it, for a program and for people.
#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
pub struct Refused<Reason> {
    /// Up to 1024 bytes: [`bound_message`] cuts a longer one.
    pub message: String,
    pub reason: Reason,
}

fn read_refusal<Reason: Word>(field: &Field<'_>) -> Read<Refused<Reason>> {
    let members = field.members(&["message", "reason"])?;
    Ok(Refused {
        message: members.required("message", text(bounds::REVIEW_MESSAGE))?,
        reason: members.required("reason", word)?,
    })
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Job {
    pub job_id: String,
    /// Whether the same request had already made this job.
    pub reused: bool,
    pub state: JobState,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Attempt {
    pub attempt_id: String,
    pub reused: bool,
    pub state: AttemptState,
}

/// A place of the configuration and what is wrong there, never its value.
#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
pub struct ConfigurationIssue {
    pub path: String,
    pub reason: String,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
pub struct MachineIdentity {
    pub id: String,
    pub label: String,
}

/// What a merge file would do to the store. The five classes add up to `rows`.
#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MergePreview {
    pub bundle: MergeBundle,
    pub bytes: u64,
    /// What has to come back with the confirmation, beside `document_digest`.
    pub confirmation_token: ConfirmationToken,
    pub document_digest: DocumentDigest,
    pub result: MergeCounts,
    pub rows: u64,
    pub warning_count: u64,
    /// The first warnings.
    pub warning_items: Vec<String>,
}

/// Where a merge file comes from.
#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MergeBundle {
    pub generated_at: Instant,
    pub machine_id: String,
    pub machine_label: String,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MergeCounts {
    pub deleted: u64,
    pub fleet_changed: bool,
    pub inserted: u64,
    /// The updated rows that were retired or superseded, and are active again.
    pub reactivated: u64,
    pub superseded: u64,
    pub unchanged: u64,
    pub updated: u64,
    pub warnings: u64,
}

/// A qualification the engine made for a delegation. Its version, its identifier and its outcome are checked here. The
/// rest travels as it is, and is checked by who uses it.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(transparent)]
pub struct DelegationQualification(Map<String, Value>);

impl DelegationQualification {
    pub fn parse(document: Map<String, Value>) -> Result<Self, ContractError> {
        let subject = "Usage engine delegation qualification is invalid";
        read(&Value::Object(document), subject, Self::read)
    }

    pub fn document(&self) -> &Map<String, Value> {
        &self.0
    }

    fn read(field: &Field<'_>) -> Read<Self> {
        let members = field.any_members()?;
        members.required("outcome", word::<QualificationOutcome>)?;
        members.required("qualificationId", identifier())?;
        members.required("schemaVersion", count(1, 1))?;
        if json_output::stringify(field.value()).len() > bounds::QUALIFICATION {
            return field.refused(format!("Expected at most {} bytes", bounds::QUALIFICATION));
        }
        object(field).map(Self)
    }
}

/// Each command has one kind of answer, and is refused with another one.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "kebab-case", rename_all_fields = "camelCase")]
pub enum Output {
    /// There is nothing to say beyond that it was done.
    None,
    Collection {
        publication: Publication,
        /// The sources that were read, as they are after it.
        sources: Vec<SourceEntry>,
    },
    CursorImport {
        already_imported: bool,
        artifact_name: String,
    },
    DelegationCancel {
        job_id: String,
        result: JobCancellation,
        state: Option<JobState>,
    },
    DelegationConfig {
        /// There are some exactly when the configuration is invalid. [`bound_issues`] keeps what an answer may carry.
        issues: Vec<ConfigurationIssue>,
        result: ConfigurationWrite,
        /// The revision of what is in the file now.
        revision: String,
    },
    /// An evaluation or a refusal, never both.
    DelegationEvaluation {
        evaluation_id: Option<String>,
        refusal: Option<Refused<EvaluationRefusal>>,
    },
    DelegationQualification {
        qualification: DelegationQualification,
    },
    /// A job, a refusal, or a job that was refused.
    DelegationStart {
        job: Option<Job>,
        refusal: Option<Refused<JobRefusal>>,
    },
    Machine {
        machine: MachineIdentity,
    },
    MergePreview(MergePreview),
    Publication {
        publication: Publication,
    },
    ReviewAttempt {
        attempt: Attempt,
        refusal: Option<Refused<AttemptRefusal>>,
    },
    ReviewAttemptStop {
        attempt_id: String,
        result: AttemptStop,
    },
    ReviewReservationRelease {
        attempt_id: String,
        evidence: Option<ReleaseEvidence>,
        /// The processes that still carry the mark of the attempt.
        pids: Vec<u64>,
        released_at: Option<Instant>,
        result: ReservationRelease,
    },
    RoutingQualification {
        qualification: RoutingQualification,
    },
    WorkThread {
        result: WorkThreadResult,
    },
}

impl Output {
    /// The answer to `command`.
    pub(crate) fn read(command: CommandName, field: &Field<'_>) -> Read<Self> {
        match command {
            CommandName::CancelDelegation => delegation_cancel(field),
            CommandName::CollectFreshQuota | CommandName::CollectFreshReport => collection(field),
            CommandName::ImportCursor => cursor_import(field),
            CommandName::PreviewMerge => merge_preview(field),
            CommandName::Publish => {
                let members = answer(field, "publication", &["publication"])?;
                Ok(Self::Publication {
                    publication: members.required("publication", Publication::read)?,
                })
            }
            CommandName::QualifyDelegation => {
                let members = answer(field, "delegation-qualification", &["qualification"])?;
                Ok(Self::DelegationQualification {
                    qualification: members.required("qualification", DelegationQualification::read)?,
                })
            }
            CommandName::QualifyReviewRouting => {
                let members = answer(field, "routing-qualification", &["qualification"])?;
                Ok(Self::RoutingQualification {
                    qualification: members.required("qualification", RoutingQualification::read)?,
                })
            }
            CommandName::RecordDelegationEvaluation => delegation_evaluation(field),
            CommandName::ReleaseReviewReservation => review_reservation_release(field),
            CommandName::SetMachineLabel => machine(field),
            CommandName::StartDelegation => delegation_start(field),
            CommandName::StartReviewAttempt => review_attempt(field),
            CommandName::StopReviewAttempt => {
                let members = answer(field, "review-attempt-stop", &["attemptId", "result"])?;
                Ok(Self::ReviewAttemptStop {
                    attempt_id: members.required("attemptId", identifier())?,
                    result: members.required("result", word)?,
                })
            }
            CommandName::UpdateDelegationConfig => delegation_config(field),
            CommandName::WorkThread => {
                let members = answer(field, "work-thread", &["result"])?;
                Ok(Self::WorkThread {
                    result: members.required("result", work_thread::result)?,
                })
            }
            CommandName::ConfirmMerge
            | CommandName::DetectAll
            | CommandName::ReplaceProjectAliases
            | CommandName::ReplaceProjectGroups
            | CommandName::ReplaceProjectGroupsByReference
            | CommandName::RunAllEnabled
            | CommandName::RunSource
            | CommandName::SetCampaignLabelOverride
            | CommandName::SetSourceEnabled => answer(field, "none", &[]).map(|_| Self::None),
        }
    }
}

/// The members of an answer of this kind.
fn answer<'a>(field: &Field<'a>, kind: &'static str, names: &[&str]) -> Read<Members<'a>> {
    let names: Vec<&str> = names.iter().copied().chain(["kind"]).collect();
    let members = field.members(&names)?;
    members.is("kind", kind)?;
    Ok(members)
}

fn identifier() -> impl Fn(&Field<'_>) -> Read<String> {
    text(bounds::REVIEW_IDENTIFIER)
}

fn collection(field: &Field<'_>) -> Read<Output> {
    let members = answer(field, "collection", &["publication", "sources"])?;
    let source = |field: &Field<'_>| {
        if json_output::stringify(field.value()).len() > bounds::SOURCE_ENTRY {
            return field.refused(format!("Expected at most {} bytes", bounds::SOURCE_ENTRY));
        }
        SourceEntry::read_field(field)
    };
    let sources: Vec<SourceEntry> = members.required("sources", each(SourceId::ALL.len(), source))?;
    let named: HashSet<SourceId> = sources.iter().map(|source| source.id).collect();
    hold(
        &members,
        "sources",
        named.len() == sources.len(),
        "Expected each source once",
    )?;
    Ok(Output::Collection {
        publication: members.required("publication", Publication::read)?,
        sources,
    })
}

fn cursor_import(field: &Field<'_>) -> Read<Output> {
    let members = answer(field, "cursor-import", &["alreadyImported", "artifactName"])?;
    let artifact_name = members.required("artifactName", text(bounds::FILE_PATH))?;
    hold(
        &members,
        "artifactName",
        !matches!(artifact_name.as_str(), "." | "..") && !artifact_name.contains(['/', '\\']),
        "Expected the name of a file",
    )?;
    Ok(Output::CursorImport {
        already_imported: members.required("alreadyImported", flag)?,
        artifact_name,
    })
}

fn machine(field: &Field<'_>) -> Read<Output> {
    let members = answer(field, "machine", &["machine"])?;
    let machine = members.required("machine", |field| {
        let members = field.members(&["id", "label"])?;
        Ok(MachineIdentity {
            id: members.required("id", text(bounds::MACHINE_IDENTIFIER))?,
            label: members.required("label", text(bounds::MESSAGE))?,
        })
    })?;
    Ok(Output::Machine { machine })
}

fn delegation_cancel(field: &Field<'_>) -> Read<Output> {
    let members = answer(field, "delegation-cancel", &["jobId", "result", "state"])?;
    Ok(Output::DelegationCancel {
        job_id: members.required("jobId", identifier())?,
        result: members.required("result", word)?,
        state: members.nullable("state", word)?,
    })
}

fn delegation_start(field: &Field<'_>) -> Read<Output> {
    let members = answer(field, "delegation-start", &["job", "refusal"])?;
    let job = members.nullable("job", |field| {
        let members = field.members(&["jobId", "reused", "state"])?;
        Ok(Job {
            job_id: members.required("jobId", identifier())?,
            reused: members.required("reused", flag)?,
            state: members.required("state", word)?,
        })
    })?;
    let refusal = members.nullable("refusal", read_refusal)?;
    hold(
        &members,
        "job",
        job.is_some() || refusal.is_some(),
        "Expected a job or a refusal",
    )?;
    Ok(Output::DelegationStart { job, refusal })
}

fn delegation_evaluation(field: &Field<'_>) -> Read<Output> {
    let members = answer(field, "delegation-evaluation", &["evaluationId", "refusal"])?;
    let evaluation_id = members.nullable("evaluationId", identifier())?;
    let refusal = members.nullable("refusal", read_refusal)?;
    hold(
        &members,
        "evaluationId",
        evaluation_id.is_some() != refusal.is_some(),
        "Expected an evaluation or a refusal, not both",
    )?;
    Ok(Output::DelegationEvaluation { evaluation_id, refusal })
}

fn delegation_config(field: &Field<'_>) -> Read<Output> {
    let members = answer(field, "delegation-config", &["issues", "result", "revision"])?;
    let issues = members.required(
        "issues",
        each(bounds::CONFIGURATION_ISSUES, |field| {
            let members = field.members(&["path", "reason"])?;
            Ok(ConfigurationIssue {
                path: members.required("path", text(bounds::REVIEW_MESSAGE))?,
                reason: members.required("reason", text(bounds::REVIEW_MESSAGE))?,
            })
        }),
    )?;
    let result = members.required("result", word)?;
    hold(
        &members,
        "issues",
        issues.is_empty() == (result != ConfigurationWrite::Invalid),
        "Expected issues exactly when the configuration is invalid",
    )?;
    Ok(Output::DelegationConfig {
        issues,
        result,
        revision: members.required("revision", text(bounds::DELEGATION_REVISION))?,
    })
}

fn review_attempt(field: &Field<'_>) -> Read<Output> {
    let members = answer(field, "review-attempt", &["attempt", "refusal"])?;
    let attempt = members.required("attempt", |field| {
        let members = field.members(&["attemptId", "reused", "state"])?;
        Ok(Attempt {
            attempt_id: members.required("attemptId", identifier())?,
            reused: members.required("reused", flag)?,
            state: members.required("state", word)?,
        })
    })?;
    Ok(Output::ReviewAttempt {
        attempt,
        refusal: members.nullable("refusal", read_refusal)?,
    })
}

fn review_reservation_release(field: &Field<'_>) -> Read<Output> {
    let names = ["attemptId", "evidence", "pids", "releasedAt", "result"];
    let members = answer(field, "review-reservation-release", &names)?;
    Ok(Output::ReviewReservationRelease {
        attempt_id: members.required("attemptId", identifier())?,
        evidence: members.nullable("evidence", word)?,
        pids: members.required("pids", each(bounds::RESERVATION_PROCESSES, count(1, LARGEST_INTEGER)))?,
        released_at: members.nullable("releasedAt", shaped)?,
        result: members.required("result", word)?,
    })
}

fn merge_preview(field: &Field<'_>) -> Read<Output> {
    const NAMES: [&str; 8] = [
        "bundle",
        "bytes",
        "confirmationToken",
        "documentDigest",
        "result",
        "rows",
        "warningCount",
        "warningItems",
    ];
    let members = answer(field, "merge-preview", &NAMES)?;
    let warning = |field: &Field<'_>| {
        let warning = field.text()?;
        if units(warning) > PREVIEW_WARNING_UNITS {
            return field.refused(format!("Expected at most {PREVIEW_WARNING_UNITS} characters"));
        }
        Ok(warning.to_owned())
    };
    let preview = MergePreview {
        bundle: members.required("bundle", |field| {
            let members = field.members(&["generatedAt", "machineId", "machineLabel"])?;
            Ok(MergeBundle {
                generated_at: members.required("generatedAt", shaped)?,
                machine_id: members.required("machineId", text(bounds::MACHINE_IDENTIFIER))?,
                machine_label: members.required("machineLabel", text(bounds::MESSAGE))?,
            })
        })?,
        bytes: members.required("bytes", count(0, PORTABLE_BYTES))?,
        confirmation_token: members.required("confirmationToken", shaped)?,
        document_digest: members.required("documentDigest", shaped)?,
        result: members.required("result", merge_counts)?,
        rows: members.required("rows", count(0, PORTABLE_ROWS))?,
        warning_count: members.required("warningCount", count(0, LARGEST_INTEGER))?,
        warning_items: members.required("warningItems", each(PREVIEW_WARNINGS, warning))?,
    };
    let counts = preview.result;
    let classified = counts.deleted + counts.inserted + counts.superseded + counts.unchanged + counts.updated;
    for (name, is_coherent, expected) in [
        (
            "rows",
            classified == preview.rows,
            "Expected the classes to add up to the rows",
        ),
        (
            "result",
            counts.reactivated <= counts.updated,
            "Expected no more reactivated rows than updated ones",
        ),
        (
            "warningItems",
            as_count(preview.warning_items.len()) <= preview.warning_count,
            "Expected no more warnings than were counted",
        ),
    ] {
        hold(&members, name, is_coherent, expected)?;
    }
    Ok(Output::MergePreview(preview))
}

fn merge_counts(field: &Field<'_>) -> Read<MergeCounts> {
    let members = field.members(&[
        "deleted",
        "fleetChanged",
        "inserted",
        "reactivated",
        "superseded",
        "unchanged",
        "updated",
        "warnings",
    ])?;
    let rows = |name: &str| members.required(name, count(0, PORTABLE_ROWS));
    Ok(MergeCounts {
        deleted: rows("deleted")?,
        fleet_changed: members.required("fleetChanged", flag)?,
        inserted: rows("inserted")?,
        reactivated: rows("reactivated")?,
        superseded: rows("superseded")?,
        unchanged: rows("unchanged")?,
        updated: rows("updated")?,
        warnings: members.required("warnings", count(0, LARGEST_INTEGER))?,
    })
}

/// The message of a refusal, cut to what an answer may carry. The one that is stored keeps its length.
pub fn bound_message(message: &str) -> String {
    cut_bytes(message, bounds::REVIEW_MESSAGE)
}

/// The issues one answer may carry, in their order. When some do not fit, a last entry counts them.
pub fn bound_issues(issues: &[ConfigurationIssue]) -> Vec<ConfigurationIssue> {
    // Half of what a completion may take, so that everything around the issues fits.
    const LARGEST: usize = bounds::COMPLETION / 2;
    let closing = |omitted: usize| ConfigurationIssue {
        path: "delegation".to_owned(),
        reason: format!(
            "{omitted} more issue(s) not listed to keep the answer bounded; correct the ones above and save again to see \
             them."
        ),
    };
    // An issue holds two texts, so it always has a JSON.
    let size_of = |issue: &ConfigurationIssue| json_output::to_vec(issue).map_or(usize::MAX, |json| json.len());
    // Room for the closing entry with the largest count it can have.
    let reserved = size_of(&closing(issues.len())).saturating_add(1);
    let mut listed: Vec<ConfigurationIssue> = Vec::new();
    let mut size = 2;
    for issue in issues {
        let issue = ConfigurationIssue {
            path: bound_message(&issue.path),
            reason: bound_message(&issue.reason),
        };
        let added = size_of(&issue).saturating_add(usize::from(!listed.is_empty()));
        // The last one needs no room for a closing entry, since nothing is left out after it.
        let is_last = listed.len() + 1 == issues.len();
        let (largest_size, largest_count) = if is_last {
            (LARGEST, bounds::CONFIGURATION_ISSUES)
        } else {
            (LARGEST - reserved, bounds::CONFIGURATION_ISSUES - 1)
        };
        if listed.len() >= largest_count || size + added > largest_size {
            break;
        }
        listed.push(issue);
        size += added;
    }
    if listed.len() < issues.len() {
        listed.push(closing(issues.len() - listed.len()));
    }
    listed
}

#[cfg(test)]
mod tests {
    use super::*;

    fn issues(count: usize, reason: &str) -> Vec<ConfigurationIssue> {
        let issue = |index: usize| ConfigurationIssue {
            path: format!("delegation.rules.{index}"),
            reason: reason.to_owned(),
        };
        (0..count).map(issue).collect()
    }

    #[test]
    fn a_message_is_cut_to_what_an_answer_carries() {
        assert_eq!(bound_message("short"), "short");
        let message = bound_message(&"é".repeat(600));
        assert_eq!(message.len(), 1023);
        assert!(message.ends_with("é…"));
    }

    #[test]
    fn every_issue_is_listed_or_counted() {
        assert_eq!(bound_issues(&issues(64, "wrong")), issues(64, "wrong"));
        assert_eq!(bound_issues(&[]), []);

        let many = bound_issues(&issues(100, "wrong"));
        assert_eq!(many.len(), 64);
        assert!(many[63].reason.starts_with("37 more issue(s) not listed"), "{many:?}");

        let long = bound_issues(&issues(64, &"\"".repeat(2000)));
        let listed = long.len() - 1;
        assert!(json_output::to_vec(&long).unwrap().len() <= 32 * 1024);
        assert!(long[listed].reason.starts_with(&format!("{} more", 64 - listed)));
        assert!(listed > 10, "{listed}");
    }
}
