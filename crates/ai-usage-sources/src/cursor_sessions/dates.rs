//! Dates as `new Date(text)` reads them in the TypeScript application, however a person or a spreadsheet wrote them.
//!
//! Bun does not use the rule of JavaScriptCore but the one of V8, and this is that rule. A text in ISO 8601 is read as
//! such. In any other one each number is a part of the time, of the offset or of the day, as the marks beside it say.
//! Its month may have a name. Of other words only those before the first number are allowed, and what is in parentheses
//! counts for nothing.

use std::borrow::Cow;
use std::ops::RangeInclusive;

use ai_usage_domain::quota::instant::{instant_ms, instant_ms_in};
use jiff::tz::TimeZone;

const MONTHS: [&[u8; 3]; 12] = [
    b"jan", b"feb", b"mar", b"apr", b"may", b"jun", b"jul", b"aug", b"sep", b"oct", b"nov", b"dec",
];
/// The digits that count of a number, without the zeros before them.
const SIGNIFICANT_DIGITS: usize = 9;
/// Every calendar repeats itself after so many years.
const CYCLE_YEARS: i64 = 400;
const CYCLE_MS: i64 = 146_097 * 86_400_000;

/// The milliseconds from 1970 to this date. One that does not say how far it is from UTC is one of `zone`, unless it is
/// a year, a month or a day alone in ISO 8601. `None` for what is no date. It may be further away than a JavaScript
/// date can be.
pub(super) fn date_ms(text: &str, zone: &TimeZone) -> Option<i64> {
    let text = with_plain_spaces(text);
    let written = Written::read(&mut Tokens::of(text.as_bytes()))?;
    let (year, month, day) = written.day()?;
    let [hour, minute, second, ms] = written.time()?;
    // The years that a zone is asked about have four digits. Before the first one and after the last one its rules are
    // the ones of the same year of another cycle.
    let cycles = match year {
        0..9600 => 0,
        9600.. => (year - 9200) / CYCLE_YEARS,
        _ => year.div_euclid(CYCLE_YEARS),
    };
    let year = year - cycles * CYCLE_YEARS;
    let local = format!("{year:04}-{month:02}-{day:02}T{hour:02}:{minute:02}:{second:02}.{ms:03}");
    let at = match written.offset.seconds()? {
        Some(seconds) => instant_ms(&format!("{local}Z"))? - seconds * 1000,
        None => instant_ms_in(&local, zone)?,
    };
    at.checked_add(cycles.checked_mul(CYCLE_MS)?)
}

/// Spreadsheets put other spaces than the plain one into a time.
fn with_plain_spaces(text: &str) -> Cow<'_, str> {
    if text.is_ascii() {
        return Cow::Borrowed(text);
    }
    // JavaScript holds a text in one of two ways, and looks for a vertical tab only in the one for all characters.
    let is_wide = text.chars().any(|character| character > '\u{ff}');
    let is_space = |character| match character {
        '\u{b}' => is_wide,
        '\u{a0}' | '\u{1680}' | '\u{2000}'..='\u{200a}' | '\u{202f}' | '\u{205f}' | '\u{3000}' | '\u{feff}' => true,
        _ => false,
    };
    Cow::Owned(text.replace(is_space, " "))
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum Token {
    /// A zero byte ends a text as well.
    End,
    Number(Number),
    /// One that is written before an offset, or a hyphen.
    Sign(i64),
    Colon,
    Point,
    /// A parenthesis that closes nothing.
    Closing,
    Word(Word),
    Space,
    /// A comment in parentheses, or any other character.
    Other,
}

#[derive(Clone, Copy, Debug, PartialEq)]
struct Number {
    value: i64,
    /// With the zeros before it.
    digits: usize,
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum Word {
    /// Any word that begins like the name of a month.
    Month(i64),
    /// The hours from midnight to the half of the day that it names.
    Half(i64),
    /// The hours that a zone is ahead of UTC.
    Zone(i64),
    /// `Z`, which is a zone as well.
    Zulu,
    /// `T`, which stands before a time.
    Time,
    Unknown,
}

impl Number {
    /// What it says behind the point of a second.
    fn as_ms(self) -> i64 {
        match self.digits {
            1 => self.value * 100,
            2 => self.value * 10,
            digits => (3..digits.min(SIGNIFICANT_DIGITS)).fold(self.value, |value, _| value / 10),
        }
    }
}

impl Word {
    fn of(text: &[u8]) -> Self {
        let mut start = [0; 3];
        for (lower, byte) in start.iter_mut().zip(text) {
            *lower = byte | 0x20;
        }
        if let Some(month) = (1..).zip(MONTHS).find(|(_, name)| **name == start) {
            return Self::Month(month.0);
        }
        // Only a month may have a longer name.
        if text.len() > start.len() {
            return Self::Unknown;
        }
        match &start {
            b"am\0" => Self::Half(0),
            b"pm\0" => Self::Half(12),
            b"z\0\0" => Self::Zulu,
            b"ut\0" | b"utc" | b"gmt" => Self::Zone(0),
            b"edt" => Self::Zone(-4),
            b"est" | b"cdt" => Self::Zone(-5),
            b"cst" | b"mdt" => Self::Zone(-6),
            b"mst" | b"pdt" => Self::Zone(-7),
            b"pst" => Self::Zone(-8),
            b"t\0\0" => Self::Time,
            _ => Self::Unknown,
        }
    }
}

/// The tokens of a text, of which the next one is known.
struct Tokens<'a> {
    rest: &'a [u8],
    next: Token,
}

impl<'a> Tokens<'a> {
    fn of(text: &'a [u8]) -> Self {
        let mut tokens = Self {
            rest: text,
            next: Token::End,
        };
        tokens.take();
        tokens
    }

    fn take(&mut self) -> Token {
        let (next, length) = scan(self.rest);
        self.rest = self.rest.get(length..).unwrap_or_default();
        std::mem::replace(&mut self.next, next)
    }

    fn skip(&mut self, token: Token) -> bool {
        let is_next = self.next == token;
        if is_next {
            self.take();
        }
        is_next
    }

    /// Takes the next token when it is such a number.
    fn number(&mut self, is_wanted: impl Fn(Number) -> bool) -> Option<Number> {
        let Token::Number(number) = self.next else {
            return None;
        };
        is_wanted(number).then(|| {
            self.take();
            number
        })
    }

    /// Takes a number of two digits that is one of those.
    fn two_digits(&mut self, wanted: RangeInclusive<i64>) -> Option<i64> {
        let number = self.number(|number| number.digits == 2 && wanted.contains(&number.value));
        number.map(|number| number.value)
    }
}

/// The first token of a text, and how many bytes it has.
fn scan(text: &[u8]) -> (Token, usize) {
    let while_all = |is_part: fn(&u8) -> bool| text.iter().take_while(|byte| is_part(byte)).count();
    let token = match text.first() {
        None | Some(0) => Token::End,
        Some(b'0'..=b'9') => {
            let digits = while_all(u8::is_ascii_digit);
            let value = text.iter().take(digits).skip_while(|digit| **digit == b'0');
            let value = value.take(SIGNIFICANT_DIGITS);
            let value = value.fold(0, |value, digit| value * 10 + i64::from(digit - b'0'));
            return (Token::Number(Number { value, digits }), digits);
        }
        // These are bytes of UTF-8 here, so no letter of any alphabet is missing.
        Some(b'A'..) => {
            let length = while_all(|byte| *byte >= b'A');
            let word = text.get(..length).unwrap_or_default();
            return (Token::Word(Word::of(word)), length);
        }
        Some(b'(') => return (Token::Other, comment(text)),
        Some(b')') => Token::Closing,
        Some(b':') => Token::Colon,
        Some(b'.') => Token::Point,
        Some(b'+') => Token::Sign(1),
        Some(b'-') => Token::Sign(-1),
        Some(byte) if byte.is_ascii_whitespace() => Token::Space,
        Some(_) => Token::Other,
    };
    (token, 1)
}

/// How long the comment is that a text begins with. There may be others in it, and the last one may have no end.
fn comment(text: &[u8]) -> usize {
    let mut depth = 0_usize;
    for (place, byte) in text.iter().enumerate() {
        match byte {
            b'(' => depth += 1,
            b')' => depth -= 1,
            0 => return place,
            _ => {}
        }
        if depth == 0 {
            return place + 1;
        }
    }
    text.len()
}

/// Up to so many numbers, in the order in which they are written.
#[derive(Debug)]
struct Parts<const MOST: usize> {
    values: [i64; MOST],
    count: usize,
}

impl<const MOST: usize> Parts<MOST> {
    /// `missing` stands for each one that is not written.
    fn new(missing: i64) -> Self {
        Self {
            values: [missing; MOST],
            count: 0,
        }
    }

    fn add(&mut self, value: i64) -> Option<()> {
        *self.values.get_mut(self.count)? = value;
        self.count += 1;
        Some(())
    }
}

/// How far a time is from UTC.
#[derive(Debug, Default)]
struct Offset {
    sign: Option<i64>,
    hour: Option<i64>,
    minute: Option<i64>,
}

impl Offset {
    fn of_hours(hours: i64) -> Self {
        Self {
            sign: Some(if hours < 0 { -1 } else { 1 }),
            hour: Some(hours.abs()),
            minute: Some(0),
        }
    }

    fn is_utc(&self) -> bool {
        (self.hour, self.minute) == (Some(0), Some(0))
    }

    /// Whether this is what stands behind `+01:`.
    fn lacks(&self, minute: i64) -> bool {
        self.hour.is_some() && self.minute.is_none() && minute < 60
    }

    /// `Some(None)` when the text does not say it, and `None` when it says too much.
    fn seconds(&self) -> Option<Option<i64>> {
        let Some(sign) = self.sign else {
            return Some(None);
        };
        let seconds = self.hour.unwrap_or(0) * 3600 + self.minute.unwrap_or(0) * 60;
        // They are counted with 32 bits there, and so begin again at zero.
        let seconds = i32::try_from(seconds.rem_euclid(1 << 32)).ok()?;
        Some(Some(sign * i64::from(seconds)))
    }
}

/// What a text says.
#[derive(Debug)]
struct Written {
    is_iso: bool,
    day: Parts<3>,
    month: Option<i64>,
    /// An hour, a minute, a second and a millisecond.
    time: Parts<4>,
    half: Option<i64>,
    offset: Offset,
}

impl Written {
    fn read(tokens: &mut Tokens<'_>) -> Option<Self> {
        let mut written = Self {
            is_iso: false,
            day: Parts::new(1),
            month: None,
            time: Parts::new(0),
            half: None,
            offset: Offset::default(),
        };
        let mut token = written.iso(tokens)?;
        let mut has_number = written.day.count > 0;
        loop {
            match token {
                Token::End => return Some(written),
                Token::Number(number) => {
                    has_number = true;
                    written.number(number.value, tokens)?;
                }
                Token::Word(word) => written.word(word, has_number, tokens)?,
                Token::Sign(sign) if written.offset.is_utc() || written.time.count > 0 => {
                    has_number = true;
                    written.offset = Offset {
                        sign: Some(sign),
                        ..offset(tokens)?
                    };
                }
                Token::Sign(_) | Token::Closing if has_number => return None,
                Token::Sign(_) | Token::Closing | Token::Colon | Token::Point | Token::Space | Token::Other => {}
            }
            token = tokens.take();
        }
    }

    /// Reads a text in ISO 8601, or the numbers of the day that it has in common with one. Returns the first token
    /// after them. After a `T` there is no other way to go on.
    fn iso(&mut self, tokens: &mut Tokens<'_>) -> Option<Token> {
        if let Token::Sign(sign) = tokens.next {
            let sign_token = tokens.take();
            let Some(year) = tokens.number(|number| number.digits == 6) else {
                return Some(sign_token);
            };
            // There is no such year, and its number is gone.
            if sign < 0 && year.value == 0 {
                return Some(sign_token);
            }
            self.day.add(sign * year.value)?;
        } else if let Some(year) = tokens.number(|number| number.digits == 4) {
            self.day.add(year.value)?;
        } else {
            return Some(tokens.take());
        }
        for wanted in [1..=12, 1..=31] {
            if !tokens.skip(Token::Sign(-1)) {
                break;
            }
            let Some(part) = tokens.two_digits(wanted) else {
                return Some(tokens.take());
            };
            self.day.add(part)?;
        }
        if tokens.skip(Token::Word(Word::Time)) {
            self.iso_time(tokens)?;
        } else if tokens.next == Token::End {
            self.offset = Offset::of_hours(0);
        } else {
            return Some(tokens.take());
        }
        self.is_iso = true;
        Some(Token::End)
    }

    fn iso_time(&mut self, tokens: &mut Tokens<'_>) -> Option<()> {
        let hour = tokens.two_digits(0..=24)?;
        // The midnight that ends the day.
        let is_last = hour == 24;
        let sixtieth = if is_last { 0..=0 } else { 0..=59 };
        self.time.add(hour)?;
        if !tokens.skip(Token::Colon) {
            return None;
        }
        self.time.add(tokens.two_digits(sixtieth.clone())?)?;
        if tokens.skip(Token::Colon) {
            self.time.add(tokens.two_digits(sixtieth)?)?;
            if tokens.skip(Token::Point) {
                let fraction = tokens.number(|number| !is_last || number.value == 0)?;
                self.time.add(fraction.as_ms())?;
            }
        }
        if tokens.skip(Token::Word(Word::Zulu)) {
            self.offset = Offset::of_hours(0);
        } else if let Token::Sign(sign) = tokens.next {
            tokens.take();
            let (hour, minute) = if let Some(both) = tokens.number(|number| number.digits == 4) {
                (both.value / 100, both.value % 100)
            } else {
                let hour = tokens.two_digits(0..=23)?;
                if !tokens.skip(Token::Colon) {
                    return None;
                }
                (hour, tokens.two_digits(0..=59)?)
            };
            if hour > 23 || minute > 59 {
                return None;
            }
            self.offset = Offset {
                sign: Some(sign),
                hour: Some(hour),
                minute: Some(minute),
            };
        }
        (tokens.next == Token::End).then_some(())
    }

    /// Finds the place of a number in a text that is not ISO 8601.
    fn number(&mut self, value: i64, tokens: &mut Tokens<'_>) -> Option<()> {
        if tokens.skip(Token::Colon) {
            if !tokens.skip(Token::Colon) {
                self.time.add(value)?;
                tokens.skip(Token::Point);
                return Some(());
            }
            // `13::` is the whole hour.
            if self.time.count > 0 {
                return None;
            }
            self.time.add(value)?;
            return self.time.add(0);
        }
        // A point after any other number separates it from the next one.
        let has_point = tokens.skip(Token::Point);
        if has_point && self.lacks(value) {
            self.time.add(value)?;
            let fraction = tokens.number(|_| true)?;
            self.end_time(fraction.as_ms());
            return Some(());
        }
        if self.offset.lacks(value) {
            self.offset.minute = Some(value);
            return Some(());
        }
        if self.lacks(value) {
            self.end_time(value);
            return matches!(
                tokens.next,
                Token::End | Token::Space | Token::Word(Word::Zulu) | Token::Sign(_)
            )
            .then_some(());
        }
        self.day.add(value)?;
        tokens.skip(Token::Sign(-1));
        Some(())
    }

    /// Whether the time that has begun goes on with this number.
    fn lacks(&self, value: i64) -> bool {
        match self.time.count {
            1 | 2 => value < 60,
            3 => value < 1000,
            _ => false,
        }
    }

    /// Puts the last number of the time in its place, if there is one left. What is missing then is zero.
    fn end_time(&mut self, value: i64) {
        if self.time.add(value).is_some() {
            self.time.count = self.time.values.len();
        }
    }

    fn word(&mut self, word: Word, has_number: bool, tokens: &mut Tokens<'_>) -> Option<()> {
        match word {
            Word::Half(hours) if self.time.count > 0 => self.half = Some(hours),
            Word::Month(month) => {
                self.month = Some(month);
                tokens.skip(Token::Sign(-1));
            }
            Word::Zone(hours) if has_number => self.offset = Offset::of_hours(hours),
            Word::Zulu if has_number => self.offset = Offset::of_hours(0),
            // It has to end before the first number.
            Word::Half(_) | Word::Zone(_) | Word::Zulu | Word::Time | Word::Unknown => {
                if has_number || matches!(tokens.next, Token::Number(_)) {
                    return None;
                }
            }
        }
        Some(())
    }

    /// Its year, month and day. The day may be one that the month does not have, and is then one of the next month.
    fn day(&self) -> Option<(i64, i64, i64)> {
        if self.day.count == 0 {
            return None;
        }
        let [first, second, third] = self.day.values;
        let is_day = |number| (1..=31).contains(&number);
        let (year, month, day) = match self.month {
            Some(month) if is_day(first) => (second, month, first),
            Some(month) => (first, month, second),
            None if !self.is_iso && is_day(first) => (third, first, second),
            None => (first, second, third),
        };
        let year = match year {
            0..=49 if !self.is_iso => 2000 + year,
            50..=99 if !self.is_iso => 1900 + year,
            _ => year,
        };
        ((1..=12).contains(&month) && is_day(day)).then_some((year, month, day))
    }

    fn time(&self) -> Option<[i64; 4]> {
        let [mut hour, minute, second, ms] = self.time.values;
        if let Some(half) = self.half {
            if hour > 12 {
                return None;
            }
            hour = hour % 12 + half;
        }
        let is_time = hour < 24 && minute < 60 && second < 60 && ms < 1000;
        // The midnight that ends the day.
        (is_time || (hour, minute, second, ms) == (24, 0, 0, 0)).then_some([hour, minute, second, ms])
    }
}

/// Reads what stands behind the sign of an offset. Of `+01:30` this is the hour: the minute comes as a number of its
/// own.
fn offset(tokens: &mut Tokens<'_>) -> Option<Offset> {
    let Number { value, digits } = tokens.number(|_| true).unwrap_or(Number { value: 0, digits: 0 });
    let (hour, minute) = match digits {
        _ if tokens.next == Token::Colon => (value, None),
        1 | 2 => (value, Some(0)),
        3 | 4 => (value / 100, Some(value % 100)),
        _ => return None,
    };
    Some(Offset {
        sign: None,
        hour: Some(hour),
        minute,
    })
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used, reason = "a test that stops says where")]

    use std::path::Path;
    use std::process::Command;

    use serde::Deserialize;

    use super::*;

    /// A date without a zone is one of the machine, and each text is read in these.
    #[derive(Deserialize)]
    struct Recorded {
        zones: Vec<String>,
        dates: Vec<(String, Vec<Option<i64>>)>,
    }

    /// The texts that are another date here, or one in only one of both.
    fn differences(recorded: &str) -> (usize, Vec<String>) {
        const LONGEST_MS: i64 = 8_640_000_000_000_000;
        let recorded: Recorded = serde_json::from_str(recorded).unwrap();
        let zones = recorded.zones.iter().map(|name| TimeZone::get(name).unwrap());
        let zones: Vec<TimeZone> = zones.collect();
        let read = |text: &str| -> Vec<Option<i64>> {
            let read = zones.iter().map(|zone| date_ms(text, zone));
            read.map(|at| at.filter(|at| at.abs() <= LONGEST_MS)).collect()
        };
        let differences = recorded.dates.iter().filter_map(|(text, expected)| {
            let found = read(text);
            (found != *expected).then(|| format!("{text:?} is {found:?}, not {expected:?}"))
        });
        (recorded.dates.len(), differences.collect())
    }

    #[test]
    fn dates_are_read_as_the_typescript_application_reads_them() {
        let (count, differences) = differences(include_str!("../../tests/golden/cursor-dates.json"));
        assert!(count > 1000);
        assert!(differences.is_empty(), "{}", differences.join("\n"));
    }

    #[test]
    #[ignore = "runs the programs of the TypeScript application, which may not be installed"]
    fn other_dates_are_read_as_the_typescript_application_reads_them() {
        let seed = std::env::var("SEED").unwrap_or_else(|_| "1".to_owned());
        let count = std::env::var("DATES").unwrap_or_else(|_| "100000".to_owned());
        let directory = tempfile::tempdir().unwrap();
        let written = directory.path().join("dates.json");
        let made = Command::new("bun")
            .arg(Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/golden/make-cursor-dates.js"))
            .args([&seed, &count])
            .arg(&written)
            .env("HOME", directory.path())
            .status()
            .unwrap();
        assert!(made.success());
        let (count, differences) = differences(&std::fs::read_to_string(written).unwrap());
        let first = differences.iter().take(20).cloned().collect::<Vec<_>>().join("\n");
        let different = differences.len();
        assert!(
            different == 0,
            "SEED={seed}: {different} of {count} dates differ, first\n{first}"
        );
    }
}
