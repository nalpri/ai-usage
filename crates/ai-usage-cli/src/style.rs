//! How a text looks in a terminal: colours, columns and dates.

use std::ffi::OsStr;

use ai_usage_domain::quota::instant::{instant_ms_in, instant_text};
use jiff::Timestamp;
use jiff::tz::TimeZone;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum Style {
    Bold,
    Dim,
    Red,
    Green,
    Yellow,
    Cyan,
    Grey,
    BoldRed,
    BoldYellow,
    Underlined,
    /// The colours of the harnesses, of the 256 that most terminals have. The first 16 have none like the ones of the
    /// web pages.
    Clay,
    Blue,
    Teal,
    Raspberry,
}

impl Style {
    /// The colour of a harness by its name. One that nobody knows does not borrow the colour of another.
    pub(crate) fn of_harness(name: &str) -> Option<Self> {
        match name {
            "Claude Code" => Some(Self::Clay),
            "Codex" => Some(Self::Blue),
            "OpenCode" => Some(Self::Raspberry),
            "Cursor" => Some(Self::Teal),
            _ => None,
        }
    }

    /// The colour of a cost that reaches one of these two amounts.
    pub(crate) fn of_cost(cost: f64, [notable, high]: [f64; 2]) -> Option<Self> {
        if cost >= high {
            Some(Self::BoldRed)
        } else {
            (cost >= notable).then_some(Self::Yellow)
        }
    }
}

/// The colours of one output, or none.
#[derive(Clone, Copy, Debug)]
pub(crate) struct Colours {
    pub(crate) are_shown: bool,
}

impl Colours {
    /// The ones of an error. The runtime of the reference decides on them from the environment, and no option of a command
    /// has a say.
    pub(crate) fn of_errors(is_terminal: bool, force_color: Option<&OsStr>, no_color: Option<&OsStr>) -> Self {
        let is_on = |value: &OsStr| {
            let words = ["0", "false", "no", "off"];
            !words.iter().any(|word| value.eq_ignore_ascii_case(word))
        };
        // The one that asks for colours is also a number, and counts without a value.
        let is_zero = |value: &OsStr| value.to_str().and_then(|number| number.parse().ok()) == Some(0_i64);
        let is_forced = force_color.is_some_and(|value| is_on(value) && !is_zero(value));
        let is_refused = no_color.is_some_and(|value| is_on(value) && !value.is_empty());
        Self {
            are_shown: is_forced || (is_terminal && !is_refused),
        }
    }

    pub(crate) fn paint(self, style: Style, text: &str) -> String {
        let code = match style {
            Style::Bold => "1",
            Style::Dim => "2",
            Style::Red => "31",
            Style::Green => "32",
            Style::Yellow => "33",
            Style::Cyan => "36",
            Style::Grey => "90",
            Style::BoldRed => "1;31",
            Style::BoldYellow => "1;33",
            Style::Underlined => "4",
            Style::Clay => "38;5;173",
            Style::Blue => "38;5;75",
            Style::Teal => "38;5;79",
            Style::Raspberry => "38;5;175",
        };
        if self.are_shown {
            format!("\u{1b}[{code}m{text}\u{1b}[0m")
        } else {
            text.to_owned()
        }
    }

    /// The text as it is when it has no colour of its own.
    pub(crate) fn paint_with(self, style: Option<Style>, text: &str) -> String {
        style.map_or_else(|| text.to_owned(), |style| self.paint(style, text))
    }
}

/// How many columns the text counts for. JavaScript counts UTF-16 units, and so do the tables: an emoji counts for two.
pub(crate) fn width(text: &str) -> usize {
    text.encode_utf16().count()
}

/// The text, with spaces after it up to a width. A longer one stays as it is.
pub(crate) fn pad(text: &str, columns: usize) -> String {
    format!("{text}{}", " ".repeat(columns.saturating_sub(width(text))))
}

/// The text, with spaces before it up to a width.
pub(crate) fn pad_before(text: &str, columns: usize) -> String {
    format!("{}{text}", " ".repeat(columns.saturating_sub(width(text))))
}

/// The text, cut to a width. A character that is cut in half shows as U+FFFD.
pub(crate) fn cut(text: &str, columns: usize) -> String {
    if width(text) <= columns {
        return text.to_owned();
    }
    let units: Vec<u16> = text.encode_utf16().take(columns.saturating_sub(1)).collect();
    format!("{}…", String::from_utf16_lossy(&units))
}

/// `2026-07-15 12:00`, as a clock on the wall of this zone shows the instant that a stored text names.
pub(crate) fn local_minute(instant: &str, zone: &TimeZone) -> String {
    instant_ms_in(instant, zone)
        .and_then(|epoch_ms| minute_on_the_wall(epoch_ms, zone))
        // What JavaScript shows for a text that is no instant.
        .unwrap_or_else(|| "NaN-NaN-NaN NaN:NaN".to_owned())
}

fn minute_on_the_wall(epoch_ms: i64, zone: &TimeZone) -> Option<String> {
    // A `Timestamp` ends a day before the year 9999 does. The offset of its end is the one of what comes after.
    let timestamp = Timestamp::from_millisecond(epoch_ms.min(Timestamp::MAX.as_millisecond())).ok()?;
    let offset_ms = i64::from(zone.to_offset(timestamp).seconds()) * 1000;
    let text = instant_text(epoch_ms + offset_ms)?;
    let (day, time) = text.split_once('T')?;
    // The year is the one part that is written without zeros before it.
    let (year, month_and_day) = day.split_at_checked(day.len().checked_sub("-07-15".len())?)?;
    let (year, minute) = (year.parse::<i64>().ok()?, time.get(.."12:00".len())?);
    Some(format!("{year}{month_and_day} {minute}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The right columns are what `pad` and `trunc` of the reference give.
    #[test]
    fn columns_count_utf16_units() {
        for (text, padded, shortened) in [
            ("ab", "ab  ", "ab"),
            ("abcd", "abcd", "abcd"),
            ("abcde", "abcde", "abc…"),
            ("é", "é   ", "é"),
            ("🦀", "🦀  ", "🦀"),
            ("ab🦀c", "ab🦀c", "ab\u{fffd}…"),
        ] {
            assert_eq!((pad(text, 4).as_str(), cut(text, 4).as_str()), (padded, shortened));
        }
    }

    /// What `console.error` of Bun does, first in a pipe and then in a terminal.
    #[test]
    fn errors_have_the_colours_that_the_environment_asks_for() {
        for (force_color, no_color, expected) in [
            (None, None, [false, true]),
            (Some(""), None, [true, true]),
            (Some("1"), None, [true, true]),
            (Some("1"), Some("1"), [true, true]),
            (Some("0"), None, [false, true]),
            (Some("-00"), None, [false, true]),
            (Some("False"), None, [false, true]),
            (Some("no"), Some("1"), [false, false]),
            (None, Some("1"), [false, false]),
            (None, Some("n"), [false, false]),
            (None, Some(""), [false, true]),
            (None, Some("0"), [false, true]),
            (None, Some("00"), [false, false]),
            (None, Some("OFF"), [false, true]),
        ] {
            let shown = [false, true].map(|is_terminal| {
                let [force_color, no_color] = [force_color, no_color].map(|value| value.map(OsStr::new));
                Colours::of_errors(is_terminal, force_color, no_color).are_shown
            });
            assert_eq!(shown, expected, "FORCE_COLOR={force_color:?} NO_COLOR={no_color:?}");
        }
    }

    /// The right column is what `fmtDate` of the reference gives with `TZ=Europe/Paris`.
    #[test]
    fn dates_are_those_of_the_zone() {
        let zone = TimeZone::get("Europe/Paris").unwrap();
        for (instant, expected) in [
            ("2026-07-15T10:00:00.000Z", "2026-07-15 12:00"),
            ("2026-01-15T10:00:59.999Z", "2026-01-15 11:00"),
            ("2026-07-15T23:30:00+02:00", "2026-07-15 23:30"),
            ("9999-12-31T23:30:00Z", "10000-01-01 00:30"),
            ("0045-03-15T12:00:00Z", "45-03-15 12:09"),
            ("0000-01-01T00:00:00Z", "0-01-01 00:09"),
            ("later", "NaN-NaN-NaN NaN:NaN"),
        ] {
            assert_eq!(local_minute(instant, &zone), expected, "{instant}");
        }
    }
}
