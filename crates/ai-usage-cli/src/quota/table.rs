//! The last reading of each account, for a person.

use ai_usage_domain::quota::observation::QuotaState;
use ai_usage_domain::quota::window::QuotaWindow;
use ai_usage_reports::quota::current::QuotaFeed;
use ai_usage_reports::quota::used_percent;
use jiff::tz::TimeZone;

use super::severity::{Severity, percent};
use crate::style::{Colours, Style, local_minute, pad};

const BAR_CELLS: usize = 20;
const HEADING_COLUMNS: usize = 18;
const HOUR: f64 = 3600.0;
const DAY: f64 = 86_400.0;

/// The readings with their age judged, so that an old one never passes for a current one.
pub(crate) fn render(feed: &QuotaFeed, zone: &TimeZone, colours: Colours) -> String {
    if feed.providers.is_empty() {
        return "No stored provider usage-limit observation is available.".to_owned();
    }
    let dim = |text: &str| colours.paint(Style::Dim, text);
    let mut lines = Vec::new();
    for provider in &feed.providers {
        if !lines.is_empty() {
            lines.push(String::new());
        }
        lines.push(colours.paint(Style::Bold, &format!("═══ {} subscription quota ═══", provider.label)));
        let plan = colours.paint(Style::Cyan, provider.plan.as_deref().unwrap_or("unknown"));
        let observed = dim(&format!("observed {}", local_minute(&provider.generated_at, zone)));
        let stale = if provider.state == QuotaState::Stale {
            format!("  {}", dim("stale"))
        } else {
            String::new()
        };
        lines.push(format!("  plan: {plan}   {observed}{stale}"));
        if provider.windows.is_empty() {
            lines.push(dim("  no quota window reported"));
        }
        lines.extend(provider.windows.iter().map(|window| {
            let resets = window.resets_at.as_deref().map_or_else(String::new, |resets_at| {
                dim(&format!("  resets {}", local_minute(resets_at, zone)))
            });
            let heading = pad(&heading_of(window), HEADING_COLUMNS);
            format!("  {heading} {}{resets}", gauge(window, colours))
        }));
    }
    lines.push(dim(
        "\n  Percentages are consumed usage, from the newest durable observation of each provider.",
    ));
    lines.join("\n")
}

/// The name of the window and how long it lasts, unless the name says that already.
fn heading_of(window: &QuotaWindow) -> String {
    let length = match window.limit_seconds {
        None => window.label.clone(),
        Some(seconds) if seconds >= DAY => format!("{}d", whole(seconds / DAY)),
        Some(seconds) => format!("{}h", whole(seconds / HOUR)),
    };
    if length == window.label {
        length
    } else {
        format!("{} ({length})", window.label)
    }
}

fn whole(number: f64) -> String {
    ryu_js::Buffer::new().format(number.round()).to_owned()
}

/// A window that was not measured has an empty bar and a dash. It is not a window at zero.
fn gauge(window: &QuotaWindow, colours: Colours) -> String {
    let empty = |cells: usize| colours.paint(Style::Grey, &"░".repeat(cells));
    let used = used_percent(window);
    let Some(used) = used else {
        return format!("{} {}", empty(BAR_CELLS), colours.paint(Style::Bold, "—"));
    };
    let filled = (0..BAR_CELLS).filter(|cell| is_filled(*cell, used)).count();
    let style = Severity::of(window.blocked, Some(used)).style();
    format!(
        "{}{} {}",
        colours.paint(style, &"█".repeat(filled)),
        empty(BAR_CELLS - filled),
        colours.paint(Style::Bold, &percent(used))
    )
}

/// A cell stands for five percent, and is filled from its middle on.
fn is_filled(cell: usize, used: f64) -> bool {
    u32::try_from(cell).is_ok_and(|cell| used.min(100.0) / 5.0 >= f64::from(cell) + 0.5)
}
