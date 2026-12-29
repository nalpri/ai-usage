//! Documents and what the TypeScript application makes of them, as the programs in `golden` write them.

use std::path::Path;
use std::process::Command;

use ai_usage_domain::delegation::FactProvenance;
use ai_usage_domain::json_input::from_str_apart;
use ai_usage_domain::json_output::canonical;
use ai_usage_work::delegation::rules::{CheckoutFacts, Fact};
use serde::Deserialize;
use serde_json::Value;

const SHOWN: usize = 5;

#[derive(Deserialize)]
pub(crate) struct Vector {
    pub(crate) kind: String,
    pub(crate) document: Value,
    pub(crate) expected: Value,
    /// Whether the TypeScript application cut a text of it inside of a character. It keeps half of that one, which no text
    /// of Rust can hold, and `expected` has U+FFFD there. That is the only difference that is let through.
    #[serde(default)]
    is_cut: bool,
}

/// Reads them as the settings are read: half of a character is no other half, and not U+FFFD.
pub(crate) fn all(vectors: &str) -> Vec<Vector> {
    let vectors: Vec<Vector> = from_str_apart(vectors).unwrap();
    assert!(!vectors.is_empty());
    vectors
}

/// Fails with the first documents of which `read` makes something else.
pub(crate) fn compare(vectors: &str, read: fn(&str, &Value) -> Value) {
    let vectors = all(vectors);
    let mut different = Vec::new();
    for Vector {
        kind,
        document,
        expected,
        is_cut,
    } in &vectors
    {
        // As texts, in which 50 and 50.0 are the same number.
        let (read, expected) = (canonical(&read(kind, document)), canonical(expected));
        let is_replaced = |text: &str| text.contains(char::REPLACEMENT_CHARACTER);
        let is_as_told = is_replaced(&read) == *is_cut || is_replaced(&canonical(document));
        if read != expected || !is_as_told {
            different.push(format!("{kind} {document}\n  is       {read}\n  expected {expected}"));
        }
    }
    let shown: Vec<_> = different.iter().take(SHOWN).cloned().collect();
    assert!(
        different.is_empty(),
        "{} of {}:\n{}",
        different.len(),
        vectors.len(),
        shown.join("\n")
    );
}

/// What a program of `golden` prints for `count` random documents of each kind. `SEED` makes the same ones again.
#[allow(clippy::print_stderr, reason = "whoever sees the test fail needs the seed")]
pub(crate) fn others(program: &str, count: &str) -> String {
    let seed = std::env::var("SEED").unwrap_or_else(|_| std::process::id().to_string());
    eprintln!("SEED={seed}");
    let home = tempfile::tempdir().unwrap();
    let made = Command::new("bun")
        .arg(Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/golden").join(program))
        .args([&seed, count])
        .env("HOME", home.path())
        .output()
        .unwrap();
    assert!(made.status.success(), "{}", String::from_utf8_lossy(&made.stderr));
    String::from_utf8(made.stdout).unwrap()
}

pub(crate) fn facts(value: &Value) -> CheckoutFacts {
    CheckoutFacts {
        git_author_email: fact(&value["gitAuthorEmail"], one),
        github_account: fact(&value["githubAccount"], one),
        github_owners: fact(&value["githubOwners"], several),
        repositories: fact(&value["repositories"], several),
    }
}

fn fact<T>(fact: &Value, value: fn(&Value) -> T) -> Fact<T> {
    Fact {
        provenance: FactProvenance::parse(fact["provenance"].as_str().unwrap()).unwrap(),
        source: one(&fact["source"]),
        value: (!fact["value"].is_null()).then(|| value(&fact["value"])),
    }
}

pub(crate) fn one(value: &Value) -> String {
    value.as_str().unwrap().to_owned()
}

fn several(value: &Value) -> Vec<String> {
    value.as_array().unwrap().iter().map(one).collect()
}
