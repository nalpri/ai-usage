//! Writing the body of an answer.

use std::io;

use serde::Serialize;
use serde_json::ser::Formatter;

/// The JSON of an answer, as `JSON.stringify` writes it: its length counts against the limits of the operation.
pub fn to_json<T: Serialize>(answer: &T) -> Result<Vec<u8>, serde_json::Error> {
    let mut json = Vec::new();
    answer.serialize(&mut serde_json::Serializer::with_formatter(&mut json, Numbers))?;
    Ok(json)
}

/// `20` and `0.000001`, where serde writes `20.0` and `1e-6`.
struct Numbers;

impl Formatter for Numbers {
    fn write_f64<W: ?Sized + io::Write>(&mut self, writer: &mut W, value: f64) -> io::Result<()> {
        writer.write_all(ryu_js::Buffer::new().format_finite(value).as_bytes())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn numbers_are_written_as_javascript_writes_them() {
        for (number, written) in [
            (20.0, "20"),
            (-0.0, "0"),
            (12.5, "12.5"),
            (33.333_333_333_333_336, "33.333333333333336"),
            (0.000_001, "0.000001"),
            (0.000_000_1, "1e-7"),
            (1e21, "1e+21"),
            (123_456_789_012_345_680_000.0, "123456789012345680000"),
            (f64::INFINITY, "null"),
        ] {
            assert_eq!(to_json(&[number]).unwrap(), format!("[{written}]").into_bytes());
        }
    }
}
