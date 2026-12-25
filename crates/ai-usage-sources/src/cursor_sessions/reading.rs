//! What the database of Cursor says of its conversations.
//!
//! It is one table of names and values. `composerData:<conversation>` has what is known of a conversation, and
//! `bubbleId:<conversation>:<message>` one message of it. The values are JSON, of which only little is read.

use std::collections::HashMap;

use ai_usage_domain::instant::Instant;
use ai_usage_domain::json_input::{self, in_order};
use ai_usage_domain::text::single_spaced;
use ai_usage_domain::usage_row::{MAX_EXACT_INTEGER, TokenCounts};
use rusqlite::{Connection, Row};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio_util::sync::CancellationToken;

use super::conversation::{Bill, Conversation, Record, Work};
use super::folders::Folders;
use crate::claude_sessions::fields::{count_or_zero, is_object, object, text};
use crate::foreign_database::{self, Unread};
use crate::session_label::is_usable;
use crate::warning::CollectionWarning;

/// The patterns say which messages Cursor means, as the TypeScript application asks for them: the same member written with
/// other spaces is none.
const RECORDS: &str = r#"SELECT key, value, key LIKE 'composerData:%',
           value LIKE '%"inputTokens"%', value LIKE '%"type":1%'
    FROM cursorDiskKV WHERE key LIKE 'composerData:%' OR key LIKE 'bubbleId:%'"#;
const CONVERSATION: &str = "composerData:";
const MEMBERS_OF_CONVERSATION: [&str; 6] = [
    "createdAt",
    "modelConfig",
    "name",
    "totalLinesAdded",
    "totalLinesRemoved",
    "usageData",
];
const MEMBERS_OF_MESSAGE: [&str; 3] = ["text", "tokenCount", "type"];
/// How deep the deepest of them is: the bill has a record for each model.
const LEVELS: usize = 2;
/// A message that a person wrote.
const QUESTION: f64 = 1.0;

/// It is kept until the database changes, unless a folder could not be read.
#[derive(Debug, Deserialize, Serialize)]
pub(super) struct Reading {
    /// When the database was read. A conversation without a date keeps the price of then.
    pub(super) at: Instant,
    /// Those whose tokens are known come first.
    pub(super) conversations: Vec<Conversation>,
    /// Those that were open where the conversations were held.
    pub(super) folders: Vec<String>,
    /// The records whose counters make no sense.
    pub(super) refused_records: u64,
    /// That there are more folders than are looked at, when it is so.
    pub(super) folders_beyond: Option<String>,
    #[serde(skip)]
    pub(super) unread_folders: Vec<CollectionWarning>,
}

impl Reading {
    /// Of a machine without a database.
    pub(super) fn of_nothing(at: Instant) -> Self {
        Self {
            at,
            conversations: Vec::new(),
            folders: Vec::new(),
            refused_records: 0,
            folders_beyond: None,
            unread_folders: Vec::new(),
        }
    }
}

/// Everything that the database says, before it is known which conversations are Sessions.
#[derive(Default)]
pub(super) struct Records {
    conversations: HashMap<String, Conversation>,
    /// Those with tokens, in the order in which they are found.
    counted: Vec<String>,
    /// Those with a record of their own, in theirs.
    recorded: Vec<String>,
    refused_records: u64,
}

pub(super) fn read(connection: &Connection, cancellation: &CancellationToken) -> Result<Records, Unread> {
    let mut records = Records::default();
    let mut statement = connection.prepare(RECORDS)?;
    let mut rows = statement.query(())?;
    while let Some(row) = rows.next()? {
        if cancellation.is_cancelled() {
            return Err(Unread::Cancelled);
        }
        records.take(row)?;
    }
    Ok(records)
}

impl Records {
    fn take(&mut self, row: &Row<'_>) -> Result<(), rusqlite::Error> {
        let key = foreign_database::text(row.get_ref(0)?);
        let Some(json) = foreign_database::text(row.get_ref(1)?) else {
            return Ok(());
        };
        let flag = |column| row.get::<_, Option<bool>>(column).map(|flag| flag == Some(true));
        if flag(2)? {
            if let Ok(record) = json_input::members(&json, &MEMBERS_OF_CONVERSATION, LEVELS) {
                self.take_conversation(key.as_deref().and_then(|key| key.get(CONVERSATION.len()..)), &record);
            }
            return Ok(());
        }
        let (has_tokens, is_question) = (flag(3)?, flag(4)?);
        let conversation = key.as_deref().and_then(|key| key.split(':').nth(1));
        let Some(conversation) = conversation.filter(|conversation| !conversation.is_empty()) else {
            return Ok(());
        };
        if (has_tokens || is_question)
            && let Ok(message) = json_input::members(&json, &MEMBERS_OF_MESSAGE, LEVELS)
        {
            if has_tokens {
                self.take_tokens(conversation, &message);
            }
            if is_question {
                self.take_question(conversation, &message);
            }
        }
        Ok(())
    }

    pub(super) fn has(&self, id: &str) -> bool {
        self.conversations.contains_key(id)
    }

    fn at(&mut self, id: &str) -> &mut Conversation {
        self.conversations.entry(id.to_owned()).or_insert_with(|| Conversation {
            id: id.to_owned(),
            ..Conversation::default()
        })
    }

    fn refuse(&mut self) {
        self.refused_records = self.refused_records.saturating_add(1);
    }

    /// Without an `id`, there is no Session to make of it.
    fn take_conversation(&mut self, id: Option<&str>, record: &Value) {
        let count = |name| count_or_zero(record, name);
        let (Some(start), Some(lines_added), Some(lines_deleted)) =
            (count("createdAt"), count("totalLinesAdded"), count("totalLinesRemoved"))
        else {
            self.refuse();
            return;
        };
        let bill = bill_of(record.get("usageData")).unwrap_or_else(|Refused| {
            // Only what it cost is lost.
            self.refuse();
            None
        });
        let Some(id) = id else {
            return;
        };
        let model = object(record, "modelConfig");
        let chosen = |name| model.and_then(|model| text(model, name)).map(str::to_owned);
        let record = Record {
            name: text(record, "name").unwrap_or_default().to_owned(),
            start: (start > 0).then(|| Instant::from_ms(start.cast_signed())).flatten(),
            chosen_model: chosen("modelName").or_else(|| chosen("model")),
            bill,
            lines_added,
            lines_deleted,
        };
        if self.at(id).record.replace(record).is_none() {
            self.recorded.push(id.to_owned());
        }
    }

    fn take_tokens(&mut self, id: &str, message: &Value) {
        let Some(counts) = object(message, "tokenCount") else {
            return;
        };
        let count = |name| count_or_zero(counts, name);
        let tokens = (|| {
            Some(TokenCounts {
                input: count("inputTokens")?,
                output: count("outputTokens")?,
                cache_read: count("cacheReadTokens")?,
                cache_write: count("cacheWriteTokens")?,
            })
        })();
        let Some((tokens, all)) = tokens.and_then(|tokens| Some((tokens, sum_of(tokens)?))) else {
            self.refuse();
            return;
        };
        if all == 0 {
            return;
        }
        let known = self.at(id).work;
        let Some(work) = known.unwrap_or_default().with(tokens) else {
            self.refuse();
            return;
        };
        self.at(id).work = Some(work);
        if known.is_none() {
            self.counted.push(id.to_owned());
        }
    }

    fn take_question(&mut self, id: &str, message: &Value) {
        if message.get("type").and_then(Value::as_f64) != Some(QUESTION) {
            return;
        }
        let question = text(message, "text").filter(|question| is_usable(question));
        let conversation = self.at(id);
        conversation.questions = conversation.questions.saturating_add(1);
        if conversation.first_question.is_none() {
            conversation.first_question = question.map(single_spaced);
        }
    }

    /// Makes the Sessions. A conversation is none when neither its tokens are known nor what was asked.
    pub(super) fn reading(self, folders: Folders, at: Instant) -> Reading {
        let Self {
            mut conversations,
            counted,
            recorded,
            refused_records,
        } = self;
        let Folders {
            paths,
            mut of_conversations,
            beyond,
            unread,
        } = folders;
        let sessions = counted.into_iter().chain(recorded).filter_map(|id| {
            let mut conversation = conversations.remove(&id)?;
            // Of a conversation without a record, the questions are not counted.
            let Some(record) = &conversation.record else {
                conversation.questions = 0;
                conversation.first_question = None;
                return Some(conversation);
            };
            if !record.name.is_empty() {
                conversation.first_question = None;
            }
            (conversation.work.is_some() || conversation.questions > 0).then_some(conversation)
        });
        let conversations = sessions.map(|conversation| Conversation {
            folder: of_conversations.remove(&conversation.id),
            ..conversation
        });
        Reading {
            at,
            conversations: conversations.collect(),
            folders: paths,
            refused_records,
            folders_beyond: beyond,
            unread_folders: unread,
        }
    }
}

fn sum_of(tokens: TokenCounts) -> Option<u64> {
    let TokenCounts {
        input,
        output,
        cache_read,
        cache_write,
    } = tokens;
    // Each is less than 2^53.
    let all = input + output + cache_read + cache_write;
    (all <= MAX_EXACT_INTEGER).then_some(all)
}

impl Work {
    /// With the tokens of another answer, or `None` when that is more than JavaScript counts.
    fn with(self, more: TokenCounts) -> Option<Self> {
        let add = |known: u64, more: u64| Some(known + more).filter(|sum| *sum <= MAX_EXACT_INTEGER);
        Some(Self {
            tokens: TokenCounts {
                input: add(self.tokens.input, more.input)?,
                output: add(self.tokens.output, more.output)?,
                cache_read: add(self.tokens.cache_read, more.cache_read)?,
                cache_write: add(self.tokens.cache_write, more.cache_write)?,
            },
            calls: add(self.calls, 1)?,
        })
    }
}

/// A bill that makes no sense.
struct Refused;

/// What each model cost, in cents, and how many requests it answered.
fn bill_of(usage: Option<&Value>) -> Result<Option<Bill>, Refused> {
    let Some(usage) = usage.filter(|usage| !usage.is_null()) else {
        return Ok(None);
    };
    let models = usage.as_object().filter(|_| is_object(usage)).ok_or(Refused)?;
    let mut lines: Vec<(&String, u64)> = Vec::new();
    let mut cents = 0.0;
    for (model, line) in in_order(models) {
        if model.is_empty() || !is_object(line) {
            return Err(Refused);
        }
        lines.push((model, count_or_zero(line, "amount").ok_or(Refused)?));
        cents += amount_or_zero(line, "costInCents").ok_or(Refused)?;
    }
    // Those with as many requests keep their order.
    lines.sort_by_key(|(_, requests)| std::cmp::Reverse(*requests));
    let models: Vec<String> = lines.into_iter().map(|(model, _)| model.clone()).collect();
    Ok(models.first().cloned().map(|model| Bill {
        model,
        dollars: Some(cents / 100.0).filter(|dollars| dollars.is_finite()),
        models: (models.len() > 1).then_some(models),
    }))
}

/// An amount that may be left out. `None` when it is there and is negative or no number.
fn amount_or_zero(record: &Value, name: &str) -> Option<f64> {
    let Some(amount) = record.get(name).filter(|amount| !amount.is_null()) else {
        return Some(0.0);
    };
    amount.as_f64().filter(|amount| *amount >= 0.0)
}
