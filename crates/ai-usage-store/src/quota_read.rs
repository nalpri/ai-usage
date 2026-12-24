//! Quota readings, over a period or as they last were.
//!
//! A stored reading that no version can have written is left out and counted: one damaged row hides itself, not the
//! others.

use std::borrow::Cow;
use std::collections::HashMap;

use ai_usage_domain::json_input;
use ai_usage_domain::quota::observation::{QuotaConfidence, QuotaObservation};
use ai_usage_domain::quota::status::{QuotaHead, without_superseded_heads};
use jiff::tz::TimeZone;
use rusqlite::types::{ToSql, ValueRef};
use rusqlite::{Connection, Row, params_from_iter};
use serde_json::{Value, json};

use crate::quota_observation::parse;
use crate::{StoreError, StoreErrorReason, StoreFailure, StoreSnapshot};

const BETWEEN: &str = "queryProviderQuotaObservations";
const LATEST: &str = "queryLatestProviderQuotaObservations";
const LATEST_HERE: &str = "queryLatestLocalProviderQuotaObservations";

/// No read answers with more readings than this.
pub const MAX_OBSERVATIONS: usize = 10_000;
/// One stream is one account of a provider on a machine, as one source sees it.
const MAX_STREAMS: usize = 10_000;
const MAX_WINDOWS: usize = 256;

/// Which readings to read. An absent member stands for all of them.
#[derive(Clone, Copy, Debug, Default)]
pub struct QuotaFilter<'a> {
    pub machine_id: Option<&'a str>,
    pub provider_key: Option<&'a str>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct StoredObservation {
    pub first_observed_at: String,
    /// The last time the same reading was made. The text is the stored one, whatever it says.
    pub last_observed_at: String,
    pub observation: QuotaObservation,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct QuotaReadings {
    pub observations: Vec<StoredObservation>,
    /// Readings that were left out because they cannot be read.
    pub skipped: u64,
    /// The store holds more readings than were asked for.
    pub truncated: bool,
}

/// The readings that began in a period, oldest first, after the one that each stream was in when the period began.
///
/// Past `maximum`, the latest ones are kept, with the first of the period.
pub fn observations_between(
    snapshot: &StoreSnapshot,
    from: &str,
    to: &str,
    filter: QuotaFilter<'_>,
    maximum: usize,
) -> Result<QuotaReadings, StoreError> {
    snapshot.read(BETWEEN, |connection| {
        if !(1..=MAX_OBSERVATIONS).contains(&maximum) {
            return Err(StoreFailure::stated(
                StoreErrorReason::InvalidInput,
                format!("maximumObservations must be from 1 through {MAX_OBSERVATIONS}"),
            ));
        }
        require_stream_budget(connection)?;
        let mut rows = rows_in_period(connection, from, to, filter, maximum)?;
        // Both reads share one budget, and one row more tells that something was left out.
        rows.extend(rows_before(connection, from, filter, maximum + 1 - rows.len())?);
        let truncated = rows.len() > maximum;
        rows.truncate(maximum);
        rows.reverse();
        readings_of(connection, rows, truncated)
    })
}

/// The last reading of each account, the best source first and then the latest reading. Without those that
/// [`without_superseded_heads`] leaves out. `zone` is the one of this machine.
pub fn latest_observations(
    snapshot: &StoreSnapshot,
    filter: QuotaFilter<'_>,
    zone: &TimeZone,
) -> Result<QuotaReadings, StoreError> {
    snapshot.read(LATEST, |connection| latest_observations_in(connection, filter, zone))
}

/// The last reading of each account on this machine, which has this identity.
pub fn latest_observations_here(
    snapshot: &StoreSnapshot,
    machine_id: &str,
    zone: &TimeZone,
) -> Result<QuotaReadings, StoreError> {
    let filter = QuotaFilter {
        machine_id: Some(machine_id),
        provider_key: None,
    };
    snapshot.read(LATEST_HERE, |connection| {
        latest_observations_in(connection, filter, zone)
    })
}

/// As [`latest_observations`], for whoever is in a transaction already.
pub fn latest_observations_in(
    connection: &Connection,
    filter: QuotaFilter<'_>,
    zone: &TimeZone,
) -> Result<QuotaReadings, StoreFailure> {
    let rows = without_superseded_heads(latest_rows(connection, filter)?, zone, |row| QuotaHead {
        account_scope: row.account_scope.as_deref(),
        last_observed_at: &row.last_observed_at,
        machine_id: &row.machine_id,
        provider_key: &row.provider_key,
    });
    readings_of(connection, rows, false)
}

/// A stored reading, before its windows are read and the whole is checked.
struct ObservationRow {
    id: i64,
    account_scope: Option<String>,
    first_observed_at: String,
    last_observed_at: String,
    machine_id: String,
    provider_key: String,
    source_confidence: String,
    /// The members that [`parse`] reads, less the windows. `None` when the reset credits are no JSON.
    members: Option<Value>,
}

impl ObservationRow {
    fn of(row: &Row<'_>) -> Result<Self, rusqlite::Error> {
        // What is no text is blank here. The members keep it as it is, for the decoder to refuse this reading alone.
        let text = |column: &str| {
            row.get_ref(column)
                .map(|value| text_of(value).unwrap_or_default().into_owned())
        };
        Ok(Self {
            id: row.get("id")?,
            account_scope: text_of(row.get_ref("account_scope")?).map(Cow::into_owned),
            first_observed_at: text("first_observed_at")?,
            last_observed_at: text("last_observed_at")?,
            machine_id: text("machine_id")?,
            provider_key: text("provider_key")?,
            source_confidence: text("source_confidence")?,
            members: members_of(row)?,
        })
    }
}

fn members_of(row: &Row<'_>) -> Result<Option<Value>, rusqlite::Error> {
    let member = |column: &str| row.get_ref(column).map(json_of);
    let mut members = json!({
        "accountScope": member("account_scope")?,
        "machineId": member("machine_id")?,
        "machineLabel": member("machine_label")?,
        "observedAt": member("first_observed_at")?,
        "plan": member("plan")?,
        "providerGeneratedAt": member("provider_generated_at")?,
        "providerKey": member("provider_key")?,
        "providerLabel": member("provider_label")?,
        "source": {
            "confidence": member("source_confidence")?,
            "key": member("source_key")?,
            "mode": member("source_mode")?,
        },
        "state": member("state")?,
    });
    // Earlier stores of the same schema have no such column.
    if row.as_ref().column_index("reset_credits_json").is_err() {
        return Ok(Some(members));
    }
    let stored = row.get_ref("reset_credits_json")?;
    if stored == ValueRef::Null {
        return Ok(Some(members));
    }
    let Some(summary) = text_of(stored).and_then(|text| json_input::from_str::<Value>(&text).ok()) else {
        return Ok(None);
    };
    if let Some(members) = members.as_object_mut() {
        members.insert("resetCreditSummary".to_owned(), summary);
    }
    Ok(Some(members))
}

fn window_of(row: &Row<'_>) -> Result<Value, rusqlite::Error> {
    let member = |column: &str| row.get_ref(column).map(json_of);
    Ok(json!({
        "blocked": matches!(row.get_ref("blocked")?, ValueRef::Integer(1)),
        "group": member("semantic_group")?,
        "id": member("provider_window_id")?,
        "label": member("label")?,
        "limitSeconds": member("limit_seconds")?,
        "remainingPercent": member("remaining_percent")?,
        "resetsAt": member("reset_at")?,
        "scope": member("scope")?,
        "usedPercent": member("used_percent")?,
    }))
}

/// A stored value as the strict decoder judges it. No member of a reading is a list, which is what a value that JSON
/// cannot hold becomes: the decoder refuses it.
fn json_of(value: ValueRef<'_>) -> Value {
    match value {
        ValueRef::Null => Value::Null,
        ValueRef::Integer(number) => json!(number),
        ValueRef::Real(number) if number.is_finite() => json!(number),
        ValueRef::Text(text) => json!(String::from_utf8_lossy(text)),
        ValueRef::Real(_) | ValueRef::Blob(_) => json!([]),
    }
}

/// A text as the TypeScript application reads it, with U+FFFD in place of the bytes that are no character.
fn text_of(value: ValueRef<'_>) -> Option<Cow<'_, str>> {
    match value {
        ValueRef::Text(text) => Some(String::from_utf8_lossy(text)),
        ValueRef::Null | ValueRef::Integer(_) | ValueRef::Real(_) | ValueRef::Blob(_) => None,
    }
}

fn sql_count(count: usize) -> i64 {
    i64::try_from(count).unwrap_or(i64::MAX)
}

fn require_stream_budget(connection: &Connection) -> Result<(), StoreFailure> {
    let is_past_budget: bool = connection.query_row(
        "SELECT EXISTS (SELECT 1 FROM provider_quota_streams LIMIT 1 OFFSET ?)",
        [sql_count(MAX_STREAMS)],
        |row| row.get(0),
    )?;
    if is_past_budget {
        return Err(StoreFailure::stated(
            StoreErrorReason::StorageFailure,
            "Provider quota stream catalog exceeds its read budget",
        ));
    }
    Ok(())
}

impl<'a> QuotaFilter<'a> {
    /// `<prefix>provider_key = ? AND <prefix>machine_id = ?`, or fewer of them, and what they are compared with.
    fn conditions(self, prefix: &str) -> (Vec<String>, Vec<&'a str>) {
        [("provider_key", self.provider_key), ("machine_id", self.machine_id)]
            .into_iter()
            .filter_map(|(column, value)| Some((format!("{prefix}{column} = ?"), value?)))
            .unzip()
    }

    fn where_clause(self, prefix: &str) -> (String, Vec<&'a str>) {
        let (conditions, values) = self.conditions(prefix);
        if conditions.is_empty() {
            return (String::new(), values);
        }
        (format!("WHERE {}", conditions.join(" AND ")), values)
    }

    fn range_index(self) -> &'static str {
        match (self.provider_key, self.machine_id) {
            (Some(_), Some(_)) => "idx_provider_quota_range_provider_machine",
            (Some(_), None) => "idx_provider_quota_range_provider",
            (None, Some(_)) => "idx_provider_quota_range_machine",
            (None, None) => "idx_provider_quota_range_all",
        }
    }

    fn head_index(self) -> &'static str {
        match (self.provider_key, self.machine_id) {
            (Some(_), Some(_)) => "idx_provider_quota_heads_provider_machine",
            (Some(_), None) => "idx_provider_quota_heads_provider",
            (None, Some(_)) => "idx_provider_quota_heads_machine",
            (None, None) => "idx_provider_quota_heads_order",
        }
    }
}

/// The latest readings that began in the period, latest first, with one more than `maximum` when there are more. The last
/// one within `maximum` is then the first of the period, so that a sample of them still spans it.
fn rows_in_period(
    connection: &Connection,
    from: &str,
    to: &str,
    filter: QuotaFilter<'_>,
    maximum: usize,
) -> Result<Vec<ObservationRow>, StoreFailure> {
    let (conditions, values) = filter.conditions("");
    let conditions: String = conditions.iter().map(|condition| format!(" AND {condition}")).collect();
    let select = format!(
        "SELECT * FROM provider_quota_observations INDEXED BY {} \
         WHERE first_observed_at >= ? AND first_observed_at <= ?{conditions}",
        filter.range_index()
    );
    let limit = sql_count(maximum + 1);
    let mut parameters: Vec<&dyn ToSql> = vec![&from, &to];
    parameters.extend(values.iter().map(|value| value as &dyn ToSql));
    parameters.push(&limit);
    let mut rows = connection
        .prepare(&format!("{select} ORDER BY first_observed_at DESC, id DESC LIMIT ?"))?
        .query_map(parameters.as_slice(), ObservationRow::of)?
        .collect::<Result<Vec<_>, _>>()?;
    if rows.len() > maximum && maximum > 1 {
        parameters.pop();
        rows[maximum - 1] = connection.query_row(
            &format!("{select} ORDER BY first_observed_at ASC, id ASC LIMIT 1"),
            parameters.as_slice(),
            ObservationRow::of,
        )?;
    }
    Ok(rows)
}

/// The last reading of each stream before an instant, latest first.
fn rows_before(
    connection: &Connection,
    instant: &str,
    filter: QuotaFilter<'_>,
    limit: usize,
) -> Result<Vec<ObservationRow>, StoreFailure> {
    let limit = sql_count(limit);
    let (condition, values) = filter.where_clause("streams.");
    let mut parameters: Vec<&dyn ToSql> = values.iter().map(|value| value as &dyn ToSql).collect();
    parameters.push(&instant);
    parameters.push(&limit);
    let rows = connection
        .prepare(&format!(
            "WITH stream_keys AS MATERIALIZED (
               SELECT
                 streams.provider_key,
                 streams.machine_id,
                 COALESCE(streams.account_scope, '') AS account_scope_key,
                 streams.source_key
               FROM provider_quota_streams AS streams
               {condition}
               GROUP BY
                 streams.provider_key,
                 streams.machine_id,
                 COALESCE(streams.account_scope, ''),
                 streams.source_key
             )
             SELECT observations.*
             FROM stream_keys
             INNER JOIN provider_quota_observations AS observations
               ON observations.id = (
                 SELECT candidate.id
                 FROM provider_quota_observations AS candidate INDEXED BY idx_provider_quota_anchor_normalized
                 WHERE
                   candidate.provider_key = stream_keys.provider_key AND
                   candidate.machine_id = stream_keys.machine_id AND
                   COALESCE(candidate.account_scope, '') = stream_keys.account_scope_key AND
                   candidate.source_key = stream_keys.source_key AND
                   candidate.first_observed_at < ?
                 ORDER BY candidate.first_observed_at DESC, candidate.id DESC
                 LIMIT 1
               )
             ORDER BY observations.first_observed_at DESC, observations.id DESC
             LIMIT ?"
        ))?
        .query_map(parameters.as_slice(), ObservationRow::of)?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

/// The reading that each head names. The heads are a projection of the readings, so one that says anything else than its
/// reading does condemns them all.
fn latest_rows(connection: &Connection, filter: QuotaFilter<'_>) -> Result<Vec<ObservationRow>, StoreFailure> {
    let (condition, values) = filter.where_clause("heads.");
    let limit = sql_count(MAX_STREAMS + 1);
    let mut parameters: Vec<&dyn ToSql> = values.iter().map(|value| value as &dyn ToSql).collect();
    parameters.push(&limit);
    let mut statement = connection.prepare(&format!(
        "WITH selected AS MATERIALIZED (
           SELECT
             heads.provider_key,
             heads.machine_id,
             heads.account_scope_key,
             heads.observation_id,
             heads.confidence_rank,
             heads.first_observed_at
           FROM provider_quota_latest_heads AS heads INDEXED BY {}
           {condition}
           ORDER BY heads.confidence_rank, heads.first_observed_at DESC, heads.observation_id DESC
           LIMIT ?
         )
         SELECT
           observations.*,
           selected.provider_key AS selected_provider_key,
           selected.machine_id AS selected_machine_id,
           selected.account_scope_key AS selected_account_scope_key,
           selected.confidence_rank AS selected_confidence_rank,
           selected.first_observed_at AS selected_first_observed_at
         FROM selected
         LEFT JOIN provider_quota_observations AS observations ON observations.id = selected.observation_id
         ORDER BY selected.confidence_rank, selected.first_observed_at DESC, selected.observation_id DESC",
        filter.head_index()
    ))?;
    let mut found = statement.query(parameters.as_slice())?;
    let mut rows = Vec::new();
    while let Some(row) = found.next()? {
        if rows.len() == MAX_STREAMS {
            return Err(StoreFailure::stated(
                StoreErrorReason::StorageFailure,
                "Provider quota latest-head projection exceeds its read budget",
            ));
        }
        rows.push(
            head_row(row)?.ok_or_else(|| StoreFailure::corrupt("Provider quota latest-head projection is corrupt"))?,
        );
    }
    Ok(rows)
}

/// The reading of a head, or `None` when they do not say the same.
fn head_row(row: &Row<'_>) -> Result<Option<ObservationRow>, rusqlite::Error> {
    let has_account_key = matches!(row.get_ref("account_scope")?, ValueRef::Null | ValueRef::Text(_));
    if row.get_ref("id")? == ValueRef::Null || !has_account_key {
        return Ok(None);
    }
    let reading = ObservationRow::of(row)?;
    let is_selected = |stored: &str, column: &str| {
        let selected = row.get_ref(column).map(text_of);
        selected.map(|selected| selected.as_deref() == Some(stored))
    };
    let is_same = is_selected(&reading.provider_key, "selected_provider_key")?
        && is_selected(&reading.machine_id, "selected_machine_id")?
        && is_selected(
            reading.account_scope.as_deref().unwrap_or_default(),
            "selected_account_scope_key",
        )?
        && confidence_rank(&reading.source_confidence) == row.get::<_, i64>("selected_confidence_rank")?
        && is_selected(&reading.first_observed_at, "selected_first_observed_at")?;
    Ok(is_same.then_some(reading))
}

/// As the heads rank a source.
fn confidence_rank(confidence: &str) -> i64 {
    match QuotaConfidence::parse(confidence) {
        Some(QuotaConfidence::Authoritative) => 0,
        Some(QuotaConfidence::Derived) => 1,
        Some(QuotaConfidence::Historical) | None => 2,
    }
}

fn readings_of(
    connection: &Connection,
    rows: Vec<ObservationRow>,
    truncated: bool,
) -> Result<QuotaReadings, StoreFailure> {
    let mut windows = windows_of(connection, &rows)?;
    let mut readings = QuotaReadings {
        truncated,
        ..QuotaReadings::default()
    };
    for row in rows {
        let windows = windows.remove(&row.id).unwrap_or_default();
        match observation_of(row.members, windows) {
            Some(observation) => readings.observations.push(StoredObservation {
                first_observed_at: row.first_observed_at,
                last_observed_at: row.last_observed_at,
                observation,
            }),
            None => readings.skipped += 1,
        }
    }
    Ok(readings)
}

fn windows_of(connection: &Connection, rows: &[ObservationRow]) -> Result<HashMap<i64, Vec<Value>>, StoreFailure> {
    let mut windows: HashMap<i64, Vec<Value>> = HashMap::new();
    if rows.is_empty() {
        return Ok(windows);
    }
    let placeholders = vec!["?"; rows.len()].join(", ");
    let mut statement = connection.prepare(&format!(
        "SELECT * FROM provider_quota_windows WHERE observation_id IN ({placeholders}) \
         ORDER BY observation_id, provider_window_id"
    ))?;
    let mut found = statement.query(params_from_iter(rows.iter().map(|row| row.id)))?;
    let mut count = 0;
    while let Some(row) = found.next()? {
        count += 1;
        if count > rows.len() * MAX_WINDOWS {
            return Err(StoreFailure::corrupt(
                "Corrupt provider quota projection exceeds its window budget",
            ));
        }
        windows
            .entry(row.get("observation_id")?)
            .or_default()
            .push(window_of(row)?);
    }
    Ok(windows)
}

fn observation_of(members: Option<Value>, windows: Vec<Value>) -> Option<QuotaObservation> {
    let mut members = members?;
    members
        .as_object_mut()?
        .insert("windows".to_owned(), Value::Array(windows));
    parse(&members)
}
