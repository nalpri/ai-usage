//! What the engine was started to do.

use std::ffi::OsString;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum Mode {
    /// Collects, publishes and answers its clients until it is told to stop.
    Serve {
        /// On 127.0.0.1. The host picks one for 0.
        port: u16,
    },
    /// A mode of the TypeScript engine that this one does not have yet.
    NotPorted(&'static str),
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, thiserror::Error)]
pub(crate) enum ArgumentError {
    #[error("Usage engine mode must be serve, once, check, or backup.")]
    UnknownMode,
    #[error("Usage engine serve syntax is: serve [--port <0..65535>].")]
    ServeSyntax,
    #[error("Usage engine port must be a canonical decimal integer.")]
    PortNotCanonical,
    #[error("Usage engine port must be between 0 and 65535.")]
    PortOutOfRange,
}

impl Mode {
    pub(crate) fn parse(arguments: impl IntoIterator<Item = OsString>) -> Result<Self, ArgumentError> {
        let arguments: Vec<OsString> = arguments.into_iter().collect();
        let texts: Vec<Option<&str>> = arguments.iter().map(|argument| argument.to_str()).collect();
        match texts.as_slice() {
            [Some("serve")] => Ok(Self::Serve { port: 0 }),
            [Some("serve"), Some("--port"), Some(port)] => Ok(Self::Serve {
                port: parse_port(port)?,
            }),
            [Some("serve"), ..] => Err(ArgumentError::ServeSyntax),
            [Some("once"), ..] => Ok(Self::NotPorted("once")),
            [Some("check"), ..] => Ok(Self::NotPorted("check")),
            [Some("backup"), ..] => Ok(Self::NotPorted("backup")),
            _ => Err(ArgumentError::UnknownMode),
        }
    }
}

fn parse_port(text: &str) -> Result<u16, ArgumentError> {
    let is_canonical = (1..=5).contains(&text.len())
        && text.bytes().all(|byte| byte.is_ascii_digit())
        && (text == "0" || !text.starts_with('0'));
    if !is_canonical {
        return Err(ArgumentError::PortNotCanonical);
    }
    text.parse().map_err(|_| ArgumentError::PortOutOfRange)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_mode_is_read_from_its_arguments() {
        let parse = |line: &str| Mode::parse(line.split_whitespace().map(OsString::from));
        for (line, expected) in [
            ("serve", Ok(Mode::Serve { port: 0 })),
            ("serve --port 0", Ok(Mode::Serve { port: 0 })),
            ("serve --port 65535", Ok(Mode::Serve { port: 65_535 })),
            ("serve --port 65536", Err(ArgumentError::PortOutOfRange)),
            ("serve --port 080", Err(ArgumentError::PortNotCanonical)),
            ("serve --port +80", Err(ArgumentError::PortNotCanonical)),
            ("serve --port 100000", Err(ArgumentError::PortNotCanonical)),
            ("serve --port", Err(ArgumentError::ServeSyntax)),
            ("serve --verbose", Err(ArgumentError::ServeSyntax)),
            ("serve --port 80 --port 81", Err(ArgumentError::ServeSyntax)),
            ("check", Ok(Mode::NotPorted("check"))),
            ("", Err(ArgumentError::UnknownMode)),
            ("Serve", Err(ArgumentError::UnknownMode)),
        ] {
            assert_eq!(parse(line), expected, "{line}");
        }
    }
}
