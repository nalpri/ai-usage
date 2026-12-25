//! What a collection of Claude Code could not do. A source shows only a few warnings, so what is missing comes first, then
//! what was dropped, and last what costs nothing but time.

use super::lineage::Lineage;
use super::transcript::{Transcript, UnknownTypes};
use crate::cache::CacheTrouble;
use crate::input::{HistoryError, NewestFiles};
use crate::warning::CollectionWarning;

/// The records that were not read, of the copies that count.
#[derive(Default)]
pub(super) struct Lost {
    cut_files: u64,
    refused_usages: u64,
    unreadable_lines: u64,
    oversized_lines: u64,
    unsound_skills: u64,
    pub(super) has_more_skills: bool,
    unknown: UnknownTypes,
}

impl Lost {
    pub(super) fn add(&mut self, transcript: &Transcript) {
        self.cut_files += u64::from(transcript.is_cut);
        self.refused_usages += transcript.refused_usages;
        self.unreadable_lines += transcript.unreadable_lines;
        self.oversized_lines += transcript.oversized_lines;
        self.unsound_skills += transcript.skills.rejected;
        self.has_more_skills |= transcript.skills.is_cut;
        self.unknown.add(&transcript.unknown_types);
    }

    /// The calls of a Skill that make no sense, and the lines that may have held one.
    pub(super) const fn refused_skills(&self) -> u64 {
        self.unreadable_lines + self.unsound_skills
    }
}

/// The Sessions of which a better copy may be in a file that was not read.
#[derive(Clone, Copy, Default)]
pub(super) struct Withheld {
    pub(super) omitted: u64,
    pub(super) unreadable: u64,
}

pub(super) struct Told<'pass> {
    pub(super) files: &'pass NewestFiles,
    pub(super) failures: &'pass [HistoryError],
    pub(super) withheld: Withheld,
    pub(super) lost: &'pass Lost,
    pub(super) lineage: &'pass Lineage,
    pub(super) cache_trouble: Option<CacheTrouble>,
    pub(super) retention: Option<CollectionWarning>,
}

impl Told<'_> {
    pub(super) fn warnings(self) -> Vec<CollectionWarning> {
        let Self {
            files,
            failures,
            withheld,
            lost,
            lineage,
            cache_trouble,
            retention,
        } = self;
        let first_failure = failures.first().map(HistoryError::to_string).unwrap_or_default();
        let read = format!("the {} files that changed last were read", files.paths.len());
        let unknown = format!("of types that are not known: {}", lost.unknown.names.join(", "));
        let warnings = [
            rejected("unreadableHistoryFile", failures.len() as u64, &first_failure)
                .map(|warning| holding(warning, withheld.unreadable)),
            rejected("historyFileBudget", files.omitted.len() as u64, &read)
                .map(|warning| holding(warning, withheld.omitted)),
            rejected(
                "historyRecordBudget",
                lost.cut_files,
                "the first records of each file were read",
            ),
            rejected("metricValidation", lost.refused_usages, "usage that makes no sense"),
            rejected(
                "skillObservationValidation",
                lost.refused_skills(),
                "lines that hold no JSON object, or calls of a Skill that make no sense",
            ),
            rejected(
                "oversizedHistoryLine",
                lost.oversized_lines,
                "longer than a record may be",
            ),
            lost.has_more_skills.then(|| CollectionWarning {
                operation: "skillObservationTruncated",
                detail: "a transcript has more calls of Skills, or more records, than are read".to_owned(),
                ..CollectionWarning::default()
            }),
            affected(
                "claude.lineage-partial",
                lineage.incomplete,
                "they may have started more Sessions",
            ),
            affected(
                "claude.lineage-unresolved",
                lineage.unresolved,
                "a parent or a child was not collected",
            ),
            affected(
                "claude.lineage-conflict",
                lineage.conflicting,
                "several parents, or none that can be",
            ),
            cache_trouble.map(|trouble| CollectionWarning {
                operation: match trouble {
                    CacheTrouble::Unreadable => "collectionCache.unreadable",
                    CacheTrouble::Unmade | CacheTrouble::Unwritable => "collectionCache.unwritable",
                },
                detail: "every file may be read again".to_owned(),
                ..CollectionWarning::default()
            }),
            rejected("unrecognizedRecordType", lost.unknown.records, &unknown),
            retention,
        ];
        warnings.into_iter().flatten().collect()
    }
}

fn rejected(operation: &'static str, records: u64, detail: &str) -> Option<CollectionWarning> {
    (records > 0).then(|| CollectionWarning {
        operation,
        rejected_records: Some(records),
        detail: detail.to_owned(),
        ..CollectionWarning::default()
    })
}

fn affected(operation: &'static str, sessions: usize, detail: &str) -> Option<CollectionWarning> {
    (sessions > 0).then(|| CollectionWarning {
        operation,
        affected_sessions: Some(sessions as u64),
        detail: detail.to_owned(),
        ..CollectionWarning::default()
    })
}

fn holding(warning: CollectionWarning, sessions: u64) -> CollectionWarning {
    CollectionWarning {
        withheld_sessions: (sessions > 0).then_some(sessions),
        ..warning
    }
}
