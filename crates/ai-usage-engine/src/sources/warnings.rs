//! What a source says of a collection that missed something. The words of a collector may hold a path, so only its counts
//! and dates are told, each in a sentence of this module.

use ai_usage_control::source_control::{WARNINGS_OF_A_SOURCE, Warning};
use ai_usage_sources::warning::CollectionWarning;
use jiff::{SignedDuration, Timestamp};

const LARGEST_COUNT: u64 = 1_000_000;
/// Metrics that made no sense a longer time ago are history, whatever period a report shows.
const RECENT: SignedDuration = SignedDuration::from_hours(7 * 24);

/// Those that say something of all histories, not of one that was read. They come first, for a collector may have as many
/// others as a source shows.
const FIRST: [&str; 6] = [
    "claude.settings",
    super::desktop_sessions::WAKE_READ_FAILED,
    super::session_rows::LAUNCHES_REFUSED,
    super::session_rows::EMITTED_AND_RETIRED,
    super::session_rows::NOT_RETIRED,
    super::session_rows::NOT_SUPERSEDED,
];

/// The first warnings, as many as a source may have, about the source of this label.
pub(super) fn told(label: &str, warnings: impl IntoIterator<Item = CollectionWarning>, now: Timestamp) -> Vec<Warning> {
    let tell = |warning: CollectionWarning| {
        dated(&warning, now).unwrap_or_else(|| Warning {
            code: warning.operation.to_owned(),
            message: Some(sentence(label, &warning).unwrap_or_else(|| of_any(label, &warning))),
        })
    };
    let mut warnings: Vec<CollectionWarning> = warnings.into_iter().collect();
    // Both kinds keep their order.
    warnings.sort_by_key(|warning| !FIRST.contains(&warning.operation));
    warnings.into_iter().take(WARNINGS_OF_A_SOURCE).map(tell).collect()
}

/// A count that can be told: none at all is no count, and neither is one that nobody believes.
fn told_count(count: Option<u64>) -> Option<u64> {
    count.filter(|count| (1..=LARGEST_COUNT).contains(count))
}

/// For a sentence that is told without its count as well.
fn or_some(count: Option<u64>) -> String {
    count.map_or_else(|| "some".to_owned(), |count| count.to_string())
}

/// `None` when nothing is known to say of the operation, or when the count that it needs is missing.
fn sentence(label: &str, warning: &CollectionWarning) -> Option<String> {
    let affected = told_count(warning.affected_sessions);
    let rejected = told_count(warning.rejected_records);
    let withheld = told_count(warning.withheld_sessions).map_or_else(String::new, |sessions| {
        format!(" {sessions} session(s) were held back and keep their stored rows.")
    });
    Some(match warning.operation {
        "claude.lineage-conflict" => format!(
            "{label}: {} session(s) have conflicting lineage evidence; no ambiguous parent is added.",
            affected?
        ),
        "claude.lineage-partial" => format!(
            "{label}: {} session(s) have incomplete launch evidence; related sessions may be unlinked.",
            affected?
        ),
        "claude.lineage-unresolved" => format!(
            "{label}: {} session link(s) name a session absent from collected history; related work may be missing.",
            affected?
        ),
        "claude.settings" => {
            format!(
                "{label} history may be deleted by Claude Code's transcript retention; check cleanupPeriodDays in its settings."
            )
        }
        "claudeDesktopSessions.clamped" => format!(
            "{label} kept {} session file(s) with fields cut to the Work attention bounds.",
            rejected?
        ),
        "claudeDesktopSessions.invalidJson" => format!(
            "{label} rejected {} session file(s) that are not valid JSON.",
            rejected?
        ),
        "claudeDesktopSessions.notRegularFile" => format!(
            "{label} did not read {} registry item(s) that are not regular files.",
            rejected?
        ),
        "claudeDesktopSessions.oversized" => format!(
            "{label} did not read {} session file(s) larger than the file size bound.",
            rejected?
        ),
        "claudeDesktopSessions.rejectedFormat" => format!(
            "{label} rejected {} session file(s) that are not a valid session record.",
            rejected?
        ),
        "claudeDesktopSessions.truncated" => format!(
            "{label} read only part of the session registry; some session files may not have been read this pass."
        ),
        "claudeDesktopSessions.unreadable" => format!(
            "{label} could not read {} session file(s) or their modification time this pass.",
            rejected?
        ),
        super::desktop_sessions::WAKE_READ_FAILED => {
            "Claude Desktop sessions could not be read back after the import; every work fact producer was asked to read them itself.".to_owned()
        }
        "codex.threadMetadata" => {
            format!(
                "{label} could not read its thread metadata; parent, model, origin and title are missing this pass."
            )
        }
        "collectionCache.unreadable" => {
            format!(
                "{label} could not read its collection cache, so this pass read all its history again; usage is unaffected."
            )
        }
        "collectionCache.unwritable" => {
            format!(
                "{label} could not save its collection cache, so a later pass may read the same history again; usage is unaffected."
            )
        }
        "cursor.workspaceStorage" => {
            format!("{label} read only part of the workspace storage; some sessions carry no project.")
        }
        "cursorCsv.deferred" => {
            format!("{label} did not reconcile the usage export because the Cursor database could not be read.")
        }
        "cursorCsv.input" => format!("{label}: a configured usage export path does not exist."),
        "cursorCsv.sourceTurnsSkipped" => format!(
            "{label} did not record the source turns of {} row(s) above the per-row turn bound; an older export row holding those turns may count them a second time.",
            or_some(rejected)
        ),
        "cursorCsv.supersessionSkipped" => {
            format!("{label} skipped replacing export rows this pass; the older rows stay active.")
        }
        "deferredUsageOwnership" => {
            format!(
                "{label} held back {} child session(s) until their parent history can be read.",
                rejected?
            )
        }
        "historyFileBudget" => format!(
            "{label} read its most recently changed history files; {} older file(s) were left out this pass and their sessions keep their stored rows.{withheld}",
            rejected?
        ),
        "historyRecordBudget" => format!(
            "{label}: {} history file(s) exceed the record budget; their sessions are lower bounds.",
            rejected?
        ),
        super::session_rows::LAUNCHES_REFUSED => {
            format!(
                "{label}: the usage store refused the launch evidence of {} session(s); it was not stored this pass and usage is unaffected.",
                or_some(rejected)
            )
        }
        "malformedHistoryLine" => format!(
            "{label} dropped {} unreadable history record(s); the affected sessions are lower bounds.",
            rejected?
        ),
        "oversizedHistoryLine" => format!(
            "{label} dropped {} oversized history record(s); the affected sessions are lower bounds.",
            rejected?
        ),
        super::session_rows::EMITTED_AND_RETIRED => {
            format!(
                "{label} both collected and retired {} session(s) in one pass; they stay active.",
                rejected?
            )
        }
        super::session_rows::NOT_RETIRED => {
            format!(
                "The usage store refused to retire {} {label} session(s); they stay active.",
                rejected?
            )
        }
        super::session_rows::NOT_SUPERSEDED => format!(
            "The usage store refused {} {label} row replacement(s); the older rows stay active.",
            rejected?
        ),
        "skillObservationTruncated" => {
            format!("{label} read only part of the skill observations; their count is a lower bound.")
        }
        "skillObservationValidation" => format!(
            "{label} rejected {} malformed skill observation record(s); usage is unaffected.",
            rejected?
        ),
        "unlistedHistoryDirectory" => {
            format!("{label} could not list one history directory; the sessions there are missing from this pass.")
        }
        "unreadableHistoryFile" => format!(
            "{label} could not read {} history file(s); their sessions are missing from this pass.{withheld}",
            rejected?
        ),
        "unrecognizedRecordType" => format!(
            "{label} ignored {} history record(s) of a type or layout it does not recognize; nothing collected depends on them.",
            rejected?
        ),
        _ => return None,
    })
}

fn of_any(label: &str, warning: &CollectionWarning) -> String {
    told_count(warning.rejected_records).map_or_else(
        || format!("{label} completed with an incomplete or rejected local record."),
        |count| format!("{label} rejected {} as incomplete or malformed.", records(count)),
    )
}

fn records(count: u64) -> String {
    format!("{count} local {}", if count == 1 { "record" } else { "records" })
}

/// Metrics that make no sense, with the day of the last ones.
fn dated(warning: &CollectionWarning, now: Timestamp) -> Option<Warning> {
    if warning.operation != "metricValidation" {
        return None;
    }
    let rejected = told_count(warning.rejected_records)?;
    let sessions = warning
        .affected_sessions
        .filter(|sessions| (1..=rejected).contains(sessions))?;
    let last = Timestamp::from_millisecond(warning.last_observed_at?.ms()).ok()?;
    let age = now.duration_since(last);
    if age.is_negative() {
        return None;
    }
    let (code, historical, quiet) = if age > RECENT {
        (
            "historicalMetricValidation",
            "historical ",
            " No metric anomalies in the last 7 days.",
        )
    } else {
        ("metricValidation", "", "")
    };
    let have = if sessions == 1 { "session has" } else { "sessions have" };
    Some(Warning {
        code: code.to_owned(),
        message: Some(format!(
            "{sessions} {historical}{have} uncertain metrics ({}; latest occurrence: {}).{quiet}",
            records(rejected),
            last.strftime("%Y-%m-%d"),
        )),
    })
}

#[cfg(test)]
mod tests {
    use ai_usage_domain::instant::Instant;
    use serde::Deserialize;

    use super::*;

    #[derive(Deserialize)]
    struct Case {
        told: Vec<Told>,
        warnings: Vec<Collected>,
    }

    #[derive(Debug, Deserialize, PartialEq)]
    struct Told {
        code: String,
        message: Option<String>,
    }

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Collected {
        operation: String,
        rejected_records: Option<u64>,
        withheld_sessions: Option<u64>,
        affected_sessions: Option<u64>,
        last_observed_at: Option<Instant>,
    }

    #[test]
    fn warnings_are_told_as_the_typescript_engine_tells_them() {
        let cases: Vec<Case> = serde_json::from_str(include_str!("../../tests/golden/source-warnings.json")).unwrap();
        assert!(cases.len() > 80);
        for Case {
            told: expected,
            warnings,
        } in cases
        {
            let warnings = warnings.into_iter().map(|warning| CollectionWarning {
                operation: warning.operation.leak(),
                rejected_records: warning.rejected_records,
                withheld_sessions: warning.withheld_sessions,
                affected_sessions: warning.affected_sessions,
                last_observed_at: warning.last_observed_at,
                detail: "/a/path/that/nobody/is/told".to_owned(),
            });
            let now = "2026-07-15T10:00:00Z".parse().unwrap();
            let found = told("Codex sessions", warnings, now).into_iter().map(|warning| Told {
                code: warning.code,
                message: warning.message,
            });
            assert_eq!(found.collect::<Vec<_>>(), expected);
        }
    }
}
