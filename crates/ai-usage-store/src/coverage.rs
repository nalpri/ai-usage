//! What SQL says of the Sessions that are not known whole: tokens without a price, and Sessions without token counters. The
//! Rust counterpart of `price-measurement-sql.ts` and `counter-coverage-sql.ts` of `packages/usage-store/src`.

use ai_usage_domain::provenance::ApiPrice;
use rusqlite::Row;

use crate::StoreFailure;
use crate::served::number;
use crate::session_read::whole;

/// Whether tokens of the row have no price. A row without tokens has nothing to price.
pub(crate) fn partial_price(table: &str) -> String {
    format!(
        "(CASE WHEN {table}cost_known = 0 AND {table}tok_cr + {table}tok_cw + {table}tok_in + {table}tok_out <> 0
          THEN 1 ELSE 0 END)"
    )
}

/// Whether the row has the shape of a Codex Session that counts as a part of the one it was forked from. Only the rows that
/// some root could count are looked into: their JSON takes time to read.
pub(crate) const ROOT_OWNED_FORK: &str = "(CASE
  WHEN usage_unavailable = 1 AND cost_known = 1 AND campaign_root = 0 AND campaign_key IS NOT NULL
  THEN (
    json_extract(source_row_json, '$.source.harnessKey') IS 'codex'
    AND json_type(source_row_json, '$.modelSegments') IS NULL
    AND json_extract(source_row_json, '$.source.parentSourceSessionId') IS NOT NULL
  )
  ELSE 0 END)";

/// The tables that end with `covered_forks`: how many Sessions of each group of `source` count as a part of the root of
/// their campaign, which is one of the same group. They begin with the forks, which are few.
pub(crate) fn covered_forks(source: &str, keys: &[&str]) -> String {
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

/// The price of the columns `cost`, `partial_price_rows` and `unpriced_fresh_tokens`, whose names may begin with `prefix`.
/// Whatever is stored of the tokens without a price says nothing beside a price that is known.
pub(crate) fn price_of(row: &Row<'_>, prefix: &str) -> Result<ApiPrice, StoreFailure> {
    let is_known = number(row, format!("{prefix}partial_price_rows").as_str())? == 0.0;
    let tokens = if is_known {
        0
    } else {
        whole(row, format!("{prefix}unpriced_fresh_tokens").as_str())?
    };
    let cost = number(row, format!("{prefix}cost").as_str())?;
    ApiPrice::new(is_known, tokens, cost).map_err(|error| StoreFailure::corrupt(error.to_string()))
}
