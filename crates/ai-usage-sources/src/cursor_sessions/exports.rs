//! The exports of its usage that Cursor gives a person: a CSV with a line for each request to a model. The Rust
//! counterpart of `cursor-csv.ts` in `packages/local-collectors`.
//!
//! The file comes from a person, so a cell of it can hold anything. No text of a cell goes into a warning.

use std::collections::HashSet;
use std::fmt::Display;
use std::fs::Metadata;
use std::mem;
use std::path::{Path, PathBuf};
use std::sync::{Arc, LazyLock};

use ai_usage_domain::instant::Instant;
use ai_usage_domain::json_output::stringify;
use ai_usage_domain::pricing::rates_for;
use ai_usage_domain::quota::instant::{instant_ms, instant_ms_in};
use ai_usage_domain::source_turn::{SourceTurn, TurnKey};
use ai_usage_domain::text::trimmed;
use ai_usage_domain::usage_row::{MAX_EXACT_INTEGER, TokenCounts};
use jiff::tz::TimeZone;
use regex::Regex;
use serde_json::Value;
use tokio_util::sync::CancellationToken;

use super::CursorExports;
use crate::input::{database_path, list};
use crate::jsonl::{ReadLimits, read_records};
use crate::pattern::pattern;
use crate::warning::CollectionWarning;

const LIMITS: ReadLimits = ReadLimits {
    file_bytes: 64 * 1024 * 1024,
    archive_content_bytes: 64 * 1024 * 1024,
    record_bytes: 32 * 1024 * 1024,
};
/// The columns that an export must have, spelled like this. There are others, which change from month to month.
const COLUMNS: [&str; 9] = [
    "Date",
    "User",
    "Kind",
    "Model",
    "Input (w/ Cache Write)",
    "Input (w/o Cache Write)",
    "Cache Read",
    "Output Tokens",
    "Cost",
];

/// Where they are in a line.
type Columns = [usize; COLUMNS.len()];

/// One request, and its price.
#[derive(Debug)]
pub(super) struct Turn {
    pub(super) source: SourceTurn,
    /// At the published prices of its day. Zero when there are none.
    pub(super) cost_approx: f64,
    pub(super) is_cost_known: bool,
    pub(super) path: Arc<str>,
}

pub(super) struct ExportFile {
    pub(super) path: PathBuf,
    /// In the order of its lines, which need not be the one of their dates.
    pub(super) turns: Vec<Arc<Turn>>,
}

#[derive(Default)]
pub(super) struct Exports {
    /// In the order in which they were read.
    pub(super) files: Vec<ExportFile>,
    pub(super) missing: Vec<PathBuf>,
    /// Lines that make no sense.
    pub(super) refused_lines: u64,
}

impl Exports {
    /// Reads all of them. When one cannot be read, or is no export, none is used.
    pub(super) fn read(
        wanted: &CursorExports,
        zone: &TimeZone,
        cancellation: &CancellationToken,
    ) -> Result<Self, CollectionWarning> {
        let CursorExports {
            files, directory, user, ..
        } = wanted;
        let mut exports = Self::default();
        let mut paths = files.clone();
        if let Some(directory) = directory {
            if directory.exists() {
                paths.extend(exports_in(directory)?);
            } else {
                exports.missing.push(directory.clone());
            }
        }
        for path in paths {
            if !path.exists() {
                exports.missing.push(path);
                continue;
            }
            let mut lines = Lines {
                user: user.as_deref().filter(|user| !user.is_empty()),
                zone,
                path: path.display().to_string().into(),
                columns: None,
                turns: Vec::new(),
                refused: 0,
            };
            let unusable = |why: &dyn Display| warning("parseCursorCsv", &path, why);
            // Its directory may be a link, as may any other that leads to it. The file itself may not.
            let real = database_path(&path).map_err(|error| unusable(&error))?;
            read_records(&real, LIMITS, cancellation, |line| lines.read(line))
                .map_err(|error| unusable(&error.fault))?;
            if let Some(Err(missing)) = &lines.columns {
                return Err(unusable(&format_args!("the columns {missing} are missing")));
            }
            exports.refused_lines += lines.refused;
            exports.files.push(ExportFile {
                turns: lines.turns,
                path,
            });
        }
        Ok(exports)
    }
}

/// The exports that lie in a directory itself.
fn exports_in(directory: &Path) -> Result<Vec<PathBuf>, CollectionWarning> {
    let entries = list(directory).map_err(|fault| {
        let error = fault.at(directory);
        warning(error.listing_step(), directory, &error.fault)
    })?;
    let is_export = |(name, metadata): &(String, Metadata)| {
        let extension = name.len().checked_sub(4).and_then(|start| name.get(start..));
        !metadata.is_dir() && extension.is_some_and(|extension| extension.eq_ignore_ascii_case(".csv"))
    };
    let exports = entries.into_iter().filter(is_export);
    Ok(exports.map(|(name, _)| directory.join(name)).collect())
}

fn warning(operation: &'static str, path: &Path, why: &dyn Display) -> CollectionWarning {
    CollectionWarning {
        operation,
        detail: format!("the exports of Cursor: {}: {why}", path.display()),
        ..CollectionWarning::default()
    }
}

/// Reads a file line by line.
struct Lines<'a> {
    user: Option<&'a str>,
    zone: &'a TimeZone,
    path: Arc<str>,
    /// What its first line says, or which ones it lacks.
    columns: Option<Result<Columns, String>>,
    turns: Vec<Arc<Turn>>,
    refused: u64,
}

/// What a line tells.
enum Line {
    Turn(Turn),
    /// Something that does not count here: somebody else asked, or no token was used.
    Nothing,
    Nonsense,
}

impl Lines<'_> {
    fn read(&mut self, line: &str) {
        if line.is_empty() {
            return;
        }
        let cells = cells(line);
        match &self.columns {
            None => self.columns = Some(columns(&cells)),
            Some(Err(_)) => {}
            Some(Ok(columns)) => match self.line(columns, &cells) {
                Line::Turn(turn) => self.turns.push(Arc::new(turn)),
                Line::Nothing => {}
                Line::Nonsense => self.refused += 1,
            },
        }
    }

    fn line(&self, columns: &Columns, cells: &[String]) -> Line {
        // A line may end early.
        let [date, user, kind, model, cache_write, input, cache_read, output, cost] =
            columns.map(|column| cells.get(column).map_or("", String::as_str));
        if self.user.is_some_and(|wanted| wanted != user) {
            return Line::Nothing;
        }
        // For JavaScript a date ends at a zero byte, which a disk may have put there.
        let date = date.split_once('\0').map_or(date, |(date, _)| date);
        let at = instant_ms_in(date, self.zone).or_else(|| loose_date(date, self.zone));
        let Some(at) = at.and_then(Instant::from_ms) else {
            return Line::Nonsense;
        };
        let counts = [input, output, cache_read, cache_write].map(count);
        let [Some(input), Some(output), Some(cache_read), Some(cache_write)] = counts else {
            return Line::Nonsense;
        };
        let tokens = TokenCounts {
            input,
            output,
            cache_read,
            cache_write,
        };
        match tokens.total() {
            0 => return Line::Nothing,
            1..=MAX_EXACT_INTEGER => {}
            // One of them alone may be too large as well.
            _ => return Line::Nonsense,
        }
        let Some(cost) = dollars(cost) else {
            return Line::Nonsense;
        };
        let model = match trimmed(model) {
            "" => "cursor",
            model => model,
        };
        // Other kinds say a cost that nobody paid.
        let cost_of = |wanted| if kind == wanted { cost } else { 0.0 };
        let (cost_actual, cost_quota) = (cost_of("On-Demand"), cost_of("Included"));
        let rates = rates_for(model, at);
        Line::Turn(Turn {
            source: SourceTurn {
                key: key(at, model, tokens.total(), cost_actual, cost_quota),
                at,
                model: model.to_owned(),
                tokens,
                cost_actual,
                cost_quota,
            },
            cost_approx: rates.map_or(0.0, |rates| rates.cost(&tokens)),
            is_cost_known: rates.is_some(),
            path: Arc::clone(&self.path),
        })
    }
}

/// What JavaScript makes of a text that is no whole date. The last one of a file may be cut, and in a line that was cut a
/// count, a cost or a model may stand in its place. A year or a month is in UTC. In another text the numbers are a day of
/// `zone`: its month, day and year, or its year first when the first one is no day. What is missing is a one, which for the
/// year is 2001. Words may only stand before the numbers. In such a text JavaScript also reads times, offsets, names of
/// months, years before the first one and comments in parentheses. Here it is no date when it has one of them.
fn loose_date(text: &str, zone: &TimeZone) -> Option<i64> {
    static NUMBERS: LazyLock<Regex> = LazyLock::new(|| {
        // What may follow a number. Any character from `A` on is one of a word.
        let marks = r"\.?-?[^()+\-0-:A-\u{10ffff}]*";
        pattern(&format!(
            r"^(?:[^(\d]*[^(\dA-\u{{10ffff}}])?(\d+){marks}(?:(\d+){marks}(?:(\d+){marks})?)?$"
        ))
    });
    static EARLY_YEAR_OR_MONTH: LazyLock<Regex> = LazyLock::new(|| {
        pattern(r"(?i)^-\d{6}(?:[^\d]|$)|(?:^|[^a-z])(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)")
    });
    let whole = |rest| instant_ms(&format!("{text}{rest}"));
    if let Some(at) = whole("-01-01").or_else(|| whole("-01")) {
        return Some(at);
    }
    if EARLY_YEAR_OR_MONTH.is_match(text) {
        return None;
    }
    let found = NUMBERS.captures(text)?;
    let number = |place| found.get(place).map_or(Some(1), |number| number.as_str().parse().ok());
    let (first, second, third): (i64, i64, i64) = (number(1)?, number(2)?, number(3)?);
    let (year, month, day) = if (1..=31).contains(&first) {
        (third, first, second)
    } else {
        (first, second, third)
    };
    let year = match year {
        0..=49 => 2000 + year,
        50..=99 => 1900 + year,
        _ => year,
    };
    // The one of a zone ends in 9999, and every calendar repeats itself after 400 years.
    let repeated = (year - 9600).max(0) / 400;
    let day = format!("{:04}-{month:02}-{day:02}T00:00", year - repeated * 400);
    instant_ms_in(&day, zone)?.checked_add(repeated.checked_mul(146_097 * 86_400_000)?)
}

/// Two exports that tell of one request say the same of it here. Whoever changes this makes every record of the store one
/// of another version: see [`KEY_VERSION`](super::KEY_VERSION).
fn key(at: Instant, model: &str, tokens: u64, cost_actual: f64, cost_quota: f64) -> TurnKey {
    let [cost_actual, cost_quota] = [cost_actual, cost_quota].map(|cost| stringify(&Value::from(cost)));
    TurnKey::of(&format!("{at}|{model}|{tokens}|{cost_actual}|{cost_quota}"))
}

/// Cuts a line at its commas. Between two quotes a comma is one of the text, and two quotes are one. No text goes on in the
/// next line.
fn cells(line: &str) -> Vec<String> {
    let mut cells = Vec::new();
    let mut cell = String::new();
    let mut is_quoted = false;
    let mut characters = line.chars().peekable();
    while let Some(character) = characters.next() {
        match character {
            '"' if is_quoted && characters.next_if_eq(&'"').is_some() => cell.push('"'),
            '"' => is_quoted = !is_quoted,
            ',' if !is_quoted => cells.push(mem::take(&mut cell)),
            _ => cell.push(character),
        }
    }
    cells.push(cell);
    cells
}

/// Where the columns are. Of two with one name, the last one counts. When some are missing, these are their names.
fn columns(first_line: &[String]) -> Result<Columns, String> {
    let places = COLUMNS.map(|name| first_line.iter().rposition(|cell| cell == name));
    let missing: Vec<&str> = COLUMNS
        .into_iter()
        .zip(places)
        .filter_map(|(name, place)| place.is_none().then_some(name))
        .collect();
    if missing.is_empty() {
        Ok(places.map(Option::unwrap_or_default))
    } else {
        Err(missing.join(", "))
    }
}

/// A number of tokens, with or without a comma before each three digits. Nothing is none.
fn count(cell: &str) -> Option<u64> {
    let text = trimmed(cell);
    if text.is_empty() {
        return Some(0);
    }
    let mut groups = text.split(',');
    let first = groups.next().filter(|first| are_digits(first))?;
    let mut digits = first.to_owned();
    for group in groups {
        if first.len() > 3 || group.len() != 3 || !are_digits(group) {
            return None;
        }
        digits.push_str(group);
    }
    digits.parse().ok()
}

/// An amount, with or without the sign before it. Nothing is none.
fn dollars(cell: &str) -> Option<f64> {
    let text = trimmed(cell);
    if text.is_empty() {
        return Some(0.0);
    }
    let amount = text.strip_prefix('$').unwrap_or(text);
    let is_amount = match amount.split_once('.') {
        Some((whole, cents)) => are_digits(whole) && are_digits(cents),
        None => are_digits(amount),
    };
    let amount = is_amount.then(|| amount.parse().ok()).flatten();
    amount.filter(|amount: &f64| amount.is_finite())
}

fn are_digits(text: &str) -> bool {
    !text.is_empty() && text.bytes().all(|byte| byte.is_ascii_digit())
}

/// Each request once, as the first of these files that tells of it has it, in the order of their dates.
pub(super) fn merged<'a>(files: impl IntoIterator<Item = &'a [Arc<Turn>]>) -> Vec<Arc<Turn>> {
    let mut seen = HashSet::new();
    let mut turns: Vec<Arc<Turn>> = files
        .into_iter()
        .flatten()
        .filter(|turn| seen.insert(turn.source.key))
        .cloned()
        .collect();
    turns.sort_by_key(|turn| turn.source.at);
    turns
}

#[cfg(test)]
mod tests {
    use super::*;

    /// All of them are dates for JavaScript. The kept homes hold what is one here as well.
    #[test]
    fn some_dates_of_javascript_are_none() {
        for text in [
            "Mar 5",
            "5 March 2026",
            "nova-2",
            "5Z",
            "1/2/2026 8:30",
            "-038564,1/7",
            "1(2",
            "(1)2",
        ] {
            assert_eq!(loose_date(text, &TimeZone::UTC), None, "{text}");
        }
    }
}
