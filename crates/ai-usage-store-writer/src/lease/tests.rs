//! The lease as one process sees it, with peers that act at the moments the lock is most exposed.

use std::cell::Cell;
use std::fs;
use std::os::unix::fs::{MetadataExt as _, OpenOptionsExt as _, PermissionsExt as _, symlink};

use jiff::Timestamp;
use tempfile::TempDir;

use super::files::claim_path;
use super::*;

/// No process has this id: hosts stop well below it.
const DEAD: u64 = 2_147_483_647;
/// When the starts of these tests begin.
const NOW: i64 = 5;
const EARLIER: i64 = 1;
const LATER: i64 = 9;

struct Fixture {
    directory: TempDir,
}

impl Fixture {
    fn new() -> Self {
        Self {
            directory: TempDir::new().unwrap(),
        }
    }

    fn path(&self, name: &str) -> PathBuf {
        self.directory.path().canonicalize().unwrap().join(name)
    }

    fn database(&self) -> PathBuf {
        self.path("store/usage-store.sqlite")
    }

    fn lock(&self) -> PathBuf {
        self.path("store/usage-store.sqlite.engine.lock")
    }

    fn state(&self) -> PathBuf {
        self.path("engine")
    }

    fn acquire(&self) -> Result<WriterLease, LeaseError> {
        self.acquire_with(&|_, _| {})
    }

    fn acquire_with(&self, steps: Steps<'_>) -> Result<WriterLease, LeaseError> {
        acquire_at(&self.database(), &self.state(), steps)
    }

    fn target(&self) -> Target {
        Target::inspect(&self.database()).unwrap().unwrap()
    }

    fn record(&self, owner: Owner) -> LockRecord {
        LockRecord {
            created_at: "2026-07-15T10:00:00.000Z".to_owned(),
            database: self.database().to_str().unwrap().to_owned(),
            host: host_name(),
            instance_id: "engine-old".to_owned(),
            lease_id: "lease-old".to_owned(),
            owner,
            state_directory: self.state().to_str().unwrap().to_owned(),
        }
    }

    /// Leaves the lock of an engine, as if it had been killed.
    fn leave_lock(&self, owner: Owner) {
        create_private_directory(&self.path("store"));
        create_private_directory(&self.state());
        write_private(&self.lock(), &self.record(owner).line());
    }

    fn leave_dead_lock(&self) {
        self.leave_lock(dead_owner());
    }

    /// Gives the lock the name of a claim. One that this process made at another moment sorts by that moment.
    fn claim(&self, owner: Owner, created_at_ms: i64) -> PathBuf {
        let signature = Signature { owner, created_at_ms };
        let path = claim_path(&self.target(), &signature);
        fs::hard_link(self.lock(), &path).unwrap();
        path
    }

    fn leave_rendezvous(&self, instance_id: &str, protocol_version: u32) -> PathBuf {
        let path = self.state().join(RENDEZVOUS_FILE);
        write_private(
            &path,
            &format!(
                "{{\"instanceId\":\"{instance_id}\",\"port\":4310,\"protocolVersion\":{protocol_version},\"targetId\":\
                 \"{}\",\"token\":\"{}\"}}",
                "a".repeat(64),
                "t".repeat(43)
            ),
        );
        path
    }

    /// What the directory of the store holds.
    fn names(&self) -> Vec<String> {
        let mut names: Vec<String> = fs::read_dir(self.path("store"))
            .unwrap()
            .map(|entry| entry.unwrap().file_name().into_string().unwrap())
            .collect();
        names.sort();
        names
    }

    fn assert_only_the_lock_is_left(&self) {
        assert_eq!(self.names(), ["usage-store.sqlite.engine.lock"]);
    }

    fn holder(&self) -> String {
        let record = LockRecord::parse(&fs::read(self.lock()).unwrap()).unwrap();
        record.instance_id
    }
}

fn acquire_at(database: &Path, state_directory: &Path, steps: Steps<'_>) -> Result<WriterLease, LeaseError> {
    let request = LeaseRequest {
        database,
        instance_id: "engine-new",
        state_directory,
    };
    let clock = Clock::frozen(Timestamp::from_millisecond(NOW).unwrap());
    WriterLease::acquire_with(request, &clock, steps)
}

fn dead_owner() -> Owner {
    Owner { pid: DEAD, start: None }
}

fn create_private_directory(path: &Path) {
    fs::create_dir_all(path).unwrap();
    fs::set_permissions(path, fs::Permissions::from_mode(0o700)).unwrap();
}

fn write_private(path: &Path, text: &str) {
    fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(path)
        .unwrap()
        .write_all(text.as_bytes())
        .unwrap();
}

fn is_contended<T>(result: &Result<T, LeaseError>) -> bool {
    matches!(result, Err(LeaseError::Contended(_)))
}

/// Calls `act` the first time a start reaches a step.
fn once<'a>(expected: Step, act: impl Fn(&Path) + 'a) -> impl Fn(Step, &Path) + 'a {
    let is_done = Cell::new(false);
    move |step, path| {
        if step == expected && !is_done.replace(true) {
            act(path);
        }
    }
}

#[test]
fn a_second_engine_is_refused_until_the_first_gives_the_lease_back() {
    let fixture = Fixture::new();
    let lease = fixture.acquire().unwrap();
    let lock = fixture.lock();
    assert_eq!(fs::metadata(&lock).unwrap().mode() & 0o777, 0o600);
    fixture.assert_only_the_lock_is_left();
    assert_eq!(
        fixture.acquire().unwrap_err().to_string(),
        format!(
            "Usage engine lock {} is owned by live PID {}.",
            lock.display(),
            std::process::id()
        )
    );
    fixture.assert_only_the_lock_is_left();
    lease.release().unwrap();
    assert!(fixture.names().is_empty());
    drop(fixture.acquire().unwrap());
    assert!(fixture.names().is_empty());
}

#[test]
fn every_way_to_one_database_leads_to_one_lease() {
    let fixture = Fixture::new();
    let lease = fixture.acquire().unwrap();
    symlink(fixture.path("store"), fixture.path("alias")).unwrap();
    for database in ["alias/usage-store.sqlite", "store/../store/./usage-store.sqlite"] {
        let database = fixture.path(database);
        let request = LeaseRequest {
            database: &database,
            instance_id: "engine-elsewhere",
            state_directory: &fixture.path("another-state"),
        };
        assert!(is_contended(&WriterLease::acquire(
            request,
            &Clock::frozen(Timestamp::UNIX_EPOCH)
        )));
        assert_eq!(inspect_lease(&database).unwrap().lock, fixture.lock());
    }
    assert_eq!(lease.database(), fixture.database());
}

#[test]
fn a_store_that_others_may_enter_is_refused_as_it_is() {
    let fixture = Fixture::new();
    fs::create_dir(fixture.path("store")).unwrap();
    fs::set_permissions(fixture.path("store"), fs::Permissions::from_mode(0o755)).unwrap();
    assert!(fixture.acquire().is_err());
    assert_eq!(fs::metadata(fixture.path("store")).unwrap().mode() & 0o777, 0o755);
    assert!(fixture.names().is_empty());
}

#[test]
fn a_database_that_is_a_link_or_has_two_names_is_refused() {
    for link in [
        |from: &Path, to: &Path| symlink(from, to).unwrap(),
        |from: &Path, to: &Path| fs::hard_link(from, to).unwrap(),
    ] {
        let fixture = Fixture::new();
        create_private_directory(&fixture.path("store"));
        write_private(&fixture.path("elsewhere"), "");
        link(&fixture.path("elsewhere"), &fixture.database());
        assert!(
            fixture
                .acquire()
                .unwrap_err()
                .to_string()
                .contains("database path is unsafe")
        );
    }
}

#[test]
fn the_lease_of_a_dead_engine_is_recovered() {
    let reused = Owner {
        pid: u64::from(std::process::id()),
        start: Some("1".to_owned()),
    };
    for owner in [dead_owner(), reused] {
        let fixture = Fixture::new();
        fixture.leave_lock(owner);
        let lease = fixture.acquire().unwrap();
        assert_eq!(fixture.holder(), "engine-new");
        assert_eq!(fs::metadata(fixture.lock()).unwrap().nlink(), 1);
        fixture.assert_only_the_lock_is_left();
        lease.release().unwrap();
    }
}

#[test]
fn an_engine_that_cannot_be_proven_dead_keeps_its_lease() {
    let fixture = Fixture::new();
    fixture.leave_lock(Owner {
        pid: u64::from(std::process::id()),
        start: None,
    });
    assert!(is_contended(&fixture.acquire()));
    assert_eq!(fixture.holder(), "engine-old");
}

#[test]
fn one_start_of_many_recovers_a_dead_lease() {
    for _ in 0..20 {
        let fixture = Fixture::new();
        fixture.leave_dead_lock();
        let results: Vec<Result<WriterLease, LeaseError>> = std::thread::scope(|scope| {
            let starts: Vec<_> = (0..6).map(|_| scope.spawn(|| fixture.acquire())).collect();
            starts.into_iter().map(|start| start.join().unwrap()).collect()
        });
        let winners = results.iter().filter(|result| result.is_ok()).count();
        let contended = results.iter().filter(|result| is_contended(result)).count();
        assert_eq!((winners, contended), (1, 5), "{results:?}");
        fixture.assert_only_the_lock_is_left();
    }
}

#[test]
fn a_peer_that_wins_while_this_start_looks_is_not_disturbed() {
    for step in [Step::Listed, Step::Opened, Step::Surveyed] {
        let fixture = Fixture::new();
        fixture.leave_dead_lock();
        let claim = fixture.claim(dead_owner(), EARLIER);
        // The end of a recovery that had begun before this start did.
        let result = fixture.acquire_with(&once(step, |_| {
            fs::remove_file(&claim).unwrap();
            fs::remove_file(fixture.lock()).unwrap();
            write_private(&fixture.lock(), &fixture.record(Owner::current()).line());
        }));
        assert!(is_contended(&result), "{step:?}: {result:?}");
        assert_eq!(fixture.holder(), "engine-old");
        fixture.assert_only_the_lock_is_left();
    }
}

#[test]
fn the_claim_whose_name_sorts_first_wins() {
    for step in [Step::Created, Step::Elected] {
        let fixture = Fixture::new();
        fixture.leave_dead_lock();
        let peer = Cell::new(None);
        let result = fixture.acquire_with(&once(step, |_| {
            peer.set(Some(fixture.claim(Owner::current(), EARLIER)));
        }));
        assert!(is_contended(&result), "{step:?}: {result:?}");
        assert!(peer.take().unwrap().exists());
        assert_eq!(fixture.names().len(), 2, "{:?}", fixture.names());
        assert_eq!(fixture.holder(), "engine-old");
    }
}

#[test]
fn a_claim_that_sorts_later_gives_way() {
    let fixture = Fixture::new();
    fixture.leave_dead_lock();
    let peer = Cell::new(None);
    let result = fixture.acquire_with(&|step, _| {
        if step == Step::Created {
            peer.set(Some(fixture.claim(Owner::current(), LATER)));
        } else if step == Step::Opened
            && let Some(path) = peer.take()
        {
            // By then the peer has listed the claims too, and seen that it lost.
            fs::remove_file(path).unwrap();
        }
    });
    result.unwrap().release().unwrap();
    assert!(fixture.names().is_empty());
}

#[test]
fn a_name_of_the_dead_lock_that_no_claim_explains_stops_the_recovery() {
    let fixture = Fixture::new();
    fixture.leave_dead_lock();
    let extra = fixture.path("store/kept");
    let result = fixture.acquire_with(&once(Step::Created, |_| fs::hard_link(fixture.lock(), &extra).unwrap()));
    assert!(matches!(result, Err(LeaseError::Refused { .. })), "{result:?}");
    assert_eq!(fixture.names(), ["kept", "usage-store.sqlite.engine.lock"]);
    assert_eq!(fixture.holder(), "engine-old");
}

#[test]
fn a_start_waits_for_the_others_before_it_takes_the_lock_away() {
    let fixture = Fixture::new();
    fixture.leave_dead_lock();
    let intent = |owner: Owner| {
        let signature = Signature {
            owner,
            created_at_ms: 0,
        };
        Intent::create(&fixture.target(), &signature).unwrap().path
    };
    intent(dead_owner());
    let live = Cell::new(None);
    let result = fixture.acquire_with(&once(Step::Elected, |_| live.set(Some(intent(Owner::current())))));
    assert!(is_contended(&result), "{result:?}");
    assert_eq!(fixture.holder(), "engine-old");
    fs::remove_file(live.take().unwrap()).unwrap();
    fixture.assert_only_the_lock_is_left();
}

#[test]
fn what_a_dead_start_left_of_its_recovery_is_taken_over() {
    for is_lock_gone in [false, true] {
        let fixture = Fixture::new();
        fixture.leave_dead_lock();
        let claim = fixture.claim(dead_owner(), EARLIER);
        if is_lock_gone {
            fs::remove_file(fixture.lock()).unwrap();
        }
        let peer = inspect_lease(&fixture.database()).unwrap();
        assert!(matches!(peer.state, LeaseState::Unsafe(_)));
        fixture.acquire().unwrap().release().unwrap();
        assert!(!claim.exists());
        assert!(fixture.names().is_empty());
    }
}

#[test]
fn the_recovery_of_a_live_peer_is_left_alone() {
    let fixture = Fixture::new();
    fixture.leave_dead_lock();
    let claim = fixture.claim(Owner::current(), EARLIER);
    let error = fixture.acquire().unwrap_err();
    assert_eq!(
        error.to_string(),
        format!(
            "Usage engine lock recovery is owned by live PID {}: {}",
            std::process::id(),
            fixture.lock().display()
        )
    );
    assert!(claim.exists());
    // It took the lock away, and has just published its own.
    fs::remove_file(fixture.lock()).unwrap();
    write_private(&fixture.lock(), &fixture.record(Owner::current()).line());
    assert!(is_contended(&fixture.acquire()));
    assert!(claim.exists());
}

#[test]
fn a_failure_after_the_dead_lock_was_taken_away_puts_it_back() {
    for step in [Step::Unlinked, Step::Published] {
        let fixture = Fixture::new();
        fixture.leave_dead_lock();
        let inode = fs::metadata(fixture.lock()).unwrap().ino();
        let result = fixture.acquire_with(&once(step, |_| {
            if step == Step::Unlinked {
                fixture.leave_rendezvous("engine-other", 5);
            } else {
                fs::set_permissions(fixture.lock(), fs::Permissions::from_mode(0o644)).unwrap();
            }
        }));
        assert!(
            matches!(result, Err(LeaseError::Refused { .. })),
            "{step:?}: {result:?}"
        );
        assert_eq!(fs::metadata(fixture.lock()).unwrap().ino(), inode);
        fixture.assert_only_the_lock_is_left();
    }
}

#[test]
fn a_lock_that_is_not_proven_withdrawn_keeps_the_claim_of_the_dead_one() {
    let fixture = Fixture::new();
    fixture.leave_dead_lock();
    let result = fixture.acquire_with(&once(Step::Published, |lock| {
        fs::remove_file(lock).unwrap();
        write_private(lock, "somebody else's");
    }));
    assert!(matches!(result, Err(LeaseError::NotUndone { .. })), "{result:?}");
    assert_eq!(fs::read_to_string(fixture.lock()).unwrap(), "somebody else's");
    assert_eq!(
        fixture.names().iter().filter(|name| name.ends_with(".claim")).count(),
        1
    );
}

#[test]
fn the_address_of_a_dead_engine_goes_with_its_lease() {
    for protocol_version in [5, 3] {
        let fixture = Fixture::new();
        fixture.leave_dead_lock();
        let rendezvous = fixture.leave_rendezvous("engine-old", protocol_version);
        fixture.acquire().unwrap().release().unwrap();
        assert!(!rendezvous.exists());
    }

    let fixture = Fixture::new();
    fixture.leave_dead_lock();
    let rendezvous = fixture.leave_rendezvous("engine-old", 5);
    let temporary = fixture
        .state()
        .join(format!(".rendezvous-{DEAD}-0f0e0d0c-0b0a-4908-8706-050403020100.tmp"));
    fs::hard_link(&rendezvous, &temporary).unwrap();
    fixture.acquire().unwrap().release().unwrap();
    assert!(!rendezvous.exists() && !temporary.exists());
}

#[test]
fn an_address_that_is_not_proven_to_be_of_the_dead_engine_stays() {
    let spoil: [fn(&Fixture); 5] = [
        |fixture| drop(fixture.leave_rendezvous("engine-other", 5)),
        |fixture| drop(fixture.leave_rendezvous("engine-old", 0)),
        |fixture| write_private(&fixture.state().join(RENDEZVOUS_FILE), "{}"),
        |fixture| {
            let rendezvous = fixture.leave_rendezvous("engine-old", 5);
            fs::set_permissions(rendezvous, fs::Permissions::from_mode(0o644)).unwrap();
        },
        |fixture| {
            let rendezvous = fixture.leave_rendezvous("engine-old", 5);
            fs::hard_link(rendezvous, fixture.state().join("copy")).unwrap();
        },
    ];
    for spoil in spoil {
        let fixture = Fixture::new();
        fixture.leave_dead_lock();
        spoil(&fixture);
        assert!(matches!(fixture.acquire(), Err(LeaseError::Refused { .. })));
        assert!(fixture.state().join(RENDEZVOUS_FILE).exists());
        assert_eq!(fixture.holder(), "engine-old");
        fixture.assert_only_the_lock_is_left();
    }
}

#[test]
fn an_address_without_a_lock_stops_a_start() {
    let fixture = Fixture::new();
    create_private_directory(&fixture.state());
    let rendezvous = fixture.leave_rendezvous("engine-old", 5);
    let error = fixture.acquire().unwrap_err();
    assert_eq!(
        error.to_string(),
        format!(
            "Usage engine orphan rendezvous was preserved: {}",
            fixture.state().display()
        )
    );
    assert!(rendezvous.exists());
    assert!(fixture.names().is_empty());
}

#[test]
fn a_publication_that_was_interrupted_is_finished() {
    let temporary = format!("store/{LOCK_TEMPORARY}{DEAD}-0f0e0d0c-0b0a-4908-8706-050403020100.tmp");
    let fixture = Fixture::new();
    fixture.leave_dead_lock();
    fs::hard_link(fixture.lock(), fixture.path(&temporary)).unwrap();
    fixture.acquire().unwrap().release().unwrap();
    assert!(fixture.names().is_empty());

    // One that is not finished in time may belong to anyone.
    let fixture = Fixture::new();
    fixture.leave_dead_lock();
    fs::hard_link(fixture.lock(), fixture.path("store/copy")).unwrap();
    let error = fixture.acquire().unwrap_err();
    assert!(error.to_string().contains("owner-only and singly linked"), "{error}");
    assert_eq!(fixture.names(), ["copy", "usage-store.sqlite.engine.lock"]);
}

const LOCK_TEMPORARY: &str = super::files::LOCK_TEMPORARY_PREFIX;

#[test]
fn the_unpublished_lock_of_a_dead_start_is_removed() {
    let name = |pid: u64| format!("{LOCK_TEMPORARY}{pid}-0f0e0d0c-0b0a-4908-8706-050403020100.tmp");
    let fixture = Fixture::new();
    create_private_directory(&fixture.path("store"));
    let live = name(u64::from(std::process::id()));
    write_private(&fixture.path("store").join(name(DEAD)), "{");
    write_private(&fixture.path("store").join(&live), "{");
    fixture.acquire().unwrap().release().unwrap();
    assert_eq!(fixture.names(), [live]);

    symlink("nowhere", fixture.path("store").join(name(DEAD))).unwrap();
    let error = fixture.acquire().unwrap_err();
    assert!(error.to_string().contains("was suspicious and preserved"), "{error}");
}

#[test]
fn a_lock_that_no_engine_would_write_is_refused_and_kept() {
    type Spoil = Box<dyn Fn(&Fixture)>;
    let replaced = |from: &'static str, to: &'static str| -> Spoil {
        Box::new(move |fixture: &Fixture| {
            let text = fs::read_to_string(fixture.lock()).unwrap();
            fs::write(fixture.lock(), text.replace(from, to)).unwrap();
        })
    };
    let cases: Vec<(Spoil, &str)> = vec![
        (replaced("\"version\":1", "\"version\":2"), "has invalid metadata"),
        (replaced("\n", ""), ""),
        (
            replaced("\"hostname\":\"", "\"hostname\":\"other-"),
            "ownership could not be validated",
        ),
        (
            replaced("usage-store.sqlite", "another.sqlite"),
            "ownership could not be validated",
        ),
        (
            Box::new(|fixture| fs::write(fixture.lock(), "{\"half").unwrap()),
            "has invalid metadata",
        ),
        (
            Box::new(|fixture| fs::write(fixture.lock(), vec![b' '; 4097]).unwrap()),
            "bounded regular file",
        ),
        (
            Box::new(|fixture| fs::set_permissions(fixture.lock(), fs::Permissions::from_mode(0o640)).unwrap()),
            "owner-only and singly linked",
        ),
        (
            Box::new(|fixture| {
                fs::rename(fixture.lock(), fixture.path("moved")).unwrap();
                symlink(fixture.path("moved"), fixture.lock()).unwrap();
            }),
            "must not be a symlink",
        ),
        (
            Box::new(|fixture| {
                fs::remove_file(fixture.lock()).unwrap();
                fs::create_dir(fixture.lock()).unwrap();
            }),
            "Usage engine lock must be",
        ),
    ];
    for (spoil, expected) in cases {
        let fixture = Fixture::new();
        fixture.leave_dead_lock();
        spoil(&fixture);
        let result = fixture.acquire();
        if expected.is_empty() {
            // Whole without its line end: the record is what counts.
            result.unwrap().release().unwrap();
            continue;
        }
        let error = result.unwrap_err().to_string();
        assert!(error.contains(expected), "{error}");
        fixture.assert_only_the_lock_is_left();
        let inspection = inspect_lease(&fixture.database()).unwrap();
        assert!(matches!(inspection.state, LeaseState::Unsafe(reason) if reason.contains(expected)));
    }
}

#[test]
fn a_lease_gives_back_its_own_lock_only() {
    let fixture = Fixture::new();
    let lease = fixture.acquire().unwrap();
    fs::remove_file(fixture.lock()).unwrap();
    write_private(&fixture.lock(), "somebody else's");
    assert_eq!(
        lease.release().unwrap_err().to_string(),
        format!("Usage engine lock changed before release: {}", fixture.lock().display())
    );
    assert_eq!(fs::read_to_string(fixture.lock()).unwrap(), "somebody else's");
}

#[test]
fn a_lease_is_inspected_without_a_change() {
    let state = |fixture: &Fixture| inspect_lease(&fixture.database()).unwrap().state;
    let fixture = Fixture::new();
    assert_eq!(state(&fixture), LeaseState::Free);
    assert!(!fixture.path("store").exists());

    let lease = fixture.acquire().unwrap();
    assert_eq!(
        state(&fixture),
        LeaseState::Held {
            instance_id: "engine-new".to_owned(),
            pid: u64::from(std::process::id()),
            is_live: true,
        }
    );
    lease.release().unwrap();
    assert_eq!(state(&fixture), LeaseState::Free);

    fixture.leave_dead_lock();
    assert_eq!(
        state(&fixture),
        LeaseState::Held {
            instance_id: "engine-old".to_owned(),
            pid: DEAD,
            is_live: false,
        }
    );
    fixture.assert_only_the_lock_is_left();
}

#[test]
fn a_directory_with_more_than_an_engine_leaves_is_not_searched() {
    let fixture = Fixture::new();
    create_private_directory(&fixture.path("store"));
    for index in 0..4096 {
        fs::write(fixture.path("store").join(index.to_string()), "").unwrap();
    }
    let error = fixture.acquire().unwrap_err();
    assert!(error.to_string().contains("scan was bounded and preserved"), "{error}");
    assert_eq!(fixture.names().len(), 4096);
}

/// Tells this test program to be a start that ends in the middle: for which store, and after how many steps.
const ENDS_EARLY: [&str; 3] = ["LEASE_TEST_DATABASE", "LEASE_TEST_STATE_DIRECTORY", "LEASE_TEST_STEPS"];
const ENDED_EARLY: i32 = 9;

/// Does its work only in the processes that [`a_start_that_ended_at_any_step_keeps_nobody_from_the_store`] starts.
#[test]
#[expect(clippy::exit, reason = "nothing may be cleaned up")]
fn start_that_ends_early() {
    let [Some(database), Some(state_directory), Some(steps)] = ENDS_EARLY.map(std::env::var_os) else {
        return;
    };
    let left: Cell<usize> = Cell::new(steps.to_str().unwrap().parse().unwrap());
    let end = |_: Step, _: &Path| match left.get().checked_sub(1) {
        Some(fewer) => left.set(fewer),
        // As when it is killed.
        None => std::process::exit(ENDED_EARLY),
    };
    let lease = acquire_at(Path::new(&database), Path::new(&state_directory), &end).unwrap();
    lease.release().unwrap();
}

/// Whatever the one before left is taken over or taken away. An engine that refused to start because of it would need
/// somebody who knows which files to delete.
#[test]
fn a_start_that_ended_at_any_step_keeps_nobody_from_the_store() {
    type Leave = fn(&Fixture);
    let found: [(&str, Leave, usize); 5] = [
        ("nothing", |fixture| create_private_directory(&fixture.path("store")), 1),
        ("a dead lock", Fixture::leave_dead_lock, 5),
        (
            "a dead lock that was not quite published",
            |fixture| {
                fixture.leave_dead_lock();
                let temporary = format!("store/{LOCK_TEMPORARY}{DEAD}-0f0e0d0c-0b0a-4908-8706-050403020100.tmp");
                fs::hard_link(fixture.lock(), fixture.path(&temporary)).unwrap();
            },
            6,
        ),
        (
            "a dead lock and a dead claim",
            |fixture| {
                fixture.leave_dead_lock();
                fixture.claim(dead_owner(), EARLIER);
            },
            6,
        ),
        (
            "a dead claim",
            |fixture| {
                fixture.leave_dead_lock();
                fixture.claim(dead_owner(), EARLIER);
                fs::remove_file(fixture.lock()).unwrap();
            },
            5,
        ),
    ];
    for (name, leave, least) in found {
        let mut steps = 0;
        loop {
            let fixture = Fixture::new();
            leave(&fixture);
            if name != "nothing" {
                fixture.leave_rendezvous("engine-old", 5);
            }
            let ended = std::process::Command::new(std::env::current_exe().unwrap())
                .args(["--exact", "lease::tests::start_that_ends_early"])
                .env(ENDS_EARLY[0], fixture.database())
                .env(ENDS_EARLY[1], fixture.state())
                .env(ENDS_EARLY[2], steps.to_string())
                .output()
                .unwrap();
            if ended.status.success() {
                break;
            }
            assert_eq!(ended.status.code(), Some(ENDED_EARLY), "{name} {steps}: {ended:?}");
            let lease = fixture
                .acquire()
                .unwrap_or_else(|error| panic!("{name} {steps}: {error}"));
            assert_eq!(fixture.holder(), "engine-new", "{name} {steps}");
            lease.release().unwrap();
            assert!(fixture.names().is_empty(), "{name} {steps}: {:?}", fixture.names());
            assert!(!fixture.state().join(RENDEZVOUS_FILE).exists(), "{name} {steps}");
            steps += 1;
        }
        assert!(steps >= least, "{name}: {steps}");
    }
}
