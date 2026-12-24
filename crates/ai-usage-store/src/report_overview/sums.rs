//! The sums of an overview as SQLite makes them, for the pages that show no more than those.
//!
//! Days are those of the zone that [`ServedRevision::tell_time_in`] was given.

use ai_usage_domain::provenance::ApiPrice;
use rusqlite::Row;

use crate::StoreFailure;
use crate::served::{ServedRevision, number, optional_number, optional_text, text};
use crate::session_filter::{Condition, SessionFilter};
use crate::session_read::whole;
use crate::session_row::SessionRow;
use crate::text_order::TextOrder;

/// What a timeline is divided by.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum TimelineDimension {
    Campaign,
    Harness,
    Machine,
    Model,
    Origin,
    Project,
    Provider,
}

/// The sums of all the Sessions of a filter.
#[derive(Clone, Debug, PartialEq)]
pub struct SessionSums {
    pub sessions: u64,
    pub price: ApiPrice,
    /// Of the Sessions whose model has a price.
    pub priced_cost: f64,
    pub priced_sessions: u64,
    /// The Sessions with token counters of which some tokens have no price.
    pub measured_unpriced_sessions: u64,
    pub actual_cost: f64,
    pub quota_cost: f64,
    pub unknown_actual: u64,
    pub fresh: f64,
    pub cache_read: f64,
    pub cache_write: f64,
    pub tok_in: f64,
    pub tok_out: f64,
    pub rtk_saved: f64,
    pub rtk_input: f64,
    pub rtk_output: f64,
    pub rtk_sessions: u64,
    pub turns: f64,
    pub tools: f64,
    pub unmeasured_sessions: u64,
}

/// The Sessions of one harness or one model.
#[derive(Clone, Debug, PartialEq)]
pub struct GroupSums {
    pub key: String,
    pub sessions: u64,
    pub price: ApiPrice,
    pub fresh: f64,
    pub cache: f64,
    pub unmeasured_sessions: u64,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct GroupedSums {
    pub harnesses: Vec<GroupSums>,
    pub models: Vec<GroupSums>,
}

/// The Sessions of one day that have the same value of a dimension.
#[derive(Clone, Debug, PartialEq)]
pub struct TimelineSums {
    /// As `YYYY-MM-DD`.
    pub day: String,
    /// `None` for the Sessions without a value.
    pub key: Option<String>,
    pub label: Option<String>,
    pub has_label_conflict: bool,
    /// Why there is no value.
    pub cause: Option<String>,
    pub price: ApiPrice,
    pub sessions: u64,
    pub tokens: f64,
    /// Milliseconds since 1970.
    pub first_time: f64,
    pub last_time: f64,
    /// What the whole day has. A Session with several models is in as many sums, so these alone say it.
    pub day_total: Option<DaySums>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct DaySums {
    /// As `YYYY-MM-DD`.
    pub day: String,
    pub price: ApiPrice,
    pub sessions: u64,
}

/// A campaign that stands out, or a Session without one.
#[derive(Clone, Debug, PartialEq)]
pub struct NotableItem {
    pub campaign_key: Option<String>,
    pub root_ordinal: i64,
    pub cost: f64,
    pub is_cost_known: bool,
    pub duration_ms: Option<f64>,
    pub sessions: u64,
    pub unmeasured_sessions: u64,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct NotableItems {
    /// The five that cost the most, from the greatest cost.
    pub costliest: Vec<NotableItem>,
    pub longest: Option<NotableItem>,
}

/// Whether tokens of the row have no price. A row without tokens has nothing to price.
fn partial_price(table: &str) -> String {
    format!(
        "(CASE WHEN {table}cost_known = 0 AND {table}tok_cr + {table}tok_cw + {table}tok_in + {table}tok_out <> 0
          THEN 1 ELSE 0 END)"
    )
}

/// Whether the row has the shape of a Codex Session that counts as a part of the one it was forked from. Only the rows that
/// some root could count are looked into: their JSON takes time to read.
const ROOT_OWNED_FORK: &str = "(CASE
  WHEN usage_unavailable = 1 AND cost_known = 1 AND campaign_root = 0 AND campaign_key IS NOT NULL
  THEN (
    json_extract(source_row_json, '$.source.harnessKey') IS 'codex'
    AND json_type(source_row_json, '$.modelSegments') IS NULL
    AND json_extract(source_row_json, '$.source.parentSourceSessionId') IS NOT NULL
  )
  ELSE 0 END)";

/// The campaigns whose root has token counters and is one of the rows of `visible`.
const MEASURED_ROOTS: &str = "measured_roots AS (
  SELECT DISTINCT campaign_key FROM visible
  WHERE campaign_root = 1 AND usage_unavailable = 0 AND campaign_key IS NOT NULL
)";

/// The Sessions of `visible` without token counters whose usage no other of them holds.
const UNMEASURED: &str = "SUM(usage_unavailable) - SUM(CASE
  WHEN root_owned_fork = 1 AND campaign_key IN (SELECT campaign_key FROM measured_roots) THEN 1 ELSE 0 END)";

/// The tables that end with `covered_forks`: how many Sessions of each group of `source` count as a part of the root of
/// their campaign, which is one of the same group. They begin with the forks, which are few.
fn covered_forks(source: &str, keys: &[&str]) -> String {
    let columns = keys.join(", ");
    let of_fork = keys
        .iter()
        .map(|key| format!("fork.{key}"))
        .collect::<Vec<_>>()
        .join(", ");
    let is_same = keys
        .iter()
        .chain(&["campaign_key"])
        .map(|key| format!("measured.{key} = fork.{key}"))
        .collect::<Vec<_>>()
        .join(" AND ");
    format!(
        "forks AS MATERIALIZED (
          SELECT {columns}, campaign_key FROM {source} WHERE root_owned_fork = 1
        ),
        measured_roots AS MATERIALIZED (
          SELECT DISTINCT {columns}, campaign_key FROM {source}
          WHERE EXISTS (SELECT 1 FROM forks) AND campaign_root = 1 AND usage_unavailable = 0
            AND campaign_key IN (SELECT campaign_key FROM forks)
        ),
        covered_forks AS MATERIALIZED (
          SELECT {of_fork}, COUNT(*) AS covered_forks
          FROM forks AS fork
          INNER JOIN measured_roots AS measured ON {is_same}
          GROUP BY {of_fork}
        )"
    )
}

/// What the models of each Session cost together.
fn segment_coverage() -> String {
    format!(
        "segment_coverage AS (
          SELECT ordinal, MAX({}) AS partial_price_rows, SUM(unpriced_fresh_tokens) AS unpriced_fresh_tokens
          FROM session_model_segments
          GROUP BY ordinal
        )",
        partial_price("")
    )
}

/// The price of the columns `cost`, `partial_price_rows` and `unpriced_fresh_tokens`, whose names may begin with `prefix`.
fn price_of(row: &Row<'_>, prefix: &str) -> Result<ApiPrice, StoreFailure> {
    let is_known = number(row, format!("{prefix}partial_price_rows").as_str())? == 0.0;
    let tokens = whole(row, format!("{prefix}unpriced_fresh_tokens").as_str())?;
    let cost = number(row, format!("{prefix}cost").as_str())?;
    ApiPrice::new(is_known, tokens, cost).map_err(|error| StoreFailure::corrupt(error.to_string()))
}

/// `None` when no Session passes the filter.
pub fn session_sums(
    revision: &ServedRevision<'_>,
    filter: &SessionFilter,
) -> Result<Option<SessionSums>, StoreFailure> {
    let Condition { sql, bindings } = filter.condition();
    let partial_price = partial_price("");
    let sql = format!(
        "WITH visible AS (
          SELECT
            ordinal, cost_approx, cost_known, cost_actual, cost_quota, fresh_tokens, tok_cr, tok_cw, tok_in, tok_out,
            rtk_saved_tokens, rtk_input_tokens, rtk_output_tokens, turns, tools, usage_unavailable, campaign_key,
            campaign_root, {ROOT_OWNED_FORK} AS root_owned_fork
          FROM session_rows
          WHERE {sql}
        ),
        {MEASURED_ROOTS},
        price_coverage AS (
          SELECT COALESCE(SUM(segments.unpriced_fresh_tokens), 0) AS unpriced_fresh_tokens
          FROM session_model_segments AS segments
          INNER JOIN visible USING (ordinal)
        )
        SELECT
          COUNT(*) AS sessions,
          SUM(cost_approx) AS cost,
          SUM(CASE WHEN cost_known = 1 THEN cost_approx ELSE 0 END) AS priced_cost,
          SUM({partial_price}) AS partial_price_rows,
          SUM(cost_known) AS priced_sessions,
          SUM(CASE WHEN usage_unavailable = 0 THEN {partial_price} ELSE 0 END) AS measured_unpriced_sessions,
          SUM(COALESCE(cost_actual, 0)) AS actual_cost,
          SUM(COALESCE(cost_quota, 0)) AS quota_cost,
          SUM(CASE WHEN cost_actual IS NULL THEN 1 ELSE 0 END) AS unknown_actual,
          SUM(fresh_tokens) AS fresh,
          SUM(tok_cr) AS cache_read,
          SUM(tok_cw) AS cache_write,
          SUM(tok_in) AS tok_in,
          SUM(tok_out) AS tok_out,
          SUM(rtk_saved_tokens) AS rtk_saved,
          SUM(rtk_input_tokens) AS rtk_input,
          SUM(rtk_output_tokens) AS rtk_output,
          SUM(CASE WHEN rtk_saved_tokens <> 0 THEN 1 ELSE 0 END) AS rtk_sessions,
          SUM(turns) AS turns,
          SUM(tools) AS tools,
          {UNMEASURED} AS unmeasured_sessions,
          price_coverage.unpriced_fresh_tokens AS unpriced_fresh_tokens
        FROM visible
        CROSS JOIN price_coverage"
    );
    let sums = revision.query(&sql, bindings, |row| {
        let sessions = whole(row, "sessions")?;
        if sessions == 0 {
            return Ok(None);
        }
        Ok(Some(SessionSums {
            sessions,
            price: price_of(row, "")?,
            priced_cost: number(row, "priced_cost")?,
            priced_sessions: whole(row, "priced_sessions")?,
            measured_unpriced_sessions: whole(row, "measured_unpriced_sessions")?,
            actual_cost: number(row, "actual_cost")?,
            quota_cost: number(row, "quota_cost")?,
            unknown_actual: whole(row, "unknown_actual")?,
            fresh: number(row, "fresh")?,
            cache_read: number(row, "cache_read")?,
            cache_write: number(row, "cache_write")?,
            tok_in: number(row, "tok_in")?,
            tok_out: number(row, "tok_out")?,
            rtk_saved: number(row, "rtk_saved")?,
            rtk_input: number(row, "rtk_input")?,
            rtk_output: number(row, "rtk_output")?,
            rtk_sessions: whole(row, "rtk_sessions")?,
            turns: number(row, "turns")?,
            tools: number(row, "tools")?,
            unmeasured_sessions: whole(row, "unmeasured_sessions")?,
        }))
    })?;
    Ok(sums.into_iter().next().flatten())
}

pub fn grouped_sums(revision: &ServedRevision<'_>, filter: &SessionFilter) -> Result<GroupedSums, StoreFailure> {
    let Condition { sql, bindings } = filter.condition();
    let sql = format!(
        "WITH visible AS (
          SELECT
            ordinal, harness, cost_approx, cost_known, fresh_tokens, unpriced_fresh_tokens, tok_cr, tok_cw, tok_in,
            tok_out, usage_unavailable, campaign_key, campaign_root, {ROOT_OWNED_FORK} AS root_owned_fork
          FROM session_rows
          WHERE {sql}
        ),
        executive_dimensions AS (
          SELECT
            'harness' AS kind, harness AS key, cost_approx, {} AS partial_price, fresh_tokens AS fresh,
            unpriced_fresh_tokens, tok_cr AS cache, usage_unavailable, campaign_key, campaign_root, root_owned_fork
          FROM visible
          UNION ALL
          SELECT
            'model' AS kind, segments.model_key AS key, segments.cost_approx, {} AS partial_price,
            segments.tok_cw + segments.tok_in + segments.tok_out AS fresh, segments.unpriced_fresh_tokens,
            segments.tok_cr AS cache, visible.usage_unavailable, visible.campaign_key, visible.campaign_root,
            visible.root_owned_fork
          FROM visible
          INNER JOIN session_model_segments AS segments USING (ordinal)
        ),
        {}
        SELECT
          kind,
          key,
          COUNT(*) AS sessions,
          SUM(cost_approx) AS cost,
          SUM(partial_price) AS partial_price_rows,
          SUM(unpriced_fresh_tokens) AS unpriced_fresh_tokens,
          SUM(fresh) AS fresh,
          SUM(cache) AS cache,
          SUM(usage_unavailable) - COALESCE(MAX(covered.covered_forks), 0) AS unmeasured_sessions
        FROM executive_dimensions
        LEFT JOIN covered_forks AS covered USING (kind, key)
        GROUP BY kind, key
        ORDER BY kind, cost DESC, key ASC",
        partial_price(""),
        partial_price("segments."),
        covered_forks("executive_dimensions", &["kind", "key"]),
    );
    let mut groups = GroupedSums::default();
    revision.query(&sql, bindings, |row| {
        let group = GroupSums {
            key: text(row, "key")?.into_owned(),
            sessions: whole(row, "sessions")?,
            price: price_of(row, "")?,
            fresh: number(row, "fresh")?,
            cache: number(row, "cache")?,
            unmeasured_sessions: whole(row, "unmeasured_sessions")?,
        };
        if text(row, "kind")? == "harness" {
            groups.harnesses.push(group);
        } else {
            groups.models.push(group);
        }
        Ok(())
    })?;
    Ok(groups)
}

/// The sums of each day by a dimension, in the order in which their first Sessions come. Sessions without a date are left
/// out.
pub fn timeline_sums(
    revision: &ServedRevision<'_>,
    filter: &SessionFilter,
    dimension: TimelineDimension,
) -> Result<Vec<TimelineSums>, StoreFailure> {
    let Condition { sql, bindings } = filter.condition();
    let sql = match columns_of(dimension) {
        Some(columns) => by_column(&columns, &sql),
        None => by_model(&sql),
    };
    let is_by_model = dimension == TimelineDimension::Model;
    revision.query(&sql, bindings, |row| {
        let owned = |column: &str| Ok::<_, StoreFailure>(optional_text(row, column)?.map(String::from));
        let day = text(row, "day_key")?.into_owned();
        let day_total = if is_by_model {
            Some(DaySums {
                day: day.clone(),
                price: price_of(row, "day_")?,
                sessions: whole(row, "day_sessions")?,
            })
        } else {
            None
        };
        Ok(TimelineSums {
            day,
            key: owned("key")?,
            label: owned("label")?,
            has_label_conflict: number(row, "label_count")? > 1.0,
            cause: owned("cause")?,
            price: price_of(row, "")?,
            sessions: whole(row, "sessions")?,
            tokens: number(row, "tokens")?,
            first_time: number(row, "first_time")?,
            last_time: number(row, "last_time")?,
            day_total,
        })
    })
}

struct Columns {
    key: &'static str,
    label: &'static str,
    cause: &'static str,
}

/// Where the value of a dimension is, unless the models of each Session have it.
const fn columns_of(dimension: TimelineDimension) -> Option<Columns> {
    let (key, label) = match dimension {
        TimelineDimension::Campaign => (
            "CASE WHEN session_rows.campaign_key IS NULL THEN 'session:' || session_rows.row_id
              ELSE 'campaign:' || session_rows.campaign_key END",
            "session_rows.campaign_label",
        ),
        TimelineDimension::Harness => ("session_rows.harness", "session_rows.harness"),
        TimelineDimension::Machine => (
            "session_rows.machine_id",
            "CASE WHEN session_rows.machine_label = '' THEN 'Unknown machine' ELSE session_rows.machine_label END",
        ),
        TimelineDimension::Model => return None,
        TimelineDimension::Origin => ("session_rows.origin", "session_rows.origin"),
        TimelineDimension::Project => ("session_rows.project_key", "session_rows.project_label"),
        TimelineDimension::Provider => ("session_rows.provider_display", "session_rows.provider_display"),
    };
    let cause = match dimension {
        TimelineDimension::Origin => "session_rows.origin_provenance",
        TimelineDimension::Campaign
        | TimelineDimension::Harness
        | TimelineDimension::Machine
        | TimelineDimension::Model
        | TimelineDimension::Project
        | TimelineDimension::Provider => "NULL",
    };
    Some(Columns { key, label, cause })
}

fn by_column(Columns { key, label, cause }: &Columns, condition: &str) -> String {
    format!(
        "WITH {},
        visible AS (
          SELECT
            session_rows.ordinal,
            session_rows.active_time,
            {key} AS timeline_key,
            {label} AS timeline_label,
            {cause} AS origin_cause,
            session_rows.cost_approx,
            session_rows.tok_cr + session_rows.tok_cw + session_rows.tok_in + session_rows.tok_out AS tokens,
            segment_coverage.partial_price_rows,
            segment_coverage.unpriced_fresh_tokens
          FROM session_rows
          INNER JOIN segment_coverage USING (ordinal)
          WHERE {condition} AND active_time IS NOT NULL
        )
        SELECT
          local_day(active_time) AS day_key,
          timeline_key AS key,
          MIN(timeline_label) AS label,
          COUNT(DISTINCT timeline_label) AS label_count,
          MIN(origin_cause) AS cause,
          SUM(cost_approx) AS cost,
          MAX(partial_price_rows) AS partial_price_rows,
          SUM(unpriced_fresh_tokens) AS unpriced_fresh_tokens,
          COUNT(*) AS sessions,
          SUM(tokens) AS tokens,
          MIN(active_time) AS first_time,
          MAX(active_time) AS last_time,
          MIN(ordinal) AS first_ordinal
        FROM visible
        GROUP BY day_key, timeline_key, origin_cause
        ORDER BY first_ordinal",
        segment_coverage()
    )
}

/// A Session counts once, for its main model, or for its first one when the main one did nothing.
fn by_model(condition: &str) -> String {
    format!(
        "WITH {},
        visible AS (
          SELECT
            session_rows.ordinal,
            active_time,
            cost_approx,
            cost_known,
            model_key AS primary_model_key,
            segment_coverage.partial_price_rows,
            segment_coverage.unpriced_fresh_tokens
          FROM session_rows
          INNER JOIN segment_coverage USING (ordinal)
          WHERE {condition} AND active_time IS NOT NULL
        ),
        timeline AS (
          SELECT
            local_day(visible.active_time) AS day_key,
            segments.model_key AS key,
            segments.model_key AS label,
            1 AS label_count,
            NULL AS cause,
            SUM(segments.cost_approx) AS cost,
            MAX({}) AS partial_price_rows,
            SUM(segments.unpriced_fresh_tokens) AS unpriced_fresh_tokens,
            SUM(segments.tok_cr + segments.tok_cw + segments.tok_in + segments.tok_out) AS tokens,
            SUM(
              CASE
                WHEN segments.model_key = visible.primary_model_key THEN 1
                WHEN segments.segment_position = 0 AND NOT EXISTS (
                  SELECT 1
                  FROM session_model_segments AS primary_segment
                  WHERE primary_segment.ordinal = visible.ordinal
                    AND primary_segment.model_key = visible.primary_model_key
                ) THEN 1
                ELSE 0
              END
            ) AS sessions,
            MIN(visible.active_time) AS first_time,
            MAX(visible.active_time) AS last_time,
            MIN(visible.ordinal) AS first_ordinal
          FROM visible
          INNER JOIN session_model_segments AS segments USING (ordinal)
          GROUP BY day_key, segments.model_key
        ),
        days AS (
          SELECT
            local_day(active_time) AS day_key,
            SUM(cost_approx) AS day_cost,
            MAX(partial_price_rows) AS day_partial_price_rows,
            SUM(unpriced_fresh_tokens) AS day_unpriced_fresh_tokens,
            COUNT(*) AS day_sessions
          FROM visible
          GROUP BY day_key
        )
        SELECT
          timeline.*,
          days.day_cost,
          days.day_partial_price_rows,
          days.day_sessions,
          days.day_unpriced_fresh_tokens
        FROM timeline
        INNER JOIN days USING (day_key)
        ORDER BY timeline.first_ordinal",
        segment_coverage(),
        partial_price("segments.")
    )
}

/// The sums of each day, in the order in which their first Sessions come.
pub fn day_sums(revision: &ServedRevision<'_>, filter: &SessionFilter) -> Result<Vec<DaySums>, StoreFailure> {
    let Condition { sql, bindings } = filter.condition();
    let sql = format!(
        "WITH {},
        visible AS (
          SELECT
            session_rows.ordinal,
            session_rows.active_time,
            session_rows.cost_approx,
            segment_coverage.partial_price_rows,
            segment_coverage.unpriced_fresh_tokens
          FROM session_rows
          INNER JOIN segment_coverage USING (ordinal)
          WHERE {sql} AND active_time IS NOT NULL
        )
        SELECT
          local_day(active_time) AS day_key,
          SUM(cost_approx) AS cost,
          MAX(partial_price_rows) AS partial_price_rows,
          SUM(unpriced_fresh_tokens) AS unpriced_fresh_tokens,
          COUNT(*) AS sessions,
          MIN(ordinal) AS first_ordinal
        FROM visible
        GROUP BY day_key
        ORDER BY first_ordinal",
        segment_coverage()
    );
    revision.query(&sql, bindings, |row| {
        Ok(DaySums {
            day: text(row, "day_key")?.into_owned(),
            price: price_of(row, "")?,
            sessions: whole(row, "sessions")?,
        })
    })
}

/// How many Sessions of each day have no token counters, by the day. The root that holds the usage of another Session does
/// so only on its own day. A day without any may be left out.
pub fn unmeasured_by_day(
    revision: &ServedRevision<'_>,
    filter: &SessionFilter,
) -> Result<Vec<(String, u64)>, StoreFailure> {
    let Condition { sql, bindings } = filter.condition();
    let sql = format!(
        "WITH dated AS MATERIALIZED (
          SELECT
            local_day(active_time) AS day_key, campaign_key, campaign_root, usage_unavailable,
            {ROOT_OWNED_FORK} AS root_owned_fork
          FROM session_rows
          WHERE {sql} AND active_time IS NOT NULL AND (usage_unavailable = 1 OR campaign_root = 1)
        ),
        {}
        SELECT day_key, SUM(usage_unavailable) - COALESCE(MAX(covered.covered_forks), 0) AS unmeasured_sessions
        FROM dated
        LEFT JOIN covered_forks AS covered USING (day_key)
        GROUP BY day_key",
        covered_forks("dated", &["day_key"])
    );
    revision.query(&sql, bindings, |row| {
        Ok((text(row, 0)?.into_owned(), whole(row, "unmeasured_sessions")?))
    })
}

/// The campaigns that cost the most and the one that lasted the longest, with the sums of their Sessions that pass the
/// filter and of their automated reviews.
pub fn notable_items(revision: &ServedRevision<'_>, filter: &SessionFilter) -> Result<NotableItems, StoreFailure> {
    const COLUMNS: &str = "campaign_key, root_ordinal, cost_approx, cost_known, duration_ms, session_count, \
        unmeasured_sessions, kind_order, item_ordinal";
    let Condition { sql, bindings } = filter.condition();
    let sql = format!(
        "WITH visible AS (
          SELECT
            ordinal, campaign_key, cost_known, cost_approx, duration_ms, tok_cr, tok_cw, tok_in, tok_out,
            usage_unavailable, campaign_root, {ROOT_OWNED_FORK} AS root_owned_fork
          FROM session_rows
          WHERE {sql}
        ),
        {MEASURED_ROOTS},
        visible_campaign_counts AS (
          SELECT campaign_key, COUNT(*) AS session_count, {UNMEASURED} AS unmeasured_sessions
          FROM visible
          WHERE campaign_key IS NOT NULL
          GROUP BY campaign_key
        ),
        campaign_rollup AS (
          SELECT ordinal, campaign_key, cost_known, cost_approx, duration_ms, tok_cr, tok_cw, tok_in, tok_out
          FROM visible
          UNION ALL
          SELECT ordinal, campaign_key, cost_known, cost_approx, duration_ms, tok_cr, tok_cw, tok_in, tok_out
          FROM session_rows AS classifier
          WHERE classifier.origin = 'classifier'
            AND classifier.ordinal NOT IN (SELECT ordinal FROM visible)
            AND classifier.campaign_key IN (SELECT campaign_key FROM visible WHERE campaign_key IS NOT NULL)
        ),
        items AS (
          SELECT
            rollup.campaign_key AS campaign_key,
            MIN(root.ordinal) AS root_ordinal,
            SUM(rollup.cost_approx) AS cost_approx,
            1 - MAX({}) AS cost_known,
            MAX(root.duration_ms) AS duration_ms,
            MAX(visible_count.session_count) AS session_count,
            MAX(visible_count.unmeasured_sessions) AS unmeasured_sessions,
            0 AS kind_order,
            MIN(rollup.ordinal) AS item_ordinal
          FROM campaign_rollup AS rollup
          INNER JOIN session_rows AS root
            ON root.campaign_key = rollup.campaign_key AND root.campaign_root = 1
          INNER JOIN visible_campaign_counts AS visible_count
            ON visible_count.campaign_key = rollup.campaign_key
          WHERE rollup.campaign_key IS NOT NULL
          GROUP BY rollup.campaign_key
          UNION ALL
          SELECT
            NULL AS campaign_key,
            ordinal AS root_ordinal,
            cost_approx,
            cost_known,
            duration_ms,
            1 AS session_count,
            usage_unavailable AS unmeasured_sessions,
            1 AS kind_order,
            ordinal AS item_ordinal
          FROM visible
          WHERE campaign_key IS NULL
        ),
        costliest AS (
          SELECT * FROM items
          WHERE cost_approx > 0
          ORDER BY cost_approx DESC, kind_order ASC, item_ordinal ASC
          LIMIT 5
        ),
        longest AS (
          SELECT * FROM items
          WHERE duration_ms > 0
          ORDER BY duration_ms DESC, kind_order ASC, item_ordinal ASC
          LIMIT 1
        )
        SELECT {COLUMNS}, 0 AS role_order FROM costliest
        UNION ALL
        SELECT {COLUMNS}, 1 AS role_order FROM longest
        ORDER BY role_order ASC, cost_approx DESC, kind_order ASC, item_ordinal ASC",
        partial_price("rollup.")
    );
    let mut items = NotableItems::default();
    revision.query(&sql, bindings, |row| {
        let item = NotableItem {
            campaign_key: optional_text(row, "campaign_key")?.map(String::from),
            root_ordinal: row.get("root_ordinal")?,
            cost: number(row, "cost_approx")?,
            is_cost_known: number(row, "cost_known")? == 1.0,
            duration_ms: optional_number(row, "duration_ms")?,
            sessions: whole(row, "session_count")?,
            unmeasured_sessions: whole(row, "unmeasured_sessions")?,
        };
        if number(row, "role_order")? == 0.0 {
            items.costliest.push(item);
        } else {
            items.longest = Some(item);
        }
        Ok(())
    })?;
    Ok(items)
}

/// The row of one Session, by its place in the report.
pub fn row_at(revision: &ServedRevision<'_>, ordinal: i64, order: &TextOrder) -> Result<SessionRow, StoreFailure> {
    let rows = revision.query(
        "SELECT row_json FROM session_rows WHERE ordinal = ?",
        vec![ordinal.into()],
        |row| SessionRow::parse(&text(row, 0)?, order),
    )?;
    rows.into_iter()
        .next()
        .ok_or_else(|| StoreFailure::corrupt("Report revision omitted the row of a Session"))
}
