//! The turns that a Session is made of, where its source tells each of them by itself, as an export of Cursor does
//! (ADR 0100). Two exports may tell of the same turn, and the store remembers which row counts it.

use std::fmt;

use crate::instant::Instant;
use crate::json_output::sha256;
use crate::usage_row::{TokenCounts, UsageRow};

/// More turns than any Session has. A row with more of them does not say which ones it holds.
pub const MAX_TURNS_OF_A_ROW: usize = 65_536;

/// Says which turn it is, in each export that tells of it. Its text has 32 hexadecimal digits, in lower case.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub struct TurnKey([u8; 16]);

impl TurnKey {
    /// The key of the turn that `identity` tells apart from every other one.
    pub fn of(identity: &str) -> Self {
        let digest = sha256(identity);
        let mut key = [0; 16];
        key.copy_from_slice(&digest[..16]);
        Self(key)
    }

    /// Reads the text of a key, and no other spelling of it.
    pub fn parse(text: &str) -> Option<Self> {
        let mut key = [0; 16];
        hex::decode_to_slice(text, &mut key).ok()?;
        let key = Self(key);
        (key.to_string() == text).then_some(key)
    }
}

impl fmt::Display for TurnKey {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&hex::encode(self.0))
    }
}

/// One turn, as its source tells it.
#[derive(Clone, Debug, PartialEq)]
pub struct SourceTurn {
    pub key: TurnKey,
    pub at: Instant,
    pub model: String,
    pub tokens: TokenCounts,
    pub cost_actual: f64,
    pub cost_quota: f64,
}

/// A row, with the turns that it was made of. There are none when its source does not tell them.
#[derive(Clone, Debug, PartialEq)]
pub struct HeldRow {
    pub row: UsageRow,
    pub turns: Vec<SourceTurn>,
}

impl From<UsageRow> for HeldRow {
    fn from(row: UsageRow) -> Self {
        Self { row, turns: Vec::new() }
    }
}

/// How a source tells its turns.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct TurnRules {
    /// Of the way in which it makes their keys. The store does not compare keys of two versions.
    pub key_version: u32,
    /// How many milliseconds before its beginning a Session may have a turn.
    pub lead_ms: u64,
}

/// A row that a source gave when it knew a part of its turns, made again to find it in the store (ADR 0098).
#[derive(Clone, Debug, PartialEq)]
pub struct ReproducedRow {
    pub row: UsageRow,
    /// The one that has its turns now.
    pub held_by: UsageRow,
}

#[cfg(test)]
mod tests {
    use super::TurnKey;

    #[test]
    fn a_key_is_the_first_half_of_the_digest_of_its_identity() {
        // The start of what `createHash('sha256')` gives for it.
        const TEXT: &str = "7395e4f20724bd06b069412c02a04204";
        let key = TurnKey::of("2026-07-14T04:00:01.000Z|gpt-5|17|0|0.25");
        assert_eq!(key.to_string(), TEXT);
        assert_eq!(TurnKey::parse(TEXT), Some(key));
        for other in [
            "",
            &TEXT.replacen('7', "", 1),
            &format!("{TEXT}00"),
            &TEXT.to_uppercase(),
        ] {
            assert_eq!(TurnKey::parse(other), None, "{other}");
        }
    }
}
