//! What `cursor` may be asked for.

use ai_usage_domain::text::trimmed;

use crate::arguments::{ArgumentError, value_of};

#[derive(Debug, Eq, PartialEq)]
pub(crate) struct CursorArguments {
    /// The file to import.
    pub(crate) file: String,
}

impl CursorArguments {
    pub(crate) fn parse(arguments: &[String]) -> Result<Self, ArgumentError> {
        let (named, options) = arguments
            .split_first()
            .map_or(("", arguments), |(named, options)| (named.as_str(), options));
        if named != "import" {
            let message = format!("Unknown cursor subcommand: {named}");
            return Err(ArgumentError(trimmed(&message).to_owned()));
        }
        let file = value_of("cursor import", options.first().map(String::as_str))?;
        match options.get(1) {
            None => Ok(Self { file: file.to_owned() }),
            Some(other) => Err(ArgumentError(format!("Unknown option for cursor import: {other}"))),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_import_names_one_file() {
        let parse = |line: &str| {
            let arguments: Vec<String> = line.split_whitespace().map(str::to_owned).collect();
            CursorArguments::parse(&arguments).map(|parsed| parsed.file)
        };
        assert_eq!(parse("import usage.csv").unwrap(), "usage.csv");
        // One dash is the start of a name.
        assert_eq!(parse("import -").unwrap(), "-");
        for (line, message) in [
            ("", "Unknown cursor subcommand:"),
            ("export usage.csv", "Unknown cursor subcommand: export"),
            ("import", "cursor import expects a value"),
            ("import --file usage.csv", "cursor import expects a value"),
            ("import one.csv two.csv", "Unknown option for cursor import: two.csv"),
        ] {
            assert_eq!(parse(line).unwrap_err().to_string(), message, "{line}");
        }
    }
}
