//! Regular expressions that find what they find in JavaScript.

use regex::Regex;

/// Compiles a pattern whose `\s` and `\d` are the ones of JavaScript. The other classes that differ (`.`, `\b`, `\w`)
/// have to be written out.
#[expect(clippy::expect_used, reason = "every pattern is a constant of this crate, and is used by a test")]
pub(crate) fn pattern(pattern: &str) -> Regex {
    let pattern = pattern
        .replace(r"\s", r"[\s\u{feff}--\u{85}]")
        .replace(r"\d", "[0-9]");
    Regex::new(&pattern).expect("a pattern that is right")
}
