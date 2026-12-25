//! The commands that take in the file of another machine: what it would change, and the change.

use std::path::PathBuf;
use std::sync::Arc;

use ai_usage_control::command::Command;
use ai_usage_control::error::ErrorCode;
use ai_usage_control::identity::{ConfirmationToken, DocumentDigest, Instant};
use ai_usage_control::output::{MergeBundle, MergeCounts, MergePreview};
use ai_usage_domain::json_output::sha256_hex;
use ai_usage_platform::clock::Clock;
use ai_usage_platform::event_log::{Execution, Note};
use ai_usage_store::peer_bundle::{InvalidBundle, PeerBundle};
use ai_usage_store::text_order::TextOrder;
use ai_usage_store::{StoreError, StoreErrorReason, StoreSnapshot};
use ai_usage_store_writer::merge;

use crate::commands::CommandFailure;
use crate::handed_files::{Document, HandedFiles};
use crate::own_machine::OwnMachine;
use crate::schedule::Turn;
use crate::store::{Store, WriteError};

#[derive(Clone)]
pub(crate) struct Merges {
    pub(crate) clock: Clock,
    /// Where the engine was told to keep its store, with every link on the way.
    pub(crate) database: PathBuf,
    pub(crate) files: Arc<HandedFiles>,
    pub(crate) machine: OwnMachine,
    pub(crate) store: Store,
}

/// What was read, and the right to have it in memory: that ends when the last one who looks at it is done, also after the
/// command was stopped.
struct Taken {
    bundle: PeerBundle,
    _turn: Turn,
}

impl Merges {
    /// Counts what the file would change, and changes nothing. It waits for its turn among those who write, so that it says
    /// nothing of a store that a collection is about to change.
    pub(crate) async fn preview(&self, command: &Command, turn: Turn) -> Result<MergePreview, CommandFailure> {
        let (document, turn) = self.read(command, turn).await?;
        let (bytes, document_digest) = (document.bytes, document.digest.clone());
        let taken = Arc::new(parse(document, turn).await?);
        let (previewed, clock, machine) = (Arc::clone(&taken), self.clock, self.machine.current().id);
        let preview = self.store.write(move |writer| {
            let snapshot = StoreSnapshot::open(writer.path())?;
            merge::preview(&snapshot, &previewed.bundle, &machine, clock.now())
        });
        let preview = preview.await.map_err(refused)?;
        let bundle = &taken.bundle;
        let of_contract = |_| CommandFailure::NotAnswered;
        Ok(MergePreview {
            bundle: MergeBundle {
                generated_at: Instant::parse(&bundle.generated_at).map_err(of_contract)?,
                machine_id: bundle.machine.id.clone(),
                machine_label: bundle.machine.label.clone(),
            },
            bytes,
            confirmation_token: ConfirmationToken::parse(&preview.confirmation_token).map_err(of_contract)?,
            document_digest: DocumentDigest::parse(&document_digest).map_err(of_contract)?,
            result: counts_of(preview.counts),
            rows: count(bundle.rows.len()),
            warning_count: count(bundle.warning_count),
            warning_items: bundle.warnings.clone(),
        })
    }

    /// Takes the file in, when it is the one that was previewed and the store is as it was then. `event` says how much
    /// that changed.
    pub(crate) async fn confirm(
        &self,
        command: &Command,
        token: &ConfirmationToken,
        digest: &DocumentDigest,
        event: &mut Execution,
        turn: Turn,
    ) -> Result<(), CommandFailure> {
        let (document, turn) = self.read(command, turn).await?;
        if document.digest != digest.as_str() {
            return Err(CommandFailure::MergeRefused(ErrorCode::PreviewStale));
        }
        let taken = Arc::new(parse(document, turn).await?);
        let (confirmed, clock, machine) = (Arc::clone(&taken), self.clock, self.machine.current().id);
        let (token, database) = (token.as_str().to_owned(), self.database.clone());
        let counts = self
            .store
            .write(move |writer| merge::confirm(writer, &database, &confirmed.bundle, &machine, &token, clock.now()));
        let counts = counts.await.map_err(refused)?;
        say(event, digest, &taken.bundle, counts);
        Ok(())
    }

    async fn read(&self, command: &Command, turn: Turn) -> Result<(Document, Turn), CommandFailure> {
        let read = self.files.take(command, turn).await;
        read.map_err(|_| CommandFailure::FileNotRead)
    }
}

/// Judges the whole file, on a thread that may take its time.
async fn parse(document: Document, turn: Turn) -> Result<Taken, CommandFailure> {
    let parse = move || {
        let order = TextOrder::new().map_err(|_| CommandFailure::Panicked)?;
        let bundle = PeerBundle::read(document.text(), &order).map_err(|error| {
            CommandFailure::MergeRefused(match error {
                InvalidBundle::NoJson => ErrorCode::MergeInvalidJson,
                InvalidBundle::Refused => ErrorCode::MergeInvalidInput,
            })
        })?;
        Ok(Taken { bundle, _turn: turn })
    };
    tokio::task::spawn_blocking(parse)
        .await
        .map_err(|_| CommandFailure::Panicked)?
}

fn refused(error: WriteError) -> CommandFailure {
    let WriteError::Store(error) = error else {
        return CommandFailure::Stopping;
    };
    CommandFailure::MergeRefused(code_of(&error))
}

fn code_of(error: &StoreError) -> ErrorCode {
    let reason = error.reason();
    if reason == StoreErrorReason::PreviewStale {
        ErrorCode::PreviewStale
    } else if reason == StoreErrorReason::SelfImport {
        ErrorCode::MergeSelfMerge
    } else {
        ErrorCode::MergeStoreFailed
    }
}

fn counts_of(counts: merge::MergeCounts) -> MergeCounts {
    MergeCounts {
        deleted: count(counts.deleted),
        fleet_changed: counts.is_fleet_changed,
        inserted: count(counts.inserted),
        reactivated: count(counts.reactivated),
        superseded: count(counts.superseded),
        unchanged: count(counts.unchanged),
        updated: count(counts.updated),
        warnings: 0,
    }
}

fn count(rows: usize) -> u64 {
    u64::try_from(rows).unwrap_or(u64::MAX)
}

/// Tells the log what came, and never what is in it or how the machine is called.
fn say(event: &mut Execution, digest: &DocumentDigest, bundle: &PeerBundle, counts: merge::MergeCounts) {
    let counts = counts_of(counts);
    event.note("documentDigest", Note::text(digest.as_str()));
    event.note("mergeDeleted", counts.deleted);
    event.note("mergeFleetChanged", counts.fleet_changed);
    event.note("mergeInserted", counts.inserted);
    event.note("mergeReactivated", counts.reactivated);
    event.note("mergeRows", count(bundle.rows.len()));
    event.note("mergeSuperseded", counts.superseded);
    event.note("mergeUnchanged", counts.unchanged);
    event.note("mergeUpdated", counts.updated);
    event.note("mergeWarnings", count(bundle.warning_count));
    // The identity of a machine is a UUID. Whatever else a file has in its place can say anything.
    let id = &bundle.machine.id;
    if is_uuid(id) {
        event.note("originMachineId", Note::text(id));
    } else {
        event.note(
            "originMachineIdHash",
            Note::text(sha256_hex(id).get(..16).unwrap_or_default()),
        );
    }
}

fn is_uuid(text: &str) -> bool {
    const LENGTHS: [usize; 5] = [8, 4, 4, 4, 12];
    let mut groups = text.split('-');
    LENGTHS.iter().all(|length| {
        groups
            .next()
            .is_some_and(|group| group.len() == *length && group.bytes().all(|byte| byte.is_ascii_hexdigit()))
    }) && groups.next().is_none()
}
