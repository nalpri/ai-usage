//! The report that is served. This engine does not build one yet, so it only knows the one that is stored.
//!
//! Everything about publications belongs here: when one is due, how it is built, and what follows a failed one. The
//! schedule shows its [`PublicationState`] and never touches it. A quota reading asks for none.

use ai_usage_control::identity::{Instant, PublicationRevision};
use ai_usage_control::output::Publication;
use ai_usage_control::source_control::{PublicationOutcome, PublicationState};
use ai_usage_store::{StoreError, StoreErrorReason, StoreFailure};
use ai_usage_store_writer::StoreWriter;
use jiff::Timestamp;

/// The report a previous engine published and readers still get, if there is one.
pub(crate) fn stored(writer: &mut StoreWriter) -> Result<Option<Publication>, StoreError> {
    let unreadable = || {
        StoreFailure::stated(
            StoreErrorReason::Corrupt,
            "the served report has no readable revision or date",
        )
    };
    writer.transaction("readServedPublication", |transaction| {
        let mut statement = transaction.prepare(
            "SELECT revisions.revision, revisions.published_at
             FROM served_report_current AS current
             JOIN served_report_revisions AS revisions ON revisions.revision = current.revision",
        )?;
        let mut rows = statement.query([])?;
        let Some(row) = rows.next()? else {
            return Ok(None);
        };
        let (revision, published_at): (String, i64) = (row.get(0)?, row.get(1)?);
        Ok(Some(Publication {
            published_at: Timestamp::from_millisecond(published_at)
                .map(Instant::from)
                .map_err(|_| unreadable())?,
            revision: PublicationRevision::parse(&revision).map_err(|_| unreadable())?,
        }))
    })
}

/// The state at a start: nothing was asked of this engine, whatever was published before it.
pub(crate) fn initial_state(stored: Option<Publication>) -> PublicationState {
    let (last_published_at, revision) = stored
        .map(|publication| (publication.published_at, publication.revision))
        .unzip();
    PublicationState {
        acknowledged_request_generation: 0,
        dirty: false,
        dirty_generation: 0,
        last_duration_ms: None,
        last_outcome: PublicationOutcome::NotRun,
        last_published_at,
        pending_demand: false,
        published_generation: 0,
        queued: false,
        requested_generation: 0,
        revision,
        rtk_completed_generation: 0,
        rtk_required_generation: 0,
        running: false,
    }
}
