//! Read invocations first. A single catalogue can otherwise crowd out months of use.

use std::borrow::Cow;
use std::collections::{BTreeSet, HashSet};

use ai_usage_domain::instant::Instant;
use ai_usage_domain::quota::instant::instant_ms_in;
use ai_usage_domain::skill_observation::evidence::{Collection, PRODUCERS, Refusals};
use ai_usage_domain::skill_observation::{Sighting, SkillObservation, Tier, bounded_name};
use ai_usage_domain::text::{trimmed, utf16_order};
use jiff::tz::TimeZone;
use rusqlite::types::{Value, ValueRef};
use rusqlite::{Connection, Row, params_from_iter};
use serde::ser::SerializeStruct as _;
use serde::{Deserialize, Serialize, Serializer};

use crate::served::{optional_text, text};
use crate::{StoreError, StoreErrorReason, StoreFailure, StoreSnapshot};

const MAX_ROWS: usize = 50_000;
const MAX_PRODUCERS: usize = 64;
/// Includes the time the client can keep the answer.
const PROOF_MS: i64 = 5 * 60 * 1000;

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Query {
    pub machine_id: Option<String>,
    pub harness_key: Option<String>,
    pub skill_name: Option<String>,
    pub tier: Option<Tier>,
    pub from: Option<String>,
    pub to: Option<String>,
    pub maximum_observations: Option<usize>,
    /// Without a roster, check the producers of the rows themselves.
    pub expected_producer_harness_keys: Option<Vec<String>>,
    pub incomplete_producer_harness_keys: Option<Vec<String>>,
    pub minimum_producer_collected_at: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Page {
    #[serde(flatten)]
    pub collection: Collection,
    pub invocation_truncated: bool,
    pub observations: Vec<Stored>,
    pub producer_completeness_missing: bool,
    pub producer_proof_valid_until: Option<Instant>,
    pub refused_rows: Refusals,
    pub skipped: usize,
    pub truncated: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Stored {
    pub first_observed_at: String,
    pub id: i64,
    pub last_observed_at: String,
    pub machine_id: String,
    pub observation: Observation,
}

/// A history names no harness itself. The store supplies it.
#[derive(Debug)]
pub struct Observation {
    pub harness_key: String,
    pub sighting: SkillObservation,
}

impl Serialize for Observation {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let row = &self.sighting;
        let mut object = serializer.serialize_struct("Observation", 10)?;
        object.serialize_field("argsPresent", &row.has_arguments)?;
        object.serialize_field("harnessKey", &self.harness_key)?;
        object.serialize_field("observationKey", &row.key)?;
        object.serialize_field("observedAt", &row.at)?;
        object.serialize_field("projectPath", &row.project_path)?;
        object.serialize_field("resolvedPath", &row.resolved_path)?;
        object.serialize_field("sessionId", &row.session_id)?;
        object.serialize_field("skillName", &row.skill)?;
        object.serialize_field("success", &row.has_succeeded)?;
        object.serialize_field("tier", &row.tier)?;
        object.end()
    }
}

fn invalid() -> StoreFailure {
    StoreFailure::stated(
        StoreErrorReason::InvalidInput,
        "Skill observation query bounds, producer freshness, or producer roster are invalid",
    )
}

fn roster(keys: &[String]) -> Result<BTreeSet<&str>, StoreFailure> {
    if keys.len() > MAX_PRODUCERS {
        return Err(invalid());
    }
    let mut seen = BTreeSet::new();
    for key in keys {
        let key = trimmed(key);
        if !PRODUCERS.contains(&key) || !seen.insert(key) {
            return Err(invalid());
        }
    }
    Ok(seen)
}

struct Producers<'a> {
    expected: Option<BTreeSet<&'a str>>,
    disabled: BTreeSet<&'a str>,
    minimum: Option<String>,
    valid_until: Option<Instant>,
}

fn instant(text: &str, zone: &TimeZone) -> Option<Instant> {
    Instant::from_ms(instant_ms_in(text, zone)?)
}

impl<'a> Producers<'a> {
    fn for_query(query: &'a Query, zone: &TimeZone) -> Result<Self, StoreFailure> {
        let mut expected = query
            .expected_producer_harness_keys
            .as_deref()
            .map(roster)
            .transpose()?;
        let mut disabled = BTreeSet::new();
        if let Some(keys) = &query.incomplete_producer_harness_keys {
            disabled = roster(keys)?;
            if !disabled.is_subset(expected.as_ref().ok_or_else(invalid)?) {
                return Err(invalid());
            }
        }
        if let Some(keys) = &mut expected {
            if !keys.is_empty() && query.machine_id.is_none() {
                return Err(invalid());
            }
            if let Some(key) = query.harness_key.as_deref() {
                if PRODUCERS.contains(&key) && !keys.contains(key) {
                    return Err(invalid());
                }
                keys.retain(|other| *other == key);
                disabled.retain(|other| *other == key);
            }
        }
        let (minimum, valid_until) = match &query.minimum_producer_collected_at {
            None => (None, None),
            Some(text) => {
                let from = instant(text, zone).ok_or_else(invalid)?;
                let until = Instant::from_ms(from.ms() + PROOF_MS).ok_or_else(invalid)?;
                (Some(from.to_string()), Some(until))
            }
        };
        Ok(Self {
            expected,
            disabled,
            minimum,
            valid_until,
        })
    }
}

/// Keep the predicates separate so SQLite can choose the index for this particular scope.
#[derive(Default)]
struct Select {
    clauses: Vec<String>,
    values: Vec<Value>,
}

impl Select {
    fn filter(&mut self, clause: &str, value: &Option<String>) {
        if let Some(text) = value {
            self.clauses.push(clause.to_owned());
            self.values.push(text.clone().into());
        }
    }

    fn scope(&mut self, query: &Query) {
        self.filter("harness_key = ?", &query.harness_key);
        self.filter("machine_id = ?", &query.machine_id);
    }

    fn finish(mut self, select: &str, order: &str, limit: usize) -> Result<(String, Vec<Value>), StoreFailure> {
        let mut sql = select.to_owned();
        if !self.clauses.is_empty() {
            sql.push_str(" WHERE ");
            sql.push_str(&self.clauses.join(" AND "));
        }
        sql.push_str(order);
        self.values
            .push(i64::try_from(limit + 1).map_err(|_| invalid())?.into());
        Ok((sql, self.values))
    }
}

#[derive(Clone, Copy)]
enum Group {
    Invocations,
    Exposures,
    Only(Tier),
}

fn observations(query: &Query, group: Group, limit: usize) -> Result<(String, Vec<Value>), StoreFailure> {
    let mut select = Select::default();
    select.filter("skill_name = ?", &query.skill_name);
    select.scope(query);
    select.filter("observed_at >= ?", &query.from);
    select.filter("observed_at <= ?", &query.to);
    match group {
        Group::Invocations => {
            select.clauses.push("tier IN (?, ?)".to_owned());
            for tier in [Tier::Declared, Tier::Inferred] {
                select.values.push(tier.as_str().to_owned().into());
            }
        }
        Group::Exposures => select.clauses.push("tier = 'exposed'".to_owned()),
        Group::Only(tier) => {
            select.clauses.push("tier = ?".to_owned());
            select.values.push(tier.as_str().to_owned().into());
        }
    }
    select.finish(
        "SELECT * FROM skill_observations",
        " ORDER BY observed_at DESC, id DESC LIMIT ?",
        limit,
    )
}

fn states(query: &Query, producers: &Producers<'_>, limit: usize) -> Result<(String, Vec<Value>), StoreFailure> {
    let mut select = Select::default();
    select.scope(query);
    if let Some(keys) = &producers.expected {
        let parameters = vec!["?"; keys.len()].join(", ");
        select.clauses.push(format!("harness_key IN ({parameters})"));
        select
            .values
            .extend(keys.iter().map(|key| Value::Text((*key).to_owned())));
    }
    select.finish(
        "SELECT machine_id, harness_key, collected_at, invocation_truncated, invocation_rejected,
        exposure_truncated, exposure_rejected FROM skill_observation_collection_state",
        " ORDER BY machine_id, harness_key LIMIT ?",
        limit,
    )
}

fn boolean(row: &Row<'_>, name: &str) -> rusqlite::Result<Option<bool>> {
    Ok(match row.get_ref(name)? {
        ValueRef::Null => None,
        ValueRef::Integer(value) => Some(value == 1),
        ValueRef::Real(value) => Some(value == 1.0),
        ValueRef::Text(_) | ValueRef::Blob(_) => Some(false),
    })
}

/// A text, and an empty one in place of anything else. No producer and no date is empty, and the other columns that are read
/// so are passed on as they are.
fn text_or_empty(row: &Row<'_>, name: &str) -> String {
    text(row, name).map(Cow::into_owned).unwrap_or_default()
}

fn decode(row: &Row<'_>, tier: Tier, at: &str, zone: &TimeZone) -> Option<Stored> {
    let harness_key = bounded_name(&text(row, "harness_key").ok()?)?;
    let sighting = Sighting {
        session_id: &text(row, "session_id").ok()?,
        tier,
        key: &text(row, "observation_key").ok()?,
        skill: &text(row, "skill_name").ok()?,
        at: instant(at, zone)?,
        project_path: optional_text(row, "project_path").ok()?.as_deref(),
        resolved_path: optional_text(row, "resolved_path").ok()?.as_deref(),
        has_arguments: boolean(row, "args_present").ok()?,
        has_succeeded: boolean(row, "success").ok()?,
    }
    .observation()?;
    Some(Stored {
        first_observed_at: text_or_empty(row, "first_observed_at"),
        id: row.get("id").ok()?,
        last_observed_at: text_or_empty(row, "last_observed_at"),
        machine_id: text_or_empty(row, "machine_id"),
        observation: Observation { harness_key, sighting },
    })
}

/// The machine and the producer. A machine that is no text has none.
type Pair = (Option<String>, String);

#[derive(Default)]
struct Read {
    /// The two pages are ordered by the stored text, before dates are normalized.
    rows: Vec<(String, Stored)>,
    refused: Refusals,
    /// Legacy imports may lack a producer answer, even for a row we cannot decode.
    pairs: HashSet<Pair>,
}

impl Read {
    fn group(
        &mut self,
        store: &Connection,
        query: &Query,
        zone: &TimeZone,
        group: Group,
        limit: usize,
    ) -> Result<bool, StoreFailure> {
        let (sql, values) = observations(query, group, limit)?;
        let mut statement = store.prepare(&sql)?;
        let mut rows = statement.query(params_from_iter(values))?;
        for _ in 0..limit {
            let Some(row) = rows.next()? else { return Ok(false) };
            if query.expected_producer_harness_keys.is_none()
                && let key = text_or_empty(row, "harness_key")
                && PRODUCERS.contains(&key.as_str())
            {
                self.pairs
                    .insert((text(row, "machine_id").ok().map(Cow::into_owned), key));
            }
            let tier = row.get_ref("tier")?.as_str().ok().and_then(|key| {
                Tier::deserialize(serde::de::value::StrDeserializer::<serde::de::value::Error>::new(key)).ok()
            });
            let at = text_or_empty(row, "observed_at");
            if let Some(stored) = tier.and_then(|tier| decode(row, tier, &at, zone)) {
                self.rows.push((at, stored));
            } else {
                self.refused.refuse(tier);
            }
        }
        // Even a zero budget asks whether there was anything left to read.
        Ok(rows.next()?.is_some())
    }
}

/// Whether a pass lost something. A count that is no whole number may hide a loss, also where TypeScript takes it for none.
fn is_incomplete(row: &Row<'_>, truncated: &str, rejected: &str) -> bool {
    let is_none = |name| row.get_ref(name).is_ok_and(|value| value == ValueRef::Integer(0));
    !(is_none(truncated) && is_none(rejected))
}

fn collection(
    store: &Connection,
    query: &Query,
    producers: &Producers<'_>,
    pairs: &HashSet<Pair>,
    zone: &TimeZone,
) -> Result<(Collection, bool), StoreFailure> {
    let limit = producers.expected.as_ref().map_or(MAX_PRODUCERS, BTreeSet::len);
    if limit == 0 {
        return Ok((Collection::default(), false));
    }
    let (sql, values) = states(query, producers, limit)?;
    let mut statement = store.prepare(&sql)?;
    let mut rows = statement.query(params_from_iter(values))?;
    let mut usable = HashSet::new();
    let mut exposure = BTreeSet::new();
    let mut invocation = BTreeSet::new();
    let mut missing = !producers.disabled.is_empty();
    for _ in 0..limit {
        let Some(row) = rows.next()? else { break };
        let key = text_or_empty(row, "harness_key");
        if !PRODUCERS.contains(&key.as_str()) {
            continue;
        }
        if is_incomplete(row, "exposure_truncated", "exposure_rejected") {
            exposure.insert(key.clone());
        }
        if is_incomplete(row, "invocation_truncated", "invocation_rejected") {
            invocation.insert(key.clone());
        }
        let current = producers.minimum.as_ref().is_none_or(|minimum| {
            instant(&text_or_empty(row, "collected_at"), zone).is_some_and(|at| at.to_string() >= *minimum)
        });
        match text(row, "machine_id") {
            Ok(machine) if current && !producers.disabled.contains(key.as_str()) => {
                usable.insert((Some(machine.into_owned()), key));
            }
            // Of an unknown machine, too: it vouches for no other one.
            Ok(_) | Err(_) => missing = true,
        }
    }
    missing |= rows.next()?.is_some();
    let scoped = if let Some(expected) = &producers.expected {
        // The query fixed the machine and the primary key admits one answer per producer.
        missing |= usable.len() != expected.len();
        expected.clone()
    } else {
        let scoped: BTreeSet<_> = PRODUCERS
            .into_iter()
            .filter(|key| query.harness_key.as_deref().is_none_or(|filter| filter == *key))
            .collect();
        missing = !scoped.is_empty() && (missing || usable.is_empty() || !pairs.is_subset(&usable));
        scoped
    };
    if missing {
        exposure.extend(scoped.iter().copied().map(str::to_owned));
        invocation.extend(scoped.into_iter().map(str::to_owned));
    }
    Ok((
        Collection {
            collection_exposure_incomplete: missing || !exposure.is_empty(),
            collection_exposure_incomplete_harness_keys: exposure.into_iter().collect(),
            collection_invocation_incomplete: missing || !invocation.is_empty(),
            collection_invocation_incomplete_harness_keys: invocation.into_iter().collect(),
        },
        missing,
    ))
}

pub fn page(snapshot: &StoreSnapshot, query: &Query, zone: &TimeZone) -> Result<Page, StoreError> {
    snapshot.read("querySkillObservations", |store| {
        let maximum = query.maximum_observations.unwrap_or(MAX_ROWS);
        if !(1..=MAX_ROWS).contains(&maximum) {
            return Err(invalid());
        }
        let producers = Producers::for_query(query, zone)?;
        let mut read = Read::default();
        let (truncated, invocation_truncated) = if let Some(tier) = query.tier {
            let cut = read.group(store, query, zone, Group::Only(tier), maximum)?;
            (cut, cut && tier.is_invocation())
        } else {
            let used = read.group(store, query, zone, Group::Invocations, maximum)?;
            let remaining = maximum - read.rows.len() - read.refused.count();
            let offered = read.group(store, query, zone, Group::Exposures, remaining)?;
            read.rows
                .sort_by(|(a, left), (b, right)| utf16_order(b, a).then_with(|| right.id.cmp(&left.id)));
            (used || offered, used)
        };
        let (collection, missing) = collection(store, query, &producers, &read.pairs, zone)?;
        Ok(Page {
            collection,
            invocation_truncated,
            observations: read.rows.into_iter().map(|(_, row)| row).collect(),
            producer_completeness_missing: missing,
            producer_proof_valid_until: producers.valid_until,
            refused_rows: read.refused,
            skipped: read.refused.count(),
            truncated,
        })
    })
}

#[cfg(test)]
mod tests {
    use ai_usage_platform::clock::Clock;
    use ai_usage_store_writer::StoreWriter;
    use serde_json::json;
    use tempfile::TempDir;

    use super::*;

    fn store(sql: &str) -> (TempDir, StoreSnapshot) {
        let home = TempDir::new().unwrap();
        let path = home.path().join("store.sqlite");
        let mut writer = StoreWriter::open(&path, &Clock::from_environment().unwrap()).unwrap();
        writer.transaction("fixture", |db| Ok(db.execute_batch(sql)?)).unwrap();
        (home, StoreSnapshot::open(&path).unwrap())
    }

    #[test]
    fn the_three_local_reads_use_the_same_indexes_as_typescript() {
        let (_home, snapshot) = store("");
        let query = Query {
            machine_id: Some("one".into()),
            expected_producer_harness_keys: Some(PRODUCERS.map(str::to_owned).into()),
            ..Query::default()
        };
        let producers = Producers::for_query(&query, &TimeZone::UTC).unwrap();
        let plans: Vec<Vec<String>> = serde_json::from_str(include_str!("../tests/golden/skill-plans.json")).unwrap();
        let reads = [
            observations(&query, Group::Invocations, 100).unwrap(),
            observations(&query, Group::Exposures, 97).unwrap(),
            states(&query, &producers, 3).unwrap(),
        ];
        assert_eq!(plans.len(), reads.len());
        snapshot
            .read("plan", |db| {
                for ((sql, values), expected) in reads.into_iter().zip(plans) {
                    let mut statement = db.prepare(&format!("EXPLAIN QUERY PLAN {sql}"))?;
                    let rows = statement.query_map(params_from_iter(values), |row| row.get::<_, String>(3))?;
                    let actual = rows.collect::<Result<Vec<_>, _>>()?;
                    assert_eq!(actual, expected);
                    assert!(
                        actual
                            .iter()
                            .any(|step| step.contains("USING INDEX") || step.contains("USING PRIMARY KEY"))
                    );
                }
                Ok(())
            })
            .unwrap();
    }

    #[test]
    fn invalid_bounds_and_rosters_are_refused_before_any_query() {
        let (_home, snapshot) = store("DROP TABLE skill_observations");
        for input in [
            json!({"maximumObservations":0}),
            json!({"maximumObservations":50001}),
            json!({"minimumProducerCollectedAt":"bad"}),
            json!({"minimumProducerCollectedAt":"+275760-09-13T00:00:00.000Z"}),
            json!({"expectedProducerHarnessKeys":["codex"]}),
            json!({"expectedProducerHarnessKeys":["cursor"],"machineId":"one"}),
            json!({"expectedProducerHarnessKeys":["codex"," codex "],"machineId":"one"}),
            json!({"expectedProducerHarnessKeys":["codex"],"machineId":"one","harnessKey":"claude"}),
            json!({"incompleteProducerHarnessKeys":[]}),
            json!({"expectedProducerHarnessKeys":["codex"],"machineId":"one","incompleteProducerHarnessKeys":["claude"]}),
            json!({"expectedProducerHarnessKeys":["codex"],"machineId":"one","incompleteProducerHarnessKeys":["codex","codex"]}),
        ] {
            let query = serde_json::from_value(input).unwrap();
            let error = page(&snapshot, &query, &TimeZone::UTC).unwrap_err();
            assert_eq!(error.reason(), StoreErrorReason::InvalidInput, "{query:?}");
        }
    }

    #[test]
    fn a_missing_table_does_not_make_an_empty_history() {
        for table in ["skill_observations", "skill_observation_collection_state"] {
            let (_home, snapshot) = store(&format!("DROP TABLE {table}"));
            let error = page(&snapshot, &Query::default(), &TimeZone::UTC).unwrap_err();
            assert_eq!(error.reason(), StoreErrorReason::StorageFailure);
            assert_eq!(error.operation(), "querySkillObservations");
        }
    }

    #[test]
    fn exactly_sixty_four_legacy_passes_fit_and_the_next_one_weakens_absence() {
        for count in [64, 65] {
            let (_home, snapshot) = store(&format!(
                "WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<{count})
                 INSERT INTO skill_observation_collection_state SELECT i,'codex',0,0,0,0,'2026-01-01' FROM n"
            ));
            let answer = page(&snapshot, &Query::default(), &TimeZone::UTC).unwrap();
            assert_eq!(answer.producer_completeness_missing, count == 65);
        }
    }

    #[test]
    fn both_dates_are_inclusive_and_only_the_named_skill_spends_the_budget() {
        let (_home, snapshot) = store(
            "INSERT INTO skill_observations VALUES
             (1,'codex','a','declared','m','s','1','2026-01-01',NULL,NULL,NULL,NULL,'first','last'),
             (2,'codex','a','declared','m','s','2','2026-01-02',NULL,NULL,NULL,NULL,'first','last'),
             (3,'codex','a','declared','m','s','3','2026-01-03',NULL,NULL,NULL,NULL,'first','last'),
             (4,'codex','A','declared','m','s','4','2026-01-02',NULL,NULL,NULL,NULL,'first','last'),
             (5,'codex','a','inferred','m','s','5','2026-01-02',NULL,NULL,NULL,NULL,'first','last');",
        );
        let query = Query {
            from: Some("2026-01-02".into()),
            to: Some("2026-01-02".into()),
            skill_name: Some("a".into()),
            tier: Some(Tier::Declared),
            maximum_observations: Some(1),
            ..Query::default()
        };
        let answer = page(&snapshot, &query, &TimeZone::UTC).unwrap();
        assert_eq!(answer.observations[0].id, 2);
        assert!(!answer.truncated);
        let both = Query { tier: None, ..query };
        let answer = page(&snapshot, &both, &TimeZone::UTC).unwrap();
        assert_eq!(answer.observations[0].id, 5);
        assert!(answer.invocation_truncated);
    }

    #[test]
    fn only_a_disabled_producer_in_scope_invalidates_a_fresh_empty_pass() {
        let (_home, snapshot) = store(
            "INSERT INTO skill_observation_collection_state VALUES
             ('m','codex',0,0,0,0,'2026-01-01T01:00:00+01:00'),
             ('m','claude',0,0,0,0,'2026-01-01');",
        );
        let mut query = Query {
            machine_id: Some("m".into()),
            expected_producer_harness_keys: Some(vec![" codex ".into(), "claude".into()]),
            incomplete_producer_harness_keys: Some(vec!["claude ".into()]),
            minimum_producer_collected_at: Some("2026-01-01".into()),
            ..Query::default()
        };
        let answer = page(&snapshot, &query, &TimeZone::UTC).unwrap();
        assert!(answer.producer_completeness_missing);
        query.harness_key = Some("codex".into());
        let answer = page(&snapshot, &query, &TimeZone::UTC).unwrap();
        assert!(!answer.producer_completeness_missing);
        assert_eq!(
            answer.producer_proof_valid_until.unwrap().to_string(),
            "2026-01-01T00:05:00.000Z"
        );
    }

    #[test]
    fn a_refused_row_uses_its_place_and_still_needs_a_producer() {
        let (_home, snapshot) = store(
            "INSERT INTO skill_observation_collection_state VALUES('a','claude',0,0,0,0,'2026-01-01');
             INSERT INTO skill_observations VALUES
             (1,'claude','one','exposed','a','s','1','2026-01-01',NULL,NULL,NULL,NULL,'first','last'),
             (2,'codex',x'fe','inferred','a','s','2','2026-01-01',NULL,NULL,NULL,NULL,'first','last');",
        );
        let query = Query {
            maximum_observations: Some(1),
            ..Query::default()
        };
        let answer = page(&snapshot, &query, &TimeZone::UTC).unwrap();
        assert_eq!(answer.refused_rows.invocation, 1);
        assert!(answer.observations.is_empty());
        assert!(answer.truncated);
        assert!(!answer.invocation_truncated);
        assert!(answer.producer_completeness_missing);
    }
}
