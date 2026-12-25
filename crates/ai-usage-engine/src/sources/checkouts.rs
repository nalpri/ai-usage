//! What Git says of the directories that somebody worked in, for the Work view: how much of the work is in no commit yet.
//!
//! No report shows it, so it asks for no publication, and the log does not count it as a change.

use std::collections::HashSet;
use std::io;
use std::sync::{Arc, Mutex, PoisonError};

use ai_usage_config::catalogue::SourceId;
use ai_usage_control::source_control::{Availability, Progress, ProgressPhase, Reason, ReasonCode, Warning};
use ai_usage_domain::checkout::{CheckoutLook, Untold};
use ai_usage_domain::instant::Instant;
use ai_usage_sources::checkouts::{GIT, look_at};
use ai_usage_store_writer::StoreWriter;
use ai_usage_store_writer::checkouts::{desktop_checkouts, import_looks, reported_checkouts, unique_checkouts};
use ai_usage_store_writer::work_runs::{WorkFactRun, record_run};
use futures_util::future::BoxFuture;
use tokio_util::sync::CancellationToken;

use super::session_rows::count;
use super::{Detection, Host, Lane, Run, RunFailure, RunReport, RunResult, Source};
use crate::events;

pub(super) const SOURCE: SourceId = SourceId::CheckoutsStatus;
/// Directories that are looked at in one run.
const MOST: usize = 100;

pub(super) struct Checkouts {
    host: Arc<Host>,
    looked_at: LookedAt,
}

/// The directories of Claude Desktop that the last run knew which did what it was to do. Nobody knows them until there
/// was one, so an engine that starts looks at all of them.
#[derive(Clone, Default)]
pub(super) struct LookedAt(Arc<Mutex<Option<HashSet<String>>>>);

impl LookedAt {
    fn note(&self, directories: Vec<String>) {
        *self.0.lock().unwrap_or_else(PoisonError::into_inner) = Some(directories.into_iter().collect());
    }

    /// Whether one of these is new to the source.
    pub(super) fn lacks_any(&self, directories: &[String]) -> bool {
        let known = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        known
            .as_ref()
            .is_none_or(|known| directories.iter().any(|directory| !known.contains(directory)))
    }
}

impl Checkouts {
    pub(super) fn new(host: Arc<Host>, looked_at: LookedAt) -> Self {
        Self { host, looked_at }
    }

    async fn collect(self: Arc<Self>, run: Run) -> RunResult {
        let tell = |phase, total: Option<u64>| {
            run.progress.tell(Progress {
                completed: total.map(|_| 0),
                message: None,
                phase,
                total,
            });
        };
        tell(ProgressPhase::Discovering, None);
        let source = Arc::clone(&self);
        let looking = tokio::task::spawn_blocking(move || source.detect().is_detected());
        if !looking.await.unwrap_or(false) {
            return Err(RunFailure::InputGone);
        }
        let host = &self.host;
        let machine_id = host.machine.of_rows().id;
        let (reported, desktop) = {
            let (machine_id, clock) = (machine_id.clone(), host.clock);
            let read = move |writer: &mut StoreWriter| {
                let reported = reported_checkouts(writer, &machine_id)?;
                // The report still names some without Claude Desktop.
                Ok((reported, desktop_checkouts(writer, &machine_id, clock.now()).ok()))
            };
            host.write(read).await?
        };
        let mut warnings = Vec::new();
        if desktop.is_none() {
            warnings.push(Warning {
                code: "desktop-sessions-unread".to_owned(),
                message: Some(
                    "Claude Desktop sessions could not be read; only served and injected inputs were observed this run."
                        .to_owned(),
                ),
            });
        }
        let mut directories = unique_checkouts(desktop.iter().flatten().chain(&reported));
        if directories.len() > MOST {
            let cancellation = run.cancellation.clone();
            let sorting = tokio::task::spawn_blocking(move || those_there_first(directories, &cancellation));
            directories = sorting.await.map_err(|_| RunFailure::Failed(events::panicked()))??;
        }
        let known = directories.len();
        tell(ProgressPhase::Reading, Some(count(known)));
        directories.truncate(MOST);
        let environment = &host.quota.environment;
        let looking = look_at(&directories, environment, &machine_id, &host.clock, &run.cancellation);
        let looks = looking.await.ok_or(RunFailure::Stopped)?;
        let looked = count(looks.len());
        tell(ProgressPhase::Importing, Some(looked));
        let left_out = (known > MOST).then(|| format!("Observed the first {looked} of {known} candidate checkouts."));
        let (cancellation, clock, left_out_too) = (run.cancellation.clone(), host.clock, left_out.clone());
        let import = move |writer: &mut StoreWriter| {
            // Asked where nothing comes between the answer and the import.
            if cancellation.is_cancelled() {
                return Ok(None);
            }
            import_looks(writer, &looks)?;
            let ran = summary(machine_id, clock.now().into(), left_out_too.as_deref(), &looks);
            record_run(writer, SOURCE.as_str(), &ran).map(Some)
        };
        host.write(import).await?.ok_or(RunFailure::Stopped)?;
        run.go_on()?;
        if let Some(desktop) = desktop {
            self.looked_at.note(desktop);
        }
        warnings.extend(left_out.map(|message| Warning {
            code: "checkouts-truncated".to_owned(),
            message: Some(message),
        }));
        Ok(RunReport {
            input_count: count(known),
            output_count: looked,
            warnings,
            ..RunReport::default()
        })
    }
}

/// More are known than are looked at, and those that are gone must not take the place of others.
fn those_there_first(directories: Vec<String>, cancellation: &CancellationToken) -> Result<Vec<String>, RunFailure> {
    let (mut there, mut gone) = (Vec::with_capacity(directories.len()), Vec::new());
    for directory in directories {
        if cancellation.is_cancelled() {
            return Err(RunFailure::Stopped);
        }
        match std::fs::metadata(&directory) {
            Ok(_) => there.push(directory),
            Err(error) if matches!(error.kind(), io::ErrorKind::NotFound | io::ErrorKind::NotADirectory) => {
                gone.push(directory);
            }
            Err(_) => return Err(RunFailure::Failed(events::directory_refused())),
        }
    }
    there.append(&mut gone);
    Ok(there)
}

/// How the run did. That a directory is gone or is no repository is an answer, and no failure.
fn summary(machine_id: String, ran_at: Instant, left_out: Option<&str>, looks: &[CheckoutLook]) -> WorkFactRun {
    let having = |outcome: Option<Untold>| {
        let looks = looks
            .iter()
            .filter(|look| look.found.as_ref().err().copied() == outcome);
        count(looks.count())
    };
    let [observed, missing, others] = [None, Some(Untold::Missing), Some(Untold::NotARepository)].map(having);
    let sentence = |directories: u64, one: &str, several: &str| match directories {
        0 => None,
        1 => Some(format!("1 known path {one}.")),
        _ => Some(format!("{directories} known paths {several}.")),
    };
    let sentences = [
        left_out.map(str::to_owned),
        sentence(missing, "no longer exists", "no longer exist"),
        sentence(others, "is not a repository", "are not repositories"),
    ];
    let sentences: Vec<String> = sentences.into_iter().flatten().collect();
    WorkFactRun {
        machine_id,
        ran_at,
        observed,
        failed: count(looks.len()) - observed - missing - others,
        message: (!sentences.is_empty()).then(|| sentences.join(" ")),
    }
}

impl Source for Checkouts {
    fn id(&self) -> SourceId {
        SOURCE
    }

    /// Git reads the files of a checkout, so one at a time is enough for the disk.
    fn lane(&self) -> Lane {
        Lane::Heavy
    }

    fn detect(&self) -> Detection {
        if self.host.quota.environment.find(GIT).is_some() {
            return Detection::of(true);
        }
        Detection {
            availability: Availability::NotDetected,
            reason: Reason {
                code: ReasonCode::InputMissing,
                message: Some("git was not found on PATH, so checkouts cannot be observed.".to_owned()),
            },
        }
    }

    fn run(self: Arc<Self>, run: Run) -> BoxFuture<'static, RunResult> {
        Box::pin(self.collect(run))
    }
}

#[cfg(test)]
mod tests {
    use std::fs::{self, Permissions};
    use std::os::unix::fs::PermissionsExt as _;

    use futures_util::poll;
    use rusqlite::Connection;
    use serde_json::json;

    use super::*;
    use crate::sources::desktop_sessions::DesktopSessions;
    use crate::sources::fixture::{Fixture, run_of};

    /// It says of a directory what the file `status` in it holds, and knows no last commit.
    const PROGRAM: &str = r#"#!/bin/sh
while [ "$1" != -C ]; do shift; done
[ "$3" = status ] || exit 1
[ -e "$2/status" ] || exit 128
while read -r line; do echo "$line"; done < "$2/status"
"#;
    const CLEAN: &str = "# branch.oid (initial)\n# branch.head main\n";

    struct Work {
        machine: Fixture,
        host: Arc<Host>,
        looked_at: LookedAt,
    }

    impl Work {
        async fn new() -> Self {
            let machine = Fixture::new().await;
            let program = machine.path("programs/git");
            fs::create_dir(machine.path("programs")).unwrap();
            fs::write(&program, PROGRAM).unwrap();
            fs::set_permissions(program, Permissions::from_mode(0o755)).unwrap();
            let host = machine.with_programs("programs");
            let looked_at = LookedAt::default();
            Self {
                machine,
                host,
                looked_at,
            }
        }

        fn checkout(&self, name: &str, status: Option<&str>) {
            let directory = self.machine.path(name);
            fs::create_dir_all(&directory).unwrap();
            if let Some(status) = status {
                fs::write(directory.join("status"), status).unwrap();
            }
        }

        /// Claude Desktop says that it works in these directories, in the last one last.
        fn is_worked_in(&self, names: &[&str]) {
            let registry = self.machine.path(".config/Claude/claude-code-sessions/account/home");
            fs::create_dir_all(&registry).unwrap();
            let before = self.host.clock.now().as_millisecond() - 60_000;
            for (minute, name) in names.iter().enumerate() {
                let session = json!({
                    "cliSessionId": name, "createdAt": 0, "cwd": self.machine.path(name), "isArchived": false,
                    "lastActivityAt": before + i64::try_from(minute).unwrap(), "sessionId": format!("local_{name}"),
                    "title": "",
                });
                fs::write(registry.join(format!("local_{name}.json")), session.to_string()).unwrap();
            }
        }

        /// Which sources the registry of Claude Desktop wakes when it is read.
        async fn woken(&self) -> Vec<SourceId> {
            let (run, _progress) = run_of(SourceId::ClaudeDesktopSessions);
            let source = DesktopSessions::new(Arc::clone(&self.host), self.looked_at.clone());
            let report = Arc::new(source).run(run).await.unwrap();
            assert_eq!(report.warnings, []);
            report.wakes
        }

        fn source(&self) -> Arc<Checkouts> {
            Arc::new(Checkouts::new(Arc::clone(&self.host), self.looked_at.clone()))
        }

        async fn run(&self) -> RunResult {
            let (run, _progress) = run_of(SOURCE);
            self.source().run(run).await
        }

        fn store(&self) -> Connection {
            Connection::open(self.machine.path("store/usage.sqlite")).unwrap()
        }

        /// What was found of each directory, by its name.
        fn found(&self) -> Vec<(String, String)> {
            let store = self.store();
            let query = "SELECT checkout_path, outcome FROM checkout_status_observations ORDER BY id";
            let mut statement = store.prepare(query).unwrap();
            let start = format!("{}/", self.machine.place.path().display());
            let found = statement.query_map([], |row| Ok((row.get::<_, String>(0)?, row.get(1)?)));
            let found = found.unwrap().map(Result::unwrap);
            let name = |path: String| path.strip_prefix(&start).unwrap().to_owned();
            found.map(|(path, outcome)| (name(path), outcome)).collect()
        }

        /// What the last run said of itself.
        fn said(&self) -> Option<(u64, u64, Option<String>)> {
            let query =
                "SELECT observed, failed, message FROM work_fact_run_state WHERE source_id = 'checkouts.status'";
            let said = self
                .store()
                .query_row(query, [], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)));
            said.ok()
        }
    }

    fn pairs(found: &[(&str, &str)]) -> Vec<(String, String)> {
        let pair = |(name, outcome): &(&str, &str)| ((*name).to_owned(), (*outcome).to_owned());
        found.iter().map(pair).collect()
    }

    #[tokio::test]
    async fn a_run_looks_at_what_was_worked_in_and_says_how_it_did() {
        let work = Work::new().await;
        work.checkout("clean", Some(CLEAN));
        work.checkout("plain", None);
        work.checkout("odd", Some("On branch main\n"));
        work.is_worked_in(&["gone", "odd", "plain", "clean"]);
        work.woken().await;
        let (run, mut progress) = run_of(SOURCE);
        let report = work.source().run(run).await.unwrap();
        let expected = RunReport {
            input_count: 4,
            output_count: 4,
            ..RunReport::default()
        };
        assert_eq!(report, expected);
        let expected = [
            ("clean", "observed"),
            ("plain", "not-a-repository"),
            ("odd", "invalid"),
            ("gone", "missing"),
        ];
        assert_eq!(work.found(), pairs(&expected));
        let message = "1 known path no longer exists. 1 known path is not a repository.";
        assert_eq!(work.said(), Some((1, 1, Some(message.to_owned()))));
        let mut told = Vec::new();
        while let Ok((_, progress)) = progress.try_recv() {
            told.push((progress.phase, progress.completed, progress.total));
        }
        let expected = [
            (ProgressPhase::Discovering, None, None),
            (ProgressPhase::Reading, Some(0), Some(4)),
            (ProgressPhase::Importing, Some(0), Some(4)),
        ];
        assert_eq!(told, expected);
        let query = "SELECT ran_at FROM work_fact_run_state";
        let ran_at: String = work.store().query_row(query, [], |row| row.get(0)).unwrap();
        assert!(ran_at.ends_with(".000Z"), "{ran_at}");
        // The next one speaks of itself alone.
        for name in ["gone", "odd", "plain"] {
            work.checkout(name, Some(CLEAN));
        }
        work.run().await.unwrap();
        assert_eq!(work.said(), Some((4, 0, None)));
    }

    #[tokio::test]
    async fn the_sessions_of_the_last_two_weeks_say_where_they_work() {
        let work = Work::new().await;
        work.is_worked_in(&["lately", "before", "elsewhere", "opened"]);
        work.woken().await;
        let ago = |minutes: i64| {
            let at = work.host.clock.now().as_millisecond() - minutes * 60_000;
            Instant::from_ms(at).unwrap().to_string()
        };
        let two_weeks = 14 * 24 * 60;
        let elsewhere = "20000000-0000-4000-8000-000000000002".to_owned();
        let worked_in = work.machine.path("worked-in").display().to_string();
        for (name, column, value) in [
            ("lately", "last_activity_at", ago(two_weeks - 1)),
            ("before", "last_activity_at", ago(two_weeks + 1)),
            ("elsewhere", "machine_id", elsewhere),
            ("opened", "worktree_path", worked_in),
        ] {
            let change = format!("UPDATE claude_desktop_sessions SET {column} = ? WHERE cli_session_id = ?");
            assert_eq!(work.store().execute(&change, [value, name.to_owned()]), Ok(1));
        }
        work.run().await.unwrap();
        assert_eq!(work.found(), pairs(&[("worked-in", "missing"), ("lately", "missing")]));
    }

    #[tokio::test]
    async fn a_run_without_anything_to_look_at_says_so() {
        let work = Work::new().await;
        assert_eq!(work.run().await, Ok(RunReport::default()));
        assert_eq!(work.said(), Some((0, 0, None)));
    }

    #[tokio::test]
    async fn directories_that_are_gone_take_no_place_from_others() {
        let work = Work::new().await;
        work.checkout("there", Some(CLEAN));
        let gone: Vec<String> = (0..MOST + 1).map(|index| format!("gone-{index:03}")).collect();
        let worked_in: Vec<&str> = std::iter::once("there")
            .chain(gone.iter().map(String::as_str))
            .collect();
        work.is_worked_in(&worked_in);
        work.woken().await;
        let report = work.run().await.unwrap();
        assert_eq!((report.input_count, report.output_count), (102, 100));
        let left_out = "Observed the first 100 of 102 candidate checkouts.";
        let warned = report
            .warnings
            .iter()
            .map(|warning| (&*warning.code, warning.message.as_deref()));
        assert_eq!(warned.collect::<Vec<_>>(), [("checkouts-truncated", Some(left_out))]);
        let message = format!("{left_out} 99 known paths no longer exist.");
        assert_eq!(work.said(), Some((1, 0, Some(message))));
        let found = work.found();
        // The one of the latest Session comes first of those that are gone.
        assert_eq!(found[..2], pairs(&[("there", "observed"), ("gone-100", "missing")]));
        assert_eq!(found.last(), pairs(&[("gone-002", "missing")]).last());
    }

    #[tokio::test]
    async fn only_a_directory_that_no_run_knew_wakes_the_source() {
        let work = Work::new().await;
        work.is_worked_in(&["one"]);
        // Nobody looked at any before the first run.
        assert_eq!(work.woken().await, [SOURCE]);
        // The registry is as it was.
        assert_eq!(work.woken().await, []);
        work.run().await.unwrap();
        work.is_worked_in(&["other", "one"]);
        assert_eq!(work.woken().await, [SOURCE]);
        work.run().await.unwrap();
        work.is_worked_in(&["one", "other"]);
        assert_eq!(work.woken().await, []);
    }

    /// It may have looked at none of them.
    #[tokio::test]
    async fn a_run_that_fails_leaves_the_directories_unknown() {
        let work = Work::new().await;
        work.is_worked_in(&["one"]);
        work.woken().await;
        work.store()
            .execute_batch("ALTER TABLE work_fact_run_state RENAME TO away")
            .unwrap();
        assert!(matches!(work.run().await, Err(RunFailure::Failed(_))));
        // Something was done there since.
        work.is_worked_in(&["one", "one"]);
        assert_eq!(work.woken().await, [SOURCE]);
    }

    #[tokio::test]
    async fn sessions_of_claude_desktop_that_cannot_be_read_do_not_hold_the_others_up() {
        let work = Work::new().await;
        work.store()
            .execute_batch("ALTER TABLE claude_desktop_sessions RENAME TO away")
            .unwrap();
        let report = work.run().await.unwrap();
        let codes = report.warnings.iter().map(|warning| &*warning.code);
        assert_eq!(codes.collect::<Vec<_>>(), ["desktop-sessions-unread"]);
        assert_eq!(work.said(), Some((0, 0, None)));
    }

    #[tokio::test]
    async fn a_run_that_is_stopped_while_the_import_waits_stores_no_look() {
        let work = Work::new().await;
        work.checkout("clean", Some(CLEAN));
        work.is_worked_in(&["clean"]);
        work.woken().await;
        let (run, mut progress) = run_of(SOURCE);
        let cancellation = run.cancellation.clone();
        let mut running = work.source().run(run);
        let mut phase = ProgressPhase::Discovering;
        let mut turn = None;
        while phase != ProgressPhase::Importing {
            assert!(poll!(&mut running).is_pending());
            while let Ok((_, progress)) = progress.try_recv() {
                phase = progress.phase;
            }
            if phase == ProgressPhase::Reading && turn.is_none() {
                let mut asked = work.machine.turn().await;
                asked.begin().await;
                turn = Some(asked);
            }
            tokio::time::sleep(std::time::Duration::from_millis(1)).await;
        }
        cancellation.cancel();
        turn.unwrap().end().await;
        assert_eq!(running.await, Err(RunFailure::Stopped));
        assert_eq!((work.found(), work.said()), (Vec::new(), None));
    }

    #[tokio::test]
    async fn a_machine_without_git_is_told_so() {
        let work = Work::new().await;
        assert!(work.source().detect().is_detected());
        let source = work.source();
        fs::remove_file(work.machine.path("programs/git")).unwrap();
        let found = source.detect();
        assert_eq!(found.availability, Availability::NotDetected);
        let message = "git was not found on PATH, so checkouts cannot be observed.";
        assert_eq!(found.reason.message.as_deref(), Some(message));
        assert_eq!(work.run().await, Err(RunFailure::InputGone));
        assert_eq!(work.said(), None);
    }
}
