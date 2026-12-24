//! The report that is served: how it is published, and in [`demand`] when.
//!
//! It is made of what the store holds, so nothing that is wrong with a published one keeps an engine from starting. A
//! quota reading asks for none: whoever shows quotas reads them from the store, and the next report says them too.

pub(crate) mod demand;

use std::error::Error as _;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, PoisonError};

use ai_usage_config::files::ConfigFiles;
use ai_usage_control::identity::{Instant, PublicationRevision};
use ai_usage_control::output::Publication;
use ai_usage_platform::clock::Clock;
use ai_usage_store::StoreErrorReason;
use ai_usage_store_writer::StoreWriter;
use ai_usage_store_writer::served::{self, PublishError, ReportSettings, TrustedRevision};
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

impl PublicationFailure {
    /// What the operator has to know, because it does not pass by itself.
    pub(crate) const fn told(self) -> Option<&'static str> {
        match self {
            Self::TooLarge => Some(
                "The stored Sessions are more than a usage report can have, which is 50,000 Sessions and 128 MiB. \
                 No new report is published until there are fewer.",
            ),
            Self::Failed => None,
        }
    }
}

/// Publishes what the store holds.
#[derive(Clone)]
pub(crate) struct Publisher {
    clock: Clock,
    files: ConfigFiles,
    store: Store,
    /// Only the thread of the store takes it.
    trusted: Arc<Mutex<TrustedRevision>>,
    /// Whether the journal says already that the report is too large. It says so again after a report that was not.
    has_told_size: Arc<AtomicBool>,
}

impl Publisher {
    pub(crate) fn new(clock: Clock, files: ConfigFiles, store: Store) -> Self {
        Self {
            clock,
            files,
            store,
            trusted: Arc::default(),
            has_told_size: Arc::default(),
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
        let (clock, files, trusted) = (self.clock, self.files.clone(), Arc::clone(&self.trusted));
        let published = self.store.write(move |writer| {
            let now = clock.now();
            let read_settings = || files.read_effective().map(|config| ReportSettings::of(&config));
            let mut trusted = trusted.lock().unwrap_or_else(PoisonError::into_inner);
            let published = match served::publish(writer, read_settings, now, &mut trusted) {
                Ok(published) => published,
                Err(PublishError::Settings(_)) => return Ok(None),
                Err(PublishError::Store(error)) => return Err(error),
            };
            remove_expired(writer, now);
            Ok(Some(published))
        });
        let Some(published) = published.await.map_err(|error| self.note_failure(&error))? else {
            report::publication_failed("configuration-refused", None);
            return Err(PublicationFailure::Failed);
        };
        self.has_told_size.store(false, Ordering::Relaxed);
        told(&published.revision, published.published_at).ok_or_else(|| {
            report::publication_failed(StoreErrorReason::Corrupt.as_str(), None);
            PublicationFailure::Failed
        })
    }

    /// Says why nothing was published.
    fn note_failure(&self, error: &WriteError) -> PublicationFailure {
        // Only this text is told: it holds counts, and those of other failures may hold what is stored.
        let too_large = match error {
            WriteError::Store(error) if error.reason() == StoreErrorReason::InvalidInput => error.source(),
            WriteError::Store(_) | WriteError::Closed => None,
        };
        let Some(detail) = too_large else {
            report::publication_failed(error.reason(), None);
            return PublicationFailure::Failed;
        };
        if !self.has_told_size.swap(true, Ordering::Relaxed) {
            report::publication_failed(error.reason(), Some(&detail.to_string()));
        }
        PublicationFailure::TooLarge
    }
}

/// Deletes the revisions no reader can use any more, and gives back the memory that this took and a publication before
/// it. They only take room, so nothing waits for them.
pub(crate) fn remove_expired(writer: &mut StoreWriter, now: Timestamp) {
    if let Err(error) = served::retain(writer, now).and_then(|_| writer.release_memory()) {
        report::revisions_kept(error.reason());
    }
}

fn told(revision: &str, published_at: Timestamp) -> Option<Publication> {
    Some(Publication {
        published_at: Instant::from(published_at),
        revision: PublicationRevision::parse(revision).ok()?,
    })
}
