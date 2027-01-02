//! The configuration of OpenCode. It reads two files of a directory as if they were one, so both are looked at. The one
//! that is written again has to be plain JSON: nothing the person wrote may be lost.

use std::io;
use std::path::{Path, PathBuf};

use ai_usage_domain::json_output::pretty;
use serde_json::{Map, Value, json};

use super::document::{Document, Syntax};
use super::file::{Directory, Seen, look, require_writable};
use super::{
    Answer, Failure, OF_A_DIRECTORY, OF_A_WRITE, Reason, Registered, SERVER, alone, starts_the_earlier_server,
};
use crate::message::object;

const FILES: [&str; 2] = ["opencode.json", "opencode.jsonc"];

pub(super) enum Target {
    /// The first of its files that is there, or a new one.
    Directory(PathBuf),
    File(PathBuf),
}

pub(super) fn register(target: &Target, state: &Path, program: &str) -> Result<Answer, Failure> {
    let directory = match target {
        Target::Directory(directory) => directory,
        Target::File(file) if FILES.iter().any(|name| file.ends_with(name)) => file.parent().unwrap_or(file),
        Target::File(_) => return Err(Reason::UnsupportedFileName.into()),
    };
    let directory = Directory::look(directory)?;
    alone(state, &directory, || register_in(&directory, target, program))
}

fn register_in(directory: &Directory, target: &Target, program: &str) -> Result<Answer, Failure> {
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
    let [written_name, beside_name] = if is_second { [FILES[1], FILES[0]] } else { FILES };
    let mut written = Document::read(written, Syntax::Jsonc)?;
    let first_entry = entry_in(&written, program)?;
    let beside = Document::read(beside, Syntax::Jsonc)?;

    let entries = [(written_name, first_entry), (beside_name, entry_in(&beside, program)?)];
    let setting = format!("\"command\": {} in it and have it enabled", json!([program]));
    let of_open_code = |name: &str| format!("{name} of OpenCode");
    for (name, entry) in entries {
        if let Entry::Another { below } = entry {
            return Ok(Answer::name_taken(
                &of_open_code(name),
                &format!("{below}.{SERVER}"),
                &setting,
            ));
        }
    }
    let earlier = [(written_name, &written), (beside_name, &beside)]
        .into_iter()
        .find(|(_, document)| has_the_earlier_server(document))
        .map(|(name, _)| of_open_code(name));
    let answer = |registered| Answer::of(registered, earlier.as_deref(), &setting);
    if entries.iter().any(|(_, entry)| *entry == Entry::Ours) {
        return Ok(answer(Registered::Unchanged));
    }
    if !written.is_plain {
        return Err(Reason::JsoncNotRewritable.into());
    }
    let mcp = written.content.entry("mcp").or_insert_with(|| json!({}));
    mcp["servers"][SERVER] = written.exact.adopted(entry(program));
    write(&written, &beside, directory)?;
    Ok(answer(Registered::Created))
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
    Another { below: &'static str },
}

fn entry_in(document: &Document, program: &str) -> Result<Entry, Failure> {
    let mcp = part(&document.content, "mcp")?;
    let servers = mcp.map(|mcp| part(mcp, "servers")).transpose()?.flatten();
    // Older versions of OpenCode had the servers in `mcp` itself, and it still reads them there.
    let older = mcp.and_then(|mcp| mcp.get(SERVER));
    Ok(match (older, servers.and_then(|servers| servers.get(SERVER))) {
        (None, None) => Entry::Nothing,
        (None, Some(found)) if *found == entry(program) => Entry::Ours,
        (None, Some(_)) => Entry::Another { below: "mcp.servers" },
        (Some(_), _) => Entry::Another { below: "mcp" },
    })
}

/// Whether OpenCode starts the earlier server under another name, from either place.
fn has_the_earlier_server(document: &Document) -> bool {
    let mcp = document.content.get("mcp");
    let servers = mcp.and_then(|mcp| mcp.get("servers"));
    let entries = [mcp, servers]
        .into_iter()
        .flatten()
        .filter_map(Value::as_object)
        .flatten();
    entries
        .filter(|(name, entry)| *name != SERVER && entry["disabled"] != true && entry["enabled"] != false)
        .any(|(_, entry)| starts_the_earlier_server(entry))
}

/// A member that is an object, if there is one of that name.
fn part<'a>(of: &'a Map<String, Value>, name: &str) -> Result<Option<&'a Map<String, Value>>, Reason> {
    let part = of.get(name).map(|part| object(part).ok_or(Reason::MalformedDocument));
    part.transpose()
}

fn write(document: &Document, beside: &Document, directory: &Directory) -> Result<(), Failure> {
    let of_system = |error: io::Error| Failure::of_system(&error, OF_A_WRITE);
    require_writable(&directory.path).map_err(of_system)?;
    // Only OpenCode refuses to replace a read-only file in a writable directory.
    if matches!(document.seen, Seen::File(_)) {
        require_writable(&document.path).map_err(of_system)?;
    }
    document.replace(directory, Some(beside))
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;
    use std::fs;

    use super::*;

    /// What somebody else does in the directory between the reading and the writing.
    type Change = fn(&Path) -> io::Result<()>;

    const CHANGES: [(&str, Change); 3] = [
        ("the file holds something else", |directory| {
            fs::write(directory.join("opencode.json"), r#"{"theme":"x"}"#)
        }),
        ("there is another file beside it", |directory| {
            fs::write(directory.join("opencode.jsonc"), "{}")
        }),
        ("the same file is in another directory", |directory| {
            let moved = directory.with_file_name("moved");
            fs::rename(directory, &moved)?;
            fs::create_dir(directory)?;
            fs::rename(moved.join("opencode.json"), directory.join("opencode.json"))
        }),
    ];

    #[test]
    fn what_changed_since_it_was_read_stays() {
        for (about, change) in CHANGES {
            let root = tempfile::tempdir().unwrap();
            let path = root.path().canonicalize().unwrap().join("opencode");
            fs::create_dir(&path).unwrap();
            fs::write(path.join("opencode.json"), "{}").unwrap();
            let directory = Directory::look(&path).unwrap();
            let [document, beside] = FILES.map(|name| Document::read(path.join(name), Syntax::Jsonc).unwrap());

            change(&path).unwrap();
            let files = files_in(&path);
            assert!(write(&document, &beside, &directory).is_err(), "{about}");
            assert_eq!(files_in(&path), files, "{about}");
        }
    }

    fn files_in(directory: &Path) -> BTreeMap<PathBuf, String> {
        let files = directory.read_dir().unwrap().map(|entry| entry.unwrap().path());
        files
            .map(|file| (file.clone(), fs::read_to_string(file).unwrap()))
            .collect()
    }
}
