//! The options of `snapshot`.

use crate::arguments::{ArgumentError, value_of};
use crate::report::collection::Selection;

#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) struct SnapshotArguments {
    /// The path of the file.
    pub(crate) out: String,
    pub(crate) selection: Selection,
}

impl SnapshotArguments {
    pub(crate) fn parse(options: &[String]) -> Result<Self, ArgumentError> {
        let (mut out, mut selection) = (None, Selection::default());
        let mut options = options.iter().map(String::as_str);
        while let Some(option) = options.next() {
            match option {
                "--out" => out = Some(value_of(option, options.next())?.to_owned()),
                "--harness" => selection.harness = Some(Selection::harness_of(option, options.next())?),
                "--no-cursor" => selection.has_cursor = false,
                other => return Err(ArgumentError(format!("Unknown option for snapshot: {other}"))),
            }
        }
        let out = out.ok_or_else(|| ArgumentError("snapshot expects --out <file>".to_owned()))?;
        Ok(Self { out, selection })
    }
}
