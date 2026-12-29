//! A single document from the operator. Read one extra byte to tell a full request from a longer one.
use super::DelegationError;
use ai_usage_config::paths::resolve_from;
use ai_usage_domain::json_input;
use ai_usage_work::delegation::request::{NoRequest, Request};
use rustix::fs::{Mode, OFlags, open};
use serde_json::{Map, Value};
use std::fs::File;
use std::io::{self, Read};
use std::os::fd::AsFd as _;
use std::path::Path;

const MAX_BYTES: u64 = 64 * 1024;

pub(super) fn read(directory: &Path, source: &str) -> Result<Map<String, Value>, DelegationError> {
    if std::env::var_os("AI_USAGE_DELEGATION_DEPTH").is_some() {
        return Err(DelegationError::Recursive);
    }
    let bytes = if source == "-" {
        // Do not let the standard input buffer read past the one byte we need.
        let input = io::stdin()
            .as_fd()
            .try_clone_to_owned()
            .map_err(|_| DelegationError::Document)?;
        bounded(File::from(input)).map_err(|_| DelegationError::Document)?
    } else {
        let path = resolve_from(directory, Path::new(source));
        file(&path).map_err(|_| DelegationError::File(source.to_owned()))?
    };
    parse(&bytes)
}

fn file(path: &Path) -> io::Result<Vec<u8>> {
    // Check the opened descriptor. Even a FIFO put in its place during open must not block.
    let flags = OFlags::RDONLY | OFlags::NOFOLLOW | OFlags::NONBLOCK | OFlags::CLOEXEC | OFlags::NOCTTY;
    let file = File::from(open(path, flags, Mode::empty())?);
    if !file.metadata()?.is_file() {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    bounded(file)
}

fn bounded(reader: impl Read) -> io::Result<Vec<u8>> {
    let mut bytes = Vec::new();
    reader.take(MAX_BYTES + 1).read_to_end(&mut bytes)?;
    Ok(bytes)
}

fn parse(bytes: &[u8]) -> Result<Map<String, Value>, DelegationError> {
    if bytes.len() as u64 > MAX_BYTES {
        return Err(DelegationError::Large);
    }
    let bytes = bytes.strip_prefix(b"\xef\xbb\xbf").unwrap_or(bytes);
    let text = std::str::from_utf8(bytes).map_err(|_| DelegationError::Document)?;
    // The deepest request fields are scalar. Ignore the contents of deeper, invalid fields.
    let document = json_input::down_to(text, 5).map_err(|_| DelegationError::Document)?;
    let request = Request::read(&document).map_err(|error| match error {
        NoRequest::UnsupportedAction(reason) => DelegationError::Action(reason),
        NoRequest::UnsupportedScope(reason) => DelegationError::Scope(reason),
        NoRequest::Invalid(issues) => {
            let mut message = String::new();
            for issue in issues {
                let field = if issue.path.is_empty() { "request" } else { &issue.path };
                message.push_str(&format!("\n  {field}: {}", issue.reason));
            }
            DelegationError::Invalid(message)
        }
    })?;
    let Value::Object(object) = request.to_value() else {
        return Err(DelegationError::Document);
    };
    Ok(object)
}
