//! A client configuration read and replaced under the lock of its directory.

use std::fs::{OpenOptions, Permissions};
use std::hash::{BuildHasher as _, RandomState};
use std::io::{self, ErrorKind, Write as _};
use std::os::unix::fs::{OpenOptionsExt as _, PermissionsExt as _};
use std::path::PathBuf;

use ai_usage_domain::json_output::pretty;
use serde_json::{Map, Value, json};

use super::file::{Directory, LARGEST, Seen, look, read, require_same};
use super::{Failure, OF_A_DIRECTORY, OF_A_READ, OF_A_WRITE, Reason, jsonc};
use crate::message::object;

#[derive(Clone, Copy)]
pub(super) enum Syntax {
    Json,
    Jsonc,
}

pub(super) struct Document {
    pub(super) path: PathBuf,
    pub(super) seen: Seen,
    pub(super) content: Map<String, Value>,
    /// Without comments or trailing commas.
    pub(super) is_plain: bool,
}

impl Document {
    pub(super) fn read(path: PathBuf, syntax: Syntax) -> Result<Self, Failure> {
        let seen = look(&path).map_err(|error| Failure::of_system(&error, OF_A_DIRECTORY))?;
        let (content, is_plain) = match seen {
            Seen::Nothing => (json!({}), true),
            Seen::SomethingElse => return Err(Reason::TargetNotRegularFile.into()),
            Seen::File(file) if file.size > LARGEST => return Err(Reason::TargetTooLarge.into()),
            Seen::File(file) => {
                let text = read(&path, file).map_err(|error| Failure::of_system(&error, OF_A_READ))?;
                match serde_json::from_slice(&text) {
                    Ok(content) => (content, true),
                    Err(_) => match syntax {
                        Syntax::Json => return Err(Reason::MalformedDocument.into()),
                        Syntax::Jsonc => (jsonc::read(&text).ok_or(Reason::MalformedDocument)?, false),
                    },
                }
            }
        };
        let content = object(&content).ok_or(Reason::MalformedDocument)?.clone();
        Ok(Self {
            path,
            seen,
            content,
            is_plain,
        })
    }

    /// Writes beside the target and gives it the name at the end, after checking every file that was read.
    pub(super) fn replace(&self, directory: &Directory, beside: Option<&Self>) -> Result<(), Failure> {
        let of_system = |error: io::Error| Failure::of_system(&error, OF_A_WRITE);
        let mode = match self.seen {
            Seen::File(file) => file.mode,
            Seen::Nothing | Seen::SomethingElse => 0o600,
        };
        let name = self.path.file_name().unwrap_or_default().to_string_lossy();
        let temporary = format!(".{name}.{:016x}.tmp", RandomState::new().hash_one(name.as_bytes()));
        let temporary = directory.path.join(temporary);
        let mut options = OpenOptions::new();
        let created = options.write(true).create_new(true).mode(mode).open(&temporary);
        let mut file = created.map_err(of_system)?;
        let mut replace = || {
            // The umask may have taken some of it.
            file.set_permissions(Permissions::from_mode(mode))?;
            file.write_all(format!("{}\n", pretty(&self.content)).as_bytes())?;
            file.sync_all()?;
            directory.require_same()?;
            require_same(&self.path, self.seen)?;
            if let Some(beside) = beside {
                require_same(&beside.path, beside.seen)?;
            }
            std::fs::rename(&temporary, &self.path)
        };
        let Err(failure) = replace() else {
            return Ok(());
        };
        match std::fs::remove_file(&temporary) {
            Err(error) if error.kind() != ErrorKind::NotFound => Err(Failure::TemporaryFileLeft),
            _ => Err(of_system(failure)),
        }
    }
}
