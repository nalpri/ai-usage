//! What GitHub says of the pull requests that somebody works on or is asked to review, for the Work view: those that
//! tasks, Claude Desktop and the Sessions of the report name, and those that the logins of `gh` find.
//!
//! No report shows it, so it asks for no publication, and the log does not count it as a change. The tasks of Work follow
//! what is found.

use std::collections::{HashMap, HashSet};
use std::sync::Arc;

use ai_usage_config::catalogue::SourceId;
use ai_usage_config::sections::github::{GithubAccount, GithubSettings};
use ai_usage_control::source_control::{Availability, Progress, ProgressPhase, Reason, ReasonCode, Warning};
use ai_usage_domain::pull_request::{GITHUB, MAX_LINKS, PullRequestLink, PullRequestLook, Role};
use ai_usage_domain::unseen::Unseen;
use ai_usage_platform::clock::Clock;
use ai_usage_sources::client_answers::{SearchFailure, SearchOutcome};
use ai_usage_sources::pull_requests::{GH, look_at, search};
use ai_usage_store::StoreError;
use ai_usage_store_writer::StoreWriter;
use ai_usage_store_writer::pull_requests::{
    Declared, declared_in_both, desktop_links, import_looks, reported_links, task_links, without_merged,
};
use ai_usage_store_writer::work::{
    Declarations, Waiting, attach_sessions, end_waits_for_reviews, follow, waiting_for_reviews,
};
use ai_usage_store_writer::work_runs::{WorkFactRun, record_run};
use futures_util::future::BoxFuture;
use jiff::Timestamp;

use super::desktop_targets::{self, LookedAt, pull_requests_in};
use super::session_rows::count;
use super::{Detection, Host, Lane, Run, RunFailure, RunReport, RunResult, Source, blocking};
use crate::publication::branches::LocalBranches;

pub(super) const SOURCE: SourceId = SourceId::GithubPullRequests;
const SWITCHED_OFF: &str = "github.enabled is false in the local config.";

pub(super) struct PullRequests {
    host: Arc<Host>,
    looked_at: LookedAt,
}

/// A pull request to look at.
struct Candidate {
    link: PullRequestLink,
    /// `None` until a search finds it.
    role: Option<Role>,
    /// Who looks at it. `None` for the login that `gh` uses by itself.
    login: Option<String>,
}

/// Something for each login of `gh`, or for the one that it uses by itself, in the order of their first one.
type ByLogin<'a, T> = Vec<(Option<&'a str>, Vec<T>)>;

fn add_to<'a, T>(logins: &mut ByLogin<'a, T>, login: Option<&'a str>, one: T) {
    match logins.iter_mut().find(|(known, _)| *known == login) {
        Some((_, all)) => all.push(one),
        None => logins.push((login, vec![one])),
    }
}

/// Those that are known, each one once, whatever the spelling: those that tasks follow, those of Claude Desktop, those of
/// the report, and then the ones that were found.
struct Candidates<'a> {
    accounts: &'a [GithubAccount],
    all: Vec<Candidate>,
    places: HashMap<(String, String, u64), usize>,
}

impl<'a> Candidates<'a> {
    fn new(accounts: &'a [GithubAccount], links: impl IntoIterator<Item = PullRequestLink>) -> Self {
        let mut candidates = Self {
            accounts,
            all: Vec::new(),
            places: HashMap::new(),
        };
        for link in links {
            let login = candidates.login_of(&link);
            candidates.add(link, None, login);
        }
        candidates
    }

    /// The first login that the configuration names for its owner.
    fn login_of(&self, link: &PullRequestLink) -> Option<String> {
        let owner = link.repository.split('/').next().filter(|_| link.host == GITHUB)?;
        let account = self
            .accounts
            .iter()
            .find(|account| account.owner.eq_ignore_ascii_case(owner))?;
        Some(account.gh_user.clone())
    }

    /// One that is known stays with its login. Its author comes before whoever is asked for a review.
    fn add(&mut self, link: PullRequestLink, role: Option<Role>, login: Option<String>) {
        if let Some(known) = self.places.get(&link.identity()).and_then(|at| self.all.get_mut(*at)) {
            if role.is_some() && known.role != Some(Role::Author) {
                known.role = role;
            }
            return;
        }
        self.places.insert(link.identity(), self.all.len());
        self.all.push(Candidate { link, role, login });
    }

    /// Those that one run looks at.
    fn looked_at(&self) -> impl Iterator<Item = &Candidate> {
        self.all.iter().take(MAX_LINKS)
    }

    /// The same by the login that looks at them.
    fn by_login(&self) -> ByLogin<'_, (PullRequestLink, Option<Role>)> {
        let mut logins = ByLogin::new();
        for Candidate { link, role, login } in self.looked_at() {
            add_to(&mut logins, login.as_deref(), (link.clone(), *role));
        }
        logins
    }
}

/// The logins that search, with the owners whose pull requests each one searches. An owner that several have belongs to
/// the first one. Without any, the login that `gh` uses by itself searches everywhere.
fn searching(accounts: &[GithubAccount]) -> ByLogin<'_, String> {
    let mut logins = ByLogin::new();
    for (at, account) in accounts.iter().enumerate() {
        let is_same = |other: &GithubAccount| other.owner.eq_ignore_ascii_case(&account.owner);
        if accounts.iter().take(at).any(is_same) {
            continue;
        }
        add_to(&mut logins, Some(&account.gh_user), account.owner.clone());
    }
    if logins.is_empty() {
        logins.push((None, Vec::new()));
    }
    logins
}

/// What the store knows before a run.
struct Known {
    /// Those that tasks follow, then those of Claude Desktop and those of the report.
    links: Vec<PullRequestLink>,
    /// Whether there are more, which this run does not look at.
    has_more: bool,
    declared: Vec<Declared>,
    are_all_declared: bool,
    /// What Claude Desktop names. `None` when that could not be read.
    named: Option<HashSet<String>>,
    warnings: Vec<Warning>,
}

impl Known {
    /// The tasks and the report still name some when Claude Desktop does not.
    fn read(writer: &mut StoreWriter, machine_id: &str, now: Timestamp) -> Result<Self, StoreError> {
        let mut warnings = Vec::new();
        let reported = reported_links(writer, machine_id, now)?;
        let desktop = desktop_links(writer, machine_id, now).ok();
        let named = desktop.as_ref().map(pull_requests_in);
        if desktop.is_none() {
            warnings.push(desktop_targets::unread());
        }
        let desktop = desktop.unwrap_or_default();
        let open = without_merged(writer, machine_id, desktop.links.clone()).unwrap_or_else(|_| {
            let message =
                "Stored pull request observations could not be read; merged pull requests are re-observed this run.";
            warnings.push(warning("merged-links-unread", message));
            desktop.links
        });
        let tasks = task_links(writer, machine_id, MAX_LINKS)?;
        Ok(Self {
            links: tasks.links.into_iter().chain(open).chain(reported.links).collect(),
            has_more: tasks.is_truncated || reported.is_truncated,
            declared: declared_in_both(desktop.declared, reported.declared),
            are_all_declared: !(desktop.is_truncated || reported.is_truncated),
            named,
            warnings,
        })
    }
}

fn warning(code: &str, message: impl Into<String>) -> Warning {
    Warning {
        code: code.to_owned(),
        message: Some(message.into()),
    }
}

/// What a run found, for the store.
struct Found {
    machine_id: String,
    clock: Clock,
    settings: GithubSettings,
    branches: LocalBranches,
    looks: Vec<PullRequestLook>,
    waiting: Vec<Waiting>,
    has_more_waits: bool,
    declared: Vec<Declared>,
    are_all_declared: bool,
    /// Said when there are more than were looked at.
    left_out: Option<String>,
    failures: Vec<SearchFailure>,
}

impl Found {
    /// Stores the looks, and then what follows from them, each for itself: what fails leaves what came before it. Gives
    /// what there is to warn of.
    fn store(self, writer: &mut StoreWriter) -> Result<Vec<Warning>, StoreError> {
        let (machine_id, looks) = (&*self.machine_id, &*self.looks);
        import_looks(writer, looks)?;
        let unproven = end_waits_for_reviews(writer, machine_id, &self.waiting, looks, self.clock.now())?;
        let declarations = Declarations {
            declared: &self.declared,
            is_truncated: !self.are_all_declared,
        };
        let uncertain = follow(writer, machine_id, looks, declarations, self.clock.now())?;
        let has_more_sessions = attach_sessions(writer, machine_id, &self.declared, self.clock.now())?;
        let mut warnings = self.of_branches(writer);
        let of_tasks = [
            self.has_more_waits.then(|| {
                let message = "Some identified waits exceeded the bounded transition read and remain waiting.";
                warning("work-thread-waits-truncated", message)
            }),
            (unproven > 0).then(|| {
                let message = format!(
                    "Stored observations cannot prove a new review decision for {unproven} identified waits; they remain waiting."
                );
                warning("pull-request-wait-unproven", message)
            }),
            (has_more_sessions || !self.are_all_declared).then(|| {
                let message = "Some declared session links could not be read or exceeded the read or attachment limits.";
                warning("declared-sessions-truncated", message)
            }),
            (uncertain > 0).then(|| {
                let message = "Session evidence does not establish a unique task identity; pull requests remain independently discovered.";
                warning("work-thread-identity-uncertain", message)
            }),
        ];
        let of_tasks: Vec<Warning> = of_tasks.into_iter().flatten().collect();
        let left_out = self
            .left_out
            .iter()
            .map(|message| warning("pull-requests-truncated", message));
        let of_searches = self.failures.iter().map(|failure| {
            let code = format!("pull-request-discovery-{}", failure.outcome.as_str());
            warning(&code, &*failure.message)
        });
        let of_searches: Vec<Warning> = left_out.chain(of_searches).collect();
        let sentences = of_searches.iter().chain(&of_tasks);
        let sentences: Vec<&str> = sentences.filter_map(|warning| warning.message.as_deref()).collect();
        record_run(writer, SOURCE.as_str(), &self.summary(sentences.join(" ")))?;
        warnings.extend(of_tasks);
        // There may be one for each login, and only so many are shown.
        warnings.extend(of_searches);
        Ok(warnings)
    }

    /// The branches of what was found may belong to other tasks now.
    fn of_branches(&self, writer: &mut StoreWriter) -> Vec<Warning> {
        let settings = Some(self.settings.clone());
        let done = match self.branches.reconcile(writer, settings, self.clock.now()) {
            Ok(done) => done,
            Err(error) => {
                let message = format!("Branch reconciliation failed: {error}");
                return vec![warning("work-branches-failed", message)];
            }
        };
        let left_out = done.desktop_titles_skipped;
        let warnings = [
            done.is_truncated.then(|| {
                let message = "Some branches exceeded the bounded branch reconciliation.";
                warning("work-branches-truncated", message)
            }),
            (left_out > 0).then(|| {
                let message =
                    format!("Branch reconciliation left out {left_out} Claude Desktop rows the title read refused.");
                warning("work-branches-desktop-titles-skipped", message)
            }),
        ];
        warnings.into_iter().flatten().collect()
    }

    /// How the run did. That nobody is asked about another host is no failure.
    fn summary(&self, message: String) -> WorkFactRun {
        let having = |is_so: fn(&PullRequestLook) -> bool| count(self.looks.iter().filter(|look| is_so(look)).count());
        let has_no_login = |failure: &SearchFailure| failure.outcome == SearchOutcome::Unauthenticated;
        WorkFactRun {
            machine_id: self.machine_id.clone(),
            ran_at: self.clock.now().into(),
            observed: having(|look| look.found.is_ok()),
            failed: having(|look| matches!(&look.found, Err(unseen) if *unseen != Unseen::Disabled))
                + count(self.failures.len()),
            is_disabled: false,
            message: (!message.is_empty()).then_some(message),
            outcome_code: self.failures.iter().any(has_no_login).then_some("unauthenticated"),
        }
    }
}

impl PullRequests {
    pub(super) fn new(host: Arc<Host>, looked_at: LookedAt) -> Self {
        Self { host, looked_at }
    }

    /// How the configuration has the pull requests read, if there is a `gh` to read them with.
    fn settings(&self) -> Result<GithubSettings, RunFailure> {
        if self.host.quota.environment.find(GH).is_none() {
            return Err(RunFailure::INPUT_GONE);
        }
        let config = self.host.files.read_effective();
        Ok(config?.github.unwrap_or_default())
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
        let settings = blocking(SOURCE, move || source.settings()).await??;
        let host = &self.host;
        let machine_id = host.machine.of_rows().id;
        if settings.enabled == Some(false) {
            return Err(self.is_switched_off(machine_id, &run).await?);
        }
        let known = {
            let (machine_id, clock) = (machine_id.clone(), host.clock);
            let read = move |writer: &mut StoreWriter| Known::read(writer, &machine_id, clock.now());
            host.write(read).await?
        };
        let environment = &host.quota.environment;
        let accounts = settings.accounts.as_deref().unwrap_or_default();
        let mut candidates = Candidates::new(accounts, known.links);
        let (mut has_more, mut failures) = (known.has_more, Vec::new());
        for (login, owners) in searching(accounts) {
            let found = search(login, &owners, environment, &run.cancellation).await;
            let found = found.ok_or(RunFailure::Stopped)?;
            for (link, role) in found.links {
                candidates.add(link, Some(role), login.map(str::to_owned));
            }
            has_more |= found.is_truncated;
            failures.extend(found.failure);
        }
        let links: Vec<PullRequestLink> = candidates.looked_at().map(|candidate| candidate.link.clone()).collect();
        let (looked_at, all) = (links.len(), candidates.all.len());
        let left_out = (all > looked_at || has_more).then(|| {
            format!("Observed {looked_at} of {all} candidate pull requests; additional search results may be omitted.")
        });
        let (waiting, has_more_waits) = {
            let machine_id = machine_id.clone();
            let read = move |writer: &mut StoreWriter| waiting_for_reviews(writer, &machine_id, &links);
            host.write(read).await?
        };
        tell(ProgressPhase::Reading, Some(count(looked_at)));
        let mut looks = Vec::with_capacity(looked_at);
        for (login, links) in candidates.by_login() {
            let of_login = look_at(&links, login, environment, &machine_id, &host.clock, &run.cancellation);
            looks.extend(of_login.await.ok_or(RunFailure::Stopped)?);
        }
        tell(ProgressPhase::Importing, Some(count(looks.len())));
        let found = Found {
            machine_id,
            clock: host.clock,
            branches: LocalBranches {
                home: host.home.clone(),
                machine: host.machine.clone(),
            },
            looks,
            waiting,
            has_more_waits,
            declared: known.declared,
            are_all_declared: known.are_all_declared,
            left_out,
            failures,
            settings,
        };
        let output_count = count(found.looks.len());
        let mut warnings = known.warnings;
        let import = move |writer: &mut StoreWriter| found.store(writer);
        warnings.extend(host.write_unless_stopped(&run, import).await?);
        run.go_on()?;
        if let Some(named) = known.named {
            self.looked_at.note(SOURCE, named);
        }
        Ok(RunReport {
            input_count: count(looked_at),
            output_count,
            warnings,
            ..RunReport::default()
        })
    }

    /// Notes for the page of Work that nobody looks any more.
    async fn is_switched_off(&self, machine_id: String, run: &Run) -> Result<RunFailure, RunFailure> {
        let ran = WorkFactRun {
            machine_id,
            ran_at: self.host.clock.now().into(),
            observed: 0,
            failed: 0,
            is_disabled: true,
            message: Some(SWITCHED_OFF.to_owned()),
            outcome_code: None,
        };
        let record = move |writer: &mut StoreWriter| record_run(writer, SOURCE.as_str(), &ran);
        self.host.write_unless_stopped(run, record).await?;
        Ok(RunFailure::Unavailable(ReasonCode::PolicyDisabled, SWITCHED_OFF))
    }
}

impl Source for PullRequests {
    fn id(&self) -> SourceId {
        SOURCE
    }

    /// It waits for GitHub most of the time.
    fn lane(&self) -> Lane {
        Lane::Heavy
    }

    fn detect(&self) -> Detection {
        match self.settings() {
            Ok(_) => Detection::of(true),
            Err(RunFailure::Misconfigured(_)) => Detection::with(Availability::Misconfigured),
            Err(_) => Detection {
                availability: Availability::NotDetected,
                reason: Reason {
                    code: ReasonCode::InputMissing,
                    message: Some(
                        "The GitHub CLI (gh) was not found on PATH, so pull requests cannot be observed.".to_owned(),
                    ),
                },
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

    use ai_usage_platform::event_log::{Cause, EventLog};
    use futures_util::poll;
    use rusqlite::Connection;
    use serde_json::{Value, json};

    use super::*;
    use crate::publication::Publisher;
    use crate::publication::demand::FirstPublication;
    use crate::sources::desktop_sessions::DesktopSessions;
    use crate::sources::fixture::{Fixture, run_of};

    const AUTHOR: &str = "--author=@me";
    const REVIEWER: &str = "user-review-requested:@me";

    struct Work {
        machine: Fixture,
        host: Arc<Host>,
        looked_at: LookedAt,
    }

    /// Rows of the store as texts.
    type Rows = Vec<Vec<String>>;

    fn rows(rows: &[&[&str]]) -> Rows {
        let row = |row: &&[&str]| row.iter().map(|text| (*text).to_owned()).collect();
        rows.iter().map(row).collect()
    }

    impl Work {
        async fn new() -> Self {
            let machine = Fixture::new().await;
            let host = machine.with_program("gh");
            let looked_at = LookedAt::default();
            Self {
                machine,
                host,
                looked_at,
            }
        }

        fn configure(&self, github: &Value) {
            let path = self.host.files.home_config();
            fs::write(&path, json!({ "github": github }).to_string()).unwrap();
            fs::set_permissions(path, Permissions::from_mode(0o600)).unwrap();
        }

        /// GitHub has these of one repository, open.
        fn has(&self, repository: &str, numbers: impl IntoIterator<Item = u64>) {
            let directory = self.machine.path("programs").join(repository);
            fs::create_dir_all(&directory).unwrap();
            for number in numbers {
                let view = json!({
                    "baseRefName": "main", "headRefName": format!("feat/{number}"), "isDraft": false, "state": "OPEN",
                    "title": format!("Number {number}"), "updatedAt": "2026-07-15T08:30:00Z",
                    "url": format!("https://github.com/{repository}/pull/{number}"),
                });
                fs::write(directory.join(number.to_string()), format!("{view}\n")).unwrap();
            }
        }

        /// A login finds these of one repository.
        fn finds(&self, login: &str, search: &str, repository: &str, numbers: impl IntoIterator<Item = u64>) {
            let found = numbers.into_iter().map(|number| {
                json!({
                    "isDraft": false, "number": number, "repository": { "nameWithOwner": repository }, "title": "One",
                    "updatedAt": "2026-07-15T08:30:00Z", "url": format!("https://github.com/{repository}/pull/{number}"),
                })
            });
            let found = Value::from_iter(found);
            let path = self.machine.path(format!("programs/token-of-{login}{search}"));
            fs::write(path, format!("{found}\n")).unwrap();
        }

        /// Claude Desktop lists these of one repository for a Session, and says of each one whether it is the Session's.
        fn lists(&self, session: &str, repository: &str, numbers: &[(u64, bool)]) {
            let registry = self.machine.path(".config/Claude/claude-code-sessions/account/home");
            fs::create_dir_all(&registry).unwrap();
            let name = session.get(..3).unwrap();
            let listed = numbers.iter().map(|(number, is_own)| {
                let url = format!("https://github.com/{repository}/pull/{number}");
                json!({
                    "host": "github.com", "own": is_own, "prNumber": number, "repo": repository, "state": "OPEN",
                    "url": url,
                })
            });
            let written = json!({
                "cliSessionId": session, "createdAt": 0, "cwd": "/work", "isArchived": false,
                "lastActivityAt": self.host.clock.now().as_millisecond() - 60_000,
                "prs": Value::from_iter(listed), "sessionId": format!("local_{name}"), "title": "",
            });
            fs::write(registry.join(format!("local_{name}.json")), written.to_string()).unwrap();
        }

        /// Whether the registry of Claude Desktop wakes the source when it is read.
        async fn is_woken(&self) -> bool {
            let (run, _progress) = run_of(SourceId::ClaudeDesktopSessions);
            let source = DesktopSessions::new(Arc::clone(&self.host), self.looked_at.clone());
            let report = Arc::new(source).run(run).await.unwrap();
            assert_eq!(report.warnings, []);
            report.wakes.contains(&SOURCE)
        }

        fn source(&self) -> Arc<PullRequests> {
            Arc::new(PullRequests::new(Arc::clone(&self.host), self.looked_at.clone()))
        }

        async fn run(&self) -> RunResult {
            let (run, _progress) = run_of(SOURCE);
            self.source().run(run).await
        }

        fn store(&self) -> Connection {
            Connection::open(self.machine.path("store/usage.sqlite")).unwrap()
        }

        fn rows(&self, query: &str) -> Rows {
            let store = self.store();
            let mut statement = store.prepare(query).unwrap();
            let columns = statement.column_count();
            let row = |row: &rusqlite::Row<'_>| (0..columns).map(|column| row.get(column)).collect();
            statement.query_map([], row).unwrap().map(Result::unwrap).collect()
        }

        /// What was seen of each one, in the order of the looks.
        fn looks(&self) -> Rows {
            self.rows(
                "SELECT repository || '#' || number, ifnull(account_label, 'active'), ifnull(discovery_role, 'none'), outcome
                 FROM pull_request_observations ORDER BY id",
            )
        }

        /// Each login that looked, and what it looked at.
        fn asked_about(&self) -> Vec<String> {
            let asked = fs::read_to_string(self.machine.path("programs/asked")).unwrap();
            let looks = asked.lines().filter_map(|line| line.split_once(" pr "));
            let look = |(token, number): (&str, &str)| format!("{} {number}", token.strip_prefix("token-of-").unwrap());
            looks.map(look).collect()
        }

        /// What the last run said of itself.
        fn said(&self) -> Rows {
            self.rows(
                "SELECT concat(observed, ' ', failed, ' ', disabled), ifnull(message, ''), ifnull(outcome_code, '')
                 FROM work_fact_run_state WHERE source_id = 'github.pull-requests'",
            )
        }
    }

    fn warned(report: &RunReport) -> Vec<(&str, &str)> {
        let warned = report.warnings.iter();
        let warned = warned.map(|warning| (&*warning.code, warning.message.as_deref().unwrap_or_default()));
        warned.collect()
    }

    fn account(login: &str, owner: &str) -> GithubAccount {
        GithubAccount {
            gh_user: login.to_owned(),
            owner: owner.to_owned(),
        }
    }

    #[test]
    fn an_owner_belongs_to_the_first_login_that_has_it() {
        let accounts = [
            account("gardener", "Example"),
            account("farmer", "other"),
            account("farmer", "example"),
            account("gardener", "third"),
        ];
        let owners = |owners: &[&str]| owners.iter().map(|owner| (*owner).to_owned()).collect();
        let expected = [
            (Some("gardener"), owners(&["Example", "third"])),
            (Some("farmer"), owners(&["other"])),
        ];
        assert_eq!(searching(&accounts), expected);
        assert_eq!(searching(&[]), [(None, Vec::new())]);
    }

    #[test]
    fn a_pull_request_that_is_known_keeps_its_place_and_its_login() {
        let accounts = [account("gardener", "example"), account("farmer", "EXAMPLE")];
        let link = |host, repository| PullRequestLink::new(host, repository, 1).unwrap();
        let here = link(GITHUB, "Example/garden");
        let elsewhere = link("git.example.com", "example/garden");
        let mut candidates = Candidates::new(&accounts, [here.clone(), elsewhere.clone()]);
        let again = link(GITHUB, "example/Garden");
        for (role, known) in [
            (Role::Reviewer, Role::Reviewer),
            (Role::TeamReviewer, Role::TeamReviewer),
            (Role::Author, Role::Author),
            (Role::Reviewer, Role::Author),
        ] {
            candidates.add(again.clone(), Some(role), Some("farmer".to_owned()));
            let expected = [
                (Some("gardener"), vec![(here.clone(), Some(known))]),
                (None, vec![(elsewhere.clone(), None)]),
            ];
            assert_eq!(candidates.by_login(), expected);
        }
    }

    impl Work {
        /// The same machine at another time.
        fn goes_on_at(&mut self, now: &str) {
            self.machine.host = Arc::clone(&self.host);
            self.host = self.machine.at(now);
        }

        /// The report in use has these Sessions of Claude Code, which recorded these pull requests of `example/garden`.
        async fn reports(&self, sessions: &[(&str, &[u64])]) {
            let Host {
                clock,
                files,
                home,
                machine,
                store,
                ..
            } = &*self.host;
            let publisher = Publisher::new(
                *clock,
                files.clone(),
                home.clone(),
                EventLog::none(),
                machine.clone(),
                store.clone(),
            );
            let (own, own_clock) = (machine.clone(), *clock);
            store.write(move |writer| own.record(writer, &own_clock)).await.unwrap();
            assert!(matches!(
                publisher.publish_first().await,
                FirstPublication::Published(_)
            ));
            let store = self.store();
            let mut columns = store
                .prepare(
                    "SELECT name, type FROM pragma_table_info('served_report_rows') WHERE \"notnull\" AND dflt_value IS NULL",
                )
                .unwrap();
            let columns: Vec<(String, String)> = columns
                .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
                .unwrap()
                .map(Result::unwrap)
                .collect();
            for (ordinal, (session, numbers)) in sessions.iter().enumerate() {
                let recorded = numbers.iter().map(|number| {
                    let url = format!("https://github.com/example/garden/pull/{number}");
                    json!({ "number": null, "observedAt": null, "provenance": "session-pr-link", "repository": null, "url": url })
                });
                let row = json!({ "source": {
                    "harnessKey": "claude", "sourceSessionId": session,
                    "vcs": { "branches": [], "headCommit": null, "partial": false,
                             "pullRequests": Value::from_iter(recorded), "repository": null },
                } });
                let machine_id = self.host.machine.of_rows().id;
                let values = columns.iter().map(|(name, kind)| match name.as_str() {
                    "revision" => "(SELECT revision FROM served_report_current)".to_owned(),
                    "ordinal" => ordinal.to_string(),
                    "row_id" => format!("'{ordinal}'"),
                    "source_row_json" => format!("'{row}'"),
                    "source_authority" => "'local-observed'".to_owned(),
                    "machine_id" => format!("'{machine_id}'"),
                    "sort_date" => (self.host.clock.now().as_millisecond() - 60_000).to_string(),
                    _ if kind == "TEXT" => "''".to_owned(),
                    _ => "0".to_owned(),
                });
                let values: Vec<String> = values.collect();
                let names: Vec<&str> = columns.iter().map(|(name, _)| name.as_str()).collect();
                store
                    .execute_batch(&format!(
                        "PRAGMA foreign_keys = OFF;
                         INSERT INTO served_report_rows ({}) VALUES ({});
                         UPDATE served_report_revisions SET row_count = row_count + 1
                         WHERE revision = (SELECT revision FROM served_report_current)",
                        names.join(", "),
                        values.join(", ")
                    ))
                    .unwrap();
            }
        }

        /// The task of a pull request of `example/garden` waits for its review since then.
        fn waits(&self, number: u64, since: &str) {
            let wait = json!({
                "kind": "pull-request-review", "linkKey": format!("github.com/example/garden#{number}"), "since": since,
            });
            let change =
                "UPDATE work_threads SET follow_state = 'waiting', waiting_for = 'A review', waiting_on_json = ?1
                 WHERE thread_id = (SELECT thread_id FROM work_thread_links WHERE link_key = ?2)";
            let key = format!("github.com/example/garden#{number}");
            assert_eq!(self.store().execute(change, [&wait.to_string(), &key]), Ok(1));
        }

        /// GitHub says this of a pull request of `example/garden` too.
        fn says(&self, number: u64, more: &Value) {
            let path = self.machine.path("programs/example/garden").join(number.to_string());
            let mut view: Value = serde_json::from_str(&fs::read_to_string(&path).unwrap()).unwrap();
            view.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
            fs::write(path, format!("{view}\n")).unwrap();
        }
    }

    #[tokio::test]
    async fn those_of_the_report_come_after_those_of_claude_desktop_and_go_to_the_tasks_of_their_sessions() {
        let work = Work::new().await;
        work.has("example/garden", 4..=7);
        work.finds("active", AUTHOR, "example/garden", [4, 5]);
        // Nobody else knows of the first one.
        work.reports(&[("two", &[7, 5])]).await;
        work.lists("one", "example/garden", &[(6, false)]);
        work.is_woken().await;
        let report = work.run().await.unwrap();
        assert_eq!(report.warnings, []);
        let expected = [6, 7, 5, 4].map(|number| format!("active example/garden/{number}"));
        assert_eq!(work.asked_about(), expected);
        let linked = "SELECT session.link_key, pull_request.link_key FROM work_thread_links session
             JOIN work_thread_links pull_request ON pull_request.thread_id = session.thread_id
             WHERE session.kind = 'session' AND pull_request.kind = 'pull-request'";
        let session = format!("session:{}/claude/two", work.host.machine.of_rows().id);
        assert_eq!(work.rows(linked), rows(&[&[&session, "github.com/example/garden#5"]]));
    }

    #[tokio::test]
    async fn a_session_of_the_report_without_a_name_is_told() {
        let work = Work::new().await;
        work.has("example/garden", [5]);
        work.reports(&[("two words", &[5])]).await;
        let report = work.run().await.unwrap();
        let codes: Vec<&str> = report.warnings.iter().map(|warning| &*warning.code).collect();
        assert_eq!(codes, ["declared-sessions-truncated", "pull-requests-truncated"]);
    }

    #[tokio::test]
    async fn what_was_seen_merged_is_not_looked_at_again() {
        let work = Work::new().await;
        work.has("example/garden", [1]);
        work.lists("one", "example/garden", &[(1, false)]);
        work.is_woken().await;
        work.run().await.unwrap();
        let change = "UPDATE pull_request_observations SET state = 'MERGED', merged_at = '2026-07-15T08:00:00.000Z',
             history = '{\"complete\":true,\"items\":[]}'";
        assert_eq!(work.store().execute(change, []), Ok(1));
        let report = work.run().await.unwrap();
        assert_eq!((report.input_count, work.asked_about().len()), (0, 1));
    }

    #[tokio::test]
    async fn one_of_a_task_is_looked_at_although_another_machine_saw_it_merged() {
        let work = Work::new().await;
        work.has("example/garden", [1]);
        work.finds("active", AUTHOR, "example/garden", [1]);
        work.run().await.unwrap();
        work.finds("active", AUTHOR, "example/garden", []);
        let change = "UPDATE pull_request_observations SET state = 'MERGED', merged_at = '2026-07-15T08:00:00.000Z',
             history = '{\"complete\":true,\"items\":[]}', machine_id = 'laptop'";
        assert_eq!(work.store().execute(change, []), Ok(1));
        assert_eq!(work.run().await.unwrap().input_count, 1);
    }

    #[tokio::test]
    async fn those_of_the_tasks_come_in_the_order_of_their_latest_links() {
        let work = Work::new().await;
        work.has("example/garden", 1..=2);
        work.finds("active", AUTHOR, "example/garden", 1..=2);
        work.run().await.unwrap();
        work.finds("active", AUTHOR, "example/garden", []);
        // The task of the second one gets the first one too, after its own.
        work.store()
            .execute_batch(
                "UPDATE work_thread_links SET created_at = '2026-07-15T0' || substr(link_key, -1) || ':00:00.000Z'
                 WHERE kind = 'pull-request';
                 INSERT INTO work_thread_links
                 SELECT '00000000-0000-4000-8000-000000000003', other.thread_id, link.kind, link.link_key, 'user',
                   '2026-07-15T03:00:00.000Z', NULL
                 FROM work_thread_links link JOIN work_thread_links other ON other.link_key LIKE '%#2'
                 WHERE link.link_key LIKE '%#1'",
            )
            .unwrap();
        work.run().await.unwrap();
        let asked = work.asked_about();
        assert_eq!(asked[2..], ["active example/garden/1", "active example/garden/2"]);
    }

    #[tokio::test]
    async fn more_tasks_than_one_run_looks_at_are_told() {
        let work = Work::new().await;
        for numbers in [1..=40, 41..=41] {
            work.has("example/garden", numbers.clone());
            work.finds("active", AUTHOR, "example/garden", numbers);
            work.store()
                .execute_batch("UPDATE work_threads SET follow_state = 'done', done_at = '2026-07-15'")
                .unwrap();
            work.run().await.unwrap();
        }
        work.store()
            .execute_batch("UPDATE work_threads SET follow_state = 'following', done_at = NULL")
            .unwrap();
        work.finds("active", AUTHOR, "example/garden", []);
        let report = work.run().await.unwrap();
        let message = "Observed 40 of 40 candidate pull requests; additional search results may be omitted.";
        assert_eq!(warned(&report), [("pull-requests-truncated", message)]);
    }

    #[tokio::test]
    async fn a_task_goes_on_when_its_review_came() {
        let mut work = Work::new().await;
        work.has("example/garden", 1..=3);
        work.says(3, &json!({ "reviewDecision": "REVIEW_REQUIRED" }));
        work.finds("active", AUTHOR, "example/garden", 1..=3);
        work.run().await.unwrap();
        for number in 1..=2 {
            work.waits(number, "2026-07-15T10:01:00.000Z");
        }
        // The look at this one says that nobody had reviewed it.
        work.waits(3, "2026-07-15T09:59:00.000Z");
        work.says(
            1,
            &json!({ "state": "MERGED", "mergedAt": "2026-07-15T10:02:00Z", "closedAt": "2026-07-15T10:02:00Z" }),
        );
        for number in 2..=3 {
            let approved = json!({ "reviewDecision": "APPROVED", "updatedAt": "2026-07-15T10:02:00Z" });
            work.says(number, &approved);
        }
        work.goes_on_at("2026-07-15T10:05:00Z");
        let report = work.run().await.unwrap();
        let state = "SELECT link_key, follow_state FROM work_threads JOIN work_thread_links USING (thread_id)
             WHERE kind = 'pull-request' ORDER BY link_key";
        let expected: [&[&str]; 3] = [
            &["github.com/example/garden#1", "following"],
            &["github.com/example/garden#2", "waiting"],
            &["github.com/example/garden#3", "following"],
        ];
        assert_eq!(work.rows(state), rows(&expected));
        let unproven =
            "Stored observations cannot prove a new review decision for 1 identified waits; they remain waiting.";
        assert_eq!(warned(&report), [("pull-request-wait-unproven", unproven)]);
    }

    #[tokio::test]
    async fn a_session_that_nobody_can_name_makes_the_others_uncertain() {
        let work = Work::new().await;
        work.has("example/garden", [2, 5, 9]);
        work.finds("active", AUTHOR, "example/garden", [2]);
        work.run().await.unwrap();
        // The task has the Session and no pull request.
        let session = format!("session:{}/claude/two", work.host.machine.of_rows().id);
        let change = "UPDATE work_thread_links SET kind = 'session', link_key = ?1 WHERE kind = 'pull-request'";
        assert_eq!(work.store().execute(change, [&session]), Ok(1));
        work.finds("active", AUTHOR, "example/garden", []);
        work.reports(&[("two", &[5])]).await;
        work.lists("one two", "example/garden", &[(9, true)]);
        work.is_woken().await;
        let report = work.run().await.unwrap();
        let codes: Vec<&str> = report.warnings.iter().map(|warning| &*warning.code).collect();
        assert_eq!(codes, ["declared-sessions-truncated", "work-thread-identity-uncertain"]);
        assert_eq!(
            work.rows("SELECT link_key FROM work_thread_links WHERE kind = 'pull-request'"),
            Rows::new()
        );
    }

    #[tokio::test]
    async fn a_session_for_which_its_task_has_no_place_is_told() {
        let work = Work::new().await;
        work.has("example/garden", [5]);
        work.finds("active", AUTHOR, "example/garden", [5]);
        work.run().await.unwrap();
        let fill = "INSERT INTO work_thread_links (link_id, thread_id, kind, link_key, provenance, created_at)
             WITH RECURSIVE more(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM more WHERE n < 63)
             SELECT printf('00000000-0000-4000-8000-%012d', n), thread_id, 'session', 'session:desk/claude/' || n, 'user',
               '2026-07-15T09:00:00.000Z' FROM work_threads, more";
        work.store().execute_batch(fill).unwrap();
        work.lists("one", "example/garden", &[(5, true)]);
        work.is_woken().await;
        let report = work.run().await.unwrap();
        let codes: Vec<&str> = report.warnings.iter().map(|warning| &*warning.code).collect();
        assert_eq!(codes, ["declared-sessions-truncated"]);
    }

    #[tokio::test]
    async fn the_configured_branches_get_no_task_and_a_full_task_is_told() {
        let mut work = Work::new().await;
        work.has("example/garden", [5]);
        work.finds("active", AUTHOR, "example/garden", [5]);
        work.reports(&[]).await;
        work.run().await.unwrap();
        // GitHub did not say before whether it comes from a fork.
        work.says(5, &json!({ "isCrossRepository": false }));
        work.configure(&json!({ "sharedBranches": ["feat/5"] }));
        work.goes_on_at("2026-07-15T10:05:00Z");
        let branches = "SELECT link_key FROM work_thread_links WHERE kind = 'branch'";
        assert_eq!(work.run().await.unwrap().warnings, []);
        assert_eq!(work.rows(branches), Rows::new());
        work.configure(&json!({}));
        let fill = "INSERT INTO work_thread_links (link_id, thread_id, kind, link_key, provenance, created_at)
             WITH RECURSIVE more(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM more WHERE n < 63)
             SELECT printf('00000000-0000-4000-8000-%012d', n), thread_id, 'session', 'session:desk/claude/' || n, 'user',
               '2026-07-15T09:00:00.000Z' FROM work_threads, more";
        work.store().execute_batch(fill).unwrap();
        let report = work.run().await.unwrap();
        let message = "Some branches exceeded the bounded branch reconciliation.";
        assert_eq!(warned(&report), [("work-branches-truncated", message)]);
        work.store()
            .execute_batch("DELETE FROM work_thread_links WHERE kind = 'session'")
            .unwrap();
        work.run().await.unwrap();
        assert_eq!(
            work.rows(branches),
            rows(&[&["branch:github.com/example/garden@feat/5"]])
        );
    }

    #[tokio::test]
    async fn only_the_pull_requests_of_open_tasks_are_looked_at() {
        let work = Work::new().await;
        work.has("example/garden", [1, 2]);
        work.finds("active", AUTHOR, "example/garden", [1, 2]);
        work.run().await.unwrap();
        work.finds("active", AUTHOR, "example/garden", []);
        let of = |number| {
            format!("(SELECT thread_id FROM work_thread_links WHERE link_key = 'github.com/example/garden#{number}')")
        };
        let end = "UPDATE work_threads SET follow_state = 'done', done_at = '2026-07-15' WHERE thread_id =";
        work.store().execute_batch(&format!("{end} {}", of(1))).unwrap();
        assert_eq!(work.run().await.unwrap().input_count, 1);
        // The state of a combination is that of the task that is kept.
        let combine = format!(
            "INSERT INTO work_thread_combinations
               (member_thread_id, kept_thread_id, ticket_key, combine_command_id, combined_at)
             VALUES ({}, {}, 'jira:default/KEY-1', '00000000-0000-4000-8000-000000000001', '2026-07-15T10:00:00.000Z')",
            of(2),
            of(1)
        );
        work.store().execute_batch(&combine).unwrap();
        assert_eq!(work.run().await.unwrap().input_count, 0);
        work.store()
            .execute_batch("DELETE FROM work_thread_combinations")
            .unwrap();
        // One that is merged is looked at while a task waits for what came since.
        let merge = "UPDATE pull_request_observations SET state = 'MERGED', merged_at = '2026-07-15T09:30:00.000Z',
             history = '{\"complete\":true,\"items\":[]}'";
        work.store().execute_batch(merge).unwrap();
        assert_eq!(work.run().await.unwrap().input_count, 0);
        work.waits(2, "2026-07-15T09:40:00.000Z");
        assert_eq!(work.run().await.unwrap().input_count, 0);
        work.waits(2, "2026-07-15T09:20:00.000Z");
        assert_eq!(work.run().await.unwrap().input_count, 1);
    }

    #[tokio::test]
    async fn those_of_tasks_come_before_those_of_claude_desktop() {
        let work = Work::new().await;
        work.has("example/garden", 1..=3);
        work.finds("active", AUTHOR, "example/garden", [2]);
        work.run().await.unwrap();
        work.lists("one", "example/garden", &[(3, false)]);
        work.is_woken().await;
        work.finds("active", AUTHOR, "example/garden", [1, 2]);
        work.run().await.unwrap();
        let expected = [2, 2, 3, 1].map(|number| format!("active example/garden/{number}"));
        assert_eq!(work.asked_about(), expected);
    }

    #[tokio::test]
    async fn each_pull_request_is_looked_at_once_with_the_login_of_its_owner() {
        let work = Work::new().await;
        work.configure(&json!({ "accounts": [
            { "ghUser": "gardener", "host": "github.com", "owner": "Example" },
            { "ghUser": "farmer", "host": "github.com", "owner": "other" },
            { "ghUser": "farmer", "host": "github.com", "owner": "example" },
        ] }));
        work.lists("one", "example/garden", &[(1, true), (2, false)]);
        assert!(work.is_woken().await);
        work.has("example/garden", 1..=4);
        work.has("Example/Garden", [4]);
        // The number alone says nothing.
        work.has("other/field", [1]);
        work.finds("gardener", AUTHOR, "example/garden", [3, 2]);
        // Its author comes before whoever is asked for a review.
        work.finds("gardener", REVIEWER, "Example/Garden", [1, 2, 4]);
        work.finds("farmer", REVIEWER, "other/field", [1]);
        let (run, mut progress) = run_of(SOURCE);
        let report = work.source().run(run).await.unwrap();
        let expected = RunReport {
            input_count: 5,
            output_count: 5,
            ..RunReport::default()
        };
        assert_eq!(report, expected);
        let expected: [&[&str]; 5] = [
            &["example/garden#1", "gardener", "review-requested", "observed"],
            &["example/garden#2", "gardener", "author", "observed"],
            &["example/garden#3", "gardener", "author", "observed"],
            &["Example/Garden#4", "gardener", "review-requested", "observed"],
            &["other/field#1", "farmer", "review-requested", "observed"],
        ];
        assert_eq!(work.looks(), rows(&expected));
        assert_eq!(work.said(), rows(&[&["5 0 0", "", ""]]));
        let expected = [
            "gardener example/garden/1",
            "gardener example/garden/2",
            "gardener example/garden/3",
            "gardener Example/Garden/4",
            "farmer other/field/1",
        ];
        assert_eq!(work.asked_about(), expected);
        // The Session of the first one belongs to its task.
        let linked = "SELECT session.link_key, pull_request.link_key FROM work_thread_links session
             JOIN work_thread_links pull_request ON pull_request.thread_id = session.thread_id
             WHERE session.kind = 'session' AND pull_request.kind = 'pull-request'";
        let session = format!("session:{}/claude/one", work.host.machine.of_rows().id);
        assert_eq!(work.rows(linked), rows(&[&[&session, "github.com/example/garden#1"]]));
        let mut told = Vec::new();
        while let Ok((_, progress)) = progress.try_recv() {
            told.push((progress.phase, progress.completed, progress.total));
        }
        let expected = [
            (ProgressPhase::Discovering, None, None),
            (ProgressPhase::Reading, Some(0), Some(5)),
            (ProgressPhase::Importing, Some(0), Some(5)),
        ];
        assert_eq!(told, expected);
    }

    #[tokio::test]
    async fn the_active_login_is_asked_when_the_configuration_names_none() {
        let work = Work::new().await;
        work.has("example/garden", [1]);
        work.finds("active", AUTHOR, "example/garden", [1]);
        work.run().await.unwrap();
        assert_eq!(
            work.looks(),
            rows(&[&["example/garden#1", "active", "author", "observed"]])
        );
    }

    #[tokio::test]
    async fn those_that_a_run_leaves_out_are_told() {
        let work = Work::new().await;
        work.lists("one", "example/garden", &[(50, false)]);
        work.is_woken().await;
        work.has("example/garden", 1..=50);
        work.finds("active", AUTHOR, "example/garden", 1..=40);
        let report = work.run().await.unwrap();
        assert_eq!((report.input_count, report.output_count), (40, 40));
        let message = "Observed 40 of 41 candidate pull requests; additional search results may be omitted.";
        assert_eq!(warned(&report), [("pull-requests-truncated", message)]);
        let looks = work.looks();
        let ends = [looks.first(), looks.last()].map(|look| look.unwrap()[0].as_str());
        assert_eq!(ends, ["example/garden#50", "example/garden#39"]);
        assert_eq!(work.said(), rows(&[&["40 0 0", message, ""]]));
    }

    #[tokio::test]
    async fn those_of_claude_desktop_that_a_run_leaves_out_are_told_as_well() {
        let work = Work::new().await;
        // Only so many of one Session are kept.
        for (session, numbers) in [("one", 1..=16), ("two", 17..=32), ("three", 33..=41)] {
            let numbers: Vec<_> = numbers.map(|number| (number, false)).collect();
            work.lists(session, "example/garden", &numbers);
        }
        work.is_woken().await;
        let report = work.run().await.unwrap();
        assert_eq!((report.input_count, report.output_count), (40, 40));
        let message = "Observed 40 of 41 candidate pull requests; additional search results may be omitted.";
        assert_eq!(warned(&report), [("pull-requests-truncated", message)]);
        assert_eq!(work.looks().len(), 40);
    }

    #[tokio::test]
    async fn a_login_that_finds_nothing_out_is_told_with_what_the_others_found() {
        let work = Work::new().await;
        work.configure(&json!({ "accounts": [
            { "ghUser": "gardener", "host": "github.com", "owner": "example" },
            { "ghUser": "farmer", "host": "github.com", "owner": "other" },
        ] }));
        work.has("other/field", [5]);
        work.finds("farmer", AUTHOR, "other/field", [5]);
        fs::write(work.machine.path("programs/token-of-gardener--author=@me"), "none\n").unwrap();
        let report = work.run().await.unwrap();
        let message = "gh returned an unexpected pull request search shape";
        assert_eq!(warned(&report), [("pull-request-discovery-invalid", message)]);
        assert_eq!(
            work.looks(),
            rows(&[&["other/field#5", "farmer", "author", "observed"]])
        );
        assert_eq!(work.said(), rows(&[&["1 1 0", message, ""]]));
        fs::write(work.machine.path("programs/signed-out"), "").unwrap();
        let report = work.run().await.unwrap();
        let message = "gh has no stored account token";
        assert_eq!(
            warned(&report),
            [("pull-request-discovery-unauthenticated", message); 2]
        );
        let both = format!("{message} {message}");
        // The one that is known by now could not be looked at.
        assert_eq!(work.said(), rows(&[&["0 3 0", &both, "unauthenticated"]]));
    }

    #[tokio::test]
    async fn what_a_task_cannot_be_told_of_is_warned_of_before_the_searches() {
        let work = Work::new().await;
        // Nobody can name this Session.
        work.lists("one two", "example/garden", &[(1, true)]);
        work.is_woken().await;
        work.has("example/garden", [1]);
        work.finds("active", AUTHOR, "example/garden", [1]);
        fs::write(
            work.machine.path("programs/token-of-active--review-requested=@me"),
            "none\n",
        )
        .unwrap();
        let report = work.run().await.unwrap();
        let undeclared = "Some declared session links could not be read or exceeded the read or attachment limits.";
        let unfound = "gh returned an unexpected pull request search shape";
        let expected = [
            ("declared-sessions-truncated", undeclared),
            ("pull-request-discovery-invalid", unfound),
        ];
        assert_eq!(warned(&report), expected);
        let message = format!("{unfound} {undeclared}");
        assert_eq!(work.said(), rows(&[&["1 1 0", &message, ""]]));
    }

    #[tokio::test]
    async fn branches_that_cannot_be_looked_at_are_told_before_the_tasks() {
        let work = Work::new().await;
        let Host {
            clock,
            files,
            home,
            machine,
            store,
            ..
        } = &*work.host;
        let publisher = Publisher::new(
            *clock,
            files.clone(),
            home.clone(),
            EventLog::none(),
            machine.clone(),
            store.clone(),
        );
        let (own, own_clock) = (machine.clone(), *clock);
        store.write(move |writer| own.record(writer, &own_clock)).await.unwrap();
        // There are none to look at without a report.
        let published = publisher.publish_first().await;
        assert!(matches!(published, FirstPublication::Published(_)));
        work.lists("one two", "example/garden", &[(1, true)]);
        work.is_woken().await;
        work.has("example/garden", [1]);
        work.store()
            .execute_batch("ALTER TABLE work_session_branch_builds RENAME TO away")
            .unwrap();
        let report = work.run().await.unwrap();
        let [(branches, failure), (tasks, undeclared)] = warned(&report)[..] else {
            unreachable!("{report:?}");
        };
        assert_eq!(
            [branches, tasks],
            ["work-branches-failed", "declared-sessions-truncated"]
        );
        assert!(failure.starts_with("Branch reconciliation failed: "), "{failure}");
        // The run that is noted is the one of the pull requests.
        assert_eq!(work.said(), rows(&[&["1 0 0", undeclared, ""]]));
    }

    #[tokio::test]
    async fn that_nobody_is_asked_about_another_host_is_no_failure() {
        let work = Work::new().await;
        work.lists("one", "example/garden", &[(1, false)]);
        work.is_woken().await;
        let change = "UPDATE claude_desktop_sessions SET declared_pull_requests_json =
             replace(declared_pull_requests_json, 'github.com', 'git.example.com')";
        assert_eq!(work.store().execute(change, []), Ok(1));
        let report = work.run().await.unwrap();
        assert_eq!((report.input_count, report.warnings), (1, Vec::new()));
        assert_eq!(
            work.looks(),
            rows(&[&["example/garden#1", "active", "none", "disabled"]])
        );
        assert_eq!(work.said(), rows(&[&["0 0 0", "", ""]]));
    }

    /// One is of a host with a port, as a GitHub of somebody's own may have, and is told as not supported. Another one is of
    /// a repository without an owner, and there is no look at it. No task can be linked to either, so nobody links the
    /// Sessions that made them, and this is told. They keep nobody from the others.
    #[tokio::test]
    async fn one_that_no_task_can_have_is_no_failure() {
        let work = Work::new().await;
        work.lists("one", "example/garden", &[(1, true)]);
        work.lists("two", "example/garden", &[(2, true)]);
        work.lists("three", "garden", &[(3, true)]);
        work.is_woken().await;
        let change = "UPDATE claude_desktop_sessions SET declared_pull_requests_json =
             replace(declared_pull_requests_json, 'github.com', 'git.example:8443') WHERE cli_session_id = 'one'";
        assert_eq!(work.store().execute(change, []), Ok(1));
        work.has("example/garden", [2]);
        let report = work.run().await.unwrap();
        // The one without an owner has no look.
        assert_eq!((report.input_count, report.output_count), (3, 2));
        let [(code, message)] = warned(&report)[..] else {
            unreachable!("{report:?}");
        };
        assert_eq!(code, "declared-sessions-truncated");
        let mut looks = work.looks();
        looks.sort();
        let expected = rows(&[
            &["example/garden#1", "active", "none", "disabled"],
            &["example/garden#2", "active", "none", "observed"],
        ]);
        assert_eq!(looks, expected);
        assert_eq!(work.said(), rows(&[&["1 0 0", message, ""]]));
    }

    #[tokio::test]
    async fn nobody_is_asked_when_the_configuration_says_so() {
        let work = Work::new().await;
        work.configure(&json!({ "enabled": false }));
        assert!(work.source().detect().is_detected());
        assert_eq!(
            work.run().await,
            Err(RunFailure::Unavailable(ReasonCode::PolicyDisabled, SWITCHED_OFF))
        );
        assert_eq!(work.said(), rows(&[&["0 0 1", SWITCHED_OFF, ""]]));
        assert!(!work.machine.path("programs/asked").exists());
    }

    #[tokio::test]
    async fn a_run_that_is_stopped_says_nothing_of_the_source_that_is_switched_off() {
        let work = Work::new().await;
        work.configure(&json!({ "enabled": false }));
        let (run, _progress) = run_of(SOURCE);
        run.cancellation.cancel();
        assert_eq!(work.source().run(run).await, Err(RunFailure::Stopped));
        assert_eq!(work.said(), Rows::new());
    }

    #[tokio::test]
    async fn a_configuration_that_cannot_be_read_is_told() {
        let work = Work::new().await;
        work.configure(&json!({ "enabled": "yes" }));
        assert_eq!(work.source().detect().availability, Availability::Misconfigured);
        let refused = Cause::new("LocalHistoryError").with_operation("readAiUsageConfig");
        assert_eq!(work.run().await, Err(RunFailure::Misconfigured(refused)));
        // The system says why it does not open the file.
        fs::set_permissions(work.host.files.home_config(), Permissions::from_mode(0o000)).unwrap();
        let refused = refused.with_operation("readText").with_code("EACCES");
        assert_eq!(work.run().await, Err(RunFailure::Misconfigured(refused)));
        assert_eq!(work.said(), Rows::new());
    }

    #[tokio::test]
    async fn a_machine_without_gh_is_told_so() {
        let work = Work::new().await;
        assert!(work.source().detect().is_detected());
        // Without it nobody asks what the configuration says.
        work.configure(&json!({ "enabled": "yes" }));
        fs::remove_file(work.machine.path("programs/gh")).unwrap();
        let found = work.source().detect();
        assert_eq!(found.availability, Availability::NotDetected);
        let message = "The GitHub CLI (gh) was not found on PATH, so pull requests cannot be observed.";
        assert_eq!(found.reason.message.as_deref(), Some(message));
        assert_eq!(work.run().await, Err(RunFailure::INPUT_GONE));
        assert_eq!(work.said(), Rows::new());
    }

    #[tokio::test]
    async fn what_claude_desktop_names_anew_wakes_the_source() {
        let work = Work::new().await;
        work.lists("one", "example/garden", &[(1, false)]);
        // Nobody looked at any before the first run.
        assert!(work.is_woken().await);
        work.run().await.unwrap();
        work.lists("two", "example/garden", &[(1, false)]);
        assert!(!work.is_woken().await);
        // That it is the own one of a Session is something new.
        work.lists("two", "example/garden", &[(1, true)]);
        assert!(work.is_woken().await);
        work.run().await.unwrap();
        work.lists("one", "example/garden", &[(2, false)]);
        assert!(work.is_woken().await);
        // A run that fails may have looked at none.
        work.store()
            .execute_batch("ALTER TABLE work_fact_run_state RENAME TO away")
            .unwrap();
        assert!(matches!(work.run().await, Err(RunFailure::Failed(_))));
        work.lists("two", "example/garden", &[(2, false)]);
        assert!(work.is_woken().await);
    }

    #[tokio::test]
    async fn what_cannot_be_read_of_claude_desktop_does_not_hold_the_others_up() {
        let work = Work::new().await;
        work.has("example/garden", [1]);
        work.finds("active", AUTHOR, "example/garden", [1]);
        work.store()
            .execute_batch("ALTER TABLE claude_desktop_sessions RENAME TO away")
            .unwrap();
        let report = work.run().await.unwrap();
        let codes: Vec<&str> = report.warnings.iter().map(|warning| &*warning.code).collect();
        // The branches look at its titles too.
        assert_eq!(codes[0], "desktop-sessions-unread");
        assert_eq!(
            work.looks(),
            rows(&[&["example/garden#1", "active", "author", "observed"]])
        );
        // It says nothing of what another source reads.
        assert_eq!(work.said(), rows(&[&["1 0 0", "", ""]]));
    }

    #[tokio::test]
    async fn a_run_that_is_stopped_while_the_import_waits_stores_no_look() {
        let work = Work::new().await;
        work.has("example/garden", [1]);
        work.finds("active", AUTHOR, "example/garden", [1]);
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
        assert_eq!((work.looks(), work.said()), (Rows::new(), Rows::new()));
    }
}
