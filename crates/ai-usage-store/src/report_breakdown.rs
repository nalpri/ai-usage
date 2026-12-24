//! What the breakdown of a report is made from: the sums of each harness, provider, model and project, and the tokens
//! between projects and models. The Rust counterpart of the breakdown reads of
//! `packages/usage-store/src/focused-report-query-sqlite.ts`.
//!
//! The statements keep the shape of that application, so that SQLite adds the costs in the same order and the sums are the
//! same to the last digit.

pub mod selection;

use ai_usage_domain::provenance::ApiPrice;

use crate::StoreFailure;
use crate::coverage::{ROOT_OWNED_FORK, covered_forks, partial_price, price_of};
use crate::served::{ServedRevision, number, optional_number, text};
use crate::session_filter::{Condition, SessionFilter};
use crate::session_read::whole;

/// The Sessions of one harness, provider or model. Tokens are summed as doubles.
#[derive(Clone, Debug, PartialEq)]
pub struct GroupFigures {
    pub key: String,
    /// The harness and the provider of its first Session.
    pub harness: String,
    pub provider: String,
    pub sessions: u64,
    /// Its known cost is the one of all these Sessions.
    pub price: ApiPrice,
    pub priced_sessions: u64,
    pub unpriced_sessions: u64,
    /// As the rows say, whether or not some have no price.
    pub unpriced_fresh_tokens: u64,
    /// Of the Sessions whose model has a price, like the median.
    pub priced_cost: f64,
    pub median_cost: Option<f64>,
    /// Of all the groups of the list.
    pub list_cost: f64,
    pub fresh: f64,
    pub tok_in: f64,
    pub cache: f64,
    pub lines_added: f64,
    pub lines_deleted: f64,
    pub turns: f64,
    pub tools: f64,
    pub ambiguous_sessions: u64,
    /// Every Session without token counters.
    pub usage_unavailable: u64,
    /// Those of them whose usage no other Session of the group holds.
    pub unmeasured_sessions: u64,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct GroupLists {
    pub harnesses: Vec<GroupFigures>,
    /// The providers of each harness.
    pub harness_providers: Vec<GroupFigures>,
    /// A Session with several models is in the group of each, with what it used of it.
    pub models: Vec<GroupFigures>,
    pub providers: Vec<GroupFigures>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct ProjectFigures {
    pub key: String,
    pub label: String,
    pub sessions: u64,
    pub price: ApiPrice,
    pub priced_sessions: u64,
    pub fresh: f64,
    pub cache: f64,
    pub turns: f64,
    pub tools: f64,
    /// Of the Sessions whose lines were counted.
    pub lines_added: f64,
    pub lines_deleted: f64,
    pub counted_line_sessions: u64,
    pub unmeasured_sessions: u64,
}

/// The tokens that the Sessions of one project spent on one model.
#[derive(Clone, Debug, PartialEq)]
pub struct FlowPart {
    pub project_key: String,
    pub project_label: String,
    pub model: String,
    pub input: u64,
    pub cache_read: u64,
    pub cache_write: u64,
    pub output: u64,
}

#[derive(Clone, Debug, PartialEq)]
pub struct FlowParts {
    pub sessions: u64,
    /// The Sessions that are not known whole.
    pub partial_sessions: u64,
    /// By the project, then by the model.
    pub parts: Vec<FlowPart>,
}

/// Each list goes from the greatest cost to the smallest.
pub fn group_lists(revision: &ServedRevision<'_>, filter: &SessionFilter) -> Result<GroupLists, StoreFailure> {
    let Condition { sql, bindings } = filter.condition();
    let of_sessions = |kind: &str, key: &str, provider: &str| {
        format!(
            "SELECT
              '{kind}' AS kind, {key} AS key, ordinal, harness, {provider} AS provider, cost_known, cost_approx,
              {} AS partial_price, usage_unavailable, sort_ambiguous, fresh_tokens, unpriced_fresh_tokens, tok_in,
              tok_cr, lines_added, lines_deleted, turns, tools, campaign_key, campaign_root, root_owned_fork
            FROM visible",
            partial_price("")
        )
    };
    let sql = format!(
        "WITH visible AS (
          SELECT
            ordinal, harness, provider, provider_display, harness_provider_key, cost_known, cost_approx,
            usage_unavailable, sort_ambiguous, fresh_tokens, unpriced_fresh_tokens, tok_in, tok_cr, tok_cw, tok_out,
            lines_added, lines_deleted, turns, tools, campaign_key, campaign_root,
            {ROOT_OWNED_FORK} AS root_owned_fork
          FROM session_rows
          WHERE {sql}
        ),
        dimensions AS (
          {}
          UNION ALL
          {}
          UNION ALL
          {}
          UNION ALL
          SELECT
            'model' AS kind, segments.model_key AS key, visible.ordinal, visible.harness, visible.provider,
            segments.cost_known, segments.cost_approx, {} AS partial_price, visible.usage_unavailable,
            visible.sort_ambiguous, segments.tok_in + segments.tok_out + segments.tok_cw AS fresh_tokens,
            segments.unpriced_fresh_tokens, segments.tok_in, segments.tok_cr, 0 AS lines_added, 0 AS lines_deleted,
            0 AS turns, 0 AS tools, visible.campaign_key, visible.campaign_root, visible.root_owned_fork
          FROM visible
          INNER JOIN session_model_segments AS segments USING (ordinal)
        ),
        {},
        grouped AS (
          SELECT
            kind,
            key,
            MIN(ordinal) AS first_ordinal,
            COUNT(*) AS sessions,
            SUM(cost_known) AS priced_sessions,
            COUNT(*) - SUM(cost_known) AS unpriced_sessions,
            SUM(partial_price) AS partial_price_rows,
            SUM(unpriced_fresh_tokens) AS unpriced_fresh_tokens,
            SUM(usage_unavailable) AS usage_unavailable,
            SUM(sort_ambiguous) AS ambiguous_sessions,
            SUM(fresh_tokens) AS fresh,
            SUM(tok_in) AS tok_in,
            SUM(tok_cr) AS cache,
            SUM(cost_approx) AS cost,
            SUM(CASE WHEN cost_known = 1 THEN cost_approx ELSE 0 END) AS priced_cost,
            SUM(COALESCE(lines_added, 0)) AS lines_added,
            SUM(COALESCE(lines_deleted, 0)) AS lines_deleted,
            SUM(turns) AS turns,
            SUM(tools) AS tools
          FROM dimensions
          GROUP BY kind, key
        ),
        priced AS (
          SELECT
            kind,
            key,
            cost_approx,
            ROW_NUMBER() OVER (PARTITION BY kind, key ORDER BY cost_approx, ordinal) AS cost_rank,
            COUNT(*) OVER (PARTITION BY kind, key) AS priced_count
          FROM dimensions
          WHERE cost_known = 1
        ),
        medians AS (
          SELECT kind, key, AVG(cost_approx) AS median_cost
          FROM priced
          WHERE cost_rank IN ((priced_count + 1) / 2, (priced_count + 2) / 2)
          GROUP BY kind, key
        ),
        first_rows AS (
          SELECT dimensions.kind, dimensions.key, dimensions.harness, dimensions.provider
          FROM dimensions
          INNER JOIN grouped
            ON grouped.kind = dimensions.kind
            AND grouped.key = dimensions.key
            AND grouped.first_ordinal = dimensions.ordinal
        )
        SELECT
          grouped.*,
          first_rows.harness,
          first_rows.provider,
          medians.median_cost,
          grouped.usage_unavailable - COALESCE(covered.covered_forks, 0) AS unmeasured_sessions,
          SUM(grouped.cost) OVER (PARTITION BY grouped.kind) AS list_cost
        FROM grouped
        INNER JOIN first_rows USING (kind, key)
        LEFT JOIN medians USING (kind, key)
        LEFT JOIN covered_forks AS covered USING (kind, key)
        ORDER BY grouped.kind, grouped.cost DESC, grouped.key ASC",
        of_sessions("harness", "harness", "provider"),
        of_sessions("provider", "provider_display", "provider"),
        of_sessions("harness-provider", "harness_provider_key", "provider_display"),
        partial_price("segments."),
        covered_forks("dimensions", &["kind", "key"]),
    );
    let mut lists = GroupLists::default();
    revision.query(&sql, bindings, |row| {
        let group = GroupFigures {
            key: text(row, "key")?.into_owned(),
            harness: text(row, "harness")?.into_owned(),
            provider: text(row, "provider")?.into_owned(),
            sessions: whole(row, "sessions")?,
            price: price_of(row, "")?,
            priced_sessions: whole(row, "priced_sessions")?,
            unpriced_sessions: whole(row, "unpriced_sessions")?,
            unpriced_fresh_tokens: whole(row, "unpriced_fresh_tokens")?,
            priced_cost: number(row, "priced_cost")?,
            median_cost: optional_number(row, "median_cost")?,
            list_cost: number(row, "list_cost")?,
            fresh: number(row, "fresh")?,
            tok_in: number(row, "tok_in")?,
            cache: number(row, "cache")?,
            lines_added: number(row, "lines_added")?,
            lines_deleted: number(row, "lines_deleted")?,
            turns: number(row, "turns")?,
            tools: number(row, "tools")?,
            ambiguous_sessions: whole(row, "ambiguous_sessions")?,
            usage_unavailable: whole(row, "usage_unavailable")?,
            unmeasured_sessions: whole(row, "unmeasured_sessions")?,
        };
        let list = match text(row, "kind")?.as_ref() {
            "harness" => &mut lists.harnesses,
            "harness-provider" => &mut lists.harness_providers,
            "model" => &mut lists.models,
            _ => &mut lists.providers,
        };
        list.push(group);
        Ok(())
    })?;
    Ok(lists)
}

/// From the greatest cost to the smallest, then from the most fresh tokens to the fewest.
pub fn project_figures(
    revision: &ServedRevision<'_>,
    filter: &SessionFilter,
) -> Result<Vec<ProjectFigures>, StoreFailure> {
    let Condition { sql, bindings } = filter.condition();
    let sql = format!(
        "WITH visible AS MATERIALIZED (
          SELECT
            project_key AS key, project_label, ordinal, fresh_tokens, tok_cr, tok_cw, tok_in, tok_out, turns, tools,
            lines_measured, lines_added, lines_deleted, cost_approx, cost_known, unpriced_fresh_tokens,
            usage_unavailable, campaign_key, campaign_root, {ROOT_OWNED_FORK} AS root_owned_fork
          FROM session_rows
          WHERE {sql}
        ),
        {}
        SELECT
          key,
          MIN(project_label) AS label,
          MIN(ordinal) AS first_ordinal,
          COUNT(*) AS sessions,
          SUM(fresh_tokens) AS fresh,
          SUM(tok_cr) AS cache,
          SUM(turns) AS turns,
          SUM(tools) AS tools,
          SUM(CASE WHEN lines_measured = 1 THEN lines_added ELSE 0 END) AS lines_added,
          SUM(CASE WHEN lines_measured = 1 THEN lines_deleted ELSE 0 END) AS lines_deleted,
          SUM(lines_measured) AS counted_line_sessions,
          SUM(cost_approx) AS cost,
          SUM(cost_known) AS priced_sessions,
          SUM({}) AS partial_price_rows,
          SUM(unpriced_fresh_tokens) AS unpriced_fresh_tokens,
          SUM(usage_unavailable) - COALESCE(MAX(covered.covered_forks), 0) AS unmeasured_sessions
        FROM visible
        LEFT JOIN covered_forks AS covered USING (key)
        GROUP BY key
        ORDER BY cost DESC, fresh DESC, first_ordinal",
        covered_forks("visible", &["key"]),
        partial_price(""),
    );
    revision.query(&sql, bindings, |row| {
        Ok(ProjectFigures {
            key: text(row, "key")?.into_owned(),
            label: text(row, "label")?.into_owned(),
            sessions: whole(row, "sessions")?,
            price: price_of(row, "")?,
            priced_sessions: whole(row, "priced_sessions")?,
            fresh: number(row, "fresh")?,
            cache: number(row, "cache")?,
            turns: number(row, "turns")?,
            tools: number(row, "tools")?,
            lines_added: number(row, "lines_added")?,
            lines_deleted: number(row, "lines_deleted")?,
            counted_line_sessions: whole(row, "counted_line_sessions")?,
            unmeasured_sessions: whole(row, "unmeasured_sessions")?,
        })
    })
}

pub fn flow_parts(revision: &ServedRevision<'_>, filter: &SessionFilter) -> Result<FlowParts, StoreFailure> {
    let Condition { sql, bindings } = filter.condition();
    let counts = revision.query(
        &format!(
            "SELECT
              COUNT(*) AS sessions,
              COALESCE(
                SUM(CASE WHEN json_extract(row_json, '$.partial') = 1 OR usage_unavailable = 1 THEN 1 ELSE 0 END),
                0
              ) AS partial_sessions
            FROM session_rows
            WHERE {sql}"
        ),
        bindings.clone(),
        |row| Ok((whole(row, "sessions")?, whole(row, "partial_sessions")?)),
    )?;
    let (sessions, partial_sessions) = counts
        .into_iter()
        .next()
        .ok_or_else(|| StoreFailure::corrupt("Served revision query answered nothing"))?;
    let parts = revision.query(
        &format!(
            "WITH visible AS (SELECT ordinal, project_key, project_label FROM session_rows WHERE {sql})
            SELECT
              visible.project_key AS project_key,
              MIN(visible.project_label) AS project_label,
              segments.model_key AS model,
              SUM(segments.tok_in) AS input,
              SUM(segments.tok_cr) AS cache_read,
              SUM(segments.tok_cw) AS cache_write,
              SUM(segments.tok_out) AS output
            FROM visible
            INNER JOIN session_model_segments AS segments USING (ordinal)
            GROUP BY visible.project_key, segments.model_key
            ORDER BY visible.project_key, segments.model_key"
        ),
        bindings,
        |row| {
            Ok(FlowPart {
                project_key: text(row, "project_key")?.into_owned(),
                project_label: text(row, "project_label")?.into_owned(),
                model: text(row, "model")?.into_owned(),
                input: whole(row, "input")?,
                cache_read: whole(row, "cache_read")?,
                cache_write: whole(row, "cache_write")?,
                output: whole(row, "output")?,
            })
        },
    )?;
    Ok(FlowParts {
        sessions,
        partial_sessions,
        parts,
    })
}
