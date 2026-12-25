//! The files that commands name. One that the web server left in the inbox belongs to the engine: it is gone when the
//! command has ended, and when the command never runs. One that a person named at the terminal stays where it is.

use std::fs::Metadata;
use std::io::{self, Read as _};
use std::os::unix::fs::MetadataExt as _;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use ai_usage_config::paths::{RuntimePaths, resolve_from};
use ai_usage_control::bounds::PORTABLE_BYTES;
use ai_usage_control::command::{Command, FileInput};
use ai_usage_domain::json_output::sha256_hex;
use ai_usage_platform::event_log::EventLog;

use crate::events;
use crate::private_directory::{self, PrivateDirectoryError};
use crate::private_file::{self, Identity, Seen, identity, is_closed_to_others, is_own};
use crate::recovery::InUse;
use crate::schedule::Turn;

const HANDOFF: &str = ".upload";

pub(crate) struct HandedFiles {
    inbox: PathBuf,
    /// Somebody may have told the engine to keep its store under the name of such a file.
    in_use: InUse,
    log: EventLog,
    working_directory: PathBuf,
}

/// A whole file, as it was read at once.
pub(crate) struct Document {
    pub(crate) bytes: u64,
    /// Of the bytes, in lower-case hexadecimal.
    pub(crate) digest: String,
    identity: Identity,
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

    /// As it is in the file.
    pub(crate) fn content(&self) -> &[u8] {
        self.text.as_bytes()
    }
}

impl HandedFiles {
    pub(crate) fn new(paths: &RuntimePaths, in_use: InUse, log: EventLog) -> Self {
        Self {
            inbox: paths.inbox.clone(),
            in_use,
            log,
            working_directory: paths.working_directory.clone(),
        }
    }

    /// Reads the file of a command, and takes it out of the inbox. It is read to its end even when nobody waits for it any
    /// more.
    ///
    /// Whoever has the turn is the only one with a file, and is given it back with the file. No source reads a database
    /// meanwhile, which may be the very file that somebody named: closing it would end the locks of that reading.
    pub(crate) async fn take(
        self: &Arc<Self>,
        command: &Command,
        turn: Turn,
    ) -> Result<(Document, Turn), HandedFileError> {
        let files = Arc::clone(self);
        let command = command.clone();
        let read = move || {
            let document = files.read(input_of(&command).ok_or(HandedFileError::Unread)?)?;
            files.remove(&command, Some(document.identity));
            Ok((document, turn))
        };
        tokio::task::spawn_blocking(read)
            .await
            .map_err(|_| HandedFileError::Unread)?
    }

    /// Takes the file of a command that did not end well out of the inbox, if there is one. What others may have put in
    /// its place stays, and the log says so.
    pub(crate) fn discard(&self, command: &Command) {
        self.remove(command, None);
    }

    /// `read` is the file that the command read, if it did: another one that has its name by now stays.
    fn remove(&self, command: &Command, read: Option<Identity>) {
        let Some(FileInput::InboxHandoff { handoff_id }) = input_of(command) else {
            return;
        };
        let is_gone = self
            .handed(handoff_id.as_str())
            .is_ok_and(|path| match std::fs::symlink_metadata(&path) {
                Ok(found) if self.in_use.has(&path, &found) => false,
                Ok(found) => private_file::remove(&path, read.unwrap_or_else(|| identity(&found))),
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

    /// A file of the store is not even opened: a program that closes a file loses all its locks on it, those of SQLite too.
    fn read(&self, input: &FileInput) -> Result<Document, HandedFileError> {
        match input {
            FileInput::InboxHandoff { handoff_id } => {
                let path = self.handed(handoff_id.as_str())?;
                read_whole(&path, |file| {
                    is_single(file) && is_closed_to_others(file) && !self.in_use.has(&path, file)
                })
            }
            FileInput::OperatorFile { file_path } => {
                let path = resolve_from(&self.working_directory, Path::new(file_path));
                let directory = path.parent().unwrap_or(&path);
                if !std::fs::symlink_metadata(directory)?.is_dir() {
                    return Err(HandedFileError::Unsafe);
                }
                read_whole(&path, |file| is_single(file) && !self.in_use.is_of_store(file))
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
        Ok(Seen::of(&found))
    };
    let before = judge(std::fs::symlink_metadata(path)?)?;
    let mut file = private_file::open(path)?;
    let mut bytes = Vec::new();
    // It may have grown since.
    file.by_ref().take(before.size + 1).read_to_end(&mut bytes)?;
    let is_whole = u64::try_from(bytes.len()).is_ok_and(|length| length == before.size);
    if !is_whole || judge(file.metadata()?)? != before || judge(std::fs::symlink_metadata(path)?)? != before {
        return Err(HandedFileError::Changed);
    }
    let text = String::from_utf8(bytes).map_err(|_| HandedFileError::NotText)?;
    Ok(Document {
        bytes: before.size,
        digest: sha256_hex(&text),
        identity: before.identity,
        text,
    })
}

#[cfg(test)]
pub(crate) mod tests {
    use std::fs::{OpenOptions, Permissions};
    use std::os::unix::fs::{PermissionsExt as _, symlink};

    use ai_usage_control::identity::HandoffId;

    use super::*;
    use crate::recovery::tests::paths;

    impl Turn {
        /// Of a schedule that is nowhere.
        pub(crate) fn free() -> Self {
            Self::new().0
        }
    }

    impl Document {
        /// Of a file that is nowhere.
        pub(crate) fn of(text: &str) -> Self {
            Self {
                bytes: u64::try_from(text.len()).unwrap(),
                digest: sha256_hex(text),
                identity: (0, 0),
                text: text.to_owned(),
            }
        }
    }

    /// A machine with an inbox and a place of its own files.
    pub(crate) struct Place {
        root: tempfile::TempDir,
        pub(crate) files: Arc<HandedFiles>,
    }

    impl Place {
        pub(crate) fn new() -> Self {
            let root = tempfile::tempdir().unwrap();
            let paths = paths(&root.path().canonicalize().unwrap());
            private_directory::ensure(&paths.inbox).unwrap();
            let files = files_of(&paths, &paths.database);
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
            let read = self.files.take(command, Turn::free()).await;
            read.map(|(document, _)| document.text().to_owned())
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

    pub(crate) fn operator_file(path: &str) -> Command {
        Command::PreviewMerge {
            input: FileInput::OperatorFile {
                file_path: path.to_owned(),
            },
        }
    }

    /// Those of an engine that opened the store at `opened`.
    fn files_of(paths: &RuntimePaths, opened: &Path) -> Arc<HandedFiles> {
        let in_use = InUse::of(paths, None, opened);
        Arc::new(HandedFiles::new(paths, in_use, EventLog::none()))
    }

    /// For commands without a file.
    pub(crate) fn no_files() -> Arc<HandedFiles> {
        let paths = paths(Path::new("/nowhere"));
        files_of(&paths, &paths.database)
    }

    fn private(path: &Path, bytes: &[u8]) {
        std::fs::write(path, bytes).unwrap();
        std::fs::set_permissions(path, Permissions::from_mode(0o600)).unwrap();
    }

    #[tokio::test]
    async fn a_handed_file_is_read_once_and_that_of_a_person_stays() {
        let place = Place::new();
        let command = place.hand("one", "\u{feff}Été".as_bytes());
        let (document, _) = place.files.take(&command, Turn::free()).await.unwrap();
        assert_eq!((document.text(), document.bytes), ("Été", 8));
        assert_eq!(document.digest, sha256_hex("\u{feff}Été"));
        assert!(place.waiting().is_empty());
        assert!(place.text(&command).await.is_err());

        let own = place.path("a file.json");
        std::fs::write(&own, "{}").unwrap();
        let named = |path: &Path| operator_file(path.to_str().unwrap());
        assert_eq!(place.text(&named(&own)).await.unwrap(), "{}");
        place.files.discard(&named(&own));
        assert!(own.exists());
        symlink(place.path("state"), place.path("linked")).unwrap();
        std::fs::write(place.path("state/file.json"), "{}").unwrap();
        assert!(place.text(&named(&place.path("linked/file.json"))).await.is_err());
        assert!(place.text(&named(&place.path("state"))).await.is_err());
    }

    #[tokio::test]
    async fn the_path_of_a_person_is_read_as_a_text_first() {
        let place = Place::new();
        std::fs::write(place.path("file.json"), "here").unwrap();
        std::fs::create_dir_all(place.path("other/inside")).unwrap();
        std::fs::write(place.path("other/file.json"), "there").unwrap();
        symlink(place.path("other/inside"), place.path("linked")).unwrap();
        for path in [
            "file.json",
            "./state/../file.json",
            "missing/../file.json",
            "linked/../file.json",
        ] {
            assert_eq!(place.text(&operator_file(path)).await.unwrap(), "here", "{path}");
        }
    }

    #[tokio::test]
    async fn a_file_that_took_the_name_of_the_one_that_was_read_stays() {
        let place = Place::new();
        let command = place.hand("one", b"first");
        let document = place.files.read(input_of(&command).unwrap()).unwrap();
        private(&place.path("second"), b"second");
        std::fs::rename(place.path("second"), place.path("state/inbox/one.upload")).unwrap();
        place.files.remove(&command, Some(document.identity));
        assert_eq!(place.text(&command).await.unwrap(), "second");
    }

    #[tokio::test]
    async fn what_the_engine_keeps_in_its_inbox_is_no_file_for_it() {
        let mut place = Place::new();
        let command = place.hand("store", b"rows");
        let store = place.path("state/inbox/store.upload");
        std::fs::create_dir(place.path("elsewhere")).unwrap();
        symlink(place.path("state/inbox"), place.path("linked")).unwrap();
        let mut paths = paths(&place.root.path().canonicalize().unwrap());
        paths.database = place.path("linked/store.upload");
        for is_link_moved in [false, true] {
            if is_link_moved {
                std::fs::remove_file(place.path("linked")).unwrap();
                symlink(place.path("elsewhere"), place.path("linked")).unwrap();
            }
            place.files = files_of(&paths, &store);
            for command in [&command, &operator_file(store.to_str().unwrap())] {
                assert_eq!(place.text(command).await, Err(HandedFileError::Unsafe.to_string()));
                place.files.discard(command);
                assert_eq!(place.waiting(), ["store.upload"], "{is_link_moved}");
            }
        }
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

    /// Whoever writes to it can give it its size and its date back.
    #[test]
    fn a_file_that_changes_while_it_is_read_is_not_used() {
        let place = Place::new();
        let path = place.path("export.csv");
        for changing in 1..=2 {
            private(&path, b"first");
            let looks = std::cell::Cell::new(0);
            let read = read_whole(&path, |found| {
                looks.set(looks.get() + 1);
                if looks.get() == changing {
                    // The clock of a file system may have a step of some milliseconds.
                    std::thread::sleep(std::time::Duration::from_millis(20));
                    std::fs::write(&path, b"other").unwrap();
                    let file = OpenOptions::new().write(true).open(&path).unwrap();
                    file.set_modified(found.modified().unwrap()).unwrap();
                }
                true
            });
            assert!(matches!(read, Err(HandedFileError::Changed)), "{changing}");
        }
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
            let read = place.files.take(&command, Turn::free()).await;
            let read = read
                .map(|(document, _)| document.bytes)
                .map_err(|error| error.to_string());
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
