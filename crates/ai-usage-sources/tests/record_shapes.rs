//! Real Sessions of Claude Code and Codex that were reduced to the shape of their records, and the tokens in them.
//!
//! Somebody counted each total by hand in the file, with the lines that the tables name. No program gave them, so a reader
//! that is wrong in the same way as another one is found here.

#![allow(clippy::unwrap_used, reason = "a test that stops says where")]

use std::fs;
use std::path::Path;

use ai_usage_domain::instant::Instant;
use ai_usage_domain::usage_row::UsageRow;
use ai_usage_sources::claude_sessions::{self, ClaudePlaces};
use ai_usage_sources::codex_sessions::{self, CodexPlaces};
use tempfile::TempDir;
use tokio_util::sync::CancellationToken;

const NOW: Instant = Instant::from_ms(1_800_000_000_000).unwrap();

#[derive(Debug, Eq, PartialEq)]
struct Tokens {
    input: u64,
    output: u64,
    cache_read: u64,
    cache_write: u64,
}

impl Tokens {
    fn of(row: &UsageRow) -> Self {
        Self {
            input: row.tok_in,
            output: row.tok_out,
            cache_read: row.tok_cr,
            cache_write: row.tok_cw,
        }
    }
}

fn sample(name: &str) -> String {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/shapes").join(name);
    fs::read_to_string(path).unwrap()
}

/// What makes a number less than it is. Records of a type that nobody knows do not.
fn losses(operations: impl Iterator<Item = &'static str>) -> Vec<&'static str> {
    let is_harmless = |operation: &&str| matches!(*operation, "unrecognizedRecordType" | "claude.settings");
    operations.filter(|operation| !is_harmless(operation)).collect()
}

/// The one Session of Claude Code in a sample. Its file has the name that its records give it: with another one, they
/// would be a copy of somebody else's.
fn claude(name: &str) -> UsageRow {
    let directory = TempDir::new().unwrap();
    let places = ClaudePlaces::below(directory.path());
    let project = places.projects.join("-work-alpha");
    fs::create_dir_all(&project).unwrap();
    fs::write(project.join("s3.jsonl"), sample(name)).unwrap();
    let budget = claude_sessions::Budget::default();
    let found = claude_sessions::collect(&places, &budget, NOW, &CancellationToken::new()).unwrap();
    let told = losses(found.warnings.iter().map(|warning| warning.operation));
    assert!(told.is_empty(), "{name}: {told:?}");
    let [row] = <[UsageRow; 1]>::try_from(found.flatten().collect::<Vec<_>>()).unwrap();
    row
}

fn codex(name: &str) -> UsageRow {
    let directory = TempDir::new().unwrap();
    let places = CodexPlaces::below(directory.path());
    fs::create_dir_all(&places.sessions).unwrap();
    fs::write(places.sessions.join("rollout-sample.jsonl"), sample(name)).unwrap();
    let budget = codex_sessions::Budget::default();
    let found = codex_sessions::collect(&places, &budget, NOW, &CancellationToken::new()).unwrap();
    let told = losses(found.warnings.iter().map(|warning| warning.operation));
    assert!(told.is_empty(), "{name}: {told:?}");
    let [row] = <[UsageRow; 1]>::try_from(found.flatten().collect::<Vec<_>>()).unwrap();
    row
}

/// A call to the model is one `message.id` with one `requestId`. Claude Code writes its usage again with each part of the
/// answer.
#[test]
fn a_call_of_claude_code_counts_once() {
    // | lines | message / request | input | output | cache read | cache write |
    // |-------|-------------------|------:|-------:|-----------:|------------:|
    // | 10-13 | s160 / s167       |     2 |    362 |          0 |       23114 |
    // | 19-21 | s187 / s189       |     2 |    751 |      23114 |        2760 |
    // | 25-26 | s204 / s206       |     2 |    537 |      25874 |        1667 |
    // | 29-30 | s215 / s218       |     2 |   2702 |      27541 |         831 |
    // | total |                   |     8 |   4352 |      76529 |       28372 |
    let august = (
        "claude-2026-08.jsonl",
        4,
        Tokens {
            input: 8,
            output: 4352,
            cache_read: 76_529,
            cache_write: 28_372,
        },
    );
    // Line 21 is an answer of `<synthetic>`, which is no call and has no usage.
    //
    // | lines | message / request | input | output | cache read | cache write |
    // |-------|-------------------|------:|-------:|-----------:|------------:|
    // | 35-37 | s236 / s243       |     2 |    337 |      11689 |       20099 |
    // | 47-49 | s396 / s399       |    32 |    646 |      31788 |         608 |
    // | 55-57 | s419 / s422       |    32 |    499 |      32396 |        3027 |
    // | 66    | s1056 / s1062     |    32 |    170 |      35423 |         871 |
    // | 72    | s1072 / s1078     |    32 |    126 |      36294 |         235 |
    // | 78    | s1088 / s1091     |    32 |    321 |      36529 |         201 |
    // | total |                   |   162 |   2099 |     184119 |       25041 |
    let october = (
        "claude-2026-10.jsonl",
        6,
        Tokens {
            input: 162,
            output: 2099,
            cache_read: 184_119,
            cache_write: 25_041,
        },
    );
    // | lines | message / request | input | output | cache read | cache write |
    // |-------|-------------------|------:|-------:|-----------:|------------:|
    // | 37-38 | s969 / s976       |     2 |   1042 |      42834 |       33205 |
    // | 50-51 | s1002 / s1005     |     2 |    657 |      76039 |        1680 |
    // | 56    | s1023 / s1026     |     2 |   1322 |      77719 |         752 |
    // | total |                   |     6 |   3021 |     196592 |       35637 |
    let november = (
        "claude-2026-11.jsonl",
        3,
        Tokens {
            input: 6,
            output: 3021,
            cache_read: 196_592,
            cache_write: 35_637,
        },
    );
    for (name, calls, tokens) in [august, october, november] {
        let row = claude(name);
        assert_eq!((row.calls, Tokens::of(&row)), (calls, tokens), "{name}");
    }
}

/// Codex writes the sum of what it used so far. Each sum counts with what it has more than the one before, and its input
/// without the part that came from the cache. Codex writes nothing of a cache that it filled.
#[test]
fn a_sum_of_codex_counts_with_what_it_has_more_than_the_last_one() {
    // Three tasks of a guardian, which another Session started.
    //
    // | line | task | total input | total cached | total output | input | cache read | output |
    // |------|------|------------:|-------------:|-------------:|------:|-----------:|-------:|
    // |   12 | s14  |       24349 |         3072 |           90 | 21277 |       3072 |     90 |
    // |   23 | s59  |       49175 |        27136 |          139 |   762 |      24064 |     49 |
    // |   33 | s66  |       74962 |        51712 |          178 |  1211 |      24576 |     39 |
    // | total|      |             |              |              | 23250 |      51712 |    178 |
    let guardian = (
        "codex-2026-07-guardian.jsonl",
        Tokens {
            input: 23_250,
            output: 178,
            cache_read: 51_712,
            cache_write: 0,
        },
    );
    // The one task of `codex exec`.
    //
    // | line | total input | total cached | total output | input | cache read | output |
    // |------|------------:|-------------:|-------------:|------:|-----------:|-------:|
    // |   19 |       25820 |        12288 |          106 | 13532 |      12288 |    106 |
    // |   26 |       55070 |        38016 |          260 |  3522 |      25728 |    154 |
    // |   32 |       84497 |        67200 |          348 |   243 |      29184 |     88 |
    // |   37 |      121506 |        96512 |          483 |  7697 |      29312 |    135 |
    // |   44 |      166551 |       133504 |          643 |  8053 |      36992 |    160 |
    // |   53 |      219808 |       178560 |          911 |  8201 |      45056 |    268 |
    // |   61 |      281017 |       231936 |         1040 |  7833 |      53376 |    129 |
    // |   70 |      351388 |       293120 |         1694 |  9187 |      61184 |    654 |
    // |   78 |      422436 |       363904 |         1872 |   264 |      70784 |    178 |
    // |   85 |      501780 |       434944 |         2007 |  8304 |      71040 |    135 |
    // |   89 |      589395 |       514304 |         2206 |  8255 |      79360 |    199 |
    // |   99 |      677663 |       601728 |         2531 |   844 |      87424 |    325 |
    // |  106 |      766437 |       689792 |         5644 |   710 |      88064 |   3113 |
    // | total|             |              |              | 76645 |     689792 |   5644 |
    let exec = (
        "codex-2026-12-exec.jsonl",
        Tokens {
            input: 76_645,
            output: 5644,
            cache_read: 689_792,
            cache_write: 0,
        },
    );
    // The one task of a subagent.
    //
    // | line | total input | total cached | total output | input | cache read | output |
    // |------|------------:|-------------:|-------------:|------:|-----------:|-------:|
    // |   20 |       28363 |        13440 |          762 | 14923 |      13440 |    762 |
    // |   27 |       57500 |        41728 |         1246 |   849 |      28288 |    484 |
    // |   33 |       87133 |        70784 |         1740 |   577 |      29056 |    494 |
    // | total|             |              |              | 16349 |      70784 |   1740 |
    let subagent = (
        "codex-2026-12-subagent.jsonl",
        Tokens {
            input: 16_349,
            output: 1740,
            cache_read: 70_784,
            cache_write: 0,
        },
    );
    for (name, tokens) in [guardian, exec, subagent] {
        assert_eq!(Tokens::of(&codex(name)), tokens, "{name}");
    }
}
