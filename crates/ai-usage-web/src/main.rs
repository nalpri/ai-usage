//! The web server: the public API, the event stream, file transfers and the static application, on the loopback only.
//! It reads SQLite and sends every mutation of the usage database to the engine.
//!
//! No crate depends on it. `ai-usage-contract` says what the API is, and how to add an operation to it. An operation is
//! answered here by an `Answer` of [`Services`](services::Services), in the module of its namespace.

mod announcements;
mod idle;
mod listener;
mod operation;
mod quota;
mod services;
mod settings;
#[cfg(test)]
mod tests;
mod trust;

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

#[expect(clippy::print_stderr, reason = "this is where the program says why it stops")]
fn main() -> ExitCode {
    let ended = Runtime::new().map_err(StartError::from).and_then(|runtime| {
        let ended = runtime.block_on(run());
        // A read of the store or the search for a host may still run on a thread of its own. Nothing here waits for it:
        // it writes nothing, and it ends with the process.
        runtime.shutdown_background();
        ended
    });
    match ended {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("{error}");
            ExitCode::FAILURE
        }
    }
}

#[expect(clippy::print_stdout, reason = "whoever starts the server waits for this line")]
async fn run() -> Result<(), StartError> {
    let clock = Clock::from_environment()?;
    let Settings { database, port } = Settings::from_environment()?;
    let services = Services::new(database, clock, AnnouncementReader::of_public_page(clock));

    let (mut interrupted, mut terminated) = (signal(SignalKind::interrupt())?, signal(SignalKind::terminate())?);
    let listener = TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, port))
        .await
        .map_err(|error| StartError::Listen { port, error })?;
    println!("Listening on http://127.0.0.1:{port}/");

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
