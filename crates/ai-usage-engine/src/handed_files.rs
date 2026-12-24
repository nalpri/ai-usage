//! The files that commands name. One that the web server left in the inbox belongs to the engine: it is gone when the
//! command has ended, and when the command never runs. One that a person named at the terminal stays where it is.

use std::fs::{File, Metadata, OpenOptions};
use std::io::{self, Read as _};
use std::os::unix::fs::{MetadataExt as _, OpenOptionsExt as _};
use std::path::{Path, PathBuf};
use std::sync::Arc;

use ai_usage_control::bounds::PORTABLE_BYTES;
use ai_usage_control::command::{Command, FileInput};
use ai_usage_domain::json_output::sha256_hex;
use ai_usage_platform::event_log::EventLog;
use rustix::fs::OFlags;

use crate::events;
use crate::private_directory::{self, PrivateDirectoryError};
use crate::private_file::{self, identity, is_closed_to_others, is_own};

const HANDOFF: &str = ".upload";

pub(crate) struct HandedFiles {
    inbox: PathBuf,
    log: EventLog,
}

/// A whole file, as it was read at once.
pub(crate) struct Document {
    pub(crate) bytes: u64,
    /// Of the bytes, in lower-case hexadecimal.
    pub(crate) digest: String,
    text: String,
}

#[derive(Debug, thiserror::Error)]
pub(crate) enum HandedFileError {
    #[error("it is no single regular file of this user, or others may open it")]
    Unsafe,
    #[error("it is empty or too large")]
    WrongSize,
    #[error("it changed while it was read")]
    Changed,
    #[error("it is no UTF-8")]
    NotText,
    #[error("whatever read it is gone")]
    Unread,
    #[error(transparent)]
    Directory(#[from] PrivateDirectoryError),
    #[error(transparent)]
    Io(#[from] io::Error),
}

impl Document {
    /// Without the mark that some programs put before a text.
    pub(crate) fn text(&self) -> &str {
        self.text.strip_prefix('\u{feff}').unwrap_or(&self.text)
    }
}

impl HandedFiles {
    pub(crate) const fn new(inbox: PathBuf, log: EventLog) -> Self {
        Self { inbox, log }
    }

    /// Reads the file of a command, and takes it out of the inbox. It is read to its end even when nobody waits for it any
    /// more.
    pub(crate) async fn take(self: &Arc<Self>, command: &Command) -> Result<Document, HandedFileError> {
        let files = Arc::clone(self);
        let command = command.clone();
        let read = move || {
            let input = input_of(&command).ok_or(HandedFileError::Unread)?;
            let document = files.read(input)?;
            files.discard(&command);
            Ok(document)
        };
        tokio::task::spawn_blocking(read)
            .await
            .map_err(|_| HandedFileError::Unread)?
    }

    /// Takes the file of a command out of the inbox, if there is one. What others may have put in its place stays, and the
    /// log says so.
    pub(crate) fn discard(&self, command: &Command) {
        let Some(FileInput::InboxHandoff { handoff_id }) = input_of(command) else {
            return;
        };
        let is_gone = self
            .handed(handoff_id.as_str())
            .is_ok_and(|path| match std::fs::symlink_metadata(&path) {
                Ok(found) => private_file::remove(&path, identity(&found)),
                Err(error) => error.kind() == io::ErrorKind::NotFound,
            });
        if !is_gone {
            let event = self.log.begin(events::HANDOFF_CLEANUP);
            events::end_handoff_cleanup(event, command.name());
        }
    }

    fn handed(&self, id: &str) -> Result<PathBuf, HandedFileError> {
        private_directory::check(&self.inbox)?;
        Ok(self.inbox.join(format!("{id}{HANDOFF}")))
    }

    fn read(&self, input: &FileInput) -> Result<Document, HandedFileError> {
        match input {
            FileInput::InboxHandoff { handoff_id } => {
                let path = self.handed(handoff_id.as_str())?;
                read_whole(&path, |file| is_single(file) && is_closed_to_others(file))
            }
            FileInput::OperatorFile { file_path } => {
                let path = std::path::absolute(file_path)?;
                let directory = path.parent().unwrap_or(&path);
                if !std::fs::symlink_metadata(directory)?.is_dir() {
                    return Err(HandedFileError::Unsafe);
                }
                read_whole(&path, is_single)
            }
        }
    }
}

/// The file that a command names.
pub(crate) fn input_of(command: &Command) -> Option<&FileInput> {
    if let Command::ConfirmMerge { input, .. } | Command::ImportCursor { input } | Command::PreviewMerge { input } =
        command
    {
        Some(input)
    } else {
        None
    }
}

fn is_single(file: &Metadata) -> bool {
    file.is_file() && file.nlink() == 1 && is_own(file)
}

/// Reads a file that nobody changes meanwhile.
fn read_whole(path: &Path, is_safe: impl Fn(&Metadata) -> bool) -> Result<Document, HandedFileError> {
    let judge = |found: Metadata| {
        if !is_safe(&found) {
            return Err(HandedFileError::Unsafe);
        }
        if !(1..=PORTABLE_BYTES).contains(&found.len()) {
            return Err(HandedFileError::WrongSize);
        }
        Ok((identity(&found), found.len()))
    };
    let before = judge(std::fs::symlink_metadata(path)?)?;
    let mut file = open(path)?;
    let mut bytes = Vec::new();
    // It may have grown since.
    file.by_ref().take(before.1 + 1).read_to_end(&mut bytes)?;
    let is_whole = u64::try_from(bytes.len()).is_ok_and(|length| length == before.1);
    if !is_whole || judge(file.metadata()?)? != before || judge(std::fs::symlink_metadata(path)?)? != before {
        return Err(HandedFileError::Changed);
    }
    let text = String::from_utf8(bytes).map_err(|_| HandedFileError::NotText)?;
    Ok(Document {
        bytes: before.1,
        digest: sha256_hex(&text),
        text,
    })
}

fn open(path: &Path) -> io::Result<File> {
    // A pipe that nobody writes to would never be opened, and a link may lead anywhere.
    let flags = OFlags::NOFOLLOW | OFlags::NONBLOCK;
    OpenOptions::new()
        .read(true)
        .custom_flags(flags.bits().cast_signed())
        .open(path)
}

#[cfg(test)]
pub(crate) mod tests {
    use std::fs::Permissions;
    use std::os::unix::fs::{PermissionsExt as _, symlink};

    use ai_usage_control::identity::HandoffId;

    use super::*;

    /// A machine with an inbox and a place of its own files.
    pub(crate) struct Place {
        root: tempfile::TempDir,
        pub(crate) files: Arc<HandedFiles>,
    }

    impl Place {
        pub(crate) fn new() -> Self {
            let root = tempfile::tempdir().unwrap();
            let inbox = root.path().canonicalize().unwrap().join("state/inbox");
            private_directory::ensure(&inbox).unwrap();
            let files = Arc::new(HandedFiles::new(inbox, EventLog::none()));
            Self { root, files }
        }

        fn path(&self, name: &str) -> PathBuf {
            self.root.path().canonicalize().unwrap().join(name)
        }

        /// Leaves a file in the inbox, and gives the command that names it.
        pub(crate) fn hand(&self, id: &str, bytes: &[u8]) -> Command {
            private(&self.path(&format!("state/inbox/{id}.upload")), bytes);
            preview(id)
        }

        pub(crate) fn waiting(&self) -> Vec<String> {
            let inbox = std::fs::read_dir(self.path("state/inbox")).unwrap();
            let mut names: Vec<String> = inbox
                .map(|entry| entry.unwrap().file_name().into_string().unwrap())
                .collect();
            names.sort();
            names
        }

        async fn text(&self, command: &Command) -> Result<String, String> {
            let read = self.files.take(command).await;
            read.map(|document| document.text().to_owned())
                .map_err(|error| error.to_string())
        }
    }

    pub(crate) fn preview(id: &str) -> Command {
        Command::PreviewMerge {
            input: FileInput::InboxHandoff {
                handoff_id: HandoffId::parse(id).unwrap(),
            },
        }
    }

    /// For commands without a file.
    pub(crate) fn no_files() -> Arc<HandedFiles> {
        Arc::new(HandedFiles::new("/nowhere".into(), EventLog::none()))
    }

    fn private(path: &Path, bytes: &[u8]) {
        std::fs::write(path, bytes).unwrap();
        std::fs::set_permissions(path, Permissions::from_mode(0o600)).unwrap();
    }

    #[tokio::test]
    async fn a_handed_file_is_read_once_and_that_of_a_person_stays() {
        let place = Place::new();
        let command = place.hand("one", "\u{feff}Été".as_bytes());
        let document = place.files.take(&command).await.unwrap();
        assert_eq!((document.text(), document.bytes), ("Été", 8));
        assert_eq!(document.digest, sha256_hex("\u{feff}Été"));
        assert!(place.waiting().is_empty());
        assert!(place.text(&command).await.is_err());

        let own = place.path("a file.json");
        std::fs::write(&own, "{}").unwrap();
        let named = |path: &Path| Command::PreviewMerge {
            input: FileInput::OperatorFile {
                file_path: path.to_str().unwrap().to_owned(),
            },
        };
        assert_eq!(place.text(&named(&own)).await.unwrap(), "{}");
        place.files.discard(&named(&own));
        assert!(own.exists());
        symlink(place.path("state"), place.path("linked")).unwrap();
        std::fs::write(place.path("state/file.json"), "{}").unwrap();
        assert!(place.text(&named(&place.path("linked/file.json"))).await.is_err());
        assert!(place.text(&named(&place.path("state"))).await.is_err());
    }

    #[tokio::test]
    async fn a_file_that_others_can_reach_is_neither_read_nor_taken_away() {
        let place = Place::new();
        let elsewhere = place.path("elsewhere");
        private(&elsewhere, b"{}");
        let inbox = |name: &str| place.path(&format!("state/inbox/{name}.upload"));
        symlink(&elsewhere, inbox("link")).unwrap();
        std::fs::hard_link(&elsewhere, inbox("second-name")).unwrap();
        std::fs::create_dir(inbox("directory")).unwrap();
        private(&inbox("open"), b"{}");
        std::fs::set_permissions(inbox("open"), Permissions::from_mode(0o640)).unwrap();
        let before = place.waiting();
        assert_eq!(before.len(), 4);
        for name in ["link", "second-name", "directory", "open"] {
            let command = preview(name);
            let unsafe_file = HandedFileError::Unsafe.to_string();
            assert_eq!(place.text(&command).await, Err(unsafe_file), "{name}");
            place.files.discard(&command);
        }
        assert_eq!(place.waiting(), before);
        assert_eq!(std::fs::read(&elsewhere).unwrap(), b"{}");
    }

    #[tokio::test]
    async fn a_file_has_to_be_a_text_of_at_most_64_mib() {
        let place = Place::new();
        for (bytes, expected) in [
            (0, Err(HandedFileError::WrongSize)),
            (PORTABLE_BYTES, Ok(PORTABLE_BYTES)),
            (PORTABLE_BYTES + 1, Err(HandedFileError::WrongSize)),
        ] {
            let command = place.hand("large", b"");
            // Without its bytes on the disk. They are read as zeros.
            let file = OpenOptions::new()
                .write(true)
                .open(place.path("state/inbox/large.upload"));
            file.unwrap().set_len(bytes).unwrap();
            let read = place.files.take(&command).await;
            let read = read.map(|document| document.bytes).map_err(|error| error.to_string());
            assert_eq!(read, expected.map_err(|error| error.to_string()));
            place.files.discard(&command);
        }
        let command = place.hand("bytes", b"{\"a\":\"\xff\"}");
        assert_eq!(place.text(&command).await, Err(HandedFileError::NotText.to_string()));
        assert_eq!(place.waiting(), ["bytes.upload"]);
        place.files.discard(&command);
        assert!(place.waiting().is_empty());
    }
}
