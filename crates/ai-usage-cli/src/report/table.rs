//! The Sessions as a table for a terminal. The Rust counterpart of `apps/cli/src/render/table.ts`.

use ai_usage_domain::provenance::{ApiPrice, ApiPriceState, InvalidPrice};
use ai_usage_domain::usage_row::UsageRow;
use ai_usage_reports::report::fixed;
use jiff::tz::TimeZone;

use super::cells::{dollars, duration, exact, is_unavailable, lines, short, tokens};
use crate::style::{Colours, Style, cut, local_minute, pad, pad_before, width};

/// The narrowest column of prices. It grows to the widest price, so that no price loses a digit.
const LEAST_PRICE_WIDTH: usize = 10;
const GAP: &str = "  ";

/// A column, and what it shows of a Session.
struct Column {
    title: &'static str,
    width: usize,
    is_number: bool,
}

const fn words(title: &'static str, width: usize) -> Column {
    Column {
        title,
        width,
        is_number: false,
    }
}

const fn numbers(title: &'static str, width: usize) -> Column {
    Column {
        title,
        width,
        is_number: true,
    }
}

/// The rows of a table, which are laid out when the last one is known.
pub(super) struct Table {
    colours: Colours,
    is_wide: bool,
    zone: TimeZone,
    price_width: usize,
    rows: Vec<Line>,
}

/// One line, but for the width of its price.
struct Line {
    before: String,
    price: String,
    price_style: Option<Style>,
    after: String,
}

impl Table {
    pub(super) const fn new(colours: Colours, is_wide: bool, zone: TimeZone) -> Self {
        Self {
            colours,
            is_wide,
            zone,
            price_width: LEAST_PRICE_WIDTH,
            rows: Vec::new(),
        }
    }

    /// The columns on both sides of the price.
    fn columns(&self) -> [Vec<Column>; 2] {
        let mut before = vec![
            words("Date", 16),
            words("Harness", 11),
            words("Provider", 16),
            words("Model", 20),
            words("Project", 14),
            numbers("In", 7),
            numbers("Out", 7),
            numbers("CacheR", 8),
        ];
        let mut after = vec![numbers("RTK", 8)];
        if self.is_wide {
            before.push(words("Machine", 12));
            after.extend([
                numbers("Dur", 6),
                numbers("Trn", 4),
                numbers("Tool", 5),
                numbers("±Lines", 15),
            ]);
        } else {
            before.push(numbers("CacheW", 7));
        }
        after.push(words("Session", 34));
        [before, after]
    }

    pub(super) fn add(&mut self, row: &UsageRow) -> Result<(), InvalidPrice> {
        let [before, after] = self.columns();
        let (price, price_style) = price_of(row, row.api_price()?);
        self.price_width = self.price_width.max(width(&price));
        let line = Line {
            before: self.cells(&before, self.cells_before(row)),
            price,
            price_style,
            after: self.cells(&after, self.cells_after(row)),
        };
        self.rows.push(line);
        Ok(())
    }

    fn cells_before(&self, row: &UsageRow) -> Vec<(String, Option<Style>)> {
        let date = row.active_at();
        let date = date.map_or_else(String::new, |at| local_minute(&at.to_string(), &self.zone));
        let models = row.models.as_ref().filter(|models| !models.is_empty());
        let provider = if row.provider.contains("API") {
            Style::Yellow
        } else {
            Style::Green
        };
        let mut cells = vec![
            (date, Some(Style::Grey)),
            (row.harness.clone(), Style::of_harness(&row.harness)),
            (row.provider.clone(), Some(provider)),
            (
                models.map_or_else(|| row.model.clone(), |models| models.join("+")),
                Some(Style::Cyan),
            ),
            (row.project.clone(), Some(Style::Dim)),
            (tokens(row, row.tok_in), None),
            (tokens(row, row.tok_out), None),
            (tokens(row, row.tok_cr), Some(Style::Dim)),
        ];
        let last = if self.is_wide {
            row.source.machine_label.clone().unwrap_or_default()
        } else {
            tokens(row, row.tok_cw)
        };
        cells.push((last, Some(Style::Dim)));
        cells
    }

    fn cells_after(&self, row: &UsageRow) -> Vec<(String, Option<Style>)> {
        let mut cells = vec![(saved_share(row), Some(Style::Green))];
        if self.is_wide {
            let counted = |count: u64| if count == 0 { String::new() } else { count.to_string() };
            let changed = match row.line_delta() {
                None | Some(0) => String::new(),
                Some(_) => lines(
                    exact(row.lines_added.unwrap_or(0)),
                    exact(row.lines_deleted.unwrap_or(0)),
                ),
            };
            cells.extend([
                (duration(row.duration_ms), Some(Style::Grey)),
                (counted(row.turns), Some(Style::Dim)),
                (counted(row.tools), Some(Style::Dim)),
                (changed, Some(Style::Green)),
            ]);
        }
        let is_special = [row.partial, row.subagent, row.usage_unavailable, row.ambiguous].contains(&Some(true));
        cells.push((row.name.clone(), is_special.then_some(Style::Dim)));
        cells
    }

    fn cells(&self, columns: &[Column], cells: Vec<(String, Option<Style>)>) -> String {
        let cells = columns.iter().zip(cells).map(|(column, (text, style))| {
            let text = column.fit(&cut(&text, column.width));
            self.colours.paint_with(style, &text)
        });
        cells.collect::<Vec<_>>().join(GAP)
    }

    pub(super) fn render(&self) -> String {
        let [before, after] = self.columns();
        let price = numbers("$API", self.price_width);
        let columns = || before.iter().chain([&price]).chain(&after);
        let titles: Vec<String> = columns().map(|column| column.fit(column.title)).collect();
        let whole: usize = columns().map(|column| column.width + GAP.len()).sum();
        let mut text = self.colours.paint(Style::Bold, &titles.join(GAP));
        text.push('\n');
        text.push_str(&self.colours.paint(Style::Grey, &"─".repeat(whole - GAP.len())));
        for row in &self.rows {
            let price = self.colours.paint_with(row.price_style, &price.fit(&row.price));
            text.push('\n');
            for part in [&row.before, GAP, &price, GAP, &row.after] {
                text.push_str(part);
            }
        }
        text
    }
}

impl Column {
    fn fit(&self, text: &str) -> String {
        if self.is_number {
            pad_before(text, self.width)
        } else {
            pad(text, self.width)
        }
    }
}

/// The price of a Session and its colour: `≥` before what is only a part of it, and `?` when nothing of it is known.
fn price_of(row: &UsageRow, price: ApiPrice) -> (String, Option<Style>) {
    let cost = price.known_cost;
    if is_unavailable(row) {
        return ("n/a".to_owned(), Some(Style::Grey));
    }
    let is_partial = price.state == ApiPriceState::PartiallyMeasured;
    if is_partial && cost <= 0.0 {
        return ("?".to_owned(), Some(Style::Grey));
    }
    let text = if is_partial {
        format!("≥ {}", dollars(cost))
    } else {
        dollars(cost)
    };
    (text, Style::of_cost(cost, [5.0, 20.0]))
}

/// How much of what RTK read it left out.
fn saved_share(row: &UsageRow) -> String {
    let Some(rtk) = row.rtk.filter(|rtk| rtk.saved_tokens > 0 && rtk.input_tokens > 0) else {
        return String::new();
    };
    let share = exact(rtk.saved_tokens) / exact(rtk.input_tokens) * 100.0;
    format!("{}%", fixed(share, if share >= 10.0 { 0 } else { 1 }))
}

/// `1.2K of 3.4K sessions without token counters`.
pub(super) fn without_counters(missing: u64, sessions: u64) -> String {
    let [missing, sessions] = [missing, sessions].map(|count| short(exact(count)));
    format!("{missing} of {sessions} sessions without token counters")
}
