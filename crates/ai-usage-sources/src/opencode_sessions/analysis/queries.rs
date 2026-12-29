//! A single read transaction across both schemas. The first layout claims the original of each copied message.
use std::collections::BTreeSet;

use ai_usage_domain::text::{is_longer, trimmed};
use jiff::tz::TimeZone;
use rusqlite::{Connection, Row, types::ValueRef};
use serde_json::json;

use super::{Data, Entry, PROMPT_BYTES, Prompt, prefix};
use crate::foreign_database::{Unread, text};
use crate::opencode_sessions::{
    fields::instant,
    layout::{CURRENT_MESSAGES, DETAIL_MESSAGES, TABLES, layouts_among},
    reading::MessageIds,
    work::{Message, Names},
};

const PROMPTS: &str =
    "SELECT p.id,p.message_id,coalesce(json_extract(m.data,'$.time.created'),m.time_created,p.time_created),
 substr(json_extract(p.data,'$.text'),1,32769)
 FROM part p JOIN message m ON m.id=p.message_id
 WHERE p.session_id=?1 AND m.session_id=?1 AND json_valid(p.data) AND json_valid(m.data)
 AND json_extract(m.data,'$.role')='user' AND json_extract(p.data,'$.type')='text'
 AND coalesce(json_extract(p.data,'$.synthetic'),0)!=1 ORDER BY 3,p.id LIMIT 1025";
const CURRENT_PROMPTS: &str = "SELECT id,id,coalesce(json_extract(data,'$.time.created'),time_created),
 substr(json_extract(data,'$.text'),1,32769) FROM session_message
 WHERE session_id=?1 AND type='user' AND json_valid(data) ORDER BY seq,time_created,id LIMIT 1025";
const PARENTS: &str = "SELECT DISTINCT p.message_id FROM part p JOIN message m ON m.id=p.message_id
 WHERE p.session_id=?1 AND m.session_id=?1 AND json_valid(p.data) AND json_valid(m.data)
 AND json_extract(m.data,'$.role')='user' AND (json_extract(p.data,'$.type')='file'
 OR (json_extract(p.data,'$.type')='text' AND coalesce(json_extract(p.data,'$.synthetic'),0)=0))
 ORDER BY p.message_id LIMIT 1025";
const TOOLS: &str = "SELECT message_id,count(*) FROM part WHERE session_id=?1 AND json_valid(data)
 AND json_extract(data,'$.type')='tool' GROUP BY message_id ORDER BY message_id LIMIT 1025";
const CURRENT_TOOLS: &str = "SELECT sm.id,count(*) FROM session_message sm,json_each(sm.data,'$.content') c
 WHERE sm.session_id=?1 AND sm.type='assistant' AND json_valid(sm.data) AND json_type(sm.data,'$.content')='array'
 AND c.type='object' AND json_extract(c.value,'$.type')='tool' GROUP BY sm.id ORDER BY sm.id LIMIT 1025";

fn bounded(value: ValueRef<'_>, limit: usize) -> Option<String> {
    let raw = text(value)?;
    let value = trimmed(&raw);
    (!value.is_empty() && !is_longer(value, limit)).then(|| value.to_owned())
}

fn each(
    db: &Connection,
    sql: &str,
    id: &str,
    limit: usize,
    mut visit: impl FnMut(&Row<'_>) -> rusqlite::Result<()>,
) -> rusqlite::Result<()> {
    let mut statement = db.prepare(sql)?;
    let mut rows = statement.query([id])?;
    let mut count = 0;
    while let Some(row) = rows.next()? {
        count += 1;
        if count > limit {
            return Err(rusqlite::Error::InvalidQuery);
        }
        visit(row)?;
    }
    Ok(())
}

pub(super) fn read(db: &Connection, id: &str, zone: &TimeZone) -> Result<Option<Data>, Unread> {
    let tables = db
        .prepare(TABLES)?
        .query_map([], |row| row.get(0))?
        .collect::<rusqlite::Result<BTreeSet<String>>>()?;
    let layouts = layouts_among(&tables);
    if layouts.is_empty() {
        return Err(rusqlite::Error::InvalidQuery.into());
    }
    let mut data = Data::default();
    let mut names = Names::default();
    let mut claims = MessageIds::default();
    let mut found = false;
    let mut seen = std::collections::HashSet::new();
    for (i, layout) in layouts.iter().enumerate() {
        let current = layout.is_current;
        claims.begin_layout(i + 1 == layouts.len());
        let table = if current { "session_v2" } else { "session" };
        let mut query = db.prepare(&format!(
            "SELECT id,time_created,time_updated FROM {table} WHERE id=? LIMIT 2"
        ))?;
        let mut rows = query.query([id])?;
        if rows.next()?.is_none() {
            continue;
        }
        if rows.next()?.is_some() {
            return Ok(None);
        }
        found = true;
        each(
            db,
            if current { CURRENT_MESSAGES } else { DETAIL_MESSAGES },
            id,
            2048,
            |row| {
                let key = bounded(row.get_ref(0)?, 512);
                if !claims.claim(key.as_deref()) {
                    return Ok(());
                }
                let role = text(row.get_ref(1)?);
                let user = role.as_deref() == Some("user");
                if user && current {
                    data.direct.extend(key.clone());
                }
                let message = match role.as_deref() {
                    Some("assistant") => Message::read(row, &mut names, zone)?,
                    Some("compaction") if current => match Message::read(row, &mut names, zone)? {
                        m @ Message::Call(_) => m,
                        Message::Idle | Message::Refused => return Ok(()),
                    },
                    _ => Message::Idle,
                };
                data.entries.push(Entry {
                    id: key,
                    user,
                    current,
                    message,
                    parent: bounded(row.get_ref(13)?, 512),
                    effort: bounded(row.get_ref(14)?, 512),
                    created: instant(row.get_ref(4)?, zone),
                    completed: instant(row.get_ref(5)?, zone),
                });
                Ok(())
            },
        )?;
        each(db, if current { CURRENT_PROMPTS } else { PROMPTS }, id, 1025, |row| {
            let parent = bounded(row.get_ref(1)?, 512);
            if claims.claim(parent.as_deref()) {
                let id = bounded(row.get_ref(0)?, 512);
                let at = instant(row.get_ref(2)?, zone);
                let body = text(row.get_ref(3)?)
                    .filter(|_| id.is_some() && at.is_some())
                    .unwrap_or_default();
                data.keep(Prompt {
                    id,
                    parent,
                    at,
                    bytes: body.len(),
                    body: prefix(&body, PROMPT_BYTES).to_owned(),
                });
            }
            Ok(())
        })?;
        if !current {
            each(db, PARENTS, id, 1024, |row| {
                if let Some(key) = bounded(row.get_ref(0)?, 512)
                    && claims.claim(Some(&key))
                {
                    data.direct.insert(key);
                }
                Ok(())
            })?;
        }
        each(db, if current { CURRENT_TOOLS } else { TOOLS }, id, 1024, |row| {
            if let Some(key) = bounded(row.get_ref(0)?, 512)
                && claims.claim(Some(&key))
            {
                data.tools.push((
                    key,
                    u64::try_from(row.get::<_, i64>(1)?).map_err(|_| rusqlite::Error::InvalidQuery)?,
                ));
            }
            Ok(())
        })?;
        let mut count = 0;
        each(
            db,
            &format!("SELECT id,title FROM {table} WHERE parent_id=? ORDER BY time_created,id LIMIT 513"),
            id,
            513,
            |row| {
                count += 1;
                if count > 512 {
                    data.omitted = true;
                } else if let Some(key) = bounded(row.get_ref(0)?, 512)
                    && key != id
                    && seen.insert(key.clone())
                {
                    if data.children.len() == 512 {
                        data.omitted = true;
                    } else {
                        data.children.push(json!({
                            "agentType": null,
                            "sourceSessionId": key,
                            "evidence": "opencode-session-parent",
                            "label": bounded(row.get_ref(1)?, 256),
                            "spawnTurnIndex": null,
                        }));
                    }
                }
                Ok(())
            },
        )?;
    }
    if data.entries.len() > 2048 || data.direct.len() > 1024 {
        return Err(rusqlite::Error::InvalidQuery.into());
    }
    Ok(found.then_some(data))
}
