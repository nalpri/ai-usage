//! The report as a table for a spreadsheet, one Session on a line. The Rust counterpart of `usageRowCsvColumns` of
//! `packages/report-core/src/csv.ts`.

use std::io::Write;

use ai_usage_domain::json_input::from_str;
use ai_usage_domain::json_output::stringify;
use ai_usage_store::StoreFailure;
use serde_json::Value;

use super::number::fixed;
use super::{Report, ReportError};

/// What a column holds.
#[derive(Clone, Copy, Debug)]
enum Cell {
    /// A text, which a spreadsheet must not take for a formula.
    Text(&'static str),
    OfSource(&'static str),
    Models,
    /// A number or a flag.
    Plain(&'static str),
    /// A flag that is not there is not set.
    Flag(&'static str),
    /// Dollars, to a hundredth of a cent.
    Cost(&'static str),
    /// How much of what RTK read it left out.
    SavedShare,
}

const COLUMNS: [(&str, Cell); 37] = [
    ("date", Cell::Text("date")),
    ("end_date", Cell::Text("endDate")),
    ("active_date", Cell::Text("activeDate")),
    ("harness", Cell::Text("harness")),
    ("machine", Cell::OfSource("machineLabel")),
    ("machine_id", Cell::OfSource("machineId")),
    ("provider", Cell::Text("provider")),
    ("session", Cell::Text("name")),
    ("model", Cell::Text("model")),
    ("models", Cell::Models),
    ("project", Cell::Text("project")),
    ("input", Cell::Plain("tokIn")),
    ("output", Cell::Plain("tokOut")),
    ("cache_read", Cell::Plain("tokCr")),
    ("cache_write", Cell::Plain("tokCw")),
    ("fresh_tokens", Cell::Plain("freshTokens")),
    ("total_tokens", Cell::Plain("tokenTotal")),
    ("cost_actual", Cell::Plain("costActual")),
    ("cost_quota", Cell::Plain("costQuota")),
    ("cost_approx_api", Cell::Cost("costApprox")),
    ("cost_known", Cell::Plain("costKnown")),
    ("calls", Cell::Plain("calls")),
    ("duration_ms", Cell::Plain("durationMs")),
    ("turns", Cell::Plain("turns")),
    ("tools", Cell::Plain("tools")),
    ("lines_added", Cell::Plain("linesAdded")),
    ("lines_deleted", Cell::Plain("linesDeleted")),
    ("line_delta", Cell::Plain("lineDelta")),
    ("rtk_saved_tokens", Cell::Plain("rtkSavedTokens")),
    ("rtk_input_tokens", Cell::Plain("rtkInputTokens")),
    ("rtk_output_tokens", Cell::Plain("rtkOutputTokens")),
    ("rtk_savings_pct", Cell::SavedShare),
    ("rtk_command_count", Cell::Plain("rtkCommandCount")),
    ("subagent", Cell::Flag("subagent")),
    ("partial", Cell::Flag("partial")),
    ("usage_unavailable", Cell::Flag("usageUnavailable")),
    ("ambiguous", Cell::Flag("ambiguous")),
];

impl Report<'_> {
    /// Writes all the Sessions, whatever a table is limited to, without an end of line after the last.
    pub fn write_csv(&mut self, out: &mut impl Write) -> Result<(), ReportError> {
        out.write_all(COLUMNS.map(|(name, _)| name).join(",").as_bytes())?;
        self.visit(usize::MAX, |row| {
            let row: Value = from_str(&row.json()?).map_err(|error| StoreFailure::corrupt(error.to_string()))?;
            let cells = COLUMNS.map(|(_, cell)| cell.of(&row));
            out.write_all(b"\n")?;
            out.write_all(cells.join(",").as_bytes())?;
            Ok(())
        })
    }
}

impl Cell {
    fn of(self, row: &Value) -> String {
        let text = |value: Option<&Value>| textual(value.and_then(Value::as_str).unwrap_or_default());
        let number = |name: &str| row.get(name).and_then(Value::as_f64).unwrap_or_default();
        match self {
            Self::Text(name) => text(row.get(name)),
            Self::OfSource(name) => text(row.get("source").and_then(|source| source.get(name))),
            Self::Models => {
                let models = row.get("models").and_then(Value::as_array);
                let models = models.into_iter().flatten().filter_map(Value::as_str);
                textual(&models.collect::<Vec<_>>().join("|"))
            }
            Self::Plain(name) => row
                .get(name)
                .filter(|value| !value.is_null())
                .map_or_else(String::new, stringify),
            Self::Flag(name) => (row.get(name) == Some(&Value::Bool(true))).to_string(),
            Self::Cost(name) => fixed(number(name), 4),
            Self::SavedShare => {
                let (saved, input) = (number("rtkSavedTokens"), number("rtkInputTokens"));
                if saved > 0.0 && input > 0.0 {
                    fixed(saved / input * 100.0, 2)
                } else {
                    String::new()
                }
            }
        }
    }
}

fn textual(text: &str) -> String {
    let is_formula = text.starts_with(['=', '+', '-', '@', '\t', '\r']);
    let shown = if is_formula {
        format!("'{text}")
    } else {
        text.to_owned()
    };
    if shown.contains(['"', ',', '\r', '\n']) {
        format!("\"{}\"", shown.replace('"', "\"\""))
    } else {
        shown
    }
}
