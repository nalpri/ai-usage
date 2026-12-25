//! `report.revisionManifest` and `report.revisionBootstrap`, and what the reads of the current revision have in common.

mod activity;
mod breakdown;
pub(crate) mod figures;
mod overview;
mod support;

use ai_usage_contract::choice::Is;
use ai_usage_contract::number::Count;
use ai_usage_contract::operation::Operation;
use ai_usage_contract::refusal::{Family, Refusal};
use ai_usage_contract::report as contract;
use ai_usage_contract::request::EmptyRequest;
use ai_usage_contract::text::{Instant, Revision};
use ai_usage_reports::support::{ReportBootstrap, report_bootstrap, report_manifest};
use ai_usage_store::served::ServedManifest;
use ai_usage_store::{StoreError, StoreErrorReason, StoreSnapshot};

use crate::operation::{Answer, Encoded, Failure};
use crate::services::Services;

impl Answer<contract::RevisionManifest> for Services {
    async fn answer(&self, _request: EmptyRequest) -> Result<Encoded<contract::RevisionManifest>, Failure> {
        self.read_current(
            report_manifest,
            |manifest| {
                Ok(contract::ReportManifestResult::Available(contract::AvailableManifest {
                    manifest: manifest_of(manifest).map_err(unanswerable)?,
                    ok: Is,
                    request_fingerprint: contract::CurrentFingerprint::Current,
                }))
            },
            |error| contract::ReportManifestResult::Unavailable(unavailable_report(error)),
        )
        .await
    }
}

impl Answer<contract::RevisionBootstrap> for Services {
    async fn answer(&self, _request: EmptyRequest) -> Result<Encoded<contract::RevisionBootstrap>, Failure> {
        self.read_current(
            report_bootstrap,
            |ReportBootstrap { manifest, support }| {
                Ok(contract::ReportBootstrapResult::Available(
                    contract::AvailableBootstrap {
                        bootstrap: serde_json::from_value(support).map_err(|error| unanswerable(&error.to_string()))?,
                        manifest: manifest_of(manifest).map_err(unanswerable)?,
                        ok: Is,
                        request_fingerprint: contract::CurrentFingerprint::Current,
                    },
                ))
            },
            |error| contract::ReportBootstrapResult::Unavailable(unavailable_report(error)),
        )
        .await
    }
}

impl Services {
    async fn read_current<O: Operation<Answer: 'static> + 'static, T: 'static>(
        &self,
        read: impl FnOnce(&StoreSnapshot, i64) -> Result<T, StoreError> + Send + 'static,
        available: fn(T) -> Result<O::Answer, Failure>,
        unavailable: fn(contract::RevisionUnavailable) -> O::Answer,
    ) -> Result<Encoded<O>, Failure> {
        let clock = self.clock;
        let read = self.read_served(move |snapshot| {
            let read = read(snapshot, clock.now().as_millisecond())?;
            Ok(available(read).and_then(|answer| Encoded::of(&answer)))
        });
        match read.await? {
            Ok(answer) => answer,
            Err(error) => Encoded::of(&unavailable(unavailable_revision(&error))),
        }
    }
}

/// A store without a report is an answer too. The page is told the reason, but not the cause, which names paths of the
/// machine.
fn unavailable_revision(error: &StoreError) -> contract::RevisionUnavailable {
    contract::RevisionUnavailable {
        message: "Report data is unavailable.".to_owned(),
        reason: reason_of(error.reason()),
        tag: contract::RevisionUnavailableTag::RevisionUnavailable,
    }
}

fn unavailable_report(error: contract::RevisionUnavailable) -> contract::UnavailableReport {
    contract::UnavailableReport {
        error,
        ok: Is,
        request_fingerprint: contract::CurrentFingerprint::Current,
    }
}

fn reason_of(reason: StoreErrorReason) -> contract::ReportUnavailableReason {
    match reason {
        StoreErrorReason::Busy => contract::ReportUnavailableReason::StoreBusy,
        StoreErrorReason::Corrupt => contract::ReportUnavailableReason::StoreCorrupt,
        StoreErrorReason::RevisionUnavailable => contract::ReportUnavailableReason::NoPublication,
        StoreErrorReason::SchemaTooNew => contract::ReportUnavailableReason::StoreNewer,
        StoreErrorReason::SchemaTooOld => contract::ReportUnavailableReason::StoreOlder,
        StoreErrorReason::StoreMissing => contract::ReportUnavailableReason::NoStore,
        StoreErrorReason::InvalidInput
        | StoreErrorReason::MachineUnavailable
        | StoreErrorReason::MigrationFailure
        | StoreErrorReason::PreviewStale
        | StoreErrorReason::PreviewUnavailable
        | StoreErrorReason::RevisionExpired
        | StoreErrorReason::SelfImport
        | StoreErrorReason::StorageFailure => contract::ReportUnavailableReason::ReadFailed,
    }
}

fn manifest_of(manifest: ServedManifest) -> Result<contract::ReportManifest, &'static str> {
    let count = |value: i64, member| u64::try_from(value).ok().and_then(Count::new).ok_or(member);
    Ok(contract::ReportManifest {
        expires_at: count(manifest.expires_at, "expiresAt")?,
        generated_at: Instant::parse(&manifest.generated_at).ok_or("generatedAt")?,
        published_at: count(manifest.published_at, "publishedAt")?,
        revision: Revision::parse(&manifest.revision).ok_or("revision")?,
        rows_bytes: count(manifest.rows_bytes, "rowsBytes")?,
        support_bytes: count(manifest.support_bytes, "supportBytes")?,
        capture_fingerprint: manifest.capture_fingerprint,
    })
}

/// How an operation fails whose answer is too large.
fn too_large<O: Operation>(message: &'static str) -> Failure {
    Failure::new(
        Refusal::of_operation::<O>(Family::IncompatibleStore, message, None),
        "its answer is larger than the operation allows",
    )
}

fn unanswerable(cause: &str) -> Failure {
    Failure::new(
        Refusal::invalid_answer(),
        format!("the store holds a value that its answer does not allow: {cause}"),
    )
}
