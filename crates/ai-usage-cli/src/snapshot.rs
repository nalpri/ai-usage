//! `snapshot`: the usage of this machine as a file, for `merge` on another one.

pub(crate) mod arguments;
mod file;

use ai_usage_domain::instant::Instant;
use ai_usage_reports::portable::LocalSnapshot;
use ai_usage_store::served::ServedRevision;
use uuid::Uuid;

use crate::error::{CliError, OutputError};
use crate::output::Output;
use crate::program::Program;
use crate::report::collection::Selection;
use crate::style::Colours;
use crate::warnings;
use arguments::SnapshotArguments;
pub(crate) use file::ExportFileError;

impl Program<'_> {
    /// Writes the file whole or not at all, and never makes it before the engine read the histories.
    pub(crate) async fn snapshot(
        &self,
        SnapshotArguments { out, selection }: SnapshotArguments,
        output: &Output,
        errors: &Output,
    ) -> Result<(), CliError> {
        let local = self.local_snapshot(selection).await?;
        // They have their colours even where nobody sees any.
        let warnings = warnings::lines_of(&local.snapshot.warnings());
        let warnings = warnings::render(&warnings, Colours { are_shown: true });
        let text = self
            .unless_cancelled(move || {
                let host = rustix::system::uname();
                Ok(local.export(&host.nodename().to_string_lossy(), &Uuid::new_v4().to_string())?)
            })
            .await?;
        // A signal waits for the end of it, so that no temporary file is left.
        file::write_private(&out, &text)?;
        let told = errors.deliver(warnings).await;
        output.tell(format!("Wrote {out}\n")).await;
        Ok(told.map_err(OutputError::from)?)
    }

    /// The Sessions of this machine, after the engine read these histories again.
    pub(crate) async fn local_snapshot(&self, selection: Selection) -> Result<LocalSnapshot, CliError> {
        let published = self.collect(selection).await?;
        let clock = self.clock;
        self.read_store(move |snapshot| {
            let now = || Instant::from(clock.now()).ms();
            ServedRevision::read_when(snapshot, published.revision.as_deref(), now, |revision| {
                LocalSnapshot::read(revision, selection.into(), published.warnings)
            })
        })
        .await
    }
}
