//! Whether readers can use a revision. They judge what they read again, and refuse all of a report for one part that
//! breaks a rule, so such a revision never becomes the current one, nor stays it. The counterpart of
//! `validateServedRevisionQueryCatalog` of `packages/usage-store`.

use ai_usage_domain::json_input;
use ai_usage_domain::text::trimmed;
use ai_usage_store::StoreFailure;
use ai_usage_store::session_row::SessionRow;
use ai_usage_store::text_order::TextOrder;
use rusqlite::Connection;
use serde_json::Value;

/// The groups of an overview. When there are more harnesses, the last place is for all the others together.
const SHOWN_GROUPS: usize = 5;

/// What readers sum up. Each of them has a sum of its own that has to be a number.
const AMOUNTS: [&str; 4] = ["cost_approx", "cost_actual", "cost_quota", "duration_ms"];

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
