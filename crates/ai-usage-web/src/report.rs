//! `report.revisionManifest` and `report.revisionBootstrap`.

mod overview;

use ai_usage_contract::choice::Is;
use ai_usage_contract::number::Count;
use ai_usage_contract::operation::Operation;
use ai_usage_contract::refusal::Refusal;
use ai_usage_contract::report as contract;
use ai_usage_contract::request::EmptyRequest;
use ai_usage_contract::text::{Instant, Revision};
use ai_usage_reports::support::{ReportBootstrap, report_bootstrap, report_manifest};
use ai_usage_store::served::ServedManifest;
use ai_usage_store::{StoreError, StoreErrorReason, StoreSnapshot};

use crate::operation::{Answer, Failure};
use crate::output::tell_failure;
use crate::services::Services;

impl Answer<contract::RevisionManifest> for Services {
    async fn answer(&self, _request: EmptyRequest) -> Result<contract::ReportManifestResult, Failure> {
        let manifest = match self.read_current(report_manifest).await? {
            Ok(manifest) => manifest_of(manifest).map_err(unanswerable)?,
            Err(error) => {
                let unavailable = unavailable::<contract::RevisionManifest>(&error);
                return Ok(contract::ReportManifestResult::Unavailable(unavailable));
            }
        };
        Ok(contract::ReportManifestResult::Available(contract::AvailableManifest {
            manifest,
            ok: Is,
            request_fingerprint: contract::CurrentFingerprint::Current,
        }))
    }
}

impl Answer<contract::RevisionBootstrap> for Services {
    async fn answer(&self, _request: EmptyRequest) -> Result<contract::ReportBootstrapResult, Failure> {
        let ReportBootstrap { manifest, support } = match self.read_current(report_bootstrap).await? {
            Ok(bootstrap) => bootstrap,
            Err(error) => {
                let unavailable = unavailable::<contract::RevisionBootstrap>(&error);
                return Ok(contract::ReportBootstrapResult::Unavailable(unavailable));
            }
        };
        let bootstrap: Box<contract::ReportSupport> =
            serde_json::from_value(support).map_err(|error| unanswerable(&error.to_string()))?;
        Ok(contract::ReportBootstrapResult::Available(
            contract::AvailableBootstrap {
                bootstrap,
                manifest: manifest_of(manifest).map_err(unanswerable)?,
                ok: Is,
                request_fingerprint: contract::CurrentFingerprint::Current,
            },
        ))
    }
}

impl Services {
    async fn read_current<T: Send + 'static>(
        &self,
        read: fn(&StoreSnapshot, i64) -> Result<T, StoreError>,
    ) -> Result<Result<T, StoreError>, Failure> {
        let clock = self.clock;
        self.read_served(move |snapshot| read(snapshot, clock.now().as_millisecond()))
            .await
    }
}

/// A store without a report is an answer too. The page is told the reason, and the output of the server the cause, which
/// names paths of the machine.
fn unavailable<O: Operation>(error: &StoreError) -> contract::UnavailableReport {
    tell_failure(O::ID, &error.to_string());
    contract::UnavailableReport {
        error: contract::RevisionUnavailable {
            message: "Report data is unavailable.".to_owned(),
            reason: reason_of(error.reason()),
            tag: contract::RevisionUnavailableTag::RevisionUnavailable,
        },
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

fn unanswerable(cause: &str) -> Failure {
    Failure::new(
        Refusal::invalid_answer(),
        format!("the store holds a value that its answer does not allow: {cause}"),
    )
}
