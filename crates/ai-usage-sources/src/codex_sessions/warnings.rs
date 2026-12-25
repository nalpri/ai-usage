//! What a collection of Codex could not do. A source shows only a few warnings, so what is missing comes first, then what
//! was dropped, and last what costs nothing but time.

use std::path::Path;

use ai_usage_domain::instant::Instant;
use ai_usage_domain::skill_observation::Missed;

use super::Reading;
use super::files::ListedFiles;
use super::rollout::MAX_UNKNOWN_TYPES;
use crate::cache::CacheTrouble;
use crate::input::HistoryError;
use crate::warning::CollectionWarning;

/// The records that were not read, of all files.
#[derive(Default)]
pub(super) struct Lost {
    unreadable: u64,
    oversized: u64,
    unknown: u64,
    unknown_types: Vec<String>,
    refused_counters: u64,
    pub(super) skills_used: Missed,
    pub(super) skills_offered: Missed,
}

impl Lost {
    pub(super) fn of(readings: &[Reading]) -> Self {
        let mut lost = Self::default();
        for Reading { session, .. } in readings {
            lost.unreadable += session.unreadable_records;
            lost.oversized += session.oversized_records;
            lost.unknown += session.unknown_records;
            lost.refused_counters += session.refused_counters;
            lost.skills_used.add(session.skills.invocations);
            lost.skills_offered.add(session.skills.exposures);
            for name in &session.unknown_types {
                if lost.unknown_types.len() < MAX_UNKNOWN_TYPES && !lost.unknown_types.contains(name) {
                    lost.unknown_types.push(name.clone());
                }
            }
        }
        lost
    }
}

/// The Sessions with counters that make no sense.
pub(super) struct Refused {
    sessions: u64,
    last_at: Option<Instant>,
}

impl Refused {
    pub(super) fn of(readings: &[Reading]) -> Self {
        let sessions = readings.iter().map(|reading| &reading.session);
        let dates: Vec<Option<Instant>> = sessions
            .filter(|session| session.refused_counters > 0)
            .map(|session| session.last_refused_at)
            .collect();
        Self {
            sessions: count(dates.len()),
            // None at all rather than one that is too early.
            last_at: dates
                .iter()
                .all(Option::is_some)
                .then(|| dates.iter().max().copied().flatten())
                .flatten(),
        }
    }
}

/// The Sessions of which a better copy may be in a file that was not read.
#[derive(Clone, Copy, Default)]
pub(super) struct Withheld {
    pub(super) omitted: u64,
    pub(super) unreadable: u64,
}

pub(super) struct Told<'pass> {
    pub(super) files: &'pass ListedFiles,
    pub(super) archived_sessions: &'pass Path,
    pub(super) failures: &'pass [HistoryError],
    pub(super) withheld: Withheld,
    /// The Sessions whose work may be the one of another Session that was not read.
    pub(super) deferred: u64,
    pub(super) thread_failure: Option<&'pass HistoryError>,
    pub(super) lost: &'pass Lost,
    pub(super) refused: Refused,
    pub(super) cache_trouble: Option<CacheTrouble>,
}

impl Told<'_> {
    pub(super) fn warnings(&self) -> Vec<CollectionWarning> {
        let Self {
            files,
            lost,
            refused,
            withheld,
            ..
        } = self;
        let rejected = |operation, records: u64, detail: &dyn Fn() -> String| {
            (records > 0).then(|| CollectionWarning {
                operation,
                rejected_records: Some(records),
                detail: detail(),
                ..CollectionWarning::default()
            })
        };
        let held = |sessions: u64| (sessions > 0).then_some(sessions);
        let first_failure = || self.failures.first().map(HistoryError::to_string).unwrap_or_default();
        let unknown_types = || match lost.unknown_types.as_slice() {
            [] => String::new(),
            names => format!(" ({})", names.join(", ")),
        };
        let warnings = [
            rejected("unreadableHistoryFile", count(self.failures.len()), &first_failure).map(|warning| {
                CollectionWarning {
                    withheld_sessions: held(withheld.unreadable),
                    ..warning
                }
            }),
            rejected("historyFileBudget", count(files.omitted.len()), &|| {
                format!("the {} files that changed last were read", files.paths.len())
            })
            .map(|warning| CollectionWarning {
                withheld_sessions: held(withheld.omitted),
                ..warning
            }),
            files.archive_failure.as_ref().map(|failure| CollectionWarning {
                operation: "unlistedHistoryDirectory",
                detail: format!("{}: {failure}", self.archived_sessions.display()),
                ..CollectionWarning::default()
            }),
            rejected("deferredUsageOwnership", self.deferred, &|| {
                "the file of a Session they come from was not read".to_owned()
            }),
            self.thread_failure.map(|failure| CollectionWarning {
                operation: "codex.threadMetadata",
                detail: failure.to_string(),
                ..CollectionWarning::default()
            }),
            rejected("malformedHistoryLine", lost.unreadable, &|| {
                "no JSON object, or no date".to_owned()
            }),
            rejected("oversizedHistoryLine", lost.oversized, &|| {
                "longer than a record may be".to_owned()
            }),
            rejected("metricValidation", lost.refused_counters, &|| {
                "counters that make no sense".to_owned()
            })
            .map(|warning| CollectionWarning {
                affected_sessions: Some(refused.sessions),
                last_observed_at: refused.last_at,
                ..warning
            }),
            rejected(
                "skillObservationValidation",
                lost.skills_used.rejected + lost.skills_offered.rejected,
                &|| "what may tell of a Skill, and has no date or cannot be read".to_owned(),
            ),
            (lost.skills_used.is_cut || lost.skills_offered.is_cut).then(|| CollectionWarning {
                operation: "skillObservationTruncated",
                detail: "a file tells of more Skills than are read".to_owned(),
                ..CollectionWarning::default()
            }),
            self.cache_trouble.map(|trouble| CollectionWarning {
                operation: match trouble {
                    // The reference makes this one when it looks for what it holds, and the one of Claude Code when it saves it.
                    CacheTrouble::Unmade | CacheTrouble::Unreadable => "collectionCache.unreadable",
                    CacheTrouble::Unwritable => "collectionCache.unwritable",
                },
                detail: "every file may be read again".to_owned(),
                ..CollectionWarning::default()
            }),
            rejected("unrecognizedRecordType", lost.unknown, &|| {
                format!("records of a type that is not known{}", unknown_types())
            }),
        ];
        warnings.into_iter().flatten().collect()
    }
}

fn count(length: usize) -> u64 {
    u64::try_from(length).unwrap_or(u64::MAX)
}
