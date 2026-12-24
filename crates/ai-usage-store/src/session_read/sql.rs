//! The campaigns of a list as SQLite makes them from the Sessions that pass a filter.

use crate::session_filter::Condition;

/// What a campaign is made of. A row has four times as many columns, and SQLite holds all of these at once.
const COLUMNS: [&str; 32] = [
    "active_date",
    "active_time",
    "calls",
    "campaign_key",
    "campaign_root",
    "campaign_total_count",
    "cost_actual",
    "cost_approx",
    "cost_known",
    "cost_quota",
    "fresh_tokens",
    "line_delta",
    "lines_added",
    "lines_deleted",
    "ordinal",
    "origin",
    "rtk_command_count",
    "rtk_input_tokens",
    "rtk_output_tokens",
    "rtk_saved_tokens",
    "sort_ambiguous",
    "sort_date",
    "sort_partial",
    "sort_subagent",
    "tok_cr",
    "tok_cw",
    "tok_in",
    "tok_out",
    "token_total",
    "tools",
    "turns",
    "usage_unavailable",
];

/// The `WITH` that ends with `campaign_items`, one row for each campaign. `has_exact_costs` sums the costs one Session
/// after the other in a fixed order, so that two campaigns that show the same cost are sorted as equals. It takes longer.
pub(super) fn campaigns(condition: &Condition, has_exact_costs: bool) -> String {
    let filtered = format!(
        "filtered AS MATERIALIZED (SELECT {} FROM session_rows WHERE {})",
        columns_of("session_rows"),
        condition.sql
    );
    let mut tables = vec![filtered, rollup(condition), VISIBLE.to_owned()];
    if has_exact_costs {
        tables.push(EXACT_COSTS.to_owned());
    }
    tables.push(items(has_exact_costs));
    format!("WITH {}", tables.join(",\n"))
}

fn columns_of(table: &str) -> String {
    COLUMNS.map(|column| format!("{table}.{column}")).join(", ")
}

/// The Sessions that a campaign sums: the ones that pass the filter, and its automated reviews.
fn rollup(condition: &Condition) -> String {
    if condition.is_open() {
        return "campaign_rollup AS (SELECT * FROM filtered)".to_owned();
    }
    format!(
        "campaign_rollup AS (
  SELECT * FROM filtered
  UNION ALL
  SELECT {}
  FROM session_rows AS classifier
  WHERE classifier.origin = 'classifier'
    AND classifier.ordinal NOT IN (SELECT ordinal FROM filtered)
    AND classifier.campaign_key IN (
      SELECT campaign_key
      FROM filtered
      WHERE campaign_key IS NOT NULL
    )
)",
        columns_of("classifier")
    )
}

const VISIBLE: &str = "campaign_visible_counts AS (
  SELECT campaign_key, COUNT(*) AS visible_count
  FROM filtered
  WHERE campaign_key IS NOT NULL
  GROUP BY campaign_key
),
campaign_latest_candidates AS (
  SELECT
    campaign_key,
    active_date,
    active_time,
    sort_date,
    ROW_NUMBER() OVER (
      PARTITION BY campaign_key
      ORDER BY sort_date DESC, ordinal ASC
    ) AS latest_position
  FROM filtered
  WHERE campaign_key IS NOT NULL
),
campaign_latest_rows AS (
  SELECT campaign_key, active_date, active_time, sort_date
  FROM campaign_latest_candidates
  WHERE latest_position = 1
)";

/// `price_complete` is 0 only when a Session used a model without a price. It decides the place of the campaign. What its
/// row says is summed when it is shown.
const EXACT_COSTS: &str = "campaign_cost_rows AS (
  SELECT
    campaign_key,
    ROW_NUMBER() OVER (
      PARTITION BY campaign_key
      ORDER BY campaign_root DESC, ordinal ASC
    ) AS cost_position,
    COUNT(*) OVER (PARTITION BY campaign_key) AS cost_count,
    cost_actual,
    cost_approx,
    1 - (CASE WHEN cost_known = 0 AND tok_cr + tok_cw + tok_in + tok_out <> 0 THEN 1 ELSE 0 END) AS price_complete,
    cost_quota
  FROM campaign_rollup
  WHERE campaign_key IS NOT NULL
),
campaign_cost_totals(
  campaign_key,
  cost_position,
  cost_count,
  cost_actual,
  cost_actual_present,
  cost_approx,
  price_complete,
  cost_quota,
  cost_quota_present
) AS (
  SELECT
    campaign_key,
    cost_position,
    cost_count,
    COALESCE(cost_actual, 0),
    CASE WHEN cost_actual IS NULL THEN 0 ELSE 1 END,
    cost_approx,
    price_complete,
    COALESCE(cost_quota, 0),
    CASE WHEN cost_quota IS NULL THEN 0 ELSE 1 END
  FROM campaign_cost_rows
  WHERE cost_position = 1
  UNION ALL
  SELECT
    next.campaign_key,
    next.cost_position,
    next.cost_count,
    total.cost_actual + COALESCE(next.cost_actual, 0),
    CASE WHEN total.cost_actual_present = 1 OR next.cost_actual IS NOT NULL THEN 1 ELSE 0 END,
    total.cost_approx + next.cost_approx,
    CASE WHEN total.price_complete = 1 AND next.price_complete = 1 THEN 1 ELSE 0 END,
    total.cost_quota + COALESCE(next.cost_quota, 0),
    CASE WHEN total.cost_quota_present = 1 OR next.cost_quota IS NOT NULL THEN 1 ELSE 0 END
  FROM campaign_cost_totals AS total
  INNER JOIN campaign_cost_rows AS next
    ON next.campaign_key = total.campaign_key AND next.cost_position = total.cost_position + 1
),
campaign_cost_summary AS (
  SELECT
    campaign_key,
    CASE WHEN cost_actual_present = 1 THEN cost_actual ELSE NULL END AS cost_actual,
    cost_approx,
    price_complete,
    CASE WHEN cost_quota_present = 1 THEN cost_quota ELSE NULL END AS cost_quota
  FROM campaign_cost_totals
  WHERE cost_position = cost_count
)";

fn items(has_exact_costs: bool) -> String {
    let (is_priced, cost, actual, quota, join) = if has_exact_costs {
        (
            "MAX(exact_cost.price_complete)",
            "MAX(exact_cost.cost_approx)",
            "MAX(exact_cost.cost_actual)",
            "MAX(exact_cost.cost_quota)",
            "INNER JOIN campaign_cost_summary AS exact_cost
    ON exact_cost.campaign_key = visible.campaign_key",
        )
    } else {
        (
            "MIN(visible.cost_known)",
            "SUM(visible.cost_approx)",
            "SUM(visible.cost_actual)",
            "SUM(visible.cost_quota)",
            "",
        )
    };
    format!(
        "campaign_items AS (
  SELECT
    MIN(visible.ordinal) AS item_ordinal,
    MIN(root.ordinal) AS root_ordinal,
    visible.campaign_key,
    MAX(visible_counts.visible_count) AS visible_count,
    MAX(visible.campaign_total_count) AS total_count,
    SUM(CASE WHEN visible.origin = 'classifier' THEN 1 ELSE 0 END) AS classifier_count,
    SUM(CASE WHEN visible.origin = 'classifier' THEN visible.fresh_tokens ELSE 0 END) AS classifier_fresh_tokens,
    MAX(latest.active_date) AS latest_active_date,
    MAX(latest.active_time) AS latest_active_time,
    MAX(latest.sort_date) AS sort_date,
    root.sort_session_rank,
    root.sort_harness_rank,
    root.sort_machine_rank,
    root.sort_provider_rank,
    root.sort_project_rank,
    root.sort_model_rank,
    root.campaign_item_identity_rank AS item_identity_rank,
    SUM(visible.tok_in) AS sort_tok_in,
    SUM(visible.tok_out) AS sort_tok_out,
    SUM(visible.tok_cr) AS sort_cache,
    SUM(visible.tok_cw) AS sort_tok_cw,
    SUM(visible.fresh_tokens) AS sort_fresh,
    SUM(visible.token_total) AS sort_total,
    CASE WHEN SUM(visible.rtk_input_tokens) = 0 THEN 0
      ELSE SUM(visible.rtk_saved_tokens) * 100.0 / SUM(visible.rtk_input_tokens) END AS sort_rtk_saved,
    CASE WHEN {is_priced} = 1 OR {cost} > 0 THEN {cost} ELSE -1e999 END AS sort_cost,
    COALESCE({actual}, -1e999) AS sort_actual,
    COALESCE({quota}, 0) AS sort_quota,
    COALESCE(MAX(root.duration_ms), 0) AS sort_duration,
    SUM(visible.calls) AS sort_calls,
    SUM(visible.turns) AS sort_turns,
    SUM(visible.tools) AS sort_tools,
    COALESCE(SUM(visible.line_delta), 0) AS sort_lines,
    MAX(visible.sort_subagent) AS sort_subagent,
    MAX(visible.sort_partial) AS sort_partial,
    MAX(visible.sort_ambiguous) AS sort_ambiguous,
    MAX(root.duration_ms) AS duration_ms,
    SUM(visible.fresh_tokens) AS fresh_tokens,
    SUM(visible.line_delta) AS line_delta,
    SUM(visible.lines_added) AS lines_added,
    SUM(visible.lines_deleted) AS lines_deleted,
    SUM(visible.rtk_command_count) AS rtk_command_count,
    SUM(visible.rtk_input_tokens) AS rtk_input_tokens,
    SUM(visible.rtk_output_tokens) AS rtk_output_tokens,
    SUM(visible.rtk_saved_tokens) AS rtk_saved_tokens,
    SUM(visible.tok_cr) AS tok_cr,
    SUM(visible.tok_cw) AS tok_cw,
    SUM(visible.tok_in) AS tok_in,
    SUM(visible.tok_out) AS tok_out,
    SUM(visible.token_total) AS token_total,
    SUM(visible.calls) AS calls,
    SUM(visible.turns) AS turns,
    SUM(visible.tools) AS tools,
    MIN(visible.usage_unavailable) AS usage_unavailable,
    MAX(visible.sort_partial) AS partial,
    MAX(visible.sort_ambiguous) AS ambiguous
  FROM campaign_rollup AS visible
  INNER JOIN session_rows AS root
    ON root.campaign_key = visible.campaign_key AND root.campaign_root = 1
  INNER JOIN campaign_visible_counts AS visible_counts
    ON visible_counts.campaign_key = visible.campaign_key
  INNER JOIN campaign_latest_rows AS latest
    ON latest.campaign_key = visible.campaign_key
  {join}
  WHERE visible.campaign_key IS NOT NULL
  GROUP BY visible.campaign_key
)"
    )
}
