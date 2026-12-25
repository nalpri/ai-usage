//! The report that is served: how it is published, and in [`demand`] when.
//!
//! It is made of what the store holds, so nothing that is wrong with a published one keeps an engine from starting. A
//! quota reading asks for none: whoever shows quotas reads them from the store, and the next report says them too.
//!
//! A report that says something new also says which Session worked on which branch, and the tasks of Work follow it.

pub(crate) mod branches;
pub(crate) mod demand;

use std::cell::RefCell;
use std::error::Error as _;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, PoisonError};

use ai_usage_config::files::ConfigFiles;
use ai_usage_control::identity::{Instant, PublicationRevision};
use ai_usage_control::output::Publication;
use ai_usage_platform::clock::Clock;
use ai_usage_platform::event_log::{Cause, EventLog, Execution, Outcome};
use ai_usage_store::{StoreError, StoreErrorReason};
use ai_usage_store_writer::StoreWriter;
use ai_usage_store_writer::served::{
    self, Findings, PublicationOutcome, PublishError, ReportSettings, RetainedRevisions,
};
use ai_usage_store_writer::work::has_reconciled_branches;
use jiff::Timestamp;

use crate::events;
use crate::own_machine::OwnMachine;
use crate::report;
use crate::store::{Store, WriteError};
use branches::LocalBranches;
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
                "The stored Sessions are more than a usage report can have, which is 50,000 Sessions, 128 MiB \
                 and a count of 9,007,199,254,740,991. No new report is published until there are fewer.",
            ),
            Self::Failed => None,
        }
    }
}

/// Publishes what the store holds.
#[derive(Clone)]
pub(crate) struct Publisher {
    branches: LocalBranches,
    clock: Clock,
    files: ConfigFiles,
    log: EventLog,
    store: Store,
    /// Only the thread of the store takes it.
    findings: Arc<Mutex<Findings>>,
    /// Whether the journal says already that the report is too large. It says so again after a report that was not.
    has_told_size: Arc<AtomicBool>,
}

impl Publisher {
    /// `machine` is the one it runs on, and `home` the home of whoever uses it.
    pub(crate) fn new(
        clock: Clock,
        files: ConfigFiles,
        home: PathBuf,
        log: EventLog,
        machine: OwnMachine,
        store: Store,
    ) -> Self {
        Self {
            branches: LocalBranches { home, machine },
            clock,
            files,
            log,
            store,
            findings: Arc::default(),
            has_told_size: Arc::default(),
        }
    }

    /// The publication before the engine is ready, so that whoever it answers finds the report of this version.
    pub(crate) async fn publish_first(&self) -> FirstPublication {
        let mut event = self.log.begin(events::PUBLICATION).with(events::PHASE, events::STARTUP);
        let published = self.publish_now().await;
        if let Ok(published) = &published {
            events::note_publication(&mut event, published, true);
        }
        match conclude(event, published) {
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

    /// A publication that the schedule began, with its event.
    pub(crate) async fn publish(&self, mut event: Execution) -> Result<Publication, PublicationFailure> {
        let step = event.step(events::PUBLISH);
        let published = self.publish_now().await;
        step.end(match &published {
            Ok(_) => Outcome::Success,
            Err(_) => Outcome::Failure,
        });
        match &published {
            Ok(published) => events::note_publication(&mut event, published, false),
            Err(_) => event.note("failureKind", "publication-failed"),
        }
        conclude(event, published)
    }

    /// Publishes with the configuration of this moment, then deletes the revisions no reader can use any more. The tasks
    /// of Work follow a report that says something new, or that they could not follow before. Neither of the two makes a
    /// publication fail. Once it has begun it is not interrupted: whoever waits for it no more leaves it to its end.
    async fn publish_now(&self) -> Result<served::Publication, Unpublished> {
        let (clock, files, findings) = (self.clock, self.files.clone(), Arc::clone(&self.findings));
        let (branches, log) = (self.branches.clone(), self.log.clone());
        let published = self.store.write(move |writer| {
            let now = clock.now();
            let github = RefCell::new(None);
            let read_settings = || {
                files.read_effective().map(|config| {
                    let settings = ReportSettings::of(&config);
                    github.replace(config.github);
                    settings
                })
            };
            let mut findings = findings.lock().unwrap_or_else(PoisonError::into_inner);
            let published = match served::publish(writer, read_settings, now, &mut findings) {
                Ok(published) => published,
                Err(PublishError::Settings(error)) => return Ok(Err(events::of_configuration(&error))),
                Err(PublishError::Store(error)) => return Err(error),
            };
            let event = log.begin(events::RETENTION).with(events::PHASE, "publication");
            events::end_retention(event, remove_expired(writer, now));
            // The look at this report may have failed when it was new. One that cannot tell fails too, and says so.
            if published.outcome == PublicationOutcome::New
                || !has_reconciled_branches(writer, &published.revision).unwrap_or(false)
            {
                let event = log.begin(events::WORK_BRANCHES).with(events::PHASE, "publication");
                events::end_work_branches(event, branches.reconcile(writer, github.take(), now));
            }
            Ok(Ok(published))
        });
        let published = published.await.map_err(|error| Unpublished {
            failure: self.note_failure(&error),
            cause: events::of_write(&error),
        })?;
        let published = published.map_err(|cause| Unpublished {
            failure: PublicationFailure::Failed,
            cause,
        })?;
        self.has_told_size.store(false, Ordering::Relaxed);
        Ok(published)
    }

    /// What readers are told of a publication that failed. That a store has more Sessions than are published is also said
    /// on standard error, once until a report is published again: whoever runs the engine has to do something about it.
    fn note_failure(&self, error: &WriteError) -> PublicationFailure {
        // Only this text is told: it holds counts, and those of other failures may hold what is stored.
        let too_large = match error {
            WriteError::Store(error) if error.reason() == StoreErrorReason::InvalidInput => error.source(),
            WriteError::Store(_) | WriteError::Closed => None,
        };
        let Some(detail) = too_large else {
            return PublicationFailure::Failed;
        };
        if !self.has_told_size.swap(true, Ordering::Relaxed) {
            report::publication_too_large(error.reason(), &detail.to_string());
        }
        PublicationFailure::TooLarge
    }
}

/// Deletes the revisions no reader can use any more, and gives back the memory that this took and a publication before
/// it. They only take room, so nothing waits for them.
pub(crate) fn remove_expired(writer: &mut StoreWriter, now: Timestamp) -> Result<RetainedRevisions, StoreError> {
    served::retain(writer, now).and_then(|removed| writer.release_memory().map(|()| removed))
}

/// A publication that failed, and why, for the log of events.
struct Unpublished {
    failure: PublicationFailure,
    cause: Cause,
}

/// Ends the event of a publication, and says what is served since.
fn conclude(
    event: Execution,
    published: Result<served::Publication, Unpublished>,
) -> Result<Publication, PublicationFailure> {
    let published = published.and_then(|published| {
        told(&published.revision, published.published_at).ok_or_else(|| Unpublished {
            failure: PublicationFailure::Failed,
            cause: events::revision_unsound(),
        })
    });
    match published {
        Ok(published) => {
            event.end(Outcome::Success, None);
            Ok(published)
        }
        Err(Unpublished { failure, cause }) => {
            event.end(Outcome::Failure, Some(cause));
            Err(failure)
        }
    }
}

fn told(revision: &str, published_at: Timestamp) -> Option<Publication> {
    Some(Publication {
        published_at: Instant::from(published_at),
        revision: PublicationRevision::parse(revision).ok()?,
    })
}

#[cfg(test)]
mod tests {
    use ai_usage_platform::event_log::Origin;
    use serde_json::json;

    use super::*;
    use crate::schedule::event_tests::events_in;

    /// Whoever asked for the report gets none then, so the event must not say that there is one.
    #[tokio::test]
    async fn a_revision_that_is_none_is_a_failed_publication() {
        let directory = tempfile::tempdir().unwrap();
        let place = directory.path().join("logs");
        let published_at = "2026-07-15T10:00:00Z".parse().unwrap();
        let log = EventLog::start(
            Some(place.clone()),
            None,
            Origin::new("engine", "engine-one", None),
            Clock::frozen(published_at),
            Arc::clone(report::journal()),
        );
        let concluded = ["revision-one", "no revision"].map(|revision| {
            let published = served::Publication {
                revision: revision.to_owned(),
                published_at,
                row_count: 1,
                rows_bytes: 1,
                outcome: PublicationOutcome::New,
                previous: None,
                desktop_titles_skipped: 0,
            };
            conclude(log.begin(events::PUBLICATION), Ok(published)).map(|published| published.revision.to_string())
        });
        assert_eq!(
            concluded,
            [Ok("revision-one".to_owned()), Err(PublicationFailure::Failed)]
        );
        log.finish();
        let told: Vec<_> = events_in(&place)
            .into_iter()
            .map(|event| json!([event["outcome"], event["error"]["code"]]))
            .collect();
        assert_eq!(told, [json!(["success", null]), json!(["failure", "corrupt"])]);
    }

    /// The log of events names what failed: the reading of the settings, or what they say.
    #[tokio::test]
    async fn a_publication_names_what_failed_when_its_settings_cannot_be_used() {
        let place = tempfile::tempdir().unwrap();
        let clock = Clock::frozen("2026-07-15T10:00:00Z".parse().unwrap());
        let files = ConfigFiles::new(place.path(), place.path());
        let machine = OwnMachine::new(files.ensure_machine(&clock).unwrap());
        let store = Store::open(place.path().join("store/usage.sqlite"), clock)
            .await
            .unwrap();
        let own = machine.clone();
        store.write(move |writer| own.record(writer, &clock)).await.unwrap();
        let log = EventLog::start(
            Some(place.path().join("logs")),
            None,
            Origin::new("engine", "engine-one", None),
            clock,
            Arc::clone(report::journal()),
        );
        let publisher = Publisher::new(
            clock,
            files.clone(),
            place.path().to_path_buf(),
            log.clone(),
            machine,
            store,
        );
        for settings in [&b"{ \"a\": \"\xff\" }"[..], b"{", b"{}"] {
            std::fs::write(files.home_config(), settings).unwrap();
            let publication = publisher.publish(log.begin(events::PUBLICATION)).await;
            assert_eq!(publication.is_ok(), settings == b"{}");
        }
        log.finish();
        let told: Vec<_> = events_in(&place.path().join("logs"))
            .into_iter()
            .filter(|event| event["boundary"] == events::PUBLICATION)
            .map(|event| event["error"]["operation"].clone())
            .collect();
        assert_eq!(told, [json!("readText"), json!("readAiUsageConfig"), json!(null)]);
    }
}
