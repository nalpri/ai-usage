//! How each allowance moved, in one line of characters. The chart is on the Quotas page.

use std::cmp::Ordering;
use std::collections::HashSet;

use ai_usage_domain::quota::history::{LIVE_GAP_MS, QuotaHistoryPoint};
use ai_usage_domain::quota::instant::instant_ms_in;
use ai_usage_domain::quota::observation::QuotaConfidence;
use ai_usage_reports::quota::trend::QuotaTrend;
use ai_usage_store::text_order::TextOrder;
use indexmap::IndexMap;
use indexmap::map::Entry;
use jiff::tz::TimeZone;

use super::arguments::Range;
use super::severity::{Severity, percent};
use crate::style::{Colours, Style, cut, local_minute, pad};

const GLYPHS: [char; 8] = ['▁', '▂', '▃', '▄', '▅', '▆', '▇', '█'];
const SPARKLINE_COLUMNS: usize = 24;
/// The names of real windows also say the model and the scope. A long one is cut, so that the lines stay aligned.
const LABEL_COLUMNS: usize = 18;
const GAP: &str = " ·gap· ";
const GAP_COLUMNS: usize = 7;
/// A gap takes room from the line. Past this many, the oldest ones are not shown.
const MAXIMUM_GAPS: usize = 2;

/// One window of one account, whatever the source, oldest point first. It is never empty.
type Series<'a> = Vec<&'a QuotaHistoryPoint>;

pub(crate) fn render(trend: &QuotaTrend, range: Range, zone: &TimeZone, order: &TextOrder, colours: Colours) -> String {
    if trend.points.is_empty() {
        return if trend.is_partial {
            format!(
                "Stored provider quota history in the last {range} is partial; no valid observations could be rendered."
            )
        } else {
            format!("No stored provider quota history in the last {range}.")
        };
    }
    let dim = |text: &str| colours.paint(Style::Dim, text);
    let series = series_of(&trend.points, order);
    let mut lines = Vec::new();
    let mut shown_provider = None;
    for points in &series {
        let (Some(first), Some(last)) = (points.first(), points.last()) else {
            continue;
        };
        let provider = first.provider_label.as_str();
        if shown_provider != Some(provider) {
            if shown_provider.is_some() {
                lines.push(String::new());
            }
            lines.push(colours.paint(
                Style::Bold,
                &format!("═══ {provider} subscription quota — last {range} ═══"),
            ));
            shown_provider = Some(provider);
        }
        let resets = last.reset_at.as_deref().map_or_else(String::new, |reset_at| {
            dim(&format!("   resets {}", local_minute(reset_at, zone)))
        });
        let qualifier = qualifier_of(first, &series).map_or_else(String::new, |text| dim(&format!("   {text}")));
        lines.push(format!(
            "  {} {}  {} → {}{resets}{qualifier}",
            pad(&cut(&first.window_label, LABEL_COLUMNS), LABEL_COLUMNS),
            sparkline(points, zone, colours),
            share(first, colours),
            share(last, colours),
        ));
    }
    if trend.is_partial {
        lines.push(dim("\n  History is partial or contains skipped observations."));
    }
    lines.push(dim(
        "\n  Read from stored observations only. Run 'ai-usage quota' for a fresh reading.",
    ));
    lines.join("\n")
}

/// The points of each window of each account, sorted by what the person reads.
fn series_of<'a>(points: &'a [QuotaHistoryPoint], order: &TextOrder) -> Vec<Series<'a>> {
    let mut groups: IndexMap<_, IndexMap<&str, &QuotaHistoryPoint>> = IndexMap::new();
    for point in points {
        let account = point.account_scope.as_deref().unwrap_or_default();
        let key = (&point.provider_key, &point.machine_id, account, &point.window_id);
        // Two sources can describe one instant. The one to trust more is the one that is shown.
        match groups.entry(key).or_default().entry(&point.first_observed_at) {
            Entry::Vacant(entry) => {
                entry.insert(point);
            }
            Entry::Occupied(mut entry) => {
                if trust(point) > trust(entry.get()) {
                    entry.insert(point);
                }
            }
        }
    }
    let mut series: Vec<Series<'_>> = groups
        .into_values()
        .map(|group| {
            let mut points: Series<'_> = group.into_values().collect();
            points.sort_by(|left, right| order.compare(&left.first_observed_at, &right.first_observed_at));
            points
        })
        .collect();
    series.sort_by(|left, right| match (left.first(), right.first()) {
        (Some(left), Some(right)) => order
            .compare(&left.provider_label, &right.provider_label)
            .then_with(|| order.compare(&left.window_label, &right.window_label))
            .then_with(|| order.compare(&left.window_id, &right.window_id)),
        _ => Ordering::Equal,
    });
    series
}

fn trust(point: &QuotaHistoryPoint) -> u8 {
    match point.source.confidence {
        QuotaConfidence::Authoritative => 3,
        QuotaConfidence::Derived => 2,
        QuotaConfidence::Historical => 1,
    }
}

/// What tells this line from the others with the same provider and window, when there are any: the first thing that they
/// do not all share.
fn qualifier_of<'a>(point: &'a QuotaHistoryPoint, series: &[Series<'a>]) -> Option<&'a str> {
    let alike: Vec<&QuotaHistoryPoint> = series
        .iter()
        .filter_map(|points| points.first().copied())
        .filter(|other| other.provider_label == point.provider_label && other.window_label == point.window_label)
        .collect();
    let dimensions: [fn(&QuotaHistoryPoint) -> &str; 4] = [
        |point| point.account_scope.as_deref().unwrap_or_default(),
        |point| point.machine_label.as_deref().unwrap_or(&point.machine_id),
        |point| &point.window_id,
        // Two machines can have one name.
        |point| &point.machine_id,
    ];
    dimensions
        .into_iter()
        .find(|dimension| alike.iter().map(|point| dimension(point)).collect::<HashSet<_>>().len() > 1)
        .map(|dimension| dimension(point))
        .filter(|qualifier| !qualifier.is_empty())
}

fn share(point: &QuotaHistoryPoint, colours: Colours) -> String {
    let text = point.used_percent.map_or_else(|| "—".to_owned(), percent);
    let severity = match point.used_percent {
        // A window that was not measured says nothing, even when it is blocked.
        None => Severity::Unknown,
        used => Severity::of(point.blocked, used),
    };
    colours.paint(severity.style(), &text)
}

fn sparkline(points: &[&QuotaHistoryPoint], zone: &TimeZone, colours: Colours) -> String {
    let runs = runs_of(points, zone);
    let gaps = runs.len().saturating_sub(1);
    let glyphs = (SPARKLINE_COLUMNS - gaps * GAP_COLUMNS).max(runs.len());
    // Each run gets its share of what is left, so that the glyphs fill their room exactly.
    let mut left = glyphs;
    let mut drawn = Vec::new();
    for (index, run) in runs.iter().enumerate() {
        let runs_after = gaps - index;
        let room = if runs_after == 0 {
            left
        } else {
            rounded(glyphs * run.len(), points.len()).clamp(1, (left - runs_after).max(1))
        };
        left -= room;
        drawn.push(sampled(run, room).map(glyph).collect::<String>());
    }
    let columns = drawn.iter().map(|run| run.chars().count()).sum::<usize>() + gaps * GAP_COLUMNS;
    let line = drawn.join(&colours.paint(Style::Dim, GAP));
    line + &" ".repeat(SPARKLINE_COLUMNS.saturating_sub(columns))
}

/// The points between two gaps in what was read. A window that starts again leaves none: its share drops, and that shows.
fn runs_of<'a>(points: &[&'a QuotaHistoryPoint], zone: &TimeZone) -> Vec<Series<'a>> {
    let mut runs: Vec<Series<'_>> = Vec::new();
    let mut confirmed_until = None;
    for point in points {
        let read_at = instant_ms_in(&point.first_observed_at, zone);
        let is_after_gap = read_at
            .zip(confirmed_until)
            .is_some_and(|(read_at, until)| read_at - until > LIVE_GAP_MS);
        match runs.last_mut() {
            Some(run) if !is_after_gap => run.push(point),
            _ => runs.push(vec![point]),
        }
        confirmed_until = instant_ms_in(&point.last_observed_at, zone);
    }
    // With too many gaps to draw, the recent ones are worth more.
    let joined = runs.len().saturating_sub(MAXIMUM_GAPS);
    let recent = runs.split_off(joined);
    let oldest: Series<'_> = runs.into_iter().flatten().collect();
    std::iter::once(oldest)
        .filter(|run| !run.is_empty())
        .chain(recent)
        .collect()
}

/// At most `room` of the points, evenly spread, with the first and the last one.
fn sampled<'a>(run: &'a [&QuotaHistoryPoint], room: usize) -> impl Iterator<Item = &'a QuotaHistoryPoint> {
    let last = run.len().saturating_sub(1);
    (0..run.len().min(room)).filter_map(move |index| {
        let position = if run.len() <= room {
            index
        } else if room == 1 {
            last
        } else {
            rounded(index * last, room - 1)
        };
        run.get(position).copied()
    })
}

/// The quotient to the nearest whole number, a half rounded up.
fn rounded(dividend: usize, divisor: usize) -> usize {
    (2 * dividend + divisor) / (2 * divisor)
}

fn glyph(point: &QuotaHistoryPoint) -> char {
    let Some(used) = point.used_percent else {
        return ' ';
    };
    let height = used / 100.0 * 7.0;
    let reached = GLYPHS
        .into_iter()
        .zip(0_u8..)
        .take_while(|(_, step)| *step == 0 || height >= f64::from(*step) - 0.5)
        .last();
    reached.map_or(' ', |(glyph, _)| glyph)
}
