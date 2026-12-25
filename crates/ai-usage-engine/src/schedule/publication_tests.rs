//! When the schedule publishes, with publications that end as a test says.
#![allow(clippy::unwrap_used, reason = "helpers of the tests below")]

use ai_usage_control::source_control::{Lifecycle, PublicationOutcome};

use super::tests::{Fake, MOMENT, Reports, Scheduled, Start, pass};
use ai_usage_platform::event_log::Cause;

use super::*;
use crate::publication::demand::tests::publication;
use crate::publication::demand::{FirstPublication, Publications};
use crate::sources::{RunFailure, RunReport, RunResult};

/// A source whose runs take so long, and change what is stored.
fn changing(id: SourceId, takes: Duration) -> Arc<Fake> {
    Fake::new(id, Lane::Heavy, move |_| {
        Box::pin(async move {
            tokio::time::sleep(takes).await;
            Ok(RunReport {
                has_changed: true,
                has_stored: true,
                ..RunReport::default()
            })
        })
    })
}

fn unchanging(id: SourceId, lane: Lane) -> Arc<Fake> {
    Fake::new(id, lane, |_| Box::pin(async { Ok(RunReport::default()) }))
}

/// A source that takes so long to find that nothing changed.
fn unchanging_for(id: SourceId, takes: Duration) -> Arc<Fake> {
    Fake::new(id, Lane::Heavy, move |_| {
        Box::pin(async move {
            tokio::time::sleep(takes).await;
            Ok(RunReport::default())
        })
    })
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

/// What each state said of RTK: the changes it was asked about, of those it has to be asked about, of all.
fn told_of_savings(scheduled: &Scheduled) -> Vec<(u64, u64, u64)> {
    let told = scheduled.told.lock().unwrap();
    let publications = told.iter().map(|told| &told.publication);
    let mut told: Vec<_> = publications
        .map(|told| {
            (
                told.rtk_completed_generation,
                told.rtk_required_generation,
                told.dirty_generation,
            )
        })
        .collect();
    told.dedup();
    told
}

#[tokio::test(start_paused = true)]
async fn sessions_that_changed_are_published_with_what_rtk_saved_in_them() {
    let seconds = Duration::from_secs;
    // Whether RTK fails or not, and whether it changes the report or not, it was asked.
    let results: [(RunResult, _); 3] = [
        (Ok(RunReport::default()), 2),
        (Err(RunFailure::Failed(Cause::new("UsageStoreError"))), 2),
        (
            Ok(RunReport {
                has_changed: true,
                has_stored: true,
                ..RunReport::default()
            }),
            4,
        ),
    ];
    for (result, changes) in results {
        let reports = reports([]);
        let sessions = changing(SourceId::CodexSessions, seconds(2));
        let rtk = Fake::new(SourceId::RtkSavings, Lane::Heavy, {
            let reports = Arc::clone(&reports);
            move |_| {
                let (result, published) = (result.clone(), reports.count());
                let reports = Arc::clone(&reports);
                Box::pin(async move {
                    tokio::time::sleep(Duration::from_secs(3)).await;
                    assert_eq!(reports.count(), published);
                    result
                })
            }
        });
        let scheduled = publishing(&reports, vec![Arc::clone(&sessions), Arc::clone(&rtk)]).await;
        pass(seconds(10)).await;
        assert_eq!((rtk.started(), reports.count()), (1, 1));
        // Somebody asks for a report while the Sessions are read, and gets the one that has them and their savings.
        let (ran, (), published) = tokio::join!(
            scheduled.ask(Demand::Run(sessions.id)),
            async {
                pass(seconds(4)).await;
                assert_eq!((sessions.started(), rtk.started(), reports.count()), (2, 2, 1));
            },
            async {
                pass(seconds(1)).await;
                scheduled.ask(Demand::Publish).await
            }
        );
        assert_eq!((ran.len(), published.len()), (1, 0));
        assert_eq!((rtk.started(), reports.count()), (2, 2));
        let told = scheduled.publication();
        assert_eq!((told.pending_demand, told.dirty_generation), (false, changes));
        let told = told_of_savings(&scheduled);
        assert!(told.iter().all(|(asked, needed, all)| asked <= needed && needed <= all));
        assert!(told.iter().any(|(asked, needed, _)| asked < needed));
        assert!(told.last().is_some_and(|(asked, needed, _)| asked == needed));
    }
}

/// The report shows when a machine was last seen. RTK has nothing to say of that.
#[tokio::test(start_paused = true)]
async fn sessions_that_are_the_same_are_published_without_rtk() {
    let reports = reports([]);
    let sessions = Fake::new(SourceId::CodexSessions, Lane::Heavy, |_| {
        Box::pin(async {
            Ok(RunReport {
                has_changed: true,
                has_stored: false,
                ..RunReport::default()
            })
        })
    });
    let rtk = unchanging(SourceId::RtkSavings, Lane::Heavy);
    let scheduled = publishing(&reports, vec![Arc::clone(&sessions), Arc::clone(&rtk)]).await;
    pass(Duration::from_secs(10)).await;
    let (asked, published) = (rtk.started(), reports.count());
    scheduled.ask(Demand::Run(sessions.id)).await;
    assert_eq!((rtk.started(), reports.count()), (asked, published + 1));
    assert!(told_of_savings(&scheduled).iter().all(|(_, needed, _)| *needed == 0));
}

#[tokio::test(start_paused = true)]
async fn whoever_asks_rtk_waits_for_the_sessions_it_was_asked_about() {
    let reports = reports([]);
    let sessions = changing(SourceId::CodexSessions, MOMENT);
    let rtk = unchanging(SourceId::RtkSavings, Lane::Heavy);
    rtk.is_there.store(false, std::sync::atomic::Ordering::SeqCst);
    let scheduled = publishing(&reports, vec![sessions, Arc::clone(&rtk)]).await;
    pass(Duration::from_secs(10)).await;
    // Without RTK nothing waits for it.
    assert_eq!((rtk.started(), reports.count()), (0, 1));
    assert_eq!(told_of_savings(&scheduled), [(0, 0, 0), (0, 0, 1)]);

    rtk.is_there.store(true, std::sync::atomic::Ordering::SeqCst);
    assert_eq!(scheduled.ask(Demand::DetectAll).await.len(), 2);
    let published = reports.count();
    assert_eq!((rtk.started(), published), (1, 2));
    assert!(!scheduled.publication().pending_demand);
    // Nothing changed, so nothing is published for it.
    scheduled.ask(Demand::Run(rtk.id)).await;
    assert_eq!((rtk.started(), reports.count()), (2, published));
}

#[tokio::test(start_paused = true)]
async fn sessions_are_published_without_rtk_once_it_is_disabled() {
    let reports = reports([]);
    let sessions = changing(SourceId::CodexSessions, MOMENT);
    let busy = unchanging_for(SourceId::ClaudeSessions, Duration::from_secs(5));
    let rtk = unchanging(SourceId::RtkSavings, Lane::Heavy);
    let scheduled = publishing(&reports, vec![Arc::clone(&sessions), busy, Arc::clone(&rtk)]).await;
    pass(Duration::from_secs(10)).await;
    let (asked, published) = (rtk.started(), reports.count());
    // It is queued behind the other source when it is disabled, and queued again when it is enabled.
    let (_, _, ()) = tokio::join!(
        scheduled.ask(Demand::Run(SourceId::CodexSessions)),
        scheduled.ask(Demand::Run(SourceId::ClaudeSessions)),
        async {
            pass(Duration::from_secs(1)).await;
            scheduled.ask(Demand::SetEnabled(rtk.id, false)).await;
        }
    );
    assert_eq!((rtk.started(), reports.count()), (asked, published + 1));
    scheduled.ask(Demand::SetEnabled(rtk.id, true)).await;
    assert_eq!(rtk.started(), asked + 1);
    assert!(!scheduled.publication().pending_demand);
}

/// A source that takes so long, changes what is stored when `has_changed` says it, and notes when it begins.
fn noted(id: SourceId, takes: u64, has_changed: bool, order: &Arc<std::sync::Mutex<Vec<SourceId>>>) -> Arc<Fake> {
    let order = Arc::clone(order);
    Fake::new(id, Lane::Heavy, move |_| {
        order.lock().unwrap().push(id);
        Box::pin(async move {
            tokio::time::sleep(Duration::from_secs(takes)).await;
            Ok(RunReport {
                has_changed,
                has_stored: has_changed,
                ..RunReport::default()
            })
        })
    })
}

/// Its publication goes behind what is due by then, whose changes are part of it.
#[tokio::test(start_paused = true)]
async fn a_publication_that_waited_for_rtk_has_what_came_in_the_meantime() {
    use SourceId::{ClaudeSessions, CodexSessions, RtkSavings};
    let seconds = Duration::from_secs;
    let (reports, order) = (reports([]), Arc::default());
    let sources = vec![
        noted(RtkSavings, 3, false, &order),
        noted(ClaudeSessions, 2, true, &order),
        noted(CodexSessions, 1, true, &order),
    ];
    let scheduled = publishing(&reports, sources).await;
    pass(seconds(30)).await;
    let published = reports.count();
    order.lock().unwrap().clear();
    tokio::join!(
        scheduled.ask(Demand::Run(ClaudeSessions)),
        async {
            pass(seconds(1)).await;
            scheduled.ask(Demand::Publish).await;
        },
        async {
            // RTK is asked about the Sessions of Claude Code then.
            pass(seconds(3)).await;
            assert!(!scheduled.publication().queued);
            scheduled.ask(Demand::Run(CodexSessions)).await;
        }
    );
    assert_eq!(
        *order.lock().unwrap(),
        [ClaudeSessions, RtkSavings, CodexSessions, RtkSavings]
    );
    assert_eq!(reports.count(), published + 1);
    assert!(!scheduled.publication().pending_demand);
}

/// It is asked for another reason then, and what it answers has the Sessions too.
#[tokio::test(start_paused = true)]
async fn sessions_that_change_while_rtk_is_queued_wait_for_it_too() {
    use SourceId::{CodexSessions, RtkSavings};
    let seconds = Duration::from_secs;
    let (reports, order) = (reports([]), Arc::default());
    let rtk = noted(RtkSavings, 3, false, &order);
    let sources = vec![Arc::clone(&rtk), noted(CodexSessions, 2, true, &order)];
    let scheduled = publishing(&reports, sources).await;
    pass(seconds(30)).await;
    let (asked, published) = (rtk.started(), reports.count());
    tokio::join!(
        scheduled.ask(Demand::Run(CodexSessions)),
        async {
            pass(MOMENT).await;
            scheduled.ask(Demand::Publish).await;
        },
        async {
            pass(2 * MOMENT).await;
            scheduled.ask(Demand::Run(RtkSavings)).await;
        },
        async {
            pass(seconds(4)).await;
            assert_eq!((rtk.started(), reports.count()), (asked + 1, published));
        }
    );
    assert_eq!((rtk.started(), reports.count()), (asked + 1, published + 1));
}

/// The last publication of an engine has the savings too, though nobody waits for RTK.
#[tokio::test(start_paused = true)]
async fn an_engine_that_ends_asks_rtk_about_the_sessions_that_changed() {
    let seconds = Duration::from_secs;
    let (reports, order) = (reports([]), Arc::default());
    let rtk = noted(SourceId::RtkSavings, 3, false, &order);
    // RTK has no job when the Sessions change.
    let sources = vec![Arc::clone(&rtk), noted(SourceId::CodexSessions, 2, true, &order)];
    let scheduled = publishing(&reports, sources).await;
    pass(seconds(3) + MOMENT).await;
    assert_eq!((rtk.started(), reports.count()), (1, 0));
    let (_, ()) = tokio::join!(scheduled.ask(Demand::Publish), async {
        pass(MOMENT).await;
        scheduled.closing.cancel();
        // The Sessions have ended, and RTK has not.
        pass(seconds(4)).await;
        assert_eq!((rtk.started(), reports.count()), (2, 0));
    });
    assert_eq!((rtk.started(), reports.count()), (2, 1));
}

/// An engine that ends asks nobody who was only due.
#[tokio::test(start_paused = true)]
async fn a_publication_that_waited_for_rtk_is_made_when_an_engine_ends_without_it() {
    let seconds = Duration::from_secs;
    let (reports, order) = (reports([]), Arc::default());
    let rtk = noted(SourceId::RtkSavings, 3, false, &order);
    let sources = vec![Arc::clone(&rtk), noted(SourceId::CodexSessions, 5, true, &order)];
    let scheduled = publishing(&reports, sources).await;
    // Each is due as long after its last run: RTK ended the second one after eleven seconds, and Codex its first after
    // eight. So it is running when RTK is queued.
    pass(SourceId::CodexSessions.definition().cadence + seconds(9)).await;
    let (asked, published) = (rtk.started(), reports.count());
    let publishing = tokio::time::timeout(seconds(20), scheduled.ask(Demand::Publish));
    let (is_published, ()) = tokio::join!(publishing, async {
        pass(seconds(3)).await;
        assert_eq!(scheduled.entry(SourceId::RtkSavings).lifecycle, Lifecycle::Queued);
        scheduled.closing.cancel();
    });
    assert!(is_published.is_ok(), "nobody made it");
    assert_eq!((rtk.started(), reports.count()), (asked, published + 1));
}

/// The publication does not wait for a source behind RTK either.
#[tokio::test(start_paused = true)]
async fn a_publication_does_not_wait_for_rtk_that_was_disabled_in_the_queue() {
    use SourceId::{ClaudeSessions, CodexSessions, OpencodeSessions, RtkSavings};
    let seconds = Duration::from_secs;
    let (reports, order) = (reports([]), Arc::default());
    let sources = vec![
        noted(RtkSavings, 1, false, &order),
        noted(CodexSessions, 1, true, &order),
        noted(ClaudeSessions, 5, false, &order),
        noted(OpencodeSessions, 5, false, &order),
    ];
    let scheduled = publishing(&reports, sources).await;
    pass(seconds(60)).await;
    let (published, began) = (reports.count(), Instant::now());
    let ask_after = async |moments: u32, demand| {
        pass(MOMENT * moments).await;
        scheduled.ask(demand).await;
    };
    tokio::join!(
        ask_after(0, Demand::Run(CodexSessions)),
        ask_after(1, Demand::Run(ClaudeSessions)),
        ask_after(2, Demand::Publish),
        async {
            // Codex has ended, so RTK is queued behind the publication, and OpenCode behind RTK.
            pass(seconds(2)).await;
            tokio::join!(ask_after(0, Demand::Run(OpencodeSessions)), async {
                ask_after(1, Demand::SetEnabled(RtkSavings, false)).await;
                // Those of Codex and of Claude Code took six seconds, and OpenCode has only begun.
                assert_eq!(reports.count(), published + 1);
                assert!(began.elapsed() < seconds(7), "{:?}", began.elapsed());
            });
        },
    );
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

/// Sessions that change at each run, and an RTK that takes longer than they stay as they are.
#[tokio::test(start_paused = true)]
async fn sessions_that_never_rest_are_published_all_the_same() {
    use SourceId::{ClaudeSessions, RtkSavings};
    let cadence = ClaudeSessions.definition().cadence;
    let (reports, order) = (reports([]), Arc::default());
    let rtk = noted(RtkSavings, 61, false, &order);
    let sources = vec![Arc::clone(&rtk), noted(ClaudeSessions, 0, true, &order)];
    let scheduled = publishing(&reports, sources).await;
    pass(100 * cadence).await;
    // The report has two runs of the Sessions each time, as with the TypeScript engine.
    let (asked, published) = (rtk.started(), reports.count());
    assert!(
        published.abs_diff(asked / 2) <= 2,
        "{published} reports, RTK asked {asked} times"
    );

    // Somebody asks while RTK runs, once the Sessions are due behind it.
    pass(Duration::from_secs(1)).await;
    let asking = tokio::time::timeout(4 * cadence, scheduled.ask(Demand::Publish));
    assert!(asking.await.is_ok(), "nobody is answered");
}

/// Somebody asked for every source and is gone. Then Sessions changed, and RTK is still to be asked about them.
#[tokio::test(start_paused = true)]
async fn an_engine_that_ends_asks_rtk_though_whoever_wanted_it_is_gone() {
    use SourceId::{ClaudeSessions, CodexSessions, RtkSavings};
    let seconds = Duration::from_secs;
    let (reports, order) = (reports([]), Arc::default());
    let rtk = noted(RtkSavings, 3, false, &order);
    let sources = vec![
        noted(ClaudeSessions, 2, true, &order),
        noted(CodexSessions, 2, false, &order),
        Arc::clone(&rtk),
    ];
    let scheduled = publishing(&reports, sources).await;
    pass(seconds(30)).await;
    let (asked, published) = (rtk.started(), reports.count());
    let of_all = scheduled.schedule.demand(Demand::RunAllEnabled).await.unwrap();
    // Codex runs then.
    pass(seconds(3)).await;
    drop(of_all);
    let publishing = tokio::time::timeout(seconds(20), scheduled.ask(Demand::Publish));
    let (is_published, ()) = tokio::join!(publishing, async {
        pass(MOMENT).await;
        assert_eq!(scheduled.entry(RtkSavings).lifecycle, Lifecycle::Queued);
        scheduled.closing.cancel();
    });
    assert!(is_published.is_ok(), "nobody made it");
    assert_eq!((rtk.started(), reports.count()), (asked + 1, published + 1));
}

/// RTK goes first, and the report has it. The look at the checkouts that the same run woke holds nothing back. An engine
/// that ends begins both, for they were queued before.
#[tokio::test(start_paused = true)]
async fn rtk_is_asked_before_the_checkouts_that_the_same_run_woke() {
    use SourceId::{CheckoutsStatus, ClaudeSessions, RtkSavings};
    let seconds = Duration::from_secs;
    for is_ending in [false, true] {
        let reports = reports([]);
        let order = Arc::new(std::sync::Mutex::new(Vec::<SourceId>::new()));
        let begun = Arc::clone(&order);
        let finder = Fake::new(ClaudeSessions, Lane::Heavy, move |_| {
            begun.lock().unwrap().push(ClaudeSessions);
            Box::pin(async {
                tokio::time::sleep(Duration::from_secs(2)).await;
                Ok(RunReport {
                    has_changed: true,
                    has_stored: true,
                    wakes: vec![CheckoutsStatus],
                    ..RunReport::default()
                })
            })
        });
        let sources = vec![
            noted(CheckoutsStatus, 5, false, &order),
            noted(RtkSavings, 3, false, &order),
            finder,
        ];
        let scheduled = publishing(&reports, sources).await;
        pass(seconds(30)).await;
        let published = reports.count();
        order.lock().unwrap().clear();
        let ending = async {
            // RTK is being asked.
            pass(seconds(3)).await;
            if is_ending {
                scheduled.closing.cancel();
            }
        };
        let (ended, ()) = tokio::join!(scheduled.ask(Demand::Run(ClaudeSessions)), ending);
        assert_eq!(ended.len(), 1);
        assert_eq!(
            *order.lock().unwrap(),
            [ClaudeSessions, RtkSavings, CheckoutsStatus],
            "the engine ends: {is_ending}"
        );
        assert_eq!(reports.count(), published + 1, "the engine ends: {is_ending}");
    }
}
