//! A migration that is killed. The process dies after a number of steps, with the pages it wrote in the log.

use std::fs;
use std::path::Path;
use std::process::Command;

use ai_usage_platform::clock::Clock;
use ai_usage_store::StoreError;
use rustix::process::{Signal, getpid, kill_process};
use tempfile::TempDir;

use super::*;
use crate::StoreWriter;
use crate::backup::snapshot_before_migration;
use crate::writer::hold;
use ai_usage_store::private_files::identity_of;
use older_stores::{OlderStores, contents_of};

#[path = "../../tests/older_stores/mod.rs"]
mod older_stores;

const STORE: &str = "MIGRATION_TEST_KILLED_STORE";
const STEPS_RUN: &str = "MIGRATION_TEST_STEPS_RUN";

fn die() -> ! {
    kill_process(getpid(), Signal::KILL).unwrap();
    unreachable!("the process was killed")
}

/// Does its work only in the process that [`a_migration_killed_at_any_step_left_the_store_as_it_was`] starts.
#[test]
fn killed_migration() {
    let (Some(store), Ok(steps)) = (std::env::var_os(STORE), std::env::var(STEPS_RUN)) else {
        return;
    };
    let now = "2026-12-05T10:00:00Z".parse().unwrap();
    let mut connection = Connection::open(Path::new(&store)).unwrap();
    // So little memory that the pages reach the log before the commit.
    connection
        .execute_batch("PRAGMA journal_mode = WAL; PRAGMA cache_size = 1")
        .unwrap();
    if steps == "all, and the copy" {
        let store = Path::new(&store);
        let held = identity_of(store).unwrap();
        migrate(&mut connection, now, |changed_by| {
            snapshot_before_migration(store, held, changed_by, now)?;
            die()
        })
        .unwrap();
    }
    let transaction = connection
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .unwrap();
    let lacking = Lacking::of(&transaction).unwrap();
    run(&transaction, &STEPS[..steps.parse().unwrap()], &lacking, now).unwrap();
    die()
}

#[test]
fn a_migration_killed_at_any_step_left_the_store_as_it_was() {
    let stores = OlderStores::load();
    for commit in ["c60a6dd8", "4088634a"] {
        let case = stores.released(commit);
        let counts = (0..=STEPS.len()).map(|steps| steps.to_string());
        for steps in counts.chain(["all, and the copy".to_owned()]) {
            let root = TempDir::new().unwrap();
            let store = root.path().join("store/usage-store.sqlite");
            let before = stores.build(case, &store);
            let status = Command::new(std::env::current_exe().unwrap())
                .args(["--exact", "migration::tests::killed_migration"])
                .env(STORE, &store)
                .env(STEPS_RUN, &steps)
                .output()
                .unwrap()
                .status;
            assert_eq!(
                std::os::unix::process::ExitStatusExt::signal(&status),
                Some(Signal::KILL.as_raw()),
                "{commit} after {steps} steps"
            );
            assert_eq!(contents_of(&store), before, "{commit} after {steps} steps");
            // The next start does all of it.
            let clock = Clock::frozen(stores.now.parse().unwrap());
            drop(StoreWriter::open(&store, &clock).unwrap());
            assert_eq!(
                contents_of(&store),
                stores.migrated(case, &before),
                "{commit} after {steps} steps"
            );
        }
    }
}

/// The writer goes on with the files it opened, and the copy is made of those at the path: they must be the same ones.
#[test]
fn a_store_that_was_replaced_since_it_was_opened_is_not_migrated() {
    let stores = OlderStores::load();
    let now = stores.now.parse().unwrap();
    let replace = |root: &Path| {
        fs::rename(root.join("store"), root.join("opened")).unwrap();
        fs::rename(root.join("other"), root.join("store")).unwrap();
    };
    for (is_after_the_copy, copies) in [(false, 0), (true, 1)] {
        let root = TempDir::new().unwrap();
        let [store, other] = ["store", "other"].map(|name| root.path().join(name).join("usage-store.sqlite"));
        let before = stores.build(stores.released("4088634a"), &store);
        let other_before = stores.build(stores.released("c60a6dd8"), &other);
        let (mut connection, held) = hold(&store).unwrap();
        let failure = migrate(&mut connection, now, |changed_by| {
            if is_after_the_copy {
                snapshot_before_migration(&store, held, changed_by, now)?;
            }
            replace(root.path());
            snapshot_before_migration(&store, held, changed_by, now)
        })
        .unwrap_err();
        drop(connection);

        assert_eq!(
            StoreError::writing("open", Path::new("store"), failure).to_string(),
            "open store: The pre-migration snapshot failed: usage-store identity changed while it was opened"
        );
        let opened = root.path().join("opened");
        assert_eq!(contents_of(&opened.join("usage-store.sqlite")), before);
        assert_eq!(contents_of(&store), other_before);
        assert!(!store.with_file_name("backups").exists(), "a copy of the other store");
        let copied = fs::read_dir(opened.join("backups/pre-migration")).map_or(0, |entries| {
            entries
                .filter(|entry| {
                    entry
                        .as_ref()
                        .unwrap()
                        .path()
                        .extension()
                        .is_some_and(|kind| kind == "sqlite")
                })
                .count()
        });
        assert_eq!(copied, copies);
    }
}
