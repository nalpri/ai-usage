//! Whether readers can use a revision. They judge what they read again, and refuse all of a report for one part that
//! breaks a rule, so such a revision never becomes the current one, nor stays it. The counterpart of
//! `validateServedRevisionQueryCatalog` of `packages/usage-store`.

use ai_usage_domain::json_input;
use ai_usage_domain::text::trimmed;
use ai_usage_domain::usage_row::MAX_EXACT_INTEGER;
use ai_usage_store::StoreFailure;
use ai_usage_store::session_row::SessionRow;
use ai_usage_store::text_order::TextOrder;
use rusqlite::Connection;
use serde_json::Value;

/// The groups of an overview. When there are more harnesses, the last place is for all the others together.
const SHOWN_GROUPS: usize = 5;

/// What readers sum up. Each of them has a sum of its own that has to be a number.
const AMOUNTS: [&str; 4] = ["cost_approx", "cost_actual", "cost_quota", "duration_ms"];

/// The counters of a row, and those that both a row and each of its models have.
const COUNTERS: [&str; 10] = [
    "calls",
    "lines_added",
    "lines_deleted",
    "rtk_command_count",
    "rtk_input_tokens",
    "rtk_output_tokens",
    "rtk_saved_tokens",
    "sort_ambiguous",
    "tools",
    "turns",
];
const TOKEN_COUNTERS: [&str; 5] = ["tok_cr", "tok_cw", "tok_in", "tok_out", "unpriced_fresh_tokens"];

/// The farthest instant of a JavaScript `Date` from 1970, in milliseconds.
const LAST_INSTANT_MS: i64 = 8_640_000_000_000_000;

pub(super) fn require_readable(store: &Connection, revision: &str) -> Result<(), StoreFailure> {
    require_rows(store, revision)?;
    require_sums(store, revision)?;
    require_named_groups(store, revision)
}

fn require_rows(store: &Connection, revision: &str) -> Result<(), StoreFailure> {
    let order = TextOrder::new()?;
    let mut statement = store.prepare("SELECT row_json FROM served_report_rows WHERE revision = ? ORDER BY ordinal")?;
    let mut rows = statement.query([revision])?;
    while let Some(row) = rows.next()? {
        SessionRow::parse(row.get_ref(0)?.as_str().map_err(rusqlite::Error::from)?, &order)?;
    }
    Ok(())
}

/// The sums of a part of the rows are no larger than those of all of them.
fn require_sums(store: &Connection, revision: &str) -> Result<(), StoreFailure> {
    let columns = AMOUNTS.map(|amount| format!("COALESCE(MIN({amount}), 0), TOTAL({amount})"));
    let sql = format!(
        "SELECT {} FROM served_report_rows WHERE revision = ?",
        columns.join(", ")
    );
    store.query_row(&sql, [revision], |row| {
        Ok(AMOUNTS.iter().enumerate().try_for_each(|(place, amount)| {
            let (least, sum): (f64, f64) = (row.get(2 * place)?, row.get(2 * place + 1)?);
            if least >= 0.0 && sum.is_finite() {
                return Ok(());
            }
            Err(StoreFailure::corrupt(format!(
                "Report revision has no sum of its {amount}"
            )))
        }))
    })?
}

/// The names of the groups of an overview, which its readers want without blanks around them.
fn require_named_groups(store: &Connection, revision: &str) -> Result<(), StoreFailure> {
    let support: String = store.query_row(
        "SELECT support_json FROM served_report_support WHERE revision = ?",
        [revision],
        |row| row.get(0),
    )?;
    let support: Value = json_input::from_str(&support)
        .map_err(|_| StoreFailure::corrupt("Report revision contains an invalid support context"))?;
    // They are in the order of an overview: the most expensive first.
    let names = |groups: &str| -> Option<Vec<&str>> {
        let groups = support.get("analytics")?.get(groups)?.as_array()?;
        groups.iter().map(|group| group.get("key")?.as_str()).collect()
    };
    let is_named = |name: &&str| !name.is_empty() && trimmed(name) == *name;
    let are_named = |groups: &str, has_others: bool| {
        names(groups).is_some_and(|names| {
            let shown = SHOWN_GROUPS - usize::from(has_others && names.len() > SHOWN_GROUPS);
            names.iter().take(shown).all(is_named)
        })
    };
    if are_named("byHarness", true) && are_named("byModel", false) {
        return Ok(());
    }
    Err(StoreFailure::corrupt(
        "Report revision has a harness or a model whose name an overview cannot show",
    ))
}

/// Refuses a stored revision with a column that is not what a projection writes there. Readers sum up, sort by and show
/// the columns that were made from a row, not only the row.
pub(super) fn require_projected_columns(store: &Connection, revision: &str) -> Result<(), StoreFailure> {
    // A text is larger than every number. A column without a value is only refused where the table does so.
    let counter = |column: &str| format!("{column} BETWEEN 0 AND {MAX_EXACT_INTEGER} AND {column} = ROUND({column})");
    let amount = |column: &str| format!("{column} BETWEEN 0 AND {}", f64::MAX);
    let mut of_models: Vec<String> = TOKEN_COUNTERS.iter().map(|column| counter(column)).collect();
    let mut of_rows = of_models.clone();
    of_models.push(amount("cost_approx"));
    of_rows.extend(COUNTERS.iter().map(|column| counter(column)));
    // These two are sums of counters.
    of_rows.extend(
        AMOUNTS
            .iter()
            .chain(&["fresh_tokens", "token_total"])
            .map(|column| amount(column)),
    );
    of_rows.push(format!("active_time BETWEEN -{LAST_INSTANT_MS} AND {LAST_INSTANT_MS}"));
    let of_context =
        ["id", "label"].map(|name| format!("machine_{name} IS json_extract(context_json, '$.machine.{name}')"));
    for (table, rules) in [
        ("served_report_rows", of_rows.as_slice()),
        ("served_session_model_segments", &of_models),
        ("served_report_local_context", &of_context),
    ] {
        let rules = rules.join(" AND ");
        let sql = format!("SELECT EXISTS (SELECT 1 FROM {table} WHERE revision = ? AND NOT ({rules}))");
        if store.query_row(&sql, [revision], |row| row.get(0))? {
            return Err(StoreFailure::corrupt(format!(
                "Report revision has a column in {table} that no projection writes"
            )));
        }
    }
    Ok(())
}
