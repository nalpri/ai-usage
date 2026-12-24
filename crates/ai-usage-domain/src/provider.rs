//! Which account a Session counts against: quotas and bills belong to a provider, whatever harness it is used with.

use serde_json::{Value, json};

use crate::json_output::stringify;
use crate::text::trimmed;

/// The key that the quotas of a provider are found by.
pub fn status_key(harness: &str, provider: &str) -> String {
    const FAMILIES: [&str; 6] = ["codex", "claude", "cursor", "opencode", "rtk", "gemini"];
    let text = format!("{harness} {provider}");
    let lower = text.to_ascii_lowercase();
    match FAMILIES.into_iter().find(|family| lower.contains(family)) {
        Some(family) => family.to_owned(),
        None => trimmed(&text.to_lowercase()).to_owned(),
    }
}

/// The key of a provider on one machine. The account that a status key may end with is not a part of it.
pub fn scope_key(status_key: &str, machine_id: &str) -> String {
    let family = status_key.split(':').next().unwrap_or(status_key);
    format!("{family}|{machine_id}")
}

/// The key of what one harness did with one provider.
pub fn harness_provider_key(harness: &str, provider: &str) -> String {
    let key: Value = json!([harness, provider]);
    stringify(&key)
}
