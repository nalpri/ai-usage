//! The inventory adds names the histories alone cannot tell us about.

use std::collections::{HashMap, HashSet};

use ai_usage_domain::skill_observation::evidence::Verdict;
use ai_usage_domain::skill_observation::summary::{MAX_PATHS, Tally};
use ai_usage_domain::text_order::TextOrder;
use indexmap::IndexSet;
use serde::ser::SerializeStruct as _;
use serde::{Deserialize, Serialize, Serializer};

use super::{Dataset, MAX_BYTES, MAX_SKILLS, Report};

const MAX_HARNESSES: usize = 32;
const MAX_TALLIES: usize = 64;

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Inventory {
    pub skills: Vec<Skill>,
    pub projections: Vec<Projection>,
    pub targets: Vec<Target>,
    #[serde(default)]
    pub project_path_prefixes: Vec<String>,
    #[serde(default)]
    pub project_skill_names: Vec<String>,
    #[serde(default)]
    pub unmanaged_entry_names: Vec<String>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Skill {
    pub name: String,
    pub enabled: bool,
    pub validation_status: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Projection {
    pub skill_name: String,
    pub state: String,
    pub target_id: String,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Target {
    pub id: String,
    pub enabled: bool,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Residence {
    RuntimeInstalled,
    ProjectOwned,
    External,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ObservedSkill {
    pub deletion_candidate: bool,
    pub last_observed_at: Option<String>,
    pub managed: bool,
    pub projected_everywhere: bool,
    pub resolved_paths: Vec<String>,
    pub resolved_paths_truncated: bool,
    pub skill_name: String,
    pub tallies: Vec<Tally>,
    pub unmanaged_residence: Option<Residence>,
    pub verdict: Verdict,
    pub verdict_provisional: bool,
}

pub type Response = Report<ObservedSkill>;

/// The joined response interleaves evidence and inventory in a different order from the dataset.
impl Serialize for Response {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let mut object = serializer.serialize_struct("SkillObservations", 8)?;
        let evidence = &self.evidence;
        object.serialize_field("harnessIncompleteness", &evidence.harness_incompleteness)?;
        object.serialize_field("harnesses", &self.harnesses)?;
        object.serialize_field("invocationLowerBound", &evidence.invocation_lower_bound)?;
        object.serialize_field("lowerBound", &evidence.lower_bound)?;
        object.serialize_field("producerCompletenessMissing", &evidence.producer_completeness_missing)?;
        object.serialize_field("producerProofValidUntil", &self.producer_proof_valid_until)?;
        object.serialize_field("skills", &self.skills)?;
        object.serialize_field("skipped", &evidence.skipped)?;
        object.end()
    }
}

struct Installations<'a> {
    active: Vec<&'a str>,
    linked: HashSet<(&'a str, &'a str)>,
    runtime: HashSet<&'a str>,
    projects: HashSet<&'a str>,
    roots: &'a [String],
}

impl<'a> Installations<'a> {
    fn of(inventory: &'a Inventory) -> Self {
        Self {
            active: inventory
                .targets
                .iter()
                .filter(|target| target.enabled)
                .map(|target| target.id.as_str())
                .collect(),
            linked: inventory
                .projections
                .iter()
                .filter(|projection| projection.state == "linked")
                .map(|projection| (projection.skill_name.as_str(), projection.target_id.as_str()))
                .collect(),
            runtime: inventory.unmanaged_entry_names.iter().map(String::as_str).collect(),
            projects: inventory.project_skill_names.iter().map(String::as_str).collect(),
            roots: &inventory.project_path_prefixes,
        }
    }

    fn everywhere(&self, skill: &Skill) -> bool {
        skill.enabled
            && skill.validation_status != "invalid"
            && !self.active.is_empty()
            && self
                .active
                .iter()
                .all(|target| self.linked.contains(&(skill.name.as_str(), *target)))
    }

    fn residence(&self, name: &str, paths: &[String]) -> Residence {
        if self.runtime.contains(name) {
            return Residence::RuntimeInstalled;
        }
        let in_project = paths.iter().any(|path| {
            self.roots.iter().any(|root| {
                path.strip_prefix(root)
                    .is_some_and(|rest| rest.is_empty() || rest.starts_with('/'))
            })
        });
        if in_project || self.projects.contains(name) {
            Residence::ProjectOwned
        } else {
            Residence::External
        }
    }
}

/// A runtime entry tells us where a name lives. Only managed, observed and project names enter the list.
pub fn join(dataset: &Dataset, inventory: &Inventory, order: &TextOrder) -> serde_json::Result<Response> {
    let installed = Installations::of(inventory);
    let managed: HashMap<_, _> = inventory.skills.iter().map(|skill| (&skill.name, skill)).collect();
    let seen: HashMap<_, _> = dataset.skills.iter().map(|row| (&row.skill_name, row)).collect();
    let mut names: IndexSet<_> = inventory
        .skills
        .iter()
        .map(|skill| &skill.name)
        .chain(dataset.skills.iter().map(|row| &row.skill_name))
        .chain(&inventory.project_skill_names)
        .collect();
    names.sort_by(|a, b| order.compare(a, b));
    let skills = names
        .into_iter()
        .map(|name| {
            let observed = seen.get(name);
            let skill = managed.get(name);
            let projected_everywhere = skill.is_some_and(|skill| installed.everywhere(skill));
            let tallies = observed.map(|row| row.tallies.clone()).unwrap_or_default();
            let verdict = Verdict::of(skill.is_some(), tallies.iter().map(|tally| tally.tier));
            let paths = observed.map(|row| row.resolved_paths.clone()).unwrap_or_default();
            ObservedSkill {
                deletion_candidate: projected_everywhere && !verdict.invoked(),
                last_observed_at: observed.map(|row| row.last_observed_at.clone()),
                managed: skill.is_some(),
                projected_everywhere,
                unmanaged_residence: skill.is_none().then(|| installed.residence(name, &paths)),
                resolved_paths: paths,
                resolved_paths_truncated: observed.is_some_and(|row| row.resolved_paths_truncated),
                skill_name: name.clone(),
                tallies,
                verdict,
                verdict_provisional: dataset.evidence.provisional(verdict.invoked()),
            }
        })
        .collect();
    let mut response = Response {
        evidence: dataset.evidence.clone(),
        harnesses: dataset.harnesses.clone(),
        producer_proof_valid_until: dataset.producer_proof_valid_until,
        skills,
    };
    response.clamp()?;
    Ok(response)
}

impl Response {
    /// A surviving verdict was decided with all its own evidence. A later cut can only change the bounds.
    fn clamp(&mut self) -> serde_json::Result<()> {
        if self.harnesses.len() > MAX_HARNESSES {
            self.evidence.lose_counts(
                self.harnesses[MAX_HARNESSES..].iter().map(|h| h.harness_key.as_str()),
                false,
            );
            self.harnesses.truncate(MAX_HARNESSES);
        }
        let roster: HashSet<_> = self.harnesses.iter().map(|h| h.harness_key.as_str()).collect();
        // Group the losses before sorting their keys. One large roster can affect every row.
        let mut exposures = Vec::new();
        let mut invocations = Vec::new();
        for row in &mut self.skills {
            let paths_cut = row.resolved_paths.len() > MAX_PATHS;
            row.resolved_paths.truncate(MAX_PATHS);
            row.resolved_paths_truncated |= paths_cut;
            let mut retained = 0;
            let mut dropped = Vec::new();
            let mut invoked = false;
            row.tallies.retain_mut(|tally| {
                if retained < MAX_TALLIES && roster.contains(tally.harness_key.as_str()) {
                    retained += 1;
                    return true;
                }
                invoked |= tally.tier.is_invocation();
                dropped.push(std::mem::take(&mut tally.harness_key));
                false
            });
            if paths_cut && dropped.is_empty() {
                self.evidence.lose_counts([], false);
            } else if invoked {
                invocations.extend(dropped);
            } else {
                exposures.extend(dropped);
            }
        }
        for (keys, invocation) in [(exposures, false), (invocations, true)] {
            if !keys.is_empty() {
                self.evidence.lose_counts(keys.iter().map(String::as_str), invocation);
            }
        }
        self.limit(MAX_SKILLS, MAX_BYTES, |row| &row.tallies)?;
        self.evidence.limit_keys(MAX_HARNESSES);
        Ok(())
    }
}
