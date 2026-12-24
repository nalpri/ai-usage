//! What clients are told: the status of the engine, and every change of it as a numbered event.
//!
//! One lock holds the status and the numbers. So a stream begins with the status at one number, goes on with the next
//! one, and leaves none out.

use std::collections::VecDeque;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use ai_usage_control::completion::Completion;
use ai_usage_control::document::Document as _;
use ai_usage_control::error::ErrorCode;
use ai_usage_control::event::{Event, Payload};
use ai_usage_control::identity::{EventId, Instant, ReplayCursor};
use ai_usage_control::source_control::{ReportPublished, Snapshot};
use ai_usage_control::status::{DegradedReason, Readiness, Status};
use ai_usage_platform::clock::Clock;
use tokio::sync::broadcast;

use crate::report;

/// The completions a client that comes back can still be told.
const REPLAYED: usize = 128;
/// The events a client may be behind. One that is further behind has to come back.
const LARGEST_DELAY: usize = 128;

/// An event as the stream sends it.
pub(crate) type Frame = Arc<str>;

pub(crate) struct Board {
    clock: Clock,
    told: Mutex<Told>,
}

struct Told {
    status: Status,
    last_sequence: u64,
    completions: VecDeque<(u64, Frame)>,
    /// `None` once there is nothing more to tell.
    streams: Option<broadcast::Sender<Frame>>,
    is_broken: bool,
}

/// A stream of events from one moment on.
#[derive(Debug)]
pub(crate) struct Following {
    /// The status at that moment, then the completions the client missed.
    pub(crate) first: Vec<Frame>,
    pub(crate) next: broadcast::Receiver<Frame>,
}

/// There is no stream to follow.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum NoStream {
    Closed,
    /// The engine had something to say that is no document of the protocol.
    Broken,
}

impl Board {
    /// An engine that is starting. `store_schema_version` is the one of the open store.
    pub(crate) fn new(clock: Clock, snapshot: Snapshot, store_schema_version: u64) -> Self {
        let status = Status {
            generated_at: Instant::now(&clock),
            generation: 0,
            readiness: Readiness::Starting,
            source_control: snapshot,
            store_schema_version: Some(store_schema_version),
        };
        Self {
            clock,
            told: Mutex::new(Told {
                status,
                last_sequence: 0,
                completions: VecDeque::new(),
                streams: Some(broadcast::Sender::new(LARGEST_DELAY)),
                is_broken: false,
            }),
        }
    }

    pub(crate) fn status(&self) -> Status {
        self.current(&self.told())
    }

    /// Whether the engine takes commands.
    pub(crate) fn is_ready(&self) -> bool {
        self.told().status.readiness == Readiness::Ready
    }

    /// Takes the next state of the schedule. An older one says nothing new.
    pub(crate) fn follow_schedule(&self, snapshot: Snapshot) {
        let mut told = self.told();
        if snapshot.generation <= told.status.source_control.generation {
            return;
        }
        let published = snapshot
            .publication
            .revision
            .clone()
            .zip(snapshot.publication.last_published_at.clone())
            .filter(|(revision, _)| told.status.source_control.publication.revision.as_ref() != Some(revision))
            .map(|(revision, published_at)| ReportPublished {
                instance_id: snapshot.instance_id.clone(),
                published_at,
                revision,
                source_control_generation: snapshot.generation,
            });
        told.status.source_control = snapshot.clone();
        told.status.generation += 1;
        self.tell(&mut told, Payload::SourceControl(Box::new(snapshot)));
        if let Some(published) = published {
            self.tell(&mut told, Payload::ReportPublished(published));
        }
    }

    /// Tells how a command ended, and returns what it told. One whose output no client could read has failed.
    pub(crate) fn completed(&self, completion: Completion) -> Completion {
        let completion = match completion.to_json() {
            Ok(_) => completion,
            Err(_) => Completion {
                outcome: Err(ErrorCode::CommandFailed.into()),
                ..completion
            },
        };
        self.tell(
            &mut self.told(),
            Payload::CommandCompleted(Box::new(completion.clone())),
        );
        completion
    }

    pub(crate) fn is_now(&self, readiness: Readiness) {
        let mut told = self.told();
        if told.status.readiness == readiness {
            return;
        }
        told.status.readiness = readiness;
        told.status.generation += 1;
        let status = self.current(&told);
        self.tell(&mut told, Payload::Status(Box::new(status)));
    }

    /// Follows the events. `last_seen` is what the client says it saw last, in its own words.
    pub(crate) fn follow(&self, last_seen: Option<&str>) -> Result<Following, NoStream> {
        let mut told = self.told();
        let status = Event {
            event_id: ReplayCursor::Snapshot(told.last_sequence).event_id(),
            instance_id: told.status.instance_id().clone(),
            payload: Payload::Status(Box::new(self.current(&told))),
            sequence: 0,
        };
        let Some(status) = frame(&status) else {
            Self::break_down(&mut told);
            return Err(NoStream::Broken);
        };
        let next = match &told.streams {
            Some(streams) => streams.subscribe(),
            None if told.is_broken => return Err(NoStream::Broken),
            None => return Err(NoStream::Closed),
        };
        // A client that never saw anything is told every completion. One that saw what this engine never sent followed
        // another engine, and is told what comes.
        let last_seen = match last_seen {
            None => 0,
            Some(cursor) => ReplayCursor::parse(cursor).map_or(told.last_sequence, ReplayCursor::sequence),
        };
        let missed = told.completions.iter().filter(|(sequence, _)| *sequence > last_seen);
        let first = std::iter::once(status)
            .chain(missed.map(|(_, frame)| Arc::clone(frame)))
            .collect();
        Ok(Following { first, next })
    }

    /// Ends every stream once it told what was left.
    pub(crate) fn close(&self) {
        self.told().streams = None;
    }

    /// The schedule is gone. What the status says of the sources is not true any more, and nothing can change it.
    pub(crate) fn lose_schedule(&self) {
        Self::break_down(&mut self.told());
    }

    pub(crate) fn is_broken(&self) -> bool {
        self.told().is_broken
    }

    fn current(&self, told: &Told) -> Status {
        Status {
            generated_at: Instant::now(&self.clock),
            ..told.status.clone()
        }
    }

    fn tell(&self, told: &mut Told, payload: Payload) {
        if told.streams.is_none() {
            return;
        }
        let sequence = told.last_sequence + 1;
        let is_completion = matches!(payload, Payload::CommandCompleted(_));
        let event = Event {
            event_id: ReplayCursor::Engine(sequence).event_id(),
            instance_id: told.status.instance_id().clone(),
            payload,
            sequence,
        };
        let Some(frame) = frame(&event) else {
            Self::break_down(told);
            return;
        };
        told.last_sequence = sequence;
        if is_completion {
            if told.completions.len() == REPLAYED {
                told.completions.pop_front();
            }
            told.completions.push_back((sequence, Arc::clone(&frame)));
        }
        if let Some(streams) = &told.streams {
            // Nobody may be following.
            drop(streams.send(frame));
        }
    }

    /// A number without its event would be a gap, so there are no more events.
    fn break_down(told: &mut Told) {
        report::events_failed();
        told.streams = None;
        told.is_broken = true;
        told.status.readiness = Readiness::Degraded(DegradedReason {
            code: "source-control-unavailable".to_owned(),
            message: Some("Usage source status updates are unavailable.".to_owned()),
        });
    }

    fn told(&self) -> MutexGuard<'_, Told> {
        // Every change is made after the last thing that could panic.
        self.told.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

/// `None` when the other side would refuse to read the event.
fn frame(event: &Event) -> Option<Frame> {
    let id: &EventId = &event.event_id;
    let data = event.to_json().ok()?;
    Some(format!("id: {id}\nevent: usage-engine\ndata: {data}\n\n").into())
}

#[cfg(test)]
mod tests {
    use ai_usage_config::sections::source_policies::SourcePolicies;
    use ai_usage_control::command::CommandName;
    use ai_usage_control::error::ErrorPayload;
    use ai_usage_control::identity::{CommandId, InstanceId, PublicationRevision};
    use ai_usage_control::output::Output;
    use serde_json::Value;

    use super::*;
    use crate::publication::demand::Publications;
    use crate::schedule::state::State;

    fn board() -> Board {
        let clock = Clock::frozen("2026-07-15T10:00:00Z".parse().unwrap());
        let state = State::new(
            InstanceId::parse("engine-one").unwrap(),
            &[],
            &SourcePolicies::default(),
            Publications::after_a_start(),
            clock.now(),
        );
        Board::new(clock, state.snapshot(), 5)
    }

    fn completion(message: Option<String>) -> Completion {
        Completion {
            command: CommandName::DetectAll,
            command_id: CommandId::random(),
            completed_at: "2026-07-15T10:00:00.000Z".parse::<jiff::Timestamp>().unwrap().into(),
            outcome: message.map_or(Ok(Output::None), |message| {
                Err(ErrorPayload {
                    code: ErrorCode::CommandFailed,
                    message,
                })
            }),
        }
    }

    fn data_of(frame: &str) -> Value {
        let (_, data) = frame.split_once("data: ").unwrap();
        serde_json::from_str(data).unwrap()
    }

    #[test]
    fn a_new_state_is_told_and_an_older_one_is_not() {
        let board = board();
        let mut following = board.follow(None).unwrap();
        let mut newer = board.status().source_control;
        newer.generation = 2;
        newer.publication.revision = Some(PublicationRevision::parse("revision-one").unwrap());
        newer.publication.last_published_at = Some(newer.generated_at.clone());
        board.follow_schedule(newer.clone());
        board.follow_schedule(newer.clone());
        newer.generation = 1;
        board.follow_schedule(newer);

        let status = board.status();
        assert_eq!((status.generation, status.source_control.generation), (1, 2));
        let told: Vec<Value> = std::iter::from_fn(|| following.next.try_recv().ok())
            .map(|frame| data_of(&frame))
            .collect();
        let told: Vec<_> = told.iter().map(|event| (&event["event"], &event["sequence"])).collect();
        assert_eq!(
            told,
            [("source-control", 1), ("report-published", 2)].map(|(name, sequence)| {
                (
                    &*Box::leak(Box::new(Value::from(name))),
                    &*Box::leak(Box::new(Value::from(sequence))),
                )
            })
        );
    }

    #[test]
    fn the_oldest_completions_are_forgotten() {
        let board = board();
        for _ in 0..=REPLAYED {
            board.completed(completion(None));
        }
        let following = board.follow(None).unwrap();
        assert_eq!(following.first.len(), 1 + REPLAYED);
        assert_eq!(data_of(following.first.get(1).unwrap())["sequence"], 2);
    }

    #[tokio::test]
    async fn a_client_that_falls_behind_has_to_come_back() {
        let board = board();
        let mut slow = board.follow(None).unwrap();
        for _ in 0..=LARGEST_DELAY {
            board.completed(completion(None));
        }
        assert!(slow.next.recv().await.is_err());
        // It is told what it missed then.
        assert_eq!(board.follow(Some("snapshot:0")).unwrap().first.len(), 1 + REPLAYED);
    }

    #[test]
    fn a_completion_that_no_client_could_read_has_failed() {
        let board = board();
        board.completed(completion(Some("long ".repeat(10_000))));
        let following = board.follow(None).unwrap();
        let told = data_of(following.first.get(1).unwrap());
        assert_eq!(told["completion"]["state"], "failed");
        assert_eq!(told["completion"]["error"]["code"], "command-failed");
        assert!(!board.is_broken());
    }

    #[test]
    fn an_engine_without_its_schedule_says_so_and_tells_nothing_more() {
        let board = board();
        let mut following = board.follow(None).unwrap();
        board.is_now(Readiness::Ready);
        following.next.try_recv().unwrap();
        board.lose_schedule();
        assert!(matches!(board.status().readiness, Readiness::Degraded(_)));
        assert!(board.is_broken() && !board.is_ready());
        assert!(following.next.try_recv().is_err());
        assert_eq!(board.follow(None).unwrap_err(), NoStream::Broken);
    }
}
