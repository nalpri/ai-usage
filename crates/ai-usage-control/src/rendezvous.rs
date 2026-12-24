//! The file an engine leaves for its clients: where it listens, for which store, and the token it asks for. Nothing in
//! a refusal repeats what the file holds.

use std::fs::{File, Metadata};
use std::io::{self, Read as _};
use std::os::unix::fs::MetadataExt as _;
use std::path::Path;
use std::time::{Duration, Instant};

use ai_usage_domain::json_input;
use rustix::fs::{Mode, OFlags};
use rustix::process::getuid;
use serde_json::{Value, json};

use crate::PROTOCOL_VERSION;
use crate::bounds::{self, LARGEST_INTEGER};
use crate::document::refuse_another_version;
use crate::error::ContractError;
use crate::identity::{InstanceId, TargetId};
use crate::javascript::decoded;
use crate::reading::{Field, Read, count, read, shaped};
use crate::token::Token;

/// How long a file may keep the second name it was written under before it got its own.
const PUBLICATION: Duration = Duration::from_millis(250);
const PUBLICATION_POLL: Duration = Duration::from_millis(10);

const MEMBERS: [&str; 5] = ["instanceId", "port", "protocolVersion", "targetId", "token"];

#[derive(Clone, Debug)]
pub struct Rendezvous {
    pub instance_id: InstanceId,
    /// The port on 127.0.0.1. No other address is ever used.
    pub port: u16,
    pub target: TargetId,
    pub token: Token,
}

#[derive(Debug, thiserror::Error)]
pub enum RendezvousError {
    /// No engine left a file.
    #[error("Usage engine rendezvous must be an owner-only regular file.")]
    Absent,
    #[error("Usage engine rendezvous directory must be owner-only.")]
    UnsafeDirectory,
    /// A link, a file with a second name, one that other people may read, or something else than a file.
    #[error("Usage engine rendezvous must be an owner-only regular file.")]
    UnsafeFile,
    #[error("Usage engine rendezvous exceeds its byte limit.")]
    WrongSize,
    #[error("Usage engine rendezvous changed while it was read.")]
    Changed,
    #[error("Usage engine rendezvous must contain valid UTF-8 JSON.")]
    NotText,
    #[error("Usage engine rendezvous must contain valid JSON.")]
    NotJson,
    /// [`ContractError::reason`] tells an engine of another version from a broken file.
    #[error(transparent)]
    Refused(#[from] ContractError),
    /// The engine serves another store or another installation.
    #[error("Usage engine rendezvous target mismatch.")]
    AnotherTarget,
    #[error("Usage engine rendezvous could not be read.")]
    Io(#[source] io::Error),
}

impl Rendezvous {
    /// What the running engine left in `path`, for a client that connects to it. It waits up to 250 ms for an engine that
    /// is just writing the file.
    pub fn load(path: &Path, target: &TargetId) -> Result<Self, RendezvousError> {
        let rendezvous = Self::load_any(path)?;
        if rendezvous.target != *target {
            return Err(RendezvousError::AnotherTarget);
        }
        Ok(rendezvous)
    }

    /// As [`load`](Self::load), whatever store the engine serves: for whoever only wants to know what is there.
    pub fn load_any(path: &Path) -> Result<Self, RendezvousError> {
        Ok(Self::read(&read_document(path)?)?)
    }

    pub fn read(value: &Value) -> Result<Self, ContractError> {
        refuse_another_version(value)?;
        Self::read_members(value, |_| Ok(()))
    }

    fn read_members(value: &Value, version: impl Fn(&Field<'_>) -> Read<()>) -> Result<Self, ContractError> {
        read(value, "Usage engine rendezvous is invalid", |field| {
            let members = field.members(&MEMBERS)?;
            members.required("protocolVersion", version)?;
            Ok(Self {
                instance_id: members.required("instanceId", shaped)?,
                port: members.required("port", port)?,
                target: members.required("targetId", shaped)?,
                token: members.required("token", Token::read)?,
            })
        })
    }

    /// The text of the file, with the token in it. It belongs in a private file and nowhere else.
    pub fn document(&self) -> String {
        let document = json!({
            "instanceId": self.instance_id,
            "port": self.port,
            "protocolVersion": PROTOCOL_VERSION,
            "targetId": self.target,
            "token": self.token.reveal(),
        });
        format!("{document}\n")
    }

    pub(crate) fn origin(&self) -> String {
        format!("http://127.0.0.1:{}", self.port)
    }
}

fn port(field: &Field<'_>) -> Read<u16> {
    let port = count(1, u64::from(u16::MAX))(field)?;
    u16::try_from(port).or_else(|_| field.refused("Expected a port"))
}

/// The engine that left a file behind, whatever version it spoke. It names an engine that is gone and does not lead to
/// it.
pub fn stale_owner(path: &Path) -> Result<InstanceId, RendezvousError> {
    let any_version = |field: &Field<'_>| count(1, LARGEST_INTEGER)(field).map(|_| ());
    let rendezvous = Rendezvous::read_members(&read_document(path)?, any_version)?;
    Ok(rendezvous.instance_id)
}

fn read_document(path: &Path) -> Result<Value, RendezvousError> {
    let text = decoded(read_private(path)?).ok_or(RendezvousError::NotText)?;
    // The error of the parser quotes the file, and the file holds the token.
    json_input::from_str(&text).map_err(|_| RendezvousError::NotJson)
}

fn read_private(path: &Path) -> Result<Vec<u8>, RendezvousError> {
    require_private_directory(path)?;
    let (file, opened) = open_published(path)?;
    if !is_private_file(&opened) {
        return Err(RendezvousError::UnsafeFile);
    }
    let size = usize::try_from(opened.size()).unwrap_or(usize::MAX);
    if size == 0 || size > bounds::RENDEZVOUS {
        return Err(RendezvousError::WrongSize);
    }
    let mut bytes = Vec::with_capacity(size);
    (&file)
        .take(opened.size() + 1)
        .read_to_end(&mut bytes)
        .map_err(RendezvousError::Io)?;
    let is_unchanged = |now: io::Result<Metadata>| {
        now.is_ok_and(|now| {
            is_private_file(&now) && (now.dev(), now.ino(), now.size()) == (opened.dev(), opened.ino(), opened.size())
        })
    };
    if bytes.len() == size && is_unchanged(file.metadata()) && is_unchanged(std::fs::symlink_metadata(path)) {
        Ok(bytes)
    } else {
        Err(RendezvousError::Changed)
    }
}

/// Neither the directory nor anything on the way to it may be a link.
fn require_private_directory(path: &Path) -> Result<(), RendezvousError> {
    let directory = path.parent().ok_or(RendezvousError::UnsafeDirectory)?;
    let metadata = std::fs::symlink_metadata(directory).map_err(|error| {
        if matches!(error.kind(), io::ErrorKind::NotFound | io::ErrorKind::NotADirectory) {
            RendezvousError::Absent
        } else {
            RendezvousError::UnsafeDirectory
        }
    })?;
    let is_canonical = std::fs::canonicalize(directory).is_ok_and(|canonical| canonical == directory);
    if metadata.is_dir() && is_owner_only(&metadata) && is_canonical {
        Ok(())
    } else {
        Err(RendezvousError::UnsafeDirectory)
    }
}

/// Opens the file once it has one name. An engine writes it under another one first and links it, so that nobody reads
/// half of it.
fn open_published(path: &Path) -> Result<(File, Metadata), RendezvousError> {
    let deadline = Instant::now() + PUBLICATION;
    loop {
        let flags = OFlags::RDONLY | OFlags::NOFOLLOW | OFlags::NONBLOCK | OFlags::CLOEXEC;
        let file = match rustix::fs::open(path, flags, Mode::empty()) {
            Ok(descriptor) => File::from(descriptor),
            Err(rustix::io::Errno::NOENT) => return Err(RendezvousError::Absent),
            Err(_) => return Err(RendezvousError::UnsafeFile),
        };
        let opened = file.metadata().map_err(RendezvousError::Io)?;
        let is_being_published = opened.is_file() && opened.nlink() == 2 && is_owner_only(&opened);
        if !is_being_published || Instant::now() >= deadline {
            return Ok((file, opened));
        }
        std::thread::sleep(PUBLICATION_POLL);
    }
}

fn is_private_file(metadata: &Metadata) -> bool {
    metadata.is_file() && metadata.nlink() == 1 && is_owner_only(metadata)
}

fn is_owner_only(metadata: &Metadata) -> bool {
    metadata.uid() == getuid().as_raw() && metadata.mode() & 0o077 == 0
}
