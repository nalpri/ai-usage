//! A migration that is killed. The process dies after a number of steps, with the pages it wrote in the log.

use std::path::Path;
use std::process::Command;

use rustix::process::{Signal, getpid, kill_process};
use tempfile::TempDir;

use super::*;
use crate::StoreWriter;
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
        migrate(&mut connection, now, |changed_by| {
            crate::backup::snapshot_before_migration(store, changed_by, now)?;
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
            let clock = ai_usage_platform::clock::Clock::frozen(stores.now.parse().unwrap());
            drop(StoreWriter::open(&store, &clock).unwrap());
            assert_eq!(
                contents_of(&store),
                stores.migrated(case, &before),
                "{commit} after {steps} steps"
            );
        }
    }
}
