//! The rows of this machine that count, for a source that adds to them.
//!
//! Reading and judging a row takes far longer than finding it. So a source asks which rows there are, and reads those that
//! changed since it read them last.

use ai_usage_store::StoreError;
use ai_usage_store::text_order::TextOrder;
use ai_usage_store::usage_row::UsageRow;

use super::text_of;
use crate::StoreWriter;

const LIST: &str = "listLocalRows";
const READ: &str = "readLocalRows";

/// A row, and the digest of all that it says.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RowVersion {
    pub row_key: String,
    /// Empty when the column holds no text, so nothing tells whether the row changed.
    pub content_hash: String,
}

/// The rows that this machine observed itself, the latest work first.
pub fn list_local_rows(writer: &mut StoreWriter, machine_id: &str) -> Result<Vec<RowVersion>, StoreError> {
    writer.transaction(LIST, |store| {
        let mut statement = store.prepare_cached(
            "SELECT row_key, content_hash FROM usage_rows
             WHERE status = 'active' AND origin_machine_id = ? AND source_authority = 'local-observed'
             ORDER BY COALESCE(active_date, '') DESC, row_key ASC",
        )?;
        let mut rows = statement.query([machine_id])?;
        let mut versions = Vec::new();
        while let Some(row) = rows.next()? {
            if let Some(row_key) = text_of(row, 0)? {
                let content_hash = text_of(row, 1)?.unwrap_or_default();
                versions.push(RowVersion { row_key, content_hash });
            }
        }
        Ok(versions)
    })
}

/// What `read` takes from each of these rows, and `None` from one that breaks a rule. A row that does not count any more
/// is left out, and one that was written again since it was listed has its new digest.
pub fn read_local_rows<T>(
    writer: &mut StoreWriter,
    machine_id: &str,
    row_keys: &[String],
    read: impl Fn(&UsageRow) -> T,
) -> Result<Vec<(RowVersion, Option<T>)>, StoreError> {
    writer.transaction(READ, |store| {
        let order = TextOrder::new()?;
        let mut statement = store.prepare_cached(
            "SELECT row_json, content_hash FROM usage_rows
             WHERE row_key = ? AND status = 'active' AND origin_machine_id = ? AND source_authority = 'local-observed'",
        )?;
        let mut found = Vec::with_capacity(row_keys.len());
        for row_key in row_keys {
            let mut rows = statement.query([row_key, machine_id])?;
            let Some(row) = rows.next()? else {
                continue;
            };
            let json = row.get_ref(0)?.as_str().ok();
            let usage = json.and_then(|json| UsageRow::parse(json, &order));
            let version = RowVersion {
                row_key: row_key.clone(),
                content_hash: text_of(row, 1)?.unwrap_or_default(),
            };
            found.push((version, usage.as_ref().map(&read)));
        }
        Ok(found)
    })
}
