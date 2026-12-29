//! Which model a window of a limit is about.

use std::collections::HashSet;
use std::sync::LazyLock;

use ai_usage_domain::quota::codex::window_model;
use ai_usage_domain::quota::window::{QuotaWindow, QuotaWindowScope};
use regex::Regex;

/// Names of a period or of all models, and never of one.
const GENERIC: [&str; 14] = [
    "5h", "all", "daily", "day", "five", "hour", "model", "models", "monthly", "scoped", "session", "seven", "week",
    "weekly",
];
const MODEL_PREFIX: &str = "model:";

#[expect(clippy::unwrap_used, reason = "the pattern is a constant, and a test uses it")]
static WORD: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[\p{L}\p{N}]+").unwrap());
#[expect(clippy::unwrap_used, reason = "the pattern is a constant, and a test uses it")]
static NUMBER: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^\p{N}+$").unwrap());

fn words(text: &str) -> Vec<String> {
    let text = text.to_lowercase();
    WORD.find_iter(&text).map(|word| word.as_str().to_owned()).collect()
}

/// The words of a window by which a model can be known. A period and a bare number are none: every model with a `4` in
/// its name would answer to them.
pub(super) fn model_words(window: &QuotaWindow) -> HashSet<String> {
    let period: HashSet<String> = window
        .group
        .as_deref()
        .map(words)
        .unwrap_or_default()
        .into_iter()
        .collect();
    let named = match window.id.strip_prefix(MODEL_PREFIX) {
        Some(model) => words(model),
        None => [words(&window.id), words(&window.label)].concat(),
    };
    let is_generic = |word: &String| GENERIC.contains(&word.as_str()) || period.contains(word) || NUMBER.is_match(word);
    named.into_iter().filter(|word| !is_generic(word)).collect()
}

/// Whether a window that limits one model limits this one. Any word that both have is enough, unless the provider names
/// the model exactly: a window that is counted by mistake only leaves a route out, and one that is missed would begin a
/// review that the provider refuses.
pub(super) fn names(window: &QuotaWindow, model: &str) -> bool {
    if let Some(exact) = window_model(&window.id) {
        return exact == model;
    }
    let of_window = model_words(window);
    words(model).iter().any(|word| of_window.contains(word))
}

/// Whether a window limits a review with this model. Without a model, only the windows of the whole account are known to.
pub(crate) fn applies(window: &QuotaWindow, model: Option<&str>) -> bool {
    window.scope != QuotaWindowScope::Model || model.is_some_and(|model| names(window, model))
}
