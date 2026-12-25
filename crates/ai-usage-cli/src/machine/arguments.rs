//! What `machine` may be asked for.

use crate::arguments::{ArgumentError, value_of};

#[derive(Debug, Eq, PartialEq)]
pub(crate) enum MachineArguments {
    Show,
    /// The name that the machine gets.
    Rename(String),
}

impl MachineArguments {
    pub(crate) fn parse(arguments: &[String]) -> Result<Self, ArgumentError> {
        let Some((named, rest)) = arguments.split_first() else {
            return Ok(Self::Show);
        };
        if named != "set-label" {
            return Err(ArgumentError(format!("Unknown machine subcommand: {named}")));
        }
        let label = value_of("machine set-label", rest.first().map(String::as_str))?;
        match rest.get(1) {
            None => Ok(Self::Rename(label.to_owned())),
            Some(other) => Err(ArgumentError(format!("Unknown option for machine set-label: {other}"))),
        }
    }
}
