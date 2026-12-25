//! `cursor`: the exports of its usage that Cursor gives a person.

pub(crate) mod arguments;

use ai_usage_config::paths::resolve_from;
use ai_usage_control::command::{Command, FileInput};
use ai_usage_control::output::Output as Answer;

use crate::error::CliError;
use crate::output::Output;
use crate::program::Program;
use arguments::CursorArguments;

/// The engine answered with something else than what the command gives.
#[derive(Debug, Eq, PartialEq, thiserror::Error)]
#[error("Cursor import result is invalid.")]
pub(crate) struct NoCursorImport;

impl Program<'_> {
    /// Hands an export to the engine, which keeps a copy of it and collects Cursor again.
    pub(crate) async fn cursor(&self, arguments: CursorArguments, output: &Output) -> Result<(), CliError> {
        // An engine that runs was started somewhere else.
        let file = resolve_from(&self.paths.working_directory, arguments.file.as_ref());
        let import = Command::ImportCursor {
            input: FileInput::OperatorFile {
                file_path: file.to_string_lossy().into_owned(),
            },
        };
        let answer = self.engine().run(import, self.cancelled).await?;
        let Answer::CursorImport {
            already_imported,
            artifact_name,
        } = answer
        else {
            return Err(NoCursorImport.into());
        };
        let copy = self
            .paths
            .installation
            .join(".ai-usage/cursor-exports")
            .join(artifact_name);
        let done = if already_imported {
            "Already imported"
        } else {
            "Imported Cursor usage export"
        };
        output.tell(format!("{done}: {}\n", copy.display())).await;
        Ok(())
    }
}
