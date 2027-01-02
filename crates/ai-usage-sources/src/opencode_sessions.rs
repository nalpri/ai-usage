//! The Sessions that OpenCode left on this machine. The Rust counterpart of
//! `packages/local-collectors/src/collectors/opencode.ts` and of what it reads with.
//!
//! OpenCode keeps all its Sessions in one database, and those of its stable release may be in a second one. Every
//! collection gives every Session. What was read of a database is kept in a cache, and one that did not change since is not
//! opened, unless it was read within a minute of its last writing: a commit may be missing then, so it is read again.
//!
//! One that cannot be read is told, unless it is as it was when it was read: what is kept of it counts then. The Sessions
//! that no other database has keep the rows they have. Another one that has them decides alone, and can retire them.
//!
//! What the databases say of Skills comes with the Sessions. While one of them cannot be read, some uses may be missing, and
//! that is told too.

pub(crate) mod analysis;
mod fields;
mod layout;
mod reading;
mod repository;
mod session;
mod skills;
mod work;

use std::collections::HashSet;
use std::path::{Path, PathBuf};

use ai_usage_config::harness_paths::HarnessPaths;
use ai_usage_domain::instant::Instant;
use ai_usage_domain::skill_observation::{Missed, SkillEvidence, SkillGathering};
use ai_usage_domain::text::utf16_order;
use ai_usage_domain::usage_row::UsageRow;
use jiff::tz::TimeZone;
use tokio_util::sync::CancellationToken;

use self::reading::{Reading, UnknownTypes};
use self::repository::versions_of;
use self::session::Session;
use self::skills::Skills;
use crate::foreign_database;
use crate::input::{HistoryError, go_on};
use crate::known_databases::KnownDatabases;
use crate::local_git::Repositories;
use crate::warning::CollectionWarning;

/// Of what [`Reading`] holds and of how it is read. Another number makes the next collection read every database.
///
/// What is kept has its price, so another price needs another number too.
const CACHE_VERSION: u32 = 4;
/// Little enough for one transaction of the store.
const ROWS_IN_A_BATCH: usize = 500;

/// Where OpenCode keeps its databases, on this platform and on the others, and where what was read of them is kept.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct OpencodePlaces {
    pub live: Vec<PathBuf>,
    pub stable: Vec<PathBuf>,
    pub cache: PathBuf,
}

impl OpencodePlaces {
    pub fn below(home: &Path) -> Self {
        Self {
            live: HarnessPaths::candidates(home, |paths| paths.opencode.live),
            stable: HarnessPaths::candidates(home, |paths| paths.opencode.stable),
            // Not the file of the TypeScript application, which holds something else.
            cache: home.join(".config/ai-usage/opencode-session-facts-cache.sqlite"),
        }
    }

    /// Whether OpenCode was used here.
    pub fn exists(&self) -> bool {
        self.databases().any(|(_, path)| path.exists())
    }

    /// A Session that is in several of them is taken from the first one that has it.
    fn databases(&self) -> impl Iterator<Item = (&'static str, &Path)> {
        let live = self.live.iter().map(|path| ("live", path.as_path()));
        live.chain(self.stable.iter().map(|path| ("stable", path.as_path())))
    }
}

/// The rows come in batches, each made when it is asked for.
pub struct OpencodeCollection {
    /// The Sessions whose work another harness counts. Their rows are to be retired.
    pub retired_session_ids: Vec<String>,
    /// The worst ones first, since a source shows only some of them.
    pub warnings: Vec<CollectionWarning>,
    /// The Skills that the Sessions used, also of those without a row here.
    pub skill_evidence: SkillEvidence,
    sessions: std::vec::IntoIter<Session>,
    repositories: Repositories,
    now: Instant,
}

impl OpencodeCollection {
    /// How many rows are still to come.
    pub fn row_count(&self) -> usize {
        self.sessions.len()
    }
}

impl Iterator for OpencodeCollection {
    type Item = Vec<UsageRow>;

    fn next(&mut self) -> Option<Vec<UsageRow>> {
        let sessions = self.sessions.by_ref().take(ROWS_IN_A_BATCH);
        let rows = sessions.map(|session| {
            let repository = session.folder().and_then(|folder| self.repositories.of(folder));
            let versions = repository.map(|repository| versions_of(&repository));
            session.row(versions, self.now)
        });
        let rows: Vec<UsageRow> = rows.collect();
        (!rows.is_empty()).then_some(rows)
    }
}

/// Collects every Session of OpenCode. It works for as long as it takes, so it belongs on a thread that may wait.
///
/// It fails when it is cancelled, and never otherwise: a database that cannot be read is a warning. What it read until then
/// is kept for the next time.
pub fn collect(
    places: &OpencodePlaces,
    now: Instant,
    cancellation: &CancellationToken,
) -> Result<OpencodeCollection, HistoryError> {
    let zone = TimeZone::system();
    let pass = Pass::over(places, now, &zone, cancellation)?;
    pass.collection(places, now, cancellation)
}

/// All that was read of the databases, before anything is made of it.
struct Pass {
    ids: HashSet<String>,
    sessions: Vec<Session>,
    of_another_harness: HashSet<String>,
    unread: Vec<CollectionWarning>,
    refused_records: u64,
    unknown: UnknownTypes,
    skills: SkillGathering,
    /// The uses that were told already, each by its Session and its key.
    told_uses: HashSet<(String, String)>,
    missed_uses: Missed,
    cache: Option<CollectionWarning>,
}

impl Pass {
    fn at(now: Instant) -> Self {
        Self {
            ids: HashSet::new(),
            sessions: Vec::new(),
            of_another_harness: HashSet::new(),
            unread: Vec::new(),
            refused_records: 0,
            unknown: UnknownTypes::default(),
            skills: SkillGathering::at(now),
            told_uses: HashSet::new(),
            missed_uses: Missed::default(),
            cache: None,
        }
    }

    fn over(
        places: &OpencodePlaces,
        now: Instant,
        zone: &TimeZone,
        cancellation: &CancellationToken,
    ) -> Result<Self, HistoryError> {
        let mut pass = Self::at(now);
        let databases: Vec<(&str, &Path)> = places.databases().filter(|(_, path)| path.exists()).collect();
        let mut known = KnownDatabases::open(&places.cache, CACHE_VERSION, zone, !databases.is_empty());
        for (kind, path) in &databases {
            go_on(cancellation).map_err(|fault| fault.at(path))?;
            let is_whole = |_: &Reading| true;
            let reading = known.reading_of(path, now, is_whole, |path| {
                let records = foreign_database::read(path, cancellation, |connection| reading::read(connection, zone))?;
                records.reading(now, cancellation)
            });
            // Whatever failed, it may have failed for that.
            go_on(cancellation).map_err(|fault| {
                known.save();
                fault.at(path)
            })?;
            match reading {
                Ok(reading) => pass.add(reading),
                Err(unread) => pass.unread.push(CollectionWarning {
                    operation: unread.operation(),
                    detail: format!("the {kind} database {}: {unread}", path.display()),
                    ..CollectionWarning::default()
                }),
            }
        }
        known.finish(|path| databases.iter().all(|(_, database)| *database != path));
        pass.cache = known.warning();
        Ok(pass)
    }

    fn add(&mut self, reading: Reading) {
        let Reading {
            sessions,
            of_another_harness,
            refused_records,
            unknown,
            skills: Skills { observations, missed },
        } = reading;
        let of_no_other = |session: &Session| session.id.is_empty() || self.ids.insert(session.id.clone());
        self.sessions.extend(sessions.into_iter().filter(of_no_other));
        self.of_another_harness.extend(of_another_harness);
        self.refused_records = self.refused_records.saturating_add(refused_records);
        self.unknown.add(unknown);
        // By themselves, since a Session of one database may have uses that only another one has.
        for observation in observations {
            let identity = (observation.session_id.clone(), observation.key.clone());
            if self.told_uses.insert(identity) {
                self.skills.add(observation);
            }
        }
        self.missed_uses.add(missed);
    }

    /// Whoever cancels it gets nothing, however far it came: the Sessions to retire are not to be retired then.
    fn collection(
        self,
        places: &OpencodePlaces,
        now: Instant,
        cancellation: &CancellationToken,
    ) -> Result<OpencodeCollection, HistoryError> {
        let warnings = self.warnings();
        let Self {
            ids,
            sessions,
            of_another_harness,
            unread,
            skills,
            mut missed_uses,
            ..
        } = self;
        // One that could not be read may tell of more. OpenCode does not say which Skills it offers.
        missed_uses.is_cut |= !unread.is_empty();
        let skill_evidence = skills.finish(missed_uses, Missed::default());
        let is_wanted = || go_on(cancellation).map_err(|fault| fault.at(&places.cache));
        let mut repositories = Repositories::default();
        for folder in sessions.iter().filter_map(Session::folder) {
            // A folder may be slow to look at.
            is_wanted()?;
            repositories.of(folder);
        }
        // One database may have work of a Session that is all of another harness in the other.
        let mut retired_session_ids: Vec<String> =
            of_another_harness.into_iter().filter(|id| !ids.contains(id)).collect();
        retired_session_ids.sort_unstable_by(|left, right| utf16_order(left, right));
        is_wanted()?;
        Ok(OpencodeCollection {
            retired_session_ids,
            warnings,
            skill_evidence,
            sessions: sessions.into_iter(),
            repositories,
            now,
        })
    }

    /// What is missing comes first, then what was dropped, and last what costs nothing but time.
    fn warnings(&self) -> Vec<CollectionWarning> {
        let rejected = |operation, records: u64, detail: String| {
            (records > 0).then(|| CollectionWarning {
                operation,
                rejected_records: Some(records),
                detail,
                ..CollectionWarning::default()
            })
        };
        let refused = "records that cannot be read, or whose counters make no sense";
        let unknown = format!("of types that are not known: {}", self.unknown.names.join(", "));
        let refused_uses = "calls of the tool that loads a Skill, which do not say what was loaded, when or where";
        let others = [
            rejected("metricValidation", self.refused_records, refused.to_owned()),
            rejected(
                "skillObservationValidation",
                self.missed_uses.rejected,
                refused_uses.to_owned(),
            ),
            self.missed_uses.is_cut.then(|| CollectionWarning {
                operation: "skillObservationTruncated",
                detail: "a database tells of more Skills than are read".to_owned(),
                ..CollectionWarning::default()
            }),
            self.cache.clone(),
            rejected("unrecognizedRecordType", self.unknown.records, unknown),
        ];
        self.unread
            .iter()
            .cloned()
            .chain(others.into_iter().flatten())
            .collect()
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used, reason = "a test that stops says where")]
mod tests {
    use std::fs;

    use ai_usage_domain::json_output::sha256_hex;
    use rusqlite::Connection;
    use serde_json::{Value, json};
    use tempfile::TempDir;

    use super::*;
    use crate::foreign_database::Unread;
    use crate::input::HistoryFault;

    /// The databases of the tests are written now, and what was read of them is to be kept.
    fn long_after() -> Instant {
        Instant::from_ms(4_102_444_800_000).unwrap()
    }

    struct Home {
        _directory: TempDir,
        places: OpencodePlaces,
    }

    impl Home {
        fn with_sessions(count: usize) -> Self {
            let directory = TempDir::new().unwrap();
            let places = OpencodePlaces::below(directory.path());
            fs::create_dir_all(places.live[0].parent().unwrap()).unwrap();
            let home = Self {
                _directory: directory,
                places,
            };
            home.write(&format!(
                r#"CREATE TABLE session (id, parent_id, title, directory, summary_additions, summary_deletions);
                CREATE TABLE message (id, session_id, time_created, data);
                CREATE TABLE part (id, message_id, session_id, time_created, data);
                WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < {count})
                INSERT INTO message SELECT i, printf('s%05d', i), 0,
                    '{{"role":"assistant","providerID":"openai","modelID":"gpt-5.5","tokens":{{"input":1}}}}' FROM n;"#
            ));
            home
        }

        fn write(&self, statements: &str) {
            let database = Connection::open(&self.places.live[0]).unwrap();
            database.execute_batch(statements).unwrap();
        }

        fn collect(&self, cancellation: &CancellationToken) -> Result<OpencodeCollection, HistoryError> {
            collect(&self.places, long_after(), cancellation)
        }

        fn collected(&self) -> OpencodeCollection {
            self.collect(&CancellationToken::new()).unwrap()
        }

        fn operations(&self) -> Vec<&'static str> {
            let warnings = self.collected().warnings.into_iter();
            warnings.map(|warning| warning.operation).collect()
        }
    }

    #[test]
    fn rows_come_in_batches() {
        let mut found = Home::with_sessions(ROWS_IN_A_BATCH + 1).collected();
        assert_eq!(found.row_count(), ROWS_IN_A_BATCH + 1);
        assert_eq!(found.next().unwrap().len(), ROWS_IN_A_BATCH);
        assert_eq!(found.row_count(), 1);
        assert_eq!(found.next().unwrap().len(), 1);
        assert!(found.next().is_none());
    }

    #[test]
    fn whoever_cancels_gets_nothing() {
        let home = Home::with_sessions(1);
        let cancellation = CancellationToken::new();
        cancellation.cancel();
        assert!(
            home.collect(&cancellation)
                .is_err_and(|error| matches!(error.fault, HistoryFault::Cancelled))
        );

        // It was read by then, and there is nothing to say of its folders.
        let now = Instant::from_ms(0).unwrap();
        let pass = Pass::over(&home.places, now, &TimeZone::UTC, &CancellationToken::new()).unwrap();
        assert_eq!(pass.sessions.len(), 1);
        assert!(pass.collection(&home.places, now, &cancellation).is_err());

        let connection = Connection::open(&home.places.live[0]).unwrap();
        let records = reading::read(&connection, &TimeZone::UTC).unwrap();
        assert!(matches!(records.reading(now, &cancellation), Err(Unread::Cancelled)));
    }

    /// An exclusive lock is one that no reader gets past.
    #[test]
    fn a_database_that_did_not_change_is_not_opened() {
        let home = Home::with_sessions(2);
        let writer = Connection::open(&home.places.live[0]).unwrap();
        writer.execute_batch("BEGIN EXCLUSIVE").unwrap();
        assert_eq!(home.operations(), ["openDatabase"]);
        writer.execute_batch("ROLLBACK").unwrap();
        assert_eq!(home.collected().row_count(), 2);
        writer.execute_batch("BEGIN EXCLUSIVE").unwrap();
        let found = home.collected();
        assert_eq!((found.row_count(), found.warnings), (2, Vec::new()));
    }

    /// A cache from before Skills were read says nothing of them, which is not to say that none was used. The version alone
    /// tells it, also of a reading that has a place for them.
    #[test]
    fn what_was_kept_before_skills_were_read_is_read_again() {
        let part = "INSERT INTO part VALUES ('p', 'm', 's00001', 1782900000000,
            '{\"type\":\"tool\",\"tool\":\"skill\",\"state\":{\"input\":{\"name\":\"deploy\"}}}')";
        let without_skills = json!({ "sessions": [], "of_another_harness": [], "refused_records": 0,
                                     "unknown": { "records": 0, "names": [] } });
        let mut with_none = without_skills.clone();
        with_none["skills"] = json!({ "observations": [], "missed": { "rejected": 0, "is_cut": false } });
        for (version, kept, uses) in [
            (2, &without_skills, 1),
            (2, &with_none, 1),
            (CACHE_VERSION, &with_none, 0),
        ] {
            let home = Home::with_sessions(1);
            home.write(part);
            let mut known = KnownDatabases::<Value>::open(&home.places.cache, version, &TimeZone::system(), true);
            let database = &home.places.live[0];
            let read = known.reading_of(database, long_after(), |_| true, |_| Ok(kept.clone()));
            assert_eq!(read.unwrap(), *kept);
            known.finish(|_| false);
            let found = home.collected().skill_evidence;
            assert_eq!(found.observations.len(), uses, "version {version}, {kept}");
        }
    }

    #[test]
    fn a_cache_that_cannot_be_used_is_told_when_there_was_something_to_read() {
        let home = Home::with_sessions(1);
        fs::create_dir_all(&home.places.cache).unwrap();
        assert_eq!(home.operations(), ["collectionCache.unreadable"]);
        fs::remove_file(&home.places.live[0]).unwrap();
        assert!(!home.places.exists());
        assert!(home.operations().is_empty());
    }

    #[test]
    fn a_home_without_opencode_stays_as_it_is() {
        let directory = TempDir::new().unwrap();
        let places = OpencodePlaces::below(directory.path());
        let found = collect(&places, Instant::from_ms(0).unwrap(), &CancellationToken::new()).unwrap();
        assert_eq!((found.row_count(), found.warnings), (0, Vec::new()));
        assert_eq!(fs::read_dir(directory.path()).unwrap().count(), 0);
    }

    /// What is kept of a database has its price. When this fails, give [`CACHE_VERSION`] another number, then write the new
    /// digest here.
    #[test]
    fn another_price_needs_another_version_of_the_cache() {
        let sources = [
            include_str!("../../ai-usage-domain/src/model_identity.rs"),
            include_str!("../../ai-usage-domain/src/pricing.rs"),
            include_str!("../../ai-usage-domain/src/pricing/tables.rs"),
        ];
        let digest = sha256_hex(&sources.concat());
        assert_eq!(
            (CACHE_VERSION, digest.as_str()),
            (4, "24654db296d9c1ef060b1c5697f52dd6fe0f2f61c076cdd160b34df4bd7d0b25")
        );
    }
}
