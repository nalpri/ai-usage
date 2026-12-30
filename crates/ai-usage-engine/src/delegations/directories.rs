//! The directory that a job has to itself while it runs. The client writes there what nobody but the engine should read.

use std::fs;
use std::path::{Component, Path, PathBuf};

use crate::private_directory::{self, PrivateDirectoryError};

/// Holds one directory for each job.
const DIRECTORY: &str = "delegation";

#[derive(Clone)]
pub(super) struct Directories(PathBuf);

impl Directories {
    pub(super) fn below(state: &Path) -> Self {
        Self(state.join(DIRECTORY))
    }

    /// The one of a job, right below the one of all jobs. `None` for an id that leads anywhere else: one that is read from
    /// a row may hold anything, and what is found here is made and removed.
    fn of(&self, id: &str) -> Option<PathBuf> {
        let mut parts = Path::new(id).components();
        let is_name = matches!(parts.next(), Some(Component::Normal(name)) if name == id);
        (is_name && parts.next().is_none()).then(|| self.0.join(id))
    }

    pub(super) fn make(&self, id: &str) -> Result<PathBuf, PrivateDirectoryError> {
        let directory = self
            .of(id)
            .ok_or_else(|| PrivateDirectoryError::Unsafe(self.0.clone()))?;
        private_directory::ensure(&self.0)?;
        private_directory::ensure(&directory)?;
        Ok(directory)
    }

    /// With what the client left in it. One that cannot be removed stays.
    pub(super) fn remove(&self, id: &str) {
        if let Some(directory) = self.of(id) {
            drop(fs::remove_dir_all(directory));
        }
    }
}

#[cfg(test)]
mod tests {
    use std::os::unix::fs::PermissionsExt as _;

    use super::*;

    /// Only the path is looked at. Nothing is made or removed for these ids, whatever becomes of the rule.
    #[test]
    fn an_id_that_leads_anywhere_else_names_no_directory() {
        let directories = Directories::below(Path::new("/state"));
        assert_eq!(
            directories.of("job-one"),
            Some(PathBuf::from("/state/delegation/job-one"))
        );
        for id in [
            "",
            ".",
            "..",
            "../job-one",
            "job-one/deep",
            "job-one/",
            "./job-one",
            "/job-one",
        ] {
            assert_eq!(directories.of(id), None, "{id}");
        }
    }

    #[test]
    fn a_job_has_a_private_directory_until_it_is_removed_with_what_is_in_it() {
        let place = tempfile::tempdir().unwrap();
        let state = place.path().canonicalize().unwrap().join("state");
        let directories = Directories::below(&state);
        let (own, other) = (
            directories.make("job-one").unwrap(),
            directories.make("job-two").unwrap(),
        );
        let mode = |path: &Path| fs::metadata(path).unwrap().permissions().mode() & 0o777;
        assert_eq!(own, state.join("delegation/job-one"));
        assert_eq!((mode(&state.join("delegation")), mode(&own)), (0o700, 0o700));

        fs::write(own.join("last"), "private").unwrap();
        directories.remove("job-one");
        assert!(!own.exists() && other.exists());
        // One that is gone already is no failure.
        directories.remove("job-one");
        assert!(other.exists());
    }
}
