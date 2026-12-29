//! The commands clients send: which are taken, in which order they run, and how each one ends.
//!
//! A command runs once under its identifier, however often it is sent. Ordinary commands run one after the other. One
//! that disables a source which the running command collects overtakes them, or it would wait for what it is to stop.

use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use ai_usage_config::catalogue::{SourceGroup, SourceId};
use ai_usage_control::command::{Command, CommandName, FileInput, fresh_report_sources};
use ai_usage_control::completion::Completion;
use ai_usage_control::envelope::{Admission, Cancellation, CommandRequest};
use ai_usage_control::error::{ErrorCode, ErrorPayload};
use ai_usage_control::identity::{CommandId, Instant};
use ai_usage_control::output::Output;
use ai_usage_control::source_control::LARGEST_QUEUE;
use ai_usage_control::status::{DegradedReason, Readiness};
use ai_usage_platform::clock::Clock;
use ai_usage_platform::event_log::Cause;
use sha2::{Digest as _, Sha256};
use tokio::sync::{Notify, oneshot};
use tokio_util::sync::CancellationToken;

use crate::board::Board;
use crate::handed_files::{HandedFiles, input_of};
use crate::publication::PublicationFailure;
use crate::report;
use crate::schedule::Uncollected;

const KNOWN: usize = 256;
const CANCELLED_BEFORE: usize = 256;

const CANCELLED: &str = "The usage engine command was cancelled.";
const NOT_COMPLETED: &str = "The usage engine command could not be completed.";

/// Commands of one queue run one after the other, and the queues run beside each other.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum Queue {
    Ordinary,
    /// Commands that take the source of a running one away.
    Overtaking,
}

pub(crate) struct Commands {
    board: Arc<Board>,
    clock: Clock,
    files: Arc<HandedFiles>,
    /// Is only cancelled while `table` is locked.
    closing: CancellationToken,
    table: Mutex<Table>,
    is_queued: [Notify; 2],
    has_ended: Notify,
}

#[derive(Default)]
struct Table {
    known: HashMap<CommandId, Known>,
    /// The identifiers of `known`, the oldest first.
    order: VecDeque<CommandId>,
    /// Commands that were cancelled before they came.
    cancelled_before: VecDeque<CommandId>,
    ordinary: Lane,
    overtaking: Lane,
}

#[derive(Default)]
struct Lane {
    active: Option<Active>,
    queue: VecDeque<CommandRequest>,
}

struct Active {
    cancellation: CancellationToken,
    command: Command,
    command_id: CommandId,
}

struct Known {
    /// Tells the same command from another one under its identifier. A command can be large, so it is not kept.
    digest: [u8; 32],
    /// The file that belongs to the command.
    input: Option<FileInput>,
    has_ended: bool,
    /// Is given how the command ended.
    waiting: Option<oneshot::Sender<Completion>>,
}

/// A command whose turn has come.
pub(crate) struct Turn {
    pub(crate) cancellation: CancellationToken,
    pub(crate) command: Command,
    pub(crate) command_id: CommandId,
}

/// Why a command did not do what was asked. A client only learns that it failed, because every client shows a message of
/// its own. The reason is for the event of the command.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum CommandFailure {
    /// The command belongs to a part that this engine does not have yet.
    NotPorted,
    /// The file that the command names cannot be read.
    FileNotRead,
    /// The file is no export of Cursor, or the engine cannot keep a copy of it.
    ExportNotKept,
    /// The file of another machine is not taken in, or a page saves project groups that are others by now. The client
    /// learns which of the known reasons it is.
    MergeRefused(ErrorCode),
    /// What came out is nothing that a client could read.
    NotAnswered,
    ConfigurationRefused(Cause),
    /// The sources were read, and there is no published report to answer with.
    NoPublication,
    /// The report could not be published. Readers still get the one before.
    NotPublished(PublicationFailure),
    /// The store refused what was to be written, or cannot be read.
    NotStored(Cause),
    /// The source that was asked for did not run, or its run failed.
    SourceNotCollected(Uncollected),
    /// The run of one or more of all sources failed.
    SourcesNotCollected,
    Stopping,
    Panicked,
    /// The store and the configuration do not agree, and the engine could not put that right.
    Inconsistent,
}

impl CommandFailure {
    fn code(self) -> ErrorCode {
        if let Self::MergeRefused(code) = self {
            code
        } else {
            ErrorCode::CommandFailed
        }
    }

    /// For whoever asked.
    fn message(self) -> &'static str {
        match self {
            Self::NotPublished(failure) => failure.told().unwrap_or(NOT_COMPLETED),
            Self::MergeRefused(code) => code.message(),
            Self::NotPorted
            | Self::FileNotRead
            | Self::ExportNotKept
            | Self::NotAnswered
            | Self::ConfigurationRefused(_)
            | Self::NoPublication
            | Self::NotStored(_)
            | Self::SourceNotCollected(_)
            | Self::SourcesNotCollected
            | Self::Stopping
            | Self::Panicked
            | Self::Inconsistent => NOT_COMPLETED,
        }
    }
}

impl Commands {
    pub(crate) fn new(board: Arc<Board>, clock: Clock, files: Arc<HandedFiles>) -> Self {
        Self {
            board,
            clock,
            files,
            closing: CancellationToken::new(),
            table: Mutex::default(),
            is_queued: [Notify::new(), Notify::new()],
            has_ended: Notify::new(),
        }
    }

    /// Is cancelled when no more commands are taken.
    pub(crate) fn closing(&self) -> CancellationToken {
        self.closing.clone()
    }

    /// Takes a command, or says why not. How it ends comes with an event.
    pub(crate) fn admit(&self, request: CommandRequest) -> Result<Admission, ErrorPayload> {
        self.take(request, None)
    }

    /// Takes a command and waits for its end, for whoever started the engine for nothing else.
    pub(crate) async fn run(&self, request: CommandRequest) -> Result<Completion, ErrorPayload> {
        let (waiting, ended) = oneshot::channel();
        self.take(request, Some(waiting))?;
        let ended = ended.await.map_err(|_| aborted(NOT_COMPLETED));
        // The end is told under the lock, and so is what follows from it for the engine.
        drop(self.table());
        ended
    }

    /// Takes a command, or takes its file away: nobody else would.
    fn take(
        &self,
        request: CommandRequest,
        waiting: Option<oneshot::Sender<Completion>>,
    ) -> Result<Admission, ErrorPayload> {
        let CommandRequest { command, command_id } = &request;
        let mut table = self.table();
        let refused = |code, message: &str| {
            self.files.discard(command);
            Err(ErrorPayload {
                code,
                message: message.to_owned(),
            })
        };
        if table.cancelled_before.contains(command_id) {
            return refused(ErrorCode::Aborted, CANCELLED);
        }
        let digest = digest_of(command);
        if let Some(known) = table.known.get(command_id) {
            if known.digest == digest {
                return Ok(Admission::Coalesced);
            }
            let message = "A command ID cannot be reused for another command.";
            if known.input.as_ref() == input_of(command) {
                // The file belongs to the command that was taken.
                return Err(ErrorPayload {
                    code: ErrorCode::CommandRejected,
                    message: message.to_owned(),
                });
            }
            return refused(ErrorCode::CommandRejected, message);
        }
        if self.closing.is_cancelled() || !self.board.is_ready() || table.has_a_full_queue() {
            return refused(ErrorCode::EngineBusy, "The usage engine is not accepting commands.");
        }
        if !table.make_room() {
            let message = "The usage engine command identity cache is full.";
            return refused(ErrorCode::EngineBusy, message);
        }
        table.order.push_back(command_id.clone());
        let known = Known {
            digest,
            input: input_of(command).cloned(),
            has_ended: false,
            waiting,
        };
        table.known.insert(command_id.clone(), known);
        let queue = table.queue_of(command);
        table.lane(queue).queue.push_back(request);
        self.is_queued(queue).notify_one();
        Ok(Admission::Accepted)
    }

    pub(crate) fn cancel(&self, command_id: &CommandId) -> Cancellation {
        let mut table = self.table();
        if table.known.get(command_id).is_some_and(|known| known.has_ended) {
            return Cancellation::AlreadyCompleted;
        }
        for queue in [Queue::Ordinary, Queue::Overtaking] {
            let lane = table.lane(queue);
            if let Some(position) = lane.queue.iter().position(|queued| queued.command_id == *command_id) {
                let queued = lane.queue.remove(position);
                if let Some(queued) = queued {
                    self.files.discard(&queued.command);
                    self.end(
                        &mut table,
                        queued.command.name(),
                        queued.command_id,
                        Err(aborted(CANCELLED)),
                    );
                }
                return Cancellation::Cancelled;
            }
            if let Some(active) = lane.active.as_ref().filter(|active| active.command_id == *command_id) {
                if !can_be_stopped(active.command.name()) {
                    return Cancellation::Finishing;
                }
                active.cancellation.cancel();
                return Cancellation::Cancelling;
            }
        }
        if table.known.contains_key(command_id) {
            return Cancellation::Finishing;
        }
        if !table.cancelled_before.contains(command_id) {
            if table.cancelled_before.len() == CANCELLED_BEFORE {
                table.cancelled_before.pop_front();
            }
            table.cancelled_before.push_back(command_id.clone());
        }
        Cancellation::Cancelled
    }

    /// Waits for the next command of a queue. `None` once the engine takes none any more.
    pub(crate) async fn next(&self, queue: Queue) -> Option<Turn> {
        loop {
            let is_queued = self.is_queued(queue).notified();
            {
                let mut table = self.table();
                if self.closing.is_cancelled() {
                    return None;
                }
                let lane = table.lane(queue);
                if let Some(CommandRequest { command, command_id }) = lane.queue.pop_front() {
                    let cancellation = CancellationToken::new();
                    lane.active = Some(Active {
                        cancellation: cancellation.clone(),
                        command: command.clone(),
                        command_id: command_id.clone(),
                    });
                    return Some(Turn {
                        cancellation,
                        command,
                        command_id,
                    });
                }
            }
            is_queued.await;
        }
    }

    /// Tells how the command of a turn ended. One that was cancelled has failed, whatever it did meanwhile. `tell` gets
    /// the same before anybody else does.
    ///
    /// After one that left the store and the configuration in disagreement no other command begins, in either queue.
    pub(crate) fn finish(
        &self,
        queue: Queue,
        turn: Turn,
        outcome: Result<Output, CommandFailure>,
        tell: impl FnOnce(Option<CommandFailure>),
    ) {
        // Under the lock, or a cancellation that comes now would be promised and not kept.
        let mut table = self.table();
        let is_cancelled = turn.cancellation.is_cancelled();
        let needs_recovery = outcome == Err(CommandFailure::Inconsistent);
        tell(if is_cancelled {
            Some(CommandFailure::Stopping)
        } else {
            outcome.as_ref().err().copied()
        });
        let outcome = match outcome {
            _ if is_cancelled => Err(aborted(NOT_COMPLETED)),
            Ok(output) => Ok(output),
            Err(failure) => {
                // The TypeScript engine cannot fail for one of these two reasons. For all others it says nothing here either.
                match failure {
                    CommandFailure::NotPorted => report::command_failed(turn.command.name(), "not-ported"),
                    CommandFailure::Panicked => report::command_failed(turn.command.name(), "panicked"),
                    CommandFailure::FileNotRead
                    | CommandFailure::ExportNotKept
                    | CommandFailure::MergeRefused(_)
                    | CommandFailure::NotAnswered
                    | CommandFailure::ConfigurationRefused(_)
                    | CommandFailure::NoPublication
                    | CommandFailure::NotPublished(_)
                    | CommandFailure::NotStored(_)
                    | CommandFailure::SourceNotCollected(_)
                    | CommandFailure::SourcesNotCollected
                    | CommandFailure::Stopping
                    | CommandFailure::Inconsistent => {}
                }
                Err(ErrorPayload {
                    code: failure.code(),
                    message: failure.message().to_owned(),
                })
            }
        };
        table.lane(queue).active = None;
        self.end(&mut table, turn.command.name(), turn.command_id, outcome);
        if needs_recovery {
            self.board.is_now(degraded());
            let message = "The usage engine requires restart recovery before another command can run.";
            let refused = ErrorPayload {
                code: ErrorCode::EngineBusy,
                message: message.to_owned(),
            };
            self.empty(&mut table, &refused);
        }
        self.has_ended.notify_waiters();
    }

    /// Waits until no command runs.
    pub(crate) async fn settled(&self) {
        loop {
            let has_ended = self.has_ended.notified();
            if self.table().is_idle() {
                return;
            }
            has_ended.await;
        }
    }

    /// Ends the commands that wait.
    fn empty(&self, table: &mut Table, error: &ErrorPayload) {
        for queue in [Queue::Ordinary, Queue::Overtaking] {
            while let Some(queued) = table.lane(queue).queue.pop_front() {
                self.files.discard(&queued.command);
                self.end(table, queued.command.name(), queued.command_id, Err(error.clone()));
            }
        }
    }

    /// Takes no more commands. Those that wait have failed, and so has a running one that can be stopped.
    pub(crate) fn close(&self) {
        let mut table = self.table();
        self.closing.cancel();
        self.empty(&mut table, &aborted(NOT_COMPLETED));
        for queue in [Queue::Ordinary, Queue::Overtaking] {
            if let Some(active) = &table.lane(queue).active
                && can_be_stopped(active.command.name())
            {
                active.cancellation.cancel();
            }
            self.is_queued(queue).notify_one();
        }
    }

    fn end(
        &self,
        table: &mut Table,
        command: CommandName,
        command_id: CommandId,
        outcome: Result<Output, ErrorPayload>,
    ) {
        let waiting = table.known.get_mut(&command_id).and_then(|known| {
            known.has_ended = true;
            known.waiting.take()
        });
        let told = self.board.completed(Completion {
            command,
            command_id,
            completed_at: Instant::now(&self.clock),
            outcome,
        });
        if let Some(waiting) = waiting {
            // Whoever waited may be gone.
            drop(waiting.send(told));
        }
    }

    fn is_queued(&self, queue: Queue) -> &Notify {
        let [ordinary, overtaking] = &self.is_queued;
        match queue {
            Queue::Ordinary => ordinary,
            Queue::Overtaking => overtaking,
        }
    }

    fn table(&self) -> MutexGuard<'_, Table> {
        // No change of the table is left half made by a panic.
        self.table.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

impl Table {
    fn lane(&mut self, queue: Queue) -> &mut Lane {
        match queue {
            Queue::Ordinary => &mut self.ordinary,
            Queue::Overtaking => &mut self.overtaking,
        }
    }

    fn is_idle(&self) -> bool {
        self.ordinary.active.is_none() && self.overtaking.active.is_none()
    }

    fn has_a_full_queue(&self) -> bool {
        let waiting = self.ordinary.queue.len() + self.overtaking.queue.len();
        u64::try_from(waiting).map_or(true, |waiting| waiting >= LARGEST_QUEUE)
    }

    /// Forgets the oldest command that ended, if there are too many. `false` when none has.
    fn make_room(&mut self) -> bool {
        if self.order.len() < KNOWN {
            return true;
        }
        let has_ended = |id: &CommandId| self.known.get(id).is_none_or(|known| known.has_ended);
        let Some(position) = self.order.iter().position(has_ended) else {
            return false;
        };
        if let Some(oldest) = self.order.remove(position) {
            self.known.remove(&oldest);
        }
        true
    }

    fn queue_of(&self, command: &Command) -> Queue {
        let Command::SetSourceEnabled {
            enabled: false,
            source_id,
        } = command
        else {
            return Queue::Ordinary;
        };
        let active = self.ordinary.active.as_ref();
        if active.is_some_and(|active| collects(&active.command, *source_id)) {
            Queue::Overtaking
        } else {
            Queue::Ordinary
        }
    }
}

/// The next start reconciles the store with the configuration.
fn degraded() -> Readiness {
    let message = "A usage mutation could not be reconciled; restart recovery is required.";
    Readiness::Degraded(DegradedReason {
        code: "mutation-consistency-unknown".to_owned(),
        message: Some(message.to_owned()),
    })
}

fn aborted(message: &str) -> ErrorPayload {
    ErrorPayload {
        code: ErrorCode::Aborted,
        message: message.to_owned(),
    }
}

fn digest_of(command: &Command) -> [u8; 32] {
    // The JSON of a command that was read from JSON can always be written.
    let document = serde_json::to_vec(command).unwrap_or_default();
    Sha256::digest(document).into()
}

fn collects(command: &Command, source: SourceId) -> bool {
    match command {
        Command::CollectFreshQuota => source.definition().group == SourceGroup::ProviderUsage,
        Command::CollectFreshReport {
            harness,
            include_cursor,
        } => fresh_report_sources(*harness, *include_cursor).contains(&source),
        Command::ImportCursor { .. } => source == SourceId::CursorSessions,
        Command::RunAllEnabled => true,
        Command::RunSource { source_id } => *source_id == source,
        Command::CancelDelegation { .. }
        | Command::ConfirmMerge { .. }
        | Command::DetectAll
        | Command::PreviewMerge { .. }
        | Command::Publish
        | Command::QualifyDelegation { .. }
        | Command::QualifyReviewRouting { .. }
        | Command::RecordDelegationEvaluation { .. }
        | Command::ReleaseReviewReservation { .. }
        | Command::ReplaceProjectAliases { .. }
        | Command::ReplaceProjectGroups { .. }
        | Command::ReplaceProjectGroupsByReference { .. }
        | Command::SetCampaignLabelOverride { .. }
        | Command::SetMachineLabel { .. }
        | Command::SetSourceEnabled { .. }
        | Command::StartDelegation { .. }
        | Command::StartReviewAttempt { .. }
        | Command::StopReviewAttempt { .. }
        | Command::UpdateDelegationConfig { .. }
        | Command::WorkThread { .. } => false,
    }
}

/// Whether a command that runs can be stopped. The others leave something half done, and go on to their end.
fn can_be_stopped(command: CommandName) -> bool {
    match command {
        CommandName::CollectFreshQuota
        | CommandName::CollectFreshReport
        | CommandName::DetectAll
        | CommandName::PreviewMerge
        | CommandName::QualifyDelegation
        | CommandName::QualifyReviewRouting
        | CommandName::RunAllEnabled
        | CommandName::RunSource => true,
        CommandName::CancelDelegation
        | CommandName::ConfirmMerge
        | CommandName::ImportCursor
        | CommandName::Publish
        | CommandName::RecordDelegationEvaluation
        | CommandName::ReleaseReviewReservation
        | CommandName::ReplaceProjectAliases
        | CommandName::ReplaceProjectGroups
        | CommandName::ReplaceProjectGroupsByReference
        | CommandName::SetCampaignLabelOverride
        | CommandName::SetMachineLabel
        | CommandName::SetSourceEnabled
        | CommandName::StartDelegation
        | CommandName::StartReviewAttempt
        | CommandName::StopReviewAttempt
        | CommandName::UpdateDelegationConfig
        | CommandName::WorkThread => false,
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use std::sync::Arc;

    use ai_usage_config::sections::source_policies::SourcePolicies;
    use ai_usage_control::identity::InstanceId;
    use ai_usage_control::status::Readiness;

    use super::*;
    use crate::handed_files::tests::{Place, no_files, preview};
    use crate::publication::demand::Publications;
    use crate::schedule::state::State;

    const RUN: Command = Command::RunSource {
        source_id: SourceId::ClaudeUsageLimits,
    };

    pub(crate) fn board() -> Arc<Board> {
        let clock = clock();
        let state = State::new(
            InstanceId::parse("engine-one").unwrap(),
            &SourcePolicies::default(),
            Publications::after_a_start(),
            clock.now(),
        );
        let board = Arc::new(Board::new(clock, state.snapshot(), 5));
        board.is_now(Readiness::Ready);
        board
    }

    pub(crate) fn clock() -> Clock {
        Clock::frozen("2026-07-15T10:00:00Z".parse().unwrap())
    }

    fn commands() -> Commands {
        Commands::new(board(), clock(), no_files())
    }

    fn id(name: &str) -> CommandId {
        CommandId::parse(name).unwrap()
    }

    fn admit(commands: &Commands, name: &str, command: Command) -> Result<Admission, ErrorCode> {
        let request = CommandRequest {
            command,
            command_id: id(name),
        };
        commands.admit(request).map_err(|error| error.code)
    }

    /// The codes of the completions so far. A success has none.
    fn completions(commands: &Commands) -> Vec<Option<String>> {
        let following = commands.board.follow(None).unwrap();
        let data =
            |frame: &str| -> serde_json::Value { serde_json::from_str(frame.split_once("data: ").unwrap().1).unwrap() };
        let codes = following
            .first
            .iter()
            .skip(1)
            .map(|frame| data(frame)["completion"]["error"]["code"].clone());
        codes.map(|code| code.as_str().map(str::to_owned)).collect()
    }

    fn disable(source_id: SourceId) -> Command {
        Command::SetSourceEnabled {
            enabled: false,
            source_id,
        }
    }

    #[test]
    fn an_engine_that_is_not_ready_takes_no_command() {
        let commands = commands();
        for readiness in [Readiness::Starting, Readiness::Stopping] {
            commands.board.is_now(readiness);
            assert_eq!(admit(&commands, "command-1", RUN), Err(ErrorCode::EngineBusy));
        }
        commands.board.is_now(Readiness::Ready);
        assert_eq!(admit(&commands, "command-1", RUN), Ok(Admission::Accepted));
        commands.close();
        assert_eq!(admit(&commands, "command-2", RUN), Err(ErrorCode::EngineBusy));
        assert_eq!(completions(&commands), [Some("aborted".to_owned())]);
    }

    fn rename() -> Command {
        Command::SetMachineLabel {
            label: "Desk".to_owned(),
        }
    }

    /// The other queue may take its next command at any moment, so there is none between the failure and what follows.
    #[tokio::test]
    async fn nothing_begins_after_a_command_that_needs_recovery() {
        let commands = commands();
        // Two sources were disabled while a command collected them, and the second one still waits.
        admit(&commands, "run", Command::RunAllEnabled).unwrap();
        let running = commands.next(Queue::Ordinary).await.unwrap();
        for (name, source) in [
            ("first", SourceId::ClaudeSessions),
            ("second", SourceId::ClaudeUsageLimits),
        ] {
            admit(&commands, name, disable(source)).unwrap();
        }
        let disabling = commands.next(Queue::Overtaking).await.unwrap();
        commands.finish(Queue::Ordinary, running, Ok(Output::None), |_| ());
        admit(&commands, "label", rename()).unwrap();
        admit(&commands, "publish", Command::Publish).unwrap();
        let renaming = commands.next(Queue::Ordinary).await.unwrap();
        let mut told = commands.board.follow(None).unwrap().next;

        commands.finish(Queue::Ordinary, renaming, Err(CommandFailure::Inconsistent), |_| ());
        for queue in [Queue::Ordinary, Queue::Overtaking] {
            let mut next = std::pin::pin!(commands.next(queue));
            assert!(futures_util::poll!(next.as_mut()).is_pending(), "{queue:?}");
        }
        assert_eq!(admit(&commands, "later", RUN), Err(ErrorCode::EngineBusy));
        let events = std::iter::from_fn(|| told.try_recv().ok()).map(|frame| {
            let event: serde_json::Value = serde_json::from_str(frame.split_once("data: ").unwrap().1).unwrap();
            let completion = &event["completion"];
            let words = [
                &event["event"],
                &event["status"]["readiness"],
                &completion["commandId"],
                &completion["error"]["code"],
            ];
            words
                .into_iter()
                .filter_map(serde_json::Value::as_str)
                .collect::<Vec<_>>()
                .join(" ")
        });
        assert_eq!(
            events.collect::<Vec<_>>(),
            [
                "command-completed label command-failed",
                "status degraded",
                "command-completed publish engine-busy",
                "command-completed second engine-busy",
            ]
        );
        // The one that had begun goes on to its end.
        commands.finish(Queue::Overtaking, disabling, Ok(Output::None), |_| ());
        commands.settled().await;
    }

    /// The engine is not ready any more after some of them, and that is told under the same lock as the end.
    #[test]
    fn whoever_waited_for_a_command_sees_what_follows_from_its_end() {
        let runtime = || tokio::runtime::Builder::new_current_thread().build().unwrap();
        let commands = commands();
        let request = CommandRequest {
            command: rename(),
            command_id: id("label"),
        };
        std::thread::scope(|scope| {
            let waiting = scope.spawn(|| runtime().block_on(commands.run(request)));
            let Turn {
                command, command_id, ..
            } = runtime().block_on(commands.next(Queue::Ordinary)).unwrap();
            let mut table = commands.table();
            commands.end(&mut table, command.name(), command_id, Ok(Output::None));
            std::thread::sleep(std::time::Duration::from_millis(100));
            assert!(!waiting.is_finished());
            drop(table);
            assert!(waiting.join().unwrap().is_ok());
        });
    }

    #[test]
    fn only_so_many_commands_wait() {
        let commands = commands();
        for index in 0..LARGEST_QUEUE {
            assert_eq!(
                admit(&commands, &format!("command-{index}"), RUN),
                Ok(Admission::Accepted)
            );
        }
        assert_eq!(admit(&commands, "one-more", RUN), Err(ErrorCode::EngineBusy));
        assert_eq!(admit(&commands, "command-1", RUN), Ok(Admission::Coalesced));
        commands.cancel(&id("command-1"));
        assert_eq!(admit(&commands, "one-more", RUN), Ok(Admission::Accepted));
    }

    #[tokio::test]
    async fn the_oldest_command_that_ended_is_forgotten() {
        let commands = commands();
        for index in 0..=KNOWN {
            admit(&commands, &format!("command-{index}"), RUN).unwrap();
            let turn = commands.next(Queue::Ordinary).await.unwrap();
            commands.finish(Queue::Ordinary, turn, Ok(Output::None), |_| ());
        }
        assert_eq!(admit(&commands, "command-1", RUN), Ok(Admission::Coalesced));
        assert_eq!(admit(&commands, "command-0", RUN), Ok(Admission::Accepted));
    }

    #[tokio::test]
    async fn a_command_that_runs_is_cancelled_when_it_can_be_stopped() {
        let commands = commands();
        admit(&commands, "run", RUN).unwrap();
        admit(&commands, "label", rename()).unwrap();
        let running = commands.next(Queue::Ordinary).await.unwrap();
        assert_eq!(commands.cancel(&id("run")), Cancellation::Cancelling);
        assert!(running.cancellation.is_cancelled());
        // What it did meanwhile does not count.
        commands.finish(Queue::Ordinary, running, Ok(Output::None), |_| ());
        assert_eq!(commands.cancel(&id("run")), Cancellation::AlreadyCompleted);

        let labelling = commands.next(Queue::Ordinary).await.unwrap();
        assert_eq!(commands.cancel(&id("label")), Cancellation::Finishing);
        commands.close();
        assert!(!labelling.cancellation.is_cancelled());
        commands.finish(Queue::Ordinary, labelling, Err(CommandFailure::NotPorted), |_| ());
        assert_eq!(
            completions(&commands),
            ["aborted", "command-failed"].map(|code| Some(code.to_owned()))
        );
        assert!(commands.next(Queue::Ordinary).await.is_none());
    }

    #[tokio::test]
    async fn a_cancellation_that_was_promised_is_kept() {
        // Either may be first.
        for _ in 0..2000 {
            let commands = commands();
            let both = std::sync::Barrier::new(2);
            admit(&commands, "run", RUN).unwrap();
            let running = commands.next(Queue::Ordinary).await.unwrap();
            let mut told = None;
            let cancelled = std::thread::scope(|scope| {
                let cancelling = scope.spawn(|| {
                    both.wait();
                    commands.cancel(&id("run"))
                });
                both.wait();
                commands.finish(Queue::Ordinary, running, Ok(Output::None), |failure| told = failure);
                cancelling.join().unwrap()
            });
            assert_ne!(cancelled, Cancellation::Finishing);
            let is_promised = cancelled == Cancellation::Cancelling;
            let expected = is_promised.then(|| "aborted".to_owned());
            assert_eq!(completions(&commands), [expected]);
            // The log of events says the same.
            assert_eq!(matches!(told, Some(CommandFailure::Stopping)), is_promised);
        }
    }

    #[tokio::test]
    async fn an_engine_that_stops_waits_for_its_commands() {
        let commands = commands();
        commands.settled().await;
        admit(&commands, "run", RUN).unwrap();
        let running = commands.next(Queue::Ordinary).await.unwrap();
        commands.close();
        let mut settled = std::pin::pin!(commands.settled());
        assert!(futures_util::poll!(settled.as_mut()).is_pending());
        commands.finish(Queue::Ordinary, running, Ok(Output::None), |_| ());
        settled.await;
    }

    #[tokio::test]
    async fn a_source_can_be_disabled_while_a_command_collects_it() {
        let quota = SourceId::ClaudeUsageLimits;
        let sessions = SourceId::ClaudeSessions;
        for (active, source, expected) in [
            (RUN, quota, Queue::Overtaking),
            (RUN, sessions, Queue::Ordinary),
            (Command::RunAllEnabled, sessions, Queue::Overtaking),
            (Command::CollectFreshQuota, quota, Queue::Overtaking),
            (Command::CollectFreshQuota, sessions, Queue::Ordinary),
            (Command::DetectAll, quota, Queue::Ordinary),
        ] {
            let commands = commands();
            admit(&commands, "active", active.clone()).unwrap();
            let _running = commands.next(Queue::Ordinary).await.unwrap();
            assert_eq!(
                commands.table().queue_of(&disable(source)),
                expected,
                "{active:?}, {source}"
            );
            admit(&commands, "disable", disable(source)).unwrap();
            let turn = commands.next(expected).await.unwrap();
            assert_eq!(turn.command, disable(source));
        }
    }

    /// The web server leaves the file and does not come back for it.
    #[tokio::test]
    async fn the_file_of_a_command_that_never_runs_is_taken_away() {
        let place = Place::new();
        let commands = Commands::new(board(), clock(), Arc::clone(&place.files));
        assert_eq!(commands.cancel(&id("early")), Cancellation::Cancelled);
        assert_eq!(
            admit(&commands, "early", place.hand("early", b"{}")),
            Err(ErrorCode::Aborted)
        );
        assert!(place.waiting().is_empty());

        admit(&commands, "first", place.hand("first", b"{}")).unwrap();
        // Sent again, for whoever did not get the answer.
        assert_eq!(admit(&commands, "first", preview("first")), Ok(Admission::Coalesced));
        let same_file = Command::ImportCursor {
            input: input_of(&preview("first")).unwrap().clone(),
        };
        assert_eq!(admit(&commands, "first", same_file), Err(ErrorCode::CommandRejected));
        assert_eq!(place.waiting(), ["first.upload"]);
        let other_file = place.hand("other", b"{}");
        assert_eq!(admit(&commands, "first", other_file), Err(ErrorCode::CommandRejected));
        assert_eq!(place.waiting(), ["first.upload"]);

        admit(&commands, "second", place.hand("second", b"{}")).unwrap();
        assert_eq!(commands.cancel(&id("first")), Cancellation::Cancelled);
        assert_eq!(place.waiting(), ["second.upload"]);
        commands.close();
        assert!(place.waiting().is_empty());
        assert_eq!(
            admit(&commands, "late", place.hand("late", b"{}")),
            Err(ErrorCode::EngineBusy)
        );
        assert!(place.waiting().is_empty());
    }
}
