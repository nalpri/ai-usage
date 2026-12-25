//! What the RTK tool saved in a Session. The store keeps it beside the row, so that the row is the same whether RTK was read
//! or not.

use ai_usage_domain::json_input;
use ai_usage_domain::json_output::{sha256_hex, stringify};
use rusqlite::{Connection, OptionalExtension as _, params};
use serde_json::{Map, Value};

use crate::StoreFailure;
use crate::usage_row::is_whole_savings;

const SOURCE: &str = "rtk.savings";
const SCHEMA_VERSION: i64 = 1;

/// The savings of the row with this number, their members as they are stored. A stored value that no version writes says
/// nothing.
pub fn savings_of(store: &Connection, rowid: i64) -> Result<Option<Map<String, Value>>, StoreFailure> {
    let mut statement = store.prepare_cached(
        "SELECT enrichments.schema_version, enrichments.content_hash, enrichments.payload_json
         FROM usage_row_enrichments AS enrichments
         JOIN usage_rows AS rows ON rows.row_key = enrichments.row_key
         WHERE rows.rowid = ? AND enrichments.source_id = ?",
    )?;
    let enrichment = statement
        .query_row(params![rowid, SOURCE], |row| {
            let text = |column| Ok::<_, rusqlite::Error>(row.get_ref(column)?.as_str().ok().map(str::to_owned));
            Ok((row.get_ref(0)?.as_i64().ok(), text(1)?, text(2)?))
        })
        .optional()?;
    Ok(enrichment.and_then(|(version, hash, payload)| {
        let (version, hash, payload) = (version?, hash?, payload?);
        let payload: Value = json_input::from_str(&payload).ok()?;
        let is_current = version == SCHEMA_VERSION && sha256_hex(&stringify(&payload)) == hash;
        let Value::Object(savings) = payload else {
            return None;
        };
        (is_current && is_whole_savings(&savings)).then_some(savings)
    }))
}
