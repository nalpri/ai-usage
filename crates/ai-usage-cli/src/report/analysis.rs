//! What the Sessions of a report come to, below its table. The Rust counterpart of
//! `apps/cli/src/render/analytics.ts`.

use std::collections::HashMap;

use ai_usage_reports::report::analytics::{Analytics, Group};
use ai_usage_reports::report::gaps::Gap;
use ai_usage_reports::report::{Summary, fixed};

use super::cells::{dollars, duration, lines, short};
use super::table::without_counters;
use crate::style::{Colours, Style, cut, pad, pad_before};

const HARNESS_WIDTH: usize = 12;
/// The titles and widths of the numbers, which every table has.
const NUMBERS: [(&str, usize); 9] = [
    ("Sess", 5),
    ("Fresh", 8),
    ("cache%", 6),
    ("$API", 10),
    ("$/sess", 8),
    ("median", 8),
    ("±Lines", 12),
    ("$/100ln", 8),
    ("%", 6),
];
const LEGEND: &str = "  ≥ marks a known subtotal where some model prices are unavailable; n/a = usage counters unavailable; $/sess & median exclude unpriced/unavailable sessions.";

/// One table of groups.
struct Table<'a> {
    title: &'static str,
    groups: &'a [Group],
    key: &'static str,
    key_width: usize,
    has_harness: bool,
}

/// The lines, without an end of line after the last.
pub(super) fn render(Summary { analytics, gaps }: &Summary, colours: Colours) -> String {
    let mut text = vec![String::new(), colours.paint(Style::Bold, "═══ Data analysis ═══")];
    text.push(sessions(analytics, gaps.total, colours));
    if gaps.total.unmeasured_sessions > 0 {
        let missing = without_counters(gaps.total.unmeasured_sessions, analytics.session_count);
        text.push(colours.paint(Style::Dim, &format!("  {missing}")));
    }
    text.push(work(analytics, colours));
    if analytics.recent_sessions > 0 {
        let plural = if analytics.recent_sessions == 1 { "" } else { "s" };
        let recent = format!(
            "  includes {} session{plural} updated in the last 5m; local log counters may change while tools are active.",
            analytics.recent_sessions
        );
        text.push(colours.paint(Style::Dim, &recent));
    }
    let models = Table {
        title: "By model — cost & usage (sorted by ~API $)",
        groups: &analytics.by_model,
        key: "Model",
        key_width: 24,
        has_harness: true,
    };
    // A model has the tokens of its own segments, so one without a price is a part that is not known.
    text.push(models.render(|group| group.unpriced > 0, colours));
    let providers = Table {
        title: "By provider — cost & usage",
        groups: &analytics.by_provider,
        key: "Provider",
        key_width: 20,
        has_harness: false,
    };
    providers.render_with_gaps(&gaps.providers, colours, &mut text);
    let harnesses = Table {
        title: "By harness — cost & usage",
        groups: &analytics.by_harness,
        key: "Harness",
        key_width: 14,
        has_harness: false,
    };
    harnesses.render_with_gaps(&gaps.harnesses, colours, &mut text);
    if analytics.unpriced_count > 0 {
        text.push(colours.paint(Style::Dim, LEGEND));
    }
    text.join("\n")
}

fn sessions(analytics: &Analytics, gap: Gap, colours: Colours) -> String {
    let bold = |text: &str| colours.paint(Style::Bold, text);
    let unpriced = if analytics.unpriced_count > 0 {
        colours.paint(Style::Dim, &format!(" ({} unpriced)", analytics.unpriced_count))
    } else {
        String::new()
    };
    let total = known(analytics.total_cost, gap.is_price_partial);
    format!(
        "  {} sessions{unpriced} · ~API total {} · mean {}/sess · median {}/sess",
        bold(&analytics.session_count.to_string()),
        colours.paint(Style::BoldYellow, &total),
        bold(&dollars(analytics.mean_cost)),
        bold(&dollars(analytics.median_cost)),
    )
}

fn work(analytics: &Analytics, colours: Colours) -> String {
    let changed = lines(analytics.lines_added, analytics.lines_deleted);
    let price = analytics.cost_per_100_lines.map_or_else(String::new, |cost| {
        format!(" · {}/100 lines", colours.paint(Style::Bold, &dollars(cost)))
    });
    let time = analytics.average_duration_ms.map_or_else(String::new, |average| {
        format!(
            " · {} observed span · {} avg span/sess",
            duration(Some(analytics.duration_ms)),
            duration(Some(average))
        )
    });
    format!(
        "{}tracked lines {}{price} · {} turns · {} tool calls{time}",
        colours.paint(Style::Dim, "  "),
        colours.paint(Style::Green, &changed),
        short(analytics.turns),
        short(analytics.tools),
    )
}

/// A cost: exact, `≥` before what is only a part of it, or a dash when nothing of it is known.
fn known(cost: f64, is_partial: bool) -> String {
    if !is_partial {
        dollars(cost)
    } else if cost > 0.0 {
        format!("≥ {}", dollars(cost))
    } else {
        "–".to_owned()
    }
}

impl Table<'_> {
    fn render_with_gaps(&self, gaps: &HashMap<String, Gap>, colours: Colours, text: &mut Vec<String>) {
        let gap_of = |group: &Group| gaps.get(&group.key).copied();
        text.push(self.render(|group| gap_of(group).is_some_and(|gap| gap.is_price_partial), colours));
        for group in self.groups {
            let missing = gap_of(group).map_or(0, |gap| gap.unmeasured_sessions);
            if missing > 0 {
                let line = format!("  {}: {}", group.key, without_counters(missing, group.sessions));
                text.push(colours.paint(Style::Dim, &line));
            }
        }
    }

    fn render(&self, is_partial: impl Fn(&Group) -> bool, colours: Colours) -> String {
        let mut titles = vec![pad(self.key, self.key_width)];
        if self.has_harness {
            titles.push(pad("Harness", HARNESS_WIDTH));
        }
        titles.extend(NUMBERS.map(|(title, width)| pad_before(title, width)));
        let title = colours.paint(Style::Bold, &colours.paint(Style::Underlined, self.title));
        let mut text = vec![String::new(), title, colours.paint(Style::Dim, &titles.join("  "))];
        for group in self.groups {
            let mut cells = vec![colours.paint(Style::Cyan, &pad(&cut(&group.key, self.key_width), self.key_width))];
            if self.has_harness {
                let harness = pad(&cut(&group.harness, HARNESS_WIDTH), HARNESS_WIDTH);
                cells.push(colours.paint_with(Style::of_harness(&group.harness), &harness));
            }
            let numbers = numbers_of(group, is_partial(group)).into_iter().zip(NUMBERS);
            cells.extend(
                numbers.map(|((number, style), (_, width))| colours.paint_with(style, &pad_before(&number, width))),
            );
            text.push(cells.join("  "));
        }
        text.join("\n")
    }
}

/// What a group has in each column of [`NUMBERS`].
fn numbers_of(group: &Group, is_partial: bool) -> [(String, Option<Style>); NUMBERS.len()] {
    let is_unmeasured = group.usage_unavailable == group.sessions;
    let measured = |text: String| if is_unmeasured { "n/a".to_owned() } else { text };
    let or_dash = |cost: Option<f64>| cost.map_or_else(|| "–".to_owned(), dollars);
    let cost_style = if group.cost_sum == 0.0 && is_partial {
        Some(Style::Grey)
    } else {
        Style::of_cost(group.cost_sum, [25.0, 100.0])
    };
    let mark = if group.ambiguous > 0 { "?" } else { "" };
    let changed = if group.line_count > 0.0 {
        lines(group.lines_added, group.lines_deleted)
    } else {
        "–".to_owned()
    };
    [
        (format!("{}{mark}", group.sessions), None),
        (measured(short(group.fresh)), None),
        (
            measured(format!("{}%", fixed(group.cache_hit_pct, 0))),
            Some(Style::Dim),
        ),
        (measured(known(group.cost_sum, is_partial)), cost_style),
        (or_dash(group.cost_per_session.filter(|_| !is_unmeasured)), None),
        (or_dash(group.median_cost.filter(|_| !is_unmeasured)), None),
        (changed, Some(Style::Green)),
        (or_dash(group.cost_per_100_lines), None),
        (format!("{}%", fixed(group.cost_percent, 1)), Some(Style::Dim)),
    ]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_cost_says_what_is_missing() {
        assert_eq!(known(1.5, false), "$1.50");
        assert_eq!(known(1.5, true), "≥ $1.50");
        assert_eq!(known(0.0, true), "–");
        assert_eq!(
            without_counters(1200, 3400),
            "1.2K of 3.4K sessions without token counters"
        );
    }
}
