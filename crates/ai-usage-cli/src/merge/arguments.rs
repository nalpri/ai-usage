//! The options of `merge`.

use crate::arguments::ArgumentError;
use crate::report::arguments::View;

#[derive(Clone, Debug, PartialEq)]
pub(crate) struct MergeArguments {
    pub(crate) files: Vec<String>,
    /// The Sessions of this machine are in the report as well.
    pub(crate) is_local: bool,
    pub(crate) view: View,
}

impl MergeArguments {
    pub(crate) fn parse(options: &[String]) -> Result<Self, ArgumentError> {
        let (mut files, mut is_local) = (Vec::new(), false);
        let view = View::parse(options, |other| {
            if other == "--local" {
                is_local = true;
            } else if other.starts_with("--") {
                return Err(ArgumentError(format!("Unknown option for merge: {other}")));
            } else {
                files.push(other.to_owned());
            }
            Ok(())
        })?;
        if files.is_empty() && !is_local {
            return Err(ArgumentError("merge expects files or --local".to_owned()));
        }
        Ok(Self { files, is_local, view })
    }
}
