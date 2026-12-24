//! The web server: the public API, the event stream, file transfers and the static application, on the loopback only.
//! It reads SQLite and sends every mutation of the usage database to the engine.
//!
//! No crate depends on it. `ai-usage-contract` says what the API is, and how to add an operation to it. An operation is
//! answered here by an `Answer` of [`Services`](services::Services), in the module of its namespace.
//!
//! # What differs from the TypeScript server
//!
//! - Every operation is a `POST` under `/api/v1`, with plain JSON both ways. An unknown path answers JSON too.
//! - The content type of a request is `application/json`, in any case and with any parameters. The other server takes each
//!   type that begins so (`application/json-patch+json`), refuses capitals, and reads a body without a type from its own
//!   page. It answers 403, and not 400, to an `application/x-sveltekit-formdata` without an origin.
//! - A `Content-Length` with leading zeros is a length. The other server refuses it with 413. A body without a length is
//!   refused with 413 too, once it is past the limit.
//! - JSON of more than 128 levels is no JSON: the code and the status are the same, the message is another. A number out of
//!   the range of a double reads as null, which is refused as well, unless the member may be null.
//! - A connection is closed when nothing moves on it for 45 seconds, an unfinished head included. A client of this machine
//!   that sends a byte now and then can keep one.
//! - A demo answers no operation, as there. The synthetic answers for end-to-end tests are not here: the server does not
//!   start when it is asked for them.

mod announcements;
mod idle;
mod json_body;
mod listener;
mod operation;
mod quota;
mod services;
mod settings;
#[cfg(test)]
mod tests;
mod trust;

use std::io::Write as _;
use std::process::ExitCode;
use std::time::Duration;

use ai_usage_platform::clock::{Clock, ClockError};
use tokio::net::TcpListener;
use tokio::runtime::Runtime;
use tokio::signal::unix::{SignalKind, signal};

use crate::announcements::AnnouncementReader;
use crate::idle::IdleListener;
use crate::services::Services;
use crate::settings::{Settings, SettingsError};

/// How long the requests under way may take to end once the server has to stop.
const DRAIN: Duration = Duration::from_secs(2);

/// How long a connection may stay open with nothing moving on it.
const IDLE: Duration = Duration::from_secs(45);

#[derive(Debug, thiserror::Error)]
enum StartError {
    #[error(transparent)]
    Clock(#[from] ClockError),
    #[error(transparent)]
    Settings(#[from] SettingsError),
    #[error("The web server cannot listen on http://127.0.0.1:{port}/: {error}")]
    Listen { port: u16, error: std::io::Error },
    #[error(transparent)]
    Io(#[from] std::io::Error),
}

fn main() -> ExitCode {
    let ended = Runtime::new().map_err(StartError::from).and_then(|runtime| {
        let ended = runtime.block_on(run());
        // The search for a host may still run on a thread of its own, and a read of the store is only told to stop.
        // Nothing here waits for them: they write nothing, and they end with the process.
        runtime.shutdown_background();
        ended
    });
    match ended {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            // Whoever started the server may not listen any more, here and below.
            let _is_written = writeln!(std::io::stderr(), "{error}");
            ExitCode::FAILURE
        }
    }
}

async fn run() -> Result<(), StartError> {
    let clock = Clock::from_environment()?;
    let Settings { database, port } = Settings::from_environment()?;
    let services = database.map(|database| Services::new(database, clock, AnnouncementReader::of_public_page(clock)));

    let (mut interrupted, mut terminated) = (signal(SignalKind::interrupt())?, signal(SignalKind::terminate())?);
    let listener = TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, port))
        .await
        .map_err(|error| StartError::Listen { port, error })?;
    // Whoever starts the server waits for this line.
    let _is_written = writeln!(std::io::stdout(), "Listening on http://127.0.0.1:{port}/");

    let (stop, stopped) = tokio::sync::watch::channel(false);
    let mut until_stopped = stopped.clone();
    let listener = IdleListener { limit: IDLE, listener };
    let server = axum::serve(listener, listener::application(services, port)).with_graceful_shutdown(async move {
        // An error says that the sender is gone, which it is not before the server.
        let _ = until_stopped.wait_for(|is_stopped| *is_stopped).await;
    });
    let mut server = std::pin::pin!(server.into_future());
    tokio::select! {
        ended = &mut server => return Ok(ended?),
        _ = interrupted.recv() => {}
        _ = terminated.recv() => {}
    }
    stop.send_replace(true);
    // The requests that are left after that time end with the process.
    tokio::time::timeout(DRAIN, server).await.unwrap_or(Ok(()))?;
    Ok(())
}
