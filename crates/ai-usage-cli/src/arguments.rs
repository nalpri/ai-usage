//! What the person asked for.

use crate::machine::arguments::MachineArguments;
use crate::merge::arguments::MergeArguments;
use crate::projects::arguments::ProjectsArguments;
use crate::quota::arguments::QuotaArguments;
use crate::report::arguments::{ReportArguments, View};

/// A line that says something else than a command. The text says what, in one sentence.
#[derive(Debug, Eq, PartialEq, thiserror::Error)]
#[error("{0}")]
pub(crate) struct ArgumentError(pub(crate) String);

/// The command families that this program does not have yet. Each port takes its line away.
const NOT_PORTED: [&str; 4] = ["snapshot", "cursor", "work", "delegation"];
/// The Sessions of this machine are read again first, of every source, and not every source has its port.
const MERGE_WITH_THIS_MACHINE: &str = "merge --local";
const PROJECTS_OF_THIS_MACHINE: &str = "projects list --local";

#[derive(Debug, PartialEq)]
pub(crate) enum Command {
    Help,
    Machine(MachineArguments),
    /// One report of the Sessions in these files.
    Merge {
        files: Vec<String>,
        view: View,
    },
    /// One of [`NOT_PORTED`], or a form of another command.
    NotPorted(&'static str),
    /// The places of the Sessions in these files.
    Projects(Vec<String>),
    Quota(QuotaArguments),
    Report(ReportArguments),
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
        if named == "quota" {
            return QuotaArguments::parse(options).map(Self::Quota);
        }
        if named == "machine" {
            return MachineArguments::parse(options).map(Self::Machine);
        }
        if named == "merge" {
            return MergeArguments::parse(options).map(|MergeArguments { files, is_local, view }| {
                if is_local {
                    Self::NotPorted(MERGE_WITH_THIS_MACHINE)
                } else {
                    Self::Merge { files, view }
                }
            });
        }
        if named == "projects" {
            return ProjectsArguments::parse(options).map(|arguments| {
                if arguments.is_local {
                    Self::NotPorted(PROJECTS_OF_THIS_MACHINE)
                } else {
                    Self::Projects(arguments.files)
                }
            });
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
        for (line, family) in [
            ("snapshot --out file.json", "snapshot"),
            ("merge file.json --local --json", "merge --local"),
            ("projects list --paths file.json --local", "projects list --local"),
            ("cursor import file.csv", "cursor"),
            ("work context --checkout .", "work"),
            ("delegation list", "delegation"),
        ] {
            assert_eq!(parse(line), Ok(Command::NotPorted(family)), "{line}");
        }
    }
}
