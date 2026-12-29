//! Run with cargo test --ignored in a checkout with Bun and the workspace dependencies.

use std::env;
use std::fs;
use std::io::{BufRead as _, BufReader};
use std::os::unix::fs::PermissionsExt as _;
use std::os::unix::process::ExitStatusExt as _;
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

use ai_usage_platform::clock::Clock;
use rustix::process::{Signal, getpid, kill_process};
use serde_json::json;

use super::*;
use crate::alone_at;
use crate::directory::moment;
use crate::library::SkillsError;
use crate::lock;

const BEFORE: &[u8] = b"before";
const AFTER: &[u8] = b"after";
const THEIRS: &[u8] = b"theirs";

fn bun(home: &Path, script: &str) -> Command {
    let mut command = Command::new("bun");
    command
        .current_dir(Path::new(env!("CARGO_MANIFEST_DIR")).join("../.."))
        .env("HOME", home)
        .arg("--no-install");
    if let Ok(modules) = env::var("SKILLS_NODE_MODULES") {
        let config = home.join("tsconfig.json");
        let options = json!({"compilerOptions": {"baseUrl": modules, "paths": {"effect/*": ["effect/dist/*"]}}});
        fs::write(&config, options.to_string()).unwrap();
        command.arg(format!("--tsconfig-override={}", config.display()));
    }
    command.arg("-e").arg(script);
    command
}

fn save(directory: &Directory, old: &[u8], new: &[u8]) -> Result<Option<crate::library::Refusal>, SkillsError> {
    let clock = Clock::from_environment().unwrap();
    lock::alone_to_look(directory, LOCK, &clock, |held| {
        held.sync()?;
        Ok(edit(directory, held.owner, &Digest::of(old), new)?)
    })
}

const READ: &str = r#"
import { createSkillsApplication } from './packages/skills/src/application.ts';
const home = process.env.HOME;
const now = Date.now;
Date.now = () => now() + 60000; // Even an unsigned lock has expired.
const app = createSkillsApplication({
  homePath: home,
  readConfig: async () => ({skills: {sourceRepoPath: home, targets: {}}}),
});
const doc = await app.readMarkdown('one');
const snapshot = await app.readSnapshot();
if (doc.content !== process.env.EXPECTED || snapshot.skills.length !== 1 ||
    snapshot.skills[0].name !== 'one' || snapshot.diagnostics.some(d => d.code === 'SkillMarkdownRecoveryConflict')) {
  throw Error(JSON.stringify({doc, snapshot}));
}
"#;

fn stop() -> ! {
    kill_process(getpid(), Signal::KILL).unwrap();
    unreachable!()
}

fn run_child(cut: usize, scenario: &str) {
    let conflict = scenario != "save";
    let replace = scenario == "replace";
    let path = env::current_dir().unwrap();
    let directory = Directory::at(path.to_str().unwrap()).unwrap();
    let mut remaining = cut;
    let at = path.clone();
    let swap = move |call: &str, name: &str| {
        if replace && call == "rename" && name == MARKDOWN {
            fs::write(at.join("other"), THEIRS).unwrap();
            fs::rename(at.join("other"), at.join(MARKDOWN)).unwrap();
        }
        Ok(())
    };
    let mut changed = replace;
    let mut rolling_back = false;
    let intervene = move |_| {
        if conflict {
            let temporary = fs::read_dir(&path)?
                .flatten()
                .any(|entry| entry.path().extension().is_some_and(|ext| ext == "tmp"));
            if temporary && !changed {
                fs::write(path.join(CLAIM), THEIRS)?;
                changed = true;
            }
            // Count from the first repair, when either reader can recognize the editor's text.
            rolling_back |= changed
                && fs::read_to_string(path.join(JOURNAL))
                    .unwrap_or_default()
                    .contains(Digest::of(THEIRS).as_str());
            if !rolling_back {
                return Ok(());
            }
        }
        if remaining == 0 {
            stop();
        }
        remaining -= 1;
        Ok(())
    };
    let answer = moment::before_each(intervene, || {
        let answer = moment::intercept(swap, || save(&directory, BEFORE, AFTER)).unwrap();
        moment::before_a_change().unwrap();
        answer
    });
    assert_eq!(answer, conflict.then_some(crate::library::Refusal::Conflict));
}

#[test]
#[ignore = "runs the TypeScript reader and scanner with Bun"]
fn typescript_after_a_kill() {
    const CUT: &str = "SKILLS_TEST_CUT";
    if let Ok(cut) = env::var(CUT) {
        run_child(cut.parse().unwrap(), &env::var("SKILLS_TEST_SCENARIO").unwrap());
        return;
    }
    for scenario in ["save", "replace", "open"] {
        let conflict = scenario != "save";
        for cut in 0.. {
            let temp = tempfile::tempdir().unwrap();
            let home = temp.path().canonicalize().unwrap();
            let path = home.join("skills/one");
            fs::create_dir_all(&path).unwrap();
            fs::write(path.join(MARKDOWN), BEFORE).unwrap();
            let mut child = Command::new(env::current_exe().unwrap());
            child
                .current_dir(&path)
                .env("HOME", &home)
                .env(CUT, cut.to_string())
                .args(["--ignored", "--exact", "recovery::cross::typescript_after_a_kill"])
                .stdout(Stdio::null());
            child.env("SKILLS_TEST_SCENARIO", scenario);
            let status = child.status().unwrap();
            if status.success() {
                assert!(cut >= if conflict { 5 } else { 30 });
                break;
            }
            assert_eq!(status.signal(), Some(9), "at {cut}");
            let expected = fs::read(path.join(MARKDOWN))
                .or_else(|_| fs::read(path.join(CLAIM)))
                .unwrap();
            if conflict {
                assert_eq!(expected, THEIRS);
            } else {
                assert!(expected == BEFORE || expected == AFTER);
            }
            assert!(
                bun(&home, READ)
                    .env("EXPECTED", std::str::from_utf8(&expected).unwrap())
                    .status()
                    .unwrap()
                    .success(),
                "at {cut}"
            );
            let directory = Directory::at(path.to_str().unwrap()).unwrap();
            let clock = Clock::from_environment().unwrap();
            lock::alone(&directory, LOCK, &clock, || {
                assert_eq!(recover(&directory, &Directory::sync)?, Recovery::Ready);
                Ok::<_, SkillsError>(())
            })
            .unwrap();
            assert_eq!(fs::read(path.join(MARKDOWN)).unwrap(), expected);
            assert_eq!(fs::read_dir(path).unwrap().count(), 1);
        }
    }
}

const WRITE: &str = r#"
import { writeSkillMarkdownWithHooks } from './packages/skills/src/skill-markdown-io.ts';
import { existsSync } from 'node:fs';
const home = process.env.HOME;
const first = process.env.FIRST === 'yes';
const input = {
  sourceRepoPath: home, skillName: 'one',
  baseSha256: new Bun.CryptoHasher('sha256').update(first ? 'before' : 'rust').digest('hex'),
  content: first ? 'typescript' : 'rust and typescript',
};
if (!first) console.log('waiting');
const result = await writeSkillMarkdownWithHooks(input, {afterClaim: async () => {
  if (!first) return;
  console.log('holding');
  for (let i = 0; i < 500 && !existsSync(home + '/release'); i++) await Bun.sleep(10);
}});
if (!result.ok) throw Error(JSON.stringify(result));
"#;

fn start(home: &Path, script: &str, first: bool) -> Child {
    let mut child = bun(home, script)
        .env("FIRST", if first { "yes" } else { "no" })
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut line = String::new();
    BufReader::new(child.stdout.take().unwrap())
        .read_line(&mut line)
        .unwrap();
    assert_eq!(line.trim(), if first { "holding" } else { "waiting" });
    child
}

#[test]
#[ignore = "shares a live lock with Bun"]
fn each_writer_waits_for_the_other() {
    let temp = tempfile::tempdir().unwrap();
    let home = temp.path().canonicalize().unwrap();
    let path = home.join("skills/one");
    fs::create_dir_all(&path).unwrap();
    let directory = Directory::at(path.to_str().unwrap()).unwrap();
    fs::write(path.join(MARKDOWN), BEFORE).unwrap();
    let mut child = start(&home, WRITE, true);
    let release = home.join("release");
    let retry = move |change| {
        if change == 1 {
            fs::write(&release, "")?;
        }
        Ok(())
    };
    assert_eq!(
        moment::before_each(retry, || save(&directory, b"typescript", b"both")).unwrap(),
        None
    );
    assert!(child.wait().unwrap().success());
    assert_eq!(fs::read(path.join(MARKDOWN)).unwrap(), b"both");

    let clock = Clock::from_environment().unwrap();
    let mut child = lock::alone_to_look(&directory, LOCK, &clock, |held| {
        held.sync()?;
        let mut child = start(&home, WRITE, false);
        std::thread::sleep(Duration::from_millis(150));
        assert!(child.try_wait().unwrap().is_none());
        assert_eq!(edit(&directory, held.owner, &Digest::of(b"both"), b"rust")?, None);
        Ok::<_, SkillsError>(child)
    })
    .unwrap();
    assert!(child.wait().unwrap().success());
    assert_eq!(fs::read(path.join(MARKDOWN)).unwrap(), b"rust and typescript");
    assert_eq!(fs::read_dir(path).unwrap().count(), 1);
}

const CHANGE_A_TARGET: &str = r#"
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { projectionLockIdentityForTarget, withSkillProjectionLock } from './packages/skills/src/projection-lock.ts';
const home = process.env.HOME;
const first = process.env.FIRST === 'yes';
const note = home + '/target/note';
const identity = await projectionLockIdentityForTarget(home + '/target');
if (!first) console.log('waiting');
await withSkillProjectionLock(home + '/state', identity, async () => {
  if (first) console.log('holding');
  for (let i = 0; first && i < 6000 && !existsSync(home + '/release'); i++) await Bun.sleep(10);
  writeFileSync(note, first ? 'typescript' : readFileSync(note, 'utf8') + ' and typescript');
});
"#;

/// Whoever comes second finds what the first one wrote at the end.
#[test]
#[ignore = "shares a live lock with Bun"]
fn a_target_has_one_lock_in_both_applications() {
    let temp = tempfile::tempdir().unwrap();
    let home = temp.path().canonicalize().unwrap();
    let [state, target] = ["state", "target"].map(|name| home.join(name));
    fs::create_dir(&target).unwrap();
    let note = target.join("note");
    let clock = Clock::from_environment().unwrap();
    let [state_path, target_path] = [&state, &target].map(|path| path.to_str().unwrap());

    let mut child = start(&home, CHANGE_A_TARGET, true);
    let release = home.join("release");
    // It changes the permissions of the locks, and tries to make its own. Then it found the one of the other.
    let retry = move |change| {
        if change == 2 {
            fs::write(&release, "")?;
        }
        Ok(())
    };
    let read = || fs::read_to_string(&note).unwrap();
    let found = moment::before_each(retry, || alone_at(state_path, target_path, &clock, read));
    assert_eq!(found.unwrap(), "typescript");
    assert!(child.wait().unwrap().success());

    let locks = state.join("skills-projection-locks");
    let mut child = alone_at(state_path, target_path, &clock, || {
        // Whoever comes for a lock closes their directory to others first.
        fs::set_permissions(&locks, fs::Permissions::from_mode(0o750)).unwrap();
        let mut child = start(&home, CHANGE_A_TARGET, false);
        let begun = Instant::now();
        while fs::metadata(&locks).unwrap().permissions().mode() & 0o777 != 0o700 {
            assert!(begun.elapsed() < Duration::from_secs(60), "nobody comes for the lock");
            std::thread::sleep(Duration::from_millis(5));
        }
        // One that does not wait for this lock is through by then, and read the note as it was.
        std::thread::sleep(Duration::from_secs(1));
        assert!(child.try_wait().unwrap().is_none());
        fs::write(&note, "rust").unwrap();
        child
    })
    .unwrap();
    assert!(child.wait().unwrap().success());
    assert_eq!(fs::read(note).unwrap(), b"rust and typescript");
}
