//! The report that is served: how it is published, and in [`demand`] when.
//!
//! It is made of what the store holds, so nothing that is wrong with a published one keeps an engine from starting. A
//! quota reading asks for none: whoever shows quotas reads them from the store, and the next report says them too.

pub(crate) mod demand;

use std::error::Error as _;
use std::sync::{Arc, Mutex, PoisonError};

use ai_usage_config::files::ConfigFiles;
use ai_usage_control::identity::{Instant, PublicationRevision};
use ai_usage_control::output::Publication;
use ai_usage_platform::clock::Clock;
use ai_usage_store::StoreErrorReason;
use ai_usage_store_writer::StoreWriter;
use ai_usage_store_writer::served::{self, ReportSettings, TrustedRevision};
use jiff::Timestamp;

use crate::report;
use crate::store::{Store, WriteError};
use demand::FirstPublication;

/// Why there is no new report. Readers get the one before.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum PublicationFailure {
    /// The report would have more than one can have. It fails again until something changes.
    TooLarge,
    Failed,
}

/// Publishes what the store holds.
#[derive(Clone)]
pub(crate) struct Publisher {
    clock: Clock,
    files: ConfigFiles,
    store: Store,
    /// Only the thread of the store takes it.
    trusted: Arc<Mutex<TrustedRevision>>,
}

impl Publisher {
    pub(crate) fn new(clock: Clock, files: ConfigFiles, store: Store) -> Self {
        Self {
            clock,
            files,
            store,
            trusted: Arc::default(),
        }
    }

    /// The publication before the engine is ready, so that whoever it answers finds the report of this version.
    pub(crate) async fn publish_first(&self) -> FirstPublication {
        match self.publish().await {
            Ok(publication) => FirstPublication::Published(publication),
            Err(failure) => {
                let served = self.store.write(served::current).await;
                let served = served.ok().flatten();
                FirstPublication::Failed {
                    failure,
                    served: served.and_then(|(revision, published_at)| told(&revision, published_at)),
                }
            }
        }
    }

    /// Publishes with the configuration of this moment, then deletes the revisions no reader can use any more. It is not
    /// interrupted: whoever waits for it no more leaves it to its end.
    pub(crate) async fn publish(&self) -> Result<Publication, PublicationFailure> {
        let files = self.files.clone();
        let read =
            tokio::task::spawn_blocking(move || files.read_effective().map(|config| ReportSettings::of(&config)));
        let Ok(Ok(settings)) = read.await else {
            report::publication_failed("configuration-refused", None);
            return Err(PublicationFailure::Failed);
        };
        let (clock, trusted) = (self.clock, Arc::clone(&self.trusted));
        let published = self.store.write(move |writer| {
            let now = clock.now();
            let mut trusted = trusted.lock().unwrap_or_else(PoisonError::into_inner);
            let published = served::publish(writer, &settings, now, &mut trusted)?;
            remove_expired(writer, now);
            Ok(published)
        });
        let published = published.await.map_err(|error| note_failure(&error))?;
        told(&published.revision, published.published_at).ok_or_else(|| {
            report::publication_failed(StoreErrorReason::Corrupt.as_str(), None);
            PublicationFailure::Failed
        })
    }
}

/// Deletes the revisions no reader can use any more, and gives back the memory that this took and a publication before
/// it. They only take room, so nothing waits for them.
pub(crate) fn remove_expired(writer: &mut StoreWriter, now: Timestamp) {
    if let Err(error) = served::retain(writer, now).and_then(|_| writer.release_memory()) {
        report::revisions_kept(error.reason());
    }
}

/// Says why nothing was published.
fn note_failure(error: &WriteError) -> PublicationFailure {
    // Only this text is told: it holds counts, and those of other failures may hold what is stored.
    let too_large = match error {
        WriteError::Store(error) if error.reason() == StoreErrorReason::InvalidInput => error.source(),
        WriteError::Store(_) | WriteError::Closed => None,
    };
    report::publication_failed(error.reason(), too_large.map(ToString::to_string).as_deref());
    if too_large.is_some() {
        PublicationFailure::TooLarge
    } else {
        PublicationFailure::Failed
    }
}

fn told(revision: &str, published_at: Timestamp) -> Option<Publication> {
    Some(Publication {
        published_at: Instant::from(published_at),
        revision: PublicationRevision::parse(revision).ok()?,
    })
}
