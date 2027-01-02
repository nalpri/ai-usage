//! What a report and a history both say of a Session, and whether they agree: `compareSessionProjectionFacts` of
//! `packages/report-core`.

use ai_usage_domain::text_order::TextOrder;
use ai_usage_domain::usage_row::{ModelSegment, TokenCounts};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::values::{Count, nullable};

/// The counters of a Session, as one of the two gives them.
#[derive(Deserialize, PartialEq)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Facts {
    calls: u64,
    #[serde(deserialize_with = "nullable")]
    duration_ms: Option<f64>,
    /// The work of each model in the order of their names. `None` when it was not told apart.
    #[serde(deserialize_with = "nullable")]
    model_segments: Option<Vec<ModelFacts>>,
    partial: bool,
    /// `None` when nobody recorded them.
    #[serde(deserialize_with = "nullable")]
    tokens: Option<Tokens>,
    tools: u64,
    turns: u64,
}

#[derive(Deserialize, Eq, PartialEq)]
#[serde(deny_unknown_fields)]
struct ModelFacts {
    model: String,
    tokens: Tokens,
}

#[derive(Clone, Copy, Deserialize, Eq, PartialEq)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Tokens {
    cache_read: u64,
    cache_write: u64,
    input: u64,
    output: u64,
    total: u64,
}

/// What can be compared, in the order in which it is.
#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Field {
    Calls,
    Duration,
    ModelAttribution,
    Coverage,
    Tokens,
    Tools,
    Turns,
}

#[derive(Debug, Eq, PartialEq, Serialize)]
#[serde(tag = "status", rename_all = "kebab-case", rename_all_fields = "camelCase")]
pub enum Consistency {
    MatchesReport {
        checked_fields: Vec<Field>,
    },
    DiffersFromReport {
        checked_fields: Vec<Field>,
        differing_fields: Vec<Field>,
    },
    /// Nothing differs, and the tokens are not known on both sides.
    CannotCompare {
        checked_fields: Vec<Field>,
        reason: NotCompared,
    },
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum NotCompared {
    InsufficientComparableFacts,
}

impl Facts {
    /// Of a row of the report that the store has judged. `None` for any other value.
    pub fn of_row(row: &Value) -> Option<Self> {
        let row = Row::deserialize(row).ok()?;
        let tokens = Tokens::from(TokenCounts {
            input: row.tok_in.0,
            output: row.tok_out.0,
            cache_read: row.tok_cr.0,
            cache_write: row.tok_cw.0,
        });
        let model_segments = match (row.model_segments, row.models) {
            (Some(segments), _) => Some(in_order(segments)?),
            // The report knows that there were several, and not what each one did.
            (None, Some(models)) if models.len() > 1 => None,
            (None, _) => Some(vec![ModelFacts {
                model: row.model,
                tokens,
            }]),
        };
        Some(Self {
            calls: row.calls.0,
            duration_ms: row.duration_ms,
            model_segments,
            partial: row.partial.unwrap_or(false),
            tokens: (!row.usage_unavailable.unwrap_or(false)).then_some(tokens),
            tools: row.tools.0,
            turns: row.turns.0,
        })
    }

    pub(crate) fn of_history(projection: Value) -> Option<Self> {
        serde_json::from_value(projection).ok()
    }

    /// Compares what this report says with a history, where both of them can know it.
    pub fn compared_with(&self, history: &Self) -> Consistency {
        let tokens = self.tokens.zip(history.tokens);
        let segments = self.model_segments.as_ref().zip(history.model_segments.as_ref());
        let is_timed = self.duration_ms.is_some() || history.duration_ms.is_some();
        let has_the_same_gaps = self.partial == history.partial && self.tokens.is_some() == history.tokens.is_some();
        let checks = [
            (Field::Calls, tokens.map(|_| self.calls == history.calls)),
            (
                Field::Duration,
                is_timed.then(|| self.duration_ms == history.duration_ms),
            ),
            (Field::ModelAttribution, segments.map(|(report, local)| report == local)),
            (Field::Coverage, Some(has_the_same_gaps)),
            (Field::Tokens, tokens.map(|(report, local)| report == local)),
            (Field::Tools, tokens.map(|_| self.tools == history.tools)),
            (Field::Turns, Some(self.turns == history.turns)),
        ];
        let fields_where = |is_so: fn(Option<bool>) -> bool| -> Vec<Field> {
            let fields = checks.iter().filter(|(_, is_equal)| is_so(*is_equal));
            fields.map(|(field, _)| *field).collect()
        };
        let checked_fields = fields_where(|is_equal| is_equal.is_some());
        let differing_fields = fields_where(|is_equal| is_equal == Some(false));
        if !differing_fields.is_empty() {
            Consistency::DiffersFromReport {
                checked_fields,
                differing_fields,
            }
        } else if tokens.is_some() {
            Consistency::MatchesReport { checked_fields }
        } else {
            Consistency::CannotCompare {
                checked_fields,
                reason: NotCompared::InsufficientComparableFacts,
            }
        }
    }
}

/// What counts here of a row of the report.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Row {
    calls: Count,
    duration_ms: Option<f64>,
    model: String,
    model_segments: Option<Vec<ModelSegment>>,
    models: Option<Vec<String>>,
    partial: Option<bool>,
    tok_cr: Count,
    tok_cw: Count,
    tok_in: Count,
    tok_out: Count,
    tools: Count,
    turns: Count,
    usage_unavailable: Option<bool>,
}

fn in_order(mut segments: Vec<ModelSegment>) -> Option<Vec<ModelFacts>> {
    let order = TextOrder::new().ok()?;
    segments.sort_by(|left, right| order.compare(&left.model, &right.model));
    let facts = segments.into_iter().map(|segment| ModelFacts {
        tokens: segment.tokens().into(),
        model: segment.model,
    });
    Some(facts.collect())
}

impl From<TokenCounts> for Tokens {
    fn from(counts: TokenCounts) -> Self {
        Self {
            cache_read: counts.cache_read,
            cache_write: counts.cache_write,
            input: counts.input,
            output: counts.output,
            total: counts.total(),
        }
    }
}
