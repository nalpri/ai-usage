//! What an operator asks of the store without an engine: whether everything is as it should be, and a copy. Both only read
//! the store and take no lease, so an engine may run meanwhile.

use std::io;
use std::path::Path;

use ai_usage_config::paths::RuntimePaths;
use ai_usage_control::PROTOCOL_VERSION;
use ai_usage_control::bounds::LARGEST_INTEGER;
use ai_usage_control::identity::{InstanceId, TargetId};
use ai_usage_control::rendezvous::{Rendezvous, RendezvousError};
use ai_usage_platform::clock::Clock;
use ai_usage_store::{StoreError, StoreErrorReason, StoreFailure, StoreSnapshot};
use ai_usage_store_writer::{BackupManifest, LeaseState, back_up as copy_store, inspect_lease};
use serde::Serialize;

#[derive(Debug, thiserror::Error)]
pub(crate) enum CheckError {
    #[error(transparent)]
    Lease(#[from] ai_usage_store_writer::LeaseError),
    #[error(transparent)]
    Io(#[from] io::Error),
}

#[derive(Debug, Serialize)]
pub(crate) struct CheckReport {
    lock: Lock,
    ok: bool,
    rendezvous: Way,
    store: StoreState,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(tag = "state", rename_all = "kebab-case", rename_all_fields = "camelCase")]
enum Lock {
    Absent,
    Live { instance_id: String, pid: u64 },
    Stale { instance_id: String, pid: u64 },
    Unsafe,
}

/// Where the rendezvous file leads to.
#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(tag = "state", rename_all = "kebab-case", rename_all_fields = "camelCase")]
enum Way {
    Absent,
    Valid(Engine),
    /// To an engine that does not hold the lease, or that serves another store.
    Mismatched(Engine),
    Unsafe,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
struct Engine {
    instance_id: InstanceId,
    port: u16,
    protocol_version: u64,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(tag = "state", rename_all = "kebab-case", rename_all_fields = "camelCase")]
enum StoreState {
    Compatible {
        machine_fleet_generation: u64,
        usage_store_generation: u64,
    },
    Unavailable {
        reason: &'static str,
    },
}

impl CheckReport {
    pub(crate) fn is_ok(&self) -> bool {
        self.ok
    }
}

/// Looks at the store, its lease and the way to its engine. An engine that runs is not asked.
pub(crate) fn check(paths: &RuntimePaths) -> Result<CheckReport, CheckError> {
    let lock = match inspect_lease(&paths.database)?.state {
        LeaseState::Free => Lock::Absent,
        LeaseState::Held {
            instance_id,
            pid,
            is_live: true,
        } => Lock::Live { instance_id, pid },
        LeaseState::Held {
            instance_id,
            pid,
            is_live: false,
        } => Lock::Stale { instance_id, pid },
        LeaseState::Unsafe(_) => Lock::Unsafe,
    };
    let rendezvous = way_to_the_engine(paths, &lock)?;
    let store = state_of_the_store(&paths.database);
    let is_consistent = matches!(
        (&lock, &rendezvous),
        (Lock::Absent, Way::Absent) | (Lock::Live { .. }, Way::Valid(_))
    );
    Ok(CheckReport {
        ok: is_consistent && matches!(store, StoreState::Compatible { .. }),
        lock,
        rendezvous,
        store,
    })
}

fn way_to_the_engine(paths: &RuntimePaths, lock: &Lock) -> io::Result<Way> {
    let path = &paths.rendezvous;
    match std::fs::symlink_metadata(path) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Way::Absent),
        found => found?,
    };
    let (rendezvous, leads_here) = match Rendezvous::load(path, &TargetId::of(paths)) {
        Ok(rendezvous) => (rendezvous, true),
        // The file is as it should be, or it would have been refused for that.
        Err(RendezvousError::AnotherTarget) => match read_again(path) {
            Some(rendezvous) => (rendezvous, false),
            None => return Ok(Way::Unsafe),
        },
        Err(_) => return Ok(Way::Unsafe),
    };
    let holds_the_lease = match lock {
        Lock::Live { instance_id, .. } | Lock::Stale { instance_id, .. } => {
            instance_id == rendezvous.instance_id.as_str()
        }
        Lock::Absent | Lock::Unsafe => false,
    };
    let engine = Engine {
        instance_id: rendezvous.instance_id,
        port: rendezvous.port,
        protocol_version: PROTOCOL_VERSION,
    };
    Ok(if leads_here && holds_the_lease {
        Way::Valid(engine)
    } else {
        Way::Mismatched(engine)
    })
}

fn read_again(path: &Path) -> Option<Rendezvous> {
    let text = std::fs::read_to_string(path).ok()?;
    Rendezvous::read(&serde_json::from_str(&text).ok()?).ok()
}

fn state_of_the_store(database: &Path) -> StoreState {
    match generations(database) {
        Ok([machine_fleet_generation, usage_store_generation]) => StoreState::Compatible {
            machine_fleet_generation,
            usage_store_generation,
        },
        Err(error) => StoreState::Unavailable {
            reason: error.reason().as_str(),
        },
    }
}

/// How often the machines and the rows of the store changed.
fn generations(database: &Path) -> Result<[u64; 2], StoreError> {
    StoreSnapshot::open(database)?.read("queryUsageStoreGenerations", |connection| {
        let mut statement = connection.prepare("SELECT value FROM usage_store_metadata WHERE key = ?")?;
        let mut generation = |key: &str| {
            let mut rows = statement.query([key])?;
            let value: Option<i64> = match rows.next()? {
                Some(row) => row.get(0)?,
                None => None,
            };
            let value = value.and_then(|value| u64::try_from(value).ok());
            value.filter(|value| *value <= LARGEST_INTEGER).ok_or_else(|| {
                StoreFailure::stated(
                    StoreErrorReason::StorageFailure,
                    "Usage store generation metadata is missing or invalid",
                )
            })
        };
        Ok([generation("machine_fleet_generation")?, generation("generation")?])
    })
}

/// A finished copy, or only the reason why there is none: a message would hold paths.
#[derive(Debug, Serialize)]
#[serde(untagged)]
pub(crate) enum BackupReport {
    Copied {
        file: String,
        manifest: BackupManifest,
        ok: bool,
    },
    Refused {
        ok: bool,
        reason: &'static str,
    },
}

impl BackupReport {
    pub(crate) fn is_ok(&self) -> bool {
        matches!(self, Self::Copied { .. })
    }
}

pub(crate) fn back_up(paths: &RuntimePaths, directory: &Path, clock: &Clock) -> BackupReport {
    match copy_store(&paths.database, directory, clock) {
        Ok(copy) => BackupReport::Copied {
            file: copy.file,
            manifest: copy.manifest,
            ok: true,
        },
        Err(error) => BackupReport::Refused {
            ok: false,
            reason: error.reason().as_str(),
        },
    }
}
