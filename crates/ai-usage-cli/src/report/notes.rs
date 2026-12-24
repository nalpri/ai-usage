//! What a person has to know to read the table.

use crate::style::{Colours, Style};

const NOTES: [&str; 9] = [
    "Codex tokens are cumulative observed counters (proxy, not billing); duration sums recorded active task intervals, while session analysis preserves the full elapsed span and idle gaps.",
    "OpenCode duration sums completed assistant intervals instead of wall-clock gaps; rows marked ~ contain an open or unusable interval. Model history and API value are segmented by provider/model, while session analysis preserves elapsed time and pauses.",
    "Cursor rows marked ~ are partial (counts stored server-side).",
    "↳ = sub-agent session or parent with child sub-agents.",
    "? = Cursor CSV reconciliation was ambiguous; totals are best-effort.",
    "usage unavailable = session found in prompt history, but detailed local token counters are missing.",
    "Tracked lines: OpenCode/Cursor only (Claude Code/Codex expose none locally).",
    "RTK = saved-token percentage from RTK commands matched by project path and session time window.",
    "$API = hypothetical cost at current API rates (subscriptions bill differently); ? = no public rate.",
];

pub(super) fn render(colours: Colours) -> String {
    colours.paint(Style::Dim, &format!("\nNotes: {}", NOTES.join(" ")))
}
