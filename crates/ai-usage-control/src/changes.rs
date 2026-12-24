//! What an engine tells, across lost connections and restarts.

use tokio::time::{Instant, sleep_until};

use crate::client::Client;
use crate::error::{ControlError, Operation, Retry};
use crate::event::{Event, Payload};
use crate::identity::{EventId, InstanceId};
use crate::stream::EventStream;

/// The events of the engine, without end. The first one is a status, and so is the first one after each new connection.
/// Every other event comes once, in the order of its sequence, as long as the engine still has the ones that were missed.
#[derive(Debug)]
pub struct Changes {
    client: Client,
    phase: Phase,
    followed: Option<Followed>,
}

#[derive(Debug)]
enum Phase {
    Connecting,
    Open(Box<EventStream>),
    Waiting(Instant),
}

/// The engine that is followed, and the last numbered event it told. Another engine starts its numbers again.
#[derive(Debug)]
struct Followed {
    instance_id: InstanceId,
    last: Option<(u64, EventId)>,
}

impl Changes {
    pub(crate) fn new(client: Client) -> Self {
        Self {
            client,
            phase: Phase::Connecting,
            followed: None,
        }
    }

    /// The next event. It waits for as long as there is none, also while no engine is running, and fails only where to
    /// connect again would not help. The call after a failure connects anew.
    ///
    /// No event is lost when the future is dropped, so it may stand in a `select!`.
    pub async fn next(&mut self) -> Result<Event, ControlError> {
        loop {
            match &mut self.phase {
                Phase::Waiting(until) => {
                    sleep_until(*until).await;
                    self.phase = Phase::Connecting;
                }
                Phase::Connecting => match self.connect().await {
                    Ok(status) => return Ok(status),
                    Err(error) => self.recover(error)?,
                },
                Phase::Open(stream) => match stream.next().await {
                    Ok(Some(event)) => match self.accept(event) {
                        Ok(Some(event)) => return Ok(event),
                        Ok(None) => {}
                        Err(error) => self.recover(error)?,
                    },
                    Ok(None) => self.wait(),
                    Err(error) => self.recover(error)?,
                },
            }
        }
    }

    /// Asks for the status first: it names the engine to follow, and the stream must not start with an older one.
    async fn connect(&mut self) -> Result<Event, ControlError> {
        let status = self.client.status().await?;
        let instance_id = status.instance_id();
        let followed = match self.followed.take() {
            Some(followed) if followed.instance_id == *instance_id => followed,
            _ => Followed {
                instance_id: instance_id.clone(),
                last: None,
            },
        };
        let last = self.followed.insert(followed).last.as_ref();
        let last = last.map(|(_, event_id)| event_id);
        let (stream, first) = self.client.events(instance_id, last, status.generation).await?;
        require_instance(&first, instance_id)?;
        self.phase = Phase::Open(Box::new(stream));
        Ok(first)
    }

    /// The event, unless it was already given.
    fn accept(&mut self, event: Event) -> Result<Option<Event>, ControlError> {
        let Some(followed) = &mut self.followed else {
            return Ok(None);
        };
        require_instance(&event, &followed.instance_id)?;
        if matches!(event.payload, Payload::Status(_)) {
            return Ok(Some(event));
        }
        if followed.last.as_ref().is_some_and(|(last, _)| event.sequence <= *last) {
            return Ok(None);
        }
        followed.last = Some((event.sequence, event.event_id.clone()));
        Ok(Some(event))
    }

    fn recover(&mut self, error: ControlError) -> Result<(), ControlError> {
        match error.retry() {
            Retry::Reconnect | Retry::SafeRequest => {
                self.wait();
                Ok(())
            }
            Retry::Never | Retry::SameCommandId => {
                self.phase = Phase::Connecting;
                Err(error)
            }
        }
    }

    fn wait(&mut self) {
        self.phase = Phase::Waiting(Instant::now() + self.client.timing().reconnect);
    }
}

fn require_instance(event: &Event, instance_id: &InstanceId) -> Result<(), ControlError> {
    if event.instance_id == *instance_id {
        Ok(())
    } else {
        Err(ControlError::invalid(
            Operation::Events,
            "Usage engine event has an unexpected instance identity.",
        ))
    }
}
