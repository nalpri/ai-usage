//! `merge`: one report of the usage that several machines exported.

pub(crate) mod arguments;

use ai_usage_domain::instant::Instant;
use ai_usage_reports::portable::ProjectSettings;
use ai_usage_store::StoreErrorReason;
use ai_usage_store::served::ServedRevision;
use ai_usage_store::text_order::TextOrder;

use crate::error::CliError;
use crate::output::Output;
use crate::program::Program;
use crate::snapshot_file::merge_files;
use crate::stream::stream;
use arguments::MergeArguments;

impl Program<'_> {
    /// Reports the Sessions in these files, and the ones of this machine when they are asked for. The names and groups of
    /// projects are the ones of this machine, if it has published any.
    pub(crate) async fn merge(
        &self,
        MergeArguments { files, is_local, view }: MergeArguments,
        output: &Output,
        errors: &Output,
    ) -> Result<(), CliError> {
        let writing = self.writing(&view);
        let mut merged = self
            .unless_cancelled(|| Ok(merge_files(files, &TextOrder::new()?)?))
            .await?;
        let settings = if is_local {
            let local = self.local_snapshot(view.selection).await?;
            merged.add(local.snapshot)?;
            local.settings
        } else {
            self.project_settings().await?
        };
        let (writer, reader) = stream();
        let writing = tokio::task::spawn_blocking(move || writing.write_files(merged, &settings, writer));
        let written = async { writing.await.map_err(|_| CliError::UnfinishedRead)? };
        self.deliver(written, reader, output, errors).await
    }

    async fn project_settings(&self) -> Result<ProjectSettings, CliError> {
        let now = Instant::from(self.clock.now()).ms();
        let read = self.read_store(move |snapshot| ServedRevision::read(snapshot, None, now, ProjectSettings::read));
        match read.await {
            Err(CliError::Store(error)) if is_nothing_published(error.reason()) => Ok(ProjectSettings::default()),
            settings => settings,
        }
    }
}

const fn is_nothing_published(reason: StoreErrorReason) -> bool {
    matches!(
        reason,
        StoreErrorReason::RevisionUnavailable | StoreErrorReason::StoreMissing
    )
}
