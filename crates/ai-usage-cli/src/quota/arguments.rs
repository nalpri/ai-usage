//! The options of `quota`.

use std::fmt;

use crate::arguments::ArgumentError;

/// How far back a trend goes.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum Range {
    Day,
    Week,
    Month,
}

impl Range {
    const ALL: [Self; 3] = [Self::Day, Self::Week, Self::Month];

    pub(crate) fn days(self) -> i64 {
        match self {
            Self::Day => 1,
            Self::Week => 7,
            Self::Month => 30,
        }
    }

    /// As the person writes it.
    pub(crate) fn name(self) -> &'static str {
        match self {
            Self::Day => "24h",
            Self::Week => "7d",
            Self::Month => "30d",
        }
    }
}

/// As the person writes it.
impl fmt::Display for Range {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(self.name())
    }
}

/// Where the answer comes from, and its form.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum View {
    /// How the stored readings moved. No provider is asked.
    Trend(Range),
    /// The last reading of each account.
    Current {
        /// As the versioned feed for other programs.
        is_json: bool,
        /// As it is in the store: no provider is asked and no engine is started or contacted.
        is_stored: bool,
    },
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) struct QuotaArguments {
    /// `None` for colours on a terminal only.
    pub(crate) colours: Option<bool>,
    pub(crate) view: View,
}

impl QuotaArguments {
    pub(crate) fn parse(options: &[String]) -> Result<Self, ArgumentError> {
        let refused = |message: String| Err(ArgumentError(message));
        let (mut colours, mut trend, mut is_json, mut is_stored) = (None, None, false, false);
        let mut options = options.iter().map(String::as_str).peekable();
        while let Some(option) = options.next() {
            match option {
                "--no-color" => colours = Some(false),
                "--color" => colours = Some(true),
                "--json" => is_json = true,
                "--stored" => is_stored = true,
                "--history" => {
                    // The range may be left out. What begins with a dash is the next option.
                    trend = Some(match options.next_if(|next| !next.starts_with('-')) {
                        None => Range::Week,
                        Some(written) => match Range::ALL.into_iter().find(|range| range.to_string() == written) {
                            Some(range) => range,
                            None => {
                                return refused(format!(
                                    "Unknown quota history range: {written} (expected 24h, 7d, or 30d)"
                                ));
                            }
                        },
                    });
                }
                _ => return refused(format!("Unknown option for quota: {option}")),
            }
        }
        let view = match trend {
            None => View::Current { is_json, is_stored },
            Some(_) if is_json => {
                return refused(
                    "quota --history cannot be combined with --json; the JSON feed is quota [--stored] --json"
                        .to_owned(),
                );
            }
            Some(_) if is_stored => {
                return refused(
                    "quota --history cannot be combined with --stored; --history already reads stored data only"
                        .to_owned(),
                );
            }
            Some(range) => View::Trend(range),
        };
        Ok(Self { colours, view })
    }
}
