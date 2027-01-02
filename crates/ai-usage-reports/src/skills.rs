//! What the histories say of Skills, then what the inventory lets us conclude from them.

mod join;

use std::io::{self, Write};

use ai_usage_domain::instant::Instant;
use ai_usage_domain::skill_observation::evidence::{Evidence, PRODUCERS, Refusals};
use ai_usage_domain::skill_observation::summary::{Harness, Summary, Tally, summarize};
use ai_usage_store::skills::{Query, page};
use ai_usage_store::text_order::TextOrder;
use ai_usage_store::{StoreError, StoreErrorReason, StoreFailure, StoreSnapshot};
use jiff::tz::TimeZone;
use serde::{Deserialize, Serialize, Serializer};

pub use join::{Inventory, ObservedSkill, Projection, Residence, Response, Skill, Target, join};

const MAX_SKILLS: usize = 4096;
const MAX_BYTES: usize = 2 * 1024 * 1024;

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Read {
    pub maximum_bytes: usize,
    pub maximum_observations: usize,
    pub maximum_skills: usize,
    pub machine_id: Option<String>,
    pub harness_key: Option<String>,
    pub expected_producer_harness_keys: Option<Vec<String>>,
    pub incomplete_producer_harness_keys: Option<Vec<String>>,
    pub minimum_producer_collected_at: Option<String>,
}

impl Read {
    /// A disabled source still owes an answer. Its last pass cannot prove absence.
    pub fn local(machine: &str, enabled: &[&str], now: Instant, maximum_age_ms: u64) -> Option<Self> {
        let minimum = Instant::from_ms(now.ms().checked_sub(i64::try_from(maximum_age_ms).ok()?)?)?;
        Some(Self {
            maximum_bytes: MAX_BYTES,
            maximum_observations: 20_000,
            maximum_skills: MAX_SKILLS,
            machine_id: Some(machine.to_owned()),
            harness_key: None,
            expected_producer_harness_keys: Some(PRODUCERS.map(str::to_owned).into()),
            incomplete_producer_harness_keys: Some(
                PRODUCERS
                    .into_iter()
                    .filter(|key| !enabled.contains(key))
                    .map(str::to_owned)
                    .collect(),
            ),
            minimum_producer_collected_at: Some(minimum.to_string()),
        })
    }
}

#[derive(Clone, Debug)]
pub struct Report<Row> {
    pub evidence: Evidence,
    pub harnesses: Vec<Harness>,
    pub producer_proof_valid_until: Option<Instant>,
    pub skills: Vec<Row>,
}

pub type Dataset = Report<Summary>;

impl Serialize for Dataset {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        #[derive(Serialize)]
        #[serde(rename_all = "camelCase")]
        struct Data<'a> {
            #[serde(flatten)]
            evidence: &'a Evidence,
            harnesses: &'a [Harness],
            producer_proof_valid_until: Option<Instant>,
            skills: &'a [Summary],
        }
        Data {
            evidence: &self.evidence,
            harnesses: &self.harnesses,
            producer_proof_valid_until: self.producer_proof_valid_until,
            skills: &self.skills,
        }
        .serialize(serializer)
    }
}

/// The stored vocabulary is open. Refuse an unprintable name only here, and keep the rest of the page.
pub fn dataset(snapshot: &StoreSnapshot, read: &Read, zone: &TimeZone) -> Result<Dataset, StoreError> {
    let query = Query {
        machine_id: read.machine_id.clone(),
        harness_key: read.harness_key.clone(),
        maximum_observations: Some(read.maximum_observations),
        expected_producer_harness_keys: read.expected_producer_harness_keys.clone(),
        incomplete_producer_harness_keys: read.incomplete_producer_harness_keys.clone(),
        minimum_producer_collected_at: read.minimum_producer_collected_at.clone(),
        ..Query::default()
    };
    let page = page(snapshot, &query, zone)?;
    snapshot.read("querySkillObservationDataset", |_| {
        let mut refused = Refusals::default();
        let rows = page.observations.into_iter().filter_map(|stored| {
            let row = stored.observation.sighting;
            if row.skill.chars().any(char::is_control) {
                refused.refuse(Some(row.tier));
                None
            } else {
                Some((stored.observation.harness_key, row))
            }
        });
        let (harnesses, skills) = summarize(rows, TextOrder::new()?.of_domain());
        let evidence = Evidence::resolve(
            page.collection,
            page.producer_completeness_missing,
            page.truncated,
            page.invocation_truncated,
            &[page.refused_rows, refused],
        );
        let mut dataset = Dataset {
            evidence,
            harnesses,
            skills,
            producer_proof_valid_until: page.producer_proof_valid_until,
        };
        dataset
            .limit(read.maximum_skills, read.maximum_bytes, |row| &row.tallies)
            .map_err(|error| StoreFailure::stated(StoreErrorReason::StorageFailure, error.to_string()))?;
        Ok(dataset)
    })
}

/// Count the actual UTF-8 bytes, including escapes, without keeping a second copy of the report.
#[derive(Default)]
struct Bytes(usize);

impl Write for Bytes {
    fn write(&mut self, data: &[u8]) -> io::Result<usize> {
        self.0 += data.len();
        Ok(data.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

fn bytes(report: &impl Serialize) -> serde_json::Result<usize> {
    let mut count = Bytes::default();
    serde_json::to_writer(&mut count, report)?;
    Ok(count.0)
}

fn lost<'a>(evidence: &mut Evidence, tallies: impl Iterator<Item = &'a Tally> + Clone) {
    let invocation = tallies.clone().any(|tally| tally.tier.is_invocation());
    evidence.lose_counts(tallies.map(|tally| tally.harness_key.as_str()), invocation);
}

impl<Row> Report<Row>
where
    Self: Serialize,
{
    /// Losing a whole Skill can hide an invocation when the inventory puts the name back.
    fn limit(&mut self, maximum: usize, budget: usize, tallies: fn(&Row) -> &[Tally]) -> serde_json::Result<()> {
        let mut keep = maximum;
        loop {
            if self.skills.len() > keep {
                lost(&mut self.evidence, self.skills[keep..].iter().flat_map(tallies));
                self.skills.truncate(keep);
            }
            if self.skills.is_empty() || bytes(self)? <= budget {
                return Ok(());
            }
            keep = self.skills.len() / 2;
        }
    }
}

#[cfg(test)]
mod tests;
