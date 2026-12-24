//! What the work of a model would have cost at the published price of the day, in US dollars.
//!
//! The tables are the ones of `packages/report-core/src/pricing.ts`, with their sources and what they leave out.

mod tables;

use crate::instant::Instant;
use crate::model_identity::ModelIdentity;
use crate::usage_row::TokenCounts;

/// The price of a million tokens of each kind.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Rates {
    pub input: f64,
    pub output: f64,
    pub cache_read: f64,
    pub cache_write: f64,
}

const FREE: Rates = Rates {
    input: 0.0,
    output: 0.0,
    cache_read: 0.0,
    cache_write: 0.0,
};

impl Rates {
    #[expect(clippy::cast_precision_loss, reason = "JavaScript counts tokens in doubles")]
    pub fn cost(&self, tokens: &TokenCounts) -> f64 {
        (tokens.input as f64 * self.input
            + tokens.output as f64 * self.output
            + tokens.cache_read as f64 * self.cache_read
            + tokens.cache_write as f64 * self.cache_write)
            / 1_000_000.0
    }
}

/// One leg of a price that changes on a date.
struct Period {
    /// The first leg has none when the model was sold from the start at this price.
    from_ms: Option<i64>,
    rates: Rates,
    /// The price in the peak hours of DeepSeek, the only provider that has some.
    peak: Option<Rates>,
}

enum Price {
    Fixed(Rates),
    /// Ordered by date. The last one in effect counts, so an old Session keeps the price of its day.
    Dated(&'static [Period]),
}

/// DeepSeek kept these names of older models alive until then.
const DEEPSEEK_OLD_NAMES: [&str; 2] = ["deepseek-chat", "deepseek-reasoner"];
const DEEPSEEK_OLD_NAMES_END_MS: i64 = utc(2026, 7, 24, 15) + 59 * 60_000;

/// The published price of a model at a moment, or `None` when there is none.
pub fn rates_for(model: &str, at: Instant) -> Option<Rates> {
    let identity = ModelIdentity::parse(model);
    if DEEPSEEK_OLD_NAMES.contains(&identity.base_id.as_str()) {
        let is_alive = at.ms() < DEEPSEEK_OLD_NAMES_END_MS;
        return if is_alive {
            price_of("deepseek-v4-flash")?.at(at.ms())
        } else {
            None
        };
    }
    // OpenCode Zen has a changing list of free models, and says so in the name.
    let is_opencode = matches!(identity.provider_prefix.as_deref(), Some("opencode" | "opencode-go"));
    if is_opencode && identity.canonical_id.ends_with("-free") {
        return Some(FREE);
    }
    [&identity.canonical_id, &identity.base_id]
        .into_iter()
        .find_map(|id| price_of(id).or_else(|| price_of(without_snapshot(id))))?
        .at(at.ms())
}

impl Price {
    fn at(&self, epoch_ms: i64) -> Option<Rates> {
        match self {
            Self::Fixed(rates) => Some(*rates),
            Self::Dated(periods) => {
                let is_in_effect = |period: &&Period| period.from_ms.is_none_or(|from| from <= epoch_ms);
                let period = periods.iter().rfind(is_in_effect)?;
                Some(match period.peak {
                    Some(peak) if is_deepseek_peak(epoch_ms) => peak,
                    _ => period.rates,
                })
            }
        }
    }
}

fn price_of(name: &str) -> Option<Price> {
    let find = |name: &str| {
        let dated = tables::DATED.iter().find(|(id, _)| *id == name);
        let fixed = || tables::FIXED.iter().find(|(id, _)| *id == name);
        dated
            .map(|(_, periods)| Price::Dated(periods))
            .or_else(|| fixed().map(|(_, rates)| Price::Fixed(*rates)))
    };
    let alias = tables::ALIASES.iter().find(|(alias, _)| *alias == name);
    find(alias.map_or(name, |(_, id)| id))
}

/// Without the date that OpenAI (`-2026-01-31`) and Anthropic (`-20260131`) end the name of a snapshot with.
fn without_snapshot(id: &str) -> &str {
    let without = |id: &'_ str, pattern: &str| {
        let start = id.len().checked_sub(pattern.len())?;
        let matches = id
            .get(start..)?
            .chars()
            .zip(pattern.chars())
            .all(|(character, expected)| {
                if expected == '#' {
                    character.is_ascii_digit()
                } else {
                    character == expected
                }
            });
        matches.then_some(start)
    };
    let id = without(id, "-20##-##-##").and_then(|end| id.get(..end)).unwrap_or(id);
    without(id, "-20######").and_then(|end| id.get(..end)).unwrap_or(id)
}

/// Monday to Friday, from 1:00 to 4:00 and from 6:00 to 10:00 UTC. The public holidays of China have no peak hours,
/// but are not known here.
fn is_deepseek_peak(epoch_ms: i64) -> bool {
    const HOUR_MS: i64 = 3_600_000;
    let hour = epoch_ms.rem_euclid(24 * HOUR_MS) / HOUR_MS;
    // 1970 began on a Thursday.
    let days_since_monday = (epoch_ms.div_euclid(24 * HOUR_MS) + 3).rem_euclid(7);
    days_since_monday < 5 && ((1..4).contains(&hour) || (6..10).contains(&hour))
}

/// The start of an hour in UTC, for the dates of the tables: 1970 and later.
const fn utc(year: i64, month: i64, day: i64, hour: i64) -> i64 {
    // The year begins in March, so that the leap day is its last.
    let (year, month) = if month > 2 {
        (year, month - 3)
    } else {
        (year - 1, month + 9)
    };
    let days = 365 * year + year / 4 - year / 100 + year / 400 + (153 * month + 2) / 5 + day - 719_469;
    (days * 24 + hour) * 3_600_000
}

#[cfg(test)]
mod tests {
    use std::collections::HashSet;

    use super::{tables, utc};
    use crate::instant::Instant;

    #[test]
    fn the_dates_of_the_tables_are_the_ones_they_say() {
        for (epoch_ms, text) in [
            (utc(1970, 1, 1, 0), "1970-01-01T00:00:00.000Z"),
            (utc(2026, 8, 16, 16), "2026-08-16T16:00:00.000Z"),
            (utc(2027, 1, 12, 0), "2027-01-12T00:00:00.000Z"),
            (utc(2028, 2, 29, 5), "2028-02-29T05:00:00.000Z"),
            (super::DEEPSEEK_OLD_NAMES_END_MS, "2026-07-24T15:59:00.000Z"),
        ] {
            assert_eq!(Instant::from_ms(epoch_ms).unwrap().to_string(), text);
        }
    }

    #[test]
    fn every_name_is_in_the_tables_once_and_every_alias_has_a_price() {
        let priced: Vec<&str> = tables::FIXED
            .iter()
            .map(|(id, _)| *id)
            .chain(tables::DATED.iter().map(|(id, _)| *id))
            .collect();
        let names: HashSet<&str> = priced.iter().copied().collect();
        assert_eq!(names.len(), priced.len());
        let aliases: HashSet<&str> = tables::ALIASES.iter().map(|(alias, _)| *alias).collect();
        assert_eq!(aliases.len(), tables::ALIASES.len());
        for (alias, id) in tables::ALIASES {
            assert!(names.contains(id) && !names.contains(alias), "{alias}");
        }
        for (id, periods) in tables::DATED {
            assert!(periods.is_sorted_by_key(|period| period.from_ms), "{id}");
        }
    }
}
