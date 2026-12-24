//! Writing the body of an answer.

use std::io;

use serde::Serialize;
use serde_json::ser::Formatter;

/// Why an answer has no body.
#[derive(Debug, thiserror::Error)]
pub enum Unwritten {
    #[error("it has more than {0} bytes")]
    TooLarge(usize),
    #[error(transparent)]
    Json(serde_json::Error),
}

/// The JSON of an answer, as `JSON.stringify` writes it: its length counts against the limits of the operation. Nothing is
/// written past `maximum` bytes.
pub fn to_json<T: Serialize>(answer: &T, maximum: usize) -> Result<Vec<u8>, Unwritten> {
    let mut json = Bounded {
        written: Vec::new(),
        maximum,
    };
    match answer.serialize(&mut serde_json::Serializer::with_formatter(&mut json, Numbers)) {
        Ok(()) => Ok(json.written),
        Err(error) if error.io_error_kind() == Some(TOO_LARGE) => Err(Unwritten::TooLarge(maximum)),
        Err(error) => Err(Unwritten::Json(error)),
    }
}

const TOO_LARGE: io::ErrorKind = io::ErrorKind::FileTooLarge;

struct Bounded {
    written: Vec<u8>,
    maximum: usize,
}

impl io::Write for Bounded {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        if self.written.len() + bytes.len() > self.maximum {
            return Err(TOO_LARGE.into());
        }
        self.written.extend_from_slice(bytes);
        Ok(bytes.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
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
            assert_eq!(to_json(&[number], 100).unwrap(), format!("[{written}]").into_bytes());
        }
    }

    #[test]
    fn an_answer_is_written_up_to_its_limit() {
        assert_eq!(to_json(&["four"], 8).unwrap(), br#"["four"]"#);
        assert!(matches!(to_json(&["four"], 7), Err(Unwritten::TooLarge(7))));
    }
}
