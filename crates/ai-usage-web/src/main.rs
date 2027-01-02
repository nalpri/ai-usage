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
//! - JSON of more than 127 levels is no JSON: the code and the status are the same, the message is another. Settings that
//!   deep are refused so here. The other server hands them to its engine, which refuses them.
//! - A body of the largest size, 12 MiB, can take 1.8 GB of memory while it is read, when it is made of numbers out of the
//!   range of a double. The other server takes 0.3 GB. No page of another site gets that far.
//! - A client that closes its half of the connection after a request gets no answer: this is how a page that leaves looks,
//!   and its read of the store is given up.
//! - A read of the store fails after 45 seconds.
//! - `session.detail` reads two histories at a time, and another page waits for its turn, within the 45 seconds that its
//!   connection has. The other server reads as many as it is asked for. They are in the home of the engine, which
//!   `AI_USAGE_HOME` can name, where the other server looks in `HOME` only. A server that has to stop gives them up, and
//!   refuses.
//! - `workAttempts.start`, `workRouting.qualify`, `delegation.saveSettings` and `delegation.simulate` refuse a request with
//!   half of a surrogate pair in it. The other server hands it to its engine as it is.
//! - A change of the files of the Skills that has begun has ten more seconds once the server has to stop. The other server
//!   ends two seconds after it was told to, in the middle of one. A lock that stays keeps nobody waiting, as whoever wants
//!   it sees that its program is gone.
//! - The issues of a refused request stand in the order of its members. The other server puts names that are numbers first.
//! - A date in an answer of the public page is one of ISO 8601 or of RFC 2822. The other server also reads the older form
//!   of HTTP, `Wednesday, 15-Jul-26 13:00:00 GMT`, and refuses the names of zones that RFC 2822 does not know, which count
//!   as UTC here.
//! - Half of a surrogate pair is read as U+FFFD. So a stored text with one in it is answered with that character, and a
//!   question with one has the fingerprint, and takes the cursors, of the same question with that character. In the
//!   settings of routing and delegation it is a private character, so no name there is taken for another. It counts as
//!   one character, where the other server counts the six of its escape in the size of an id, of a qualification or of the
//!   source control of a row, and in the order of ids. Two pull requests of a row whose addresses differ in nothing else
//!   are one, and the row is refused.
//! - The days of an Overview without its advanced part, and the days and hours of `report.activityRange`, are those of the
//!   zone, whatever the year. Before 1970 and after 2037 the other server takes the clock changes of another year for them,
//!   but not for the advanced part.
//! - The clocks of a zone are not known after 9999-12-30T22:00Z. `report.focusedOverview` reads a later bound with the
//!   offset of that moment. `report.activityRange` leaves a later Session out, and fails when every Session is asked for.
//!   About a report that was made after the year 9999 it answers for a period that has an end, where the other server fails.
//! - With `AI_USAGE_PERF` the size of what the pages carry of the answers is always zero, for they are files and carry none.
//!   A demo measures nothing.
//! - A connection is closed when nothing moves on it for 45 seconds, an unfinished head included. A client of this machine
//!   that sends a byte now and then can keep one. One that waits for something to be changed stays open.
//! - The pages are files, the same document for each, with a policy that names its inline scripts by their hash instead of
//!   a nonce. They are found in `web` beside the directory of the program, and those of a demo in `web-demo`. Without it the
//!   server is the API only, and says so on its error output.
//! - The engine and the store are the ones the environment names when the server starts. The other server reads the
//!   environment again for each request. Both programs find each other by their store and their installation, so they are
//!   started in the same directory or with the same `AI_USAGE_ROOT_DIR`.
//! - One subscription to the engine serves all the pages. The other server takes one for each, of the 64 that an engine
//!   gives. A page that opens beside another one asks the engine once by itself, and is then told what that one knows.
//! - The state of the engine that a page is told never goes back to an older one, to an engine that was replaced, or to a
//!   report before the last. In the other server a late answer or event can bring them back.
//! - A request for the engine without trust is refused in the words of the API, and not in those of the commands.
//! - A demo answers the operations of the tasks with synthetic ones, and each other operation with a 404 without a body, as
//!   there. The synthetic answers for end-to-end tests are not here: the server does not start when it is asked for them.
//! - Nothing starts a demo in a home of its own. So it tells of no event, whatever `AI_USAGE_LOG_DIR` names, and it listens
//!   on the port that the launcher of the other one gives, 4176, unless `PORT` is set.

mod announcements;
mod campaign;
mod delegation;
mod events;
mod file_import;
mod file_transfer;
mod idle;
mod inbox;
mod json_body;
mod listener;
mod operation;
mod output;
mod pages;
mod perf;
mod project_group;
mod question;
mod quota;
mod readers;
mod report;
mod runtime;
mod services;
mod session;
mod settings;
mod skills;
mod source_control;
mod sync;
#[cfg(test)]
mod tests;
mod trust;
mod withheld;
mod work_attempts;
mod work_attention;
mod work_routing;
mod work_threads;

use std::io::Write as _;
use std::process::ExitCode;
use std::thread;
use std::time::Duration;

use ai_usage_config::files::ConfigFiles;
use ai_usage_control::client::Client;
use ai_usage_control::error::ControlError;
use ai_usage_control::identity::InstanceId;
use ai_usage_platform::clock::{Clock, ClockError};
use ai_usage_platform::event_log::{EventLog, Origin};
use ai_usage_platform::time_zone;
use tokio::net::TcpListener;
use tokio::runtime::Runtime;
use tokio::signal::unix::{SignalKind, signal};
use tokio_util::sync::CancellationToken;

use crate::announcements::AnnouncementReader;
use crate::idle::{ClientConnection, IDLE, IdleListener};
use crate::output::{Outputs, tell_defect, tell_listening, tell_no_pages};
use crate::pages::{Pages, PagesError};
use crate::services::{Places, Services};
use crate::session::keep_defects_private;
use crate::settings::{Settings, SettingsError};
use crate::work_threads::{Demo, UnreadTask};

#[global_allocator]
static ALLOCATOR: tikv_jemallocator::Jemalloc = tikv_jemallocator::Jemalloc;

/// How long the requests under way may take to end once the server has to stop.
const DRAIN: Duration = Duration::from_secs(2);
/// How long a change of the files of the Skills may still take then. It gives up by itself when another program has had one
/// of them for this long.
const CHANGING: Duration = Duration::from_secs(10);
/// How long the ones that did not may take to be given up, and to tell the log so.
const GIVING_UP: Duration = Duration::from_secs(1);

#[derive(Debug, thiserror::Error)]
enum StartError {
    #[error(transparent)]
    Clock(#[from] ClockError),
    #[error(transparent)]
    Settings(#[from] SettingsError),
    #[error(transparent)]
    Pages(#[from] PagesError),
    #[error(transparent)]
    Demo(#[from] UnreadTask),
    #[error(transparent)]
    Engine(#[from] ControlError),
    #[error("The web server cannot listen on http://127.0.0.1:{port}/: {error}")]
    Listen { port: u16, error: std::io::Error },
    #[error(transparent)]
    Io(#[from] std::io::Error),
}

fn main() -> ExitCode {
    keep_defects_private(tell_defect);
    let ended = Runtime::new().map_err(StartError::from).and_then(|runtime| {
        let ended = runtime.block_on(run());
        // The search for a host may still run on a thread of its own, and a read of the store is only told to stop.
        // Nothing here waits for their end: they write nothing, and they end with the process. What does write was waited for.
        if matches!(ended, Ok(Stopped { has_requests: true, .. })) {
            runtime.shutdown_timeout(GIVING_UP);
        } else {
            runtime.shutdown_background();
        }
        ended
    });
    match ended {
        Ok(Stopped { log, .. }) => {
            log.finish();
            output::finish();
            ExitCode::SUCCESS
        }
        Err(error) => {
            // Whoever started the server may not listen any more, here and below.
            let _is_written = writeln!(std::io::stderr(), "{error}");
            ExitCode::FAILURE
        }
    }
}

/// A server that was told to end, and takes no more requests.
struct Stopped {
    /// Some are still under way after [`DRAIN`]. They end with the threads that answer them. What the engine was told to do
    /// for one is not taken back, so it does it, and a file that it has not read stays in its inbox, as they do when the
    /// other server ends.
    has_requests: bool,
    log: EventLog,
}

async fn run() -> Result<Stopped, StartError> {
    let clock = Clock::from_environment()?;
    let Settings {
        paths,
        port,
        is_measured,
        copying,
        log_directory,
    } = Settings::from_environment()?;
    let mode = std::env::var("NODE_ENV").ok();
    let origin = Origin::new("web", InstanceId::random().as_str(), mode.as_deref());
    let is_demo = paths.is_none();
    let log = if is_demo {
        EventLog::none()
    } else {
        EventLog::start(log_directory, Some(copying), origin, clock, Outputs)
    };
    let directory = Pages::directory(is_demo)?;
    let pages = Pages::open(&directory, is_demo)?;
    if pages.is_none() {
        tell_no_pages(&directory);
    }
    let stopping = CancellationToken::new();
    let services = match paths {
        Some(paths) => {
            let services = Services::new(
                Places {
                    database: paths.database.clone(),
                    home: paths.home.clone(),
                    inbox: paths.inbox.clone(),
                },
                ConfigFiles::of(&paths),
                Client::of(&paths)?,
                stopping.clone(),
                clock,
                time_zone::of_host(),
                AnnouncementReader::of_public_page(clock),
            )?;
            let services = services.telling(log.clone());
            Some(if is_measured { services.measured() } else { services })
        }
        None => None,
    };
    let changes = services.as_ref().map(|services| services.skills.under_way());

    let listener = TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, port))
        .await
        .map_err(|error| StartError::Listen { port, error })?;
    let (mut interrupted, mut terminated) = (signal(SignalKind::interrupt())?, signal(SignalKind::terminate())?);
    tell_listening(port)?;

    let listener = IdleListener { limit: IDLE, listener };
    let application = match services {
        Some(services) => listener::application(services, pages, port),
        None => listener::demo(Demo::new()?, log.clone(), pages, port),
    };
    let server = axum::serve(
        listener,
        application.into_make_service_with_connect_info::<ClientConnection>(),
    )
    .with_graceful_shutdown(stopping.clone().cancelled_owned());
    let mut server = std::pin::pin!(server.into_future());
    tokio::select! {
        ended = &mut server => {
            ended?;
            return Ok(Stopped { has_requests: false, log });
        }
        _ = interrupted.recv() => {}
        _ = terminated.recv() => {}
    }
    stopping.cancel();
    let is_over = after(DRAIN)?;
    let has_requests = tokio::select! {
        ended = &mut server => {
            ended?;
            false
        }
        () = is_over.cancelled() => true,
    };
    if let Some(changes) = changes {
        // No other begins any more, and whoever asked for one may have left long ago.
        changes.close();
        let is_over = after(CHANGING)?;
        tokio::select! {
            () = changes.wait() => {}
            () = is_over.cancelled() => {}
        }
    }
    Ok(Stopped { has_requests, log })
}

/// Is cancelled after this time. The clock of the runtime depends on the threads that answer the requests, and one of those
/// may hold them all.
fn after(time: Duration) -> std::io::Result<CancellationToken> {
    let is_over = CancellationToken::new();
    let over = is_over.clone();
    thread::Builder::new().spawn(move || {
        thread::sleep(time);
        over.cancel();
    })?;
    Ok(is_over)
}
