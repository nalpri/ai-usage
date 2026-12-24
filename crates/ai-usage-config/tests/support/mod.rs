//! Processes that write to one home at the same moment.
#![allow(clippy::unwrap_used, reason = "a fixture that cannot be made fails its test")]
#![allow(dead_code, unreachable_pub, reason = "each test program uses its own part")]

use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::Duration;

use ai_usage_config::files::ConfigFiles;
use ai_usage_platform::clock::Clock;

const HOME: &str = "AI_USAGE_TEST_HOME_OF_A_WRITER";
const INDEX: &str = "AI_USAGE_TEST_WRITER";

pub fn files(home: &Path) -> ConfigFiles {
    ConfigFiles::new(home, &home.join("installation"))
}

pub fn clock() -> Clock {
    Clock::from_environment().unwrap()
}

/// The names in the private directory, where a writer leaves nothing but the files.
pub fn private_names(home: &Path) -> Vec<String> {
    let entries = fs::read_dir(home.join(".config/ai-usage")).unwrap();
    entries
        .map(|entry| entry.unwrap().file_name().into_string().unwrap())
        .collect()
}

/// Writers that wait for each other before they start.
pub struct Writers<'a> {
    home: &'a Path,
    processes: Vec<Child>,
}

impl<'a> Writers<'a> {
    pub fn new(home: &'a Path) -> Self {
        fs::create_dir(home.join("ready")).unwrap();
        Self {
            home,
            processes: Vec::new(),
        }
    }

    pub fn result(home: &Path, index: usize) -> PathBuf {
        home.join(format!("result-{index}.json"))
    }

    /// Starts this test program again for the one test `test`, which asks [`turn`] whether it is a writer.
    pub fn start(&mut self, test: &str) {
        self.start_by(&mut Command::new(std::env::current_exe().unwrap()), test);
    }

    /// The same, where `program` runs this test program with the arguments it gets.
    pub fn start_by(&mut self, program: &mut Command, test: &str) {
        let process = program
            .args(["--exact", "--include-ignored", test])
            .env(HOME, self.home)
            .env(INDEX, self.processes.len().to_string())
            .stdout(Stdio::null())
            .spawn();
        self.processes.push(process.unwrap());
    }

    /// Starts a script of the TypeScript application. `arguments` gets the number of the writer, the directory in which it
    /// says that it is ready, and the file it waits for.
    pub fn start_typescript(&mut self, script: &str, arguments: impl Fn(usize, &Path, &Path) -> Vec<PathBuf>) {
        let script = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../packages/local-machine/src/testing")
            .join(script);
        let arguments = arguments(self.processes.len(), &self.home.join("ready"), &self.home.join("go"));
        let process = Command::new("bun")
            .arg("--no-env-file")
            .arg(script)
            .arg(self.home)
            .args(arguments)
            .env("HOME", self.home)
            .spawn();
        self.processes.push(process.unwrap());
    }

    /// Lets the last one write, and kills it so long after.
    pub fn kill_last(&mut self, after: Duration) {
        fs::write(self.home.join("go"), "").unwrap();
        let ready = self.home.join("ready").join((self.processes.len() - 1).to_string());
        let process = self.processes.last_mut().unwrap();
        while !ready.exists() {
            assert!(process.try_wait().unwrap().is_none());
            std::thread::sleep(Duration::from_millis(1));
        }
        std::thread::sleep(after);
        process.kill().unwrap();
        process.wait().unwrap();
    }

    /// Lets them all write, and waits until they have.
    pub fn finish(mut self) {
        while fs::read_dir(self.home.join("ready")).unwrap().count() < self.processes.len() {
            let mut processes = self.processes.iter_mut();
            assert!(processes.all(|process| process.try_wait().unwrap().is_none()));
            std::thread::sleep(Duration::from_millis(5));
        }
        fs::write(self.home.join("go"), "").unwrap();
        for process in &mut self.processes {
            assert!(process.wait().unwrap().success());
        }
    }
}

/// The home and the number of this writer, once all are ready. `None` in the process that starts them.
pub fn turn() -> Option<(PathBuf, usize)> {
    let home = PathBuf::from(std::env::var_os(HOME)?);
    let index = std::env::var(INDEX).unwrap();
    fs::write(home.join("ready").join(&index), "").unwrap();
    while !home.join("go").exists() {
        std::thread::sleep(Duration::from_millis(1));
    }
    Some((home, index.parse().unwrap()))
}
