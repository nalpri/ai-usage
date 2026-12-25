//! What the rows say of the Sessions of one task. A text or a time that no version writes fails the read. Counts that
//! cannot be read cost a Session its volume and nothing else.

use std::collections::HashMap;

use ai_usage_domain::provenance::ApiPrice;
use ai_usage_domain::text::trimmed;
use ai_usage_domain::work_link::SessionKey;
use ai_usage_platform::time_zone;
use jiff::tz::TimeZone;

use super::super::record::{Record, text_within};
use super::super::threads::invalid;
use super::served::{Columns, MAX_DELEGATED_JSON, Served, of_task};
use super::{
    BranchCheckout, Campaign, Desktop, Evidence, FullScope, LinkedSession, MAX_CHILDREN, MAX_ID, MAX_TEXT, Volume,
};
use crate::StoreFailure;

/// The Sessions that one may have delegated to.
const MAX_DELEGATED: usize = 32;
const MAX_ORIGIN: usize = 64;
const MAX_LAST_REPORT: usize = 16_000;

pub(super) fn of(served: &Served, scope: &FullScope<'_>) -> Result<Evidence, StoreFailure> {
    let mut reading = Reading {
        served,
        thread_id: scope.thread_id,
        zone: time_zone::of_host(),
        sessions: Vec::new(),
        places: HashMap::new(),
        is_truncated: scope.has_more,
    };
    for key in scope.sessions() {
        if let Some(session) = SessionKey::parse(key) {
            reading.add_linked(key, session)?;
        }
    }
    let mut branch_checkouts = Vec::new();
    for key in &scope.branches {
        let found = served
            .directories
            .get(&of_task(scope.thread_id, key))
            .into_iter()
            .flatten();
        for (at, row) in found.enumerate() {
            if at == MAX_CHILDREN {
                reading.is_truncated = true;
                break;
            }
            let path = Record::of(row, &reading.zone).text("checkout_path", MAX_TEXT);
            branch_checkouts.push(BranchCheckout {
                key: (*key).to_owned(),
                path: path.ok_or_else(|| invalid("branch checkout"))?,
            });
        }
    }
    let of_branches = scope.of_branches.iter();
    // One that no row or registry has is not shown as linked.
    let of_branches = of_branches
        .filter(|key| reading.places.contains_key(*key))
        .cloned()
        .collect();
    Ok(Evidence {
        generated_at: served.generated_at,
        sessions: reading.sessions,
        of_branches,
        branch_checkouts,
        is_truncated: reading.is_truncated,
    })
}

struct Reading<'page> {
    served: &'page Served,
    thread_id: &'page str,
    zone: TimeZone,
    /// In the order in which they were first found.
    sessions: Vec<LinkedSession>,
    /// Where each one is, by its key.
    places: HashMap<String, usize>,
    is_truncated: bool,
}

impl Reading<'_> {
    /// A linked Session, and those that it started.
    fn add_linked(&mut self, key: &str, session: SessionKey<'_>) -> Result<(), StoreFailure> {
        let served = self.served;
        match served.roots.get(key).map(Vec::as_slice) {
            Some([row]) => self.add(row, session.harness, None)?,
            None if served.known_to_desktop.iter().any(|known| known == key) => self.add_from_desktop(key, session)?,
            Some(_) | None => {
                self.is_truncated = true;
                return Ok(());
            }
        }
        let children = served.children.get(&of_task(self.thread_id, key)).into_iter().flatten();
        for (at, row) in children.enumerate() {
            let record = Record::of(row, &self.zone);
            if at == MAX_CHILDREN {
                self.is_truncated = true;
                break;
            }
            // Codex records a Session that it delegated to before that one is served, if it ever is.
            if record.is_null("ordinal") || record.count("identity_count") != Some(1) {
                self.is_truncated = true;
                continue;
            }
            let harness = record
                .text("harness_key", MAX_ID)
                .ok_or_else(|| invalid("child harness"))?;
            let parent = (harness == session.harness).then_some(session.session);
            self.add(row, &harness, parent)?;
        }
        Ok(())
    }

    fn add(&mut self, row: &Columns, harness: &str, parent: Option<&str>) -> Result<(), StoreFailure> {
        let zone = self.zone.clone();
        let record = Record::of(row, &zone);
        let machine = needed(record.text("machine_id", MAX_ID), "session machine")?;
        let id = needed(record.text("source_session_id", MAX_ID), "session identity")?;
        let key = SessionKey {
            machine: &machine,
            harness,
            session: &id,
        }
        .to_string();
        let desktop = match self.served.desktops.get(&key).filter(|_| harness == "claude") {
            Some(row) => Some(desktop_of(Record::of(row, &zone))?),
            None => None,
        };
        let (delegated, is_cut) = delegated(row);
        self.is_truncated |= is_cut;
        let title = needed(record.text("title", MAX_TEXT), "session title")?;
        let known_parent = self.places.get(&key).and_then(|place| self.sessions.get(*place));
        let known_parent = known_parent.and_then(|known| known.parent_id.clone());
        let session = LinkedSession {
            parent_id: metadata(record, "parent_session_id", MAX_ID)?
                .or_else(|| parent.map(str::to_owned))
                .or(known_parent),
            first_prompt: (record.get("title_source") == "first-prompt").then(|| title.clone()),
            title,
            project: Some(needed(record.text("project_label", MAX_TEXT), "session project")?),
            origin: metadata(record, "origin", MAX_ORIGIN)?,
            branch: metadata(record, "branch", MAX_TEXT)?,
            checkout: metadata(record, "checkout_path", MAX_TEXT)?,
            started_at: needed(record.maybe("started_at", Record::instant), "session start instant")?,
            ended_at: needed(record.maybe("ended_at", Record::instant), "session end instant")?,
            active_ms: amount(record, "duration_ms"),
            delegated,
            desktop,
            volume: volume_of(record, harness),
            campaign: self.campaign_of(record),
            machine_id: machine,
            harness: harness.to_owned(),
            id,
        };
        self.put(key, session);
        Ok(())
    }

    /// A Session that only Claude Desktop knows yet.
    fn add_from_desktop(&mut self, key: &str, session: SessionKey<'_>) -> Result<(), StoreFailure> {
        let row = needed(self.served.desktops.get(key), "Desktop session")?;
        let desktop = desktop_of(Record::of(row, &self.zone))?;
        let session = LinkedSession {
            machine_id: session.machine.to_owned(),
            harness: session.harness.to_owned(),
            id: session.session.to_owned(),
            parent_id: None,
            title: desktop.title.clone(),
            first_prompt: None,
            project: None,
            origin: None,
            branch: desktop.branch.clone(),
            checkout: Some(desktop.worktree.as_ref().unwrap_or(&desktop.cwd).clone()),
            started_at: Some(desktop.created_at),
            ended_at: Some(desktop.last_activity_at),
            active_ms: None,
            delegated: Vec::new(),
            desktop: Some(desktop),
            volume: None,
            campaign: None,
        };
        self.put(key.to_owned(), session);
        Ok(())
    }

    /// One that was found before keeps its place.
    fn put(&mut self, key: String, session: LinkedSession) {
        let next = self.sessions.len();
        let place = *self.places.entry(key).or_insert(next);
        match self.sessions.get_mut(place) {
            Some(known) => *known = session,
            None => self.sessions.push(session),
        }
    }

    fn campaign_of(&self, record: Record<'_>) -> Option<Campaign> {
        let key = record.text("campaign_key", usize::MAX).filter(|key| !key.is_empty())?;
        let is_root = record.bit("campaign_root")?;
        let members = match is_root {
            true => Some(*self.served.members.get(&of_task(self.thread_id, &key))?),
            false => None,
        };
        Some(Campaign { key, is_root, members })
    }
}

fn needed<T>(value: Option<T>, what: &str) -> Result<T, StoreFailure> {
    value.ok_or_else(|| invalid(what))
}

fn metadata(record: Record<'_>, name: &str, most: usize) -> Result<Option<String>, StoreFailure> {
    needed(record.maybe_text(name, most), "session metadata")
}

fn desktop_of(record: Record<'_>) -> Result<Desktop, StoreFailure> {
    Ok(Desktop {
        id: needed(record.text("desktop_session_id", MAX_ID), "Desktop session identity")?,
        cli_session_id: needed(record.text("cli_session_id", MAX_ID), "Desktop current CLI identity")?,
        is_archived: record.is_one("archived") == Some(true),
        is_supported: record.get("format") == "claude-desktop-session-v1",
        title: needed(record.text("title", MAX_TEXT), "Desktop title")?,
        branch: metadata(record, "branch", MAX_TEXT)?,
        cwd: needed(record.text("cwd", MAX_TEXT), "Desktop checkout")?,
        worktree: metadata(record, "worktree_path", MAX_TEXT)?,
        created_at: needed(record.instant("created_at"), "Desktop start instant")?,
        last_activity_at: needed(record.instant("last_activity_at"), "Desktop activity")?,
        observed_at: needed(record.instant("observed_at"), "Desktop observation instant")?,
        last_report: metadata(record, "last_turn_report", MAX_LAST_REPORT)?,
    })
}

/// The Sessions of Codex that a Session of Claude Code says it started, and whether some of them cannot be told.
pub(super) fn delegated(row: &Columns) -> (Vec<String>, bool) {
    let zone = TimeZone::UTC;
    let record = Record::of(row, &zone);
    if record.is_null("delegated_sessions") {
        return (Vec::new(), false);
    }
    let stored = record
        .text("delegated_sessions", MAX_DELEGATED_JSON)
        .and_then(|_| record.json("delegated_sessions"));
    let Some(entries) = stored.as_ref().and_then(serde_json::Value::as_array) else {
        return (Vec::new(), true);
    };
    let mut is_cut = entries.len() > MAX_DELEGATED;
    let mut ids: Vec<String> = Vec::new();
    for entry in entries.iter().take(MAX_DELEGATED) {
        let id = record
            .within(entry)
            .filter(|entry| entry.get("harness") == "codex")
            .and_then(|entry| text_within(entry.get("sourceSessionId"), MAX_ID))
            .filter(|id| !trimmed(id).is_empty());
        match id {
            Some(id) if ids.iter().any(|known| known == id) => {}
            Some(id) => ids.push(id.to_owned()),
            None => is_cut = true,
        }
    }
    (ids, is_cut)
}

fn volume_of(record: Record<'_>, harness: &str) -> Option<Volume> {
    let is_cost_known = record.bit("cost_known")?;
    let is_unavailable = record.bit("usage_unavailable")?;
    let has_segments = record.bit("has_model_segments")?;
    let mut has_tokens = false;
    for name in ["tok_in", "tok_out", "tok_cr", "tok_cw"] {
        has_tokens |= amount(record, name)? > 0.0;
    }
    // Nothing used costs nothing, whatever the collector knew of the price.
    let price = ApiPrice::new(
        is_cost_known || !has_tokens,
        record.count("unpriced_fresh_tokens")?,
        amount(record, "cost_approx")?,
    );
    Some(Volume {
        price: price.ok()?,
        is_partial: record.bit("sort_partial")?,
        is_unavailable,
        may_be_owned_by_root: harness == "codex"
            && is_unavailable
            && is_cost_known
            && !record.is_null("parent_session_id")
            && !has_segments,
    })
}

/// A number that is not negative.
fn amount(record: Record<'_>, name: &str) -> Option<f64> {
    record.get(name).as_f64().filter(|amount| *amount >= 0.0)
}
