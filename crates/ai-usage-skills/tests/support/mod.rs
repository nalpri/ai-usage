//! Trees of files, made from their description and described again.

use std::ffi::OsStr;
use std::fs::{self, Permissions};
use std::os::unix::ffi::OsStrExt as _;
use std::os::unix::fs::{MetadataExt as _, PermissionsExt as _, symlink};
use std::path::{Path, PathBuf};

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use serde::Deserialize;
use sha2::{Digest as _, Sha256};
use tempfile::TempDir;

/// An entry of a tree, as `golden/disk.js` tells.
#[derive(Debug, Deserialize)]
pub(crate) struct Entry {
    path: String,
    /// In base64.
    name: Option<String>,
    text: Option<String>,
    times: Option<usize>,
    /// In base64.
    bytes: Option<String>,
    link: Option<String>,
    same: Option<String>,
    mode: Option<u32>,
}

pub(crate) struct Tree {
    directory: TempDir,
    root: PathBuf,
}

impl Tree {
    pub(crate) fn planted(entries: &[Entry]) -> Self {
        let directory = TempDir::new().unwrap();
        let root = directory.path().canonicalize().unwrap();
        let mut modes = Vec::new();
        for entry in entries {
            let mut place = root.join(&entry.path);
            if let Some(name) = &entry.name {
                let bytes = STANDARD.decode(name).unwrap();
                // APFS cannot store this name. A closed file under the decoded name gives the scanner the same
                // unreadable reference. Its contents and permissions stay unchanged throughout the test.
                if cfg!(target_os = "macos") {
                    place.push(String::from_utf8_lossy(&bytes).as_ref());
                } else {
                    place.push(OsStr::from_bytes(&bytes));
                }
            }
            if let Some(link) = &entry.link {
                symlink(link.replace("<root>", root.to_str().unwrap()), &place).unwrap();
                continue;
            }
            if let Some(same) = &entry.same {
                fs::hard_link(root.join(same), &place).unwrap();
                continue;
            }
            let mut usual = 0o644;
            if let Some(text) = &entry.text {
                fs::write(&place, text.repeat(entry.times.unwrap_or(1))).unwrap();
            } else if let Some(bytes) = &entry.bytes {
                fs::write(&place, STANDARD.decode(bytes).unwrap()).unwrap();
            } else {
                fs::create_dir_all(&place).unwrap();
                usual = 0o755;
            }
            let mode = if cfg!(target_os = "macos") && entry.name.is_some() {
                0
            } else {
                entry.mode.unwrap_or(usual)
            };
            modes.push((place, mode));
        }
        for (place, mode) in modes.iter().rev() {
            fs::set_permissions(place, Permissions::from_mode(*mode)).unwrap();
        }
        Self { directory, root }
    }

    pub(crate) fn root(&self) -> &str {
        self.root.to_str().unwrap()
    }

    /// Every entry with its mode and what it holds, and of a file how many names it has.
    pub(crate) fn listing(&self) -> Vec<String> {
        let mut lines = Vec::new();
        self.visit(&self.root, &mut lines);
        lines
    }

    fn visit(&self, directory: &Path, lines: &mut Vec<String>) {
        for entry in fs::read_dir(directory).unwrap() {
            let place = entry.unwrap().path();
            let metadata = place.symlink_metadata().unwrap();
            let mode = metadata.mode() & 0o777;
            let bytes = place.strip_prefix(&self.root).unwrap().as_os_str().as_bytes();
            let shown: String = bytes.iter().copied().map(char::from).collect();
            if metadata.is_symlink() {
                let link = fs::read_link(&place).unwrap();
                let link = link.to_str().unwrap().replace(self.root(), "<root>");
                lines.push(format!("{shown} -> {link}"));
            } else if metadata.is_dir() {
                lines.push(format!("{shown}/ {mode:o}"));
                fs::set_permissions(&place, Permissions::from_mode(0o700)).unwrap();
                self.visit(&place, lines);
                fs::set_permissions(&place, Permissions::from_mode(mode)).unwrap();
            } else {
                fs::set_permissions(&place, Permissions::from_mode(0o600)).unwrap();
                let digest = hex::encode(Sha256::digest(fs::read(&place).unwrap()));
                fs::set_permissions(&place, Permissions::from_mode(mode)).unwrap();
                lines.push(format!("{shown} {mode:o} {} {digest}", metadata.nlink()));
            }
        }
    }
}

impl Drop for Tree {
    /// A directory that nobody may enter cannot be emptied either.
    fn drop(&mut self) {
        let mut directories = vec![self.directory.path().to_path_buf()];
        while let Some(directory) = directories.pop() {
            drop(fs::set_permissions(&directory, Permissions::from_mode(0o700)));
            let entries = fs::read_dir(&directory).into_iter().flatten().flatten();
            let below = entries.filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_dir()));
            directories.extend(below.map(|entry| entry.path()));
        }
    }
}
