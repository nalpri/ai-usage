//! Which model a name stands for. Harnesses write one model in many ways: with the provider before it, and with the mode
//! it ran in after it.

use crate::text::trimmed;

/// A model name in its parts.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ModelIdentity {
    /// Without the provider and the mode: what the report groups models by.
    pub base_id: String,
    /// Without the provider.
    pub canonical_id: String,
    pub provider_prefix: Option<String>,
}

impl ModelIdentity {
    pub fn parse(name: &str) -> Self {
        let name = trimmed(name).to_lowercase();
        let (provider, id) = match name.rsplit_once('/') {
            Some((provider, id)) => (Some(provider), id),
            None => (None, name.as_str()),
        };
        let canonical_id = if id.is_empty() { "unknown" } else { id }.to_owned();
        Self {
            base_id: base_of(&canonical_id),
            provider_prefix: provider.filter(|provider| !provider.is_empty()).map(str::to_owned),
            canonical_id,
        }
    }
}

/// The key that the report groups the variants of a model under.
pub fn group_key(name: &str) -> String {
    ModelIdentity::parse(name).base_id
}

fn base_of(canonical_id: &str) -> String {
    let mut base = canonical_id.to_owned();
    while let Some(shorter) = without_mode(&base) {
        base = shorter;
    }
    base
}

/// The name without the last mode in it.
fn without_mode(name: &str) -> Option<String> {
    const PAIRS: [&str; 4] = ["-high-thinking", "-xhigh-thinking", "-thinking-high", "-thinking-xhigh"];
    const MODES: [&str; 7] = ["-thinking", "-fast", "-medium", "-high", "-xhigh", "-max", "-preview"];
    if let Some(base) = without_dated_preview(name) {
        return Some(base.to_owned());
    }
    // A mode alone is a name.
    let without = |suffix: &str| name.strip_suffix(suffix).filter(|base| !base.is_empty());
    if let Some(base) = PAIRS.into_iter().find_map(without) {
        return Some(format!("{base}-thinking"));
    }
    MODES.into_iter().find_map(without).map(str::to_owned)
}

/// Without the end of `gemini-2.5-pro-preview-06-05`.
fn without_dated_preview(name: &str) -> Option<&str> {
    let (rest, day) = name.rsplit_once('-')?;
    let (rest, month) = rest.rsplit_once('-')?;
    let is_number = |part: &str| part.len() == 2 && part.bytes().all(|byte| byte.is_ascii_digit());
    if is_number(day) && is_number(month) {
        rest.strip_suffix("-preview")
    } else {
        None
    }
}
