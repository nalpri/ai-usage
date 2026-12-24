//! Where the clone that holds the folder of a Session came from: the Rust counterpart of `readLocalGitRepository` in
//! `packages/local-machine/src/local-git.ts`. OpenCode does not say it.

use std::collections::HashMap;
use std::io::Read as _;
use std::path::{Component, Path, PathBuf};
use std::sync::{Arc, LazyLock};

use ai_usage_domain::instant::Instant;
use regex::Regex;
use serde_json::{Value, json};

use crate::input::{HistoryFault, OpenFile, database_path};
use crate::pattern::pattern;
use crate::session_vcs;

/// The directories above a folder that are looked at.
const MAX_PARENTS: usize = 32;
const MAX_CONFIG_BYTES: u64 = 64 * 1024;

/// The repositories of now, each looked for once. A folder may be gone, moved or cloned again since the Session.
#[derive(Default)]
pub(super) struct Repositories(HashMap<String, Option<Arc<Value>>>);

impl Repositories {
    pub(super) fn look_at(&mut self, folder: &str) {
        if !self.0.contains_key(folder) {
            self.0.insert(folder.to_owned(), versions_of(folder).map(Arc::new));
        }
    }

    /// What a row says of the folder, once it was looked at.
    pub(super) fn of(&self, folder: &str) -> Option<Value> {
        self.0.get(folder)?.as_deref().cloned()
    }
}

fn versions_of(folder: &str) -> Option<Value> {
    let remote = remote_of(folder)?;
    let mut versions = session_vcs::recorded(&json!({ "repository_url": remote }), Instant::from_ms(0)?);
    let repository = versions
        .get_mut("repository")
        .filter(|repository| repository.is_object())?;
    // It is the one of the folder now. The Session did not say it.
    repository["provenance"] = "local-derived".into();
    Some(versions)
}

/// From the nearest `.git` that is a directory: a linked worktree has none, and its remotes are the ones of the checkout.
fn remote_of(folder: &str) -> Option<String> {
    if !folder.starts_with('/') || folder.contains('\0') {
        return None;
    }
    for directory in resolved(Path::new(folder)).ancestors().take(MAX_PARENTS + 1) {
        let git = directory.join(".git");
        if !git.symlink_metadata().is_ok_and(|metadata| metadata.is_dir()) {
            continue;
        }
        if let Ok(config) = text_of(&git.join("config")) {
            return origin_in(&config);
        }
    }
    None
}

/// The address of `origin` in the configuration of a repository. It is empty when it has none.
fn origin_in(config: &str) -> Option<String> {
    static REMOTE: LazyLock<Regex> = LazyLock::new(|| pattern(r#"^\s*\[remote\s+"([^"]+)"\]\s*$"#));
    static ENTRY: LazyLock<Regex> =
        LazyLock::new(|| pattern(r"^\s*([A-Za-z][A-Za-z0-9-]*)\s*=\s*([^\n\r\u{2028}\u{2029}]*?)\s*$"));
    let mut is_origin = false;
    for line in config.split('\n') {
        if let Some(remote) = REMOTE.captures(line) {
            is_origin = remote.get(1).is_some_and(|name| name.as_str() == "origin");
        } else if ai_usage_domain::text::trimmed(line).starts_with('[') {
            is_origin = false;
        } else if let Some(entry) = ENTRY.captures(line).filter(|_| is_origin)
            && let (Some(name), Some(address)) = (entry.get(1), entry.get(2))
            && name.as_str().eq_ignore_ascii_case("url")
        {
            return Some(address.as_str().to_owned());
        }
    }
    None
}

/// The text of a configuration. The directory that holds it may be a link, and the file may not.
fn text_of(path: &Path) -> Result<String, HistoryFault> {
    let path = database_path(path)?;
    let opened = OpenFile::open(&path, MAX_CONFIG_BYTES)?;
    let mut bytes = Vec::new();
    // It may have grown since it was measured.
    let read = (&opened.file).take(MAX_CONFIG_BYTES + 1).read_to_end(&mut bytes)?;
    if u64::try_from(read).is_ok_and(|read| read > MAX_CONFIG_BYTES) {
        return Err(HistoryFault::TooLarge(MAX_CONFIG_BYTES));
    }
    opened.is_still_at(&path)?;
    let text = String::from_utf8(bytes).map_err(|_| HistoryFault::NotUtf8)?;
    Ok(text.strip_prefix('\u{feff}').map(str::to_owned).unwrap_or(text))
}

/// By its text only: the links on the way are not followed, for they may lead elsewhere since.
fn resolved(path: &Path) -> PathBuf {
    let mut resolved = PathBuf::from("/");
    for component in path.components() {
        match component {
            Component::Normal(name) => resolved.push(name),
            Component::ParentDir => {
                resolved.pop();
            }
            Component::CurDir | Component::RootDir | Component::Prefix(_) => {}
        }
    }
    resolved
}
