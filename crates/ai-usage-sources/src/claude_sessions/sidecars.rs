//! The files that Claude Code writes beside a transcript, one for each agent that the Session started.
//!
//! For `<session>.jsonl` they are `<session>/subagents/agent-<id>.meta.json`, and in `workflows/<run>/` below that for the
//! agents of a workflow. They name the call that started the agent, which its result may not do.

use std::ffi::OsStr;
use std::fs::Metadata;
use std::io;
use std::os::unix::ffi::OsStrExt as _;
use std::os::unix::fs::MetadataExt as _;
use std::path::{Path, PathBuf};

use ai_usage_domain::text_order::TextOrder;
use sha2::{Digest as _, Sha256};
use tokio_util::sync::CancellationToken;

use super::fields::object_in;
use super::record::label;
use crate::small_files::text_of;

const MAX_FILES: usize = 512;
const MAX_WORKFLOW_RUNS: usize = 64;
const MAX_FILE_BYTES: u64 = 64 * 1024;
const MAX_AGENT_ID_BYTES: usize = 512;
const MAX_RUN_ID_BYTES: usize = 128;
const AGENT_PREFIX: &str = "agent-";
const SIDECAR_SUFFIX: &str = ".meta.json";

/// The files that are there, before any of them is read.
#[derive(Default)]
pub(super) struct SidecarFiles {
    files: Vec<SidecarFile>,
    /// The files that are too many, and the directories that cannot be listed.
    unlisted: u64,
    has_directory: bool,
}

struct SidecarFile {
    path: PathBuf,
    agent: String,
    workflow_run: Option<String>,
    metadata: Metadata,
}

/// What they say.
#[derive(Default)]
pub(super) struct Sidecars {
    pub(super) read: Vec<Sidecar>,
    pub(super) unreadable: u64,
}

pub(super) struct Sidecar {
    pub(super) description: Option<String>,
    pub(super) agent_type: Option<String>,
    pub(super) agent: String,
    /// The call of a tool that started the agent.
    pub(super) call: Option<String>,
    pub(super) workflow_run: Option<String>,
}

/// The Session of an agent is the one of its transcript, `agent-<id>.jsonl`. Elsewhere the agent has only its id.
pub(super) fn agent_session_id(agent: &str) -> String {
    if agent.starts_with(AGENT_PREFIX) {
        agent.to_owned()
    } else {
        format!("{AGENT_PREFIX}{agent}")
    }
}

/// Whether the transcript is the one of an agent, which has no files beside it.
pub(super) fn is_agent(session_id: &str) -> bool {
    session_id.starts_with(AGENT_PREFIX)
}

impl SidecarFiles {
    /// `transcript` is the path of a file whose name ends in `.jsonl`.
    pub(super) fn beside(transcript: &Path, order: &TextOrder) -> Self {
        let name = transcript.file_name().unwrap_or_default().as_bytes();
        let stem = OsStr::from_bytes(name.strip_suffix(b".jsonl").unwrap_or(name));
        // The name may be nothing but dots, which a path takes for something else than a name with an extension.
        let session = transcript.with_file_name(stem);
        let directory = session.join("subagents");
        // In the directory of the Session, a link that leads nowhere is seen. Behind a link to that directory it is not.
        let is_listed = !stem.is_empty() && !session.is_symlink();
        if !(directory.exists() || (is_listed && directory.is_symlink())) {
            return Self::default();
        }
        Self::listed(&directory, order)
    }

    /// `directory` was there. It is counted as not listed when it is there no more.
    pub(super) fn listed(directory: &Path, order: &TextOrder) -> Self {
        let mut found = Self {
            has_directory: true,
            ..Self::default()
        };
        let Ok(entries) = entries_of(directory, order) else {
            found.unlisted = 1;
            return found;
        };
        found.add(directory, &entries, None);
        let is_workflows = |(name, metadata): &(String, Metadata)| name == "workflows" && metadata.is_dir();
        if entries.iter().any(is_workflows) {
            found.add_workflows(&directory.join("workflows"), order);
        }
        let too_many = found.files.len().saturating_sub(MAX_FILES);
        found.unlisted += too_many as u64;
        found.files.truncate(MAX_FILES);
        found
    }

    fn add_workflows(&mut self, directory: &Path, order: &TextOrder) {
        let Ok(mut runs) = entries_of(directory, order) else {
            self.unlisted += 1;
            return;
        };
        runs.retain(|(name, metadata)| metadata.is_dir() && is_safe_id(name, MAX_RUN_ID_BYTES));
        self.unlisted += runs.len().saturating_sub(MAX_WORKFLOW_RUNS) as u64;
        for (run, _) in runs.into_iter().take(MAX_WORKFLOW_RUNS) {
            let directory = directory.join(&run);
            match entries_of(&directory, order) {
                Ok(entries) => self.add(&directory, &entries, Some(&run)),
                Err(_) => self.unlisted += 1,
            }
        }
    }

    fn add(&mut self, directory: &Path, entries: &[(String, Metadata)], workflow_run: Option<&str>) {
        let files = entries.iter().filter(|(_, metadata)| metadata.is_file());
        self.files.extend(files.filter_map(|(name, metadata)| {
            let agent = name.strip_prefix(AGENT_PREFIX)?.strip_suffix(SIDECAR_SUFFIX)?;
            Some(SidecarFile {
                path: directory.join(name),
                agent: agent.to_owned(),
                workflow_run: workflow_run.map(str::to_owned),
                metadata: metadata.clone(),
            })
        }));
    }

    /// Another one as soon as one of the files changes, comes or goes.
    pub(super) fn digest(&self) -> String {
        if !self.has_directory {
            return String::new();
        }
        let mut digest = Sha256::new();
        digest.update(self.unlisted.to_le_bytes());
        for SidecarFile { path, metadata, .. } in &self.files {
            let (size, inode) = (metadata.size(), metadata.ino());
            let (modified, modified_rest) = (metadata.mtime(), metadata.mtime_nsec());
            let (changed, changed_rest) = (metadata.ctime(), metadata.ctime_nsec());
            // No path holds the character that ends it.
            digest.update(path.as_os_str().as_encoded_bytes());
            digest.update(format!(
                "\0{size} {inode} {modified} {modified_rest} {changed} {changed_rest}\n"
            ));
        }
        hex::encode(digest.finalize())
    }

    pub(super) fn read(&self, cancel: &CancellationToken) -> Option<Sidecars> {
        let mut sidecars = Sidecars {
            read: Vec::new(),
            unreadable: self.unlisted,
        };
        for file in &self.files {
            if cancel.is_cancelled() {
                return None;
            }
            match file.read() {
                Some(sidecar) => sidecars.read.push(sidecar),
                None => sidecars.unreadable += 1,
            }
        }
        Some(sidecars)
    }
}

impl Sidecars {
    /// The agent that a call started, by the last file that says so.
    pub(super) fn started_by(&self, call: &str) -> Option<&str> {
        let started = |sidecar: &&Sidecar| sidecar.call.as_deref() == Some(call);
        self.read.iter().rfind(started).map(|sidecar| sidecar.agent.as_str())
    }

    pub(super) fn of_workflow(&self, run: Option<&str>) -> impl Iterator<Item = &Sidecar> {
        let of_run = move |sidecar: &&Sidecar| run.is_some() && sidecar.workflow_run.as_deref() == run;
        self.read.iter().filter(of_run)
    }
}

impl SidecarFile {
    fn read(&self) -> Option<Sidecar> {
        if !is_safe_id(&self.agent, MAX_AGENT_ID_BYTES) {
            return None;
        }
        let said = object_in(&text_of(&self.path, MAX_FILE_BYTES).ok()?)?;
        Some(Sidecar {
            description: label(&said, "description").map(|l| l.text),
            agent_type: label(&said, "agentType").map(|l| l.text),
            agent: self.agent.clone(),
            call: label(&said, "toolUseId")
                .filter(|label| !label.is_broken)
                .map(|label| label.text),
            workflow_run: self.workflow_run.clone(),
        })
    }
}

impl Sidecar {
    pub(super) fn session_id(&self) -> String {
        agent_session_id(&self.agent)
    }
}

/// Ordered by name. A link is not followed.
fn entries_of(directory: &Path, order: &TextOrder) -> io::Result<Vec<(String, Metadata)>> {
    if !directory.symlink_metadata()?.is_dir() {
        return Err(io::ErrorKind::NotADirectory.into());
    }
    let mut entries = Vec::new();
    for entry in directory.read_dir()? {
        let entry = entry?;
        let metadata = match entry.metadata() {
            Err(error) if error.kind() == io::ErrorKind::NotFound => continue,
            metadata => metadata?,
        };
        // Claude Code gives no other names.
        if let Ok(name) = entry.file_name().into_string() {
            entries.push((name, metadata));
        }
    }
    entries.sort_by(|(left, _), (right, _)| order.compare(left, right).then_with(|| left.cmp(right)));
    Ok(entries)
}

fn is_safe_id(id: &str, most_bytes: usize) -> bool {
    let is_inside = |byte: u8| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b'-');
    id.len() <= most_bytes && id.starts_with(|first: char| first.is_ascii_alphanumeric()) && id.bytes().all(is_inside)
}

#[cfg(test)]
#[allow(clippy::unwrap_used, reason = "a test that stops says where")]
mod tests {
    use std::fs;
    use std::os::unix::fs::symlink;

    use tempfile::TempDir;

    use super::*;

    #[test]
    fn nothing_is_beside_a_transcript_when_a_file_is_in_the_place_of_the_directory() {
        let directory = TempDir::new().unwrap();
        let transcript = directory.path().join("session.jsonl");
        let order = TextOrder::new().unwrap();
        let unreadable = || {
            SidecarFiles::beside(&transcript, &order)
                .read(&CancellationToken::new())
                .unwrap()
                .unreadable
        };
        assert_eq!(unreadable(), 0);
        fs::write(directory.path().join("session"), "").unwrap();
        assert_eq!(unreadable(), 0);
    }

    /// As the TypeScript application sees them: it lists the directories, and follows a link only when it asks for a path.
    #[test]
    fn a_link_that_leads_nowhere_counts_in_the_directory_of_the_session_only() {
        for (session, unreadable) in [("session", 1), ("link", 0), ("", 0)] {
            let place = TempDir::new().unwrap();
            let directory = place.path().join("session");
            fs::create_dir(&directory).unwrap();
            symlink(&directory, place.path().join("link")).unwrap();
            for parent in [&directory, place.path()] {
                symlink(place.path().join("nowhere"), parent.join("subagents")).unwrap();
            }
            let transcript = place.path().join(format!("{session}.jsonl"));
            let found = SidecarFiles::beside(&transcript, &TextOrder::new().unwrap());
            assert_eq!(
                found.read(&CancellationToken::new()).unwrap().unreadable,
                unreadable,
                "{session}"
            );
        }
    }

    #[test]
    fn one_run_of_a_workflow_more_is_noticed_even_when_it_is_not_looked_at() {
        let directory = TempDir::new().unwrap();
        let transcript = directory.path().join("session.jsonl");
        let order = TextOrder::new().unwrap();
        let runs = directory.path().join("session/subagents/workflows");
        let digest_with = |run: usize| {
            fs::create_dir_all(runs.join(format!("run-{run:03}"))).unwrap();
            SidecarFiles::beside(&transcript, &order).digest()
        };
        let digests = [0, MAX_WORKFLOW_RUNS, MAX_WORKFLOW_RUNS + 1].map(|count| {
            let digests: Vec<String> = (0..count).map(digest_with).collect();
            digests.last().cloned().unwrap_or_default()
        });
        assert_eq!(digests[0], "");
        assert_ne!(digests[1], digests[2]);
    }
}
