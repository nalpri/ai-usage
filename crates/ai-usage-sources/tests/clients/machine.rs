//! A machine with the client of one service, whose answers the tests write.

use std::fs;
use std::path::PathBuf;

use ai_usage_platform::process::environment::Environment;
use tempfile::TempDir;

use super::clients::{silence, stand_in};

/// How a call fails in the process itself.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) enum Way {
    Silent,
    Endless,
    Killed,
}

impl Way {
    /// How many programs say nothing when one call fails like this.
    pub(crate) fn silent(self) -> usize {
        usize::from(self == Self::Silent)
    }
}

pub(crate) struct Machine {
    pub(crate) directory: TempDir,
    /// What a run is given beside the variables of every process.
    pub(crate) more: Vec<(&'static str, String)>,
    /// So much of an answer is read, and not a byte more.
    read: usize,
}

impl Machine {
    pub(crate) fn with(program: &str, read: usize) -> Self {
        let directory = TempDir::new().unwrap();
        stand_in(program, directory.path());
        Self {
            directory,
            more: Vec::new(),
            read,
        }
    }

    pub(crate) fn path(&self, name: &str) -> PathBuf {
        self.directory.path().join(name)
    }

    pub(crate) fn answers(&self, name: &str, code: i32, text: &str) {
        fs::write(self.path(name), text).unwrap();
        fs::write(self.path(&format!("{name}.code")), code.to_string()).unwrap();
    }

    /// This call has no end of its own that anybody could read.
    pub(crate) fn fails(&self, name: &str, way: Way) {
        match way {
            Way::Silent => fs::write(self.path(&format!("{name}.stays")), "").unwrap(),
            Way::Endless => self.answers(name, 0, &" ".repeat(self.read + 1)),
            Way::Killed => fs::write(self.path(&format!("{name}.dies")), "").unwrap(),
        }
    }

    /// Does this without waiting for so many silent programs: the clock stands still until they say nothing any more, and
    /// then leaps to the end of their time. So the machine may be as slow as it is.
    pub(crate) async fn without_waiting<Told>(&self, silent: usize, run: impl Future<Output = Told>) -> Told {
        if silent == 0 {
            return run.await;
        }
        tokio::time::pause();
        let started = tokio::time::Instant::now();
        let (told, ()) = tokio::join!(run, silence(self.directory.path(), silent));
        let waited = started.elapsed();
        tokio::time::resume();
        assert_eq!(waited.as_secs(), 10, "{waited:?}");
        told
    }

    /// It finds no program of the machine that runs the tests, which may have one of the same name.
    pub(crate) fn environment(&self) -> Environment {
        let own = [
            ("PATH", self.directory.path().display().to_string()),
            ("HOME", "/nowhere".to_owned()),
            ("SSH_AUTH_SOCK", "/secret".to_owned()),
        ];
        own.into_iter().chain(self.more.clone()).collect()
    }

    pub(crate) fn text(&self, name: &str) -> String {
        fs::read_to_string(self.path(name)).unwrap_or_default()
    }

    /// The names of the calls.
    pub(crate) fn calls(&self) -> Vec<String> {
        let asked = self.text("asked");
        asked
            .lines()
            .map(|call| call.split('\t').next().unwrap().to_owned())
            .collect()
    }
}
