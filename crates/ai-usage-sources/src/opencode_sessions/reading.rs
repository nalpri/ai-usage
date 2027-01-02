//! What one database says of its Sessions.

use std::collections::{BTreeSet, HashMap, HashSet};

use ai_usage_domain::instant::Instant;
use jiff::tz::TimeZone;
use rusqlite::types::ValueRef;
use rusqlite::{Connection, Params, Row};
use serde::{Deserialize, Serialize};
use tokio_util::sync::CancellationToken;

use super::fields::{count_or_zero, some_text};
use super::layout::{Layout, TABLES, layouts_among};
use super::session::{Description, Session};
use super::skills::{MAX_PARTS, Parts, Skills};
use super::work::{Call, Message, Names, Work};
use crate::foreign_database::{Unread, text};

/// The unknown types whose names are kept.
const MAX_UNKNOWN_TYPES: usize = 8;
const MAX_TYPE_UNITS: usize = 64;

/// It is kept until the database changes, prices and all.
#[derive(Debug, Default, Deserialize, Serialize)]
pub(super) struct Reading {
    /// In the order of their ids, the ones that only the current layout knows after the others.
    pub(super) sessions: Vec<Session>,
    /// The Sessions whose work is all counted by another harness.
    pub(super) of_another_harness: Vec<String>,
    /// The records whose counters make no sense or that cannot be read.
    pub(super) refused_records: u64,
    pub(super) unknown: UnknownTypes,
    /// Of all Sessions, also of those without a row.
    pub(super) skills: Skills,
}

/// Records that nothing is known of. No Session depends on them.
#[derive(Debug, Default, Deserialize, Serialize)]
pub(super) struct UnknownTypes {
    pub(super) records: u64,
    /// The first ones only, each in characters that harm nobody.
    pub(super) names: Vec<String>,
}

impl UnknownTypes {
    fn count(&mut self, name: ValueRef<'_>, records: u64) {
        self.records = self.records.saturating_add(records);
        let name = text(name).map(|name| {
            // JavaScript takes a character outside the first plane for two.
            let units = name.encode_utf16().take(MAX_TYPE_UNITS);
            let plain = units.map(|unit| match u8::try_from(unit) {
                Ok(byte) if byte.is_ascii_alphanumeric() || b"._-".contains(&byte) => char::from(byte),
                _ => '-',
            });
            plain.collect::<String>()
        });
        self.keep(name.filter(|name| !name.is_empty()));
    }

    pub(super) fn add(&mut self, other: Self) {
        self.records = self.records.saturating_add(other.records);
        self.keep(other.names);
    }

    fn keep(&mut self, names: impl IntoIterator<Item = String>) {
        for name in names {
            if self.names.len() < MAX_UNKNOWN_TYPES && !self.names.contains(&name) {
                self.names.push(name);
            }
        }
    }
}

/// Everything that the layouts say, before the Sessions are made of it.
#[derive(Default)]
pub(super) struct Records {
    descriptions: HashMap<String, Description>,
    /// The Sessions that have calls, in the order in which they are found.
    order: Vec<String>,
    calls: HashMap<String, Vec<Call>>,
    requests: HashMap<String, u64>,
    tools: HashMap<String, u64>,
    messages: MessageIds,
    names: Names,
    refused_records: u64,
    /// What they lost may be the work that makes them Sessions of OpenCode.
    damaged_sessions: HashSet<String>,
    unknown: UnknownTypes,
    parts: Parts,
}

/// The messages that were read. One that an earlier layout has is a copy in a later one.
#[derive(Default)]
pub(super) struct MessageIds {
    of_earlier_layouts: HashSet<String>,
    /// Only kept when another layout comes after this one.
    of_this_layout: Option<HashSet<String>>,
    /// The messages of the other harness, whose tools it counts too.
    of_another_harness: HashSet<String>,
}

impl MessageIds {
    pub(super) fn begin_layout(&mut self, is_last: bool) {
        self.of_earlier_layouts
            .extend(self.of_this_layout.take().into_iter().flatten());
        self.of_this_layout = (!is_last).then(HashSet::new);
    }

    /// Whether a record belongs to a message that no earlier layout has. One without an id cannot be told, and counts.
    pub(super) fn claim(&mut self, id: Option<&str>) -> bool {
        let Some(id) = id else {
            return true;
        };
        if self.of_earlier_layouts.contains(id) {
            return false;
        }
        if let Some(ids) = &mut self.of_this_layout
            && !ids.contains(id)
        {
            ids.insert(id.to_owned());
        }
        true
    }
}

/// Reads all that is needed of a database, which is not needed any more then.
pub(super) fn read(connection: &Connection, zone: &TimeZone) -> Result<Records, Unread> {
    let mut tables = BTreeSet::new();
    each(connection, TABLES, (), |row| {
        tables.extend(text(row.get_ref(0)?).map(String::from));
        Ok(())
    })?;
    let layouts = layouts_among(&tables);
    let Some((last, _)) = layouts.split_last() else {
        return Err(Unread::UnknownLayout {
            operation: "opencode.schema",
            tables: Vec::from_iter(tables).join(", "),
        });
    };
    let mut records = Records::default();
    for layout in &layouts {
        records.messages.begin_layout(std::ptr::eq(*layout, *last));
        records.read(connection, layout, zone)?;
    }
    Ok(records)
}

fn each(
    connection: &Connection,
    statement: &str,
    asked: impl Params,
    mut visit: impl FnMut(&Row<'_>) -> Result<(), rusqlite::Error>,
) -> Result<(), rusqlite::Error> {
    let mut statement = connection.prepare(statement)?;
    let mut rows = statement.query(asked)?;
    while let Some(row) = rows.next()? {
        visit(row)?;
    }
    Ok(())
}

/// What `count(*)` gives.
fn size_of_group(row: &Row<'_>, column: usize) -> Result<u64, rusqlite::Error> {
    row.get(column).map(i64::unsigned_abs)
}

impl Records {
    fn read(&mut self, connection: &Connection, layout: &Layout, zone: &TimeZone) -> Result<(), rusqlite::Error> {
        each(connection, layout.sessions, (), |row| {
            self.describe(row, layout.is_current)
        })?;
        each(connection, layout.messages, (), |row| self.take_message(row, zone))?;
        each(connection, layout.unreadable_messages, (), |row| {
            self.refuse(row.get_ref(0)?, size_of_group(row, 1)?);
            Ok(())
        })?;
        each(connection, layout.unknown_messages, (), |row| {
            self.unknown.count(row.get_ref(0)?, size_of_group(row, 1)?);
            Ok(())
        })?;
        each(connection, layout.requests, (), |row| self.take_request(row))?;
        each(connection, layout.tools, (), |row| self.take_tools(row))?;
        // One more than are read, which tells that there are more.
        let mut asked = 0;
        each(connection, layout.skills, [MAX_PARTS + 1], |row| {
            asked += 1;
            if asked > MAX_PARTS {
                self.parts.cut();
                return Ok(());
            }
            self.take_part(row, zone)
        })
    }

    fn refuse(&mut self, session: ValueRef<'_>, records: u64) {
        self.refused_records = self.refused_records.saturating_add(records);
        self.damaged_sessions.extend(some_text(session).map(String::from));
    }

    fn describe(&mut self, row: &Row<'_>, is_current: bool) -> Result<(), rusqlite::Error> {
        let id = row.get_ref(0)?;
        let lines = count_or_zero(row.get_ref(4)?).zip(count_or_zero(row.get_ref(5)?));
        let (Some(name), Some((added, deleted))) = (text(id), lines) else {
            self.refuse(id, 1);
            return Ok(());
        };
        if is_current || !self.descriptions.contains_key(&*name) {
            let description = Description {
                parent: some_text(row.get_ref(1)?).map(String::from),
                title: text(row.get_ref(2)?).map(String::from).unwrap_or_default(),
                folder: text(row.get_ref(3)?).map(String::from).unwrap_or_default(),
                lines_added: added,
                lines_deleted: deleted,
            };
            self.descriptions.insert(name.into_owned(), description);
        }
        Ok(())
    }

    fn take_message(&mut self, row: &Row<'_>, zone: &TimeZone) -> Result<(), rusqlite::Error> {
        let message = some_text(row.get_ref(0)?);
        if !self.messages.claim(message.as_deref()) {
            return Ok(());
        }
        let id = row.get_ref(1)?;
        let (call, session) = match (Message::read(row, &mut self.names, zone)?, text(id)) {
            (Message::Idle, _) => return Ok(()),
            (Message::Call(call), Some(session)) => (call, session),
            // A call that belongs to no Session is as good as lost.
            (Message::Refused, _) | (Message::Call(_), None) => {
                self.refuse(id, 1);
                return Ok(());
            }
        };
        if call.is_of_another_harness() {
            self.messages.of_another_harness.extend(message.map(String::from));
        }
        if let Some(calls) = self.calls.get_mut(&*session) {
            calls.push(call);
        } else {
            self.order.push(session.clone().into_owned());
            self.calls.insert(session.into_owned(), vec![call]);
        }
        Ok(())
    }

    fn take_request(&mut self, row: &Row<'_>) -> Result<(), rusqlite::Error> {
        let id = row.get_ref(0)?;
        let Some(session) = text(id) else {
            self.refuse(id, 1);
            return Ok(());
        };
        if self.messages.claim(some_text(row.get_ref(1)?).as_deref()) {
            add(&mut self.requests, &session, 1);
        }
        Ok(())
    }

    fn take_tools(&mut self, row: &Row<'_>) -> Result<(), rusqlite::Error> {
        let id = row.get_ref(0)?;
        let Some(session) = text(id) else {
            self.refuse(id, 1);
            return Ok(());
        };
        let message = some_text(row.get_ref(1)?);
        let is_elsewhere = |message| self.messages.of_another_harness.contains(message);
        let is_counted_elsewhere = message.as_deref().is_some_and(is_elsewhere);
        if self.messages.claim(message.as_deref()) && !is_counted_elsewhere {
            add(&mut self.tools, &session, size_of_group(row, 2)?);
        }
        Ok(())
    }

    fn take_part(&mut self, row: &Row<'_>, zone: &TimeZone) -> Result<(), rusqlite::Error> {
        if self.messages.claim(some_text(row.get_ref(0)?).as_deref()) {
            self.parts.take(row, zone)?;
        }
        Ok(())
    }

    /// Makes the Sessions, unless it is cancelled.
    pub(super) fn reading(self, now: Instant, cancellation: &CancellationToken) -> Result<Reading, Unread> {
        let Self {
            mut descriptions,
            order,
            mut calls,
            requests,
            tools,
            messages: _,
            names: _,
            refused_records,
            damaged_sessions,
            unknown,
            parts,
        } = self;
        let folder_of = |id: &str| descriptions.get(id).map(|description| description.folder.as_str());
        let mut reading = Reading {
            refused_records,
            unknown,
            skills: parts.skills(folder_of),
            ..Reading::default()
        };
        let count = |counts: &HashMap<String, u64>, id: &str| counts.get(id).copied().unwrap_or(0);
        for id in order {
            if cancellation.is_cancelled() {
                return Err(Unread::Cancelled);
            }
            let mut own = calls.remove(&id).unwrap_or_default();
            let all = own.len();
            own.retain(|call| !call.is_of_another_harness());
            if own.is_empty() {
                if !damaged_sessions.contains(&id) {
                    reading.of_another_harness.push(id);
                }
                continue;
            }
            // The layouts were read one after the other.
            own.sort_by_key(Call::order);
            let Some(mut work) = Work::of(&own, now) else {
                reading.refused_records = reading.refused_records.saturating_add(1);
                continue;
            };
            work.is_partial |= own.len() < all;
            reading.sessions.push(Session {
                description: descriptions.remove(&id),
                requests: count(&requests, &id),
                tools: count(&tools, &id),
                work,
                id,
            });
        }
        Ok(reading)
    }
}

fn add(counts: &mut HashMap<String, u64>, id: &str, more: u64) {
    if let Some(count) = counts.get_mut(id) {
        *count = count.saturating_add(more);
    } else {
        counts.insert(id.to_owned(), more);
    }
}
