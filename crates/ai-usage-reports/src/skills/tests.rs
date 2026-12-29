use ai_usage_domain::skill_observation::Tier;
use ai_usage_domain::skill_observation::evidence::Verdict;
use ai_usage_domain::skill_observation::summary::Observability;
use ai_usage_domain::text_order::TextOrder;

use super::*;

fn data() -> Dataset {
    let (harnesses, skills) = summarize([], &TextOrder::new().unwrap());
    Dataset {
        evidence: Evidence::default(),
        harnesses,
        producer_proof_valid_until: None,
        skills,
    }
}

fn tally(key: &str, tier: Tier) -> Tally {
    Tally {
        count: 1,
        harness_key: key.to_owned(),
        harness_label: key.to_owned(),
        last_observed_at: "2026-01-01T00:00:00.000Z".into(),
        tier,
    }
}

fn summary(name: &str, tallies: Vec<Tally>) -> Summary {
    Summary {
        last_observed_at: "2026-01-01T00:00:00.000Z".into(),
        resolved_paths: Vec::new(),
        resolved_paths_truncated: false,
        skill_name: name.into(),
        tallies,
    }
}

fn joined(data: &Dataset, inventory: &Inventory) -> Response {
    join(data, inventory, &TextOrder::new().unwrap()).unwrap()
}

#[test]
fn the_read_cutoff_is_fixed_before_the_store_is_opened() {
    let read = Read::local(
        "machine",
        &["codex", "cursor"],
        Instant::from_ms(240_001).unwrap(),
        240_000,
    )
    .unwrap();
    assert_eq!(
        read.minimum_producer_collected_at.as_deref(),
        Some("1970-01-01T00:00:00.001Z")
    );
    assert_eq!(
        read.expected_producer_harness_keys.unwrap(),
        ["claude", "codex", "opencode"]
    );
    assert_eq!(read.incomplete_producer_harness_keys.unwrap(), ["claude", "opencode"]);
    assert_eq!(read.maximum_observations, 20_000);
}

#[test]
fn only_linked_projections_on_every_active_target_make_a_deletion_candidate() {
    let mut inventory = Inventory {
        skills: vec![Skill {
            name: "one".into(),
            enabled: true,
            validation_status: "warning".into(),
        }],
        projections: vec![Projection {
            skill_name: "one".into(),
            target_id: "t".into(),
            state: "linked".into(),
        }],
        targets: vec![Target {
            id: "t".into(),
            enabled: false,
        }],
        ..Inventory::default()
    };
    let mut data = data();
    data.skills.push(summary("one", vec![tally("claude", Tier::Exposed)]));
    let candidate = |inventory: &Inventory| joined(&data, inventory).skills[0].deletion_candidate;
    assert!(!candidate(&inventory));
    inventory.targets[0].enabled = true;
    assert!(candidate(&inventory));
    inventory.skills[0].enabled = false;
    assert!(!candidate(&inventory));
    inventory.skills[0].enabled = true;
    inventory.skills[0].validation_status = "invalid".into();
    assert!(!candidate(&inventory));
    inventory.skills[0].validation_status = "valid".into();
    inventory.projections[0].state = "missing".into();
    assert!(!candidate(&inventory));
    inventory.projections[0].state = "linked".into();
    inventory.targets.push(Target {
        id: "u".into(),
        enabled: true,
    });
    assert!(!candidate(&inventory));
}

#[test]
fn a_project_prefix_ends_at_a_path_boundary_and_runtime_wins() {
    let inventory = Inventory {
        project_path_prefixes: vec!["/a/pro".into()],
        project_skill_names: vec!["d".into()],
        unmanaged_entry_names: vec!["c".into(), "e".into()],
        ..Inventory::default()
    };
    let mut data = data();
    for (name, path) in [
        ("a", "/a/projet"),
        ("b", "/a/pro"),
        ("c", "/a/pro/x"),
        ("f", "/a/pro/x"),
    ] {
        let mut row = summary(name, vec![tally("codex", Tier::Declared)]);
        row.resolved_paths.push(path.into());
        data.skills.push(row);
    }
    let response = joined(&data, &inventory);
    let places: Vec<_> = response
        .skills
        .iter()
        .map(|row| row.unmanaged_residence.unwrap())
        .collect();
    use Residence::{External, ProjectOwned, RuntimeInstalled};
    assert_eq!(
        places,
        [External, ProjectOwned, RuntimeInstalled, ProjectOwned, ProjectOwned]
    );
}

#[test]
fn the_last_byte_fits_and_one_less_halves_an_odd_list() {
    let mut data = data();
    for name in ["a", "b", "c", "é", "🖥"] {
        data.skills.push(summary(name, vec![tally("claude", Tier::Exposed)]));
    }
    let size = serde_json::to_vec(&data).unwrap().len();
    data.limit(5, size, |row| &row.tallies).unwrap();
    assert!(!data.evidence.lower_bound);
    data.limit(5, size - 1, |row| &row.tallies).unwrap();
    assert_eq!(data.skills.len(), 2);
    assert!(data.evidence.lower_bound);
    assert!(!data.evidence.invocation_lower_bound);
    assert_eq!(data.evidence.harness_incompleteness.exposure, ["claude"]);
}

#[test]
fn a_name_restored_from_inventory_has_a_provisional_verdict_after_invocation_loss() {
    let mut data = data();
    data.skills.push(summary(
        "one",
        vec![tally("codex", Tier::Declared), tally("claude", Tier::Exposed)],
    ));
    data.limit(0, MAX_BYTES, |row| &row.tallies).unwrap();
    let inventory = Inventory {
        project_skill_names: vec!["one".into()],
        ..Inventory::default()
    };
    let response = joined(&data, &inventory);
    assert!(response.skills[0].verdict_provisional);
    assert_eq!(response.evidence.harness_incompleteness.invocation, ["claude", "codex"]);
    assert!(!response.evidence.harness_incompleteness.invocation_unattributed);
}

fn add_harnesses(data: &mut Dataset, number: usize) {
    for index in data.harnesses.len()..number {
        data.harnesses.push(Harness {
            harness_key: index.to_string(),
            label: index.to_string(),
            observability: Observability::Observable,
        });
    }
}

#[test]
fn a_roster_cut_removes_invisible_tallies_but_keeps_the_positive_verdict() {
    let mut data = data();
    add_harnesses(&mut data, 33);
    data.skills.push(summary("one", vec![tally("32", Tier::Declared)]));
    let response = joined(&data, &Inventory::default());
    assert_eq!(response.harnesses.len(), 32);
    assert!(response.skills[0].tallies.is_empty());
    assert_eq!(response.skills[0].verdict, Verdict::InvokedUnmanaged);
    assert!(!response.skills[0].verdict_provisional);
    assert_eq!(response.evidence.harness_incompleteness.invocation, ["32"]);
    assert_eq!(response.evidence.harness_incompleteness.exposure, ["32"]);
}

#[test]
fn only_an_invocation_past_the_tally_cap_weakens_absence() {
    for tier in [Tier::Exposed, Tier::Inferred] {
        let mut data = data();
        add_harnesses(&mut data, 32);
        let mut tallies = Vec::new();
        for harness in data.harnesses.iter().take(21) {
            for kind in [Tier::Declared, Tier::Inferred, Tier::Exposed] {
                tallies.push(tally(&harness.harness_key, kind));
            }
        }
        tallies.push(tally("21", Tier::Declared));
        data.skills.push(summary("one", tallies));
        assert!(!joined(&data, &Inventory::default()).evidence.lower_bound);
        data.skills[0].tallies.push(tally("21", tier));
        let response = joined(&data, &Inventory::default());
        assert_eq!(response.skills[0].tallies.len(), 64);
        assert!(response.evidence.lower_bound);
        assert_eq!(response.evidence.invocation_lower_bound, tier.is_invocation());
        assert_eq!(response.evidence.harness_incompleteness.exposure, ["21"]);
    }
}

#[test]
fn the_inventory_can_exceed_the_skill_limit_on_its_own() {
    let inventory = Inventory {
        project_skill_names: (0..4097).map(|i| i.to_string()).collect(),
        ..Inventory::default()
    };
    let response = joined(&data(), &inventory);
    assert_eq!(response.skills.len(), 4096);
    assert!(response.evidence.harness_incompleteness.exposure_unattributed);
    assert!(!response.evidence.invocation_lower_bound);
}

#[test]
fn the_join_measures_its_own_bytes_after_restoring_inventory_names() {
    let inventory = Inventory {
        project_skill_names: (0..4096).map(|i| format!("{i}{}", "🖥".repeat(110))).collect(),
        ..Inventory::default()
    };
    let response = joined(&data(), &inventory);
    assert_eq!(response.skills.len(), 2048);
    assert!(response.evidence.lower_bound);
    assert!(bytes(&response).unwrap() <= 2 * 1024 * 1024);
    assert!(!response.skills[0].verdict_provisional);
}
