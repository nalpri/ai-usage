//! The two ways in which OpenCode keeps its Sessions, and what is asked of each.
//!
//! The first one has a table for the parts of a message. The current one keeps them inside the message, and the type of a
//! message in a column. OpenCode copied what was there when it went over to the current one, and left the first tables as
//! they were. So one database may hold both, and most messages twice.
//!
//! SQLite takes the few values that count out of a message, which may hold megabytes of text. The statements are the ones
//! of `packages/local-machine/src/opencode-schema.ts` and `packages/local-collectors/src/collectors/opencode.ts`.

use std::collections::BTreeSet;

pub(super) const TABLES: &str = "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name";

/// Each statement gives the columns in the order in which `reading` takes them.
pub(super) struct Layout {
    /// A Session is described as it is now by the last layout that knows it.
    pub(super) is_current: bool,
    pub(super) sessions: &'static str,
    pub(super) messages: &'static str,
    /// The messages of a Session that may have been work and cannot be read.
    pub(super) unreadable_messages: &'static str,
    /// The messages of a type that nobody knows here.
    pub(super) unknown_messages: &'static str,
    /// What a person asked, and nothing that OpenCode wrote in their name.
    pub(super) requests: &'static str,
    pub(super) tools: &'static str,
    /// The calls of the tool that loads a Skill, at most as many as are asked for. What is sorted is held in memory, so they
    /// come without the text that the Skill gives to the model.
    pub(super) skills: &'static str,
}

/// The layouts that a database holds, the first one before the current one: of a message that is in both, the first is
/// the original, and the copy says that it ended when it was copied.
pub(super) fn layouts_among(tables: &BTreeSet<String>) -> Vec<&'static Layout> {
    let has = |names: &[&str]| names.iter().all(|name| tables.contains(*name));
    let first = has(&["session", "message", "part"]).then_some(&FIRST);
    let current = has(&["session_v2", "session_message"]).then_some(&CURRENT);
    first.into_iter().chain(current).collect()
}

macro_rules! metrics {
    () => {
        "coalesce(json_extract(data, '$.providerID'), json_extract(data, '$.model.providerID')),
         coalesce(json_extract(data, '$.modelID'), json_extract(data, '$.model.id')),
         coalesce(json_extract(data, '$.time.created'), time_created),
         json_extract(data, '$.time.completed'),
         json_extract(data, '$.tokens.input'),
         json_extract(data, '$.tokens.output'),
         json_extract(data, '$.tokens.reasoning'),
         json_extract(data, '$.tokens.cache.read'),
         json_extract(data, '$.tokens.cache.write'),
         json_type(data, '$.tokens'),
         json_extract(data, '$.cost')"
    };
}

const FIRST: Layout = Layout {
    is_current: false,
    sessions: "SELECT id, parent_id, title, directory, summary_additions, summary_deletions FROM session",
    messages: concat!(
        "SELECT id, session_id, ",
        metrics!(),
        " FROM message WHERE json_valid(data) AND json_extract(data, '$.role') = 'assistant'
          ORDER BY session_id, time_created, id"
    ),
    // Whose they are is in what cannot be read.
    unreadable_messages: "SELECT session_id, count(*) FROM message WHERE NOT json_valid(data) GROUP BY session_id",
    unknown_messages: "SELECT json_extract(data, '$.role'), count(*) FROM message
        WHERE json_valid(data) AND (json_extract(data, '$.role') IS NULL
            OR json_extract(data, '$.role') NOT IN ('assistant', 'user'))
        GROUP BY 1",
    requests: "SELECT m.session_id, m.id FROM message m JOIN part p ON p.message_id = m.id
        WHERE json_valid(m.data) AND json_valid(p.data) AND json_extract(m.data, '$.role') = 'user'
            AND (json_extract(p.data, '$.type') = 'file' OR (json_extract(p.data, '$.type') = 'text'
                AND coalesce(json_extract(p.data, '$.synthetic'), 0) = 0))
        GROUP BY m.session_id, m.id",
    tools: "SELECT session_id, message_id, count(*) FROM part
        WHERE json_valid(data) AND json_extract(data, '$.type') = 'tool'
        GROUP BY session_id, message_id",
    // JSON that was written as bytes, or that has a zero byte and more behind it, is JSON to SQLite. To the TypeScript
    // application it is no call.
    skills: "SELECT message_id, session_id, time_created,
            CASE WHEN typeof(data) = 'text' AND instr(data, char(0)) = 0 THEN json_remove(data, '$.state.output') END, id
        FROM part
        WHERE json_valid(data) AND json_extract(data, '$.type') = 'tool' AND json_extract(data, '$.tool') = 'skill'
        ORDER BY session_id, time_created, id LIMIT ?1",
};

/// Whether a compaction says what it cost: it was a call of a model of its own then. The type is asked for first, since
/// SQLite makes a number of `true`. One counter is enough, and it may be zero.
macro_rules! is_measured {
    () => {
        "json_type(data, '$.tokens') = 'object'
            AND coalesce(json_type(data, '$.tokens.cache'), 'null') IN ('object', 'null')
            AND coalesce(json_extract(data, '$.tokens.input'), json_extract(data, '$.tokens.output'),
                json_extract(data, '$.tokens.reasoning'), json_extract(data, '$.tokens.cache.read'),
                json_extract(data, '$.tokens.cache.write')) IS NOT NULL
            AND coalesce(json_type(data, '$.tokens.input'), 'null') IN ('integer', 'real', 'null')
            AND coalesce(json_type(data, '$.tokens.output'), 'null') IN ('integer', 'real', 'null')
            AND coalesce(json_type(data, '$.tokens.reasoning'), 'null') IN ('integer', 'real', 'null')
            AND coalesce(json_type(data, '$.tokens.cache.read'), 'null') IN ('integer', 'real', 'null')
            AND coalesce(json_type(data, '$.tokens.cache.write'), 'null') IN ('integer', 'real', 'null')
            AND coalesce(json_type(data, '$.cost'), 'null') IN ('integer', 'real', 'null')"
    };
}

const CURRENT: Layout = Layout {
    is_current: true,
    sessions: "SELECT id, parent_id, title, directory, summary_additions, summary_deletions FROM session_v2",
    messages: concat!(
        "SELECT id, session_id, ",
        metrics!(),
        " FROM session_message WHERE type IN ('assistant', 'compaction') AND json_valid(data)
            AND (type != 'compaction' OR (",
        is_measured!(),
        ")) ORDER BY session_id, time_created, id"
    ),
    // A compaction without any counter is a mark that the migration left, and nothing is lost with it.
    unreadable_messages: concat!(
        "SELECT session_id, count(*) FROM session_message
        WHERE type IN ('assistant', 'compaction') AND CASE
            WHEN NOT json_valid(data) THEN 1
            WHEN type = 'compaction' THEN json_type(data, '$.tokens') != 'null' AND NOT (",
        is_measured!(),
        ") ELSE 0 END
        GROUP BY session_id"
    ),
    unknown_messages: "SELECT type, count(*) FROM session_message
        WHERE type IS NULL OR type NOT IN ('assistant', 'compaction', 'user', 'idle', 'synthetic', 'system',
            'model-switched', 'agent-switched')
        GROUP BY type",
    requests: "SELECT session_id, id FROM session_message WHERE type = 'user'",
    // Whether it is an object is asked before anything is taken out of it, which fails the statement otherwise.
    tools: "SELECT sm.session_id, sm.id, count(*) FROM session_message sm, json_each(sm.data, '$.content') c
        WHERE sm.type = 'assistant' AND json_valid(sm.data) AND json_type(sm.data, '$.content') = 'array'
            AND c.type = 'object' AND json_extract(c.value, '$.type') = 'tool'
        GROUP BY sm.session_id, sm.id",
    // The text that the Skill gives is in `content` here. An `output` goes as well, as in the first layout.
    skills: "SELECT sm.id, sm.session_id, sm.time_created,
            json_remove(c.value, '$.state.output', '$.state.content'), NULL
        FROM session_message sm, json_each(sm.data, '$.content') c
        WHERE sm.type = 'assistant' AND json_valid(sm.data) AND json_type(sm.data, '$.content') = 'array'
            AND c.type = 'object' AND json_extract(c.value, '$.type') = 'tool'
            AND json_extract(c.value, '$.name') = 'skill'
        ORDER BY sm.session_id, sm.time_created, sm.id, c.key LIMIT ?1",
};

/// Keep the same metric columns (including their positions) for a single Session.
pub(super) const DETAIL_MESSAGES: &str = concat!(
    "SELECT id,json_extract(data,'$.role'),",
    metrics!(),
    ",json_extract(data,'$.parentID'),coalesce(json_extract(data,'$.variant'),json_extract(data,'$.model.variant'))
 FROM message WHERE session_id=?1 AND json_valid(data) ORDER BY time_created,id LIMIT 2049"
);
pub(super) const CURRENT_MESSAGES: &str = concat!(
    "SELECT id,type,",
    metrics!(),
    ",NULL,coalesce(json_extract(data,'$.variant'),json_extract(data,'$.model.variant'))
 FROM session_message WHERE session_id=?1 AND type IN ('user','assistant','compaction') AND json_valid(data)
 AND (type!='compaction' OR (",
    is_measured!(),
    ")) ORDER BY seq,time_created,id LIMIT 2049"
);
