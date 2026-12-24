//! What the lease is made of on disk: the private directory of the store, the lock, and the files a start names after
//! itself. A file is only ever removed while it is still the one that was read.

use std::fs::{DirBuilder, File, Metadata, Permissions};
use std::io::{self, Read as _};
use std::os::unix::fs::{DirBuilderExt as _, MetadataExt as _, PermissionsExt as _};
use std::path::{Component, Path, PathBuf};

use ai_usage_platform::process::owner::{MAX_SAFE_INTEGER, Owner, is_start};

use rustix::fs::{Mode, OFlags};
use serde_json::{Value, json};
use uuid::Uuid;

use super::LeaseError;

const LOCK_SUFFIX: &str = ".engine.lock";
pub(super) const RENDEZVOUS_FILE: &str = "rendezvous.json";
pub(super) const LOCK_TEMPORARY_PREFIX: &str = ".ai-usage-engine-lock-";
pub(super) const RENDEZVOUS_TEMPORARY_PREFIX: &str = ".rendezvous-";
const TEMPORARY_SUFFIX: &str = ".tmp";
const INTENT: FileKind = FileKind {
    prefix: ".ai-usage-engine-acquire-",
    suffix: ".intent",
    description: "lock acquisition intent",
};
const CLAIM: FileKind = FileKind {
    prefix: ".ai-usage-engine-recovery-",
    suffix: ".claim",
    description: "lock recovery claim",
};

const LOCK_VERSION: u64 = 1;
pub(super) const MAX_LOCK_BYTES: u64 = 4096;
const MAX_DIRECTORY_ENTRIES: usize = 4096;

/// Which file a name stood for when it was read.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) struct Identity {
    device: u64,
    inode: u64,
}

impl Identity {
    pub(super) fn of(metadata: &Metadata) -> Self {
        Self {
            device: metadata.dev(),
            inode: metadata.ino(),
        }
    }

    pub(super) fn is_of(self, metadata: &Metadata) -> bool {
        self == Self::of(metadata)
    }
}

/// What is at a path that peers remove while this start reads it.
pub(super) enum Seen {
    /// Nothing. A name whose file has no link left is being removed, so it is nothing too.
    Absent,
    Present(Metadata),
    Unreadable,
}

pub(super) fn look_at(path: &Path) -> Seen {
    match stat_unless_absent(path) {
        Ok(None) => Seen::Absent,
        Ok(Some(metadata)) if metadata.nlink() == 0 => Seen::Absent,
        Ok(Some(metadata)) => Seen::Present(metadata),
        Err(_) => Seen::Unreadable,
    }
}

pub(super) fn is_absent(path: &Path) -> bool {
    matches!(look_at(path), Seen::Absent)
}

/// The metadata of the path itself, never of what a link points at.
pub(super) fn stat_unless_absent(path: &Path) -> Result<Option<Metadata>, LeaseError> {
    match std::fs::symlink_metadata(path) {
        Ok(metadata) => Ok(Some(metadata)),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(LeaseError::io(path, error)),
    }
}

/// The metadata of the path for a check that an error fails as well as an absence.
pub(super) fn stat_if_readable(path: &Path) -> Option<Metadata> {
    std::fs::symlink_metadata(path).ok()
}

pub(super) fn is_private(metadata: &Metadata) -> bool {
    metadata.uid() == rustix::process::getuid().as_raw() && metadata.mode() & 0o077 == 0
}

/// A file of this user alone with this many names.
pub(super) fn is_private_file(metadata: &Metadata, links: u64) -> bool {
    metadata.is_file() && metadata.nlink() == links && is_private(metadata)
}

/// Opens a file to read it, never through a link, and without waiting when it is a pipe.
pub(super) fn open_unfollowed(path: &Path) -> io::Result<File> {
    let flags = OFlags::RDONLY | OFlags::NOFOLLOW | OFlags::NONBLOCK | OFlags::CLOEXEC;
    Ok(File::from(rustix::fs::open(path, flags, Mode::empty())?))
}

/// Reads what the file held when it was measured, and one more byte if it has grown.
pub(super) fn read_measured(file: &File, length: u64) -> io::Result<Vec<u8>> {
    let mut bytes = Vec::new();
    file.take(length + 1).read_to_end(&mut bytes)?;
    Ok(bytes)
}

pub(super) fn is_length(bytes: &[u8], length: u64) -> bool {
    u64::try_from(bytes.len()) == Ok(length)
}

/// Removes the file while the name still stands for it. `false` when it does not.
pub(super) fn remove_if_unchanged(path: &Path, identity: Identity) -> Result<bool, LeaseError> {
    if !stat_if_readable(path).is_some_and(|current| current.is_file() && identity.is_of(&current)) {
        return Ok(false);
    }
    match std::fs::remove_file(path) {
        Ok(()) => Ok(true),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(false),
        Err(error) => Err(LeaseError::io(path, error)),
    }
}

/// As [`remove_if_unchanged`], for a file that must still belong to this user alone.
pub(super) fn remove_private_if_unchanged(path: &Path, identity: Identity) -> Result<bool, LeaseError> {
    if stat_if_readable(path).is_some_and(|current| is_private(&current)) {
        remove_if_unchanged(path, identity)
    } else {
        Ok(false)
    }
}

/// Removes the file of a dead owner. One that is gone was removed by a peer that found the same owner dead.
pub(super) fn remove_abandoned(path: &Path, identity: Identity) -> Result<bool, LeaseError> {
    Ok(remove_private_if_unchanged(path, identity)? || is_absent(path))
}

/// A directory of this user alone, under its one canonical path.
#[derive(Clone, Debug)]
pub(super) struct Directory {
    pub(super) path: PathBuf,
    pub(super) identity: Identity,
}

impl Directory {
    /// Makes the state directory of an engine when it is missing, and takes it back from other users when it is there.
    pub(super) fn prepare(path: &Path) -> Result<Self, LeaseError> {
        let path = resolved(path)?;
        let io = |error| LeaseError::io(&path, error);
        match DirBuilder::new().recursive(true).mode(0o700).create(&path) {
            Err(error) if error.kind() != io::ErrorKind::AlreadyExists => return Err(io(error)),
            Ok(()) | Err(_) => {}
        }
        let before = std::fs::symlink_metadata(&path).map_err(io)?;
        if !before.is_dir() || before.uid() != rustix::process::getuid().as_raw() {
            return Err(not_owned(&path));
        }
        std::fs::set_permissions(&path, Permissions::from_mode(0o700)).map_err(io)?;
        let directory = Self::inspect(&path)?.ok_or_else(|| not_owned(&path))?;
        if directory.identity == Identity::of(&before) {
            Ok(directory)
        } else {
            Err(LeaseError::refused(format!(
                "Usage engine state directory changed during validation: {}",
                path.display()
            )))
        }
    }

    /// The directory as it is. `None` when there is none.
    pub(super) fn inspect(path: &Path) -> Result<Option<Self>, LeaseError> {
        let path = resolved(path)?;
        let Some(metadata) = stat_unless_absent(&path)? else {
            return Ok(None);
        };
        if !(metadata.is_dir() && is_private(&metadata)) {
            return Err(not_owned(&path));
        }
        let canonical = std::fs::canonicalize(&path).map_err(|error| LeaseError::io(&path, error))?;
        if canonical != path {
            return Err(LeaseError::refused(format!(
                "Usage engine state directory must be canonical: {}",
                path.display()
            )));
        }
        Ok(Some(Self {
            path,
            identity: Identity::of(&metadata),
        }))
    }

    pub(super) fn require_unchanged(&self) -> Result<(), LeaseError> {
        let changed = |what: &str| {
            LeaseError::refused(format!(
                "Usage engine state directory {what} during use: {}",
                self.path.display()
            ))
        };
        let current = stat_if_readable(&self.path).ok_or_else(|| changed("disappeared"))?;
        if !(current.is_dir() && is_private(&current)) {
            return Err(not_owned(&self.path));
        }
        if self.identity.is_of(&current) {
            Ok(())
        } else {
            Err(changed("changed"))
        }
    }

    /// The names in the directory, or a refusal when it holds more than an engine would ever leave there. A name that is
    /// not UTF-8 is not the engine's.
    pub(super) fn names(&self, too_many: impl FnOnce() -> String) -> Result<Vec<String>, LeaseError> {
        self.require_unchanged()?;
        let io = |error| LeaseError::io(&self.path, error);
        let mut names = Vec::new();
        for (index, entry) in std::fs::read_dir(&self.path).map_err(io)?.enumerate() {
            if index >= MAX_DIRECTORY_ENTRIES {
                return Err(LeaseError::refused(too_many()));
            }
            if let Ok(name) = entry.map_err(io)?.file_name().into_string() {
                names.push(name);
            }
        }
        Ok(names)
    }
}

fn not_owned(path: &Path) -> LeaseError {
    LeaseError::refused(format!(
        "Usage engine state directory must be an owned directory: {}",
        path.display()
    ))
}

/// The absolute path without `.` and `..`, whatever the links on the way.
pub(super) fn resolved(path: &Path) -> Result<PathBuf, LeaseError> {
    let absolute = std::path::absolute(path).map_err(|error| LeaseError::io(path, error))?;
    let mut resolved = PathBuf::new();
    for component in absolute.components() {
        match component {
            Component::ParentDir => {
                resolved.pop();
            }
            Component::CurDir => {}
            Component::Prefix(_) | Component::RootDir | Component::Normal(_) => resolved.push(component),
        }
    }
    Ok(resolved)
}

/// The database a lease is for. Every spelling of its path leads to one lock.
#[derive(Clone, Debug)]
pub(super) struct Target {
    pub(super) database: PathBuf,
    pub(super) directory: Directory,
    pub(super) lock: PathBuf,
}

impl Target {
    /// Finds the database, which need not exist, in its directory. `None` when there is no such directory.
    pub(super) fn inspect(database: &Path) -> Result<Option<Self>, LeaseError> {
        let database = resolved(database)?;
        let (Some(parent), Some(name)) = (database.parent(), database.file_name()) else {
            return Err(unsafe_database(&database));
        };
        if stat_unless_absent(parent)?.is_none() {
            return Ok(None);
        }
        let canonical = std::fs::canonicalize(parent).map_err(|error| LeaseError::io(parent, error))?;
        let Some(directory) = Directory::inspect(&canonical)? else {
            return Ok(None);
        };
        let canonical_database = match stat_unless_absent(&database)? {
            None => directory.path.join(name),
            Some(metadata) => {
                let is_owned = metadata.uid() == rustix::process::getuid().as_raw();
                if !(metadata.is_file() && metadata.nlink() <= 1 && is_owned) {
                    return Err(unsafe_database(&database));
                }
                // A file system may answer to several spellings of one name.
                std::fs::canonicalize(&database).map_err(|error| LeaseError::io(&database, error))?
            }
        };
        Ok(Some(Self {
            lock: lock_path_of(&canonical_database),
            database: canonical_database,
            directory,
        }))
    }

    /// The part of a file name that tells the lock it is about.
    fn scope(&self) -> String {
        let mut scope = ai_usage_domain::json_output::sha256_hex(&self.lock.to_string_lossy());
        scope.truncate(16);
        scope
    }

    /// A message about the lock.
    pub(super) fn refusal(&self, message: &str) -> LeaseError {
        LeaseError::refused(format!("{message}: {}", self.lock.display()))
    }
}

pub(super) fn lock_path_of(database: &Path) -> PathBuf {
    let mut path = database.as_os_str().to_owned();
    path.push(LOCK_SUFFIX);
    PathBuf::from(path)
}

fn unsafe_database(path: &Path) -> LeaseError {
    LeaseError::refused(format!("Usage engine database path is unsafe: {}", path.display()))
}

/// What the lock says of the engine that holds it: one line of JSON.
#[derive(Clone, Debug, Eq, PartialEq)]
pub(super) struct LockRecord {
    pub(super) created_at: String,
    pub(super) database: String,
    pub(super) host: String,
    pub(super) instance_id: String,
    /// Tells this lease from any other the process may take.
    pub(super) lease_id: String,
    pub(super) owner: Owner,
    pub(super) state_directory: String,
}

impl LockRecord {
    pub(super) fn line(&self) -> String {
        let record = json!({
            "createdAt": self.created_at,
            "databasePath": self.database,
            "hostname": self.host,
            "instanceId": self.instance_id,
            "ownerId": self.lease_id,
            "pid": self.owner.pid,
            "processStartTimeTicks": self.owner.start,
            "stateDirectory": self.state_directory,
            "version": LOCK_VERSION,
        });
        format!("{}\n", ai_usage_domain::json_output::stringify(&record))
    }

    /// Reads the record, or nothing when it is incomplete, holds anything more, or is of another version.
    pub(super) fn parse(bytes: &[u8]) -> Option<Self> {
        let value: Value = serde_json::from_slice(bytes).ok()?;
        let members = value.as_object().filter(|members| members.len() == 9)?;
        let text = |key: &str| members.get(key)?.as_str().map(str::to_owned);
        let pid = members.get("pid")?.as_u64()?;
        let start = members.get("processStartTimeTicks")?;
        let start = if start.is_null() {
            None
        } else {
            Some(start.as_str().filter(|start| is_start(start))?.to_owned())
        };
        let created_at = text("createdAt")?;
        let instance_id = text("instanceId")?;
        let is_valid = members.get("version")?.as_u64() == Some(LOCK_VERSION)
            && (1..=MAX_SAFE_INTEGER).contains(&pid)
            && created_at.parse::<jiff::Timestamp>().is_ok()
            && is_instance_id(&instance_id);
        is_valid.then_some(Self {
            created_at,
            database: text("databasePath")?,
            host: text("hostname")?,
            instance_id,
            lease_id: text("ownerId")?,
            owner: Owner { pid, start },
            state_directory: text("stateDirectory")?,
        })
    }

    /// Whether the lock was taken on this host for this database. Anything else says nothing of the processes here.
    pub(super) fn is_about(&self, target: &Target) -> bool {
        self.host == host_name() && target.database.to_str() == Some(self.database.as_str())
    }
}

pub(super) fn host_name() -> String {
    rustix::system::uname().nodename().to_string_lossy().into_owned()
}

pub(super) fn is_instance_id(text: &str) -> bool {
    text.len() <= 160
        && text.starts_with(|first: char| first.is_ascii_alphanumeric())
        && text
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"._:-".contains(&byte))
}

/// A kind of file that a start names after the lock it is about and after itself.
struct FileKind {
    prefix: &'static str,
    suffix: &'static str,
    description: &'static str,
}

/// The parts of such a name, for the owner and for the order that decides between two of them.
#[derive(Clone, Debug)]
pub(super) struct Signature {
    pub(super) owner: Owner,
    pub(super) created_at_ms: i64,
}

impl FileKind {
    fn path(&self, target: &Target, signature: &Signature) -> PathBuf {
        let Self { prefix, suffix, .. } = self;
        let Signature { owner, created_at_ms } = signature;
        let start = owner.start.as_deref().unwrap_or("none");
        target.directory.path.join(format!(
            "{prefix}{}-{}-{start}-{created_at_ms}-{}{suffix}",
            target.scope(),
            owner.pid,
            Uuid::new_v4(),
        ))
    }

    /// The files of this kind that are about the lock, by name. A name that says no possible owner is refused.
    fn list(&self, target: &Target) -> Result<Vec<(PathBuf, Owner)>, LeaseError> {
        let scope = target.scope();
        let names = target.directory.names(|| {
            format!(
                "Usage engine {} scan was bounded and preserved: {}",
                self.description,
                target.lock.display()
            )
        })?;
        names
            .into_iter()
            .filter_map(|name| {
                let owner = self.owner_in(&name, &scope)?;
                Some(
                    owner
                        .map(|owner| (target.directory.path.join(&name), owner))
                        .ok_or_else(|| {
                            LeaseError::refused(format!(
                                "Usage engine {} name was invalid and preserved: {name}",
                                self.description
                            ))
                        }),
                )
            })
            .collect()
    }

    /// `None` when the name is of no such file, and `Some(None)` when its owner is impossible.
    #[expect(
        clippy::option_option,
        reason = "another file is passed over, and an impossible owner is refused"
    )]
    fn owner_in(&self, name: &str, scope: &str) -> Option<Option<Owner>> {
        let signature = strip_uuid(name.strip_prefix(self.prefix)?.strip_suffix(self.suffix)?)?;
        let mut parts = signature.split('-');
        let (named_scope, pid, start, created_at) = (parts.next()?, parts.next()?, parts.next()?, parts.next()?);
        let is_named = parts.next().is_none()
            && named_scope == scope
            && is_start(pid)
            && (start == "none" || is_start(start))
            && is_start(created_at)
            && created_at.len() <= 16;
        if !is_named {
            return None;
        }
        let is_possible = |number: &str| number.parse().is_ok_and(|number: u64| number <= MAX_SAFE_INTEGER);
        let pid = pid.parse().ok().filter(|pid| (1..=MAX_SAFE_INTEGER).contains(pid));
        Some(pid.filter(|_| is_possible(created_at)).map(|pid| Owner {
            pid,
            start: (start != "none").then(|| start.to_owned()),
        }))
    }
}

/// The path of a new file that will be linked to its final name.
pub(super) fn lock_temporary_path(directory: &Directory) -> PathBuf {
    directory.path.join(format!(
        "{LOCK_TEMPORARY_PREFIX}{}-{}{TEMPORARY_SUFFIX}",
        std::process::id(),
        Uuid::new_v4()
    ))
}

/// The process id in the name of a temporary file, or `None` when the name is of no such file.
pub(super) fn temporary_owner<'a>(name: &'a str, prefix: &str) -> Option<&'a str> {
    strip_uuid(name.strip_prefix(prefix)?.strip_suffix(TEMPORARY_SUFFIX)?).filter(|pid| is_start(pid))
}

/// Takes `-xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx` off the end.
fn strip_uuid(name: &str) -> Option<&str> {
    let at = name.len().checked_sub(37)?;
    let (rest, uuid) = name.split_at_checked(at)?;
    let is_uuid = uuid.bytes().enumerate().all(|(index, byte)| match index {
        0 | 9 | 14 | 19 | 24 => byte == b'-',
        _ => matches!(byte, b'0'..=b'9' | b'a'..=b'f'),
    });
    is_uuid.then_some(rest)
}

/// The empty file by which a start says that it is about to take the lease. A recovery waits for those of the others.
#[derive(Debug)]
pub(super) struct Intent {
    pub(super) identity: Identity,
    pub(super) owner: Owner,
    pub(super) path: PathBuf,
}

impl Intent {
    pub(super) fn create(target: &Target, signature: &Signature) -> Result<Self, LeaseError> {
        target.directory.require_unchanged()?;
        let path = INTENT.path(target, signature);
        let metadata = create_private_file(&path)
            .and_then(|file| file.metadata())
            .map_err(|error| LeaseError::io(&path, error))?;
        let intent = Self {
            identity: Identity::of(&metadata),
            owner: signature.owner.clone(),
            path,
        };
        if is_private_file(&metadata, 1) && metadata.len() == 0 {
            return Ok(intent);
        }
        let unsafe_intent = LeaseError::refused(format!(
            "Usage engine lock acquisition intent is unsafe: {}",
            intent.path.display()
        ));
        remove_if_unchanged(&intent.path, intent.identity)?;
        Err(unsafe_intent)
    }

    pub(super) fn list(target: &Target) -> Result<Vec<Self>, LeaseError> {
        let mut intents = Vec::new();
        for (path, owner) in INTENT.list(target)? {
            // A start removes its own intent whenever it gives up.
            if let Seen::Present(metadata) = look_at(&path) {
                if !(is_private_file(&metadata, 1) && metadata.len() == 0) {
                    return Err(LeaseError::refused(format!(
                        "Usage engine lock acquisition intent was suspicious and preserved: {}",
                        path.display()
                    )));
                }
                intents.push(Self {
                    identity: Identity::of(&metadata),
                    owner,
                    path,
                });
            }
        }
        Ok(intents)
    }

    /// The intents of the other starts.
    pub(super) fn list_others(&self, target: &Target) -> Result<Vec<Self>, LeaseError> {
        let mut intents = Self::list(target)?;
        intents.retain(|intent| intent.path != self.path);
        Ok(intents)
    }

    /// Removes the intent of a dead start. `false` when it changed instead.
    pub(super) fn remove_if_abandoned(&self) -> Result<bool, LeaseError> {
        if self.owner.is_live() {
            return Ok(true);
        }
        remove_abandoned(&self.path, self.identity)
    }
}

pub(super) fn create_private_file(path: &Path) -> io::Result<File> {
    use std::os::unix::fs::OpenOptionsExt as _;

    std::fs::OpenOptions::new()
        .read(true)
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(path)
}

pub(super) fn claim_path(target: &Target, signature: &Signature) -> PathBuf {
    CLAIM.path(target, signature)
}

pub(super) fn list_claim_files(target: &Target) -> Result<Vec<(PathBuf, Owner)>, LeaseError> {
    CLAIM.list(target)
}

#[cfg(test)]
mod tests {
    use super::*;

    const SCOPE: &str = "0123456789abcdef";
    const UUID: &str = "0f0e0d0c-0b0a-4908-8706-050403020100";

    fn owner_in(name: &str) -> Option<Option<Owner>> {
        CLAIM.owner_in(name, SCOPE)
    }

    #[test]
    fn a_name_says_who_made_the_file() {
        let owner = |pid, start: Option<&str>| {
            Some(Some(Owner {
                pid,
                start: start.map(str::to_owned),
            }))
        };
        let claim = |signature: &str| format!(".ai-usage-engine-recovery-{signature}-{UUID}.claim");
        assert_eq!(
            owner_in(&claim(&format!("{SCOPE}-42-987-1784109600000"))),
            owner(42, Some("987"))
        );
        assert_eq!(owner_in(&claim(&format!("{SCOPE}-42-none-0"))), owner(42, None));
        for impossible in [
            "0-1-1",
            "9007199254740992-1-1",
            "99999999999999999999999-1-1",
            "1-1-9007199254740992",
        ] {
            assert_eq!(
                owner_in(&claim(&format!("{SCOPE}-{impossible}"))),
                Some(None),
                "{impossible}"
            );
        }
        for foreign in [
            claim("fedcba9876543210-42-987-1"),
            claim(&format!("{SCOPE}-42-987")),
            claim(&format!("{SCOPE}-42-987-1-1")),
            claim(&format!("{SCOPE}-42-nine-1")),
            claim(&format!("{SCOPE}-42-987-17841096000000000")),
            format!(
                ".ai-usage-engine-recovery-{SCOPE}-42-987-1-{}.claim",
                UUID.to_uppercase()
            ),
            format!(".ai-usage-engine-acquire-{SCOPE}-42-987-1-{UUID}.intent"),
        ] {
            assert_eq!(owner_in(&foreign), None, "{foreign}");
        }
        assert_eq!(
            temporary_owner(&format!(".ai-usage-engine-lock-42-{UUID}.tmp"), LOCK_TEMPORARY_PREFIX),
            Some("42")
        );
        assert_eq!(
            temporary_owner(&format!(".rendezvous-é-{UUID}.tmp"), RENDEZVOUS_TEMPORARY_PREFIX),
            None
        );
    }

    #[test]
    fn the_order_of_two_names_is_the_one_the_typescript_engine_sees() {
        let order = ai_usage_store::text_order::TextOrder::new().unwrap();
        let mut names: Vec<String> = [
            "1-none-9", "1-9-1", "10-9-1", "2-10-1", "2-1-10", "2-1-1", "123-9-1", "12-93-1",
        ]
        .iter()
        .flat_map(|signature| {
            [UUID, "ff0e0d0c-0b0a-4908-8706-050403020100"]
                .map(|uuid| format!("/s/.ai-usage-engine-recovery-{SCOPE}-{signature}-{uuid}.claim"))
        })
        .collect();
        let mut seen_by_typescript = names.clone();
        names.sort();
        seen_by_typescript.sort_by(|left, right| order.compare(left, right));
        assert_eq!(names, seen_by_typescript);
    }

    #[test]
    fn a_record_is_read_back_and_nothing_else_is() {
        let record = LockRecord {
            created_at: "2026-07-15T10:00:00.000Z".to_owned(),
            database: "/s/usage-store.sqlite".to_owned(),
            host: "machine-one".to_owned(),
            instance_id: "engine-1".to_owned(),
            lease_id: "lease-1".to_owned(),
            owner: Owner {
                pid: 42,
                start: Some("987".to_owned()),
            },
            state_directory: "/s/engine".to_owned(),
        };
        let line = record.line();
        assert_eq!(
            line,
            "{\"createdAt\":\"2026-07-15T10:00:00.000Z\",\"databasePath\":\"/s/usage-store.sqlite\",\"hostname\":\
             \"machine-one\",\"instanceId\":\"engine-1\",\"ownerId\":\"lease-1\",\"pid\":42,\"processStartTimeTicks\":\
             \"987\",\"stateDirectory\":\"/s/engine\",\"version\":1}\n"
        );
        assert_eq!(LockRecord::parse(line.as_bytes()), Some(record));
        for (from, to) in [
            ("\"version\":1", "\"version\":2"),
            ("\"version\":1", "\"version\":1,\"more\":1"),
            (",\"version\":1", ""),
            ("\"pid\":42", "\"pid\":0"),
            ("\"pid\":42", "\"pid\":\"42\""),
            ("\"987\"", "\"9x\""),
            ("\"987\"", "987"),
            ("\"engine-1\"", "\"-engine\""),
            ("2026-07-15T10:00:00.000Z", "today"),
        ] {
            assert_eq!(LockRecord::parse(line.replace(from, to).as_bytes()), None, "{to}");
        }
    }
}
