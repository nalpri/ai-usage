//! Run with cargo test --ignored in a checkout with Bun and the workspace dependencies.

use std::cell::Cell;
use std::env;
use std::fs;
use std::io::{BufRead as _, BufReader};
use std::os::unix::fs::PermissionsExt as _;
use std::os::unix::process::ExitStatusExt as _;
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::rc::Rc;
use std::time::{Duration, Instant};

use ai_usage_platform::clock::Clock;
use rustix::process::{Signal, getpid, kill_process};
use serde_json::json;

use super::*;
use crate::alone_at;
use crate::directory::moment;
use crate::library::{Library, Refusal, SkillsError};
use crate::lock;
use crate::name::SkillName;
use crate::settings::Settings;

const BEFORE: &[u8] = b"before";
const AFTER: &[u8] = b"after";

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

fn save(directory: &Directory, old: &[u8], new: &[u8]) -> Result<Option<Refusal>, SkillsError> {
    let clock = Clock::from_environment().unwrap();
    lock::alone(directory, LOCK, &clock, || Ok(edit(directory, &Digest::of(old), new)?))
}

/// Saves in the current directory, and kills itself once it has done so much.
fn save_until(cut: usize) {
    let left = Rc::new(Cell::new(cut));
    let step = move || {
        if left.get() == 0 {
            kill_process(getpid(), Signal::KILL).unwrap();
        }
        left.set(left.get() - 1);
    };
    let at_call = {
        let step = step.clone();
        move |call: &str, _: &[&str]| {
            // All the other changes are steps of their own.
            if matches!(call, "chmod" | "write") {
                step();
            }
            Ok(())
        }
    };
    let before_change = move |_| {
        step();
        Ok(())
    };
    let path = env::current_dir().unwrap();
    let directory = Directory::at(path.to_str().unwrap()).unwrap();
    let work = || moment::intercept(at_call, || save(&directory, BEFORE, AFTER));
    assert_eq!(moment::before_each(before_change, work).unwrap(), None);
}

const READ: &str = r#"
import { createSkillsApplication } from './packages/skills/src/application.ts';
const now = Date.now;
Date.now = () => now() + 60000; // Even an unsigned lock has expired.
const answers = [];
for (let cut = 0; cut < Number(process.env.CUTS); cut += 1) {
  const home = `${process.env.HOME}/typescript/${cut}`;
  const app = createSkillsApplication({
    homePath: home,
    readConfig: async () => ({ skills: { sourceRepoPath: home, targets: {} } }),
  });
  const read = app.readMarkdown('one');
  const content = await read.then((document) => document.content, (error) => `failed: ${error.message}`);
  const { diagnostics } = await app.readSnapshot();
  answers.push([content, diagnostics.map((diagnostic) => diagnostic.code)]);
}
await Bun.write(`${process.env.HOME}/answers.json`, JSON.stringify(answers));
"#;

/// What the document of this home is, or why there is none, and what the snapshot says about it.
fn read(home: &Path) -> (String, Vec<String>) {
    let settings = json!({"sourceRepoPath": home, "targets": {}});
    let settings = Settings::new(serde_json::from_value(settings).unwrap()).unwrap();
    // Even an unsigned lock has expired.
    let clock = Clock::frozen(Clock::from_environment().unwrap().now() + jiff::SignedDuration::from_mins(1));
    let library = Library::new(settings, home.to_str().unwrap(), clock).unwrap();
    let content = match library.markdown(&SkillName::parse("one").unwrap()) {
        Ok(document) => document.content,
        Err(error) => format!("failed: {error}"),
    };
    let diagnostics = library.snapshot().unwrap().diagnostics;
    let codes = diagnostics.iter().map(|diagnostic| diagnostic.code.to_owned());
    (content, codes.collect())
}

#[test]
#[ignore = "runs the TypeScript reader and scanner with Bun"]
fn both_applications_read_the_same_after_a_kill() {
    const CUT: &str = "SKILLS_TEST_CUT";
    if let Ok(cut) = env::var(CUT) {
        save_until(cut.parse().unwrap());
        return;
    }
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().canonicalize().unwrap();
    let home = |reader: &str, cut: usize| root.join(reader).join(cut.to_string());
    let is_killed = |reader: &str, cut: usize| {
        let skill = home(reader, cut).join("skills/one");
        fs::create_dir_all(&skill).unwrap();
        fs::write(skill.join(MARKDOWN), BEFORE).unwrap();
        let mut child = Command::new(env::current_exe().unwrap());
        child
            .current_dir(skill)
            .env("HOME", &root)
            .env(CUT, cut.to_string())
            .args([
                "--ignored",
                "--exact",
                "recovery::cross::both_applications_read_the_same_after_a_kill",
            ])
            .stdout(Stdio::null());
        let status = child.status().unwrap();
        assert!(status.success() || status.signal() == Some(9), "at {cut}");
        !status.success()
    };
    let cuts = (0..)
        .take_while(|cut| is_killed("rust", *cut) && is_killed("typescript", *cut))
        .count();
    assert!(cuts > 30, "{cuts}");
    assert!(
        bun(&root, READ)
            .env("CUTS", cuts.to_string())
            .status()
            .unwrap()
            .success()
    );
    let answers = fs::read_to_string(root.join("answers.json")).unwrap();
    let answers: Vec<(String, Vec<String>)> = serde_json::from_str(&answers).unwrap();
    assert_eq!(answers.len(), cuts);
    for (cut, answer) in answers.into_iter().enumerate() {
        let left = |reader: &str| disturbed::shown(&home(reader, cut).join("skills/one"), &[]).1;
        assert_eq!(read(&home("rust", cut)), answer, "at {cut}");
        assert_eq!(left("rust"), left("typescript"), "at {cut}");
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
const now = Date.now;
let looks = 0;
Date.now = () => {
  looks += 1; // A look at a lock that somebody holds asks for the time.
  if (!first && looks === 20) console.log('waiting');
  return now();
};
const result = await writeSkillMarkdownWithHooks(input, {afterClaim: async () => {
  if (!first) return;
  console.log('holding');
  for (let i = 0; i < 6000 && !existsSync(home + '/release'); i++) await Bun.sleep(10);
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
    let mut child = lock::alone(&directory, LOCK, &clock, || {
        let mut child = start(&home, WRITE, false);
        assert!(child.try_wait().unwrap().is_none());
        assert_eq!(edit(&directory, &Digest::of(b"both"), b"rust")?, None);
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
