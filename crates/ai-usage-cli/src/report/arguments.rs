//! The options of `report`.

use ai_usage_control::command::Harness;
use ai_usage_domain::instant::Instant;
use ai_usage_reports::report::{ReportQuery, ReportSort};

use crate::arguments::{ArgumentError, value_of};

const MS_PER_HOUR: f64 = 3_600_000.0;
/// The furthest a JavaScript date goes from 1970, both ways.
const LATEST_MS: f64 = 8.64e15;

/// What is written.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum Format {
    Table {
        is_wide: bool,
    },
    /// The Sessions, as a list for other programs.
    Json,
    Csv,
    /// Everything that is known of them, as the one document that the application exchanges.
    Payload,
}

/// How far back a report goes, in milliseconds.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct Length(f64);

#[derive(Clone, Debug, PartialEq)]
pub(crate) struct ReportArguments {
    /// As it is in the store: no history is read, and no engine is started or contacted.
    pub(crate) is_stored: bool,
    pub(crate) view: View,
}

/// Which Sessions are shown, and how.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct View {
    /// `None` for colours on a terminal only.
    pub(crate) colours: Option<bool>,
    pub(crate) format: Format,
    pub(crate) harness: Option<Harness>,
    pub(crate) has_cursor: bool,
    pub(crate) limit: Option<f64>,
    pub(crate) min_tokens: f64,
    /// In lower case.
    pub(crate) project: Option<String>,
    pub(crate) since: Option<Length>,
    pub(crate) sort: ReportSort,
}

/// The period that was asked for begins before the first day there is.
#[derive(Clone, Copy, Debug, Eq, PartialEq, thiserror::Error)]
#[error("Invalid Date")]
pub(crate) struct NoSuchDay;

impl ReportArguments {
    pub(crate) fn parse(options: &[String]) -> Result<Self, ArgumentError> {
        let mut is_stored = false;
        let view = View::parse(options, |other| {
            if other != "--stored" {
                return Err(ArgumentError(format!("Unknown option: {other}")));
            }
            is_stored = true;
            Ok(())
        })?;
        Ok(Self { is_stored, view })
    }
}

impl View {
    /// `other` takes the words that are no option of a view.
    pub(crate) fn parse(
        options: &[String],
        mut other: impl FnMut(&str) -> Result<(), ArgumentError>,
    ) -> Result<Self, ArgumentError> {
        let refused = |message: &str| ArgumentError(message.to_owned());
        let mut view = Self {
            colours: None,
            format: Format::Table { is_wide: false },
            harness: None,
            has_cursor: true,
            limit: None,
            min_tokens: 1.0,
            project: None,
            since: None,
            sort: ReportSort::Date,
        };
        let (mut document, mut is_wide) = (None, false);
        let mut options = options.iter().map(String::as_str);
        while let Some(option) = options.next() {
            match option {
                "--since" => {
                    let written = value_of(option, options.next())?;
                    let length = Length::parse(written);
                    view.since = Some(length.ok_or_else(|| refused("--since expects e.g. 24h, 30d, 12w"))?);
                }
                "--harness" => {
                    let written = value_of(option, options.next())?.to_lowercase();
                    let expected = "--harness expects one of: claude|codex|opencode|cursor";
                    view.harness = Some(Harness::parse(&written).ok_or_else(|| refused(expected))?);
                }
                "--project" => view.project = Some(value_of(option, options.next())?.to_lowercase()),
                "--limit" => view.limit = Some(count_of(option, options.next())?),
                "--min-tokens" => view.min_tokens = count_of(option, options.next())?,
                "--json" | "--csv" | "--payload-json" => {
                    let format = match option {
                        "--json" => Format::Json,
                        "--csv" => Format::Csv,
                        _ => Format::Payload,
                    };
                    if document.replace(format).is_some() {
                        return Err(refused("--json, --csv, and --payload-json are mutually exclusive"));
                    }
                }
                "--no-cursor" => view.has_cursor = false,
                "--no-color" => view.colours = Some(false),
                "--color" => view.colours = Some(true),
                "--wide" => is_wide = true,
                "--sort" => {
                    let written = value_of(option, options.next())?;
                    let sorts = [ReportSort::Date, ReportSort::Tokens, ReportSort::Cost];
                    let sort = sorts.into_iter().find(|sort| sort.as_str() == written);
                    view.sort = sort.ok_or_else(|| refused("--sort expects one of: date, tokens, cost"))?;
                }
                word => other(word)?,
            }
        }
        view.format = document.unwrap_or(Format::Table { is_wide });
        Ok(view)
    }

    /// What it asks of a report that is read at this moment.
    pub(crate) fn query(&self, since: Option<Instant>) -> ReportQuery {
        ReportQuery {
            harness: self.harness.map(Harness::as_str),
            has_cursor: self.has_cursor,
            since,
            project: self.project.clone(),
            limit: self.limit,
            min_tokens: self.min_tokens,
            sort: self.sort,
        }
    }
}

impl Length {
    fn parse(written: &str) -> Option<Self> {
        let unit = written.chars().next_back()?;
        let hours = match unit {
            'h' => 1.0,
            'd' => 24.0,
            'w' => 7.0 * 24.0,
            _ => return None,
        };
        let number = written.strip_suffix(unit).filter(|number| is_digits(number))?;
        Some(Self(number.parse::<f64>().ok()? * hours * MS_PER_HOUR))
    }

    /// The moment that is this long before another.
    pub(crate) fn before(self, now: Instant) -> Result<Instant, NoSuchDay> {
        let start = now.ms_since(Instant::from_ms(0).ok_or(NoSuchDay)?) - self.0;
        #[expect(clippy::cast_possible_truncation, reason = "whole, and within the range of dates")]
        let start = (start.abs() <= LATEST_MS).then_some(start as i64);
        start.and_then(Instant::from_ms).ok_or(NoSuchDay)
    }
}

/// A number that JavaScript would write as it is written here.
fn count_of(option: &str, next: Option<&str>) -> Result<f64, ArgumentError> {
    let written = value_of(option, next)?;
    let count = Some(written).filter(|written| is_digits(written));
    count
        .and_then(|written| written.parse::<f64>().ok())
        .filter(|count| *count >= 1.0 && ryu_js::Buffer::new().format(*count) == written)
        .ok_or_else(|| ArgumentError(format!("{option} expects a positive integer")))
}

fn is_digits(text: &str) -> bool {
    !text.is_empty() && text.bytes().all(|byte| byte.is_ascii_digit())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parse(line: &str) -> Result<View, String> {
        let options: Vec<String> = line.split_whitespace().map(str::to_owned).collect();
        let arguments = ReportArguments::parse(&options).map_err(|error| error.0)?;
        Ok(arguments.view)
    }

    #[test]
    fn a_count_is_a_number_as_javascript_writes_it() {
        for (written, expected) in [
            ("1", Some(1.0)),
            ("9007199254740992", Some(9_007_199_254_740_992.0)),
            ("9007199254740993", None),
            ("100000000000000000000", Some(1e20)),
            ("1000000000000000000000", None),
            ("0", None),
            ("01", None),
            ("1.0", None),
            ("1e3", None),
            ("-3", None),
            ("+3", None),
            ("٣", None),
        ] {
            let expected = expected.ok_or_else(|| "--limit expects a positive integer".to_owned());
            assert_eq!(
                parse(&format!("--limit {written}")).map(|parsed| parsed.limit.unwrap()),
                expected,
                "{written}"
            );
        }
    }

    #[test]
    fn a_period_may_be_longer_than_the_calendar() {
        let now = Instant::parse("2026-07-15T12:00:00.000Z").unwrap();
        for (written, expected) in [
            ("0h", Some("2026-07-15T12:00:00.000Z")),
            ("24h", Some("2026-07-14T12:00:00.000Z")),
            ("1w", Some("2026-07-08T12:00:00.000Z")),
            ("20000000d", Some("-052732-05-24T12:00:00.000Z")),
            ("99999999999w", None),
        ] {
            let since = parse(&format!("--since {written}")).unwrap().since.unwrap();
            let start = since.before(now).ok().map(|start| start.to_string());
            assert_eq!(start.as_deref(), expected, "{written}");
        }
        assert_eq!(parse("--since 1").unwrap_err(), "--since expects e.g. 24h, 30d, 12w");
        assert_eq!(parse("--since h").unwrap_err(), "--since expects e.g. 24h, 30d, 12w");
    }

    #[test]
    fn one_document_at_a_time() {
        let message = "--json, --csv, and --payload-json are mutually exclusive";
        assert_eq!(parse("--json --json").unwrap_err(), message);
        assert_eq!(parse("--csv --wide --payload-json").unwrap_err(), message);
        assert_eq!(parse("--wide --csv").unwrap().format, Format::Csv);
        assert_eq!(parse("--wide").unwrap().format, Format::Table { is_wide: true });
    }
}
