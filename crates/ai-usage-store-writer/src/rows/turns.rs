//! A collection whose source tells each turn of its Sessions by itself, as the exports of Cursor do: the counterpart of
//! `source-turn-records.ts` in `packages/usage-store` (ADR 0100).
//!
//! Such a turn may move from one row to another one, when an export comes later or a conversation is found. The store
//! remembers which turns a row was made of. A row whose turns are all in other rows now is superseded, and it counts
//! again as soon as one of them is in no row that counts.

mod proof;

use std::cmp::Reverse;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::ops::ControlFlow;

use ai_usage_domain::source_turn::{HeldRow, MAX_TURNS_OF_A_ROW, SourceTurn, TurnKey, TurnRules};
use ai_usage_domain::stored_row::{RowMachine, RowStatus, StoredRow};
use ai_usage_domain::usage_row::UsageRow;
use ai_usage_store::text_order::TextOrder;
use ai_usage_store::{StoreError, StoreFailure};
use jiff::Timestamp;
use rusqlite::{Connection, OptionalExtension as _, params};

use super::coverage::{self, Record};
use super::import::{Import, RowImport};
use super::supersede::{Found, Scope, announce};
use super::{invalid_input, text_of};
use crate::StoreWriter;

const IMPORT: &str = "supersedeHeldSourceTurnRows";

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct HeldImport {
    pub rows: RowImport,
    pub superseded: usize,
    /// Rows that count again.
    pub reactivated: usize,
    /// Rows that break a rule, or whose record does. They stay as they are.
    pub skipped: usize,
}

/// Stores the rows of a collection as [`import_collection`](super::import::import_collection) does, and decides in the
/// same transaction which rows of before still count.
///
/// These rows are all that the source gives now, and no two of them hold the same turn.
pub fn import_held<Reason>(
    writer: &mut StoreWriter,
    machine: &RowMachine,
    harness_key: &str,
    rules: TurnRules,
    batches: impl IntoIterator<Item = ControlFlow<Reason, Vec<HeldRow>>>,
    imported_at: Timestamp,
) -> Result<ControlFlow<Reason, HeldImport>, StoreError> {
    let scope =
        Scope::new(machine, harness_key).map_err(|refused| StoreError::writing(IMPORT, writer.path(), refused))?;
    writer.transaction_unless_given_up(IMPORT, |store| {
        let mut import = Import::begin(store, machine, imported_at)?;
        let mut given = Given::default();
        for batch in batches {
            match batch {
                ControlFlow::Continue(rows) => {
                    for HeldRow { row, turns } in rows {
                        given.add(&import.write_row(row)?, turns)?;
                    }
                }
                ControlFlow::Break(reason) => return Ok(ControlFlow::Break(reason)),
            }
        }
        let rows = import.finish()?;
        let now = format!("{imported_at:.3}");
        let mut pass = Pass {
            store,
            scope,
            rules,
            now: &now,
            order: TextOrder::new()?,
            held: held_by_stored(store, scope, given.holders)?,
            done: HeldImport {
                rows,
                ..HeldImport::default()
            },
        };
        pass.note_holders()?;
        pass.supersede(&given.content_hashes)?;
        pass.reactivate()?;
        if pass.done.superseded + pass.done.reactivated > 0 {
            announce(store, scope)?;
        }
        Ok(ControlFlow::Continue(pass.done))
    })
}

/// A row that this collection gave, with the turns that it holds.
struct Holder {
    row_key: String,
    content_hash: String,
    is_session: bool,
    turns: Vec<SourceTurn>,
}

/// What this collection gave.
#[derive(Default)]
struct Given {
    /// The digest that the import gives each row, by the key of the row. The store may have kept another content.
    content_hashes: HashMap<String, String>,
    holders: Vec<Holder>,
    holder_keys: HashSet<String>,
    turn_keys: HashSet<TurnKey>,
}

impl Given {
    fn add(&mut self, row: &StoredRow, turns: Vec<SourceTurn>) -> Result<(), StoreFailure> {
        let (row_key, content_hash) = (row.row_key().to_owned(), row.content_hash().to_owned());
        self.content_hashes.insert(row_key.clone(), content_hash.clone());
        if turns.is_empty() {
            return Ok(());
        }
        if turns.len() > MAX_TURNS_OF_A_ROW {
            return Err(invalid_input(&format!(
                "A holder must hold between 1 and {MAX_TURNS_OF_A_ROW} source turns."
            )));
        }
        if !self.holder_keys.insert(row_key.clone()) {
            return Err(invalid_input("A row is declared as more than one holder."));
        }
        if !turns.iter().all(|turn| self.turn_keys.insert(turn.key)) {
            return Err(invalid_input(
                "A source turn is malformed or declared under more than one holder.",
            ));
        }
        self.holders.push(Holder {
            row_key,
            content_hash,
            is_session: row.row().source.source_session_id.is_some(),
            turns,
        });
        Ok(())
    }
}

/// Those rows that the store has just as they were given, and that count.
fn held_by_stored(store: &Connection, scope: Scope<'_>, mut holders: Vec<Holder>) -> Result<Held, rusqlite::Error> {
    let mut statement = store.prepare_cached(
        "SELECT 1 FROM usage_rows
         WHERE row_key = ? AND content_hash = ? AND status = 'active' AND source_authority = 'local-observed'
           AND origin_machine_id = ? AND harness_key = ?",
    )?;
    let mut stored = Vec::with_capacity(holders.len());
    for holder in holders.drain(..) {
        if statement.exists([
            &holder.row_key,
            &holder.content_hash,
            scope.machine_id,
            scope.harness_key,
        ])? {
            stored.push(holder);
        }
    }
    Ok(Held::of(stored))
}

/// A turn, and the row that holds it, by its place among the holders.
struct HeldTurn {
    holder: usize,
    turn: SourceTurn,
}

/// The turns that rows of this collection hold.
struct Held {
    /// Their turns are in `turns`.
    holders: Vec<Holder>,
    /// By their dates, and then by their keys.
    turns: Vec<HeldTurn>,
    holder_of: HashMap<TurnKey, usize>,
}

impl Held {
    fn of(mut holders: Vec<Holder>) -> Self {
        let mut turns = Vec::new();
        for (index, holder) in holders.iter_mut().enumerate() {
            let held = std::mem::take(&mut holder.turns).into_iter();
            turns.extend(held.map(|turn| HeldTurn { holder: index, turn }));
        }
        turns.sort_by_key(|held| (held.turn.at, held.turn.key));
        Self {
            holder_of: turns.iter().map(|held| (held.turn.key, held.holder)).collect(),
            holders,
            turns,
        }
    }

    /// The row that holds most of these turns, and of two the one with the smaller key.
    fn holder_of_most(&self, keys: &[TurnKey]) -> Option<&str> {
        let mut counts: BTreeMap<&str, usize> = BTreeMap::new();
        for holder in keys.iter().filter_map(|key| self.holder_of.get(key)) {
            *counts.entry(&self.holders[*holder].row_key).or_default() += 1;
        }
        // The first one of the smallest, in the order of the keys.
        let most = counts.into_iter().min_by_key(|(_, count)| Reverse(*count));
        most.map(|(row_key, _)| row_key)
    }
}

/// What becomes of a row that this collection did not give.
enum Fate {
    Stays,
    /// It breaks a rule, so nobody can tell.
    Unknown,
    /// Others hold these turns, which are all of its own.
    Superseded {
        turns: Vec<TurnKey>,
        is_noted: bool,
    },
}

/// A collection that is stored, and what it changes for the rows of before.
struct Pass<'a> {
    store: &'a Connection,
    scope: Scope<'a>,
    rules: TurnRules,
    now: &'a str,
    order: TextOrder,
    held: Held,
    done: HeldImport,
}

impl Pass<'_> {
    fn note_holders(&self) -> Result<(), rusqlite::Error> {
        let mut turns: Vec<Vec<TurnKey>> = self.held.holders.iter().map(|_| Vec::new()).collect();
        for held in &self.held.turns {
            turns[held.holder].push(held.turn.key);
        }
        for (holder, turns) in self.held.holders.iter().zip(turns) {
            self.note(&holder.row_key, &holder.content_hash, turns)?;
        }
        Ok(())
    }

    fn note(&self, row_key: &str, content_hash: &str, turns: Vec<TurnKey>) -> Result<(), rusqlite::Error> {
        let version = self.rules.key_version;
        coverage::write(
            self.store,
            row_key,
            self.scope.harness_key,
            version,
            content_hash,
            turns,
            self.now,
        )
    }

    /// Takes the rows out of the reports whose turns are all in rows of this collection.
    fn supersede(&mut self, given: &HashMap<String, String>) -> Result<(), StoreFailure> {
        for row_key in self.not_as_given(given)? {
            let found = self
                .store
                .prepare_cached(&format!(
                    "SELECT u.content_hash, u.row_json, {}
                     FROM usage_rows AS u LEFT JOIN usage_row_source_turns AS t ON t.row_key = u.row_key
                     WHERE u.row_key = ? AND u.status = 'active'",
                    coverage::COLUMNS
                ))?
                .query_row([&row_key], |columns| {
                    let content_hash = text_of(columns, 0)?.unwrap_or_default();
                    let record = Record::of(columns, 2, &content_hash, self.rules.key_version)?;
                    Ok((content_hash, text_of(columns, 1)?, record))
                })
                .optional()?;
            let Some((content_hash, json, record)) = found else {
                continue;
            };
            // The import keeps what was counted of a Session when its source says no counters now.
            if given.contains_key(&row_key) && !record.decides() {
                continue;
            }
            let mut found = json.as_deref().and_then(|json| Found::read(json, &self.order));
            let fate = match (record, json) {
                (Record::Damaged, _) => Fate::Unknown,
                (Record::Sound { keys, decides: true }, _) => self.fate_of(keys),
                (_, Some(json)) if found.is_some() => self.fate_of_unknown_turns(&json),
                _ => Fate::Unknown,
            };
            match fate {
                Fate::Stays => {}
                Fate::Unknown => self.done.skipped += 1,
                Fate::Superseded { turns, is_noted } => {
                    let holder = self.held.holder_of_most(&turns);
                    let found = found.as_mut().filter(|found| found.is(RowStatus::Active, self.scope));
                    let Some(found) = found else {
                        self.done.skipped += 1;
                        continue;
                    };
                    found.write(self.store, &row_key, RowStatus::Superseded, holder, self.now)?;
                    self.done.superseded += 1;
                    if !is_noted {
                        self.note(&row_key, &content_hash, turns)?;
                    }
                }
            }
        }
        Ok(())
    }

    /// The rows that count and that the store does not have as this collection gave them, in the order of their keys.
    fn not_as_given(&self, given: &HashMap<String, String>) -> Result<Vec<String>, rusqlite::Error> {
        let mut statement = self.store.prepare_cached(
            "SELECT row_key, content_hash FROM usage_rows
             WHERE origin_machine_id = ? AND harness_key = ? AND source_authority = 'local-observed'
               AND status = 'active'
             ORDER BY row_key",
        )?;
        let mut rows = statement.query([self.scope.machine_id, self.scope.harness_key])?;
        let mut others = Vec::new();
        while let Some(row) = rows.next()? {
            if let Some(row_key) = text_of(row, 0)?
                && given.get(&row_key).map(String::as_str) != text_of(row, 1)?.as_deref()
            {
                others.push(row_key);
            }
        }
        Ok(others)
    }

    fn fate_of(&self, turns: Vec<TurnKey>) -> Fate {
        if turns.iter().all(|key| self.held.holder_of.contains_key(key)) {
            Fate::Superseded { turns, is_noted: true }
        } else {
            Fate::Stays
        }
    }

    /// Of a row that was stored before its turns were noted, or that was measured without them since.
    fn fate_of_unknown_turns(&self, json: &str) -> Fate {
        let Ok(row) = UsageRow::from_stored(json) else {
            return Fate::Unknown;
        };
        match proof::turns_of(&row, &self.held, self.rules.lead_ms) {
            Some(turns) => Fate::Superseded { turns, is_noted: false },
            None => Fate::Stays,
        }
    }

    /// Counts the superseded rows again of which a turn is in no row that counts.
    fn reactivate(&mut self) -> Result<(), StoreFailure> {
        let candidates = self.superseded_with_a_record()?;
        if candidates.is_empty() {
            return Ok(());
        }
        let mut counted = self.counted()?;
        for row_key in candidates {
            let mut statement = self.store.prepare_cached(&format!(
                "SELECT u.row_json, {}
                 FROM usage_rows AS u JOIN usage_row_source_turns AS t ON t.row_key = u.row_key
                 WHERE u.row_key = ?",
                coverage::COLUMNS
            ))?;
            let mut rows = statement.query([&row_key])?;
            let Some(columns) = rows.next()? else {
                continue;
            };
            let found = text_of(columns, 0)?.and_then(|json| Found::read(&json, &self.order));
            let Some(mut found) = found.filter(|found| found.is(RowStatus::Superseded, self.scope)) else {
                self.done.skipped += 1;
                continue;
            };
            // The record names the content of the row as it was while it counted.
            let record = Record::of(columns, 1, &found.stored.active_content_hash(), self.rules.key_version)?;
            drop(rows);
            match record {
                Record::Missing => {}
                Record::Damaged => self.done.skipped += 1,
                Record::Sound { keys, .. } if keys.iter().all(|key| counted.contains(key)) => {}
                Record::Sound { keys, .. } => {
                    found.write(self.store, &row_key, RowStatus::Active, None, self.now)?;
                    self.done.reactivated += 1;
                    counted.extend(keys);
                }
            }
        }
        Ok(())
    }

    fn superseded_with_a_record(&self) -> Result<Vec<String>, rusqlite::Error> {
        let mut statement = self.store.prepare_cached(
            "SELECT u.row_key FROM usage_rows AS u JOIN usage_row_source_turns AS t ON t.row_key = u.row_key
             WHERE u.origin_machine_id = ? AND u.harness_key = ? AND u.source_authority = 'local-observed'
               AND u.status = 'superseded' AND t.turn_key_version = ?
             ORDER BY u.row_key",
        )?;
        let scope = params![self.scope.machine_id, self.scope.harness_key, self.rules.key_version];
        let keys = statement.query_map(scope, |row| text_of(row, 0))?;
        keys.filter_map(Result::transpose).collect()
    }

    /// The turns in all rows that count.
    fn counted(&self) -> Result<HashSet<TurnKey>, rusqlite::Error> {
        let mut statement = self.store.prepare_cached(&format!(
            "SELECT u.content_hash, {}
             FROM usage_row_source_turns AS t JOIN usage_rows AS u ON u.row_key = t.row_key
             WHERE u.origin_machine_id = ? AND u.harness_key = ? AND u.source_authority = 'local-observed'
               AND u.status = 'active'",
            coverage::COLUMNS
        ))?;
        let mut rows = statement.query([self.scope.machine_id, self.scope.harness_key])?;
        let mut counted: HashSet<TurnKey> = self.held.holder_of.keys().copied().collect();
        while let Some(columns) = rows.next()? {
            let content_hash = text_of(columns, 0)?.unwrap_or_default();
            if let Record::Sound { keys, .. } = Record::of(columns, 1, &content_hash, self.rules.key_version)? {
                counted.extend(keys);
            }
        }
        Ok(counted)
    }
}
