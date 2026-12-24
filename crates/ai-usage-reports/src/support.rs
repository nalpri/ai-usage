//! The current revision of the report, and what a page shows of it before it asks for any list: the first and last dates,
//! the filters to choose from, how recent each machine is, the states of the providers and the warnings. The Rust
//! counterpart of `packages/report-core/src/focused-report-support.ts`.

mod projection;
pub(crate) mod stored;

use ai_usage_store::report_support::report_support;
use ai_usage_store::served::{ServedManifest, ServedRevision};
use ai_usage_store::text_order::TextOrder;
use ai_usage_store::{StoreError, StoreSnapshot};
use serde_json::Value;

#[derive(Clone, Debug, PartialEq)]
pub struct ReportBootstrap {
    pub manifest: ServedManifest,
    /// The members as the answer has them.
    pub support: Value,
}

/// `now` is in milliseconds since 1970, here and below.
pub fn report_manifest(snapshot: &StoreSnapshot, now: i64) -> Result<ServedManifest, StoreError> {
    ServedRevision::read(snapshot, None, now, |revision| Ok(revision.manifest().clone()))
}

pub fn report_bootstrap(snapshot: &StoreSnapshot, now: i64) -> Result<ReportBootstrap, StoreError> {
    ServedRevision::read(snapshot, None, now, |revision| {
        let manifest = revision.manifest().clone();
        let support = report_support(revision, &TextOrder::new()?)?;
        Ok(ReportBootstrap {
            support: projection::project(&manifest.revision, support)?,
            manifest,
        })
    })
}
