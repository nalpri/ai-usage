//! The Skills in the words of the contract. All of this is `None` for something that no answer can name, and then the page
//! is told of no part of it: a list that leaves one out would look whole.

use ai_usage_contract::answer::to_json;
use ai_usage_contract::choice::Is;
use ai_usage_contract::number::Count;
use ai_usage_contract::skills as contract;
use ai_usage_contract::text::Instant;
use ai_usage_domain::skill_observation::summary::Tally;
use ai_usage_reports::skills::{self, Residence};
use ai_usage_skills::diagnostic::Diagnostic;
use ai_usage_skills::library::{
    MarkdownDocument, MarkdownWrite, ProjectMarkdownDocument, Reconciliation, Snapshot, Summary,
};
use ai_usage_skills::markdown::{Field, FieldValue};
use ai_usage_skills::plan::{ProjectionAction, Step};
use ai_usage_skills::project::{ProjectInventory, ProjectSkill};
use ai_usage_skills::projection::{Entry, ProjectedSkill, Projection, TargetIdentity, UnmanagedEntry};
use ai_usage_skills::settings::Target;
use ai_usage_skills::source::{SourceSkill, TokenCount};
use ai_usage_store::local_projects::LocalProject;
use serde::Serialize;
use serde_json::{Number, Value};

pub(super) fn snapshot(library: Snapshot) -> Option<contract::SkillsSnapshot> {
    Some(contract::SkillsSnapshot {
        config: contract::SkillsConfig::new(library.config)?,
        configured: library.configured,
        diagnostics: all(library.diagnostics, diagnostic)?,
        native_rule_findings: all(library.native_rule_findings, diagnostic)?,
        projections: all(library.projections, projection)?,
        skills: all(library.skills, skill)?,
        source_state: library.source_state,
        summary: summary(&library.summary)?,
        targets: library.targets.into_iter().map(target).collect(),
        unmanaged_entries: all(library.unmanaged_entries, unmanaged)?,
    })
}

pub(super) fn reconciliation(done: Reconciliation) -> Option<contract::SkillsReconciliation> {
    Some(contract::SkillsReconciliation {
        actions: done.actions.into_iter().map(step).collect(),
        snapshot: within(snapshot(done.snapshot)?, contract::MAX_SNAPSHOT_BYTES)?,
    })
}

pub(super) fn markdown(document: MarkdownDocument) -> Option<contract::SkillMarkdown> {
    Some(contract::SkillMarkdown {
        content: contract::BytesOf::new(document.content)?,
        path: document.path,
        sha256: document.sha256,
        skill_name: document.skill_name,
    })
}

pub(super) fn save(write: MarkdownWrite) -> Option<contract::SkillMarkdownSave> {
    match write {
        MarkdownWrite::Refused { reason } => Some(contract::SkillMarkdownSave::refused(reason.into())),
        MarkdownWrite::Saved {
            document,
            snapshot: library,
        } => Some(contract::SkillMarkdownSave::saved(
            within(markdown(document)?, contract::MAX_DOCUMENT_BYTES)?,
            within(snapshot(*library)?, contract::MAX_SNAPSHOT_BYTES)?,
        )),
    }
}

pub(super) fn inventories(projects: Vec<ProjectInventory>) -> Option<contract::ProjectSkillInventories> {
    let inventory = |project: ProjectInventory| {
        Some(contract::ProjectSkillInventory {
            diagnostics: all(project.diagnostics, diagnostic)?,
            observations: all(project.observations, project_skill)?,
            project_path: project.project_path,
        })
    };
    all(projects, inventory).map(contract::ProjectSkillInventories)
}

pub(super) fn project_markdown(document: ProjectMarkdownDocument) -> Option<contract::ProjectSkillMarkdown> {
    Some(contract::ProjectSkillMarkdown {
        content: contract::BytesOf::new(document.content)?,
        path: document.path,
        skill_name: document.skill_name,
        truncated: document.truncated,
    })
}

pub(super) fn known_projects(projects: Vec<LocalProject>) -> Option<contract::KnownSkillProjects> {
    let known = |project: LocalProject| {
        Some(contract::KnownSkillProject {
            label: project.label,
            machine_label: Some(project.machine_label).filter(|label| !label.is_empty()),
            path: project.source_path,
            project: project.project,
            sessions: Count::new(project.sessions)?,
        })
    };
    all(projects, known).map(contract::KnownSkillProjects)
}

fn all<T, U>(items: Vec<T>, describe: impl Fn(T) -> Option<U>) -> Option<Vec<U>> {
    items.into_iter().map(describe).collect()
}

/// `None` when there is something and it cannot be described.
fn maybe<T, U>(item: Option<T>, describe: impl FnOnce(T) -> Option<U>) -> Option<Option<U>> {
    match item {
        Some(item) => Some(Some(describe(item)?)),
        None => Some(None),
    }
}

/// A part of an answer that has a limit of its own.
fn within<T: Serialize>(part: T, maximum_bytes: usize) -> Option<T> {
    to_json(&part, maximum_bytes).ok()?;
    Some(part)
}

fn count(number: usize) -> Option<Count> {
    Count::new(u64::try_from(number).ok()?)
}

/// The settings may name any number that is more than nothing, also as `800.0`.
fn whole(number: Number) -> Option<Count> {
    serde_json::from_value(Value::Number(number)).ok()
}

fn diagnostic(found: Diagnostic) -> Option<contract::SkillDiagnostic> {
    let token_measurement = maybe(found.token_measurement, |measured| {
        Some(contract::SkillTokenMeasurement {
            observed: Count::new(measured.observed)?,
            threshold: whole(measured.threshold)?,
            unit: contract::TokenUnit::Tokens,
        })
    })?;
    Some(contract::SkillDiagnostic {
        code: found.code.to_owned(),
        message: found.message.into_owned(),
        path: found.path,
        severity: found.severity.into(),
        skill_name: found.skill_name,
        target_id: found.target_id,
        token_measurement,
    })
}

fn summary(summary: &Summary) -> Option<contract::SkillsSummary> {
    Some(contract::SkillsSummary {
        active_skill_count: count(summary.active_skill_count)?,
        diagnostic_count: count(summary.diagnostic_count)?,
        healthy_projection_count: count(summary.healthy_projection_count)?,
        skill_count: count(summary.skill_count)?,
        target_count: count(summary.target_count)?,
        unhealthy_projection_count: count(summary.unhealthy_projection_count)?,
        unmanaged_entry_count: count(summary.unmanaged_entry_count)?,
    })
}

fn skill(found: SourceSkill) -> Option<contract::LibrarySkill> {
    let field = |field: Field| contract::SkillField {
        key: field.key,
        kind: field.kind.into(),
        value: match field.value {
            FieldValue::Flag(flag) => contract::SkillFieldValue::Flag(flag),
            FieldValue::Text(text) => contract::SkillFieldValue::Text(text),
            FieldValue::List(texts) => contract::SkillFieldValue::Texts(texts),
        },
    };
    Some(contract::LibrarySkill {
        description: found.description,
        diagnostics: all(found.diagnostics, diagnostic)?,
        enabled: found.enabled,
        manifest: contract::SkillManifest {
            description: found.manifest.description,
            fields: found.manifest.fields.into_iter().map(field).collect(),
            markdown: contract::LeftOut,
            name: found.manifest.name,
        },
        name: found.name,
        path: found.path,
        skill_md_path: found.skill_md_path,
        token_count: token_count(found.token_count)?,
        validation_status: found.validation_status.into(),
    })
}

fn token_count(tokens: TokenCount) -> Option<contract::SkillTokenCount> {
    Some(contract::SkillTokenCount {
        approximate: Is,
        references: Count::new(tokens.references)?,
        skill_md: Count::new(tokens.skill_md)?,
        total: Count::new(tokens.total)?,
    })
}

fn projection(found: ProjectedSkill) -> Option<contract::SkillProjection> {
    let state = found.projection.state().into();
    let (target_identity, entry) = match found.projection {
        Projection::NoTarget => (None, None),
        Projection::In { target, entry } => (Some(identity(target)), Some(entry)),
    };
    let actual_path = entry.and_then(|entry| match entry {
        Entry::Missing => None,
        Entry::Linked(path) | Entry::Broken(path) | Entry::Elsewhere(path) | Entry::StillLinked(path) => Some(path),
        Entry::Copy | Entry::StillCopied => Some(found.expected_path.clone()),
    });
    Some(contract::SkillProjection {
        actual_path,
        diagnostics: all(found.diagnostics, diagnostic)?,
        expected_path: found.expected_path,
        skill_name: found.skill_name,
        state,
        target_id: found.target_id,
        target_identity,
    })
}

fn identity(target: TargetIdentity) -> contract::SkillTargetIdentity {
    contract::SkillTargetIdentity {
        canonical_path: target.canonical_path,
        dev: target.dev,
        ino: target.ino,
    }
}

fn target(target: Target) -> contract::SkillTarget {
    contract::SkillTarget {
        enabled: target.enabled,
        id: target.id,
        kind: target.kind.into(),
        label: target.label,
        missing: target.missing,
        observed: target.observed,
        path: target.path,
        scope: target.scope.into(),
    }
}

fn unmanaged(found: UnmanagedEntry) -> Option<contract::UnmanagedSkillEntry> {
    Some(contract::UnmanagedSkillEntry {
        actual_path: found.actual_path,
        diagnostics: all(found.diagnostics, diagnostic)?,
        entry_name: contract::SkillEntryName::new(found.entry_name)?,
        expected_path: found.expected_path,
        state: found.state.into(),
        target_id: found.target_id,
    })
}

fn step(action: ProjectionAction) -> contract::SkillStep {
    let ProjectionAction {
        path,
        skill_name,
        target_id,
        step,
        ..
    } = action;
    match step {
        Step::CreateSymlink {
            source_path,
            target_identity,
        } => contract::SkillStep::CreateSymlink(contract::CreateSkillLink {
            path,
            skill_name,
            target_id,
            kind: contract::CreateSkillLinkType::CreateSymlink,
            source_path,
            target_identity: identity(target_identity),
        }),
        Step::RepairSymlink {
            observed_source_path,
            source_path,
            target_identity,
        } => contract::SkillStep::RepairSymlink(contract::RepairSkillLink {
            path,
            skill_name,
            target_id,
            kind: contract::RepairSkillLinkType::RepairSymlink,
            observed_source_path,
            source_path,
            target_identity: identity(target_identity),
        }),
        Step::UnlinkManagedSymlink {
            observed_source_path,
            source_path,
            target_identity,
        } => contract::SkillStep::UnlinkManagedSymlink(contract::UnlinkSkill {
            path,
            skill_name,
            target_id,
            kind: contract::UnlinkSkillType::UnlinkManagedSymlink,
            observed_source_path,
            source_path,
            target_identity: identity(target_identity),
        }),
        Step::RefuseUnmanagedMutation { reason } => {
            contract::SkillStep::RefuseUnmanagedMutation(contract::RefusedSkillStep {
                path,
                skill_name,
                target_id,
                kind: contract::RefusedSkillStepType::RefuseUnmanagedMutation,
                reason,
            })
        }
        Step::Noop { reason } => contract::SkillStep::Noop(contract::NeedlessSkillStep {
            path,
            skill_name,
            target_id,
            kind: contract::NeedlessSkillStepType::Noop,
            reason,
        }),
    }
}

fn project_skill(found: ProjectSkill) -> Option<contract::ProjectSkill> {
    Some(contract::ProjectSkill {
        description: found.description,
        diagnostics: all(found.diagnostics, diagnostic)?,
        invocation: found.invocation.into(),
        markdown_readable: found.markdown_readable,
        name: found.name,
        path: found.path,
        placement: found.placement.into(),
        runtime_dir_id: found.runtime_dir_id.into(),
        skill_md_path: found.skill_md_path,
        token_count: maybe(found.token_count, token_count)?,
        validation_status: found.validation_status.into(),
    })
}

pub(super) fn observations(report: skills::Response) -> Option<contract::SkillObservations> {
    let evidence = report.evidence;
    let incomplete = evidence.harness_incompleteness;
    Some(contract::SkillObservations {
        harness_incompleteness: contract::SkillHarnessIncompleteness {
            exposure: incomplete.exposure,
            exposure_unattributed: incomplete.exposure_unattributed,
            invocation: incomplete.invocation,
            invocation_unattributed: incomplete.invocation_unattributed,
        },
        harnesses: report
            .harnesses
            .into_iter()
            .map(|harness| contract::SkillObservationHarness {
                harness_key: harness.harness_key,
                label: harness.label,
                observability: harness.observability.into(),
            })
            .collect(),
        invocation_lower_bound: evidence.invocation_lower_bound,
        lower_bound: evidence.lower_bound,
        producer_completeness_missing: evidence.producer_completeness_missing,
        producer_proof_valid_until: maybe(report.producer_proof_valid_until, |at| Instant::parse(&at.to_string()))?,
        skills: all(report.skills, observed)?,
        skipped: count(evidence.skipped)?,
    })
}

fn observed(skill: skills::ObservedSkill) -> Option<contract::ObservedSkill> {
    let tally = |row: Tally| {
        Some(contract::SkillObservationTally {
            count: count(row.count)?,
            harness_key: row.harness_key,
            harness_label: row.harness_label,
            last_observed_at: Instant::parse(&row.last_observed_at)?,
            tier: row.tier.into(),
        })
    };
    Some(contract::ObservedSkill {
        deletion_candidate: skill.deletion_candidate,
        last_observed_at: maybe(skill.last_observed_at.as_deref(), Instant::parse)?,
        managed: skill.managed,
        projected_everywhere: skill.projected_everywhere,
        resolved_paths: skill.resolved_paths,
        resolved_paths_truncated: skill.resolved_paths_truncated,
        skill_name: skill.skill_name,
        tallies: all(skill.tallies, tally)?,
        unmanaged_residence: skill.unmanaged_residence.map(|place| match place {
            Residence::RuntimeInstalled => contract::SkillResidence::RuntimeInstalled,
            Residence::ProjectOwned => contract::SkillResidence::ProjectOwned,
            Residence::External => contract::SkillResidence::External,
        }),
        verdict: skill.verdict.into(),
        verdict_provisional: skill.verdict_provisional,
    })
}
