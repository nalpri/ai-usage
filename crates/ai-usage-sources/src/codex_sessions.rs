//! The Sessions that Codex left on this machine. The Rust counterpart of `packages/local-collectors/src/codex-history.ts`
//! and of what it reads with.
//!
//! Codex writes one file for each Session and never waits for a reader. Every collection gives every Session: a file that
//! did not change since the last one costs a look at its date, for what was read of it is kept in a cache. What cannot be
//! read is left out and told, and a Session of which a better copy may be missing keeps the row it has.

mod fields;
mod files;
pub mod limits;
mod lineage;
mod origin;
mod rollout;
mod rows;
mod session;
#[path = "session_analysis/mod.rs"]
pub mod session_analysis;
mod skills;
mod threads;
mod warnings;
mod work;

use std::collections::{HashMap, HashSet};
use std::ffi::OsStr;
use std::path::{Path, PathBuf};

use ai_usage_domain::instant::Instant;
use ai_usage_domain::skill_observation::{Missed, SkillEvidence, SkillGathering};
use ai_usage_domain::usage_row::UsageRow;
use ai_usage_domain::work_observation::WorkObservation;
use jiff::tz::TimeZone;
use tokio_util::sync::CancellationToken;

use self::files::{ListedFiles, session_ids_in};
use self::lineage::Sessions;
use self::rollout::RolloutReader;
use self::rows::{Entry, Place};
use self::session::CodexSession;
use self::skills::SharedSkills;
use self::warnings::{Lost, Refused, Told, Withheld};
use crate::cache::{CacheTrouble, FileCache, Method};
use crate::input::{self, HistoryError, Stamp};
use crate::jsonl::{ReadLimits, read_records};
use crate::warning::CollectionWarning;

/// Of what [`CodexSession`] holds and of how it is read. Another number makes the next collection read every file.
const CACHE_VERSION: u32 = 3;
/// Little enough for one transaction of the store.
const ROWS_IN_A_BATCH: usize = 500;

/// Where Codex keeps its histories, and where what was read of them is kept.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CodexPlaces {
    pub sessions: PathBuf,
    pub archived_sessions: PathBuf,
    /// The first one that exists.
    pub databases: Vec<PathBuf>,
    pub cache: PathBuf,
}

impl CodexPlaces {
    pub fn below(home: &Path) -> Self {
        let codex = home.join(".codex");
        Self {
            sessions: codex.join("sessions"),
            archived_sessions: codex.join("archived_sessions"),
            databases: vec![codex.join("state_5.sqlite"), codex.join("sqlite/state_5.sqlite")],
            // Not the file of the TypeScript application, which holds something else.
            cache: home.join(".config/ai-usage/codex-session-facts-cache.sqlite"),
        }
    }

    /// Whether Codex was used here.
    pub fn exists(&self) -> bool {
        self.sessions.exists()
    }
}

/// How much a collection reads at most. Its time is bounded by whoever cancels it.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct Budget {
    /// In each of the two directories. The files that changed last are read.
    pub files: usize,
    /// The histories that it goes over, in each of the two directories, before it gives up.
    pub visited_files: usize,
    pub depth: usize,
    pub file_bytes: u64,
    pub archive_content_bytes: u64,
    pub record_bytes: usize,
}

impl Budget {
    const fn limits(&self) -> ReadLimits {
        ReadLimits {
            file_bytes: self.file_bytes,
            archive_content_bytes: self.archive_content_bytes,
            record_bytes: self.record_bytes,
        }
    }
}

impl Default for Budget {
    fn default() -> Self {
        Self {
            files: 50_000,
            visited_files: 1_000_000,
            depth: 64,
            file_bytes: 1024 * 1024 * 1024,
            archive_content_bytes: 256 * 1024 * 1024,
            record_bytes: 32 * 1024 * 1024,
        }
    }
}

/// The rows come in batches, each made when it is asked for.
#[derive(Default)]
pub struct CodexCollection {
    /// The Sessions that were read and are no work of Codex. Their rows are to be retired.
    pub retired_session_ids: Vec<String>,
    pub work_observations: Vec<WorkObservation>,
    /// The Skills that the Sessions were offered and used, also of those without a row here.
    pub skill_evidence: SkillEvidence,
    /// The worst ones first, since a source shows only some of them.
    pub warnings: Vec<CollectionWarning>,
    entries: std::vec::IntoIter<Entry>,
    now: Option<Instant>,
}

impl CodexCollection {
    /// How many rows the batches still have.
    pub fn row_count(&self) -> usize {
        self.entries.len()
    }
}

impl Iterator for CodexCollection {
    type Item = Vec<UsageRow>;

    fn next(&mut self) -> Option<Vec<UsageRow>> {
        let now = self.now?;
        let entries = self.entries.by_ref().take(ROWS_IN_A_BATCH);
        let rows: Vec<UsageRow> = entries.map(|entry| entry.row(now)).collect();
        (!rows.is_empty()).then_some(rows)
    }
}

/// What was read of one file.
struct Reading {
    /// The one that was listed, wherever the file went since.
    path: PathBuf,
    session: CodexSession,
}

#[derive(Default)]
struct Pass {
    readings: Vec<Reading>,
    failures: Vec<HistoryError>,
    cache_trouble: Option<CacheTrouble>,
}

/// Collects every Session of Codex. It works for as long as it takes, so it belongs on a thread that may wait.
///
/// It fails when the directory of the histories cannot be listed, or when it is cancelled. What it read until then is
/// kept for the next time.
pub fn collect(
    places: &CodexPlaces,
    budget: &Budget,
    now: Instant,
    cancellation: &CancellationToken,
) -> Result<CodexCollection, HistoryError> {
    if !places.exists() {
        return Ok(CodexCollection::default());
    }
    let files = files::list(places, budget, cancellation)?;
    let mut pass = read_all(places, budget, &files, cancellation)?;
    let thread_failure = threads::complete(&mut pass.readings, &places.databases, cancellation);
    // What is left reads nothing more, and is soon done.
    input::go_on(cancellation).map_err(|fault| fault.at(&places.sessions))?;
    Ok(collected(pass, places, &files, thread_failure.as_ref(), now))
}

fn read_all(
    places: &CodexPlaces,
    budget: &Budget,
    files: &ListedFiles,
    cancellation: &CancellationToken,
) -> Result<Pass, HistoryError> {
    let zone = TimeZone::system();
    let limits = budget.limits();
    let read = |path: &Path| {
        let mut reader = RolloutReader::new(&zone);
        let whole = read_records(path, limits, cancellation, |record| reader.visit(record))?;
        Ok(reader.finish(whole.oversized))
    };
    let method = Method::new(CACHE_VERSION, limits, &zone);
    let mut cache = if files.paths.is_empty() {
        FileCache::open_to_forget(&places.cache, method)
    } else {
        FileCache::open(&places.cache, method)
    };
    let mut pass = Pass::default();
    let mut shared = SharedSkills::default();
    for path in &files.paths {
        let session = input::go_on(cancellation)
            .map_err(|fault| fault.at(path))
            .and_then(|()| session_of(path, &places.archived_sessions, &mut cache, read));
        match session {
            Ok(mut session) => {
                session.skills.share(&mut shared);
                pass.readings.push(Reading {
                    path: path.clone(),
                    session,
                });
            }
            Err(error) if error.is_cancelled() => {
                cache.save();
                return Err(error);
            }
            Err(error) => pass.failures.push(error),
        }
    }
    let listed: HashSet<&Path> = files.paths.iter().map(PathBuf::as_path).collect();
    let read: HashSet<&Path> = pass.readings.iter().map(|reading| reading.path.as_path()).collect();
    cache.finish(|path| {
        // What was known of a file says nothing any more when it cannot be read.
        if listed.contains(path) {
            return !read.contains(path);
        }
        // One that was not listed may only be unseen.
        let is_unseen = files.archive_failure.is_some() && path.starts_with(&places.archived_sessions);
        files.omitted.is_empty() && !is_unseen
    });
    pass.cache_trouble = cache.trouble();
    Ok(pass)
}

/// What the cache knows of a file, or what is read of it now.
fn session_of(
    path: &Path,
    archived_sessions: &Path,
    cache: &mut FileCache<CodexSession>,
    read: impl FnMut(&Path) -> Result<CodexSession, HistoryError>,
) -> Result<CodexSession, HistoryError> {
    let stamp = Stamp::of(path);
    if let Some(session) = stamp.and_then(|stamp| cache.get(path, stamp)) {
        return Ok(session);
    }
    let (found, session) = files::read_where_it_went(path, archived_sessions, read)?;
    // One that Codex writes to or moves while it is read is read again the next time.
    if let Some(stamp) = stamp.filter(|stamp| found == path && Stamp::of(path) == Some(*stamp)) {
        cache.keep(path, stamp, &session);
    }
    Ok(session)
}

fn collected(
    pass: Pass,
    places: &CodexPlaces,
    files: &ListedFiles,
    thread_failure: Option<&HistoryError>,
    now: Instant,
) -> CodexCollection {
    let lost = Lost::of(&pass.readings);
    let mut readings = pass.readings;
    readings.retain(|Reading { session, .. }| session.id.is_some() || session.start.is_some());
    readings.sort_by_key(|Reading { session, .. }| session.start.map_or(0, Instant::ms));
    let (imports, mut readings): (Vec<Reading>, Vec<Reading>) = readings
        .into_iter()
        .partition(|Reading { session, .. }| session.is_import());

    let skill_evidence = {
        // Each of them may say more of both, of Sessions that nobody knows.
        let unread =
            pass.failures.len() + usize::from(files.archive_failure.is_some()) + usize::from(!files.omitted.is_empty());
        let unread = Missed {
            rejected: unread as u64,
            is_cut: false,
        };
        let (mut used, mut offered) = (lost.skills_used, lost.skills_offered);
        used.add(unread);
        offered.add(unread);
        skills_of(&readings, now).finish(used, offered)
    };
    let mut withheld = Withheld::default();
    let mut deferred = 0;
    let entries = {
        let sessions = Sessions::new(&readings);
        let failed = pass.failures.iter().filter_map(|failure| name_of(&failure.path));
        let unread_ids: HashSet<&str> = failed.flat_map(session_ids_in).collect();
        let omitted_ids: HashSet<&str> = files.omitted.iter().flat_map(|name| session_ids_in(name)).collect();
        let is_unread = |id: &str| files.is_incomplete() || unread_ids.contains(id);
        let mut entries = Vec::new();
        for (index, reading) in readings.iter().enumerate() {
            if sessions.is_a_copy(reading) {
                continue;
            }
            let is_among = |ids: &HashSet<&str>| reading.session.id.as_deref().is_some_and(|id| ids.contains(id));
            let (is_omitted, is_unreadable) = (is_among(&omitted_ids), is_among(&unread_ids));
            withheld.omitted += u64::from(is_omitted);
            withheld.unreadable += u64::from(is_unreadable);
            if is_omitted || is_unreadable {
                continue;
            }
            match Place::new(index, &reading.session, &sessions, &is_unread) {
                Some(place) => entries.push(place),
                None => deferred += 1,
            }
        }
        entries
    };
    let retired_session_ids = if files.omitted.is_empty() {
        retired(imports, &readings)
    } else {
        // A file that was left out may hold the work that Codex did in the same Session.
        Vec::new()
    };
    let told = Told {
        files,
        archived_sessions: &places.archived_sessions,
        failures: &pass.failures,
        withheld,
        deferred,
        thread_failure,
        lost: &lost,
        refused: Refused::of(&readings),
        cache_trouble: pass.cache_trouble,
    };
    CodexCollection {
        retired_session_ids,
        warnings: told.warnings(),
        skill_evidence,
        work_observations: readings
            .iter_mut()
            .filter_map(|reading| reading.session.work.take())
            .collect(),
        entries: taken(readings, entries).into_iter(),
        now: Some(now),
    }
}

/// A Session can have several files that tell the same. The first one counts.
fn skills_of(readings: &[Reading], now: Instant) -> SkillGathering {
    let mut gathering = SkillGathering::at(now);
    let ids = readings.iter().filter_map(|reading| reading.session.id.as_deref());
    let mut files: HashMap<&str, usize> = HashMap::new();
    for id in ids {
        *files.entry(id).or_default() += 1;
    }
    let mut told = HashSet::new();
    for Reading { session, .. } in readings {
        let Some(id) = session.id.as_deref() else {
            continue;
        };
        let is_alone = files.get(id) == Some(&1);
        for mention in session.skills.mentions() {
            let identity = (id, mention.tier(), mention.key());
            if !is_alone && told.contains(&identity) {
                continue;
            }
            if let Some(observation) = mention.observation(id) {
                gathering.add(observation);
                if !is_alone {
                    told.insert(identity);
                }
            }
        }
    }
    gathering
}

/// The Sessions that were only copied from another harness, each once.
fn retired(imports: Vec<Reading>, readings: &[Reading]) -> Vec<String> {
    let kept: HashSet<&str> = readings
        .iter()
        .filter_map(|reading| reading.session.id.as_deref())
        .collect();
    let mut seen = HashSet::new();
    let ids = imports.into_iter().filter_map(|import| import.session.id);
    ids.filter(|id| !kept.contains(id.as_str()) && seen.insert(id.clone()))
        .collect()
}

/// Takes the Sessions from their places, and drops the other ones.
fn taken(readings: Vec<Reading>, places: Vec<Place>) -> Vec<Entry> {
    let parents: HashSet<String> = readings
        .iter()
        .filter(|Reading { session, .. }| session.id.is_some())
        .filter_map(|Reading { session, .. }| session.parent.clone())
        .collect();
    let mut places = places.into_iter().peekable();
    let mut entries = Vec::new();
    for (index, Reading { session, .. }) in readings.into_iter().enumerate() {
        if let Some(place) = places.next_if(|place| place.index == index) {
            let has_children = session.id.as_ref().is_some_and(|id| parents.contains(id));
            entries.push(place.entry(session, has_children));
        }
    }
    entries
}

fn name_of(path: &Path) -> Option<&str> {
    path.file_name().and_then(OsStr::to_str)
}

#[cfg(test)]
#[allow(clippy::unwrap_used, reason = "a test that stops says where")]
mod tests {
    use std::fs;

    use tempfile::TempDir;

    use super::*;
    use crate::input::HistoryFault;

    #[test]
    fn what_changes_while_it_is_read_is_read_again() {
        let home = TempDir::new().unwrap();
        let archived = home.path().join("archived");
        fs::create_dir(&archived).unwrap();
        let path = home.path().join("rollout-a.jsonl");
        fs::write(&path, "one").unwrap();
        let limits = ReadLimits {
            file_bytes: 1000,
            archive_content_bytes: 1000,
            record_bytes: 1000,
        };
        let method = Method::new(CACHE_VERSION, limits, &TimeZone::UTC);
        let mut cache = FileCache::open(&home.path().join("cache/readings.sqlite"), method);
        // What happens while it is read, each time that it is collected.
        let write_more = || fs::write(&path, "one and two").unwrap();
        let nothing = || {};
        let changes: [&dyn Fn(); 3] = [&write_more, &nothing, &nothing];
        let mut read = 0;
        for change in changes {
            session_of(&path, &archived, &mut cache, |_| {
                read += 1;
                change();
                Ok(CodexSession::default())
            })
            .unwrap();
            cache.save();
        }
        assert_eq!(read, 2);

        fs::write(&path, "another").unwrap();
        session_of(&path, &archived, &mut cache, |listed| {
            if listed == path {
                fs::rename(&path, archived.join("rollout-a.jsonl")).unwrap();
            }
            if !listed.exists() {
                return Err(HistoryFault::Io(std::io::ErrorKind::NotFound.into()).at(listed));
            }
            // It is back where it was, and the same.
            fs::rename(listed, &path).unwrap();
            Ok(CodexSession::default())
        })
        .unwrap();
        cache.save();
        assert!(cache.get(&path, Stamp::of(&path).unwrap()).is_none());
    }
}
