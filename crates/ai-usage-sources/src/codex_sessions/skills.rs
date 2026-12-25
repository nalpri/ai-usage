//! The Skills that a history of Codex tells of. The Rust counterpart of `packages/local-machine/src/codex-skill-observation.ts`
//! and of what `internal/codex-history.ts` does with it.
//!
//! Codex has no tool for Skills. It gives the model a list of them, which says what was offered. A command that reads the
//! `SKILL.md` of one says that it was used, which is only likely. The two are of different tiers and never added up.
//!
//! Of a command nothing is kept but the Skill whose document it read.

mod flags;
mod shell;
mod snippet;

use std::borrow::Cow;
use std::collections::{HashMap, HashSet};
use std::sync::{Arc, LazyLock};

use ai_usage_domain::instant::Instant;
use ai_usage_domain::skill_observation::{MAX_OBSERVATIONS, MAX_PATH_UNITS, Missed, Sighting, SkillObservation, Tier};
use ai_usage_domain::text::{is_longer, trimmed};
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::fields::{is, object, object_in, text};
use crate::pattern::pattern;

/// What Codex writes above the list.
pub(super) const HEADING: &str = "### Available skills";
const DOCUMENT: &str = "SKILL.md";
/// The tools that run a command. What another one is given is text, whatever it says.
const COMMAND_TOOLS: [&str; 4] = ["exec", "exec_command", "local_shell", "shell"];

/// A name has parts with a colon between them when the Skill is one of a plugin. `\w` has fewer characters in JavaScript,
/// so they are written out.
static ENTRY: LazyLock<Regex> = LazyLock::new(|| {
    pattern(
        r"^[ \t]*-[ \t]+([A-Za-z0-9][A-Za-z0-9_.-]*(?::[A-Za-z0-9][A-Za-z0-9_.-]*)*)[ \t]*:[ \t]+([^\n\r\u{2028}\u{2029}]*)$",
    )
});
static LOCATION: LazyLock<Regex> = LazyLock::new(|| pattern(r"\((?:file|path):[ \t]*([^)]+)\)[ \t]*$"));
static DOCUMENT_PATH: LazyLock<Regex> = LazyLock::new(|| {
    pattern(
        r"^(?:~|\.{1,2})?(?:/[A-Za-z0-9_.:@+-]+)*/skills/(?:\.system/)?([A-Za-z0-9][A-Za-z0-9_.-]*(?::[A-Za-z0-9][A-Za-z0-9_.-]*)*)/SKILL\.md$",
    )
});

#[derive(Clone, Debug, Deserialize, Eq, Hash, PartialEq, Serialize)]
struct Skill {
    name: String,
    directory: Option<String>,
}

/// What one history file says of Skills.
#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize)]
pub(super) struct SessionSkills {
    /// Where the Session worked, as this file says.
    project_path: Option<String>,
    offered: Option<Offered>,
    reads: Vec<Read>,
    pub(super) invocations: Missed,
    pub(super) exposures: Missed,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
struct Offered {
    at: Instant,
    /// The same for most Sessions, so they share it. A project may have some of its own beside, so they share each of
    /// them too.
    skills: Arc<[Arc<Skill>]>,
}

/// That a command read the document of a Skill.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
struct Read {
    at: Instant,
    key: String,
    skill: Skill,
}

/// The Skills that were offered and the lists of them, each once.
#[derive(Default)]
pub(super) struct SharedSkills {
    skills: HashSet<Arc<Skill>>,
    lists: HashSet<Arc<[Arc<Skill>]>>,
}

/// That a Session was offered a Skill, or that a command of it read its document.
#[derive(Clone, Copy)]
pub(super) struct Mention<'a> {
    project_path: Option<&'a str>,
    at: Instant,
    skill: &'a Skill,
    /// The key of the command.
    read_by: Option<&'a str>,
}

impl SessionSkills {
    /// Holds what another Session was offered as well only once.
    pub(super) fn share(&mut self, shared: &mut SharedSkills) {
        let Some(offered) = &mut self.offered else {
            return;
        };
        let SharedSkills { skills, lists } = shared;
        if let Some(known) = lists.get(&offered.skills) {
            offered.skills = Arc::clone(known);
            return;
        }
        offered.skills = offered.skills.iter().map(|skill| known_or_new(skills, skill)).collect();
        lists.insert(Arc::clone(&offered.skills));
    }

    pub(super) fn mentions(&self) -> impl Iterator<Item = Mention<'_>> {
        let project_path = self.project_path.as_deref();
        let offered = self.offered.iter().flat_map(move |Offered { at, skills }| {
            skills.iter().map(move |skill| Mention {
                project_path,
                at: *at,
                skill,
                read_by: None,
            })
        });
        let reads = self.reads.iter().map(move |Read { at, key, skill }| Mention {
            project_path,
            at: *at,
            skill,
            read_by: Some(key),
        });
        offered.chain(reads)
    }
}

fn known_or_new(skills: &mut HashSet<Arc<Skill>>, skill: &Arc<Skill>) -> Arc<Skill> {
    if let Some(known) = skills.get(skill) {
        return Arc::clone(known);
    }
    skills.insert(Arc::clone(skill));
    Arc::clone(skill)
}

impl<'a> Mention<'a> {
    pub(super) const fn tier(&self) -> Tier {
        if self.read_by.is_some() {
            Tier::Inferred
        } else {
            Tier::Exposed
        }
    }

    /// Tells it from the others of its tier in the Session.
    pub(super) fn key(&self) -> &'a str {
        self.read_by.unwrap_or(&self.skill.name)
    }

    /// `None` when it cannot be stored.
    pub(super) fn observation(&self, session_id: &str) -> Option<SkillObservation> {
        let key = match self.read_by {
            Some(key) => Cow::Borrowed(key),
            None => Cow::Owned(format!("catalogue:{}", self.skill.name)),
        };
        let sighting = Sighting {
            session_id,
            tier: self.tier(),
            key: &key,
            skill: &self.skill.name,
            at: self.at,
            project_path: self.project_path,
            resolved_path: self.skill.directory.as_deref(),
            has_arguments: None,
            // The exit code is in another record, and says nothing of a use that is only likely.
            has_succeeded: None,
        };
        sighting.observation()
    }
}

impl Skill {
    fn new(name: &str, document: Option<&str>) -> Self {
        let directory = document.map(|document| {
            let document = trimmed(document);
            trimmed(document.strip_suffix("/SKILL.md").unwrap_or(document))
        });
        Self {
            name: name.to_owned(),
            directory: directory
                .filter(|directory| !directory.is_empty() && !is_longer(directory, MAX_PATH_UNITS))
                .map(str::to_owned),
        }
    }

    fn named_as_in(self, listed: &HashMap<&str, Option<&str>>) -> Self {
        let name = self.directory.as_deref().and_then(|directory| *listed.get(directory)?);
        match name {
            Some(name) => Self {
                name: name.to_owned(),
                ..self
            },
            None => self,
        }
    }
}

/// Collects them while the file is read. Whose they are is only known at its end.
#[derive(Default)]
pub(super) struct SkillReader {
    offered: Option<(Instant, Vec<Skill>)>,
    commands: Vec<Command>,
    invocations: Missed,
    exposures: Missed,
}

/// One that read documents of Skills.
struct Command {
    at: Instant,
    call_id: String,
    skills: Vec<Skill>,
}

impl SkillReader {
    /// `at` is `None` for a record without a date, which can only be counted.
    pub(super) fn visit_call(&mut self, call: &Value, at: Option<Instant>) {
        let runs_a_command =
            is(call, "type", "local_shell_call") || COMMAND_TOOLS.iter().any(|name| is(call, "name", name));
        if !runs_a_command {
            return;
        }
        let skills = skills_read_by(call);
        let Some(at) = at else {
            self.invocations.rejected += count(skills.len());
            return;
        };
        if skills.is_empty() {
            return;
        }
        if self.commands.len() == MAX_OBSERVATIONS {
            self.invocations.is_cut = true;
            return;
        }
        let id = text(call, "call_id").or_else(|| text(call, "id"));
        self.commands.push(Command {
            at,
            call_id: id.map_or_else(|| format!("record-{}", self.commands.len() + 1), str::to_owned),
            skills,
        });
    }

    /// Codex writes the list again with every request. The first one says what the Session had.
    pub(super) fn visit_list(&mut self, message: &Value, at: Option<Instant>) {
        if at.is_some() && self.offered.is_some() {
            return;
        }
        let skills = skills_listed_in(&text_of(message));
        match at {
            None => self.exposures.rejected += count(skills.len()),
            Some(at) if !skills.is_empty() => self.offered = Some((at, skills)),
            Some(_) => {}
        }
    }

    /// A line that cannot be read, and may have held one.
    pub(super) fn miss_line(&mut self, is_tool_call: bool, is_list: bool) {
        self.invocations.rejected += u64::from(is_tool_call);
        self.exposures.rejected += u64::from(is_list);
    }

    /// Nothing can be told of a Session without an id.
    pub(super) fn finish(self, session_id: Option<&str>, project_path: Option<&str>) -> SessionSkills {
        let Self {
            offered,
            commands,
            mut invocations,
            mut exposures,
        } = self;
        let read: usize = commands.iter().map(|command| command.skills.len()).sum();
        let listed = offered.as_ref().map_or(0, |(_, skills)| skills.len());
        invocations.is_cut |= read > MAX_OBSERVATIONS;
        exposures.is_cut |= listed > MAX_OBSERVATIONS;
        let Some(session_id) = session_id else {
            invocations.rejected += count(read);
            exposures.rejected += count(listed);
            return SessionSkills {
                invocations,
                exposures,
                ..SessionSkills::default()
            };
        };
        let is_seen = |at, skill: &Skill, read_by: Option<&str>| {
            let mention = Mention {
                project_path,
                at,
                skill,
                read_by,
            };
            mention.observation(session_id).is_some()
        };
        let names = offered
            .as_ref()
            .map(|(_, skills)| names_by_directory(skills))
            .unwrap_or_default();
        let mut reads = Vec::new();
        for Command { at, call_id, skills } in commands {
            for skill in skills {
                // With the name in the path, so that it stays the same when the list says another one.
                let key = format!("exec:{call_id}:{}", skill.name);
                let skill = skill.named_as_in(&names);
                if !is_seen(at, &skill, Some(&key)) {
                    invocations.rejected += 1;
                } else if reads.len() < MAX_OBSERVATIONS {
                    reads.push(Read { at, key, skill });
                }
            }
        }
        // Codex can write a call twice.
        let mut seen = HashSet::new();
        reads.retain(|read| seen.insert(read.key.clone()));
        let offered = offered.map(|(at, mut skills)| {
            skills.retain(|skill| is_seen(at, skill, None));
            exposures.rejected += count(listed - skills.len());
            skills.truncate(MAX_OBSERVATIONS);
            Offered {
                at,
                skills: skills.into_iter().map(Arc::new).collect(),
            }
        });
        SessionSkills {
            project_path: project_path.map(str::to_owned),
            offered,
            reads,
            invocations,
            exposures,
        }
    }
}

/// The path of a document does not say which plugin a Skill is of. The list does, unless two Skills of it are in one
/// directory, which are `None` here.
fn names_by_directory(listed: &[Skill]) -> HashMap<&str, Option<&str>> {
    let mut names = HashMap::new();
    for Skill { name, directory } in listed {
        if let Some(directory) = directory {
            let known = names.entry(directory.as_str()).or_insert(Some(name.as_str()));
            *known = known.filter(|known| known == name);
        }
    }
    names
}

/// One more than can be stored, which tells that there are more.
fn skills_listed_in(message: &str) -> Vec<Skill> {
    let mut skills = Vec::new();
    let Some((_, list)) = message.split_once(HEADING) else {
        return skills;
    };
    let mut seen = HashSet::new();
    for line in list.split('\n') {
        if skills.len() > MAX_OBSERVATIONS || is_heading(line) {
            break;
        }
        let Some((_, [name, description])) = ENTRY.captures(line).map(|entry| entry.extract()) else {
            continue;
        };
        if seen.insert(name) {
            let location = LOCATION.captures(description).map(|location| location.extract());
            skills.push(Skill::new(name, location.map(|(_, [document])| document)));
        }
    }
    skills
}

fn is_heading(line: &str) -> bool {
    let words = line.trim_start_matches('#');
    (1..=6).contains(&(line.len() - words.len())) && words.starts_with([' ', '\t'])
}

/// The same, of the documents that the command of a call reads.
fn skills_read_by(call: &Value) -> Vec<Skill> {
    let mut skills = Vec::new();
    let mut seen = HashSet::new();
    for file in files_read_by(call) {
        if skills.len() > MAX_OBSERVATIONS {
            break;
        }
        if let Some((_, [name])) = DOCUMENT_PATH.captures(&file).map(|path| path.extract())
            && seen.insert(name.to_owned())
        {
            skills.push(Skill::new(name, Some(&file)));
        }
    }
    skills
}

/// The files that a call reads, if it may read the document of a Skill. Its input is the JSON of a command, or a piece of
/// JavaScript that runs some.
fn files_read_by(call: &Value) -> Vec<String> {
    let input = ["input", "arguments"].iter().find_map(|name| call.get(name)?.as_str());
    let Some(input) = input else {
        return object(call, "action").map(files_of_list).unwrap_or_default();
    };
    if !input.contains(DOCUMENT) {
        return Vec::new();
    }
    let Some(command) = object_in(input) else {
        let commands = snippet::commands(input);
        return commands
            .iter()
            .flat_map(|command| shell::files_of_text(command))
            .collect();
    };
    let written = ["cmd", "command"].iter().find_map(|name| command.get(name)?.as_str());
    written.map_or_else(|| files_of_list(&command), shell::files_of_text)
}

/// Of a command whose words are given one by one. One of them that is no text makes it none.
fn files_of_list(command: &Value) -> Vec<String> {
    let words = command.get("command").and_then(Value::as_array);
    let words: Option<Vec<&str>> = words.and_then(|words| words.iter().map(Value::as_str).collect());
    words.map(shell::files_of_words).unwrap_or_default()
}

/// All parts of a message.
fn text_of(message: &Value) -> Cow<'_, str> {
    match message.get("content") {
        Some(Value::String(text)) => Cow::Borrowed(text),
        Some(Value::Array(parts)) => {
            let texts = parts.iter().filter_map(|part| part.get("text")?.as_str());
            Cow::Owned(texts.collect::<Vec<_>>().join("\n"))
        }
        _ => Cow::Borrowed(""),
    }
}

fn count(length: usize) -> u64 {
    u64::try_from(length).unwrap_or(u64::MAX)
}

#[cfg(test)]
#[allow(clippy::unwrap_used, reason = "a test that stops says where")]
mod tests {
    use serde_json::json;

    use super::*;

    const AT: i64 = 1_798_081_200_000;

    fn call(id: usize, skills: std::ops::Range<usize>) -> Value {
        let documents: Vec<String> = skills.map(|index| format!("/skills/s{index}/SKILL.md")).collect();
        json!({
            "type": "function_call",
            "name": "exec_command",
            "call_id": format!("c{id}"),
            "arguments": json!({ "cmd": format!("cat {}", documents.join(" ")) }).to_string(),
        })
    }

    fn list(count: usize) -> Value {
        let entries: Vec<String> = (0..count).map(|index| format!("- s{index}: One of many.")).collect();
        json!({ "content": format!("{HEADING}\n{}", entries.join("\n")) })
    }

    fn read(calls: &[Value], list: &Value, session_id: Option<&str>) -> SessionSkills {
        let at = Instant::from_ms(AT);
        assert!(at.is_some());
        let mut reader = SkillReader::default();
        for call in calls {
            reader.visit_call(call, at);
        }
        reader.visit_list(list, at);
        reader.finish(session_id, None)
    }

    #[test]
    fn as_many_skills_of_a_file_are_kept_as_may_be_and_more_are_told() {
        for count in [MAX_OBSERVATIONS, MAX_OBSERVATIONS + 1] {
            let is_cut = count > MAX_OBSERVATIONS;
            let of_one_each = (0..count).map(|index| call(index, index..index + 1)).collect();
            let ways = [
                vec![call(0, 0..count)],
                vec![call(0, 0..count - 96), call(1, count - 96..count)],
                of_one_each,
            ];
            for calls in ways {
                let told = read(&calls, &list(count), Some("one"));
                let nothing_else = Missed { rejected: 0, is_cut };
                assert_eq!((told.invocations, told.exposures), (nothing_else, nothing_else));
                assert_eq!(told.reads.len(), MAX_OBSERVATIONS);
                assert_eq!(told.mentions().count(), 2 * MAX_OBSERVATIONS);
            }

            // None of them can be stored without a Session, and all that were found are told.
            let told = read(&[call(0, 0..count)], &list(count), None);
            let all = Missed {
                rejected: super::count(count),
                is_cut,
            };
            assert_eq!((told.invocations, told.exposures), (all, all));
            assert_eq!(told.mentions().count(), 0);
        }
    }

    /// Nothing is held twice, however many Sessions were offered it.
    #[test]
    fn sessions_share_the_skills_that_they_were_offered() {
        let mut shared = SharedSkills::default();
        let offered = [3, 3, 4].map(|count| {
            let mut skills = read(&[], &list(count), Some("one"));
            skills.share(&mut shared);
            skills.offered.unwrap().skills
        });
        let [one, two, other] = &offered;
        assert!(Arc::ptr_eq(one, two));
        assert_eq!(other.len(), 4);
        for (skill, same) in one.iter().zip(other.iter()) {
            assert!(Arc::ptr_eq(skill, same));
        }
        assert_eq!((shared.lists.len(), shared.skills.len()), (2, 4));
    }
}
