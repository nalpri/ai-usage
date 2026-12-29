//! What the tests of the programs that are asked share: a stand-in that finds its tools, and one that says nothing.
#![allow(clippy::unwrap_used, reason = "the helpers of these tests fail with the test")]

use std::fs;
use std::os::unix::fs::symlink;
use std::path::Path;
use std::time::{Duration, Instant};

/// Far longer than a busy machine needs to start a program.
const PATIENCE: Duration = Duration::from_secs(60);

/// Puts the stand-in of this name into a directory. What it needs itself is on the path of the tests, which `tools` names.
pub(crate) fn stand_in(name: &str, directory: &Path) {
    let program = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/clients").join(name);
    symlink(program, directory.join(name)).unwrap();
    let tools = std::env::var("PATH").unwrap().replace('\'', r"'\''");
    fs::write(directory.join("tools"), format!("PATH='{tools}'\n")).unwrap();
}

/// Returns once so many calls of the stand-in in this directory say nothing any more. A clock of Tokio that stands still does not leap
/// before that, since a thread is busy.
pub(crate) async fn silence(directory: &Path, count: usize) {
    let stays = directory.join("stays");
    let waiting = tokio::task::spawn_blocking(move || {
        let began = Instant::now();
        while fs::read_to_string(&stays).unwrap_or_default().lines().count() < count {
            assert!(
                began.elapsed() < PATIENCE,
                "too few programs came to a call that says nothing"
            );
            std::thread::sleep(Duration::from_millis(5));
        }
    });
    waiting.await.unwrap();
}
