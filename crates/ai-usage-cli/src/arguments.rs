//! What the person asked for.

use crate::cursor::arguments::CursorArguments;
use crate::machine::arguments::MachineArguments;
use crate::merge::arguments::MergeArguments;
use crate::projects::arguments::ProjectsArguments;
use crate::quota::arguments::QuotaArguments;
use crate::report::arguments::ReportArguments;
use crate::snapshot::arguments::SnapshotArguments;

/// A line that says something else than a command. The text says what, in one sentence.
#[derive(Debug, Eq, PartialEq, thiserror::Error)]
#[error("{0}")]
pub(crate) struct ArgumentError(pub(crate) String);

/// The command families that this program does not have yet. Each port takes its line away.
const NOT_PORTED: [&str; 2] = ["work", "delegation"];

#[derive(Debug, PartialEq)]
pub(crate) enum Command {
    Cursor(CursorArguments),
    Help,
    Machine(MachineArguments),
    Merge(MergeArguments),
    /// One of [`NOT_PORTED`].
    NotPorted(&'static str),
    Projects(ProjectsArguments),
    Quota(QuotaArguments),
    Report(ReportArguments),
    Snapshot(SnapshotArguments),
}

impl Command {
    pub(crate) fn parse(arguments: &[String]) -> Result<Self, ArgumentError> {
        // The runtime of the reference takes a first `--` away.
        let arguments = match arguments {
            [first, rest @ ..] if first == "--" => rest,
            all => all,
        };
        if arguments
            .iter()
            .any(|argument| argument == "-h" || argument == "--help")
        {
            return Ok(Self::Help);
        }
        let (named, options) = arguments
            .split_first()
            .map_or(("", arguments), |(named, options)| (named.as_str(), options));
        if named == "cursor" {
            return CursorArguments::parse(options).map(Self::Cursor);
        }
        if named == "quota" {
            return QuotaArguments::parse(options).map(Self::Quota);
        }
        if named == "machine" {
            return MachineArguments::parse(options).map(Self::Machine);
        }
        if named == "merge" {
            return MergeArguments::parse(options).map(Self::Merge);
        }
        if named == "projects" {
            return ProjectsArguments::parse(options).map(Self::Projects);
        }
        if named == "snapshot" {
            return SnapshotArguments::parse(options).map(Self::Snapshot);
        }
        if let Some(family) = NOT_PORTED.into_iter().find(|family| *family == named) {
            return Ok(Self::NotPorted(family));
        }
        // Whatever names no command is an option of the report, as it is in the reference.
        let options = if named == "report" { options } else { arguments };
        ReportArguments::parse(options).map(Self::Report)
    }
}

/// What follows an option that needs a value.
pub(crate) fn value_of<'a>(option: &str, next: Option<&'a str>) -> Result<&'a str, ArgumentError> {
    next.filter(|value| !value.is_empty() && !value.starts_with("--"))
        .ok_or_else(|| ArgumentError(format!("{option} expects a value")))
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
        for (line, family) in [("work context --checkout .", "work"), ("delegation list", "delegation")] {
            assert_eq!(parse(line), Ok(Command::NotPorted(family)), "{line}");
        }
    }
}
