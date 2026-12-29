//! The configuration of OpenCode. It reads two files of a directory as if they were one, so both are looked at. The one
//! that is written again has to be plain JSON: nothing the person wrote may be lost.

use std::fs::{OpenOptions, Permissions};
use std::hash::{BuildHasher as _, RandomState};
use std::io::{self, ErrorKind, Write as _};
use std::os::unix::fs::{OpenOptionsExt as _, PermissionsExt as _};
use std::path::{Path, PathBuf};

use ai_usage_domain::json_output::pretty;
use serde_json::{Map, Value, json};

use super::file::{Directory, LARGEST, Seen, look, read, require_same};
use super::{Failure, OF_A_DIRECTORY, OF_A_READ, OF_A_WRITE, Reason, Registered, SERVER, jsonc, lock};
use crate::message::object;

const FILES: [&str; 2] = ["opencode.json", "opencode.jsonc"];

pub(super) enum Target {
    /// The first of its files that is there, or a new one.
    Directory(PathBuf),
    File(PathBuf),
}

pub(super) fn register(target: &Target, state: &Path, program: &str) -> Result<Registered, Failure> {
    let directory = match target {
        Target::Directory(directory) => directory,
        Target::File(file) if FILES.iter().any(|name| file.ends_with(name)) => file.parent().unwrap_or(file),
        Target::File(_) => return Err(Reason::UnsupportedFileName.into()),
    };
    let directory = Directory::look(directory)?;
    let _lock = lock(state)?;
    directory.require_same()?;

    let [first, second] = FILES.map(|name| directory.path.join(name));
    let is_there = |file: &Path| {
        let seen = look(file).map_err(|error| Failure::of_system(&error, OF_A_DIRECTORY));
        seen.map(|seen| seen != Seen::Nothing)
    };
    let is_second = match target {
        Target::Directory(_) => !is_there(&first)? && is_there(&second)?,
        Target::File(file) => *file == second,
    };
    let (written, beside) = if is_second { (second, first) } else { (first, second) };
    let mut written = Document::read(written, program)?;
    let beside = Document::read(beside, program)?;

    let entries = [written.entry, beside.entry];
    if entries.contains(&Entry::Another) {
        return Ok(Registered::NameTaken);
    }
    if entries.contains(&Entry::Ours) {
        return Ok(Registered::Unchanged);
    }
    if !written.is_plain {
        return Err(Reason::JsoncNotRewritable.into());
    }
    let mcp = written.content.entry("mcp").or_insert_with(|| json!({}));
    mcp["servers"][SERVER] = entry(program);
    write(&written, &beside, &directory)?;
    Ok(Registered::Created)
}

/// The entry in a configuration of its own, to be copied from there.
pub(super) fn entry_alone(program: &str) -> String {
    let document = Map::from_iter([("mcp".to_owned(), json!({ "servers": { SERVER: entry(program) } }))]);
    format!("{}\n", pretty(&document))
}

fn entry(program: &str) -> Value {
    json!({ "type": "local", "command": [program] })
}

/// What a document has under the name of this server.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum Entry {
    Nothing,
    Ours,
    Another,
}

struct Document {
    path: PathBuf,
    seen: Seen,
    content: Map<String, Value>,
    entry: Entry,
    /// Without comments or trailing commas.
    is_plain: bool,
}

impl Document {
    fn read(path: PathBuf, program: &str) -> Result<Self, Failure> {
        let seen = look(&path).map_err(|error| Failure::of_system(&error, OF_A_DIRECTORY))?;
        let (content, is_plain) = match seen {
            Seen::Nothing => (json!({}), true),
            Seen::SomethingElse => return Err(Reason::TargetNotRegularFile.into()),
            Seen::File(file) if file.size > LARGEST => return Err(Reason::TargetTooLarge.into()),
            Seen::File(file) => {
                let text = read(&path, file).map_err(|error| Failure::of_system(&error, OF_A_READ))?;
                match serde_json::from_slice(&text) {
                    Ok(content) => (content, true),
                    Err(_) => (jsonc::read(&text).ok_or(Reason::MalformedDocument)?, false),
                }
            }
        };
        let content = object(&content).ok_or(Reason::MalformedDocument)?;
        let mcp = part(content, "mcp")?;
        let servers = mcp.map(|mcp| part(mcp, "servers")).transpose()?.flatten();
        // Older versions of OpenCode had the servers in `mcp` itself, and it still reads them there.
        let older = mcp.and_then(|mcp| mcp.get(SERVER));
        let entry = match (older, servers.and_then(|servers| servers.get(SERVER))) {
            (None, None) => Entry::Nothing,
            (None, Some(found)) if *found == entry(program) => Entry::Ours,
            _ => Entry::Another,
        };
        Ok(Self {
            path,
            seen,
            content: content.clone(),
            entry,
            is_plain,
        })
    }
}

/// A member that is an object, if there is one of that name.
fn part<'a>(of: &'a Map<String, Value>, name: &str) -> Result<Option<&'a Map<String, Value>>, Reason> {
    let part = of.get(name).map(|part| object(part).ok_or(Reason::MalformedDocument));
    part.transpose()
}

/// Writes the document beside its place and gives it the name at the end, so that nobody finds a part of it there.
fn write(document: &Document, beside: &Document, directory: &Directory) -> Result<(), Failure> {
    let of_system = |error: &io::Error| Failure::of_system(error, OF_A_WRITE);
    let mode = match document.seen {
        Seen::File(file) => {
            // The name can be given away even if the file is closed to writing. Whoever closed it does not want that.
            let opened = OpenOptions::new().write(true).open(&document.path);
            opened.map_err(|error| of_system(&error))?;
            file.mode
        }
        Seen::Nothing | Seen::SomethingElse => 0o600,
    };
    let name = document.path.file_name().unwrap_or_default().to_string_lossy();
    let temporary = format!(".{name}.{:016x}.tmp", RandomState::new().hash_one(name.as_bytes()));
    let temporary = directory.path.join(temporary);
    let mut options = OpenOptions::new();
    let created = options.write(true).create_new(true).mode(mode).open(&temporary);
    let mut file = created.map_err(|error| of_system(&error))?;
    let mut replace = || {
        // The umask may have taken some of it.
        file.set_permissions(Permissions::from_mode(mode))?;
        file.write_all(format!("{}\n", pretty(&document.content)).as_bytes())?;
        file.sync_all()?;
        directory.require_same()?;
        require_same(&document.path, document.seen)?;
        require_same(&beside.path, beside.seen)?;
        std::fs::rename(&temporary, &document.path)
    };
    let Err(failure) = replace() else {
        return Ok(());
    };
    match std::fs::remove_file(&temporary) {
        Err(error) if error.kind() != ErrorKind::NotFound => Err(Failure::TemporaryFileLeft),
        _ => Err(of_system(&failure)),
    }
}
