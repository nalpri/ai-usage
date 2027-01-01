//! The Skills that OpenCode says were used. The Rust counterpart of `decodeOpenCodeSkillPart` in
//! `packages/local-machine/src/opencode-session-facts.ts`.
//!
//! OpenCode has a tool that loads a Skill, so each use is a call of it: a part with a row of its own in the first layout, and
//! an item of the message in the current one. The tool is the one of OpenCode also in a Session whose work another harness
//! counts, and a Session needs no row for what it used.

use ai_usage_domain::instant::Instant;
use ai_usage_domain::json_input::members;
use ai_usage_domain::skill_observation::{MAX_PATH_UNITS, Missed, Sighting, SkillObservation, Tier, bounded_name};
use ai_usage_domain::text::{is_longer, trimmed};
use jiff::tz::TimeZone;
use rusqlite::{Row, types::ValueRef};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::fields;
use crate::claude_sessions::fields as json;
use crate::dates::date_ms;
use crate::foreign_database::text;

/// Of one database. A history has tens to hundreds of them, so only a damaged one has more.
pub(super) const MAX_PARTS: u32 = 100_000;
/// What is read of a part.
const MEMBERS: [&str; 7] = ["type", "tool", "name", "callID", "id", "state", "time"];
/// Down to the members of what the state holds.
const LEVELS: usize = 2;

/// What a database says of Skills.
#[derive(Debug, Default, Deserialize, Serialize)]
pub(super) struct Skills {
    /// In the order in which they were read. Two of them may be the same one, and the first counts.
    pub(super) observations: Vec<SkillObservation>,
    pub(super) missed: Missed,
}

/// The parts that were read, while it is not known yet where their Sessions worked.
#[derive(Default)]
pub(super) struct Parts {
    /// Also the ones that make no sense.
    taken: u32,
    uses: Vec<Use>,
    missed: Missed,
}

struct Use {
    session: String,
    key: String,
    skill: String,
    at: Instant,
    directory: Option<String>,
    has_succeeded: Option<bool>,
}

impl Parts {
    /// There are more of them than are read.
    pub(super) const fn cut(&mut self) {
        self.missed.is_cut = true;
    }

    /// Takes a row of the parts of a layout, unless there were enough of them already.
    pub(super) fn take(&mut self, row: &Row<'_>, zone: &TimeZone) -> Result<(), rusqlite::Error> {
        if self.taken == MAX_PARTS {
            self.cut();
            return Ok(());
        }
        self.taken += 1;
        let (session, date, part, id) = (row.get_ref(1)?, row.get_ref(2)?, row.get_ref(3)?, row.get_ref(4)?);
        match Use::read(session, date, part, id, zone) {
            Some(used) => self.uses.push(used),
            None => self.missed.rejected += 1,
        }
        Ok(())
    }

    /// `folder_of` gives the folder of a Session that is described.
    pub(super) fn skills<'folders>(self, folder_of: impl Fn(&str) -> Option<&'folders str>) -> Skills {
        let Self {
            taken: _,
            uses,
            mut missed,
        } = self;
        let mut observations = Vec::with_capacity(uses.len());
        for used in uses {
            match used.observation(folder_of(&used.session)) {
                Some(observation) => observations.push(observation),
                None => missed.rejected += 1,
            }
        }
        Skills { observations, missed }
    }
}

impl Use {
    /// `None` for a part that looked like a use and does not say which Skill, when, or what tells it from the others.
    fn read(
        session: ValueRef<'_>,
        date: ValueRef<'_>,
        part: ValueRef<'_>,
        id: ValueRef<'_>,
        zone: &TimeZone,
    ) -> Option<Self> {
        let part = members(&text(part)?, &MEMBERS, LEVELS).ok()?;
        // SQLite looked at the first of two members with one name, and the last one counts.
        let tool = part
            .get("tool")
            .filter(|tool| !tool.is_null())
            .or_else(|| part.get("name"));
        if json::text(&part, "type") != Some("tool") || tool.and_then(Value::as_str) != Some("skill") {
            return None;
        }
        let state = json::object(&part, "state");
        let of_state = |name| json::object(state?, name);
        let (input, metadata) = (of_state("input"), of_state("metadata"));
        let name_in = |record, name| bounded_name(json::text(record, name)?);
        let date_in = |record: &Value, name| {
            let date = record.get(name)?;
            match date.as_str() {
                Some(text) => Instant::from_ms(date_ms(text, zone)?),
                None => json::instant_of_ms(date.as_f64()?),
            }
        };
        Some(Self {
            session: text(session)?.into_owned(),
            key: name_in(&part, "callID")
                .or_else(|| name_in(&part, "id"))
                .or_else(|| bounded_name(&text(id)?))?,
            skill: input
                .and_then(|input| name_in(input, "name"))
                .or_else(|| name_in(metadata?, "name"))?,
            at: of_state("time")
                .and_then(|time| date_in(time, "start"))
                .or_else(|| date_in(json::object(&part, "time")?, "created"))
                .or_else(|| fields::instant(date, zone))?,
            directory: metadata
                .and_then(|metadata| json::text(metadata, "dir"))
                .filter(|directory| is_path(directory))
                .map(str::to_owned),
            has_succeeded: match state.and_then(|state| json::text(state, "status")) {
                Some("completed") => Some(true),
                Some("error") => Some(false),
                _ => None,
            },
        })
    }

    /// `None` when the id of the Session makes no sense, or its folder: one that is described without any has an empty one.
    fn observation(&self, folder: Option<&str>) -> Option<SkillObservation> {
        let sighting = Sighting {
            session_id: &self.session,
            tier: Tier::Declared,
            key: &self.key,
            skill: &self.skill,
            at: self.at,
            project_path: folder,
            resolved_path: self.directory.as_deref(),
            // The tool takes the name of the Skill and nothing else.
            has_arguments: None,
            has_succeeded: self.has_succeeded,
        };
        sighting.observation()
    }
}

/// A Skill whose directory is not one is still a Skill that was used.
fn is_path(directory: &str) -> bool {
    let directory = trimmed(directory);
    !directory.is_empty() && !is_longer(directory, MAX_PATH_UNITS)
}
