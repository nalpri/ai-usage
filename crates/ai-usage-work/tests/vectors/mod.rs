//! Documents and what the TypeScript application makes of them, as the programs in `golden` write them.

use std::path::Path;
use std::process::Command;

use ai_usage_domain::delegation::FactProvenance;
use ai_usage_domain::json_input;
use ai_usage_domain::json_output::canonical;
use ai_usage_work::delegation::rules::{CheckoutFacts, Fact};
use serde_json::Value;

const SHOWN: usize = 5;

/// Fails with the first documents of which `read` makes something else.
pub(crate) fn compare(vectors: &str, read: fn(&str, &Value) -> Value) {
    let vectors: Vec<(String, Value, Value)> = json_input::from_str(vectors).unwrap();
    assert!(!vectors.is_empty());
    let mut different = Vec::new();
    for (kind, document, expected) in &vectors {
        // As texts, in which 50 and 50.0 are the same number.
        let (read, expected) = (canonical(&read(kind, document)), canonical(expected));
        if read != expected {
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
