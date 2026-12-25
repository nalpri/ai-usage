//! The exports of its usage that Cursor gave a person, and that the person handed to the application. The engine keeps a
//! copy of each in a directory of the installation, so that every collection finds all of them.

use std::fs::{File, Metadata, OpenOptions, Permissions};
use std::io::{self, BufRead as _, BufReader, Read};
use std::os::unix::fs::{MetadataExt as _, OpenOptionsExt as _, PermissionsExt as _};
use std::path::{Path, PathBuf};

use ai_usage_control::bounds::PORTABLE_BYTES;
use ai_usage_control::command::FileInput;
use ai_usage_domain::text_order::{TextOrder, TextOrderError};
use ai_usage_platform::process::owner::{MAX_SAFE_INTEGER, Owner};
use jiff::{SignedDuration, Timestamp};
use uuid::Uuid;

use crate::handed_files::Document;
use crate::private_directory::{self, PrivateDirectoryError};
use crate::private_file::{self, Seen, identity, is_own, is_private_file};

const DIRECTORY: [&str; 2] = [".ai-usage", "cursor-exports"];
const EXTENSION: &str = ".csv";
const LARGEST_DIRECTORY: usize = 4096;
const MODE: u32 = 0o600;
/// Another process may still write a copy that is younger.
const GRACE: SignedDuration = SignedDuration::from_secs(1);
/// What the first line of an export always says. The collector asks for more, and says so when it is not there.
const COLUMNS: [&str; 5] = ["Date", "User", "Kind", "Model", "Cost"];
/// As JavaScript counts them.
const MOST_UNITS_OF_THE_FIRST_LINE: usize = 4096;
/// So much of the digest of an export is in the name of its copy, before the name that the file had.
const DIGITS: usize = 12;

#[derive(Clone, Debug)]
pub(crate) struct KeptExports {
    installation: PathBuf,
}

/// The copy that holds an export.
#[derive(Debug, Eq, PartialEq)]
pub(crate) struct Kept {
    pub(crate) name: String,
    /// It was there before.
    pub(crate) is_known: bool,
}

/// Its text is for the log of this machine: it holds a path.
#[derive(Debug, thiserror::Error)]
pub(crate) enum KeptExportError {
    #[error("no export of Cursor starts like this")]
    NoExport,
    #[error("{} is no copy that the engine made, or others may change it", .0.display())]
    Unsafe(PathBuf),
    #[error("{} has something else in it", .0.display())]
    Taken(PathBuf),
    #[error("{} changed while it was read", .0.display())]
    Changed(PathBuf),
    #[error("more than {LARGEST_DIRECTORY} files are beside the exports")]
    TooMany,
    #[error(transparent)]
    Directory(#[from] PrivateDirectoryError),
    #[error(transparent)]
    Io(#[from] io::Error),
    #[error(transparent)]
    Order(#[from] TextOrderError),
}

type Found<Value> = Result<Value, KeptExportError>;

impl KeptExports {
    pub(crate) fn of(installation: &Path) -> Self {
        Self {
            installation: installation.to_owned(),
        }
    }

    /// The copies, in the order of their names. There is one for each export, and an import that was killed may have left
    /// another file, which is none.
    pub(crate) fn paths(&self) -> Found<Vec<PathBuf>> {
        let Some(directory) = self.directory()? else {
            return Ok(Vec::new());
        };
        private_directory::check(&directory)?;
        let names = exports_of(&entries_of(&directory)?, &directory)?;
        let paths = names.into_iter().map(|name| {
            let path = directory.join(name);
            if permissions_of(&judged(&path)?) == MODE {
                Ok(path)
            } else {
                Err(KeptExportError::Unsafe(path))
            }
        });
        paths.collect()
    }

    /// Takes the rights of others away, which a copy may have from another machine or from a backup. The directory above is
    /// left as it is until something is imported, and an installation that is itself a link is refused only then.
    pub(crate) fn make_private(&self) -> Found<()> {
        if self.directory()?.is_none() {
            return Ok(());
        }
        let directory = self
            .installation
            .canonicalize()?
            .join(DIRECTORY.iter().collect::<PathBuf>());
        private_directory::ensure(&directory)?;
        for name in exports_of(&entries_of(&directory)?, &directory)? {
            private(&directory, &name)?;
        }
        Ok(())
    }

    /// Keeps a copy of an export, unless there is one, whatever its name is.
    pub(crate) fn keep(&self, export: &Document, input: &FileInput, now: Timestamp) -> Found<Kept> {
        let directory = self.made_directory()?;
        let entries = without_abandoned(entries_of(&directory)?, &directory, now)?;
        // With the one that is about to be written there may not be more than the next start of the engine takes.
        if entries.len() >= LARGEST_DIRECTORY {
            return Err(KeptExportError::TooMany);
        }
        if !is_export(export.text()) {
            return Err(KeptExportError::NoExport);
        }
        for name in exports_of(&entries, &directory)? {
            let found = private(&directory, &name)?;
            if found.len() == export.bytes && is_copy_of(export.content(), &directory.join(&name), &found)? {
                return Ok(Kept { name, is_known: true });
            }
        }
        let name = match input {
            FileInput::InboxHandoff { .. } => format!("{}{EXTENSION}", export.digest),
            FileInput::OperatorFile { file_path } => {
                let digits = export.digest.get(..DIGITS).unwrap_or_default();
                format!("{digits}-{}", plain_name(file_path))
            }
        };
        put(&directory, &name, export.content(), export.bytes, None)?;
        Ok(Kept { name, is_known: false })
    }

    /// The directory, without a link on the way to it. `None` when no export was ever kept.
    fn directory(&self) -> Found<Option<PathBuf>> {
        let directory = self.installation.join(DIRECTORY.iter().collect::<PathBuf>());
        match directory.symlink_metadata() {
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
            Err(error) => Err(error.into()),
            Ok(found) if found.is_dir() => Ok(Some(directory.canonicalize()?)),
            Ok(_) => Err(KeptExportError::Unsafe(directory)),
        }
    }

    fn root(&self) -> Found<PathBuf> {
        if !self.installation.symlink_metadata()?.is_dir() {
            return Err(KeptExportError::Unsafe(self.installation.clone()));
        }
        Ok(self.installation.canonicalize()?)
    }

    /// The directory, which is made if it is missing, without a link anywhere below the installation.
    fn made_directory(&self) -> Found<PathBuf> {
        let mut directory = self.root()?;
        for name in DIRECTORY {
            directory.push(name);
            private_directory::ensure(&directory)?;
        }
        Ok(directory)
    }
}

/// Whether the first line, up to its end, has the columns.
fn is_export(text: &str) -> bool {
    let first_line = text.split('\n').next().unwrap_or_default();
    first_line.encode_utf16().nth(MOST_UNITS_OF_THE_FIRST_LINE).is_none()
        && COLUMNS.iter().all(|column| first_line.contains(column))
}

struct Entry {
    name: String,
    is_file: bool,
}

fn entries_of(directory: &Path) -> Found<Vec<Entry>> {
    let mut entries = Vec::new();
    for entry in directory.read_dir()? {
        let entry = entry?;
        entries.push(Entry {
            // One that is no text is none that the engine gave.
            name: entry.file_name().to_string_lossy().into_owned(),
            is_file: entry.file_type()?.is_file(),
        });
        if entries.len() > LARGEST_DIRECTORY {
            return Err(KeptExportError::TooMany);
        }
    }
    Ok(entries)
}

/// The ones that are exports. Something else with their extension is not left out in silence.
fn exports_of(entries: &[Entry], directory: &Path) -> Found<Vec<String>> {
    let mut exports = Vec::new();
    for entry in entries {
        if let Some((name, extension)) = entry.name.as_bytes().split_last_chunk::<4>()
            && extension.eq_ignore_ascii_case(EXTENSION.as_bytes())
        {
            if !(entry.is_file && is_name_of_export(name)) {
                return Err(KeptExportError::Unsafe(directory.join(&entry.name)));
            }
            exports.push(entry.name.clone());
        }
    }
    let order = TextOrder::new()?;
    exports.sort_by(|one, other| order.compare(one, other));
    Ok(exports)
}

/// The digest of an export, or the start of it and the name that the file had.
fn is_name_of_export(name: &[u8]) -> bool {
    let is_digest = |digest: &[u8]| digest.iter().all(u8::is_ascii_hexdigit);
    match name.split_at_checked(DIGITS) {
        Some((digest, [b'-', name @ ..])) => {
            is_digest(digest) && !name.is_empty() && name.iter().all(|byte| is_plain(char::from(*byte)))
        }
        _ => name.len() == 64 && is_digest(name),
    }
}

const fn is_plain(character: char) -> bool {
    character.is_ascii_alphanumeric() || matches!(character, '.' | '_' | '-')
}

/// The name of the file, with one dash for whatever is not plain in it, and with the extension.
fn plain_name(file_path: &str) -> String {
    let name = Path::new(file_path).file_name().unwrap_or_default().to_string_lossy();
    let mut plain = String::new();
    let mut was_plain = true;
    for character in name.chars() {
        if is_plain(character) {
            plain.push(character);
        } else if was_plain {
            plain.push('-');
        }
        was_plain = is_plain(character);
    }
    let start = plain.len().saturating_sub(EXTENSION.len());
    if !plain
        .get(start..)
        .is_some_and(|end| end.eq_ignore_ascii_case(EXTENSION))
    {
        plain.push_str(EXTENSION);
    }
    plain
}

/// Takes the copies away that a process left behind when it was killed, and gives the entries that stay. What only looks
/// like one stays, and nothing is imported beside it.
fn without_abandoned(entries: Vec<Entry>, directory: &Path, now: Timestamp) -> Found<Vec<Entry>> {
    let mut others = Vec::with_capacity(entries.len());
    for entry in entries {
        let Some(pid) = writer_of(&entry.name) else {
            others.push(entry);
            continue;
        };
        let path = directory.join(&entry.name);
        let found = path.symlink_metadata().ok().filter(is_private_file);
        let found = found.ok_or_else(|| KeptExportError::Unsafe(path.clone()))?;
        let is_young =
            Timestamp::try_from(found.modified()?).is_ok_and(|modified| now.duration_since(modified) < GRACE);
        let writer = Owner { pid, start: None };
        if is_young || writer.is_live() || !private_file::remove(&path, identity(&found)) {
            others.push(entry);
        }
    }
    Ok(others)
}

/// The process that writes a copy under this name.
fn writer_of(name: &str) -> Option<u64> {
    let (pid, id) = name.strip_prefix(".cursor-")?.strip_suffix(".tmp")?.split_once('-')?;
    let is_number = !pid.is_empty() && pid.bytes().all(|byte| byte.is_ascii_digit());
    let is_id = Uuid::try_parse(id).is_ok_and(|parsed| parsed.hyphenated().to_string() == id);
    let pid = (is_number && is_id).then(|| pid.parse().ok()).flatten();
    pid.filter(|pid| *pid <= MAX_SAFE_INTEGER)
}

/// A file that can be a copy, whoever may read it.
fn judged(path: &Path) -> Found<Metadata> {
    let is_one = |found: &Metadata| {
        found.is_file() && found.nlink() == 1 && is_own(found) && (1..=PORTABLE_BYTES).contains(&found.len())
    };
    let found = path.symlink_metadata().ok().filter(is_one);
    found.ok_or_else(|| KeptExportError::Unsafe(path.to_owned()))
}

fn permissions_of(file: &Metadata) -> u32 {
    file.mode() & 0o777
}

/// The copy of this name, which nobody else can open from now on. Somebody may have it open to write to it, so a new file
/// takes its place.
fn private(directory: &Path, name: &str) -> Found<Metadata> {
    let path = directory.join(name);
    let found = judged(&path)?;
    if permissions_of(&found) == MODE {
        return Ok(found);
    }
    put(
        directory,
        name,
        open(&path, &found)?,
        found.len(),
        Some(Seen::of(&found)),
    )?;
    judged(&path)
}

fn open(path: &Path, judged: &Metadata) -> Found<File> {
    let file = private_file::open(path)?;
    if identity(&file.metadata()?) == identity(judged) {
        Ok(file)
    } else {
        Err(KeptExportError::Unsafe(path.to_owned()))
    }
}

fn holds(file: File, content: &[u8]) -> io::Result<bool> {
    let mut file = BufReader::new(file);
    let mut rest = content;
    loop {
        let read = file.fill_buf()?;
        if read.is_empty() {
            return Ok(rest.is_empty());
        }
        let Some(after) = rest.strip_prefix(read) else {
            return Ok(false);
        };
        rest = after;
        let length = read.len();
        file.consume(length);
    }
}

/// Whether the file has this content, and nobody changed it meanwhile.
fn is_copy_of(content: &[u8], path: &Path, found: &Metadata) -> Found<bool> {
    let is_copy = holds(open(path, found)?, content)?;
    if Seen::of(found).is_still_at(path) {
        Ok(is_copy)
    } else {
        Err(KeptExportError::Changed(path.to_path_buf()))
    }
}

/// Gives the name to a file with this content, once it is whole. `before` is the file that has the name until then, and
/// anything else that has it stays.
fn put(directory: &Path, name: &str, content: impl Read, length: u64, before: Option<Seen>) -> Found<()> {
    let destination = directory.join(name);
    let temporary = directory.join(format!(".cursor-{}-{}.tmp", std::process::id(), Uuid::new_v4()));
    let named = write(&temporary, content, length)
        .map_err(KeptExportError::from)
        .and_then(|()| match before {
            Some(before) if !before.is_still_at(&destination) => Err(KeptExportError::Changed(destination.clone())),
            None if destination.symlink_metadata().is_ok() => Err(KeptExportError::Taken(destination.clone())),
            Some(_) | None => Ok(std::fs::rename(&temporary, &destination)?),
        });
    if named.is_err() {
        // Why it failed says more than what is left of it.
        drop(std::fs::remove_file(&temporary));
    }
    named?;
    Ok(File::open(directory)?.sync_all()?)
}

fn write(path: &Path, content: impl Read, length: u64) -> io::Result<()> {
    let mut file = OpenOptions::new().write(true).create_new(true).mode(MODE).open(path)?;
    file.set_permissions(Permissions::from_mode(MODE))?;
    // Somebody may write to what is copied.
    if io::copy(&mut content.take(length + 1), &mut file)? != length {
        return Err(io::ErrorKind::InvalidData.into());
    }
    file.sync_all()
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::os::unix::fs::symlink;
    use std::process::Command;
    use std::time::{Duration, SystemTime};

    use ai_usage_control::identity::HandoffId;
    use tempfile::TempDir;

    use super::*;

    const HEADER: &str = "Date,User,Kind,Model,Cost\n";
    const DIGEST: &str = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789ABCDEF";
    const NOW: Timestamp = Timestamp::constant(1_784_109_600, 0);

    struct Installation {
        exports: KeptExports,
        root: TempDir,
    }

    impl Installation {
        fn new() -> Self {
            let root = TempDir::new().unwrap();
            Self {
                exports: KeptExports::of(root.path()),
                root,
            }
        }

        /// With the directory of the copies, and a file in it that has this name.
        fn with(name: &str) -> Self {
            let installation = Self::new();
            private_directory::ensure(&installation.directory()).unwrap();
            installation.write(name, HEADER);
            installation
        }

        fn directory(&self) -> PathBuf {
            self.root
                .path()
                .canonicalize()
                .unwrap()
                .join(".ai-usage/cursor-exports")
        }

        fn at(&self, name: &str) -> PathBuf {
            self.directory().join(name)
        }

        fn write(&self, name: &str, text: &str) {
            fs::write(self.at(name), text).unwrap();
            self.give(name, MODE);
        }

        fn give(&self, name: &str, mode: u32) {
            fs::set_permissions(self.at(name), Permissions::from_mode(mode)).unwrap();
        }

        fn mode(&self, name: &str) -> u32 {
            permissions_of(&self.at(name).symlink_metadata().unwrap())
        }

        fn names(&self) -> Vec<String> {
            let entries = self.directory().read_dir().unwrap();
            let mut names: Vec<String> = entries
                .map(|entry| entry.unwrap().file_name().into_string().unwrap())
                .collect();
            names.sort();
            names
        }

        fn keep(&self, text: &str, input: &FileInput) -> Found<Kept> {
            self.exports.keep(&Document::of(text), input, NOW)
        }

        fn keep_file(&self, text: &str, file_path: &str) -> Found<Kept> {
            let file_path = file_path.to_owned();
            self.keep(text, &FileInput::OperatorFile { file_path })
        }
    }

    /// How the name of a copy with this content begins.
    fn id_of(text: &str) -> String {
        Document::of(text).digest.chars().take(12).collect()
    }

    fn uploaded() -> FileInput {
        FileInput::InboxHandoff {
            handoff_id: HandoffId::random(),
        }
    }

    #[test]
    fn a_copy_is_known_by_what_is_in_it() {
        let installation = Installation::new();
        assert_eq!(installation.exports.paths().unwrap(), Vec::<PathBuf>::new());
        installation.exports.make_private().unwrap();
        assert!(!installation.root.path().join(".ai-usage").exists());

        let text = format!("\u{feff}{HEADER}one\n");
        let first = installation.keep_file(&text, "/work/My usage (May).csv").unwrap();
        let name = format!("{}-My-usage-May-.csv", id_of(&text));
        assert_eq!((&first.name, first.is_known), (&name, false));
        assert_eq!(fs::read_to_string(installation.at(&name)).unwrap(), text);
        assert_eq!(installation.mode(&name), 0o600);
        assert_eq!(permissions_of(&installation.directory().metadata().unwrap()), 0o700);
        for input in [
            uploaded(),
            FileInput::OperatorFile {
                file_path: "/another.csv".to_owned(),
            },
        ] {
            let again = installation.keep(&text, &input).unwrap();
            assert_eq!((&again.name, again.is_known), (&name, true));
        }

        // One byte more is another export.
        let other = format!("{text}\n");
        let digest = Document::of(&other).digest;
        let second = installation.keep(&other, &uploaded()).unwrap();
        assert_eq!(
            second,
            Kept {
                name: format!("{digest}.csv"),
                is_known: false
            }
        );
        let mut kept = vec![installation.at(&name), installation.at(&second.name)];
        kept.sort();
        assert_eq!(installation.exports.paths().unwrap(), kept);
    }

    #[test]
    fn a_copy_has_a_name_that_is_plain() {
        for (path, plain) in [
            ("usage.csv", "usage.csv"),
            ("/a/b/usage-1_2.CSV", "usage-1_2.CSV"),
            ("/a/usage", "usage.csv"),
            ("/a/..csv", "..csv"),
            ("/a/$(id)`x`;,\"=1.csv", "-id-x-1.csv"),
            ("/a/é è.csv", "-.csv"),
            ("/a/usage.csv.txt", "usage.csv.txt.csv"),
        ] {
            assert_eq!(plain_name(path), plain, "{path}");
            let (name, _) = plain.split_at(plain.len() - EXTENSION.len());
            assert!(is_name_of_export(format!("0123456789ab-{name}").as_bytes()) || name.is_empty());
        }
    }

    #[test]
    fn an_export_starts_with_its_columns() {
        let installation = Installation::new();
        let padded = |units: usize| format!("{}{}", "é".repeat(units - HEADER.len() + 1), HEADER);
        for (text, is_one) in [
            (HEADER, true),
            ("Date,User,Kind,Model,Cost", true),
            ("\u{feff}\"Costs of a Model\",Dates,Users,Kinds\r\n", true),
            // Each letter counts once, however many bytes it has.
            (&padded(4096), true),
            (&padded(4097), false),
            // One of these counts twice.
            (&format!("{}{HEADER}", "𝄞".repeat(2040)), false),
            ("Date,User,Kind,Model\n", false),
            ("date,User,Kind,Model,Cost\n", false),
            (&format!("\n{HEADER}"), false),
            (&format!(" \n{HEADER}"), false),
        ] {
            let kept = installation.keep(text, &uploaded());
            let has_failed = matches!(kept, Err(KeptExportError::NoExport));
            assert_eq!((kept.is_ok(), has_failed), (is_one, !is_one), "{}", text.len());
        }
        assert_eq!(installation.names().len(), 4);
    }

    #[test]
    fn an_export_has_the_name_that_the_engine_gave_it() {
        for (name, is_one) in [
            (DIGEST, true),
            (DIGEST.trim_start_matches('0'), false),
            (&format!("{DIGEST}0"), false),
            (&DIGEST.replace('f', "g"), false),
            ("0123456789ab-a", true),
            ("0123456789ab-A.b_c-0", true),
            ("0123456789ab-", false),
            ("0123456789ab-a b", false),
            ("0123456789ab-é", false),
            ("0123456789ag-a", false),
            ("0123456789a-ab", false),
            ("0123456789ab", false),
            ("", false),
        ] {
            assert_eq!(is_name_of_export(name.as_bytes()), is_one, "{name}");
        }
    }

    /// Whoever could write to a copy may have it open, so the file is another one afterwards.
    #[test]
    fn a_copy_that_others_may_open_becomes_private_again() {
        let name = "0123456789ab-usage.csv";
        for mode in [0o644, 0o700, 0o400] {
            let installation = Installation::with(name);
            installation.write("fedcba987654-other.CSV", "other");
            installation.give(name, mode);
            let above = installation.root.path().join(".ai-usage");
            for open in [&installation.directory(), &above] {
                fs::set_permissions(open, Permissions::from_mode(0o755)).unwrap();
            }
            let mode_above = || permissions_of(&above.metadata().unwrap());
            let inode = |name: &str| installation.at(name).metadata().unwrap().ino();
            let before = (inode(name), inode("fedcba987654-other.CSV"));
            assert!(installation.exports.paths().is_err());
            installation.exports.make_private().unwrap();
            assert_eq!(installation.exports.paths().unwrap().len(), 2);
            assert_eq!(installation.mode(name), 0o600);
            assert_eq!(fs::read_to_string(installation.at(name)).unwrap(), HEADER);
            assert_ne!(inode(name), before.0);
            assert_eq!(inode("fedcba987654-other.CSV"), before.1);
            // The one above is no concern of a start.
            assert_eq!(mode_above(), 0o755);
            installation.keep(HEADER, &uploaded()).unwrap();
            assert_eq!(mode_above(), 0o700);
        }
        // An import does the same.
        let installation = Installation::with(name);
        installation.give(name, 0o644);
        assert!(installation.keep(HEADER, &uploaded()).unwrap().is_known);
        assert_eq!(installation.mode(name), 0o600);
    }

    #[test]
    fn what_the_engine_did_not_make_is_not_left_out_in_silence() {
        type Spoil = fn(&Installation);
        let spoilt: [(&str, Spoil); 6] = [
            ("another name", |installation| installation.write("usage.csv", HEADER)),
            ("no byte", |installation| installation.write("0123456789ab-a.csv", "")),
            ("a link", |installation| {
                symlink("0123456789ab-usage.csv", installation.at("fedcba987654-a.csv")).unwrap();
            }),
            ("two names", |installation| {
                fs::hard_link(
                    installation.at("0123456789ab-usage.csv"),
                    installation.at("0123456789ab-a.csv"),
                )
                .unwrap();
            }),
            ("a directory", |installation| {
                fs::create_dir(installation.at("fedcba987654-a.csv")).unwrap();
            }),
            ("too many files", |installation| {
                for index in 0..LARGEST_DIRECTORY {
                    installation.write(&format!("{index}"), "");
                }
            }),
        ];
        for (what, spoil) in spoilt {
            let installation = Installation::with("0123456789ab-usage.csv");
            assert_eq!(installation.exports.paths().unwrap().len(), 1);
            spoil(&installation);
            assert!(installation.exports.paths().is_err(), "{what}");
            assert!(installation.exports.make_private().is_err(), "{what}");
            // Neither a new one nor the one that is there, which comes before some of these.
            for text in ["Date,User,Kind,Model,Cost", HEADER] {
                assert!(installation.keep(text, &uploaded()).is_err(), "{what}");
            }
        }
        for (place, is_the_directory) in [(".ai-usage/cursor-exports", true), (".ai-usage", false)] {
            let installation = Installation::with("0123456789ab-usage.csv");
            let place = installation.root.path().join(place);
            let away = installation.root.path().join("away");
            fs::rename(&place, &away).unwrap();
            symlink(&away, &place).unwrap();
            // A link further up leads nowhere else than the installation itself may.
            assert_eq!(installation.exports.paths().is_err(), is_the_directory);
            assert!(installation.exports.make_private().is_err());
            assert!(installation.keep(HEADER, &uploaded()).is_err());
        }
    }

    /// The engine starts and reads the copies. It writes nothing through the link but the rights of the copies.
    #[test]
    fn an_installation_that_is_a_link_has_its_copies_and_takes_no_other() {
        let installation = Installation::with("0123456789ab-usage.csv");
        installation.give("0123456789ab-usage.csv", 0o644);
        let link = installation.root.path().join("link");
        symlink(installation.root.path(), &link).unwrap();
        let linked = Installation {
            exports: KeptExports::of(&link),
            root: installation.root,
        };
        linked.exports.make_private().unwrap();
        assert_eq!(linked.mode("0123456789ab-usage.csv"), MODE);
        assert_eq!(linked.exports.paths().unwrap(), [linked.at("0123456789ab-usage.csv")]);
        let refused = linked.keep(&format!("{HEADER}one\n"), &uploaded());
        assert!(matches!(refused, Err(KeptExportError::Unsafe(refused)) if refused == link));
        assert_eq!(linked.exports.paths().unwrap().len(), 1);
    }

    #[test]
    fn as_many_files_as_a_directory_may_have_are_read() {
        let installation = Installation::with("0123456789ab-usage.csv");
        for index in 1..LARGEST_DIRECTORY {
            installation.write(&format!("{index}"), "");
        }
        assert_eq!(installation.exports.paths().unwrap().len(), 1);
    }

    /// The first one that tells of a request gives its row the name of its file, which is a part of the key of the row.
    #[test]
    fn the_copies_are_in_the_order_of_the_typescript_application() {
        let installation = Installation::with("0123456789ab-B.csv");
        installation.write("0123456789ab-a.csv", HEADER);
        let expected = ["0123456789ab-a.csv", "0123456789ab-B.csv"].map(|name| installation.at(name));
        assert_eq!(installation.exports.paths().unwrap(), expected);
    }

    #[test]
    fn nothing_takes_the_place_of_another_file() {
        let name = format!("{}-usage.csv", id_of(HEADER));
        let installation = Installation::with(&name);
        installation.write(&name, "something else");
        assert!(matches!(
            installation.keep_file(HEADER, "usage.csv"),
            Err(KeptExportError::Taken(_))
        ));
        assert_eq!(installation.names(), std::slice::from_ref(&name));
        assert_eq!(fs::read_to_string(installation.at(&name)).unwrap(), "something else");
        assert!(!installation.keep_file(HEADER, "other.csv").unwrap().is_known);
    }

    #[test]
    fn a_copy_that_fails_leaves_nothing() {
        let installation = Installation::new();
        // No file may have such a name.
        let path = format!("/work/{}.csv", "a".repeat(300));
        assert!(matches!(
            installation.keep_file(HEADER, &path),
            Err(KeptExportError::Io(_))
        ));
        assert!(installation.names().is_empty());
    }

    /// It can be given its size and its date back.
    #[test]
    fn a_copy_that_changed_since_it_was_looked_at_is_neither_known_nor_replaced() {
        let name = "0123456789ab-usage.csv";
        let installation = Installation::with(name);
        let path = installation.at(name);
        let found = path.metadata().unwrap();
        // The clock of a file system may have a step of some milliseconds.
        std::thread::sleep(Duration::from_millis(20));
        let other = HEADER.replace("Cost", "Fees");
        fs::write(&path, &other).unwrap();
        let file = File::options().append(true).open(&path).unwrap();
        file.set_modified(found.modified().unwrap()).unwrap();
        for content in [HEADER, &other] {
            let is_known = is_copy_of(content.as_bytes(), &path, &found);
            assert!(matches!(is_known, Err(KeptExportError::Changed(_))), "{content}");
        }
        let length = u64::try_from(HEADER.len()).unwrap();
        let replace = |before| put(&installation.directory(), name, HEADER.as_bytes(), length, before);
        assert!(matches!(
            replace(Some(Seen::of(&found))),
            Err(KeptExportError::Changed(_))
        ));
        assert!(matches!(replace(None), Err(KeptExportError::Taken(_))));
        assert_eq!(installation.names(), [name]);
        assert_eq!(fs::read_to_string(&path).unwrap(), other);
        replace(Some(Seen::of(&path.metadata().unwrap()))).unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), HEADER);
    }

    /// A process that is gone.
    fn ended() -> u32 {
        let mut ended = Command::new("true").spawn().unwrap();
        (ended.id(), ended.wait().unwrap()).0
    }

    /// The next start of the engine refuses a directory with one file more.
    #[test]
    fn an_import_leaves_no_more_files_than_the_engine_takes() {
        let installation = Installation::with("0123456789ab-usage.csv");
        for index in 2..LARGEST_DIRECTORY {
            installation.write(&format!("{index:012x}-a.csv"), HEADER);
        }
        // One that is about to be taken away does not count.
        let abandoned = format!(".cursor-{}-00000000-0000-4000-8000-000000000001.tmp", ended());
        installation.write(&abandoned, "");
        let file = File::options().append(true).open(installation.at(&abandoned)).unwrap();
        file.set_modified(SystemTime::UNIX_EPOCH).unwrap();
        let last = format!("{HEADER}last\n");
        assert!(!installation.keep(&last, &uploaded()).unwrap().is_known);
        for text in [&last, HEADER] {
            let kept = installation.keep(text, &uploaded());
            assert!(matches!(kept, Err(KeptExportError::TooMany)), "{kept:?}");
        }
        assert_eq!(installation.names().len(), LARGEST_DIRECTORY);
        installation.exports.make_private().unwrap();
        assert_eq!(installation.exports.paths().unwrap().len(), LARGEST_DIRECTORY);
    }

    #[test]
    fn what_an_import_left_behind_is_taken_away_once_its_process_is_gone() {
        const ID: &str = "00000000-0000-4000-8000-000000000001";
        let installation = Installation::with("0123456789ab-usage.csv");
        let ended = ended();
        let now = SystemTime::UNIX_EPOCH + Duration::from_secs(NOW.as_second().unsigned_abs());
        let gone = format!(".cursor-{ended}-{ID}.tmp");
        let young = format!(".cursor-{ended}-10000000-0000-4000-8000-000000000001.tmp");
        let running = format!(".cursor-{}-{ID}.tmp", std::process::id());
        let others = [
            ".cursor-1.tmp",
            &format!(".cursor-one-{ID}.tmp"),
            &format!(".cursor-{ended}-{ID}"),
        ];
        for name in [&gone, &young, &running].into_iter().map(String::as_str).chain(others) {
            installation.write(name, "");
            let file = File::options().append(true).open(installation.at(name)).unwrap();
            file.set_modified(now - Duration::from_secs(5)).unwrap();
        }
        let file = File::options().append(true).open(installation.at(&young)).unwrap();
        file.set_modified(now).unwrap();
        assert_eq!(installation.exports.paths().unwrap().len(), 1);
        // Even an import of what is no export.
        assert!(installation.keep("none", &uploaded()).is_err());
        let names = installation.names();
        assert!(!names.contains(&gone));
        for name in [young.as_str(), &running].into_iter().chain(others) {
            assert!(names.iter().any(|found| found == name), "{name}");
        }

        installation.write(&gone, "");
        installation.give(&gone, 0o644);
        assert!(matches!(
            installation.keep(HEADER, &uploaded()),
            Err(KeptExportError::Unsafe(_))
        ));
        assert!(installation.names().contains(&gone));
    }
}
