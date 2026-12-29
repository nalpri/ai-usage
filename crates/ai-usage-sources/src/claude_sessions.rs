//! The Sessions that Claude Code left on this machine. The Rust counterpart of
//! `packages/local-collectors/src/collectors/claude.ts` and of what it reads with.
//!
//! Claude Code writes one file for each Session, its transcript, and never waits for a reader. Every collection gives every
//! Session: a file that did not change since the last one costs a look at its date, for what was read of it is kept in a
//! cache. What cannot be read is left out and told, and a Session of which a better copy may be missing keeps the row it
//! has.

mod checkouts;
mod copies;
pub(crate) mod fields;
mod files;
mod graph;
mod launch_evidence;
mod launches;
mod lineage;
mod names;
mod prompt_history;
mod record;
mod rounds;
pub(crate) use rounds::detail::read as read_analysis;
mod rows;
mod settings;
mod shell;
mod sidecars;
pub mod skills;
pub mod transcript;
mod warnings;
pub mod workplace;

use std::collections::HashSet;
use std::path::{Path, PathBuf};

use ai_usage_domain::instant::Instant;
use ai_usage_domain::launch_evidence::LaunchEvidence;
use ai_usage_domain::skill_observation::{Missed, SkillEvidence, SkillGathering};
use ai_usage_domain::text_order::TextOrder;
use ai_usage_domain::usage_row::UsageRow;
use jiff::tz::TimeZone;
use serde::{Deserialize, Serialize};
use tokio_util::sync::CancellationToken;

use self::checkouts::Checkouts;
use self::copies::{Reading, Sessions};
use self::files::session_id_of;
use self::lineage::{Kin, Lineage};
use self::prompt_history::OldSession;
use self::rows::{Entry, Provider, Work};
use self::sidecars::{SidecarFiles, is_agent};
use self::transcript::{Outcome, Transcript, TranscriptReader};
use self::warnings::{Lost, Told, Withheld};
use crate::cache::{CacheTrouble, FileCache, Method};
use crate::input::{self, HistoryError, HistoryFault, NewestFiles, Stamp};
use crate::jsonl::{ReadLimits, read_records};
use crate::warning::CollectionWarning;

/// Of what [`CachedTranscript`] holds and of how it is read. Another number makes the next collection read every file.
///
/// What is kept has its price, so another price needs another number too.
const CACHE_VERSION: u32 = 3;
/// Little enough for one transaction of the store.
const ROWS_IN_A_BATCH: usize = 500;

/// Where Claude Code keeps its histories and its settings, and where what was read of them is kept.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ClaudePlaces {
    pub projects: PathBuf,
    pub prompt_history: PathBuf,
    pub settings: PathBuf,
    /// Says how the person pays.
    pub configuration: PathBuf,
    pub cache: PathBuf,
}

impl ClaudePlaces {
    pub fn below(home: &Path) -> Self {
        let claude = home.join(".claude");
        Self {
            projects: claude.join("projects"),
            prompt_history: claude.join("history.jsonl"),
            settings: claude.join("settings.json"),
            configuration: home.join(".claude.json"),
            // Not the file of the TypeScript application, which holds something else.
            cache: home.join(".config/ai-usage/claude-session-facts-cache.sqlite"),
        }
    }

    /// Whether Claude Code was used here.
    pub fn exists(&self) -> bool {
        self.projects.exists() || self.prompt_history.exists()
    }
}

/// How much a collection reads at most. Its time is bounded by whoever cancels it.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct Budget {
    /// The files that changed last are read.
    pub files: usize,
    /// The transcripts that it goes over before it gives up.
    pub visited_files: usize,
    pub depth: usize,
    pub file_bytes: u64,
    pub record_bytes: usize,
}

impl Default for Budget {
    fn default() -> Self {
        Self {
            files: 50_000,
            visited_files: 1_000_000,
            depth: 64,
            file_bytes: 1024 * 1024 * 1024,
            record_bytes: 32 * 1024 * 1024,
        }
    }
}

impl Budget {
    const fn limits(&self) -> ReadLimits {
        ReadLimits {
            file_bytes: self.file_bytes,
            // Claude Code compresses nothing.
            archive_content_bytes: 0,
            record_bytes: self.record_bytes,
        }
    }
}

/// The rows come in batches, each made when it is asked for.
pub struct ClaudeCollection {
    /// The Sessions that were read, and in which nothing was asked. Their rows are to be retired.
    pub retired_session_ids: Vec<String>,
    /// Which Session started which one, for longer than the transcripts are there. Also of Sessions without a row here.
    pub launch_evidence: Vec<LaunchEvidence>,
    /// The Skills that the Sessions used, also of those without a row here.
    pub skill_evidence: SkillEvidence,
    /// The worst ones first, since a source shows only some of them.
    pub warnings: Vec<CollectionWarning>,
    entries: std::vec::IntoIter<Entry>,
    provider: Provider,
    now: Instant,
}

impl ClaudeCollection {
    /// How many rows are still to come.
    pub fn row_count(&self) -> usize {
        self.entries.len()
    }
}

impl Iterator for ClaudeCollection {
    type Item = Vec<UsageRow>;

    fn next(&mut self) -> Option<Vec<UsageRow>> {
        let entries = self.entries.by_ref().take(ROWS_IN_A_BATCH);
        let rows: Vec<UsageRow> = entries.map(|entry| entry.row(self.provider, self.now)).collect();
        (!rows.is_empty()).then_some(rows)
    }
}

#[derive(Default)]
struct Pass {
    readings: Vec<Reading>,
    failures: Vec<HistoryError>,
    cache_trouble: Option<CacheTrouble>,
}

/// What is kept of a transcript until it changes.
#[derive(Deserialize, Serialize)]
struct CachedTranscript {
    /// The digest of the files beside it, which change without it.
    beside: String,
    transcript: Transcript,
}

/// Collects every Session of Claude Code. It works for as long as it takes, so it belongs on a thread that may wait.
///
/// It fails when the directory of the transcripts cannot be listed, when the requests that Claude Code keeps cannot be
/// read, or when it is cancelled. What it read until then is kept for the next time.
pub fn collect(
    places: &ClaudePlaces,
    budget: &Budget,
    now: Instant,
    cancellation: &CancellationToken,
) -> Result<ClaudeCollection, HistoryError> {
    Found::in_home(places, budget, &TimeZone::system(), cancellation)?.collection(places, now, cancellation)
}

/// All that was read of a home, before anything is made of it.
struct Found {
    order: TextOrder,
    files: NewestFiles,
    pass: Pass,
    old_sessions: Vec<(String, OldSession)>,
}

impl Found {
    fn in_home(
        places: &ClaudePlaces,
        budget: &Budget,
        zone: &TimeZone,
        cancellation: &CancellationToken,
    ) -> Result<Self, HistoryError> {
        input::go_on(cancellation).map_err(|fault| fault.at(&places.projects))?;
        let order = TextOrder::new().map_err(|error| HistoryFault::from(error).at(&places.projects))?;
        let files = files::list(&places.projects, budget, &order, cancellation)?;
        let pass = read_all(places, budget, zone, &files, &order, cancellation)?;
        // A transcript that was left out is not gone.
        let old_sessions = if files.omitted.is_empty() {
            let ids: HashSet<&str> = pass.readings.iter().map(|reading| reading.id.as_str()).collect();
            prompt_history::old_sessions(&places.prompt_history, budget.limits(), cancellation, |id| {
                ids.contains(id)
            })?
        } else {
            Vec::new()
        };
        Ok(Self {
            order,
            files,
            pass,
            old_sessions,
        })
    }

    /// Whoever cancels it gets nothing, however far it came: the Sessions to retire are not to be retired then.
    fn collection(
        self,
        places: &ClaudePlaces,
        now: Instant,
        cancellation: &CancellationToken,
    ) -> Result<ClaudeCollection, HistoryError> {
        let Self {
            order,
            files,
            pass,
            old_sessions,
        } = self;
        let sessions = Sessions::of(pass.readings, &order, cancellation)?;
        let mut collected = Collected::of(sessions.readings, &files, &pass.failures, now, cancellation)?;
        collected
            .entries
            .extend(old_sessions.into_iter().map(|(id, session)| Entry {
                id,
                parent: None,
                work: Work::Forgotten(session),
            }));
        let kin: Vec<Kin<'_>> = collected.entries.iter().map(Entry::kin).collect();
        let lineage = Lineage::of(&kin, cancellation).map_err(|fault| fault.at(&places.projects))?;
        let told = Told {
            files: &files,
            failures: &pass.failures,
            withheld: collected.withheld,
            lost: &collected.lost,
            lineage: &lineage,
            cache_trouble: pass.cache_trouble,
            retention: settings::retention_warning(&places.settings),
        };
        let warnings = told.warnings();
        let mut found_parents = lineage.found_parents;
        for entry in &mut collected.entries {
            if let Some(parent) = found_parents.remove(&entry.id) {
                entry.parent = Some(parent);
            }
        }
        let provider = if settings::has_api_key(&places.configuration) {
            Provider::Api
        } else {
            Provider::Subscription
        };
        input::go_on(cancellation).map_err(|fault| fault.at(&places.projects))?;
        Ok(ClaudeCollection {
            retired_session_ids: if files.omitted.is_empty() {
                sessions.without_usage
            } else {
                // A file that was left out may hold the usage.
                Vec::new()
            },
            launch_evidence: collected.launch_evidence,
            skill_evidence: collected.skills,
            warnings,
            entries: collected.entries.into_iter(),
            provider,
            now,
        })
    }
}

fn read_all(
    places: &ClaudePlaces,
    budget: &Budget,
    zone: &TimeZone,
    files: &NewestFiles,
    order: &TextOrder,
    cancellation: &CancellationToken,
) -> Result<Pass, HistoryError> {
    let method = Method::new(CACHE_VERSION, budget.limits(), zone);
    let mut cache = if files.paths.is_empty() {
        FileCache::open_to_forget(&places.cache, method)
    } else {
        FileCache::open(&places.cache, method)
    };
    let mut pass = Pass::default();
    for path in &files.paths {
        let transcript = input::go_on(cancellation)
            .map_err(|fault| fault.at(path))
            .and_then(|()| {
                transcript_of(path, &mut cache, order, |beside| {
                    read_with(path, beside, budget, zone, order, cancellation)
                })
            });
        let transcript = match transcript {
            Ok(transcript) => Some(transcript),
            Err(error) if error.is_cancelled() => {
                cache.save();
                return Err(error);
            }
            Err(error) => {
                pass.failures.push(error);
                None
            }
        };
        pass.readings.push(Reading {
            path: path.clone(),
            id: id_of(path),
            transcript,
        });
    }
    let listed: HashSet<&Path> = files.paths.iter().map(PathBuf::as_path).collect();
    let read = pass.readings.iter().filter(|reading| reading.transcript.is_some());
    let read: HashSet<&Path> = read.map(|reading| reading.path.as_path()).collect();
    cache.finish(|path| {
        if listed.contains(path) {
            // What was known of it says nothing any more.
            !read.contains(path)
        } else {
            // A file that was left out may be read the next time.
            files.omitted.is_empty()
        }
    });
    pass.cache_trouble = cache.trouble();
    Ok(pass)
}

/// What the cache knows of a transcript, or what is read of it now.
fn transcript_of(
    path: &Path,
    cache: &mut FileCache<CachedTranscript>,
    order: &TextOrder,
    read: impl FnOnce(&SidecarFiles) -> Result<Transcript, HistoryError>,
) -> Result<Transcript, HistoryError> {
    let stamp = Stamp::of(path);
    // Listed before anything is read. A file that comes later gives another digest the next time.
    let files = match id_of(path).as_str() {
        // It would be the directory of the transcripts, or the one above it.
        "." | ".." => SidecarFiles::default(),
        _ => files_beside(path, order),
    };
    let beside = files.digest();
    let cached = stamp.and_then(|stamp| cache.get(path, stamp));
    if let Some(cached) = cached.filter(|cached| cached.beside == beside) {
        return Ok(cached.transcript);
    }
    let transcript = read(&files)?;
    let read = CachedTranscript { beside, transcript };
    // Under the stamp from before it was read, so one that Claude Code writes to meanwhile is read again the next time.
    if let Some(stamp) = stamp {
        cache.keep(path, stamp, &read);
    }
    Ok(read.transcript)
}

/// Reads one transcript and the files beside it. It works for as long as it takes, so it belongs on a thread that may
/// wait.
///
/// It fails when the transcript cannot be read to its end. A file beside it that cannot be read only leaves less to know.
pub fn read_transcript(
    path: &Path,
    budget: &Budget,
    zone: &TimeZone,
    order: &TextOrder,
    cancellation: &CancellationToken,
) -> Result<Transcript, HistoryError> {
    read_with(path, &files_beside(path, order), budget, zone, order, cancellation)
}

fn read_with(
    path: &Path,
    beside: &SidecarFiles,
    budget: &Budget,
    zone: &TimeZone,
    order: &TextOrder,
    cancellation: &CancellationToken,
) -> Result<Transcript, HistoryError> {
    let session_id = id_of(path);
    let mut reader = TranscriptReader::new(&session_id, zone);
    let whole = read_records(path, budget.limits(), cancellation, |line| reader.visit(line))?;
    let sidecars = beside
        .read(cancellation)
        .ok_or_else(|| input::HistoryFault::Cancelled.at(path))?;
    Ok(reader.finish(whole.oversized, &sidecars, order))
}

/// An agent has none of its own.
fn files_beside(path: &Path, order: &TextOrder) -> SidecarFiles {
    if is_agent(&id_of(path)) {
        SidecarFiles::default()
    } else {
        SidecarFiles::beside(path, order)
    }
}

fn id_of(path: &Path) -> String {
    session_id_of(&path.file_name().unwrap_or_default().to_string_lossy()).to_owned()
}

/// What the Sessions give, one after the other.
#[derive(Default)]
struct Collected {
    entries: Vec<Entry>,
    launch_evidence: Vec<LaunchEvidence>,
    skills: SkillEvidence,
    lost: Lost,
    withheld: Withheld,
}

impl Collected {
    fn of(
        readings: Vec<Reading>,
        files: &NewestFiles,
        failures: &[HistoryError],
        now: Instant,
        cancellation: &CancellationToken,
    ) -> Result<Self, HistoryError> {
        let omitted: HashSet<&str> = files.omitted.iter().map(|name| session_id_of(name)).collect();
        let unread: HashSet<String> = failures.iter().map(|failure| id_of(&failure.path)).collect();
        let mut checkouts = Checkouts::default();
        let mut collected = Self::default();
        let mut skills = SkillGathering::at(now);
        for Reading { path, id, transcript } in readings {
            // The checkouts may be slow to look at.
            input::go_on(cancellation).map_err(|fault| fault.at(&path))?;
            let Some(transcript) = transcript else {
                continue;
            };
            collected.lost.add(&transcript);
            transcript
                .skills
                .observations
                .into_iter()
                .for_each(|skill| skills.add(skill));
            let Outcome::Session(mut session) = transcript.outcome else {
                continue;
            };
            let (is_omitted, is_unread) = (omitted.contains(id.as_str()), unread.contains(&id));
            collected.withheld.omitted += u64::from(is_omitted);
            collected.withheld.unreadable += u64::from(is_unread);
            let is_withheld = is_omitted || is_unread;
            // It is kept beside what the store knows, and takes nothing from there. So a withheld Session gives its own too.
            session.launches.is_complete &= !is_withheld;
            collected.launch_evidence.push(std::mem::take(&mut session.launches));
            if !is_withheld {
                let checkout = checkouts.of(&session.workplace);
                collected.entries.push(Entry {
                    id,
                    parent: session.parent.take(),
                    work: Work::Known(session, checkout),
                });
            }
        }
        let missed = Missed {
            // A file that was not read may hold a call too.
            rejected: collected.lost.refused_skills() + (failures.len() + files.omitted.len()) as u64,
            is_cut: collected.lost.has_more_skills,
        };
        // Claude Code does not say which Skills it offers.
        collected.skills = skills.finish(missed, Missed::default());
        Ok(collected)
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used, reason = "a test that stops says where")]
mod tests {
    use std::fs;
    use std::time::Duration;

    use ai_usage_domain::json_output::sha256_hex;
    use tempfile::TempDir;

    use super::*;

    const ANSWER: &str = r#"{"type":"assistant","uuid":"a","timestamp":"2026-08-20T10:00:00Z","message":{"id":"m","model":"claude-opus-4-6","usage":{"input_tokens":1}}}"#;

    struct Home {
        _directory: TempDir,
        places: ClaudePlaces,
    }

    impl Home {
        fn with_sessions(count: usize) -> Self {
            let directory = TempDir::new().unwrap();
            let places = ClaudePlaces::below(directory.path());
            fs::create_dir_all(places.projects.join("one")).unwrap();
            for index in 0..count {
                fs::write(places.projects.join(format!("one/s{index:04}.jsonl")), ANSWER).unwrap();
            }
            Self {
                _directory: directory,
                places,
            }
        }

        fn collect(&self, cancellation: &CancellationToken) -> Result<ClaudeCollection, HistoryError> {
            let now = Instant::from_ms(1_798_081_200_000).unwrap();
            collect(&self.places, &Budget::default(), now, cancellation)
        }

        /// What a collection says of its cache. It gives every Session, whatever that is.
        fn cache_warnings(&self) -> Vec<&'static str> {
            let found = self.collect(&CancellationToken::new()).unwrap();
            let count = fs::read_dir(self.places.projects.join("one")).unwrap().count();
            assert_eq!(found.row_count(), count);
            let told = found.warnings.into_iter().map(|warning| warning.operation);
            told.filter(|operation| operation.contains("Cache")).collect()
        }

        fn cache(&self) -> FileCache<CachedTranscript> {
            let method = Method::new(CACHE_VERSION, Budget::default().limits(), &TimeZone::system());
            FileCache::open(&self.places.cache, method)
        }
    }

    /// What the cache keeps was priced when it was read. After a change of the prices it would give the old ones.
    #[test]
    fn another_price_has_another_version_of_the_cache() {
        let prices = [
            include_str!("../../ai-usage-domain/src/model_identity.rs"),
            include_str!("../../ai-usage-domain/src/pricing.rs"),
            include_str!("../../ai-usage-domain/src/pricing/tables.rs"),
        ];
        let known = (CACHE_VERSION, sha256_hex(&prices.concat()));
        assert_eq!(
            known,
            (
                3,
                "24654db296d9c1ef060b1c5697f52dd6fe0f2f61c076cdd160b34df4bd7d0b25".to_owned()
            ),
            "raise CACHE_VERSION, then write it here with the digest of the prices"
        );
    }

    #[test]
    fn either_the_transcripts_or_the_requests_say_that_it_was_used() {
        let home = Home::with_sessions(1);
        assert!(home.places.exists());
        fs::rename(&home.places.projects, home.places.projects.with_extension("old")).unwrap();
        assert!(!home.places.exists());
        fs::write(&home.places.prompt_history, "").unwrap();
        assert!(home.places.exists());
    }

    #[test]
    fn what_is_left_out_stays_in_the_cache_and_what_is_gone_does_not() {
        let home = Home::with_sessions(3);
        let paths = [0, 1, 2].map(|index| home.places.projects.join(format!("one/s000{index}.jsonl")));
        let stamps = [&paths[0], &paths[1], &paths[2]].map(|path| Stamp::of(path).unwrap());
        let kept = || {
            let mut cache = home.cache();
            [0, 1, 2].map(|index| cache.get(&paths[index], stamps[index]).is_some())
        };
        let (now, all) = (Instant::from_ms(0).unwrap(), Budget::default());
        home.collect(&CancellationToken::new()).unwrap();
        fs::remove_file(&paths[0]).unwrap();
        let few = Budget { files: 1, ..all };
        collect(&home.places, &few, now, &CancellationToken::new()).unwrap();
        assert_eq!(kept(), [true, true, true]);
        home.collect(&CancellationToken::new()).unwrap();
        assert_eq!(kept(), [false, true, true]);
    }

    #[test]
    fn the_rows_come_in_batches() {
        let home = Home::with_sessions(ROWS_IN_A_BATCH + 1);
        let found = home.collect(&CancellationToken::new()).unwrap();
        assert_eq!(found.row_count(), ROWS_IN_A_BATCH + 1);
        assert_eq!(found.map(|rows| rows.len()).collect::<Vec<_>>(), [ROWS_IN_A_BATCH, 1]);
    }

    #[test]
    fn a_transcript_is_read_again_when_it_or_what_is_beside_it_changed() {
        let home = Home::with_sessions(1);
        let path = home.places.projects.join("one/s0000.jsonl");
        let beside = home.places.projects.join("one/s0000/subagents");
        let order = TextOrder::new().unwrap();
        let nothing = || {};
        let write_more = || fs::write(&path, format!("{ANSWER}\n{ANSWER}")).unwrap();
        let start_an_agent = || {
            fs::create_dir_all(&beside).unwrap();
            fs::write(beside.join("agent-one.meta.json"), "{}").unwrap();
        };
        // What happens before a collection and again while it reads, and whether it reads.
        let passes: [(&dyn Fn(), bool); 8] = [
            (&nothing, true),
            (&nothing, false),
            (&write_more, true),
            (&nothing, true),
            (&nothing, false),
            (&start_an_agent, true),
            (&nothing, true),
            (&nothing, false),
        ];
        for (index, (change, is_read)) in passes.into_iter().enumerate() {
            change();
            let mut cache = home.cache();
            let mut reads = false;
            transcript_of(&path, &mut cache, &order, |_| {
                reads = true;
                change();
                Ok(Transcript::default())
            })
            .unwrap();
            cache.save();
            assert_eq!(reads, is_read, "pass {index}");
        }
    }

    #[test]
    fn every_step_hears_that_it_is_cancelled() {
        let home = Home::with_sessions(3);
        let cancellation = CancellationToken::new();
        cancellation.cancel();
        assert!(home.collect(&cancellation).err().unwrap().is_cancelled());

        let order = TextOrder::new().unwrap();
        let files = files::list(
            &home.places.projects,
            &Budget::default(),
            &order,
            &CancellationToken::new(),
        )
        .unwrap();
        let (all, utc) = (Budget::default(), TimeZone::UTC);
        let read = read_all(&home.places, &all, &utc, &files, &order, &cancellation);
        assert!(read.err().unwrap().is_cancelled());
        fs::write(&home.places.prompt_history, "{}\n").unwrap();
        let requests = prompt_history::old_sessions(
            &home.places.prompt_history,
            Budget::default().limits(),
            &cancellation,
            |_| false,
        );
        assert!(requests.err().unwrap().is_cancelled());
        let reading = Reading {
            path: home.places.projects.clone(),
            id: "one".to_owned(),
            transcript: None,
        };
        let at = Instant::from_ms(0).unwrap();
        let sessions = Collected::of(vec![reading], &files, &[], at, &cancellation);
        assert!(sessions.err().unwrap().is_cancelled());
        let session = OldSession {
            start: at,
            end: at,
            folder: None,
            requests: 1,
        };
        let entry = Entry {
            id: "one".to_owned(),
            parent: None,
            work: Work::Forgotten(session),
        };
        assert!(Lineage::of(&[entry.kin()], &cancellation).is_err());
    }

    /// Also one with nothing to go over, where only the last look is left. One Session of the others is to be retired.
    #[test]
    fn what_was_read_gives_nothing_once_it_is_cancelled() {
        let idle = r#"{"type":"mode","timestamp":"2026-08-20T10:00:00Z"}"#;
        for transcripts in [&[][..], &[idle], &[idle, ANSWER]] {
            let home = Home::with_sessions(0);
            for (index, text) in transcripts.iter().enumerate() {
                fs::write(home.places.projects.join(format!("one/{index}.jsonl")), text).unwrap();
            }
            let (now, all) = (Instant::from_ms(0).unwrap(), Budget::default());
            let cancellation = CancellationToken::new();
            let found = || Found::in_home(&home.places, &all, &TimeZone::UTC, &cancellation).unwrap();
            let (first, second) = (found(), found());
            let collection = first.collection(&home.places, now, &cancellation).unwrap();
            assert_eq!(collection.retired_session_ids.len(), transcripts.len().min(1));
            cancellation.cancel();
            let failure = second.collection(&home.places, now, &cancellation).err().unwrap();
            assert!(failure.is_cancelled(), "{transcripts:?}");
        }
    }

    #[test]
    fn what_is_kept_holds_for_the_zone_and_the_limits_it_was_read_with() {
        let home = Home::with_sessions(0);
        let local = ANSWER.replace("10:00:00Z", "10:00:00");
        fs::write(home.places.projects.join("one/local.jsonl"), &local).unwrap();
        let all = Budget::default();
        let short = Budget {
            record_bytes: local.len() - 1,
            ..all
        };
        let hour = |hour| Some(format!("2026-08-20T{hour}:00:00.000Z"));
        for (zone, budget, start) in [
            ("Asia/Tokyo", all, hour("01")),
            ("Asia/Tokyo", all, hour("01")),
            ("America/New_York", all, hour("14")),
            ("America/New_York", short, None),
            ("America/New_York", all, hour("14")),
        ] {
            let (now, cancellation) = (Instant::from_ms(0).unwrap(), CancellationToken::new());
            let zone = TimeZone::get(zone).unwrap();
            let found = Found::in_home(&home.places, &budget, &zone, &cancellation).unwrap();
            let rows = found.collection(&home.places, now, &cancellation).unwrap().flatten();
            let dates: Vec<Option<String>> = rows.map(|row| row.date.map(|date| date.to_string())).collect();
            assert_eq!(dates.first().cloned().flatten(), start);
        }
    }

    /// The numbers are the ones of `packages/local-machine/src/history-budgets.ts`.
    #[test]
    fn a_large_home_is_read_as_far_as_the_reference_does() {
        let Budget {
            files,
            visited_files,
            depth,
            file_bytes,
            record_bytes,
        } = Budget::default();
        assert_eq!((files, visited_files, depth), (50_000, 1_000_000, 64));
        assert_eq!((file_bytes, record_bytes), (1 << 30, 32 << 20));
    }

    #[test]
    fn a_cache_that_is_no_help_is_told_once_there_is_something_to_read() {
        for (sessions, unreadable, unwritable) in [
            (0, &[][..], &[][..]),
            (1, &["collectionCache.unreadable"], &["collectionCache.unwritable"]),
        ] {
            let home = Home::with_sessions(sessions);
            fs::create_dir_all(&home.places.cache).unwrap();
            assert_eq!(home.cache_warnings(), unreadable);
            // There is none, and there can be none.
            let home = Home::with_sessions(sessions);
            let settings = home.places.projects.join("../../.config");
            std::os::unix::fs::symlink("nowhere", settings).unwrap();
            assert_eq!(home.cache_warnings(), unwritable);
        }
    }

    /// It names Skills and projects, so it says nothing of a transcript that is gone or that nobody can read.
    #[test]
    fn the_cache_keeps_nothing_of_a_transcript_that_is_not_read() {
        let home = Home::with_sessions(2);
        let cached = || {
            home.collect(&CancellationToken::new()).unwrap();
            let cache = rusqlite::Connection::open(&home.places.cache).unwrap();
            let query = "SELECT count(*) FROM readings";
            cache.query_row(query, (), |row| row.get::<_, i64>(0)).unwrap()
        };
        assert_eq!(cached(), 2);
        let [first, second] = ["one/s0000.jsonl", "one/s0001.jsonl"].map(|path| home.places.projects.join(path));
        fs::set_permissions(&first, std::os::unix::fs::PermissionsExt::from_mode(0o000)).unwrap();
        assert_eq!(cached(), 1);
        fs::remove_file(first).unwrap();
        fs::remove_file(second).unwrap();
        assert_eq!(cached(), 0);
    }

    #[test]
    fn a_damaged_cache_is_told_once_and_then_helps_again() {
        let home = Home::with_sessions(3);
        assert!(home.cache_warnings().is_empty());
        let mut bytes = fs::read(&home.places.cache).unwrap();
        bytes[100..].fill(b'x');
        fs::write(&home.places.cache, bytes).unwrap();
        assert_eq!(home.cache_warnings(), ["collectionCache.unreadable"]);
        assert!(home.cache_warnings().is_empty());
        let mut cache = home.cache();
        let path = home.places.projects.join("one/s0000.jsonl");
        assert!(cache.get(&path, Stamp::of(&path).unwrap()).is_some());
    }

    #[test]
    fn what_was_read_until_it_was_cancelled_is_kept() {
        let deadline = std::time::Instant::now() + Duration::from_secs(60);
        let mut wait = Duration::from_millis(1);
        // It has to be cancelled after the first transcript and before the last one, whenever that is on this machine.
        while std::time::Instant::now() < deadline {
            let home = Home::with_sessions(200);
            let cancellation = CancellationToken::new();
            let cancelled = std::thread::scope(|scope| {
                scope.spawn(|| {
                    std::thread::sleep(wait);
                    cancellation.cancel();
                });
                home.collect(&cancellation).is_err()
            });
            let mut cache = home.cache();
            let paths = (0..200).map(|index| home.places.projects.join(format!("one/s{index:04}.jsonl")));
            let kept = paths
                .filter(|path| cache.get(path, Stamp::of(path).unwrap()).is_some())
                .count();
            if cancelled && (1..200).contains(&kept) {
                return;
            }
            wait = if kept == 0 { wait * 3 / 2 } else { wait / 2 };
        }
        panic!("it was never cancelled between two transcripts, or kept nothing");
    }
}
