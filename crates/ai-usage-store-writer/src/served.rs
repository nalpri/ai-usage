//! The report that readers are served: its revisions, and which one is current.
//!
//! A revision is written in the transaction that makes it current, so a reader finds a whole one or the one before it,
//! whatever happens to the writer. It never changes afterwards, but for the time until which it is kept for a reader that
//! holds an older one.

mod digest;
mod readable;
mod retention;
mod revision;

use ai_usage_config::config::Config;
use ai_usage_config::sections::project_aliases::ProjectAlias;
use ai_usage_config::sections::project_groups::ProjectGroup;
use ai_usage_domain::json_output::{canonical, sha256_hex, stringify};
use ai_usage_platform::interruption::{InterruptionPoint, interruption_point};
use ai_usage_store::{StoreError, StoreErrorReason, StoreFailure};
use jiff::{SignedDuration, Timestamp};
use rusqlite::{Connection, OptionalExtension as _, params};
use serde_json::{Value, json};
use thiserror::Error;
use uuid::Uuid;

use crate::StoreWriter;
use crate::projection::Report;
use digest::{CaptureDigest, Digested};
use readable::require_readable;
pub(crate) use revision::PROJECTION_SCHEMA_VERSION;
use revision::{Generations, Record};

pub use retention::{RetainedRevisions, retain};

const PUBLISH: &str = "publishServedReportRevision";

/// The Sessions a report can have.
pub const MAX_SESSIONS: u64 = 50_000;
/// The rows, the support and the local context of a report.
const MAX_CAPTURE_BYTES: u64 = 128 * 1024 * 1024;
/// All that a revision stores.
const MAX_PROJECTION_BYTES: u64 = 512 * 1024 * 1024;

/// How long a revision is kept for its readers once another one is current.
const KEPT: SignedDuration = SignedDuration::from_mins(5);
/// The current revision is dated anew when it has no more than this left, so that whoever begins to read it has time.
const RENEWED_WITHIN: SignedDuration = SignedDuration::from_mins(1);
/// How many times a report is made whose configuration changes meanwhile. Whoever asked can ask again.
const ATTEMPTS: u8 = 3;

/// What the configuration says about reports.
#[derive(Clone, Debug)]
pub struct ReportSettings {
    fingerprint: String,
    pub(crate) project_aliases: Vec<ProjectAlias>,
    /// As they were written, for the readers that may know more members.
    group_configs: Value,
    pub(crate) project_groups: Vec<ProjectGroup>,
}

impl ReportSettings {
    pub fn of(config: &Config) -> Self {
        let document = config.document();
        Self {
            // Any other setting counts too: the readers of a report tell from it whether the configuration changed.
            fingerprint: sha256_hex(&canonical(&Value::Object(document.clone()))),
            project_aliases: config.project_aliases.clone(),
            group_configs: document.get("projectGroups").cloned().unwrap_or_else(|| json!([])),
            project_groups: config.project_groups.clone(),
        }
    }

    pub(crate) fn group_configs(&self) -> &Value {
        &self.group_configs
    }
}

/// What one publication found out and the next one need not look at again.
#[derive(Debug, Default)]
pub struct Findings {
    /// The last revision that was seen to be whole and unaltered. Nothing changes one once it is published, so each is
    /// looked at once.
    whole: Option<String>,
    too_large: Option<TooLarge>,
}

/// The last report that would have had more than one can have. Another one of the same rows and settings would too.
#[derive(Debug)]
struct TooLarge {
    generations: Generations,
    config_fingerprint: String,
    message: String,
}

impl Findings {
    fn trust(&mut self, record: &Record, store: &Connection) -> bool {
        let is_known = self.whole.as_ref() == Some(&record.revision);
        // One that fails is replaced by a revision made from the rows.
        if !is_known && record.require_reusable(store).is_ok() {
            self.whole = Some(record.revision.clone());
            return true;
        }
        is_known
    }

    fn require_other_report(&self, generations: Generations, settings: &ReportSettings) -> Result<(), StoreFailure> {
        match &self.too_large {
            Some(found) if found.generations == generations && found.config_fingerprint == settings.fingerprint => {
                Err(StoreFailure::stated(StoreErrorReason::InvalidInput, &found.message))
            }
            _ => Ok(()),
        }
    }
}

/// The revision that is current after a publication.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Publication {
    pub revision: String,
    pub published_at: Timestamp,
    pub row_count: u64,
    pub rows_bytes: u64,
    pub outcome: PublicationOutcome,
    /// How many rows the revision before it has, and how many bytes they take.
    pub previous: Option<(u64, u64)>,
    /// Titles of Claude Desktop that were not used, because what is stored of their Session cannot be read.
    pub desktop_titles_skipped: u64,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum PublicationOutcome {
    /// The report says something else than the one before.
    New,
    /// It says the same, and is served for longer.
    Renewed,
    /// It says the same, and was dated a short time ago.
    Unchanged,
}

/// Why nothing was published. The current revision stays.
#[derive(Debug, Error)]
pub enum PublishError<E> {
    #[error("the settings of the report could not be read")]
    Settings(E),
    #[error(transparent)]
    Store(StoreError),
}

/// Publishes what the store holds now, unless the current revision says the same.
///
/// The rows are read, projected and written one by one, in one transaction. A report that would be too large fails with
/// [`StoreErrorReason::InvalidInput`]. As long as neither the rows nor the configuration change, the next one fails with it
/// at once.
///
/// `read_settings` is asked before the report is made and once it is. A report of settings that are not those of the
/// configuration any more is never served, and is made again.
pub fn publish<E>(
    writer: &mut StoreWriter,
    read_settings: impl Fn() -> Result<ReportSettings, E>,
    now: Timestamp,
    findings: &mut Findings,
) -> Result<Publication, PublishError<E>> {
    let mut settings = read_settings().map_err(PublishError::Settings)?;
    let mut attempts_left = ATTEMPTS;
    loop {
        attempts_left -= 1;
        let mut changed = None;
        let published = writer.transaction(PUBLISH, |store| {
            let publication = publish_in(store, &settings, now, findings)?;
            match read_settings() {
                Ok(read) if read.fingerprint == settings.fingerprint => Ok(publication),
                read => {
                    changed = Some(read);
                    Err(StoreFailure::stated(
                        StoreErrorReason::StorageFailure,
                        "The configuration changed while the report was made",
                    ))
                }
            }
        });
        match changed {
            Some(read) if attempts_left > 0 => settings = read.map_err(PublishError::Settings)?,
            _ => {
                let publication = published.map_err(PublishError::Store)?;
                // It was looked at before it was completed.
                findings.whole = Some(publication.revision.clone());
                return Ok(publication);
            }
        }
    }
}

fn publish_in(
    store: &Connection,
    settings: &ReportSettings,
    now: Timestamp,
    findings: &mut Findings,
) -> Result<Publication, StoreFailure> {
    let generations = Generations::read(store)?;
    let current = Record::current(store)?;
    if let Some(current) = &current
        && current.generations == generations
        && current.config_fingerprint == settings.fingerprint
        && findings.trust(current, store)
    {
        return renew(store, current, now, 0);
    }
    findings.require_other_report(generations, settings)?;
    let made = make(store, settings, now, findings, generations, current.as_ref());
    if let Err(StoreFailure::Stated {
        reason: StoreErrorReason::InvalidInput,
        message,
        ..
    }) = &made
    {
        findings.too_large = Some(TooLarge {
            generations,
            config_fingerprint: settings.fingerprint.clone(),
            message: message.clone(),
        });
    }
    made
}

/// Makes the report. It is only stored when it says something else than the current one.
fn make(
    store: &Connection,
    settings: &ReportSettings,
    now: Timestamp,
    findings: &mut Findings,
    generations: Generations,
    current: Option<&Record>,
) -> Result<Publication, StoreFailure> {
    let context = local_context(store, settings)?;
    let report = Report::assemble(store, &context.machine_id, settings, now)?;
    let digested = digest(store, &report, &context.document)?;
    let support = stringify(&Value::Object(report.support().clone()));
    require_capacity(digested.rows_bytes, &support, &context.json)?;
    if let Some(current) = current
        && current.private_capture_fingerprint == digested.private_capture_fingerprint
        && findings.trust(current, store)
    {
        return renew(store, current, now, report.desktop_titles_skipped());
    }
    let staged = Staged {
        revision: Uuid::new_v4().to_string(),
        generations,
        now,
    };
    staged.write(store, settings, &report, &context, &digested, &support)?;
    Ok(Publication {
        revision: staged.revision,
        published_at: now,
        row_count: digested.row_count,
        rows_bytes: digested.rows_bytes,
        outcome: PublicationOutcome::New,
        previous: current.map(|current| (current.row_count, current.rows_bytes)),
        desktop_titles_skipped: report.desktop_titles_skipped(),
    })
}

/// The revision readers get, and since when. `None` when there is none that they can read.
pub fn current(writer: &mut StoreWriter) -> Result<Option<(String, Timestamp)>, StoreError> {
    writer.transaction("readServedPublication", |store| {
        let current = Record::current(store)?.filter(|current| current.require_reusable(store).is_ok());
        Ok(current.and_then(|current| {
            let published_at = Timestamp::from_millisecond(current.published_at).ok()?;
            Some((current.revision, published_at))
        }))
    })
}

fn renew(
    store: &Connection,
    current: &Record,
    now: Timestamp,
    desktop_titles_skipped: u64,
) -> Result<Publication, StoreFailure> {
    let is_renewed = current.expires_at.saturating_sub(now.as_millisecond()) <= milliseconds(RENEWED_WITHIN);
    if is_renewed {
        store.execute(
            "UPDATE served_report_revisions SET published_at = ?, expires_at = ? WHERE revision = ? AND complete = 1",
            params![now.as_millisecond(), expiry(now), current.revision],
        )?;
    }
    let published_at = if is_renewed {
        now
    } else {
        Timestamp::from_millisecond(current.published_at)
            .map_err(|_| StoreFailure::corrupt("Served report revision has no valid publication date"))?
    };
    Ok(Publication {
        revision: current.revision.clone(),
        published_at,
        row_count: current.row_count,
        rows_bytes: current.rows_bytes,
        outcome: if is_renewed {
            PublicationOutcome::Renewed
        } else {
            PublicationOutcome::Unchanged
        },
        previous: Some((current.row_count, current.rows_bytes)),
        desktop_titles_skipped,
    })
}

fn expiry(now: Timestamp) -> i64 {
    now.as_millisecond().saturating_add(milliseconds(KEPT))
}

fn milliseconds(duration: SignedDuration) -> i64 {
    i64::try_from(duration.as_millis()).unwrap_or(i64::MAX)
}

fn digest(store: &Connection, report: &Report, context: &Value) -> Result<Digested, StoreFailure> {
    let mut digest = CaptureDigest::begin(report.support(), context)?;
    report.read_rows(store, |row, authority| {
        let json = row.to_json();
        json.and_then(|json| digest.add(&json, authority.as_str()))
            .map_err(|_| StoreFailure::corrupt("A row of the served report is no JSON"))
    })?;
    Ok(digest.finish())
}

fn require_capacity(rows_bytes: u64, support: &str, context: &str) -> Result<(), StoreFailure> {
    let texts = u64::try_from(support.len() + context.len()).unwrap_or(u64::MAX);
    if rows_bytes.saturating_add(texts) > MAX_CAPTURE_BYTES {
        return Err(StoreFailure::stated(
            StoreErrorReason::InvalidInput,
            format!("The report would take more than the {MAX_CAPTURE_BYTES} bytes a report can have"),
        ));
    }
    Ok(())
}

/// What only this machine knows of a report.
struct LocalContext {
    machine_id: String,
    machine_label: String,
    document: Value,
    json: String,
}

fn local_context(store: &Connection, settings: &ReportSettings) -> Result<LocalContext, StoreFailure> {
    let mut aliases = settings.project_aliases.iter();
    if aliases.any(|alias| alias.name.is_empty() || alias.matches.iter().any(String::is_empty)) {
        // Readers refuse a report with one.
        return Err(StoreFailure::corrupt(
            "A project alias has an empty name or an empty pattern",
        ));
    }
    let machine = store
        .query_row(
            "SELECT machine_id, machine_label FROM usage_local_machine WHERE singleton = 1",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?;
    let (machine_id, machine_label): (String, String) = machine.ok_or_else(|| {
        StoreFailure::stated(
            StoreErrorReason::MachineUnavailable,
            "The machine of this store is not recorded",
        )
    })?;
    let aliases: Vec<Value> = settings
        .project_aliases
        .iter()
        .map(|alias| json!({"match": alias.matches, "name": alias.name}))
        .collect();
    let document = json!({
        "machine": {"id": machine_id, "label": machine_label},
        "projectAliases": aliases,
        "projectGroupConfigs": settings.group_configs(),
    });
    Ok(LocalContext {
        machine_id,
        machine_label,
        json: stringify(&document),
        document,
    })
}

/// A revision on its way. No reader sees it before it is complete, and none before its transaction ends.
struct Staged {
    revision: String,
    generations: Generations,
    now: Timestamp,
}

impl Staged {
    fn write(
        &self,
        store: &Connection,
        settings: &ReportSettings,
        report: &Report,
        context: &LocalContext,
        digested: &Digested,
        support: &str,
    ) -> Result<(), StoreFailure> {
        let revision = &self.revision;
        let context_bytes = u64::try_from(context.json.len()).unwrap_or(u64::MAX);
        store.execute(
            "INSERT INTO served_report_revisions (
               revision, capture_fingerprint, private_capture_fingerprint, config_fingerprint,
               usage_store_generation, machine_fleet_generation, projection_schema_version,
               generated_at, published_at, expires_at, complete, row_count, segment_count,
               filter_key_count, rows_bytes, support_bytes, projection_bytes
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 0, 0, ?, ?, 0)",
            params![
                revision,
                digested.capture_fingerprint,
                digested.private_capture_fingerprint,
                settings.fingerprint,
                self.generations.usage_store,
                self.generations.machine_fleet,
                PROJECTION_SCHEMA_VERSION,
                format!("{:.3}", self.now),
                self.now.as_millisecond(),
                expiry(self.now),
                digested.row_count,
                digested.rows_bytes,
                support.len(),
            ],
        )?;
        store.execute(
            "INSERT INTO served_report_support (revision, support_json, support_bytes) VALUES (?, ?, ?)",
            params![revision, support, support.len()],
        )?;
        store.execute(
            "INSERT INTO served_report_local_context (
               revision, machine_id, machine_label, context_json, context_bytes
             ) VALUES (?, ?, ?, ?, ?)",
            params![
                revision,
                context.machine_id,
                context.machine_label,
                context.json,
                context_bytes
            ],
        )?;
        let projected = report.write_rows(store, revision)?;
        store.execute(
            "UPDATE served_report_revisions SET segment_count = ?, filter_key_count = ?, projection_bytes = ?
             WHERE revision = ? AND complete = 0",
            params![
                projected.segment_count,
                projected.filter_key_count,
                projected.bytes.saturating_add(context_bytes),
                revision
            ],
        )?;
        Record::staged(store, revision)?.require_whole(store)?;
        require_readable(store, revision)?;
        store.execute(
            "UPDATE served_report_revisions SET complete = 1 WHERE revision = ? AND complete = 0",
            [revision],
        )?;
        store.execute(
            "INSERT INTO served_report_current (singleton, revision, required_complete) VALUES (1, ?, 1)
             ON CONFLICT(singleton) DO UPDATE SET revision = excluded.revision, required_complete = 1",
            [revision],
        )?;
        interruption_point(InterruptionPoint::Publication, || !store.is_autocommit());
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used, reason = "a test fails on what it did not expect")]

    use ai_usage_domain::stored_row::RowMachine;
    use ai_usage_platform::clock::Clock;
    use tempfile::TempDir;

    use super::*;
    use crate::rows::relabel::update_machine_label;

    /// A report that is too large takes seconds to be found so. The configuration can make one too large by itself.
    #[test]
    fn a_report_that_is_too_large_is_made_again_when_something_changed() {
        let directory = TempDir::new().unwrap();
        let clock = Clock::from_environment().unwrap();
        let mut writer = StoreWriter::open(&directory.path().join("usage.sqlite"), &clock).unwrap();
        let rename = |writer: &mut StoreWriter, label: &str| {
            let machine = RowMachine {
                id: "machine-one".to_owned(),
                label: label.to_owned(),
            };
            update_machine_label(writer, &machine, Timestamp::UNIX_EPOCH).unwrap();
        };
        rename(&mut writer, "One");
        let settings = |fingerprint: &str, bytes: usize, alias: &str| ReportSettings {
            fingerprint: fingerprint.to_owned(),
            project_aliases: vec![ProjectAlias {
                matches: vec!["/work".to_owned()],
                name: alias.to_owned(),
            }],
            group_configs: json!(["x".repeat(bytes)]),
            project_groups: Vec::new(),
        };
        let too_many = usize::try_from(MAX_CAPTURE_BYTES).unwrap();
        let mut findings = Findings::default();
        let mut publish = |writer: &mut StoreWriter, settings: ReportSettings| {
            let published = publish(
                writer,
                || Ok::<_, StoreError>(settings.clone()),
                Timestamp::UNIX_EPOCH,
                &mut findings,
            );
            match published {
                Ok(publication) => Ok(publication.outcome),
                Err(PublishError::Settings(error) | PublishError::Store(error)) => Err(error.reason()),
            }
        };
        let (too_large, made) = (Err(StoreErrorReason::InvalidInput), Err(StoreErrorReason::Corrupt));
        assert_eq!(publish(&mut writer, settings("large", too_many, "Work")), too_large);
        // One that is made fails with these for another reason, so this one is not.
        assert_eq!(publish(&mut writer, settings("large", 0, "")), too_large);
        assert_eq!(publish(&mut writer, settings("other", 0, "")), made);
        assert_eq!(publish(&mut writer, settings("large", 0, "")), too_large);
        rename(&mut writer, "Two");
        assert_eq!(publish(&mut writer, settings("large", 0, "")), made);
        assert_eq!(
            publish(&mut writer, settings("small", 0, "Work")),
            Ok(PublicationOutcome::New)
        );
    }
}
