//! The branches of Work beside the TypeScript application: from the same store both make the same index, the same links
//! and the same tasks.
//!
//! `golden/branches.jsonl` has a case for each rule, which `typescript/branches.js` writes. The other test starts the
//! TypeScript code with `bun`, and needs its dependencies: `bun install --frozen-lockfile`, then
//! `cargo test --package ai-usage-store-writer --test branches -- --include-ignored`. `SEED` makes the stores of an
//! earlier run again, and `STORES` says how many.
#![allow(clippy::unwrap_used, reason = "the helpers of these tests fail with the test")]

#[path = "older_stores/mod.rs"]
mod older_stores;
#[path = "work_cases/mod.rs"]
mod work_cases;

use std::collections::BTreeMap;
use std::path::Path;

use ai_usage_store_writer::StoreWriter;
use ai_usage_store_writer::work::{BranchFacts, reconcile_branches};
use serde::Deserialize;
use serde_json::{Value, json};
use work_cases::{agree, agree_at_random, failure_of};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Facts {
    default_branches: BTreeMap<String, String>,
    host_aliases: Vec<(String, String)>,
    now: String,
    shared_branches: Vec<String>,
}

fn reconcile(writer: &mut StoreWriter, _path: &Path, facts: &Facts) -> Value {
    let default_branch_of = |folder: &str| facts.default_branches.get(folder).cloned();
    let facts_of_run = BranchFacts {
        machine_id: "desk",
        host_aliases: facts.host_aliases.clone(),
        shared_branches: &facts.shared_branches,
        default_branch_of: &default_branch_of,
    };
    match reconcile_branches(writer, &facts_of_run, facts.now.parse().unwrap()) {
        Ok(done) => json!({
            "branchLinks": done.linked,
            "created": done.created,
            "desktopTitlesSkipped": done.desktop_titles_skipped,
            "indexed": done.is_indexed,
            "suppressed": done.suppressed,
            "truncated": done.is_truncated,
        }),
        Err(error) => failure_of(&error),
    }
}

#[test]
fn each_rule_is_that_of_the_typescript_store() {
    let met = agree(
        include_str!("golden/branches.jsonl").lines().map(str::to_owned),
        reconcile,
    );
    assert!(met["created"] > 50 && met["branchLinks"] > 5, "{met:?}");
}

#[test]
#[ignore = "needs the dependencies of the TypeScript application"]
fn stores_hold_what_the_typescript_store_would_hold() {
    agree_at_random("branches.js", reconcile);
}
