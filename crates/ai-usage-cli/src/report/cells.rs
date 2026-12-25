//! Numbers as a table shows them. The Rust counterpart of `apps/cli/src/render/format.ts`.

use ai_usage_domain::usage_row::UsageRow;
use ai_usage_reports::report::fixed;

/// `950`, `12.4K`, `3.10M` or `2.00B`.
pub(crate) fn short(number: f64) -> String {
    if !number.is_finite() {
        String::new()
    } else if number >= 1e9 {
        format!("{}B", fixed(number / 1e9, 2))
    } else if number >= 1e6 {
        format!("{}M", fixed(number / 1e6, 2))
    } else if number >= 1e3 {
        format!("{}K", fixed(number / 1e3, 1))
    } else {
        whole(number)
    }
}

/// `45s`, `12m` or `1.5h`, and nothing when it took no time.
pub(super) fn duration(ms: Option<f64>) -> String {
    let seconds = ms.unwrap_or_default() / 1000.0;
    if seconds <= 0.0 {
        String::new()
    } else if seconds < 90.0 {
        format!("{}s", whole(seconds))
    } else if seconds < 5400.0 {
        format!("{}m", whole(seconds / 60.0))
    } else {
        format!("{}h", fixed(seconds / 3600.0, 1))
    }
}

pub(super) fn dollars(amount: f64) -> String {
    format!("${}", fixed(amount, 2))
}

/// `+1.2K/-300`.
pub(super) fn lines(added: f64, deleted: f64) -> String {
    format!("+{}/-{}", short(added), short(deleted))
}

/// A counter of a Session, unless nobody counted.
pub(super) fn tokens(row: &UsageRow, tokens: u64) -> String {
    if is_unavailable(row) {
        "n/a".to_owned()
    } else {
        short(exact(tokens))
    }
}

pub(super) fn is_unavailable(row: &UsageRow) -> bool {
    row.usage_unavailable == Some(true)
}

#[expect(clippy::cast_precision_loss, reason = "a counter is within the exact doubles")]
pub(crate) const fn exact(counter: u64) -> f64 {
    counter as f64
}

/// `String(Math.round(number))` of a number that is not negative and below 5400.
fn whole(number: f64) -> String {
    let below = number.floor();
    let rounded = if number - below >= 0.5 { below + 1.0 } else { below };
    fixed(rounded, 0)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The right columns are what `fmtNum` and `fmtDur` of the reference give.
    #[test]
    fn numbers_get_shorter() {
        for (number, expected) in [
            (0.0, "0"),
            (999.0, "999"),
            (1000.0, "1.0K"),
            (1250.0, "1.3K"),
            (999_999.0, "1000.0K"),
            (1e6, "1.00M"),
            (2_345_678.0, "2.35M"),
            (3.1e9, "3.10B"),
            (4e15, "4000000.00B"),
            (f64::INFINITY, ""),
        ] {
            assert_eq!(short(number), expected, "{number}");
        }
        for (ms, expected) in [
            (None, ""),
            (Some(0.0), ""),
            (Some(499.0), "0s"),
            (Some(500.0), "1s"),
            (Some(89_999.0), "90s"),
            (Some(90_000.0), "2m"),
            (Some(5_399_000.0), "90m"),
            (Some(5_400_000.0), "1.5h"),
        ] {
            assert_eq!(duration(ms), expected, "{ms:?}");
        }
    }
}
