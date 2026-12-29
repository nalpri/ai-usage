//! The library and the histories meet here. Neither needs to know where the other lives.

use ai_usage_config::catalogue::{SourceGroup, SourceId};
use ai_usage_contract::request::EmptyRequest;
use ai_usage_contract::skills::Observations;
use ai_usage_domain::text_order::TextOrder;
use ai_usage_platform::clock::Clock;
use ai_usage_reports::skills::{self, Dataset, Inventory, Projection, Read, Skill, Target};
use ai_usage_skills::library::Snapshot;
use ai_usage_skills::project::ProjectInventory;
use ai_usage_store::StoreError;
use ai_usage_store::local_machine::local_machine;
use ai_usage_store::local_projects::LocalProject;
use serde::Serialize;

use super::{session_projects, unavailable};
use crate::operation::{Answer, Encoded, Failure};
use crate::services::Services;

/// A producer pass proves absence for five minutes. Leave the last minute for the page to ask again.
const READ_MAX_AGE_MS: u64 = 4 * 60 * 1000;

impl Answer<Observations> for Services {
    async fn answer(&self, _request: EmptyRequest) -> Result<Encoded<Observations>, Failure> {
        let clock = self.clock;
        let files = self.skill_files();
        // One reading of the settings for both inventories and the home-only source policies.
        let settings = self.skills.run(move || {
            let (library, policies) = files.configured()?;
            let enabled = SourceId::ALL
                .into_iter()
                .filter(|source| policies.is_enabled(*source))
                .filter_map(|source| match source.definition().group {
                    SourceGroup::Sessions { harness } => Some(harness),
                    SourceGroup::ProviderUsage | SourceGroup::Enrichments => None,
                })
                .collect::<Vec<_>>();
            Some((library, enabled))
        });
        let (library, enabled) = settings.await.flatten().ok_or_else(unavailable::<Observations>)?;
        let inventory = async {
            self.skills
                .run(move || {
                    let snapshot = library.snapshot().ok()?;
                    Some((library, snapshot))
                })
                .await
                .flatten()
                .ok_or_else(unavailable::<Observations>)
        };
        let ((library, snapshot), (found, dataset)) = tokio::try_join!(inventory, self.skill_history(clock, enabled))?;
        self.on_disk(move |files| {
            let known = files.paths_of_projects(found)?;
            let projects = library.project_inventories(&known).ok()?;
            let inventory = installations(snapshot, projects)?;
            let joined = skills::join(&dataset, &inventory, &TextOrder::new().ok()?).ok()?;
            super::wire::observations(joined)
        })
        .await
    }
}

impl Services {
    /// The machine, report and observations are of one SQLite transaction. Only the report can be absent.
    async fn skill_history(
        &self,
        clock: Clock,
        enabled: Vec<&'static str>,
    ) -> Result<(Vec<LocalProject>, Dataset), Failure> {
        let zone = self.zone.clone();
        let read = self.read_served(move |snapshot| {
            let machine = local_machine(snapshot)?;
            let Some(query) = Read::local(&machine.id, &enabled, clock.now().into(), READ_MAX_AGE_MS) else {
                return Ok::<_, StoreError>(None);
            };
            let projects = session_projects(snapshot, clock)?;
            Ok(Some((projects, skills::dataset(snapshot, &query, &zone)?)))
        });
        read.await?.ok().flatten().ok_or_else(unavailable::<Observations>)
    }
}

/// The scan already resolves and deduplicates all configured and known roots, including projects with no Skills.
fn installations(snapshot: Snapshot, projects: Vec<ProjectInventory>) -> Option<Inventory> {
    let mut inventory = Inventory::default();
    for project in projects {
        inventory.project_path_prefixes.push(project.project_path);
        inventory
            .project_skill_names
            .extend(project.observations.into_iter().map(|skill| skill.name.to_string()));
    }
    for skill in snapshot.skills {
        inventory.skills.push(Skill {
            enabled: skill.enabled,
            name: skill.name.to_string(),
            validation_status: word(skill.validation_status)?,
        });
    }
    for projection in snapshot.projections {
        inventory.projections.push(Projection {
            skill_name: projection.skill_name.to_string(),
            state: word(projection.projection.state())?,
            target_id: projection.target_id,
        });
    }
    inventory.targets = snapshot
        .targets
        .into_iter()
        .map(|target| Target {
            id: target.id,
            enabled: target.enabled,
        })
        .collect();
    inventory.unmanaged_entry_names = snapshot
        .unmanaged_entries
        .into_iter()
        .map(|entry| entry.entry_name)
        .collect();
    Some(inventory)
}

/// The join takes the words the Skills use in JSON.
fn word(value: impl Serialize) -> Option<String> {
    serde_json::to_value(value).ok()?.as_str().map(str::to_owned)
}

#[cfg(test)]
mod tests {
    use ai_usage_contract::bounds;
    use ai_usage_contract::operation::Operation;
    use ai_usage_domain::skill_observation::summary::summarize;

    use super::*;
    use crate::skills::{encode, wire};

    /// The report normally halves a long list before it reaches the wire. Exercise the last check independently.
    #[test]
    fn one_extra_byte_or_row_refuses_an_otherwise_valid_answer() {
        let order = TextOrder::new().unwrap();
        let (harnesses, skills) = summarize([], &order);
        let history = Dataset {
            evidence: Default::default(),
            harnesses,
            skills,
            producer_proof_valid_until: None,
        };
        let inventory = Inventory {
            project_skill_names: vec!["one".to_owned()],
            ..Inventory::default()
        };
        let joined = skills::join(&history, &inventory, &order).unwrap();
        let mut answer = wire::observations(joined).unwrap();
        let row = answer.skills[0].clone();
        answer.skills = vec![row.clone(); 4097];
        assert!(encode::<Observations>(&answer).is_none());
        answer.skills.pop();
        assert!(encode::<Observations>(&answer).is_some());

        let maximum = 2 * 1024 * 1024;
        assert_eq!(Observations::MAXIMUM_ANSWER_BYTES, maximum);
        answer.skills = vec![row; 64];
        for skill in &mut answer.skills {
            skill.resolved_paths = vec![String::new(); 8];
        }
        let mut remaining = maximum - serde_json::to_vec(&answer).unwrap().len();
        for path in answer.skills.iter_mut().flat_map(|skill| &mut skill.resolved_paths) {
            let bytes = remaining.min(4096);
            *path = "x".repeat(bytes);
            remaining -= bytes;
        }
        assert_eq!(encode::<Observations>(&answer).unwrap().len(), maximum);
        answer.skills.last_mut().unwrap().resolved_paths[7].push('x');
        bounds::check(&answer).unwrap();
        assert!(encode::<Observations>(&answer).is_none());
    }
}
