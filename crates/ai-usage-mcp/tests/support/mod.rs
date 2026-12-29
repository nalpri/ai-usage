//! A server of its own for each test, in a home that nothing else uses.
#![allow(
    dead_code,
    unreachable_pub,
    clippy::panic,
    clippy::unwrap_used,
    reason = "each test binary uses a part of it, and a fixture that cannot be made fails its test"
)]

use std::fs::Permissions;
use std::io::{BufRead as _, BufReader, Read as _, Write as _};
use std::os::unix::fs::PermissionsExt as _;
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::mpsc::{Receiver, RecvTimeoutError, channel};
use std::thread::sleep;
use std::time::{Duration, Instant};

use serde::Deserialize;
use tempfile::TempDir;

/// Longer than anything here takes, on a machine that has much else to do. No test waits that long to succeed.
pub const LONGEST: Duration = Duration::from_secs(60);

/// The program under test, as it knows itself.
pub fn program() -> PathBuf {
    Path::new(env!("CARGO_BIN_EXE_ai-usage-mcp")).canonicalize().unwrap()
}

/// The home of a person. It is empty, and nobody else may look into it.
pub struct Home(TempDir);

impl Home {
    pub fn new() -> Self {
        // A configuration that is reached through a link is refused.
        let root = Path::new(env!("CARGO_TARGET_TMPDIR")).canonicalize().unwrap();
        let home = TempDir::new_in(root).unwrap();
        std::fs::set_permissions(home.path(), Permissions::from_mode(0o700)).unwrap();
        Self(home)
    }

    pub fn path(&self) -> &Path {
        self.0.path()
    }

    pub fn at(&self, place: &str) -> PathBuf {
        self.path().join(place)
    }

    /// The program under test. Nothing of the machine that runs the tests reaches it.
    pub fn program(&self) -> Command {
        let mut program = Command::new(program());
        program
            .env_clear()
            .env("HOME", self.path())
            .env("PATH", self.at("programs"))
            .env("TMPDIR", self.path())
            .current_dir(self.path());
        program
    }
}

/// How a program ended.
#[derive(Debug, Deserialize, Eq, PartialEq)]
pub struct Ending {
    pub code: i32,
    pub errors: String,
    /// The lines that nobody read before.
    pub lines: Vec<String>,
}

impl Ending {
    pub fn quiet() -> Self {
        Self {
            code: 0,
            errors: String::new(),
            lines: Vec::new(),
        }
    }
}

/// A server and its client. The server does not outlive its test.
pub struct Conversation {
    server: Child,
    input: Option<ChildStdin>,
    lines: Receiver<String>,
}

impl Conversation {
    pub fn start(program: &mut Command) -> Self {
        let server = program
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        let mut server = server.spawn().unwrap();
        let (told, lines) = channel();
        let mut output = BufReader::new(server.stdout.take().unwrap());
        std::thread::spawn(move || {
            let mut line = String::new();
            while output.read_line(&mut line).unwrap() > 0 {
                let line = std::mem::take(&mut line);
                assert!(line.ends_with('\n'), "a line has no end: {line}");
                if told.send(line.trim_end_matches('\n').to_owned()).is_err() {
                    return;
                }
            }
        });
        Self {
            input: server.stdin.take(),
            server,
            lines,
        }
    }

    pub fn input(&mut self) -> &mut ChildStdin {
        self.input.as_mut().unwrap()
    }

    /// Everything at once, as one line or several.
    pub fn say(&mut self, text: &str) {
        self.input().write_all(format!("{text}\n").as_bytes()).unwrap();
    }

    /// The next line, or `None` when the server closed its output.
    pub fn line(&self) -> Option<String> {
        match self.lines.recv_timeout(LONGEST) {
            Ok(line) => Some(line),
            Err(RecvTimeoutError::Disconnected) => None,
            Err(RecvTimeoutError::Timeout) => panic!("the server says nothing"),
        }
    }

    /// Ends the input and waits for the server.
    pub fn end(mut self) -> Ending {
        self.input = None;
        self.ending()
    }

    /// Waits for a server that ends by itself.
    pub fn ending(&mut self) -> Ending {
        let status = ended(&mut self.server);
        let mut errors = String::new();
        self.server.stderr.take().unwrap().read_to_string(&mut errors).unwrap();
        Ending {
            code: status,
            errors,
            lines: std::iter::from_fn(|| self.line()).collect(),
        }
    }
}

impl Drop for Conversation {
    fn drop(&mut self) {
        drop(self.server.kill());
        drop(self.server.wait());
    }
}

/// The code of a program that is about to end.
pub fn ended(program: &mut Child) -> i32 {
    let begun = Instant::now();
    loop {
        if let Some(status) = program.try_wait().unwrap() {
            return status.code().unwrap();
        }
        assert!(begun.elapsed() < LONGEST, "the program does not end");
        sleep(Duration::from_millis(2));
    }
}
