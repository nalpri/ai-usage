//! `report`: the Sessions, and what they come to.

mod analysis;
pub(crate) mod arguments;
pub(crate) mod cells;
pub(crate) mod collection;
mod notes;
mod table;

use std::io::Write as _;

use ai_usage_control::command::Command;
use ai_usage_domain::instant::Instant;
use ai_usage_domain::provenance::InvalidPrice;
use ai_usage_domain::time_zone::ReportTimeZone;
use ai_usage_platform::clock::Clock;
use ai_usage_reports::portable::{Merged, ProjectSettings};
use ai_usage_reports::report::{Report, ReportError, ReportQuery};
use ai_usage_store::StoreSnapshot;
use ai_usage_store::served::ServedRevision;
use ai_usage_store::text_order::TextOrder;
use jiff::tz::TimeZone;
use serde_json::Value;

use crate::error::{CliError, OutputError};
use crate::output::Output;
use crate::program::Program;
use crate::stream::{StreamReader, StreamWriter, stream};
use crate::style::{Colours, Style};
use crate::warnings;
use arguments::{Format, NoSuchDay, ReportArguments, View};
use table::Table;

/// What was published for this report, and what its sources said.
#[derive(Default)]
struct Published {
    /// `None` for the revision that is current.
    revision: Option<String>,
    warnings: Vec<Value>,
}

/// How the report is written.
pub(crate) struct Writing {
    clock: Clock,
    colours: Colours,
    format: Format,
    query: ReportQuery,
    since: Result<(), NoSuchDay>,
    zone: TimeZone,
}

impl Program<'_> {
    /// Nothing is written before every Session was read and judged, and a person who stops the program before that gets
    /// nothing. From then on it is written to its end, also after a first signal, unless the terminal was closed. All of
    /// it is a document: a reader that leaves before its end makes the command fail, whatever the format.
    pub(crate) async fn report(
        &self,
        arguments: ReportArguments,
        output: &Output,
        errors: &Output,
    ) -> Result<(), CliError> {
        // The period ends when the person asks, not when the sources were read.
        let writing = self.writing(&arguments.view);
        let published = if arguments.is_stored {
            Published::default()
        } else {
            self.collect(&arguments.view).await?
        };
        let (writer, reader) = stream();
        let (cancelled, has_begun) = (self.cancelled.clone(), reader.has_begun());
        let is_given_up = move || cancelled.is_cancelled() && !has_begun();
        let reading = self.start_reading(is_given_up, move |snapshot| writing.write(snapshot, &published, writer));
        self.deliver(async { reading.await? }, reader, output, errors).await
    }

    /// How a report that is asked for now is written.
    pub(crate) fn writing(&self, view: &View) -> Writing {
        let asked_at = Instant::from(self.clock.now());
        let since = view.since.map(|length| length.before(asked_at)).transpose();
        Writing {
            clock: self.clock,
            colours: Colours {
                are_shown: view.colours.unwrap_or(self.is_terminal),
            },
            format: view.format,
            query: view.query(since.unwrap_or_default()),
            since: since.map(|_| ()),
            zone: self.zone.clone(),
        }
    }

    /// Copies what is written to the outputs, from the moment on that there is any of it.
    pub(crate) async fn deliver(
        &self,
        writing: impl Future<Output = Result<(), CliError>>,
        mut reader: StreamReader,
        output: &Output,
        errors: &Output,
    ) -> Result<(), CliError> {
        tokio::select! {
            biased;
            () = self.cancelled.cancelled() => return Err(CliError::Interrupted),
            () = reader.begin() => {}
        }
        let (written, copied) = tokio::join!(writing, reader.copy_to(output, errors));
        // Whoever reads the output left first, when the other end only says that nobody is there.
        copied.map_err(OutputError::from)?;
        written
    }

    async fn collect(&self, view: &View) -> Result<Published, CliError> {
        let command = Command::CollectFreshReport {
            harness: view.harness,
            include_cursor: view.has_cursor,
        };
        let output = self.engine().run(command, self.cancelled).await?;
        Ok(collection::published(output, view.harness, view.has_cursor)?)
    }
}

impl Writing {
    /// The outer failure is one of the store, and says which.
    fn write(
        self,
        snapshot: &StoreSnapshot,
        published: &Published,
        mut writer: StreamWriter,
    ) -> Result<Result<(), CliError>, ai_usage_store::StoreError> {
        let now = || self.now().ms();
        ServedRevision::read_when(snapshot, published.revision.as_deref(), now, |revision| {
            let report = Report::read(revision, self.query.clone(), &published.warnings)?;
            match self.write_report(report, &mut writer) {
                Ok(()) => Ok(Ok(())),
                Err(ReportFailure::Report(ReportError::Store(failure))) => Err(failure),
                Err(failure) => Ok(Err(failure.into())),
            }
        })
    }

    /// The same for the Sessions of files.
    pub(crate) fn write_files(
        self,
        merged: Merged,
        settings: &ProjectSettings,
        mut writer: StreamWriter,
    ) -> Result<(), CliError> {
        let zone = ReportTimeZone::of_host(&self.zone);
        let report = merged.into_report(self.query.clone(), settings, (self.now(), &zone), &TextOrder::new()?)?;
        Ok(self.write_report(report, &mut writer)?)
    }

    fn now(&self) -> Instant {
        Instant::from(self.clock.now())
    }

    fn write_report(&self, mut report: Report<'_>, writer: &mut StreamWriter) -> Result<(), ReportFailure> {
        self.since?;
        let warnings = warnings::render(warnings::lines_of(report.warnings()), self.colours);
        if matches!(self.format, Format::Json | Format::Csv) && !warnings.is_empty() {
            writer.remark(warnings.clone()).map_err(ReportError::from)?;
        }
        match self.format {
            Format::Table { is_wide } => {
                let text = self.table(&mut report, is_wide, &warnings)?;
                writer.write_all(text.as_bytes()).map_err(ReportError::from)?;
            }
            Format::Json => report.write_json(writer)?,
            Format::Csv => report.write_csv(writer)?,
            Format::Payload => report.write_payload(writer)?,
        }
        writer.write_all(b"\n").map_err(ReportError::from)?;
        Ok(writer.flush().map_err(ReportError::from)?)
    }

    /// The rows that were asked for, and below them what all the Sessions come to.
    fn table(&self, report: &mut Report<'_>, is_wide: bool, warnings: &str) -> Result<String, ReportFailure> {
        let mut table = Table::new(self.colours, is_wide, self.zone.clone());
        let mut priced: Result<(), InvalidPrice> = Ok(());
        let summary = report.summarize(self.now(), |row| {
            if priced.is_ok() {
                priced = table.add(row);
            }
        })?;
        priced.map_err(ReportError::from)?;
        let mut parts = vec![table.render()];
        let omitted = report.len() - report.shown();
        if omitted > 0 {
            let line = format!("  … {omitted} more rows (analytics below cover all {})", report.len());
            parts.push(self.colours.paint(Style::Dim, &line));
        }
        if let Some(warnings) = warnings.strip_suffix('\n') {
            parts.push(warnings.to_owned());
        }
        parts.push(analysis::render(&summary, self.colours));
        parts.push(notes::render(self.colours));
        Ok(parts.join("\n"))
    }
}

#[derive(Debug, thiserror::Error)]
enum ReportFailure {
    #[error(transparent)]
    Day(#[from] NoSuchDay),
    #[error(transparent)]
    Report(#[from] ReportError),
}

impl From<ReportFailure> for CliError {
    fn from(failure: ReportFailure) -> Self {
        match failure {
            ReportFailure::Day(error) => error.into(),
            ReportFailure::Report(ReportError::Write(error)) => OutputError::from(error).into(),
            ReportFailure::Report(ReportError::Store(failure)) => failure.into(),
            ReportFailure::Report(error) => error.into(),
        }
    }
}
