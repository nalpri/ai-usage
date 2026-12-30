//! The one file that the person names, as `.mcp.json` of a project. Only its `mcpServers` concern this program.

use std::path::{Path, PathBuf};

use serde_json::json;

use super::document::{Document, Syntax};
use super::file::Directory;
use super::{Failure, Registered, SERVER, alone};

pub(super) fn register(path: PathBuf, state: &Path, program: &str) -> Result<Registered, Failure> {
    if !path.ends_with(".mcp.json") && !path.ends_with("mcp.json") {
        return Err(Failure::Other);
    }
    let directory = Directory::look(path.parent().ok_or(Failure::Other)?)?;
    alone(state, &directory, || {
        let mut document = Document::read(path, Syntax::Json)?;
        let servers = document.content.entry("mcpServers").or_insert_with(|| json!({}));
        let servers = servers.as_object_mut().ok_or(Failure::Other)?;
        let entry = json!({ "args": [], "command": program });
        if let Some(found) = servers.get(SERVER) {
            return Ok(if *found == entry {
                Registered::Unchanged
            } else {
                Registered::NameTaken
            });
        }
        servers.insert(SERVER.to_owned(), entry);
        document.replace(&directory, None)?;
        Ok(Registered::Created)
    })
}
