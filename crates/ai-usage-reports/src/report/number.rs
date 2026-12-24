//! Numbers as JavaScript writes and counts them.

/// `Number.prototype.toFixed`.
pub fn fixed(amount: f64, digits: u8) -> String {
    /// Above it, JavaScript writes as many digits as the number needs.
    const LARGEST: f64 = 1e21;
    let mut buffer = ryu_js::Buffer::new();
    if amount.abs() >= LARGEST {
        return buffer.format(amount).to_owned();
    }
    // Adding zero takes the sign from a negative one.
    buffer.format_to_fixed(amount + 0.0, digits).to_owned()
}

/// A counter for a sum. Sums are doubles in the reference, and a report may go past what they count one by one.
#[expect(clippy::cast_precision_loss, reason = "a counter is within the exact doubles")]
pub(super) const fn count(counter: u64) -> f64 {
    counter as f64
}

#[cfg(test)]
mod tests {
    use super::fixed;

    /// The right column is what `toFixed` gives.
    #[test]
    fn fixed_rounds_as_javascript_does() {
        for (amount, digits, expected) in [
            (0.0, 2, "0.00"),
            (-0.0, 2, "0.00"),
            (1.005, 2, "1.00"),
            (1.45, 1, "1.4"),
            (2.5, 0, "3"),
            (0.5, 0, "1"),
            (8.345, 2, "8.35"),
            (1e20, 2, "100000000000000000000.00"),
            (1e21, 2, "1e+21"),
            (1.5e300, 4, "1.5e+300"),
            (f64::INFINITY, 2, "Infinity"),
        ] {
            assert_eq!(fixed(amount, digits), expected, "{amount}");
        }
    }
}
