//! Which Sessions of a revision a list holds, and in which order.

use ai_usage_domain::instant::Instant;
use ai_usage_domain::served_row::SortField;
use ai_usage_domain::usage_row::SessionOrigin;
use rusqlite::types::Value as Binding;

/// An empty list of a filter leaves nothing out.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct SessionFilter {
    pub campaign_keys: Vec<String>,
    /// The names that `harness` shows, not the keys of the collectors.
    pub harnesses: Vec<String>,
    /// The hour of the week in which a Session was last active, in the time zone of the report.
    pub local_time: Option<LocalTimeCell>,
    pub machine_ids: Vec<String>,
    pub model_keys: Vec<String>,
    /// A Session of unknown origin is never left out.
    pub origins: Vec<SessionOrigin>,
    pub project_keys: Vec<String>,
    /// The providers as they are shown.
    pub providers: Vec<String>,
    /// A text in lower case, which is looked for as it is.
    pub text: String,
    pub from: Option<Instant>,
    pub to: Option<Instant>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct LocalTimeCell {
    /// From 0 to 23.
    pub hour: u8,
    /// From 0, which is Monday, to 6.
    pub weekday: u8,
}

/// Ties are broken by the next field, and by the identity of the rows after the last.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct SessionSort {
    pub field: SortField,
    pub is_descending: bool,
}

/// The condition of a `WHERE` on `session_rows`, and what its `?` stand for.
#[derive(Clone, Debug)]
pub(crate) struct Condition {
    pub(crate) sql: String,
    pub(crate) bindings: Vec<Binding>,
}

impl Condition {
    /// Whether every Session passes.
    pub(crate) fn is_open(&self) -> bool {
        self.bindings.is_empty()
    }
}

impl SessionFilter {
    pub(crate) fn condition(&self) -> Condition {
        let mut conditions = Conditions::default();
        if !self.text.is_empty() {
            conditions.add("instr(session_rows.search_text, ?) > 0", [text(&self.text)]);
        }
        conditions.add_any_of("session_rows.harness", &self.harnesses);
        conditions.add_any_of("session_rows.machine_id", &self.machine_ids);
        if let Some(LocalTimeCell { hour, weekday }) = self.local_time {
            conditions.add(
                "session_rows.local_time_weekday = ? AND session_rows.local_time_hour = ?",
                [Binding::Integer(weekday.into()), Binding::Integer(hour.into())],
            );
        }
        if !self.origins.is_empty() {
            conditions.add(
                &format!(
                    "(session_rows.origin IS NULL OR session_rows.origin IN ({}))",
                    placeholders(self.origins.len())
                ),
                self.origins.iter().map(|origin| text(origin_name(*origin))),
            );
        }
        conditions.add_any_of("session_rows.campaign_key", &self.campaign_keys);
        conditions.add_any_of("session_rows.provider_display", &self.providers);
        conditions.add_any_of("session_rows.project_key", &self.project_keys);
        if !self.model_keys.is_empty() {
            conditions.add(
                &format!(
                    "EXISTS (
                      SELECT 1 FROM session_model_filter_keys AS filtered_model_keys
                      WHERE filtered_model_keys.ordinal = session_rows.ordinal
                        AND filtered_model_keys.model_key IN ({})
                    )",
                    placeholders(self.model_keys.len())
                ),
                self.model_keys.iter().map(|key| text(key)),
            );
        }
        if let Some(from) = self.from {
            conditions.add(
                "session_rows.active_time IS NOT NULL AND session_rows.active_time >= ?",
                [Binding::Integer(from.ms())],
            );
        }
        if let Some(to) = self.to {
            conditions.add(
                "session_rows.active_time IS NOT NULL AND session_rows.active_time <= ?",
                [Binding::Integer(to.ms())],
            );
        }
        conditions.into_condition()
    }
}

#[derive(Default)]
struct Conditions {
    sql: Vec<String>,
    bindings: Vec<Binding>,
}

impl Conditions {
    fn add(&mut self, sql: &str, bindings: impl IntoIterator<Item = Binding>) {
        self.sql.push(sql.to_owned());
        self.bindings.extend(bindings);
    }

    fn add_any_of(&mut self, column: &str, values: &[String]) {
        if !values.is_empty() {
            self.add(
                &format!("{column} IN ({})", placeholders(values.len())),
                values.iter().map(|value| text(value)),
            );
        }
    }

    fn into_condition(self) -> Condition {
        Condition {
            sql: if self.sql.is_empty() {
                "1 = 1".to_owned()
            } else {
                self.sql.join(" AND ")
            },
            bindings: self.bindings,
        }
    }
}

/// The list of an `ORDER BY`. The names are those of `session_rows` and of the campaigns made from it.
pub(crate) fn order(sort: &[SessionSort], identity: &str, ordinal: &str) -> String {
    let mut columns: Vec<String> = sort
        .iter()
        .map(|SessionSort { field, is_descending }| {
            let direction = if *is_descending { "DESC" } else { "ASC" };
            format!("{} {direction}", column_of(*field))
        })
        .collect();
    columns.push(format!("{identity} ASC"));
    columns.push(format!("{ordinal} ASC"));
    columns.join(", ")
}

/// Texts are ranked when a revision is published, so that no read compares them.
const fn column_of(field: SortField) -> &'static str {
    match field {
        SortField::Actual => "sort_actual",
        SortField::Ambiguous => "sort_ambiguous",
        SortField::Cache => "sort_cache",
        SortField::Calls => "sort_calls",
        SortField::Cost => "sort_cost",
        SortField::Date => "sort_date",
        SortField::Duration => "sort_duration",
        SortField::Fresh => "sort_fresh",
        SortField::Harness => "sort_harness_rank",
        SortField::Lines => "sort_lines",
        SortField::Machine => "sort_machine_rank",
        SortField::Model => "sort_model_rank",
        SortField::Partial => "sort_partial",
        SortField::Project => "sort_project_rank",
        SortField::Provider => "sort_provider_rank",
        SortField::Quota => "sort_quota",
        SortField::RtkSaved => "sort_rtk_saved",
        SortField::Session => "sort_session_rank",
        SortField::Subagent => "sort_subagent",
        SortField::TokCw => "sort_tok_cw",
        SortField::TokIn => "sort_tok_in",
        SortField::TokOut => "sort_tok_out",
        SortField::Tools => "sort_tools",
        SortField::Total => "sort_total",
        SortField::Turns => "sort_turns",
    }
}

const fn origin_name(origin: SessionOrigin) -> &'static str {
    match origin {
        SessionOrigin::Human => "human",
        SessionOrigin::Subagent => "subagent",
        SessionOrigin::Classifier => "classifier",
    }
}

pub(crate) fn placeholders(count: usize) -> String {
    vec!["?"; count].join(", ")
}

pub(crate) fn text(text: &str) -> Binding {
    Binding::Text(text.to_owned())
}
