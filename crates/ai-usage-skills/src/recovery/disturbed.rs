//! An edit and a recovery while the disk fails, while the process ends, or while somebody else is at the files.
//!
//! `tests/golden/disturb.js` wrote down what the TypeScript code does then: its calls to the disk in their order, its answer
//! and the files that it leaves, and the same of each recovery after that. Here the same happens to the same files, and
//! everything has to be the same.

use std::cell::{Cell, RefCell};
use std::collections::BTreeMap;
use std::fs::{self, Permissions};
use std::io;
use std::iter;
use std::os::unix::fs::{MetadataExt as _, PermissionsExt as _};
use std::path::{Path, PathBuf};
use std::rc::Rc;
use std::sync::Mutex;
use std::sync::atomic::{AtomicUsize, Ordering};

use rustix::io::Errno;
use serde::Deserialize;
use serde_json::{Value, json};
use uuid::Uuid;

use super::edit::NotRestored;
use super::{CLAIM, JOURNAL, MARKDOWN, Recovery, edit, recover};
use crate::digest::Digest;
use crate::directory::{Directory, moment};
use crate::library::Refusal;

/// `tests/golden/disturbances.json`. A number is the place in the list of that name.
#[derive(Deserialize)]
struct Golden {
    texts: Vec<String>,
    calls: Vec<(char, String)>,
    /// The end of a recovery from it, and the files.
    states: Vec<(usize, Vec<Told>)>,
    /// The calls, the answer and the state.
    ends: Vec<(String, String, usize)>,
    edit: Table,
    failures: Failures,
    pairs: Vec<Pairs>,
    recoveries: Vec<Table>,
}

/// A name, the mode, and the number of the text, the other name of the same file, or `null` for a directory.
type Told = (String, String, Option<TextOrName>);

#[derive(Deserialize)]
#[serde(untagged)]
enum TextOrName {
    Text(usize),
    Name(String),
}

/// What came of all that may happen to one edit or to one recovery, each as the number of an end.
#[derive(Deserialize)]
struct Table {
    /// What an edit makes of the same files. Only the table of a recovery tells it.
    edit: Option<usize>,
    state: usize,
    usual: usize,
    without_links: usize,
    /// The number of a write, and what becomes of it.
    cuts: Vec<(usize, String, usize)>,
    /// What happens before a call. For one after the other, an end and how often it comes.
    rows: BTreeMap<String, Vec<(usize, usize)>>,
}

/// The text of an edit breaks off, and then a call of this number fails too.
#[derive(Deserialize)]
struct Failures {
    at: usize,
    ends: Vec<(usize, usize)>,
}

#[derive(Deserialize)]
struct Pairs {
    at: usize,
    ends: BTreeMap<String, usize>,
}

#[derive(Clone, Copy, Debug)]
enum Work {
    Edit,
    Recovery,
}

/// What happens, and before which call.
#[derive(Debug)]
struct Case<'a> {
    work: Work,
    state: usize,
    at: usize,
    what: &'a str,
    /// The call that fails as well.
    also: Option<usize>,
    end: usize,
}

/// What came of it.
#[derive(Debug, Eq, PartialEq)]
struct End {
    calls: Vec<String>,
    answer: String,
    files: Vec<File>,
}

/// A name, the mode, and what there is.
type File = (String, String, Holds);

#[derive(Debug, Eq, PartialEq)]
pub(super) enum Holds {
    Text(String),
    /// It is the same file as the one of this name.
    SameAs(String),
    /// It is a directory.
    Nothing,
}

const OPERATION: &str = "00000000-0000-4000-8000-000000000001";
const ANOTHER_OPERATION: &str = "00000000-0000-0000-0000-000000000002";
/// Longer than a document may be, and than a journal.
const LONG: usize = 262_145;
const SHOWN_LONG: &str = "<262145 times x>";

impl Golden {
    fn read() -> Self {
        serde_json::from_str(include_str!("../../tests/golden/disturbances.json")).unwrap()
    }

    fn end(&self, number: usize) -> End {
        let (calls, answer, state) = &self.ends[number];
        let names: BTreeMap<_, _> = self.calls.iter().map(|(letter, call)| (letter, call)).collect();
        let files = self.states[*state].1.iter().map(|(name, mode, holds)| {
            let holds = match holds {
                Some(TextOrName::Text(number)) => Holds::Text(self.texts[*number].clone()),
                Some(TextOrName::Name(other)) => Holds::SameAs(other.clone()),
                None => Holds::Nothing,
            };
            (name.clone(), mode.clone(), holds)
        });
        End {
            calls: calls.chars().map(|letter| names[&letter].clone()).collect(),
            answer: answer.clone(),
            files: files.collect(),
        }
    }

    fn cases(&self) -> Vec<Case<'_>> {
        let mut cases = self.edit.cases(Work::Edit);
        for pairs in &self.pairs {
            cases.extend(pairs.ends.iter().map(|(what, end)| Case {
                work: Work::Edit,
                state: self.edit.state,
                at: pairs.at,
                what,
                also: None,
                end: *end,
            }));
        }
        cases.extend(self.failures.ends.iter().map(|(also, end)| Case {
            work: Work::Edit,
            state: self.edit.state,
            at: self.failures.at,
            what: "half fails",
            also: Some(*also),
            end: *end,
        }));
        cases.extend(self.recoveries.iter().flat_map(|table| table.cases(Work::Recovery)));
        cases
    }
}

impl Table {
    fn cases(&self, work: Work) -> Vec<Case<'_>> {
        let state = self.state;
        let case = |work, at, what, end| Case {
            work,
            state,
            at,
            what,
            also: None,
            end,
        };
        let mut cases = vec![
            case(work, 0, "nothing", self.usual),
            case(work, 0, "is refused", self.without_links),
        ];
        cases.extend(self.edit.map(|end| case(Work::Edit, 0, "nothing", end)));
        cases.extend(self.cuts.iter().map(|(at, what, end)| case(work, *at, what, *end)));
        for (what, row) in &self.rows {
            let ends = row.iter().flat_map(|(end, often)| iter::repeat_n(*end, *often));
            cases.extend(ends.enumerate().map(|(at, end)| case(work, at, what, end)));
        }
        cases
    }
}

struct Place {
    _home: tempfile::TempDir,
    path: PathBuf,
    directory: Directory,
}

impl Place {
    fn of(golden: &Golden, state: usize) -> Self {
        let home = tempfile::tempdir().unwrap();
        let path = home.path().canonicalize().unwrap();
        let own = |name: &str| name.replace("<operation>", OPERATION);
        for (name, mode, holds) in &golden.states[state].1 {
            let file = path.join(own(name));
            match holds {
                Some(TextOrName::Text(number)) => {
                    let text = &golden.texts[*number];
                    let text = if text == SHOWN_LONG {
                        "x".repeat(LONG)
                    } else {
                        own(text)
                    };
                    fs::write(&file, text).unwrap();
                }
                Some(TextOrName::Name(other)) => fs::hard_link(path.join(own(other)), &file).unwrap(),
                None => fs::create_dir(&file).unwrap(),
            }
            let mode = u32::from_str_radix(mode, 8).unwrap();
            fs::set_permissions(file, Permissions::from_mode(mode)).unwrap();
        }
        let directory = Directory::at(path.to_str().unwrap()).unwrap();
        Self {
            _home: home,
            path,
            directory,
        }
    }

    /// Works on the files, and has this happen before the call of this number. Another one may fail as well.
    fn end(&self, work: Work, at: usize, what: &str, also: Option<usize>) -> End {
        let made = Rc::new(RefCell::new(Vec::new()));
        let is_dead = Rc::new(Cell::new(false));
        let hook = {
            let (made, is_dead, path, what) = (
                Rc::clone(&made),
                Rc::clone(&is_dead),
                self.path.clone(),
                what.to_owned(),
            );
            move |call: &str, names: &[&str]| {
                let mut made = made.borrow_mut();
                let (is_now, is_other) = (made.len() == at, also == Some(made.len()));
                if is_dead.get() || (is_now && what == "dies") {
                    is_dead.set(true);
                    return Err(Errno::IO);
                }
                if is_now && what.contains(' ') && !what.starts_with("half ") && what != "is refused" {
                    what.split(", ").for_each(|what| act(&path, what));
                }
                let names = names.iter().copied();
                made.push(iter::once(call).chain(names).collect::<Vec<_>>().join(" "));
                match what.as_str() {
                    _ if is_other => Err(Errno::IO),
                    "is refused" if call == "link" => Err(Errno::OPNOTSUPP),
                    "fails" if is_now => Err(Errno::IO),
                    "half fails" | "half dies" if is_now => {
                        is_dead.set(what == "half dies");
                        Err(Errno::NOSPC)
                    }
                    _ => Ok(()),
                }
            }
        };
        let answer = moment::quickly(|| {
            moment::intercept(hook, || match work {
                Work::Edit => edit(&self.directory, &Digest::of(b"before"), b"after").map(|refusal| match refusal {
                    None => "saved",
                    Some(Refusal::Conflict) => "conflict",
                    Some(Refusal::NotFound) => "not-found",
                    Some(Refusal::TooLarge) => "too-large",
                }),
                Work::Recovery => recover(&self.directory, &|| Ok(())).map(|recovery| match recovery {
                    Recovery::Ready => "ready",
                    Recovery::Blocked => "blocked",
                }),
            })
        });
        let answer = match answer {
            _ if is_dead.get() => "dead".to_owned(),
            Ok(answer) => answer.to_owned(),
            Err(error) => format!("failed: {}", self.name_of(&error)),
        };
        let (calls, files) = shown(&self.path, &made.take());
        End { calls, answer, files }
    }

    /// Two errors are told with both their names.
    fn name_of(&self, error: &io::Error) -> String {
        if let Some(both) = error.get_ref().and_then(|error| error.downcast_ref::<NotRestored>()) {
            return format!("{}, {}", self.name_of(&both.failure), self.name_of(&both.restore));
        }
        let Some(code) = error.raw_os_error() else {
            let path = self.path.to_str().unwrap();
            return error.to_string().replace(path, "<directory>");
        };
        let name = match Errno::from_raw_os_error(code) {
            Errno::ACCESS => "EACCES",
            Errno::EXIST => "EEXIST",
            Errno::IO => "EIO",
            // One system says EPERM of a directory where the other one says EISDIR.
            Errno::ISDIR | Errno::PERM => "EISDIR",
            Errno::NOENT => "ENOENT",
            Errno::NOSPC => "ENOSPC",
            Errno::NOTDIR => "ENOTDIR",
            Errno::OPNOTSUPP => "ENOTSUP",
            other => return format!("{other:?}"),
        };
        name.to_owned()
    }
}

/// The calls, and the files that are there now, both without the random numbers of this run.
pub(super) fn shown(path: &Path, calls: &[String]) -> (Vec<String>, Vec<File>) {
    let mut there = Vec::new();
    for entry in fs::read_dir(path).unwrap() {
        let file = entry.unwrap().path();
        let metadata = file.symlink_metadata().unwrap();
        let mode = metadata.mode() & 0o777;
        let text = metadata.is_file().then(|| {
            fs::set_permissions(&file, Permissions::from_mode(0o600)).unwrap();
            let text = fs::read_to_string(&file).unwrap();
            fs::set_permissions(&file, Permissions::from_mode(mode)).unwrap();
            if text == "x".repeat(LONG) {
                SHOWN_LONG.to_owned()
            } else {
                text
            }
        });
        let name = file.file_name().unwrap().to_str().unwrap().to_owned();
        there.push((name, mode, metadata.ino(), text));
    }
    let operations = operations(calls, &there);
    let plain = |text: &str| without_numbers(text, &operations);
    for (name, ..) in &mut there {
        *name = plain(name);
    }
    there.sort();
    let files = there.iter().enumerate().map(|(index, (name, mode, number, text))| {
        let first = there.iter().take(index).find(|(_, _, other, _)| other == number);
        let holds = match (first, text) {
            (Some((other, ..)), _) => Holds::SameAs(other.clone()),
            (None, Some(text)) => Holds::Text(plain(text)),
            (None, None) => Holds::Nothing,
        };
        (name.clone(), format!("{mode:o}"), holds)
    });
    (calls.iter().map(|call| plain(call)).collect(), files.collect())
}

fn operation_in(name: &str) -> Option<&str> {
    name.strip_prefix(".SKILL.md.ai-usage.")?
        .strip_suffix(".tmp")
        .filter(|operation| Uuid::parse_str(operation).is_ok())
}

/// The numbers of the operations that a call, a name or a journal tells, the first one first.
fn operations(calls: &[String], there: &[(String, u32, u64, Option<String>)]) -> Vec<String> {
    let called = calls.iter().flat_map(|call| call.split(' '));
    let names = called.chain(there.iter().map(|(name, ..)| name.as_str()));
    let texts = there.iter().filter_map(|(.., text)| {
        let (_, after) = text.as_ref()?.split_once("\"operationId\":\"")?;
        Some(after.split_once('"')?.0)
    });
    let mut operations: Vec<String> = Vec::new();
    for operation in names.filter_map(operation_in).chain(texts) {
        if operation != ANOTHER_OPERATION && !operations.iter().any(|other| other == operation) {
            operations.push(operation.to_owned());
        }
    }
    assert!(operations.len() < 3, "{operations:?}");
    operations
}

fn without_numbers(text: &str, operations: &[String]) -> String {
    let mut plain = String::new();
    let mut rest = text;
    while let Some(next) = rest.chars().next() {
        if let Some((number, after)) = rest.split_at_checked(36)
            && Uuid::parse_str(number).is_ok()
        {
            let place = operations.iter().position(|operation| operation == number);
            plain += match place {
                _ if number == ANOTHER_OPERATION => number,
                Some(0) => "<operation>",
                Some(_) => "<later>",
                None => "<id>",
            };
            rest = after;
        } else {
            plain.push(next);
            rest = rest.strip_prefix(next).unwrap();
        }
    }
    plain
}

/// What somebody does to one of the files, such as `journal delete`.
fn act(path: &Path, what: &str) {
    let (file, act) = what.split_once(' ').unwrap();
    let file = match file {
        "journal" => path.join(JOURNAL),
        "claim" => path.join(CLAIM),
        "markdown" => path.join(MARKDOWN),
        _ => {
            let mut names = fs::read_dir(path).unwrap().map(|entry| entry.unwrap().path());
            let is_temporary = |file: &PathBuf| operation_in(file.file_name().unwrap().to_str().unwrap()).is_some();
            // Only the journal tells its name.
            let Some(file) = names.find(is_temporary) else {
                return;
            };
            file
        }
    };
    let other = path.join("other");
    let replace = |text: &str| {
        fs::write(&other, text).unwrap();
        // The mode of an owner only is the same everywhere.
        fs::set_permissions(&other, Permissions::from_mode(0o500)).unwrap();
        fs::rename(&other, &file).unwrap();
    };
    let theirs = format!("theirs: {}", file.extension().unwrap().to_str().unwrap());
    match act {
        "directory" => {
            fs::create_dir(&other).unwrap();
            fs::set_permissions(&other, Permissions::from_mode(0o700)).unwrap();
            drop(fs::remove_file(&file));
            return fs::rename(&other, &file).unwrap();
        }
        "long" => return replace(&"x".repeat(LONG)),
        "text" => return replace(&theirs),
        _ => {}
    }
    // The others need a file that is there.
    let Ok(text) = fs::read_to_string(&file) else {
        return;
    };
    let rewrite = |change: &[(&str, &str)]| {
        let mut journal: Value = serde_json::from_str(&text).unwrap();
        for (name, value) in change {
            journal[name] = json!(value);
        }
        let operation = journal["operationId"].as_str().unwrap();
        journal["tempName"] = json!(format!(".SKILL.md.ai-usage.{operation}.tmp"));
        replace(&format!("{journal}\n"));
    };
    let [elsewhere, reworded] = ["elsewhere", "reworded"].map(|text| Digest::of(text.as_bytes()));
    let another = ("operationId", ANOTHER_OPERATION);
    match act {
        "closed" => fs::set_permissions(&file, Permissions::from_mode(0o000)).unwrap(),
        "copy" => replace(&text),
        "cut" => replace(text.get(..100).unwrap()),
        "delete" => fs::remove_file(&file).unwrap(),
        "elsewhere" => rewrite(&[another, ("baseSha256", elsewhere.as_str())]),
        "empty" => replace(""),
        "older" => rewrite(&[("phase", "prepared")]),
        "other" => rewrite(&[another]),
        "reworded" => rewrite(&[("newSha256", reworded.as_str())]),
        "typed" => fs::write(&file, theirs).unwrap(),
        _ => panic!("nobody knows how to do this: {what}"),
    }
}

/// The first thing that differs, if anything does.
fn difference(golden: &Golden, case: &Case<'_>) -> Option<String> {
    let differs = |when: &str, end: &End, expected: &End| {
        let calls = end.calls.iter().zip(&expected.calls);
        let same = calls.take_while(|(call, expected)| call == expected).count();
        let shown = |end: &End| format!("{:?}, {}, {:?}", end.calls.get(same), end.answer, end.files);
        let (end, expected) = (shown(end), shown(expected));
        Some(format!(
            "{when}{case:?}, from call {same} on\n   is {end}\n  not {expected}"
        ))
    };
    let place = Place::of(golden, case.state);
    let end = place.end(case.work, case.at, case.what, case.also);
    let expected = golden.end(case.end);
    if end != expected {
        return differs("", &end, &expected);
    }
    // Somebody reads the file again, until that leaves everything as it was.
    let mut state = golden.ends[case.end].2;
    loop {
        let number = golden.states[state].0;
        let (end, expected) = (place.end(Work::Recovery, 0, "nothing", None), golden.end(number));
        if end != expected {
            return differs("a recovery after ", &end, &expected);
        }
        let next = golden.ends[number].2;
        if next == state {
            return None;
        }
        state = next;
    }
}

#[test]
fn every_call_is_the_one_of_typescript_whatever_happens() {
    let golden = Golden::read();
    let cases = golden.cases();
    // As many as the generator plays, so that no row goes unnoticed.
    assert_eq!(cases.len(), 17_372);
    let next = AtomicUsize::new(0);
    let differences = Mutex::new(Vec::new());
    let are_enough = || differences.lock().unwrap().len() > 4;
    std::thread::scope(|scope| {
        for _ in 0..4 {
            scope.spawn(|| {
                while !are_enough()
                    && let Some(case) = cases.get(next.fetch_add(1, Ordering::Relaxed))
                {
                    let difference = difference(&golden, case);
                    differences.lock().unwrap().extend(difference);
                }
            });
        }
    });
    let differences: Vec<String> = differences.into_inner().unwrap();
    assert!(differences.is_empty(), "{}", differences.join("\n"));
}
