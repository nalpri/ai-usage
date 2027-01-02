//! The one file that the person names, as `.mcp.json` of a project. Only its `mcpServers` concern this program.

use std::path::{Path, PathBuf};

use ai_usage_domain::json_input::is_out_of_range;
use serde_json::{Value, json};

use super::document::{Document, Syntax};
use super::file::Directory;
use super::{Answer, Failure, Registered, SERVER, alone, starts_the_earlier_server};

pub(super) fn register(path: PathBuf, state: &Path, program: &str) -> Result<Answer, Failure> {
    let file = [".mcp.json", "mcp.json"].into_iter().find(|name| path.ends_with(name));
    let file = file.ok_or(Failure::Other)?;
    let directory = Directory::look(path.parent().ok_or(Failure::Other)?)?;
    alone(state, &directory, || {
        let mut document = Document::read(path, Syntax::Json)?;
        let servers = document.content.entry("mcpServers").or_insert_with(|| json!({}));
        let servers = Some(servers).filter(|servers| !is_out_of_range(servers));
        let servers = servers.and_then(Value::as_object_mut).ok_or(Failure::Other)?;
        let entry = json!({ "args": [], "command": program });
        let setting = format!("\"command\": {} and \"args\": [] in it", entry["command"]);
        let has_earlier = servers
            .iter()
            .any(|(name, server)| name != SERVER && starts_the_earlier_server(server));
        let answer = |registered| Answer::of(registered, has_earlier.then_some(file), &setting);
        if let Some(found) = servers.get(SERVER) {
            return Ok(if *found == entry {
                answer(Registered::Unchanged)
            } else {
                Answer::name_taken(file, &format!("mcpServers.{SERVER}"), &setting)
            });
        }
        servers.insert(SERVER.to_owned(), document.exact.adopted(entry));
        document.replace(&directory, None)?;
        Ok(answer(Registered::Created))
    })
}
