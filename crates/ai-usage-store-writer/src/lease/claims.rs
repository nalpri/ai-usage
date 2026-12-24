//! Taking over the lock of a dead engine. Several starts may try at once, and exactly one may win.
//!
//! A start claims the dead lock by giving it a second name. Each claim is a link of the lock itself, so whoever holds one
//! can put the lock back, and no moment exists where a crash loses it. The claim whose name sorts first wins.

use std::io;
use std::os::unix::fs::MetadataExt as _;
use std::path::{Path, PathBuf};
use std::thread::sleep;
use std::time::Instant;

use ai_usage_platform::process::owner::Owner;

use super::files::{
    Identity, Intent, LockRecord, MAX_LOCK_BYTES, Seen, Signature, Target, claim_path, is_absent, is_length,
    is_private, is_private_file, list_claim_files, look_at, open_unfollowed, read_measured, remove_abandoned,
    remove_private_if_unchanged, stat_if_readable, stat_unless_absent,
};
use super::{LeaseError, POLL, SETTLE_DEADLINE, Step, Steps};

const LINK_SNAPSHOTS: usize = 3;

#[derive(Clone, Debug)]
pub(super) struct Claim {
    pub(super) identity: Identity,
    pub(super) path: PathBuf,
    /// The start that made the claim.
    pub(super) owner: Owner,
    /// What the claimed lock says of the engine that held it.
    pub(super) record: LockRecord,
}

impl Claim {
    fn refusal(&self, message: &str) -> LeaseError {
        refusal(message, &self.path)
    }

    /// Removes the claim. The lock keeps its other name, or stays with the start that took it.
    fn withdraw(&self) -> Result<bool, LeaseError> {
        remove_private_if_unchanged(&self.path, self.identity)
    }

    fn names(&self, path: &Path, links: u64) -> bool {
        stat_if_readable(path)
            .is_some_and(|metadata| metadata.is_file() && metadata.nlink() == links && self.identity.is_of(&metadata))
    }

    /// Whether the claim is the only name left of the dead lock, as a takeover requires.
    pub(super) fn holds_lock_alone(&self) -> bool {
        self.names(&self.path, 1)
    }

    /// Whether the claimed lock has its own name and this one, and no other.
    fn is_beside_lock(&self, target: &Target) -> bool {
        self.names(&target.lock, 2) && self.names(&self.path, 2)
    }

    /// Removes the claim once the new lock is in place.
    pub(super) fn complete(&self, when: &str) -> Result<(), LeaseError> {
        if self.withdraw()? {
            Ok(())
        } else {
            Err(self.refusal(&format!("Usage engine lock recovery claim changed {when}")))
        }
    }
}

fn refusal(message: &str, path: &Path) -> LeaseError {
    LeaseError::refused(format!("{message}: {}", path.display()))
}

/// Reads one claim. Peers withdraw, adopt and remove theirs while others look, so a claim whose name is gone reads as
/// `None`. One that is there and is no claim is refused, and left as it is.
fn inspect_claim(target: &Target, path: &Path, owner: &Owner, steps: Steps<'_>) -> Result<Option<Claim>, LeaseError> {
    let suspicious = || refusal("Usage engine lock recovery claim was suspicious and preserved", path);
    let named = match look_at(path) {
        Seen::Absent => return Ok(None),
        Seen::Present(metadata) if metadata.is_file() => metadata,
        Seen::Present(_) | Seen::Unreadable => return Err(suspicious()),
    };
    let io = |error| LeaseError::io(path, error);
    let file = match open_unfollowed(path) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        opened => opened.map_err(io)?,
    };
    let opened = file.metadata().map_err(io)?;
    let identity = Identity::of(&opened);
    if !(opened.is_file()
        && (1..=MAX_LOCK_BYTES).contains(&opened.len())
        && identity.is_of(&named)
        && is_private(&opened))
    {
        return Err(suspicious());
    }
    let bytes = read_measured(&file, opened.len()).map_err(io)?;
    steps(Step::Opened, path);
    let after = file.metadata().map_err(io)?;
    let is_read_whole = is_length(&bytes, opened.len()) && after.len() == opened.len() && is_private(&after);
    let is_still_named = match look_at(path) {
        Seen::Absent if is_read_whole => return Ok(None),
        Seen::Present(current) => current.is_file() && current.len() == opened.len() && identity.is_of(&current),
        Seen::Absent | Seen::Unreadable => false,
    };
    if !(is_read_whole && is_still_named && after.nlink() >= 1) {
        return Err(refusal(
            "Usage engine lock recovery claim changed while it was read",
            path,
        ));
    }
    let record = LockRecord::parse(&bytes)
        .filter(|record| record.is_about(target))
        .ok_or_else(|| refusal("Usage engine lock recovery claim ownership was not validated", path))?;
    Ok(Some(Claim {
        identity,
        path: path.to_path_buf(),
        owner: owner.clone(),
        record,
    }))
}

/// This start's own claim, which no peer may withdraw or adopt.
fn inspect_own_claim(target: &Target, path: &Path, owner: &Owner, steps: Steps<'_>) -> Result<Claim, LeaseError> {
    inspect_claim(target, path, owner, steps)?
        .ok_or_else(|| refusal("Usage engine lock recovery claim was suspicious and preserved", path))
}

/// The claims of the lock. A pass that sees one go may have missed its new name, so another is made, until one sees no
/// such step.
pub(super) fn list_claims(target: &Target, steps: Steps<'_>) -> Result<Vec<Claim>, LeaseError> {
    let started = Instant::now();
    loop {
        if let Some(claims) = scan_claims(target, steps)? {
            return Ok(claims);
        }
        if started.elapsed() >= SETTLE_DEADLINE {
            return Err(LeaseError::Contended(format!(
                "Usage engine lock recovery claims kept changing while they were read: {}",
                target.lock.display()
            )));
        }
        sleep(POLL);
    }
}

fn scan_claims(target: &Target, steps: Steps<'_>) -> Result<Option<Vec<Claim>>, LeaseError> {
    let mut claims = Vec::new();
    for (path, owner) in list_claim_files(target)? {
        steps(Step::Listed, &path);
        let Some(claim) = inspect_claim(target, &path, &owner, steps)? else {
            return Ok(None);
        };
        claims.push(claim);
    }
    Ok(Some(claims))
}

/// Withdraws this start's claim after a failure, and returns the failure.
fn withdraw_after(identity: Identity, path: &Path, error: LeaseError) -> LeaseError {
    if is_absent(path) {
        // The election withdraws before it says that nothing was settled.
        return error;
    }
    let second = match remove_private_if_unchanged(path, identity) {
        Ok(true) => return error,
        Ok(false) => refusal("Usage engine lock recovery claim changed before withdrawal", path),
        Err(second) => second,
    };
    error.not_undone(
        "Usage engine lock recovery failed and its claim was not withdrawn.",
        second,
    )
}

/// Claims the lock that was inspected. `None` when it is gone, or is another one now.
pub(super) fn create_claim(
    target: &Target,
    inspected: Identity,
    signature: &Signature,
    steps: Steps<'_>,
) -> Result<Option<Claim>, LeaseError> {
    target.directory.require_unchanged()?;
    let path = claim_path(target, signature);
    match std::fs::hard_link(&target.lock, &path) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        linked => linked.map_err(|error| LeaseError::io(&path, error))?,
    }
    match inspect_own_claim(target, &path, &signature.owner, steps) {
        Ok(claim) if claim.identity == inspected => Ok(Some(claim)),
        Ok(claim) => {
            claim.withdraw()?;
            Ok(None)
        }
        // Only the lock this start linked is its claim: a file that took its name is left alone.
        Err(error) => Err(withdraw_after(inspected, &path, error)),
    }
}

/// Whether this start's new claim wins. A claim that does not, for whatever reason, is withdrawn.
pub(super) fn elect_claim(target: &Target, claim: &Claim, steps: Steps<'_>) -> Result<bool, LeaseError> {
    steps(Step::Created, &claim.path);
    run_election(target, claim, steps).map_err(|error| withdraw_after(claim.identity, &claim.path, error))
}

fn run_election(target: &Target, claim: &Claim, steps: Steps<'_>) -> Result<bool, LeaseError> {
    let started = Instant::now();
    loop {
        // Read first, so that a refusal at the deadline rests on what was seen wholly after it.
        let is_expired = started.elapsed() >= SETTLE_DEADLINE;
        let contenders: Vec<Claim> = claims_of(target, claim.identity, steps)?;
        // The names differ by digits, letters and dashes alone, which sort alike here and in the TypeScript engine.
        if contenders.iter().map(|contender| &contender.path).min() != Some(&claim.path) {
            claim.complete("before withdrawal")?;
            return Ok(false);
        }
        if contenders.len() == 1 && claim.is_beside_lock(target) {
            return Ok(true);
        }
        if is_expired {
            let is_lock_seen = stat_if_readable(&target.lock)
                .is_some_and(|current| current.is_file() && claim.identity.is_of(&current));
            claim.complete("during contention")?;
            return Err(unsettled(target, claim, is_lock_seen && contenders.len() > 1, steps)?);
        }
        sleep(POLL);
    }
}

fn claims_of(target: &Target, lock: Identity, steps: Steps<'_>) -> Result<Vec<Claim>, LeaseError> {
    let mut claims = list_claims(target, steps)?;
    claims.retain(|claim| claim.identity == lock);
    Ok(claims)
}

/// Why an election did not settle. It is contention when another claim stood beside this one and every name of the dead
/// lock is accounted for. A name that no claim explains is no peer's, and is told as what it is.
fn unsettled(target: &Target, claim: &Claim, had_peers: bool, steps: Steps<'_>) -> Result<LeaseError, LeaseError> {
    let message = format!(
        "Usage engine lock recovery contention did not settle: {}",
        target.lock.display()
    );
    if had_peers && !has_unexplained_link(target, claim.identity, steps)? {
        Ok(LeaseError::Contended(message))
    } else {
        Ok(LeaseError::refused(message))
    }
}

/// Whether the dead lock has a name that is neither the path of the lock nor a claim. The claims are listed between two
/// looks at the lock that agree on its links and on the time they last changed, so all three speak of one moment. A lock
/// that moved on, or that kept changing, is the work of peers.
fn has_unexplained_link(target: &Target, lock: Identity, steps: Steps<'_>) -> Result<bool, LeaseError> {
    for _ in 0..LINK_SNAPSHOTS {
        let Some(before) = stat_unless_absent(&target.lock)?.filter(|before| lock.is_of(before)) else {
            return Ok(false);
        };
        let claims = claims_of(target, lock, steps)?.len();
        let Some(after) = stat_unless_absent(&target.lock)?.filter(|after| lock.is_of(after)) else {
            return Ok(false);
        };
        if (after.nlink(), after.ctime(), after.ctime_nsec()) == (before.nlink(), before.ctime(), before.ctime_nsec()) {
            return Ok(usize::try_from(after.nlink()).map_or(true, |links| links > claims + 1));
        }
        sleep(POLL);
    }
    Ok(false)
}

/// Takes over a claim that a dead start left. `None` when a peer was faster.
pub(super) fn adopt_claim(
    target: &Target,
    claims: &[Claim],
    signature: &Signature,
    steps: Steps<'_>,
) -> Result<Option<Claim>, LeaseError> {
    let Some(first) = claims.iter().min_by(|left, right| left.path.cmp(&right.path)) else {
        return Ok(None);
    };
    if claims.iter().any(|claim| claim.identity != first.identity) {
        return Err(target.refusal("Usage engine lock recovery claims were ambiguous and preserved"));
    }
    for claim in claims {
        if claim.owner.is_live() {
            if is_absent(&claim.path) {
                // The peer withdrew it, or gave it another name, since it was listed.
                return Ok(None);
            }
            return Err(recovered_by(target, &claim.owner));
        }
    }
    let path = claim_path(target, signature);
    match std::fs::rename(&first.path, &path) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        renamed => renamed.map_err(|error| LeaseError::io(&path, error))?,
    }
    let adopted = Claim {
        path,
        owner: signature.owner.clone(),
        ..first.clone()
    };
    match finish_adoption(target, claims, first, &adopted, steps) {
        Ok(()) => Ok(Some(adopted)),
        Err(error) => Err(roll_back_adoption(target, &adopted, error)),
    }
}

/// Another start, which may still run, is taking over the dead lock.
pub(super) fn recovered_by(target: &Target, owner: &Owner) -> LeaseError {
    LeaseError::Contended(format!(
        "Usage engine lock recovery is owned by live PID {}: {}",
        owner.pid,
        target.lock.display()
    ))
}

fn finish_adoption(
    target: &Target,
    claims: &[Claim],
    first: &Claim,
    adopted: &Claim,
    steps: Steps<'_>,
) -> Result<(), LeaseError> {
    let changed = "Usage engine lock recovery claim changed during adoption";
    steps(Step::Adopted, &adopted.path);
    if inspect_own_claim(target, &adopted.path, &adopted.owner, steps)?.identity != adopted.identity {
        return Err(adopted.refusal(changed));
    }
    for claim in claims.iter().filter(|claim| claim.path != first.path) {
        if !remove_abandoned(&claim.path, claim.identity)? {
            return Err(claim.refusal(changed));
        }
    }
    Ok(())
}

/// Undoes an adoption that failed after it renamed the claim. What is at that name and is no claim of this lock must not
/// become the lock, so it stays where it is.
fn roll_back_adoption(target: &Target, adopted: &Claim, error: LeaseError) -> LeaseError {
    match stat_unless_absent(&adopted.path) {
        Err(second) => {
            return error.not_undone(
                "Usage engine lock recovery claim adoption failed and its claim was not withdrawn.",
                second.because(format!(
                    "Usage engine lock recovery claim could not be inspected: {}",
                    adopted.path.display()
                )),
            );
        }
        Ok(Some(current)) if current.is_file() && adopted.identity.is_of(&current) => {}
        Ok(_) => return error,
    }
    let preserved = "Usage engine lock recovery claim was suspicious and preserved";
    let second = match inspect_claim(target, &adopted.path, &adopted.owner, &|_, _| {}) {
        Ok(Some(claim)) if claim.identity == adopted.identity => {
            return match roll_back_claim(target, adopted) {
                Ok(()) => error,
                Err(second) => error.not_undone("Usage engine lock recovery claim adoption rollback failed.", second),
            };
        }
        Ok(_) => adopted.refusal(preserved),
        Err(second) => second.because(format!("{preserved}: {}", adopted.path.display())),
    };
    error.not_undone(
        "Usage engine lock recovery claim adoption failed and its claim was preserved.",
        second,
    )
}

/// Waits for the other starts that are about to take the lease, before the dead lock is touched. One of them may have
/// read the lock before this claim existed, and link its own claim now. If its name sorts first it wins, as in the
/// election: this start withdraws and gets `false`. A claim that is off the lock can gain no such peer.
pub(super) fn drain_or_yield(
    target: &Target,
    intent: &Intent,
    claim: &Claim,
    is_lock_linked: bool,
    steps: Steps<'_>,
) -> Result<bool, LeaseError> {
    let started = Instant::now();
    loop {
        if is_lock_linked
            && claims_of(target, claim.identity, steps)?
                .iter()
                .any(|other| other.path < claim.path)
        {
            claim.complete("before withdrawal")?;
            return Ok(false);
        }
        for other in intent.list_others(target)? {
            if !other.remove_if_abandoned()? {
                return Err(refusal(
                    "Usage engine lock acquisition intent changed during recovery",
                    &other.path,
                ));
            }
        }
        if intent.list_others(target)?.is_empty() {
            return Ok(true);
        }
        if started.elapsed() >= SETTLE_DEADLINE {
            return Err(LeaseError::Contended(format!(
                "Usage engine lock recovery could not drain live acquisition intents: {}",
                target.lock.display()
            )));
        }
        sleep(POLL);
    }
}

/// Takes the name of the lock from the dead one, which keeps the name of the claim.
pub(super) fn remove_dead_lock(target: &Target, claim: &Claim) -> Result<(), LeaseError> {
    if !(claim.is_beside_lock(target) && is_private_at(&target.lock)) {
        return Err(target.refusal("Usage engine stale lock changed after recovery claim"));
    }
    std::fs::remove_file(&target.lock).map_err(|error| LeaseError::io(&target.lock, error))
}

fn is_private_at(path: &Path) -> bool {
    stat_if_readable(path).is_some_and(|metadata| is_private_file(&metadata, 2))
}

/// Undoes a recovery that failed, from what is on disk now. While the lock keeps its name, the claim is only withdrawn.
/// Otherwise the claim may be the last name of the lock, so it is removed once the lock is proven back in its place.
pub(super) fn undo_recovery(target: &Target, claim: &Claim, error: LeaseError) -> LeaseError {
    match stat_unless_absent(&target.lock) {
        Err(second) => error.not_undone(
            "Usage engine lock recovery failed and its claim was not withdrawn.",
            second.because(format!(
                "Usage engine lock could not be inspected: {}",
                target.lock.display()
            )),
        ),
        Ok(Some(current)) if current.is_file() && claim.identity.is_of(&current) => {
            withdraw_after(claim.identity, &claim.path, error)
        }
        Ok(_) => match roll_back_claim(target, claim) {
            Ok(()) => error,
            Err(second) => error.not_undone("Usage engine stale-lock recovery rollback failed.", second),
        },
    }
}

/// Puts the claimed lock back in its place when that is empty, proves it is there, then removes the claim.
pub(super) fn roll_back_claim(target: &Target, claim: &Claim) -> Result<(), LeaseError> {
    match std::fs::hard_link(&claim.path, &target.lock) {
        Err(error) if error.kind() != io::ErrorKind::AlreadyExists => return Err(LeaseError::io(&target.lock, error)),
        Ok(()) | Err(_) => {}
    }
    if !(claim.is_beside_lock(target) && is_private_at(&target.lock)) {
        return Err(LeaseError::NotUndone {
            message: "Usage engine lock publication rollback could not be proven.".to_owned(),
            errors: vec![
                target.refusal("Usage engine recovery claim could not be restored at the canonical lock path"),
            ],
        });
    }
    claim.complete("during rollback")
}
