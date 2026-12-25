//! A report made from the rows of the store. The counterpart of `readUsageReportData` and of the projection in
//! `packages/usage-store/src/served-revision.ts`.
//!
//! The rows are larger than all the rest of the engine, so they are never all in memory. Each pass reads them one by one
//! and keeps a few numbers and names of each: the first pass makes the totals and the projects, and the later ones
//! make each served row again from what the first one found out.

mod analytics;
mod capture;
mod desktop_titles;
mod ranks;
mod rows;

use ai_usage_domain::instant::Instant;
use ai_usage_domain::lineage::{LineageFact, root_session_ids};
use ai_usage_domain::provenance::InvalidPrice;
use ai_usage_domain::served_row::{ProjectAssignment, ServedRow};
use ai_usage_domain::time_zone::ReportTimeZone;
use ai_usage_platform::time_zone;
use ai_usage_store::projects::{Projects, Sources};
use ai_usage_store::text_order::TextOrder;
use ai_usage_store::{StoreErrorReason, StoreFailure};
use jiff::Timestamp;
use rusqlite::Connection;
use serde::Serialize;
use serde_json::{Map, Number, Value, json};

use crate::served::{MAX_SESSIONS, ReportSettings};
use analytics::{Analytics, Names, SessionNumbers};
use capture::{Authority, StoredSession};
pub(crate) use desktop_titles::DesktopTitles;

/// A report whose rows are still in the store. It is only good for the transaction it was assembled in.
pub(crate) struct Report {
    /// The report without its rows.
    support: Map<String, Value>,
    /// In the order of the report: the last active one first.
    sessions: Vec<Session>,
    projects: Vec<ProjectAssignment>,
    titles: DesktopTitles,
    zone: ReportTimeZone,
}

/// What the first pass found out of a Session.
struct Session {
    rowid: i64,
    /// Its project, by its position.
    project: usize,
    root: Option<String>,
}

impl Report {
    pub(crate) fn assemble(
        store: &Connection,
        machine_id: &str,
        settings: &ReportSettings,
        now: Timestamp,
    ) -> Result<Self, StoreFailure> {
        let order = TextOrder::new()?;
        let mut names = Names::default();
        let mut sources = Sources::default();
        // Every Session tells where another one comes from, also one that the report leaves out.
        let mut lineage = Vec::new();
        let mut kept = Vec::new();
        let active = capture::active_sessions(store)?;
        // Reading so many takes seconds, and each change of the store would have them read again. A store with no more rows
        // than that has nothing to count.
        let may_be_too_many = u64::try_from(active.len()).is_ok_and(|rows| rows > MAX_SESSIONS);
        if may_be_too_many && capture::has_more_sessions_than(store, MAX_SESSIONS)? {
            return Err(too_many_sessions());
        }
        for rowid in active {
            let Some(StoredSession { row, authority }) = capture::read_checked(store, rowid, &order)? else {
                continue;
            };
            let project = sources
                .add(&row, authority == Authority::LocalObserved)
                .map_err(invalid_price)?;
            lineage.push(LineageFact::from(&row.source));
            if row.token_total() == 0 && row.usage_unavailable != Some(true) {
                continue;
            }
            require_room(kept.len())?;
            let numbers = SessionNumbers::of(&row, &mut names).map_err(invalid_price)?;
            kept.push((rowid, project, lineage.len() - 1, numbers));
        }
        let roots = root_session_ids(&lineage);
        kept.sort_by_key(|(_, _, _, numbers)| std::cmp::Reverse(numbers.active_at.map_or(0, Instant::ms)));
        let (sessions, numbers): (Vec<Session>, Vec<SessionNumbers>) = kept
            .into_iter()
            .map(|(rowid, project, position, numbers)| {
                let root = roots.get(position).copied().flatten().map(str::to_owned);
                (Session { rowid, project, root }, numbers)
            })
            .unzip();
        drop(roots);
        drop(lineage);

        // Days and hours are told on the clocks of this host.
        let zone = ReportTimeZone::of_host(&time_zone::of_host());
        let generated_at = format!("{now:.3}");
        let projects = Projects::of(
            sources,
            &settings.project_groups,
            settings.group_configs(),
            &settings.project_aliases,
            &order,
        );
        let analytics = Analytics::of(&numbers, &names, instant_of(now)?);
        let (analytics, projects_in_report) = (json_of(&analytics)?, json_of(&projects.projects)?);
        require_known_totals(&analytics)?;
        require_known_totals(&projects_in_report)?;
        let mut support = Map::from_iter([
            ("generatedAt".to_owned(), Value::from(generated_at.as_str())),
            (
                "filters".to_owned(),
                json!({"since": null, "project": null, "limit": null, "minTokens": 1, "sort": "date"}),
            ),
            ("timeZone".to_owned(), Value::from(zone.name())),
            ("omittedRows".to_owned(), Value::from(0)),
            ("analytics".to_owned(), analytics),
            ("projectGroups".to_owned(), projects_in_report),
            ("projectGroupConfigs".to_owned(), settings.group_configs().clone()),
        ]);
        if !projects.warnings.is_empty() {
            support.insert("warnings".to_owned(), Value::Array(projects.warnings));
        }
        let freshness = capture::machine_freshness(store, &generated_at)?;
        support.insert("machineFreshness".to_owned(), freshness);
        if let Some(status) = capture::provider_status(store, machine_id, &generated_at)? {
            support.insert("datasets".to_owned(), json!({"providerStatus": status}));
        }
        Ok(Self {
            support,
            sessions,
            projects: projects.assignments,
            titles: DesktopTitles::read(store)?,
            zone,
        })
    }

    pub(crate) fn support(&self) -> &Map<String, Value> {
        &self.support
    }

    pub(crate) fn desktop_titles_skipped(&self) -> u64 {
        self.titles.skipped
    }

    /// Reads the rows in the order of the report.
    pub(crate) fn read_rows(
        &self,
        store: &Connection,
        mut read: impl FnMut(&ServedRow, Authority) -> Result<(), StoreFailure>,
    ) -> Result<(), StoreFailure> {
        for session in &self.sessions {
            let (row, authority) = self.serve(store, session)?;
            read(&row, authority)?;
        }
        Ok(())
    }

    fn serve(&self, store: &Connection, session: &Session) -> Result<(ServedRow, Authority), StoreFailure> {
        let StoredSession { mut row, authority } = capture::read_again(store, session.rowid)?;
        self.titles.name(&mut row);
        let project = self.projects.get(session.project).cloned().unwrap_or_default();
        let served = ServedRow {
            root_source_session_id: session.root.clone(),
            project: ProjectAssignment {
                raw: row.project.clone(),
                ..project
            },
            row,
        };
        Ok((served, authority))
    }
}

/// A report above the bound is refused before it is made. Only other rows can change that.
fn require_room(sessions: usize) -> Result<(), StoreFailure> {
    if u64::try_from(sessions).is_ok_and(|sessions| sessions < MAX_SESSIONS) {
        return Ok(());
    }
    Err(too_many_sessions())
}

fn too_many_sessions() -> StoreFailure {
    StoreFailure::stated(
        StoreErrorReason::InvalidInput,
        format!("The store has more than the {MAX_SESSIONS} Sessions a report can have"),
    )
}

/// The totals of a report that are costs, or come from one. The other ones are counts.
const AMOUNTS: [&str; 10] = [
    "averageDurationMs",
    "cacheHitPct",
    "cost",
    "costPer100Lines",
    "costPerSession",
    "costPercent",
    "costSum",
    "meanCost",
    "medianCost",
    "totalCost",
];

/// The amounts that a report may not know: what they are divided by, or their middle, is not there.
const MAY_BE_UNKNOWN: [&str; 4] = ["averageDurationMs", "costPer100Lines", "costPerSession", "medianCost"];

/// The largest whole number that JSON readers tell from the next one.
const MAX_EXACT_TOTAL: f64 = 9_007_199_254_740_991.0;

/// Readers refuse a whole report for one count that is not exact, and the durations of a harness may have fractions. They
/// refuse it as well for a sum of costs that is larger than any number, which JSON writes as a null. The report that is
/// current stays then.
fn require_known_totals(part: &Value) -> Result<(), StoreFailure> {
    match part {
        Value::Array(parts) => parts.iter().try_for_each(require_known_totals),
        Value::Object(members) => members.iter().try_for_each(|(name, value)| {
            let is_exact = |total: &Number| {
                let total = total.as_f64();
                total.is_some_and(|total| total.fract() == 0.0 && (0.0..=MAX_EXACT_TOTAL).contains(&total))
            };
            match value {
                // As with too many Sessions, only other rows can change that.
                Value::Number(total)
                    if !AMOUNTS.contains(&name.as_str()) && total.as_f64().is_some_and(|total| total > MAX_EXACT_TOTAL) =>
                {
                    Err(StoreFailure::stated(
                        StoreErrorReason::InvalidInput,
                        format!("The Sessions of the store add up to more than the {MAX_EXACT_TOTAL} that a count of a report can be"),
                    ))
                }
                Value::Number(total) if !AMOUNTS.contains(&name.as_str()) && !is_exact(total) => Err(
                    StoreFailure::corrupt(format!("The report cannot tell its {name}: {total} is no exact count")),
                ),
                Value::Null if !MAY_BE_UNKNOWN.contains(&name.as_str()) => Err(StoreFailure::corrupt(format!(
                    "The report cannot tell its {name}: it is no finite number"
                ))),
                Value::Null | Value::Bool(_) | Value::Number(_) | Value::String(_) => Ok(()),
                Value::Array(_) | Value::Object(_) => require_known_totals(value),
            }
        }),
        Value::Null | Value::Bool(_) | Value::Number(_) | Value::String(_) => Ok(()),
    }
}

fn instant_of(now: Timestamp) -> Result<Instant, StoreFailure> {
    Instant::from_ms(now.as_millisecond()).ok_or_else(|| StoreFailure::corrupt("The date of the report is no date"))
}

fn json_of(part: &impl Serialize) -> Result<Value, StoreFailure> {
    serde_json::to_value(part).map_err(|_| StoreFailure::corrupt("A part of the report is no JSON"))
}

/// Of a row that was checked, whose numbers are all exact.
fn invalid_price(error: InvalidPrice) -> StoreFailure {
    StoreFailure::corrupt(error.to_string())
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used, reason = "a test fails on what it did not expect")]

    use ai_usage_config::config::Config;
    use ai_usage_platform::clock::Clock;
    use ai_usage_store::StoreError;
    use rusqlite::params;
    use tempfile::TempDir;

    use super::*;
    use crate::StoreWriter;

    /// Adds rows that cannot be read, so that only their columns can say anything of them.
    fn add(writer: &mut StoreWriter, key: &str, number: u32, columns: (&str, i64, bool), json: &str) {
        let (status, tokens, is_whole) = columns;
        let added: Result<(), StoreError> = writer.transaction("test", |store| {
            store.execute(
                "WITH RECURSIVE numbers (number) AS (
                   SELECT 1 UNION ALL SELECT number + 1 FROM numbers WHERE number < ?1
                 )
                 INSERT INTO usage_rows (
                   origin_machine_id, harness_key, source_fingerprint, row_key, content_hash, row_json, status, project,
                   model, token_total, first_seen_at, last_seen_at, updated_at
                 )
                 SELECT 'machine-one', 'codex', '', ?2 || number, '', ?3, ?4, '', '', ?5, '', '', '' FROM numbers",
                params![number, key, json, status, tokens],
            )?;
            // The trigger of a new row takes it back.
            let whole = "UPDATE usage_rows SET fleet_metadata_valid = ? WHERE row_key LIKE ? || '%'";
            store.execute(whole, params![is_whole, key])?;
            Ok(())
        });
        added.unwrap();
    }

    fn has_more_than(writer: &mut StoreWriter, most: u64) -> bool {
        let counted = writer.transaction("test", |store| capture::has_more_sessions_than(store, most));
        counted.unwrap()
    }

    #[test]
    fn the_sessions_of_a_report_are_counted_without_their_rows() {
        let directory = TempDir::new().unwrap();
        let clock = Clock::from_environment().unwrap();
        let mut writer = StoreWriter::open(&directory.path().join("usage.sqlite"), &clock).unwrap();
        for (key, columns, json) in [
            ("superseded", ("superseded", 1, true), "{}"),
            ("deleted", ("deleted", 1, true), "{}"),
            ("damaged", ("active", 1, false), "{}"),
            ("empty", ("active", 0, true), "{}"),
            ("empty-and-told", ("active", 0, true), r#"{"usageUnavailable":false}"#),
            ("empty-and-damaged", ("active", 0, true), "{"),
        ] {
            add(&mut writer, key, 1, columns, json);
            assert!(!has_more_than(&mut writer, 0), "{key}");
        }
        add(&mut writer, "used", 1, ("active", 1, true), "{");
        assert!(has_more_than(&mut writer, 0));
        assert!(!has_more_than(&mut writer, 1));
        add(
            &mut writer,
            "unknown",
            1,
            ("active", 0, true),
            r#"{"usageUnavailable":true}"#,
        );
        assert!(has_more_than(&mut writer, 1));
        assert!(!has_more_than(&mut writer, 2));
    }

    #[test]
    fn too_many_sessions_are_refused_before_one_is_read() {
        let directory = TempDir::new().unwrap();
        let clock = Clock::from_environment().unwrap();
        let mut writer = StoreWriter::open(&directory.path().join("usage.sqlite"), &clock).unwrap();
        let settings = ReportSettings::of(&Config::default());
        let assemble = |writer: &mut StoreWriter| {
            writer.transaction("test", |store| {
                Report::assemble(store, "machine-one", &settings, Timestamp::UNIX_EPOCH)
                    .map(|report| report.sessions.len())
            })
        };
        add(&mut writer, "many", 50_000, ("active", 1, true), "{}");
        assert_eq!(assemble(&mut writer).unwrap(), 0);
        add(&mut writer, "one", 1, ("active", 1, true), "{}");
        assert_eq!(
            assemble(&mut writer).unwrap_err().reason(),
            StoreErrorReason::InvalidInput
        );
    }

    #[test]
    fn a_report_has_no_more_than_so_many_sessions() {
        // There is room for one more.
        require_room(49_999).unwrap();
        let refused = require_room(50_000).unwrap_err();
        assert_eq!(refused.reason_of_read(), StoreErrorReason::InvalidInput);
    }

    #[test]
    fn a_count_that_is_not_exact_and_a_sum_that_is_not_finite_are_refused() {
        let known = json!([{"cost": 0.5, "medianCost": null, "name": "1.5", "tokens": 9_007_199_254_740_991_u64}]);
        require_known_totals(&known).unwrap();
        for part in [
            json!({"analytics": [{"durationMs": 1.5}]}),
            json!({"tokens": -1}),
            json!({"byHarness": [{"costSum": f64::INFINITY}]}),
        ] {
            let refused = require_known_totals(&part).unwrap_err();
            assert_eq!(refused.reason_of_read(), StoreErrorReason::Corrupt, "{part}");
        }
        // Nothing is damaged, and whoever has these rows has to know.
        let refused = require_known_totals(&json!([{"tokens": 9_007_199_254_740_992_u64}])).unwrap_err();
        assert_eq!(refused.reason_of_read(), StoreErrorReason::InvalidInput);
    }
}
