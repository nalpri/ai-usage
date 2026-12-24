//! What the engine was started to do.

use std::ffi::OsString;
use std::path::PathBuf;

use ai_usage_control::bounds;
use ai_usage_control::document::Document as _;
use ai_usage_control::envelope::CommandRequest;
use ai_usage_control::error::ContractError;

#[derive(Clone, Debug, PartialEq)]
pub(crate) enum Mode {
    /// Collects, publishes and answers its clients until it is told to stop.
    Serve {
        /// On 127.0.0.1. The host picks one for 0.
        port: u16,
    },
    /// Runs one command as an engine nobody can reach, writes how it ended, and ends.
    Once(Box<CommandRequest>),
    /// Says whether the store, its lease and the way to its engine are as they should be. It changes nothing.
    Check,
    /// Copies the store, also while an engine writes it.
    BackUp {
        /// As it was given: a relative one starts where the operator is.
        directory: PathBuf,
    },
}

/// Why there is no mode. Only the tests read it: a journal is no place for the arguments.
#[derive(Clone, Debug, PartialEq, thiserror::Error)]
pub(crate) enum ArgumentError {
    #[error("Usage engine mode must be serve, once, check, or backup.")]
    UnknownMode,
    #[error("Usage engine serve syntax is: serve [--port <0..65535>].")]
    ServeSyntax,
    #[error("Usage engine port must be a canonical decimal integer.")]
    PortNotCanonical,
    #[error("Usage engine port must be between 0 and 65535.")]
    PortOutOfRange,
    #[error("Usage engine once syntax is: once <command-request-json>.")]
    OnceSyntax,
    #[error("Usage engine foreground command exceeds its byte limit.")]
    CommandTooLarge,
    #[error(transparent)]
    Command(#[from] ContractError),
    #[error("Usage engine check does not accept additional arguments.")]
    CheckSyntax,
    #[error("Usage engine backup syntax is: backup --to <directory>.")]
    BackupSyntax,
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
            [Some("once"), Some(request)] => {
                if request.len() > bounds::COMMAND {
                    return Err(ArgumentError::CommandTooLarge);
                }
                Ok(Self::Once(Box::new(CommandRequest::from_json(request)?)))
            }
            [Some("once"), ..] => Err(ArgumentError::OnceSyntax),
            [Some("check")] => Ok(Self::Check),
            [Some("check"), ..] => Err(ArgumentError::CheckSyntax),
            [Some("backup"), Some("--to"), _] => match arguments.last() {
                Some(directory) if !directory.is_empty() => Ok(Self::BackUp {
                    directory: directory.into(),
                }),
                Some(_) | None => Err(ArgumentError::BackupSyntax),
            },
            [Some("backup"), ..] => Err(ArgumentError::BackupSyntax),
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
#[allow(clippy::panic, reason = "a request that is not read fails its test")]
mod tests {
    use ai_usage_control::command::Command;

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
            ("check", Ok(Mode::Check)),
            ("check --deep", Err(ArgumentError::CheckSyntax)),
            (
                "backup --to copies/today",
                Ok(Mode::BackUp {
                    directory: "copies/today".into(),
                }),
            ),
            ("backup copies", Err(ArgumentError::BackupSyntax)),
            ("backup --to", Err(ArgumentError::BackupSyntax)),
            ("backup --to one two", Err(ArgumentError::BackupSyntax)),
            ("once", Err(ArgumentError::OnceSyntax)),
            ("once {} {}", Err(ArgumentError::OnceSyntax)),
            ("", Err(ArgumentError::UnknownMode)),
            ("Serve", Err(ArgumentError::UnknownMode)),
        ] {
            assert_eq!(parse(line), expected, "{line}");
        }
        let empty = ["backup", "--to", ""].map(OsString::from);
        assert_eq!(Mode::parse(empty), Err(ArgumentError::BackupSyntax));
    }

    #[test]
    fn a_command_is_read_from_its_request_and_from_nothing_else() {
        let parse = |request: String| Mode::parse(["once".to_owned(), request].map(OsString::from));
        let request = r#"{"command":{"command":"publish"},"commandId":"command-1","protocolVersion":5}"#;
        let Ok(Mode::Once(read)) = parse(request.to_owned()) else {
            panic!("the request was not read");
        };
        assert_eq!(
            (read.command, read.command_id.as_str()),
            (Command::Publish, "command-1")
        );
        for refused in ["", "publish", "{}", &request.replace(":5}", ":4}")] {
            assert!(
                matches!(parse(refused.to_owned()), Err(ArgumentError::Command(_))),
                "{refused}"
            );
        }
        let padded = format!("{request}{}", " ".repeat(bounds::COMMAND));
        assert_eq!(parse(padded), Err(ArgumentError::CommandTooLarge));
    }
}
