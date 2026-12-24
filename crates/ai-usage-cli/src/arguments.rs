//! What the person asked for.

use crate::quota::arguments::QuotaArguments;

/// A line that says something else than a command. The text says what, in one sentence.
#[derive(Debug, Eq, PartialEq, thiserror::Error)]
#[error("{0}")]
pub(crate) struct ArgumentError(pub(crate) String);

/// The command families that this program does not have yet. Each port takes its line away.
const NOT_PORTED: [&str; 8] = [
    "report",
    "snapshot",
    "merge",
    "machine",
    "projects",
    "cursor",
    "work",
    "delegation",
];
/// What a line without the name of a command asks for.
const DEFAULT: &str = "report";

#[derive(Debug, Eq, PartialEq)]
pub(crate) enum Command {
    Help,
    /// One of [`NOT_PORTED`].
    NotPorted(&'static str),
    Quota(QuotaArguments),
}

impl Command {
    pub(crate) fn parse(arguments: &[String]) -> Result<Self, ArgumentError> {
        if arguments
            .iter()
            .any(|argument| argument == "-h" || argument == "--help")
        {
            return Ok(Self::Help);
        }
        if let Some((family, options)) = arguments.split_first()
            && family == "quota"
        {
            return QuotaArguments::parse(options).map(Self::Quota);
        }
        // Whatever names no command is an option of the report, as it is in the reference.
        let named = arguments.first().map_or(DEFAULT, String::as_str);
        let family = NOT_PORTED.into_iter().find(|family| *family == named);
        Ok(Self::NotPorted(family.unwrap_or(DEFAULT)))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parse(line: &str) -> Result<Command, ArgumentError> {
        let arguments: Vec<String> = line.split_whitespace().map(str::to_owned).collect();
        Command::parse(&arguments)
    }

    #[test]
    fn help_wins_wherever_it_is_asked_for() {
        for line in [
            "--help",
            "-h",
            "quota --live --help",
            "delegation start -h",
            "analyses --help",
        ] {
            assert_eq!(parse(line), Ok(Command::Help), "{line}");
        }
    }

    #[test]
    fn the_other_families_say_that_they_are_not_ported() {
        for (line, family) in [
            ("", "report"),
            ("report --json", "report"),
            ("--since 24h", "report"),
            ("analyses prepare", "report"),
            ("snapshot --out file.json", "snapshot"),
            ("merge", "merge"),
            ("machine set-label Desk", "machine"),
            ("projects list --paths", "projects"),
            ("cursor import file.csv", "cursor"),
            ("work context --checkout .", "work"),
            ("delegation list", "delegation"),
        ] {
            assert_eq!(parse(line), Ok(Command::NotPorted(family)), "{line}");
        }
    }
}
