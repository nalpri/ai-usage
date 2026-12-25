//! Which folder was open where a conversation was held.
//!
//! Cursor has a directory for each folder that it opened, with a file that names the folder and a database that lists its
//! conversations. A window without a folder has no such file, and one with several folders or with a remote one names none
//! of this machine.

use std::collections::HashMap;
use std::path::Path;

use ai_usage_domain::json_input;
use ai_usage_domain::text_order::TextOrder;
use rusqlite::Connection;
use rusqlite::types::ValueRef;
use serde_json::Value;
use tokio_util::sync::CancellationToken;
use url::Url;

use crate::claude_sessions::fields::{some_text, text};
use crate::foreign_database::{self, Unread};
use crate::input::{HistoryFault, list};
use crate::small_files::text_of;
use crate::warning::CollectionWarning;

/// There are dozens on the machine of a developer.
const MOST_FOLDERS: usize = 512;
const MOST_BYTES_OF_A_NAME: u64 = 64 * 1024;
const CONVERSATIONS: &str = "SELECT value FROM ItemTable WHERE key = 'composer.composerData'";
/// A list, and the objects in it.
const LEVELS: usize = 2;

#[derive(Debug, Default)]
pub(super) struct Folders {
    /// Those in which a conversation was held.
    pub(super) paths: Vec<String>,
    /// Which one of them it was. A path can be long, and there can be many conversations.
    pub(super) of_conversations: HashMap<String, usize>,
    /// Says how many there are, when some are not looked at.
    pub(super) beyond: Option<String>,
    pub(super) unread: Vec<CollectionWarning>,
}

impl Folders {
    /// Those below `storage`, for the conversations that the database of Cursor knows. One that cannot be read costs its
    /// conversations the name of their project, and nothing else.
    pub(super) fn below(
        storage: &Path,
        is_known: &impl Fn(&str) -> bool,
        cancellation: &CancellationToken,
    ) -> Result<Self, Unread> {
        let mut folders = Self::default();
        let directories = match list(storage) {
            Ok(entries) => entries.into_iter().filter(|(_, metadata)| metadata.is_dir()),
            Err(fault) => {
                folders.miss("readDir", storage, &fault);
                return Ok(folders);
            }
        };
        let mut names: Vec<String> = directories.map(|(name, _)| name).collect();
        let order = TextOrder::new().map_err(HistoryFault::from)?;
        names.sort_by(|left, right| order.compare(left, right));
        if names.len() > MOST_FOLDERS {
            let beyond = format!(
                "{} has {} folders, of which the first {MOST_FOLDERS} were looked at",
                storage.display(),
                names.len()
            );
            folders.beyond = Some(beyond);
        }
        for name in names.into_iter().take(MOST_FOLDERS) {
            folders.add(&storage.join(name), is_known, cancellation)?;
        }
        Ok(folders)
    }

    fn miss(&mut self, operation: &'static str, path: &Path, reason: &dyn std::fmt::Display) {
        self.unread.push(CollectionWarning {
            operation,
            detail: format!("{}: {reason}", path.display()),
            ..CollectionWarning::default()
        });
    }

    fn add(
        &mut self,
        directory: &Path,
        is_known: &impl Fn(&str) -> bool,
        cancellation: &CancellationToken,
    ) -> Result<(), Unread> {
        let (description, database) = (directory.join("workspace.json"), directory.join("state.vscdb"));
        if !(description.exists() && database.exists()) {
            return Ok(());
        }
        let folder = match text_of(&description, MOST_BYTES_OF_A_NAME) {
            Ok(description) => folder_in(&description),
            Err(fault) => {
                self.miss("readText", &description, &fault);
                return Ok(());
            }
        };
        let Some(folder) = folder else {
            return Ok(());
        };
        // The first folder that names a conversation is the one.
        let is_wanted = |id: &str| is_known(id) && !self.of_conversations.contains_key(id);
        let look = |connection: &_| conversations_in(connection, &is_wanted);
        match foreign_database::read(&database, cancellation, look) {
            Ok(conversations) => {
                if !conversations.is_empty() {
                    let of_this_one = conversations.into_iter().map(|id| (id, self.paths.len()));
                    self.of_conversations.extend(of_this_one);
                    self.paths.push(folder);
                }
            }
            Err(Unread::Cancelled) => return Err(Unread::Cancelled),
            Err(unread) => self.miss(unread.operation(), &database, &unread),
        }
        Ok(())
    }
}

/// The ids in the list that the database of a folder has, of those that are wanted.
fn conversations_in(connection: &Connection, is_wanted: &impl Fn(&str) -> bool) -> Result<Vec<String>, Unread> {
    let mut conversations = Vec::new();
    let mut statement = connection.prepare(CONVERSATIONS)?;
    let mut rows = statement.query(())?;
    while let Some(row) = rows.next()? {
        let value = row.get_ref(0)?;
        // Unlike those of the conversations, the bytes of this one are taken for a text.
        let list = match value {
            ValueRef::Blob(bytes) => String::from_utf8_lossy(bytes.strip_prefix(b"\xef\xbb\xbf").unwrap_or(bytes)),
            ValueRef::Null | ValueRef::Integer(_) | ValueRef::Real(_) | ValueRef::Text(_) => {
                foreign_database::text(value).unwrap_or_default()
            }
        };
        let Ok(list) = json_input::members(&list, &["allComposers"], LEVELS) else {
            continue;
        };
        let listed = list.get("allComposers").and_then(Value::as_array);
        let ids = listed
            .into_iter()
            .flatten()
            .filter_map(|listed| some_text(listed, "composerId"))
            .filter(|id| is_wanted(id));
        conversations.extend(ids.map(str::to_owned));
    }
    Ok(conversations)
}

/// The path of the folder that a window was opened for.
fn folder_in(description: &str) -> Option<String> {
    let description = json_input::members(description, &["folder"], 0).ok()?;
    let address = Url::parse(text(&description, "folder")?).ok()?;
    let is_here = address.scheme() == "file" && address.host().is_none();
    let path = address.path();
    // A name cannot hold what separates names.
    if !is_here || path.to_ascii_lowercase().contains("%2f") {
        return None;
    }
    decoded(path).filter(|path| !path.is_empty())
}

/// The path that an address spells. What only looks like the code of a byte stays as it is.
fn decoded(path: &str) -> Option<String> {
    let mut bytes = Vec::with_capacity(path.len());
    let mut rest = path.as_bytes();
    while let Some((first, after)) = rest.split_first() {
        let code = after.get(..2).filter(|_| *first == b'%').and_then(byte_of);
        bytes.push(code.unwrap_or(*first));
        rest = if code.is_some() { after.get(2..)? } else { after };
    }
    String::from_utf8(bytes).ok()
}

fn byte_of(digits: &[u8]) -> Option<u8> {
    let mut byte = [0];
    hex::decode_to_slice(digits, &mut byte).ok()?;
    Some(byte[0])
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    /// What `fileURLToPath(new URL(address))` gives in Bun 1.4.4, on Linux. Three kinds differ, and Cursor writes none of
    /// them: `file:///C|/x` is `/C:/x` there, `file:////x` is `//x`, and `file:///work/C:/..` is `/work/`.
    #[test]
    fn an_address_spells_a_path_of_this_machine_or_none() {
        for (address, expected) in [
            ("file:///work/a", Some("/work/a")),
            ("file:///work/a/", Some("/work/a/")),
            ("file:///", Some("/")),
            ("file:", Some("/")),
            ("file:/work/a", Some("/work/a")),
            ("file:work/a", Some("/work/a")),
            ("FILE:///Work/A", Some("/Work/A")),
            (" file:///work/a ", Some("/work/a")),
            ("file:///work/100%", Some("/work/100%")),
            ("file:///work/100%25", Some("/work/100%")),
            ("file:///work/%2", Some("/work/%2")),
            ("file:///work/%zz%+1", Some("/work/%zz%+1")),
            ("file:///work/a%2Fb", None),
            ("file:///work/a%2fb", None),
            ("file:///work/%FF", None),
            ("file:///work/%C3", None),
            ("file:///work/caf%C3%A9", Some("/work/café")),
            ("file:///work/café", Some("/work/café")),
            ("file:///work/a%00b", Some("/work/a\0b")),
            ("file://localhost/work/a", Some("/work/a")),
            ("file://LOCALHOST/work/a", Some("/work/a")),
            ("file://host/work/a", None),
            ("file://127.0.0.1/work", None),
            ("file://[::1]/x", None),
            ("file://a b/x", None),
            ("file:///C:/Users/a", Some("/C:/Users/a")),
            ("file:///c%3A/Users/a", Some("/c:/Users/a")),
            ("file:///work/../a", Some("/a")),
            ("file:///work/./a/..", Some("/work/")),
            ("file:///work/%2E%2E/a", Some("/a")),
            ("file:///work/a?x#y", Some("/work/a")),
            ("file:///work/a%3Fx%23y", Some("/work/a?x#y")),
            ("file:///work\\a", Some("/work/a")),
            ("file:///work/%5Ca", Some("/work/\\a")),
            ("file:///work/a\nb", Some("/work/ab")),
            ("file:///work//a//", Some("/work//a//")),
            ("vscode-remote://x/work", None),
            ("/work/a", None),
            ("", None),
        ] {
            let description = json!({ "folder": address }).to_string();
            assert_eq!(folder_in(&description).as_deref(), expected, "{address}");
        }
        for description in ["{}", r#"{"folder":7}"#, r#"{"workspace":"file:///a"}"#, "[]", "{", ""] {
            assert_eq!(folder_in(description), None, "{description}");
        }
    }
}
