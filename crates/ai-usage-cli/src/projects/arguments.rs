//! What `projects` may be asked for.

use ai_usage_domain::text::trimmed;

use crate::arguments::ArgumentError;

/// The places of the Sessions in these files of other machines.
#[derive(Debug, Eq, PartialEq)]
pub(crate) struct ProjectsArguments {
    pub(crate) files: Vec<String>,
    /// Whether the Sessions of this machine are asked for as well.
    pub(crate) is_local: bool,
}

impl ProjectsArguments {
    pub(crate) fn parse(arguments: &[String]) -> Result<Self, ArgumentError> {
        let (named, options) = arguments
            .split_first()
            .map_or(("", arguments), |(named, options)| (named.as_str(), options));
        if named != "list" {
            let message = format!("Unknown projects subcommand: {named}");
            return Err(ArgumentError(trimmed(&message).to_owned()));
        }
        let mut parsed = Self {
            files: Vec::new(),
            is_local: false,
        };
        let mut has_paths = false;
        for option in options {
            match option.as_str() {
                "--local" => parsed.is_local = true,
                "--paths" => has_paths = true,
                other if other.starts_with("--") => {
                    return Err(ArgumentError(format!("Unknown option for projects list: {other}")));
                }
                file => parsed.files.push(file.to_owned()),
            }
        }
        if !has_paths {
            return Err(ArgumentError("projects list expects --paths".to_owned()));
        }
        if parsed.files.is_empty() && !parsed.is_local {
            return Err(ArgumentError("projects list expects files or --local".to_owned()));
        }
        Ok(parsed)
    }
}
