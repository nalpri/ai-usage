//! `projects`: the places that Sessions come from, to write project groups with.

pub(crate) mod arguments;

use ai_usage_reports::portable::ProjectSource;
use ai_usage_store::text_order::TextOrder;

use crate::error::{CliError, OutputError};
use crate::output::Output;
use crate::program::Program;
use crate::report::cells::{exact, short};
use crate::report::collection::Selection;
use crate::snapshot_file::merge_files;
use crate::style::{Colours, cut, pad, pad_before};
use crate::warnings;
use arguments::ProjectsArguments;

/// The columns with their widths, and whether they are numbers.
const COLUMNS: [(&str, usize, bool); 6] = [
    ("Project", 20, false),
    ("Machine", 18, false),
    ("Harness", 12, false),
    ("Sessions", 8, true),
    ("Tokens", 10, true),
    ("Path", 48, false),
];

impl Program<'_> {
    /// Shows the places of the Sessions in these files, and of the ones of this machine when they are asked for. Without
    /// them no store is opened.
    pub(crate) async fn projects(
        &self,
        ProjectsArguments { files, is_local }: ProjectsArguments,
        output: &Output,
        errors: &Output,
    ) -> Result<(), CliError> {
        let mut merged = self
            .unless_cancelled(|| Ok(merge_files(files, &TextOrder::new()?)?))
            .await?;
        if is_local {
            merged.add(self.local_snapshot(Selection::default()).await?.snapshot)?;
        }
        let warnings = merged.warnings();
        let sources = self
            .unless_cancelled(move || Ok(merged.project_sources(&TextOrder::new()?)?))
            .await?;
        // They have their colours even where nobody sees any.
        let warnings = warnings::render(warnings::lines_of(warnings.iter()), Colours { are_shown: true });
        let told = errors.deliver(warnings).await;
        output.deliver(table(&sources)).await.map_err(OutputError::from)?;
        Ok(told.map_err(OutputError::from)?)
    }
}

fn table(sources: &[ProjectSource]) -> String {
    let titles = COLUMNS.map(|(title, ..)| title.to_owned());
    let mut text = line(titles);
    for source in sources {
        let path = if source.path.is_empty() { "—" } else { &source.path };
        text.push_str(&line([
            source.project.clone(),
            source.machine.clone(),
            source.harnesses.join(", "),
            short(exact(source.sessions)),
            short(source.tokens),
            path.to_owned(),
        ]));
    }
    text
}

fn line(cells: [String; COLUMNS.len()]) -> String {
    let cells = COLUMNS.iter().zip(cells).map(|((_, width, is_number), cell)| {
        let cell = cut(&cell, *width);
        if *is_number {
            pad_before(&cell, *width)
        } else {
            pad(&cell, *width)
        }
    });
    let cells: Vec<String> = cells.collect();
    format!("{}\n", cells.join("  "))
}
