//! Reading the lock that is there, and recovering the lease of an engine that died.

use std::io;
use std::os::unix::fs::MetadataExt as _;
use std::path::{Path, PathBuf};
use std::thread::sleep;
use std::time::{Duration, Instant};

use ai_usage_platform::process::owner::Owner;
use serde_json::Value;

use super::claims::{
    Claim, adopt_claim, create_claim, drain_or_yield, elect_claim, list_claims, recovered_by, remove_dead_lock,
    undo_recovery,
};
use super::files::{
    Directory, Identity, Intent, LOCK_TEMPORARY_PREFIX, LockRecord, MAX_LOCK_BYTES, RENDEZVOUS_FILE,
    RENDEZVOUS_TEMPORARY_PREFIX, Seen, Signature, Target, is_instance_id, is_length, is_private, is_private_file,
    look_at, open_unfollowed, read_measured, remove_abandoned, remove_if_unchanged, stat_if_readable,
    stat_unless_absent, temporary_owner,
};
use super::{LeaseError, POLL, Step, Steps};

/// How long a file that is being published may keep the name it was written under, or hold half a record.
const PUBLICATION_DEADLINE: Duration = Duration::from_millis(250);
const MAX_RENDEZVOUS_BYTES: u64 = 4096;

/// Removes the locks that dead starts wrote and never published.
pub(super) fn remove_abandoned_temporaries(directory: &Directory, steps: Steps<'_>) -> Result<(), LeaseError> {
    let names = directory.names(|| {
        format!(
            "Usage engine lock temporary scan was bounded and preserved: {}",
            directory.path.display()
        )
    })?;
    for name in names {
        let Some(pid) = temporary_owner(&name, LOCK_TEMPORARY_PREFIX).and_then(|pid| pid.parse().ok()) else {
            continue;
        };
        let path = directory.path.join(name);
        steps(Step::Listed, &path);
        let metadata = match look_at(&path) {
            // The winner removes this name as soon as its lock is in place.
            Seen::Absent => continue,
            // The lock has this name too: whoever reads the lock repairs that.
            Seen::Present(metadata) if metadata.is_file() && metadata.nlink() == 2 => continue,
            Seen::Present(metadata) if is_private_file(&metadata, 1) => metadata,
            Seen::Present(_) | Seen::Unreadable => {
                return Err(refusal(
                    "Usage engine lock temporary file was suspicious and preserved",
                    &path,
                ));
            }
        };
        // The name says no start time, so only an id that no process has proves the owner dead.
        if !(Owner { pid, start: None }).is_live() {
            remove_if_unchanged(&path, Identity::of(&metadata))?;
        }
    }
    Ok(())
}

fn refusal(message: &str, path: &Path) -> LeaseError {
    LeaseError::refused(format!("{message}: {}", path.display()))
}

/// How the messages name a file that is linked to its final name, then loses the name it was written under.
struct Publication<'a> {
    path: &'a Path,
    /// The process that wrote it, when only its files are candidates.
    writer: Option<u64>,
    temporary_prefix: &'static str,
    too_many: String,
    ambiguous: &'static str,
    alone: &'static str,
    unproven: &'static str,
}

/// Finishes the publication of a file whose writer died between its two steps, which left it with two names.
fn repair_publication(directory: &Directory, publication: &Publication<'_>) -> Result<(), LeaseError> {
    let Some(published) = stat_if_readable(publication.path).filter(|metadata| metadata.nlink() == 2) else {
        return Ok(());
    };
    let identity = Identity::of(&published);
    let mut found: Option<PathBuf> = None;
    for name in directory.names(|| publication.too_many.clone())? {
        let Some(pid) = temporary_owner(&name, publication.temporary_prefix) else {
            continue;
        };
        if publication.writer.is_some_and(|writer| pid.parse() != Ok(writer)) {
            continue;
        }
        let path = directory.path.join(name);
        let is_other_name =
            stat_if_readable(&path).is_some_and(|metadata| is_private_file(&metadata, 2) && identity.is_of(&metadata));
        if !is_other_name || found.is_some() {
            return Err(refusal(publication.ambiguous, publication.path));
        }
        found = Some(path);
    }
    let found = found.ok_or_else(|| refusal(publication.alone, publication.path))?;
    std::fs::remove_file(&found).map_err(|error| LeaseError::io(&found, error))?;
    let is_repaired = stat_if_readable(publication.path)
        .is_some_and(|metadata| is_private_file(&metadata, 1) && identity.is_of(&metadata));
    if is_repaired {
        Ok(())
    } else {
        Err(refusal(publication.unproven, publication.path))
    }
}

fn repair_lock(target: &Target) -> Result<(), LeaseError> {
    repair_publication(
        &target.directory,
        &Publication {
            path: &target.lock,
            writer: None,
            temporary_prefix: LOCK_TEMPORARY_PREFIX,
            too_many: format!(
                "Usage engine interrupted lock scan was bounded and preserved: {}",
                target.lock.display()
            ),
            ambiguous: "Usage engine interrupted lock publication was ambiguous and preserved",
            alone: "Usage engine lock must be owner-only and singly linked",
            unproven: "Usage engine interrupted lock repair could not be validated",
        },
    )
}

/// Reads the lock that is there, and waits for one that is being published.
pub(super) fn inspect_lock(target: &Target) -> Result<(Identity, LockRecord), LeaseError> {
    let started = Instant::now();
    let mut expected = None;
    loop {
        target.directory.require_unchanged()?;
        let is_expired = started.elapsed() >= PUBLICATION_DEADLINE;
        if let Some(read) = read_lock(target, &mut expected, is_expired)? {
            return Ok(read);
        }
        sleep(POLL);
    }
}

/// One look at the lock. `None` when it is being published, which `is_expired` no longer allows.
fn read_lock(
    target: &Target,
    expected: &mut Option<Identity>,
    is_expired: bool,
) -> Result<Option<(Identity, LockRecord)>, LeaseError> {
    let named = stat_if_readable(&target.lock);
    if named.as_ref().is_some_and(std::fs::Metadata::is_symlink) {
        return Err(target.refusal("Usage engine lock must not be a symlink"));
    }
    let unbounded = || target.refusal("Usage engine lock must be a bounded regular file");
    if named.as_ref().is_some_and(|metadata| !metadata.is_file()) {
        return Err(unbounded());
    }
    let unreadable = |error: io::Error| {
        LeaseError::io(&target.lock, error).because(format!(
            "Unable to validate usage engine lock: {}",
            target.lock.display()
        ))
    };
    let file = open_unfollowed(&target.lock).map_err(unreadable)?;
    let opened = file.metadata().map_err(unreadable)?;
    if !(opened.is_file() && opened.len() <= MAX_LOCK_BYTES) {
        return Err(unbounded());
    }
    let identity = Identity::of(&opened);
    let is_stable = named.is_some_and(|named| identity.is_of(&named)) && expected.is_none_or(|known| known == identity);
    if !(is_stable && is_private(&opened) && (opened.nlink() == 1 || (opened.nlink() == 2 && !is_expired))) {
        return Err(target.refusal("Usage engine lock must be owner-only and singly linked"));
    }
    *expected = Some(identity);
    if opened.nlink() == 2 {
        return Ok(None);
    }
    let bytes = read_measured(&file, opened.len()).map_err(unreadable)?;
    let after = file.metadata().map_err(unreadable)?;
    let is_still_named = stat_if_readable(&target.lock)
        .is_some_and(|current| current.is_file() && current.len() == opened.len() && identity.is_of(&current));
    if !(is_length(&bytes, opened.len())
        && after.len() == opened.len()
        && after.nlink() == opened.nlink()
        && is_still_named)
    {
        return Err(target.refusal("Usage engine lock changed while it was read"));
    }
    match LockRecord::parse(&bytes) {
        Some(record) if record.is_about(target) => Ok(Some((identity, record))),
        Some(_) => Err(target.refusal("Usage engine lock ownership could not be validated and was preserved")),
        None if bytes.ends_with(b"\n") || is_expired => {
            Err(target.refusal("Usage engine lock has invalid metadata and was preserved"))
        }
        None => Ok(None),
    }
}

/// Recovers the lease of a dead engine: claims its lock, waits for the other starts, takes the lock's name away and
/// removes what the engine published. The caller then publishes its own lock, and completes the claim.
///
/// `None` when a peer moved first, and the caller tries again from what it finds then.
pub(super) fn recover_dead_lock(
    target: &Target,
    intent: &Intent,
    signature: &Signature,
    steps: Steps<'_>,
) -> Result<Option<Claim>, LeaseError> {
    let surveyed = stat_if_readable(&target.lock);
    let mut claims = list_claims(target, steps)?;
    steps(Step::Surveyed, &target.lock);
    if let Some(lock) = &surveyed {
        claims = remove_detached_claims(target, claims, Identity::of(lock))?;
    }

    let claim = if let Some(first) = claims.first() {
        if claims
            .iter()
            .any(|claim| claim.record.lease_id != first.record.lease_id)
        {
            return Err(target.refusal("Usage engine lock recovery claims disagreed and were preserved"));
        }
        if first.record.owner.is_live() {
            return Err(held_by(target, &first.record.owner));
        }
        adopt_claim(target, &claims, signature, steps)?
    } else {
        let Some(surveyed) = surveyed else {
            return Ok(None);
        };
        let Some((identity, record)) = inspect_surveyed_lock(target, &surveyed, steps)? else {
            return Ok(None);
        };
        if record.owner.is_live() {
            return Err(held_by(target, &record.owner));
        }
        match create_claim(target, identity, signature, steps)? {
            Some(claim) if elect_claim(target, &claim, steps)? => Some(claim),
            Some(_) | None => None,
        }
    };
    let Some(claim) = claim else {
        return Ok(None);
    };
    match take_over(target, intent, &claim, steps) {
        Ok(true) => Ok(Some(claim)),
        Ok(false) => Ok(None),
        Err(error) => Err(undo_recovery(target, &claim, error)),
    }
}

fn held_by(target: &Target, owner: &Owner) -> LeaseError {
    LeaseError::Contended(format!(
        "Usage engine lock {} is owned by live PID {}.",
        target.lock.display(),
        owner.pid
    ))
}

fn take_over(target: &Target, intent: &Intent, claim: &Claim, steps: Steps<'_>) -> Result<bool, LeaseError> {
    steps(Step::Elected, &claim.path);
    // Looked at again now that the claim is this start's: whoever left it may have died after it took the lock away.
    let is_lock_linked = stat_unless_absent(&target.lock)?.is_some_and(|current| claim.identity.is_of(&current));
    if !drain_or_yield(target, intent, claim, is_lock_linked, steps)? {
        return Ok(false);
    }
    if is_lock_linked {
        remove_dead_lock(target, claim)?;
        steps(Step::Unlinked, &claim.path);
        if !claim.holds_lock_alone() {
            return Err(target.refusal("Usage engine stale lock removal could not be validated"));
        }
    } else if !claim.holds_lock_alone() {
        return Err(refusal(
            "Usage engine detached recovery claim changed before takeover",
            &claim.path,
        ));
    }
    if let Some(directory) = Directory::inspect(Path::new(&claim.record.state_directory))? {
        remove_dead_rendezvous(&directory, &claim.record)?;
    }
    Ok(true)
}

/// Reads the lock that was there when no claim was. A failure on a lock that has moved since is the step of a peer.
fn inspect_surveyed_lock(
    target: &Target,
    surveyed: &std::fs::Metadata,
    steps: Steps<'_>,
) -> Result<Option<(Identity, LockRecord)>, LeaseError> {
    let error = match repair_lock(target).and_then(|()| inspect_lock(target)) {
        Ok(read) => return Ok(Some(read)),
        Err(error) => error,
    };
    let has_moved = || -> Result<bool, LeaseError> {
        let is_as_surveyed = stat_unless_absent(&target.lock)?
            .is_some_and(|current| Identity::of(surveyed).is_of(&current) && current.nlink() == surveyed.nlink());
        Ok(!is_as_surveyed || !list_claims(target, steps)?.is_empty())
    };
    match has_moved() {
        Ok(true) => Ok(None),
        Ok(false) => Err(error),
        Err(second) => Err(error.not_undone(
            "Usage engine stale lock was refused and its change could not be checked.",
            second,
        )),
    }
}

/// Removes the claims of dead starts that are no name of the present lock, and returns those that are one. The claim of
/// a start that may still run is a peer that has just put its own lock in place, so this start is refused.
fn remove_detached_claims(target: &Target, claims: Vec<Claim>, lock: Identity) -> Result<Vec<Claim>, LeaseError> {
    let (claims, detached): (Vec<Claim>, Vec<Claim>) = claims.into_iter().partition(|claim| claim.identity == lock);
    for claim in detached {
        let preserved = || refusal("Usage engine detached recovery claim was preserved", &claim.path);
        if claim.owner.is_live() {
            if is_step_of_a_peer(target, &claim)? {
                return Err(recovered_by(target, &claim.owner));
            }
            return Err(preserved());
        }
        if !remove_abandoned(&claim.path, claim.identity)? {
            return Err(preserved());
        }
    }
    Ok(claims)
}

/// Whether a claim is where the steps of a peer leave one: gone, alone, or beside the lock it was put back as.
fn is_step_of_a_peer(target: &Target, claim: &Claim) -> Result<bool, LeaseError> {
    let current = match look_at(&claim.path) {
        Seen::Absent => return Ok(true),
        Seen::Present(current) if claim.identity.is_of(&current) => current,
        Seen::Present(_) | Seen::Unreadable => return Ok(false),
    };
    if current.nlink() == 1 {
        return Ok(true);
    }
    let lock = stat_unless_absent(&target.lock)?;
    Ok(current.nlink() == 2 && lock.is_some_and(|lock| claim.identity.is_of(&lock)))
}

/// Removes the address a dead engine published, once it is proven to be of that engine.
fn remove_dead_rendezvous(directory: &Directory, record: &LockRecord) -> Result<(), LeaseError> {
    let path = directory.path.join(RENDEZVOUS_FILE);
    if stat_unless_absent(&path)?.is_none() {
        return Ok(());
    }
    repair_publication(
        directory,
        &Publication {
            path: &path,
            writer: Some(record.owner.pid),
            temporary_prefix: RENDEZVOUS_TEMPORARY_PREFIX,
            too_many: format!(
                "Usage engine stale rendezvous directory scan was bounded and preserved: {}",
                directory.path.display()
            ),
            ambiguous: "Usage engine interrupted rendezvous publication was ambiguous and preserved",
            alone: "Usage engine hard-linked stale rendezvous was preserved",
            unproven: "Usage engine interrupted rendezvous repair could not be validated",
        },
    )?;
    let (identity, instance_id) = read_rendezvous_owner(&path).map_err(|error| {
        error.because(format!(
            "Usage engine stale rendezvous ownership could not be validated and was preserved: {}",
            path.display()
        ))
    })?;
    if instance_id != record.instance_id {
        return Err(refusal(
            "Usage engine stale lock and rendezvous identities differ and were preserved",
            &directory.path,
        ));
    }
    let is_unchanged =
        stat_if_readable(&path).is_some_and(|current| is_private_file(&current, 1) && identity.is_of(&current));
    if is_unchanged && remove_if_unchanged(&path, identity)? {
        Ok(())
    } else {
        Err(refusal(
            "Usage engine stale rendezvous changed during recovery and was preserved",
            &path,
        ))
    }
}

/// The engine that published an address, whatever version of the protocol it spoke. The rest of the file is checked and
/// never returned, so that nothing connects to a dead engine.
fn read_rendezvous_owner(path: &Path) -> Result<(Identity, String), LeaseError> {
    let io = |error| LeaseError::io(path, error);
    let file = open_unfollowed(path).map_err(io)?;
    let opened = file.metadata().map_err(io)?;
    if !is_private_file(&opened, 1) {
        return Err(LeaseError::refused(
            "Usage engine rendezvous must be an owner-only regular file.",
        ));
    }
    if !(1..=MAX_RENDEZVOUS_BYTES).contains(&opened.len()) {
        return Err(LeaseError::refused("Usage engine rendezvous exceeds its byte limit."));
    }
    let bytes = read_measured(&file, opened.len()).map_err(io)?;
    if !is_length(&bytes, opened.len()) {
        return Err(LeaseError::refused(
            "Usage engine rendezvous changed while it was read.",
        ));
    }
    // No detail: the file holds the token of the engine.
    instance_in_rendezvous(&bytes)
        .map(|instance_id| (Identity::of(&opened), instance_id))
        .ok_or_else(|| LeaseError::refused("Usage engine rendezvous is invalid."))
}

fn instance_in_rendezvous(bytes: &[u8]) -> Option<String> {
    let value: Value = serde_json::from_slice(bytes).ok()?;
    let members = value.as_object().filter(|members| members.len() == 5)?;
    let text = |key: &str| members.get(key)?.as_str();
    let instance_id = text("instanceId").filter(|instance_id| is_instance_id(instance_id))?;
    let target_id = text("targetId")?;
    let token = text("token")?;
    let is_valid = (1..=65_535).contains(&members.get("port")?.as_u64()?)
        && members.get("protocolVersion")?.as_u64()? >= 1
        && target_id.len() == 64
        && target_id.bytes().all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
        && (32..=256).contains(&token.len())
        && token
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-'));
    is_valid.then(|| instance_id.to_owned())
}
