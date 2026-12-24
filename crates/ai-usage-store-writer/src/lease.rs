//! The lease of the one engine that may write a store. It is the lock of the TypeScript engine, file for file, so the two
//! programs exclude each other and recover each other's lease.
//!
//! The lock lies beside the database, under the canonical path of the database: two engines with different state
//! directories, or two spellings of one path, meet at the same lock. It names the process that holds it. A lock whose
//! process is dead is recovered; one that cannot be proven dead, or that no engine would have written, is refused and
//! left as it is.
//!
//! These calls wait for other starts, for half a second at most each time, so an async caller makes them on a blocking
//! thread.

mod claims;
mod directories;
mod error;
mod files;
mod recovery;
#[cfg(test)]
mod tests;

use std::fs::File;
use std::io::{self, Write as _};
use std::path::{Path, PathBuf};
use std::thread::sleep;
use std::time::Duration;

use ai_usage_platform::clock::Clock;
use ai_usage_platform::process::owner::Owner;
use uuid::Uuid;

use self::claims::{Claim, list_claims, roll_back_claim};
pub use self::error::LeaseError;
use self::files::{
    Directory, Identity, Intent, LockRecord, MAX_LOCK_BYTES, RENDEZVOUS_FILE, Signature, Target, create_private_file,
    host_name, is_instance_id, is_private_file, lock_path_of, lock_temporary_path, remove_if_unchanged,
    remove_private_if_unchanged, resolved, stat_unless_absent,
};
use self::recovery::{inspect_lock, recover_dead_lock, remove_abandoned_temporaries};

const ATTEMPTS: usize = 8;
const POLL: Duration = Duration::from_millis(10);
/// How long a start waits for others that recover the same lease.
const SETTLE_DEADLINE: Duration = Duration::from_millis(500);

/// A moment of a start at which a peer may act. The tests of this crate act then.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum Step {
    /// A file was listed, and is about to be inspected.
    Listed,
    /// A claim was read, and is about to be checked again.
    Opened,
    /// The lock and the claims were listed, and are about to be acted on.
    Surveyed,
    /// This start gave the dead lock the name of its claim.
    Created,
    /// This start gave the claim of a dead start its own name.
    Adopted,
    /// The claim of this start won.
    Elected,
    /// The dead lock lost its place, and only the claim is left of it.
    Unlinked,
    /// The dead lock is recovered, and the new one is about to be published.
    Recovered,
    /// The new lock has its name.
    Published,
}

type Steps<'a> = &'a dyn Fn(Step, &Path);

/// Which store an engine wants to write, and where it can be found meanwhile.
#[derive(Clone, Copy, Debug)]
pub struct LeaseRequest<'a> {
    pub database: &'a Path,
    /// What the engine calls itself in its rendezvous file: letters, digits, `.`, `_`, `:` and `-`.
    pub instance_id: &'a str,
    /// Where the engine publishes its address. It is created when it is missing.
    pub state_directory: &'a Path,
}

/// The right to write one store. It is given back by [`WriterLease::release`], and when the value goes away: a process
/// that ends without either leaves a lock that the next start recovers.
#[derive(Debug)]
pub struct WriterLease {
    target: Target,
    lock: PublishedLock,
    is_released: bool,
}

/// The lock of this process. The open file keeps the host from giving its number to another file.
#[derive(Debug)]
struct PublishedLock {
    _file: File,
    identity: Identity,
}

impl WriterLease {
    /// Takes the lease, or says who has it. Recovers the lease of an engine that died, with the address it published.
    pub fn acquire(request: LeaseRequest<'_>, clock: &Clock) -> Result<Self, LeaseError> {
        Self::acquire_with(request, clock, &|_, _| {})
    }

    fn acquire_with(request: LeaseRequest<'_>, clock: &Clock, steps: Steps<'_>) -> Result<Self, LeaseError> {
        if !is_instance_id(request.instance_id) {
            return Err(LeaseError::refused("Usage engine instance ID is invalid."));
        }
        let target = directories::prepare_target(request.database)?;
        let state = Directory::prepare(request.state_directory)?;
        let now = clock.now();
        let signature = Signature {
            owner: Owner::current(),
            created_at_ms: now.as_millisecond(),
        };
        let line = LockRecord {
            created_at: format!("{now:.3}"),
            database: text_of(&target.database)?,
            host: host_name(),
            instance_id: request.instance_id.to_owned(),
            lease_id: Uuid::new_v4().to_string(),
            owner: signature.owner.clone(),
            state_directory: text_of(&state.path)?,
        }
        .line();
        if u64::try_from(line.len()).map_or(true, |length| length > MAX_LOCK_BYTES) {
            return Err(target.refusal("Usage engine lock metadata exceeds its byte limit"));
        }
        let intent = Intent::create(&target, &signature)?;
        let start = Start {
            target: &target,
            intent: &intent,
            signature: &signature,
            line: &line,
            steps,
        };
        let published = start.check_rendezvous(&state).and_then(|()| start.publish());
        let removed = remove_private_if_unchanged(&intent.path, intent.identity);
        let changed = || {
            LeaseError::refused(format!(
                "Usage engine lock acquisition intent changed before completion: {}",
                intent.path.display()
            ))
        };
        match (published, removed) {
            (Ok(lock), Ok(true)) => Ok(Self {
                target,
                lock,
                is_released: false,
            }),
            (Err(error), Ok(true)) => Err(error),
            (Ok(lock), removed) => {
                remove_if_unchanged(&target.lock, lock.identity)?;
                Err(removed.err().unwrap_or_else(changed))
            }
            (Err(error), removed) => Err(error.not_undone(
                "Usage engine lock acquisition and intent cleanup both failed.",
                removed.err().unwrap_or_else(changed),
            )),
        }
    }

    /// The database under its canonical path.
    pub fn database(&self) -> &Path {
        &self.target.database
    }

    /// Gives the lease back. It fails when the lock is no longer the one this process published, and leaves that alone.
    pub fn release(mut self) -> Result<(), LeaseError> {
        self.remove()
    }

    fn remove(&mut self) -> Result<(), LeaseError> {
        if std::mem::replace(&mut self.is_released, true) {
            return Ok(());
        }
        self.target.directory.require_unchanged()?;
        if remove_if_unchanged(&self.target.lock, self.lock.identity)? {
            Ok(())
        } else {
            Err(self.target.refusal("Usage engine lock changed before release"))
        }
    }
}

impl Drop for WriterLease {
    fn drop(&mut self) {
        // Whoever wants to know calls `release`.
        let _is_removed = self.remove();
    }
}

fn text_of(path: &Path) -> Result<String, LeaseError> {
    path.to_str().map(str::to_owned).ok_or_else(|| {
        LeaseError::refused(format!(
            "Usage engine lock cannot name a path that is not UTF-8: {}",
            path.display()
        ))
    })
}

/// One start that is taking the lease.
struct Start<'a> {
    target: &'a Target,
    intent: &'a Intent,
    signature: &'a Signature,
    line: &'a str,
    steps: Steps<'a>,
}

/// What came of one try to publish the lock.
enum Attempt {
    Published(PublishedLock),
    /// A lock is there already.
    Occupied,
    /// Another start is recovering the lease.
    Overtaken,
}

impl Start<'_> {
    /// Refuses an address in this engine's own state directory that no lock explains: its engine cannot be proven dead.
    fn check_rendezvous(&self, state: &Directory) -> Result<(), LeaseError> {
        if stat_unless_absent(&self.target.lock)?.is_some()
            || stat_unless_absent(&state.path.join(RENDEZVOUS_FILE))?.is_none()
            || list_claims(self.target, &|_, _| {})?
                .iter()
                .any(|claim| Path::new(&claim.record.state_directory) == state.path)
        {
            return Ok(());
        }
        Err(LeaseError::refused(format!(
            "Usage engine orphan rendezvous was preserved: {}",
            state.path.display()
        )))
    }

    fn publish(&self) -> Result<PublishedLock, LeaseError> {
        remove_abandoned_temporaries(&self.target.directory, self.steps)?;
        for intent in self.intent.list_others(self.target)? {
            if !intent.remove_if_abandoned()? {
                return Err(LeaseError::refused(format!(
                    "Usage engine abandoned acquisition intent changed during scavenging: {}",
                    intent.path.display()
                )));
            }
        }
        // The claim outlives a failed try, and is put back when none succeeds.
        let mut claim = None;
        let error = match self.publish_with(&mut claim) {
            Ok(lock) => return Ok(lock),
            Err(error) => error,
        };
        match claim {
            Some(claim) if !matches!(error, LeaseError::NotUndone { .. }) => {
                Err(match roll_back_claim(self.target, &claim) {
                    Ok(()) => error,
                    Err(second) => error.not_undone("Usage engine recovered-lock publication rollback failed.", second),
                })
            }
            Some(_) | None => Err(error),
        }
    }

    fn publish_with(&self, claim: &mut Option<Claim>) -> Result<PublishedLock, LeaseError> {
        for _ in 0..ATTEMPTS {
            self.target.directory.require_unchanged()?;
            if claim.is_none() && self.is_being_recovered()? {
                self.recover(claim, true)?;
                if claim.is_none() {
                    continue;
                }
            }
            match self.try_to_publish(claim.as_ref())? {
                Attempt::Published(lock) => return Ok(lock),
                Attempt::Overtaken => self.recover(claim, true)?,
                Attempt::Occupied => {
                    if let Some(lost) = claim.take() {
                        lost.complete("after publication loss")?;
                    }
                    self.recover(claim, false)?;
                }
            }
        }
        Err(self
            .target
            .refusal("Usage engine lock changed repeatedly during acquisition"))
    }

    fn is_being_recovered(&self) -> Result<bool, LeaseError> {
        Ok(!list_claims(self.target, self.steps)?.is_empty())
    }

    fn recover(&self, claim: &mut Option<Claim>, waits: bool) -> Result<(), LeaseError> {
        *claim = recover_dead_lock(self.target, self.intent, self.signature, self.steps)?;
        if claim.is_some() {
            (self.steps)(Step::Recovered, &self.target.lock);
        } else if waits {
            sleep(POLL);
        }
        Ok(())
    }

    /// Writes the lock whole under another name, then gives it its own, which only one start can.
    fn try_to_publish(&self, claim: Option<&Claim>) -> Result<Attempt, LeaseError> {
        let prepared = PreparedLock::write(&self.target.directory, self.line)?;
        self.target.directory.require_unchanged()?;
        if claim.is_none() && self.is_being_recovered()? {
            return Ok(Attempt::Overtaken);
        }
        let lock = &self.target.lock;
        match std::fs::hard_link(&prepared.name.0, lock) {
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => return Ok(Attempt::Occupied),
            linked => linked.map_err(|error| LeaseError::io(lock, error))?,
        }
        match self.finish_publication(&prepared, claim) {
            Ok(()) => Ok(Attempt::Published(PublishedLock {
                identity: prepared.identity,
                _file: prepared.file,
            })),
            Err(error) => Err(self.withdraw_publication(prepared.identity, error)),
        }
    }

    fn finish_publication(&self, prepared: &PreparedLock, claim: Option<&Claim>) -> Result<(), LeaseError> {
        let lock = &self.target.lock;
        (self.steps)(Step::Published, lock);
        match std::fs::remove_file(&prepared.name.0) {
            Err(error) if error.kind() != io::ErrorKind::NotFound => {
                return Err(LeaseError::io(&prepared.name.0, error));
            }
            Ok(()) | Err(_) => {}
        }
        let current = stat_unless_absent(lock)?;
        if !current.is_some_and(|current| is_private_file(&current, 1) && prepared.identity.is_of(&current)) {
            return Err(self.target.refusal("Usage engine lock changed during publication"));
        }
        match claim {
            Some(claim) => claim.complete("before completion"),
            None => Ok(()),
        }
    }

    /// Takes back a lock whose publication failed. When that cannot be proven, what was recovered must not be put back
    /// over it, which [`LeaseError::NotUndone`] tells the caller.
    fn withdraw_publication(&self, identity: Identity, error: LeaseError) -> LeaseError {
        const UNPROVEN: &str = "Usage engine lock publication rollback could not be proven.";
        let lock = &self.target.lock;
        match remove_if_unchanged(lock, identity) {
            Ok(true) => return error,
            Err(second) => return error.not_undone(UNPROVEN, second),
            Ok(false) => {}
        }
        match stat_unless_absent(lock) {
            Ok(None) => error,
            Ok(Some(_)) => error.not_undone(
                UNPROVEN,
                self.target
                    .refusal("Usage engine published lock changed before rollback"),
            ),
            Err(second) => error.not_undone(UNPROVEN, second),
        }
    }
}

/// A complete lock under a name of its own.
struct PreparedLock {
    file: File,
    identity: Identity,
    name: TemporaryName,
}

/// A name that goes away with the value.
struct TemporaryName(PathBuf);

impl Drop for TemporaryName {
    fn drop(&mut self) {
        // One that stays is removed by a later start, once this process is gone.
        let _is_removed = std::fs::remove_file(&self.0);
    }
}

impl PreparedLock {
    fn write(directory: &Directory, line: &str) -> Result<Self, LeaseError> {
        let path = lock_temporary_path(directory);
        let io = |error| LeaseError::io(&path, error);
        let mut file = create_private_file(&path).map_err(io)?;
        let name = TemporaryName(path.clone());
        file.write_all(line.as_bytes()).map_err(io)?;
        file.sync_all().map_err(io)?;
        let metadata = file.metadata().map_err(io)?;
        if !is_private_file(&metadata, 1) {
            return Err(LeaseError::refused(format!(
                "Usage engine lock temporary file is unsafe: {}",
                path.display()
            )));
        }
        Ok(Self {
            file,
            identity: Identity::of(&metadata),
            name,
        })
    }
}

/// The lease of a store as it is, read without changing anything.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct LeaseInspection {
    pub lock: PathBuf,
    pub state: LeaseState,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum LeaseState {
    Free,
    Held {
        instance_id: String,
        pid: u64,
        /// Whether the holder may still run. The lease of a dead one goes to the next engine that starts.
        is_live: bool,
    },
    /// Another engine is taking or recovering the lease, or what is there is no lease.
    Unsafe(String),
}

/// Looks at the lease of a store. It takes, recovers and repairs nothing.
pub fn inspect_lease(database: &Path) -> Result<LeaseInspection, LeaseError> {
    let mut lock = lock_path_of(&resolved(database)?);
    let state = Target::inspect(database).and_then(|target| {
        let Some(target) = target else {
            return Ok(LeaseState::Free);
        };
        lock.clone_from(&target.lock);
        state_of(&target)
    });
    Ok(LeaseInspection {
        lock,
        state: state.unwrap_or_else(|error| LeaseState::Unsafe(error.to_string())),
    })
}

fn state_of(target: &Target) -> Result<LeaseState, LeaseError> {
    let is_locked = stat_unless_absent(&target.lock)?.is_some();
    if !list_claims(target, &|_, _| {})?.is_empty() {
        return Ok(LeaseState::Unsafe(
            "Usage engine lock recovery is in progress and was not mutated.".to_owned(),
        ));
    }
    if is_locked {
        let (_, record) = inspect_lock(target)?;
        return Ok(LeaseState::Held {
            instance_id: record.instance_id,
            pid: record.owner.pid,
            is_live: record.owner.is_live(),
        });
    }
    if Intent::list(target)?.is_empty() {
        Ok(LeaseState::Free)
    } else {
        Ok(LeaseState::Unsafe(
            "Usage engine lock acquisition is in progress and was not mutated.".to_owned(),
        ))
    }
}
