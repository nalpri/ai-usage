//! When the schedule publishes, with publications that end as a test says.
#![allow(clippy::unwrap_used, reason = "helpers of the tests below")]

use ai_usage_control::source_control::PublicationOutcome;

use super::tests::{Fake, MOMENT, Reports, Scheduled, Start, pass};
use super::*;
use crate::publication::demand::tests::publication;
use crate::publication::demand::{FirstPublication, Publications};
use crate::sources::RunReport;

/// A source whose runs take so long, and change what is stored.
fn changing(id: SourceId, takes: Duration) -> Arc<Fake> {
    Fake::new(id, Lane::Heavy, move |_| {
        Box::pin(async move {
            tokio::time::sleep(takes).await;
            Ok(RunReport {
                has_changed: true,
                ..RunReport::default()
            })
        })
    })
}

fn unchanging(id: SourceId, lane: Lane) -> Arc<Fake> {
    Fake::new(id, lane, |_| Box::pin(async { Ok(RunReport::default()) }))
}

async fn publishing(reports: &Arc<Reports>, sources: Vec<Arc<Fake>>) -> Scheduled {
    let start = Start {
        reports: Arc::clone(reports),
        ..Start::default()
    };
    Scheduled::start(start, sources).await
}

fn reports(results: impl IntoIterator<Item = Result<(), PublicationFailure>>) -> Arc<Reports> {
    Arc::new(Reports::new(results))
}

#[tokio::test(start_paused = true)]
async fn runs_that_change_nothing_publish_nothing() {
    let reports = reports([]);
    let sources = vec![
        unchanging(SourceId::ClaudeUsageLimits, Lane::Provider),
        unchanging(SourceId::ClaudeSessions, Lane::Heavy),
    ];
    let scheduled = publishing(&reports, sources).await;
    pass(Duration::from_secs(3600)).await;
    scheduled.ask(Demand::RunAllEnabled).await;
    assert_eq!(reports.count(), 0);
    let told = scheduled.publication();
    assert_eq!((told.requested_generation, told.dirty_generation), (0, 0));
}

#[tokio::test(start_paused = true)]
async fn the_changes_of_sources_that_run_together_are_published_together() {
    let reports = reports([]);
    let sources = [
        SourceId::ClaudeSessions,
        SourceId::CodexSessions,
        SourceId::OpencodeSessions,
    ];
    let sources: Vec<_> = sources.map(|id| changing(id, Duration::from_secs(20))).to_vec();
    let scheduled = publishing(&reports, sources.clone()).await;
    pass(Duration::from_secs(59)).await;
    assert_eq!(reports.count(), 0);
    assert!(scheduled.publication().queued);
    pass(Duration::from_secs(2)).await;
    assert_eq!(reports.count(), 1);
    let told = scheduled.publication();
    assert_eq!((told.published_generation, told.dirty_generation), (3, 3));
    assert_eq!((told.dirty, told.pending_demand, told.queued), (false, false, false));
    assert_eq!(told.last_outcome, PublicationOutcome::Success);
}

#[tokio::test(start_paused = true)]
async fn whoever_asked_for_a_run_is_answered_once_its_changes_are_published() {
    let reports = reports([]);
    let source = changing(SourceId::ClaudeSessions, MOMENT);
    let scheduled = publishing(&reports, vec![Arc::clone(&source)]).await;
    pass(Duration::from_secs(1)).await;
    let published = reports.count();
    let ended = scheduled.ask(Demand::Run(source.id)).await;
    assert!(ended.iter().all(|ended| ended.uncollected.is_none()));
    assert_eq!(reports.count(), published + 1);
    assert!(!scheduled.publication().pending_demand);

    // Another policy may change the report too, so it is published even when nothing has to run.
    assert!(scheduled.ask(Demand::SetEnabled(source.id, false)).await.is_empty());
    assert_eq!(reports.count(), published + 2);
    let told = *scheduled.generations().last().unwrap();
    scheduled.ask(Demand::Publish).await;
    assert_eq!(reports.count(), published + 3);
    // It was asked for, queued, begun and ended, and each of these is told.
    let generations = scheduled.generations();
    assert!(
        generations.ends_with(&[told + 1, told + 2, told + 3, told + 4]),
        "{generations:?}"
    );
}

#[tokio::test(start_paused = true)]
async fn a_change_waits_a_moment_for_the_source_that_is_due_and_a_request_does_not() {
    let seconds = Duration::from_secs;
    for is_asked_for in [false, true] {
        let reports = reports([]);
        let slow = changing(SourceId::ClaudeSessions, seconds(3));
        let next = unchanging(SourceId::CodexSessions, Lane::Heavy);
        let scheduled = publishing(&reports, vec![Arc::clone(&slow), Arc::clone(&next)]).await;
        // Both are due three seconds after this. The first one ends two seconds before that.
        pass(SourceId::CodexSessions.definition().cadence - seconds(2)).await;
        assert_eq!((slow.started(), next.started(), reports.count()), (1, 1, 1));
        let (ended, ()) = tokio::join!(scheduled.ask(Demand::Run(slow.id)), async {
            pass(seconds(4)).await;
            assert_eq!((slow.started(), next.started(), reports.count()), (2, 1, 1));
            assert!(scheduled.publication().queued);
            if is_asked_for {
                scheduled.ask(Demand::Publish).await;
                assert_eq!((next.started(), reports.count()), (1, 2));
            } else {
                pass(seconds(1) + MOMENT).await;
                assert_eq!((next.started(), reports.count()), (2, 2));
            }
        });
        assert_eq!(ended.len(), 1);
        assert!(!scheduled.publication().queued);
    }
}

#[tokio::test(start_paused = true)]
async fn a_publication_that_fails_is_tried_again_and_whoever_waited_is_told() {
    let failure = PublicationFailure::Failed;
    let reports = reports([Err(failure), Err(failure)]);
    let scheduled = publishing(&reports, Vec::new()).await;
    let asked = scheduled.schedule.ask(Demand::Publish).await;
    assert_eq!(asked.unwrap_err(), Unanswered::NotPublished(failure));
    assert_eq!(scheduled.publication().last_outcome, PublicationOutcome::Failed);
    assert_eq!(scheduled.publication().revision, Some(publication().revision));
    pass(Duration::from_secs(10)).await;
    let began = reports.began.lock().unwrap().clone();
    let waited: Vec<_> = began.windows(2).map(|pair| (pair[1] - pair[0]).as_secs()).collect();
    assert_eq!(waited, [1, 2]);
    assert!(!scheduled.publication().pending_demand);
}

#[tokio::test(start_paused = true)]
async fn a_report_that_is_too_large_is_tried_again_when_something_changed() {
    let failure = PublicationFailure::TooLarge;
    let reports = reports([Err(failure), Err(failure)]);
    let start = Start {
        publications: Publications::new(FirstPublication::Failed { failure, served: None }),
        reports: Arc::clone(&reports),
        ..Start::default()
    };
    let source = changing(SourceId::ClaudeSessions, MOMENT);
    source.is_there.store(false, std::sync::atomic::Ordering::SeqCst);
    let scheduled = Scheduled::start(start, vec![Arc::clone(&source)]).await;
    pass(Duration::from_secs(24 * 3600)).await;
    assert_eq!(reports.count(), 0);
    let told = scheduled.publication();
    assert_eq!(
        (told.last_outcome, told.pending_demand),
        (PublicationOutcome::Failed, true)
    );

    source.is_there.store(true, std::sync::atomic::Ordering::SeqCst);
    let asked = scheduled.schedule.ask(Demand::DetectAll).await;
    assert_eq!(asked.unwrap_err(), Unanswered::NotPublished(failure));
    pass(Duration::from_secs(60)).await;
    assert_eq!(reports.count(), 1);
}

/// Whoever wants a report of all that there is.
#[tokio::test(start_paused = true)]
async fn what_is_in_no_report_is_published_for_whoever_wants_it() {
    let failure = PublicationFailure::TooLarge;
    let refused = Unanswered::NotPublished(failure);
    let reports = reports([Err(failure), Ok(()), Err(failure), Ok(())]);
    let start = Start {
        publications: Publications::new(FirstPublication::Failed { failure, served: None }),
        reports: Arc::clone(&reports),
        ..Start::default()
    };
    let scheduled = Scheduled::start(start, Vec::new()).await;
    let ask = async |demand| scheduled.schedule.ask(demand).await.map(|_| ());
    // The one at the start failed, and so may the next one.
    assert_eq!(ask(Demand::PublishOwed).await, Err(refused));
    assert_eq!((ask(Demand::PublishOwed).await, reports.count()), (Ok(()), 2));
    // The report has everything.
    assert_eq!((ask(Demand::PublishOwed).await, reports.count()), (Ok(()), 2));
    // Something was named, and the report still has the old name.
    assert_eq!(ask(Demand::Publish).await, Err(refused));
    assert!(!scheduled.publication().dirty);
    assert_eq!((ask(Demand::PublishOwed).await, reports.count()), (Ok(()), 4));
}

#[tokio::test(start_paused = true)]
async fn nobody_has_a_second_report_made_of_what_the_one_that_is_being_made_has() {
    let reports = reports([]);
    reports.permits.forget_permits(1_000);
    let scheduled = publishing(&reports, Vec::new()).await;
    let ask = |demand| scheduled.schedule.ask(demand);
    let (first, second, ()) = tokio::join!(
        ask(Demand::Publish),
        async {
            pass(Duration::from_secs(1)).await;
            assert!(scheduled.publication().running);
            ask(Demand::PublishOwed).await
        },
        async {
            pass(Duration::from_secs(2)).await;
            // A second one would end as well, and be counted.
            reports.permits.add_permits(2);
        }
    );
    assert!(first.is_ok() && second.is_ok());
    pass(Duration::from_secs(60)).await;
    assert_eq!(reports.count(), 1);
}

#[tokio::test(start_paused = true)]
async fn the_first_publication_is_made_up_for() {
    let reports = reports([]);
    let start = Start {
        publications: Publications::new(FirstPublication::Failed {
            failure: PublicationFailure::Failed,
            served: None,
        }),
        reports: Arc::clone(&reports),
        ..Start::default()
    };
    let scheduled = Scheduled::start(start, Vec::new()).await;
    pass(Duration::from_secs(2)).await;
    assert_eq!(reports.count(), 1);
    assert_eq!(scheduled.publication().revision, Some(publication().revision));
    assert!(!scheduled.publication().pending_demand);
}

#[tokio::test(start_paused = true)]
async fn a_publication_goes_on_to_its_end_when_the_engine_stops() {
    let reports = reports([]);
    reports.permits.forget_permits(1_000);
    let scheduled = publishing(&reports, vec![changing(SourceId::ClaudeSessions, MOMENT)]).await;
    let (asked, ()) = tokio::join!(scheduled.schedule.ask(Demand::Publish), async {
        pass(Duration::from_secs(1)).await;
        assert!(scheduled.publication().running);
        scheduled.stopping.cancel();
        pass(Duration::from_secs(1)).await;
        reports.permits.add_permits(1);
    });
    assert!(asked.is_ok());
    let told = Arc::clone(&scheduled.told);
    scheduled.serving.await.unwrap();
    assert_eq!(reports.count(), 1);
    let last = told.lock().unwrap().pop().unwrap();
    assert_eq!(
        (last.publication.running, last.publication.queued, last.queue_depth),
        (false, false, 0)
    );
}
