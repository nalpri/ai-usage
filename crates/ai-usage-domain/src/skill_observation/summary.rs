//! One count per Skill, harness and tier. Keep the catalogue visible even when the store is empty.

use std::collections::HashSet;

use indexmap::IndexMap;
use serde::Serialize;

use super::evidence::PRODUCERS;
use super::{SkillObservation, Tier};
use crate::text::utf16_order;
use crate::text_order::TextOrder;

pub const MAX_PATHS: usize = 8;
const CATALOGUE: [(&str, &str); 4] = [
    ("claude", "Claude Code"),
    ("codex", "Codex"),
    ("opencode", "OpenCode"),
    ("cursor", "Cursor"),
];

fn rank(key: &str) -> usize {
    CATALOGUE
        .iter()
        .position(|(known, _)| *known == key)
        .unwrap_or(CATALOGUE.len())
}

fn label(key: &str) -> String {
    CATALOGUE.get(rank(key)).map_or(key, |(_, label)| label).to_owned()
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Observability {
    Observable,
    NotObservable,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Harness {
    pub harness_key: String,
    pub label: String,
    pub observability: Observability,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Tally {
    pub count: usize,
    pub harness_key: String,
    pub harness_label: String,
    pub last_observed_at: String,
    pub tier: Tier,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Summary {
    pub last_observed_at: String,
    pub resolved_paths: Vec<String>,
    pub resolved_paths_truncated: bool,
    pub skill_name: String,
    pub tallies: Vec<Tally>,
}

#[derive(Default)]
struct Counts {
    latest: String,
    paths: Vec<String>,
    paths_cut: bool,
    tallies: IndexMap<(String, Tier), Tally>,
}

impl Counts {
    /// Keep the smallest paths whatever order they come in.
    fn keep(&mut self, path: String) {
        if let Err(index) = self.paths.binary_search_by(|other| utf16_order(other, &path)) {
            self.paths.insert(index, path);
            if self.paths.len() > MAX_PATHS {
                self.paths.pop();
                self.paths_cut = true;
            }
        }
    }

    fn count(&mut self, key: String, tier: Tier, at: String) {
        let tally = self.tallies.entry((key, tier)).or_insert_with_key(|(key, _)| Tally {
            count: 0,
            harness_key: key.clone(),
            harness_label: label(key),
            last_observed_at: String::new(),
            tier,
        });
        tally.count += 1;
        if at > self.latest {
            self.latest.clone_from(&at);
        }
        if at > tally.last_observed_at {
            tally.last_observed_at = at;
        }
    }

    fn summary(self, skill_name: String, order: &TextOrder) -> Summary {
        let mut tallies: Vec<_> = self.tallies.into_values().collect();
        tallies.sort_by(|a, b| {
            rank(&a.harness_key)
                .cmp(&rank(&b.harness_key))
                .then_with(|| order.compare(&a.harness_key, &b.harness_key))
                .then_with(|| a.tier.cmp(&b.tier))
        });
        Summary {
            last_observed_at: self.latest,
            resolved_paths: self.paths,
            resolved_paths_truncated: self.paths_cut,
            skill_name,
            tallies,
        }
    }
}

pub fn summarize(
    rows: impl IntoIterator<Item = (String, SkillObservation)>,
    order: &TextOrder,
) -> (Vec<Harness>, Vec<Summary>) {
    let mut unknown = HashSet::new();
    let mut skills = IndexMap::<String, Counts>::new();
    for (key, row) in rows {
        if rank(&key) == CATALOGUE.len() {
            unknown.insert(key.clone());
        }
        let counts = skills.entry(row.skill).or_default();
        if let Some(path) = row.resolved_path {
            counts.keep(path);
        }
        counts.count(key, row.tier, row.at.to_string());
    }
    let mut extra: Vec<_> = unknown.into_iter().collect();
    extra.sort_unstable_by(|a, b| utf16_order(a, b));
    let harnesses = CATALOGUE
        .into_iter()
        .map(|(key, _)| key.to_owned())
        .chain(extra)
        .map(|key| Harness {
            label: label(&key),
            // An unknown harness appears only because it did report something.
            observability: if PRODUCERS.contains(&key.as_str()) || rank(&key) == CATALOGUE.len() {
                Observability::Observable
            } else {
                Observability::NotObservable
            },
            harness_key: key,
        })
        .collect();
    let mut summaries: Vec<_> = skills
        .into_iter()
        .map(|(name, counts)| counts.summary(name, order))
        .collect();
    summaries.sort_by(|a, b| order.compare(&a.skill_name, &b.skill_name));
    (harnesses, summaries)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::instant::Instant;
    use crate::skill_observation::Sighting;

    #[test]
    fn a_repeated_path_fits_and_a_smaller_one_evicts_the_largest() {
        let mut counts = Counts::default();
        for path in ["h", "g", "f", "e", "d", "c", "b", "a", "a"] {
            counts.keep(path.to_owned());
        }
        assert!(!counts.paths_cut);
        counts.keep("0".to_owned());
        assert!(counts.paths_cut);
        assert_eq!(counts.paths, ["0", "a", "b", "c", "d", "e", "f", "g"]);
    }

    #[test]
    fn each_tier_and_harness_has_its_own_latest_date_and_count() {
        let rows = [
            ("future", Tier::Declared, 1),
            ("codex", Tier::Exposed, 3),
            ("codex", Tier::Inferred, 2),
            ("codex", Tier::Inferred, 0),
        ]
        .map(|(key, tier, ms)| {
            let row = Sighting {
                session_id: "one",
                tier,
                key: "key",
                skill: "a",
                at: Instant::from_ms(ms).unwrap(),
                project_path: None,
                resolved_path: None,
                has_arguments: None,
                has_succeeded: None,
            }
            .observation()
            .unwrap();
            (key.to_owned(), row)
        });
        let (harnesses, skills) = summarize(rows, &TextOrder::new().unwrap());
        assert!(matches!(harnesses[3].observability, Observability::NotObservable));
        assert!(matches!(harnesses[4].observability, Observability::Observable));
        let row = &skills[0];
        assert_eq!(row.last_observed_at, "1970-01-01T00:00:00.003Z");
        assert_eq!(row.tallies.len(), 3);
        assert_eq!(row.tallies[0].count, 2);
        assert_eq!(row.tallies[0].tier, Tier::Inferred);
        assert_eq!(row.tallies[0].last_observed_at, "1970-01-01T00:00:00.002Z");
        assert_eq!(row.tallies[2].harness_label, "future");
    }
}
