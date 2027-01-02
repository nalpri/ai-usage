//! Copies of a store that can be put back in its place (ADR 0094).
//!
//! `VACUUM INTO` reads the store in one transaction, so a copy holds one state of it, also while an engine writes. The
//! copy is private from its first byte. It is written under a partial name, synced, checked, and only then gets its
//! own name. The manifest comes last: a copy without one was never finished.
//!
//! An operator asks for a manual copy. The other kind is made by the program, before it changes a store of an older
//! version. No copy is ever deleted by the program.

use std::fs::{self, File, OpenOptions};
use std::io::{self, Read as _, Write as _};
use std::os::unix::fs::{MetadataExt as _, OpenOptionsExt as _};
use std::path::{Component, Path, PathBuf};
use std::time::Duration;

use ai_usage_domain::json_output::{sha256_hex, stringify};
use ai_usage_platform::clock::Clock;
use ai_usage_store::private_files::{
    PRIVATE_DIRECTORY_MODE, PRIVATE_FILE_MODE, PrivateFileError, StoreIdentity, absolute, metadata_of, require_held,
};
use ai_usage_store::schema::{USAGE_STORE_SCHEMA_VERSION, has_table, version_of};
use ai_usage_store::{StoreError, StoreErrorReason, StoreFailure, connect_read_only, require_present};
use jiff::{SignedDuration, Timestamp};
use rusqlite::types::ValueRef;
use rusqlite::{Connection, Row};
use serde::Serialize;
use serde_json::{Map, Value, json};
use sha2::{Digest as _, Sha256};

use crate::private_store::{create_directories, set_mode, sync_directory};
use crate::quota::read_instant;

const BACKUP: &str = "backupUsageStore";
const DIGEST_CHUNK_BYTES: usize = 1024 * 1024;
const STORE_KEY_LENGTH: usize = 16;

/// So many copies before one and the same migration in a day mean that it keeps failing. Another would only fill the disk.
const MAX_SNAPSHOTS: usize = 3;
const SNAPSHOT_WINDOW: SignedDuration = SignedDuration::from_hours(24);
const MAX_SNAPSHOT_NAMES: i64 = 1000;
const MAX_DIRECTORY_ENTRIES: usize = 10_000;
const MAX_MANIFEST_BYTES: u64 = 4096;
/// As long as the writer waits.
const SNAPSHOT_BUSY_TIMEOUT: Duration = Duration::from_secs(5);

/// A finished copy.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct StoreBackup {
    /// The name of the copy in its directory. The manifest has the same name with `.json` for `.sqlite`.
    pub file: String,
    pub manifest: BackupManifest,
}

/// What stands beside a copy. It holds no path.
#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupManifest {
    pub kind: BackupKind,
    pub created_at: String,
    pub source_schema_version: i64,
    /// Tells the migration that followed from another one. Only a copy from before a migration has it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub migration_digest: Option<String>,
    /// The version that migration brings the store to.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub target_schema_version: Option<i64>,
    pub bytes: u64,
    pub sha256: String,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum BackupKind {
    Manual,
    PreMigration,
}

impl BackupKind {
    const fn as_str(self) -> &'static str {
        match self {
            Self::Manual => "manual",
            Self::PreMigration => "pre-migration",
        }
    }
}

/// Copies the store into `directory`, whatever the version of its schema, and checks the whole copy.
///
/// It takes no lease and only reads the store, so it may run beside an engine. The directory is made when it is missing.
/// One that is there must be a directory of this user, closed to everyone else, or the reason is `invalid-input`. So it
/// is for a path with `..` in it, which can lead elsewhere once a part of it is made.
pub fn back_up(database: &Path, directory: &Path, clock: &Clock) -> Result<StoreBackup, StoreError> {
    let copy = || {
        // A missing store is told before the destination is made.
        require_present(database)?;
        let directory = prepare_destination(&absolute(directory)?)?;
        let source = connect_read_only(database)?;
        write_copy(&source, database, &directory, clock.now(), None)
    };
    copy().map_err(|failure| StoreError::reading(BACKUP, database, failure))
}

fn prepare_destination(directory: &Path) -> Result<PathBuf, StoreFailure> {
    if directory.components().any(|part| part == Component::ParentDir) {
        return Err(refused("The backup destination must not lead through `..`."));
    }
    let is_made = metadata_of(directory)?.is_none()
        && create_directories(directory, |created| sync(created.parent().unwrap_or(Path::new("/"))))?;
    if is_made {
        set_mode(directory, PRIVATE_DIRECTORY_MODE)?;
    }
    let metadata = fs::symlink_metadata(directory).map_err(|error| PrivateFileError::io(directory, error))?;
    if !metadata.is_dir() {
        return Err(refused("The backup destination is not a directory."));
    }
    if metadata.uid() != rustix::process::getuid().as_raw() || metadata.mode() & 0o7777 != PRIVATE_DIRECTORY_MODE {
        return Err(refused(
            "The backup destination must be owned by the current user and owner-only.",
        ));
    }
    without_links(directory)
}

/// The same directory, reached through no link. The connection to the store follows none, and neither does it in
/// `VACUUM INTO` and `ATTACH`.
fn without_links(directory: &Path) -> Result<PathBuf, StoreFailure> {
    Ok(directory
        .canonicalize()
        .map_err(|error| PrivateFileError::io(directory, error))?)
}

/// Copies the store as it was before a migration that is not committed yet, into `backups/pre-migration` beside it.
///
/// The transaction of the migration keeps every other writer out meanwhile, and this reads through a connection of its
/// own, which sees only what was committed. `changed_by` names the steps that found work.
///
/// `held` are the files that the migration changes. When something else came to their path, the copy would be of that, or
/// nobody would find the store at its place: it fails, and so must the migration.
pub(crate) fn snapshot_before_migration(
    database: &Path,
    held: StoreIdentity,
    changed_by: &[&str],
    now: Timestamp,
) -> Result<(), StoreFailure> {
    let snapshot = || {
        require_held(database, held)?;
        let directory = prepare_snapshot_directory(database)?;
        let source = connect_read_only(database)?;
        source.busy_timeout(SNAPSHOT_BUSY_TIMEOUT)?;
        let digest = migration_digest(&source, database, changed_by)?;
        // This first read opened the write-ahead log. From here on, the connection keeps the files it has.
        require_held(database, held)?;
        let names = names_in(&directory)?;
        remove_abandoned_copies(&directory, &names, &store_key_of(database))?;
        refuse_repeated_migration(&directory, &names, &digest, now)?;
        write_copy(&source, database, &directory, now, Some(digest))?;
        require_held(database, held)?;
        Ok(())
    };
    snapshot().map_err(|failure: StoreFailure| {
        StoreFailure::stated(
            StoreErrorReason::MigrationFailure,
            format!("The pre-migration snapshot failed: {failure}"),
        )
    })
}

/// `backups` may be there with copies of the operator, so its mode is left alone. The directory in it is ours.
fn prepare_snapshot_directory(database: &Path) -> Result<PathBuf, StoreFailure> {
    let backups = database.parent().unwrap_or(Path::new(".")).join("backups");
    let snapshots = backups.join("pre-migration");
    for (directory, name) in [(&backups, "backups"), (&snapshots, "pre-migration")] {
        match metadata_of(directory)? {
            None => {
                create_directories(directory, |created| sync(created.parent().unwrap_or(Path::new("/"))))?;
            }
            Some(metadata) if metadata.is_dir() && metadata.uid() == rustix::process::getuid().as_raw() => {}
            Some(_) => {
                return Err(failed(format!(
                    "The {name} directory beside the usage store is unsafe."
                )));
            }
        }
    }
    set_mode(&snapshots, PRIVATE_DIRECTORY_MODE)?;
    without_links(&snapshots)
}

/// Two migrations are the same when the same steps were about to change the same store in the same state. A migration
/// that failed leaves all three as they were, and one that succeeded does not.
fn migration_digest(source: &Connection, database: &Path, changed_by: &[&str]) -> Result<String, StoreFailure> {
    let schema: Vec<Value> = source
        .prepare("SELECT type, name, tbl_name, sql FROM sqlite_schema ORDER BY type, name")?
        .query_map([], |row| members_of(row, ["type", "name", "tbl_name", "sql"]))?
        .collect::<Result<_, _>>()?;
    let markers: Vec<Value> = if has_table(source, "usage_store_metadata")? {
        source
            .prepare("SELECT key, value FROM usage_store_metadata WHERE key LIKE 'migration.%' ORDER BY key")?
            .query_map([], |row| members_of(row, ["key", "value"]))?
            .collect::<Result<_, _>>()?
    } else {
        Vec::new()
    };
    Ok(sha256_hex(&stringify(&json!({
        "markers": markers,
        "schema": schema,
        "sourceSchemaVersion": source_version_of(source)?,
        "steps": changed_by,
        "store": name_of(database),
        "targetSchemaVersion": USAGE_STORE_SCHEMA_VERSION,
    }))))
}

/// The first columns of a row as an object, with each value as the TypeScript application writes it: SQLite keeps what it
/// is given, also where a column asks for a whole number.
fn members_of<const COUNT: usize>(row: &Row<'_>, names: [&str; COUNT]) -> Result<Value, rusqlite::Error> {
    let mut members = Map::new();
    for (column, name) in names.into_iter().enumerate() {
        let value = match row.get_ref(column)? {
            ValueRef::Null => Value::Null,
            ValueRef::Integer(number) => number.into(),
            ValueRef::Real(number) => number.into(),
            ValueRef::Text(text) => String::from_utf8_lossy(text).into(),
            ValueRef::Blob(bytes) => {
                let bytes = bytes.iter().enumerate();
                Value::Object(bytes.map(|(place, byte)| (place.to_string(), (*byte).into())).collect())
            }
        };
        members.insert(name.to_owned(), value);
    }
    Ok(Value::Object(members))
}

/// The version of the store that is copied. SQLite keeps a negative one, which is none, and which no name of a copy has.
fn source_version_of(source: &Connection) -> Result<i64, StoreFailure> {
    let version = version_of(source)?;
    if version < 0 {
        return Err(failed("SQLite returned an invalid user_version."));
    }
    Ok(version)
}

fn names_in(directory: &Path) -> Result<Vec<String>, StoreFailure> {
    let read = || -> io::Result<Vec<String>> {
        fs::read_dir(directory)?
            // One more than are allowed is enough to tell.
            .take(MAX_DIRECTORY_ENTRIES + 1)
            .map(|entry| Ok(entry?.file_name().to_string_lossy().into_owned()))
            .collect()
    };
    let names = read().map_err(|error| PrivateFileError::io(directory, error))?;
    if names.len() > MAX_DIRECTORY_ENTRIES {
        return Err(failed(
            "The pre-migration snapshot directory holds too many entries to inspect.",
        ));
    }
    Ok(names)
}

/// Removes what a start left that was killed while it copied this store: the partial copy, and the empty file that kept
/// its name. Only one start at a time migrates a store, so nobody writes them any more. Those of another store stay.
fn remove_abandoned_copies(directory: &Path, names: &[String], store_key: &str) -> Result<(), StoreFailure> {
    for name in names {
        let Some((stem, key)) = name.strip_suffix(".partial").and_then(|name| name.rsplit_once('.')) else {
            continue;
        };
        if key != store_key || !is_snapshot_stem(stem) {
            continue;
        }
        let kept_name = directory.join(format!("{stem}.sqlite"));
        let is_empty = metadata_of(&kept_name)?.is_some_and(|metadata| metadata.is_file() && metadata.len() == 0);
        // The empty file goes first: cut short here, the next start still finds it through the partial copy.
        if is_empty && metadata_of(&directory.join(format!("{stem}.json")))?.is_none() {
            fs::remove_file(&kept_name).map_err(|error| PrivateFileError::io(&kept_name, error))?;
        }
        let partial = directory.join(name);
        fs::remove_file(&partial).map_err(|error| PrivateFileError::io(&partial, error))?;
    }
    Ok(())
}

fn refuse_repeated_migration(
    directory: &Path,
    names: &[String],
    digest: &str,
    now: Timestamp,
) -> Result<(), StoreFailure> {
    let since = now.as_millisecond().saturating_sub(SNAPSHOT_WINDOW.as_secs() * 1000);
    let recent = names
        .iter()
        .filter(|name| name.strip_suffix(".json").is_some_and(is_snapshot_stem))
        .filter(|name| made_before(&directory.join(name), digest).is_some_and(|created_at| created_at > since))
        .count();
    if recent < MAX_SNAPSHOTS {
        return Ok(());
    }
    Err(failed(format!(
        "Pre-migration snapshot limit reached: {recent} snapshots of this migration in the last 24 hours; inspect the \
         store before starting again."
    )))
}

/// When the copy of a manifest was made, if it is one from before this migration. Any other file is none.
fn made_before(manifest: &Path, digest: &str) -> Option<i64> {
    let metadata = metadata_of(manifest).ok()??;
    if !metadata.is_file() || metadata.len() > MAX_MANIFEST_BYTES {
        return None;
    }
    let manifest: Value = serde_json::from_slice(&fs::read(manifest).ok()?).ok()?;
    let text = |member: &str| manifest.get(member).and_then(Value::as_str);
    let is_same = text("kind") == Some(BackupKind::PreMigration.as_str()) && text("migrationDigest") == Some(digest);
    text("createdAt").filter(|_| is_same).and_then(read_instant)
}

/// `usage-store-20260715T100000000Z-schema4-pre-migration`
fn is_snapshot_stem(stem: &str) -> bool {
    let is_digits = |text: &str| !text.is_empty() && text.bytes().all(|byte| byte.is_ascii_digit());
    stem.strip_prefix("usage-store-")
        .and_then(|stem| stem.strip_suffix("-pre-migration"))
        .and_then(|stem| stem.split_once("Z-schema"))
        .filter(|(_, version)| is_digits(version))
        .and_then(|(created_at, _)| created_at.split_once('T'))
        .is_some_and(|(day, time)| day.len() == 8 && time.len() == 9 && is_digits(day) && is_digits(time))
}

fn write_copy(
    source: &Connection,
    database: &Path,
    directory: &Path,
    now: Timestamp,
    migration_digest: Option<String>,
) -> Result<StoreBackup, StoreFailure> {
    let source_schema_version = source_version_of(source)?;
    let mut created = CreatedFiles::default();
    let (kind, (created_at, stem)) = if migration_digest.is_some() {
        let kind = BackupKind::PreMigration;
        (
            kind,
            created.keep_free_name(directory, kind, source_schema_version, now)?,
        )
    } else {
        let kind = BackupKind::Manual;
        (kind, created.keep_name(directory, kind, source_schema_version, now)?)
    };
    let file = format!("{stem}.sqlite");
    let partial = directory.join(format!("{stem}.{}.partial", store_key_of(database)));
    let copy = directory.join(&file);
    let manifest_file = directory.join(format!("{stem}.json"));
    let write = || {
        created.create(&partial)?;
        source.execute("VACUUM INTO ?", [text_of(&partial)?])?;
        sync(&partial)?;
        check_copy(source, &partial, kind, source_schema_version)?;
        let (bytes, sha256) = digest_of(&partial).map_err(|error| PrivateFileError::io(&partial, error))?;
        created.put_in_place(&partial, &copy)?;
        sync(directory)?;
        let manifest = BackupManifest {
            kind,
            created_at,
            source_schema_version,
            target_schema_version: migration_digest.is_some().then_some(USAGE_STORE_SCHEMA_VERSION),
            migration_digest,
            bytes,
            sha256,
        };
        let mut output = created.create(&manifest_file)?;
        write_manifest(&mut output, &manifest).map_err(|error| PrivateFileError::io(&manifest_file, error))?;
        sync(directory)?;
        Ok(manifest)
    };
    match write() {
        Ok(manifest) => Ok(StoreBackup { file, manifest }),
        Err(failure) => Err(created.remove_after(failure)),
    }
}

const NAME_IS_TAKEN: &str = "A backup file of the same name already exists.";

/// The files of one attempt, which go again when it fails. Each is known by its device and inode: when the directory was
/// replaced meanwhile, another file has its name.
#[derive(Default)]
struct CreatedFiles(Vec<(PathBuf, (u64, u64))>);

impl CreatedFiles {
    /// Keeps the name of a copy with an empty file, whose place the checked copy takes. The name says when it was made.
    fn keep_name(
        &mut self,
        directory: &Path,
        kind: BackupKind,
        source_schema_version: i64,
        now: Timestamp,
    ) -> Result<(String, String), StoreFailure> {
        let created_at = format!("{now:.3}");
        let stem = format!(
            "usage-store-{}-schema{source_schema_version}-{}",
            created_at.replace(['-', ':', '.'], ""),
            kind.as_str()
        );
        self.create(&directory.join(format!("{stem}.sqlite")))?;
        Ok((created_at, stem))
    }

    /// Keeps the first name from this millisecond on that neither a copy nor a manifest has: a migration must not fail
    /// because two stores share a directory.
    fn keep_free_name(
        &mut self,
        directory: &Path,
        kind: BackupKind,
        source_schema_version: i64,
        now: Timestamp,
    ) -> Result<(String, String), StoreFailure> {
        for later in 0..MAX_SNAPSHOT_NAMES {
            let now = now
                .checked_add(SignedDuration::from_millis(later))
                .map_err(|error| failed(error.to_string()))?;
            let (created_at, stem) = match self.keep_name(directory, kind, source_schema_version, now) {
                Err(StoreFailure::Stated {
                    reason: StoreErrorReason::InvalidInput,
                    ..
                }) => continue,
                kept => kept?,
            };
            if metadata_of(&directory.join(format!("{stem}.json")))?.is_none() {
                return Ok((created_at, stem));
            }
            self.give_back_last()?;
        }
        Err(refused(NAME_IS_TAKEN))
    }

    fn give_back_last(&mut self) -> Result<(), StoreFailure> {
        match self.0.pop() {
            Some((path, identity)) => {
                remove_if_ours(&path, identity).map_err(|error| PrivateFileError::io(&path, error).into())
            }
            None => Ok(()),
        }
    }

    /// Moves a file of ours to the name that was kept for it.
    fn put_in_place(&mut self, from: &Path, kept: &Path) -> Result<(), StoreFailure> {
        fs::rename(from, kept).map_err(|error| PrivateFileError::io(from, error))?;
        // The file that kept the name is gone, and the one that has it now goes when this fails.
        self.0.retain(|(path, _)| path != kept);
        if let Some((path, _)) = self.0.iter_mut().find(|(path, _)| path == from) {
            *path = kept.to_path_buf();
        }
        Ok(())
    }

    /// Makes an empty private file. Another file is never written over.
    fn create(&mut self, path: &Path) -> Result<File, StoreFailure> {
        match OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(PRIVATE_FILE_MODE)
            .open(path)
        {
            Ok(file) => {
                let metadata = file.metadata().map_err(|error| PrivateFileError::io(path, error))?;
                self.0.push((path.to_path_buf(), (metadata.dev(), metadata.ino())));
                Ok(file)
            }
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => Err(refused(NAME_IS_TAKEN)),
            Err(error) => Err(PrivateFileError::io(path, error).into()),
        }
    }

    /// The last one goes first: the manifest never stands beside a copy that is gone.
    fn remove_after(self, failure: StoreFailure) -> StoreFailure {
        let left: Vec<String> = self
            .0
            .iter()
            .rev()
            .filter_map(|(path, identity)| {
                let failure = remove_if_ours(path, *identity).err()?;
                Some(format!("{}: {failure}", path.display()))
            })
            .collect();
        if left.is_empty() {
            return failure;
        }
        StoreFailure::stated(
            StoreErrorReason::StorageFailure,
            format!(
                "{failure}. A failed store backup could not be removed: {}",
                left.join(", ")
            ),
        )
    }
}

fn remove_if_ours(path: &Path, (device, inode): (u64, u64)) -> io::Result<()> {
    let removed = fs::symlink_metadata(path).and_then(|metadata| {
        if (metadata.dev(), metadata.ino()) == (device, inode) {
            fs::remove_file(path)
        } else {
            Ok(())
        }
    });
    match removed {
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
        removed => removed,
    }
}

/// Reads the copy as a database of its own. A start waits for the check of a snapshot, so that one is the shorter.
fn check_copy(source: &Connection, copy: &Path, kind: BackupKind, expected_version: i64) -> Result<(), StoreFailure> {
    let name = match kind {
        BackupKind::Manual => "integrity_check",
        BackupKind::PreMigration => "quick_check",
    };
    source.execute("ATTACH DATABASE ? AS backup_copy", [text_of(copy)?])?;
    let check = || {
        let verdicts: Vec<String> = source
            .prepare(&format!("PRAGMA backup_copy.{name}"))?
            .query_map([], |row| row.get(0))?
            .collect::<Result<_, _>>()?;
        if verdicts != ["ok"] {
            return Err(failed(format!("The backup copy failed its {name}.")));
        }
        let has_tables = source
            .prepare("SELECT 1 FROM backup_copy.sqlite_schema WHERE type = 'table'")?
            .exists([])?;
        if !has_tables {
            return Err(failed("The backup copy has no table."));
        }
        let version: i64 = source.query_row("PRAGMA backup_copy.user_version", [], |row| row.get(0))?;
        if version != expected_version {
            return Err(failed(
                "The backup copy does not carry the schema version of its source.",
            ));
        }
        Ok(())
    };
    let checked = check();
    source.execute_batch("DETACH DATABASE backup_copy")?;
    checked
}

fn digest_of(path: &Path) -> io::Result<(u64, String)> {
    let mut file = File::open(path)?;
    let mut hash = Sha256::new();
    let mut chunk = vec![0; DIGEST_CHUNK_BYTES];
    let mut bytes = 0;
    loop {
        let length = file.read(&mut chunk)?;
        if length == 0 {
            return Ok((bytes, hex::encode(hash.finalize())));
        }
        hash.update(chunk.get(..length).unwrap_or_default());
        bytes += u64::try_from(length).map_err(io::Error::other)?;
    }
}

fn write_manifest(output: &mut File, manifest: &BackupManifest) -> io::Result<()> {
    serde_json::to_writer_pretty(&mut *output, manifest)?;
    output.write_all(b"\n")?;
    output.sync_all()
}

/// Tells the partial copies of one store from those of another in the same directory, without writing a path.
fn store_key_of(database: &Path) -> String {
    let mut key = sha256_hex(&name_of(database));
    key.truncate(STORE_KEY_LENGTH);
    key
}

fn name_of(database: &Path) -> String {
    database.file_name().unwrap_or_default().to_string_lossy().into_owned()
}

/// Syncs a file or a directory. A backup is finished only once its directory is durable.
fn sync(path: &Path) -> Result<(), PrivateFileError> {
    sync_directory(path).map_err(|error| PrivateFileError::io(path, error))
}

fn text_of(path: &Path) -> Result<&str, StoreFailure> {
    path.to_str()
        .ok_or_else(|| refused("The path of the backup destination is not UTF-8."))
}

fn refused(message: &str) -> StoreFailure {
    StoreFailure::stated(StoreErrorReason::InvalidInput, message)
}

fn failed(message: impl Into<String>) -> StoreFailure {
    StoreFailure::stated(StoreErrorReason::StorageFailure, message)
}

#[cfg(test)]
mod tests {
    use rusqlite::Connection;
    use tempfile::TempDir;

    use super::*;
    use crate::StoreWriter;
    use crate::private_store::watched::synced_by;

    fn store_in(directory: &TempDir) -> (PathBuf, PathBuf, Clock) {
        let root = directory.path().canonicalize().unwrap();
        set_mode(&root, PRIVATE_DIRECTORY_MODE).unwrap();
        let database = root.join("store/usage.sqlite");
        let clock = Clock::from_environment().unwrap();
        StoreWriter::open(&database, &clock).unwrap().quiesce().unwrap();
        (root, database, clock)
    }

    fn is_partial(path: &Path) -> bool {
        path.extension().is_some_and(|extension| extension == "partial")
    }

    /// The copy first, while it has no name that anybody would take for a copy, then the directory with its name, and
    /// then the one with the manifest.
    #[test]
    fn a_copy_is_told_as_done_once_a_power_loss_cannot_take_it() {
        let directory = TempDir::new().unwrap();
        let (root, database, clock) = store_in(&directory);
        let destination = root.join("one/two");
        let (copied, synced) = synced_by(|_| false, || back_up(&database, &destination, &clock));
        copied.unwrap();
        let [first, second, copy, named, described] = <[PathBuf; 5]>::try_from(synced).unwrap();
        assert_eq!([first, second], [root.clone(), root.join("one")]);
        assert!(is_partial(&copy) && copy.starts_with(&destination), "{copy:?}");
        assert_eq!([named, described], [destination.clone(), destination]);
    }

    #[test]
    fn a_copy_that_could_not_be_synced_is_no_copy() {
        let is_directory = |path: &Path| path.ends_with("copies");
        for fails in [is_partial, is_directory] {
            let directory = TempDir::new().unwrap();
            let (root, database, clock) = store_in(&directory);
            let destination = root.join("copies");
            let (copied, _) = synced_by(fails, || back_up(&database, &destination, &clock));
            let refused = copied.unwrap_err().to_string();
            assert!(refused.contains("the disk is gone"), "{refused}");
            assert_eq!(names_in(&destination).unwrap(), [""; 0]);
        }
    }

    /// There is no way back from a migration but this copy.
    #[test]
    fn a_store_is_migrated_once_its_copy_outlives_a_power_loss() {
        let version = |database: &Path| -> i64 {
            let store = Connection::open(database).unwrap();
            store.query_row("PRAGMA user_version", [], |row| row.get(0)).unwrap()
        };
        let directory = TempDir::new().unwrap();
        let (_, database, clock) = store_in(&directory);
        let store = database.parent().unwrap().to_path_buf();
        let older = Connection::open(&database).unwrap();
        older.pragma_update(None, "user_version", 4).unwrap();
        drop(older);
        let copies = store.join("backups/pre-migration");

        let (opened, _) = synced_by(is_partial, || StoreWriter::open(&database, &clock));
        assert_eq!(opened.unwrap_err().reason(), StoreErrorReason::MigrationFailure);
        assert_eq!(version(&database), 4);
        assert_eq!(names_in(&copies).unwrap(), [""; 0]);

        fs::remove_dir_all(store.join("backups")).unwrap();
        let (opened, synced) = synced_by(|_| false, || StoreWriter::open(&database, &clock));
        opened.unwrap();
        let [above, backups, copy, named, described] = <[PathBuf; 5]>::try_from(synced).unwrap();
        assert_eq!([above, backups], [store.clone(), store.join("backups")]);
        assert!(is_partial(&copy) && copy.starts_with(&copies), "{copy:?}");
        assert_eq!([named, described], [copies.clone(), copies]);
        assert_eq!(version(&database), USAGE_STORE_SCHEMA_VERSION);
    }

    /// The directory can be replaced meanwhile, by one that holds a finished copy of the same name.
    #[test]
    fn a_failed_copy_takes_only_its_own_files_with_it() {
        let directory = tempfile::TempDir::new().unwrap();
        let at = |name: &str| directory.path().join(name);
        let mut created = CreatedFiles::default();
        for name in ["kept", "partial", "replaced", "gone"] {
            drop(created.create(&at(name)).unwrap());
        }
        created.put_in_place(&at("partial"), &at("kept")).unwrap();
        fs::remove_file(at("gone")).unwrap();
        fs::write(at("another"), "a finished copy").unwrap();
        fs::rename(at("another"), at("replaced")).unwrap();

        assert_eq!(created.remove_after(failed("Why.")).to_string(), "Why.");
        assert_eq!(names_in(directory.path()).unwrap(), ["replaced"]);
        assert_eq!(fs::read_to_string(at("replaced")).unwrap(), "a finished copy");
    }
}
