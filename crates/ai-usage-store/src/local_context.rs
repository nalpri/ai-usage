//! What a revision was published with that only this machine knows. No page is shown it. The Rust counterpart of the reading
//! half of `readServedReportLocalContext` in `packages/usage-store/src/served-report-store.ts`.

use ai_usage_domain::json_input::ExactJson;

use crate::StoreFailure;
use crate::served::{ServedRevision, text};

/// As it is stored. Whoever reads the document has to judge it.
#[derive(Debug)]
pub struct LocalContext {
    pub document: ExactJson,
    /// The machine as the columns beside the document name it, which says the same.
    pub machine_id: String,
    pub machine_label: String,
}

/// Refuses a document that lost some of its bytes.
pub fn local_context(revision: &ServedRevision<'_>) -> Result<LocalContext, StoreFailure> {
    let incomplete =
        || StoreFailure::corrupt("Served report local context is incomplete or has invalid byte accounting");
    let contexts = revision.query(
        "SELECT context_json, length(CAST(context_json AS BLOB)) = context_bytes, machine_id, machine_label
        FROM served_report_local_context WHERE revision = ?1",
        Vec::new(),
        |row| {
            if !row.get::<_, bool>(1)? {
                return Err(incomplete());
            }
            let document = ExactJson::read(&text(row, 0)?);
            Ok(LocalContext {
                document: document.map_err(|error| StoreFailure::corrupt(error.to_string()))?,
                machine_id: text(row, 2)?.into_owned(),
                machine_label: text(row, 3)?.into_owned(),
            })
        },
    )?;
    contexts.into_iter().next().ok_or_else(incomplete)
}
