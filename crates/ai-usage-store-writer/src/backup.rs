//! Copies of a store that can be put back in its place (ADR 0094).
//!
//! `VACUUM INTO` reads the store in one transaction, so a copy holds one state of it, also while an engine writes. The
//! copy is private from its first byte. It is written under a partial name, synced, checked, and only then gets its
//! own name. The manifest comes last: a copy without one was never finished.

use std::fs::{self, File, OpenOptions};
use std::io::{self, Read as _, Write as _};
use std::os::unix::fs::{MetadataExt as _, OpenOptionsExt as _};
use std::path::{Path, PathBuf};

use ai_usage_platform::clock::Clock;
use ai_usage_store::private_files::{PRIVATE_DIRECTORY_MODE, PRIVATE_FILE_MODE, PrivateFileError, metadata_of};
use ai_usage_store::schema::version_of;
use ai_usage_store::{StoreError, StoreErrorReason, StoreFailure, connect_read_only, json};
use jiff::Timestamp;
use rusqlite::Connection;
use serde::Serialize;
use sha2::{Digest as _, Sha256};

use crate::private_store::{create_directories, set_mode, sync_directory};

const BACKUP: &str = "backupUsageStore";
const DIGEST_CHUNK_BYTES: usize = 1024 * 1024;
const STORE_KEY_LENGTH: usize = 16;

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
    pub bytes: u64,
    pub sha256: String,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum BackupKind {
    Manual,
}

impl BackupKind {
    const fn as_str(self) -> &'static str {
        match self {
            Self::Manual => "manual",
        }
    }
}

/// Copies the store into `directory`, whatever the version of its schema, and checks the whole copy.
///
/// It takes no lease and only reads the store, so it may run beside an engine. The directory is made when it is missing.
/// One that is there must be a directory of this user, closed to everyone else, or the reason is `invalid-input`.
pub fn back_up(database: &Path, directory: &Path, clock: &Clock) -> Result<StoreBackup, StoreError> {
    let copy = || {
        let source = connect_read_only_after(database, || prepare_destination(directory))?;
        write_copy(&source, database, directory, clock.now())
    };
    copy().map_err(|failure| StoreError::reading(BACKUP, database, failure))
}

/// A missing store is told before the destination is made.
fn connect_read_only_after(
    database: &Path,
    prepare: impl FnOnce() -> Result<(), StoreFailure>,
) -> Result<Connection, StoreFailure> {
    if metadata_of(database)?.is_some() {
        prepare()?;
    }
    connect_read_only(database)
}

fn prepare_destination(directory: &Path) -> Result<(), StoreFailure> {
    let Some(metadata) = metadata_of(directory)? else {
        create_directories(directory, |created| {
            let parent = created.parent().unwrap_or(Path::new("/"));
            sync(parent)
        })?;
        return Ok(set_mode(directory, PRIVATE_DIRECTORY_MODE)?);
    };
    if !metadata.is_dir() {
        return Err(refused("The backup destination is not a directory."));
    }
    if metadata.uid() != rustix::process::getuid().as_raw() || metadata.mode() & 0o7777 != PRIVATE_DIRECTORY_MODE {
        return Err(refused(
            "The backup destination must be owned by the current user and owner-only.",
        ));
    }
    Ok(())
}

fn write_copy(
    source: &Connection,
    database: &Path,
    directory: &Path,
    now: Timestamp,
) -> Result<StoreBackup, StoreFailure> {
    let kind = BackupKind::Manual;
    let source_schema_version = version_of(source)?;
    let created_at = format!("{now:.3}");
    let stem = format!(
        "usage-store-{}-schema{source_schema_version}-{}",
        created_at.replace(['-', ':', '.'], ""),
        kind.as_str()
    );
    let file = format!("{stem}.sqlite");
    let partial = directory.join(format!("{stem}.{}.partial", store_key_of(database)));
    let copy = directory.join(&file);
    let manifest_file = directory.join(format!("{stem}.json"));

    let mut created = CreatedFiles::default();
    let write = || {
        // An empty file keeps the name. The checked copy takes its place.
        created.create(&copy)?;
        created.create(&partial)?;
        source.execute("VACUUM INTO ?", [text_of(&partial)?])?;
        sync(&partial)?;
        check_copy(source, &partial, source_schema_version)?;
        let (bytes, sha256) = digest_of(&partial).map_err(|error| PrivateFileError::io(&partial, error))?;
        fs::rename(&partial, &copy).map_err(|error| PrivateFileError::io(&partial, error))?;
        sync(directory)?;
        let manifest = BackupManifest {
            kind,
            created_at,
            source_schema_version,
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

/// The files of one attempt, which go again when it fails.
#[derive(Default)]
struct CreatedFiles(Vec<PathBuf>);

impl CreatedFiles {
    /// Makes an empty private file. Another file is never written over.
    fn create(&mut self, path: &Path) -> Result<File, StoreFailure> {
        match OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(PRIVATE_FILE_MODE)
            .open(path)
        {
            Ok(file) => {
                self.0.push(path.to_path_buf());
                Ok(file)
            }
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {
                Err(refused("A backup file of the same name already exists."))
            }
            Err(error) => Err(PrivateFileError::io(path, error).into()),
        }
    }

    /// The last one goes first: the manifest never stands beside a copy that is gone.
    fn remove_after(self, failure: StoreFailure) -> StoreFailure {
        let left: Vec<String> = self
            .0
            .iter()
            .rev()
            .filter_map(|path| match fs::remove_file(path) {
                Err(error) if error.kind() != io::ErrorKind::NotFound => Some(format!("{}: {error}", path.display())),
                Ok(()) | Err(_) => None,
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

/// Reads the copy as a database of its own.
fn check_copy(source: &Connection, copy: &Path, expected_version: i64) -> Result<(), StoreFailure> {
    source.execute("ATTACH DATABASE ? AS backup_copy", [text_of(copy)?])?;
    let check = || {
        let verdicts: Vec<String> = source
            .prepare("PRAGMA backup_copy.integrity_check")?
            .query_map([], |row| row.get(0))?
            .collect::<Result<_, _>>()?;
        if verdicts != ["ok"] {
            return Err(failed("The backup copy failed its integrity_check."));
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
    let name = database.file_name().unwrap_or_default().to_string_lossy();
    let mut key = json::sha256_hex(&name);
    key.truncate(STORE_KEY_LENGTH);
    key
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

fn failed(message: &str) -> StoreFailure {
    StoreFailure::stated(StoreErrorReason::StorageFailure, message)
}
