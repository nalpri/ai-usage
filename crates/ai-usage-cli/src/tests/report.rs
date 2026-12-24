//! The answers of the reference to `report --stored`. See `tests/golden/make-report.js`.

use std::collections::BTreeMap;

use ai_usage_store::served::ServedRevision;
use ai_usage_store::{StoreErrorReason, StoreSnapshot};
use jiff::Timestamp;
use serde::Deserialize;

use super::content::Content;
use super::published::{Answer, assert_same_answers, make};
use super::{homes_of, private_place};

#[derive(Deserialize)]
struct Golden {
    answers: Vec<Answer>,
    now: Timestamp,
    /// `None` where no store was ever made.
    stores: BTreeMap<String, Option<Content>>,
}

fn golden() -> Golden {
    serde_json::from_str(include_str!("../../tests/golden/report.json")).unwrap()
}

/// It may take long to open a store, and a revision that expired meanwhile is not there any more.
#[test]
fn the_clock_is_read_once_the_revision_was_found() {
    let golden = golden();
    let place = private_place();
    let database = place.path().join("store/usage-store.sqlite");
    let content = golden.stores["no current revision"].as_ref().unwrap();
    make(&database, content, golden.now);
    let snapshot = StoreSnapshot::open(&database).unwrap();
    let read = |revision: &str, now: i64| {
        let mut is_read = false;
        let clock = || {
            is_read = true;
            now
        };
        let found = ServedRevision::read_when(&snapshot, Some(revision), clock, |_| Ok(()));
        (found.map_err(|error| error.reason()), is_read)
    };
    let expires_at = golden.now.as_millisecond() + 300_000;
    assert_eq!(read("revision-1", expires_at - 1), (Ok(()), true));
    let expired = Err(StoreErrorReason::RevisionExpired);
    assert_eq!(read("revision-1", expires_at), (expired, true));
    let unknown = Err(StoreErrorReason::RevisionUnavailable);
    assert_eq!(read("revision-2", expires_at), (unknown, false));
}

#[test]
fn stored_reports_are_shown_as_the_reference_shows_them() {
    let golden = golden();
    let place = private_place();
    let homes = homes_of(place.path(), golden.stores, |database, content: Content| {
        make(database, &content, golden.now);
    });
    assert_same_answers(&golden.answers, &homes, golden.now);
}
