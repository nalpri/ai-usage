import { describe, expect, test } from 'bun:test';
import { FIXTURE_SKILL_NAMES } from '@ai-usage/local-machine/testing/harness-home';
import { decodeOwned } from '@ai-usage/report-core/schema-boundary';
import type { SkillObservation } from '@ai-usage/report-core/skill-observation';
import { COMPLETE_SKILL_OBSERVATION_EVIDENCE } from '@ai-usage/report-core/skill-observation-evidence';
import { createSkillObservationDataset } from '@ai-usage/report-core/skill-observation-summary';
import { skillObservationsSchema } from '@ai-usage/web-contract/skills';
import { isSuccess } from 'effect/Result';
import {
  createE2ESkillTargetDirectory,
  previewE2EReconcileAllSkills,
  readE2EKnownSkillProjectPaths,
  readE2ESkillManagementSnapshot,
  readE2ESkillObservations,
  readE2ESkillProjectInventories,
  readExtendedE2EKnownSkillProjectPaths,
  readExtendedE2ESkillProjectInventories,
  reconcileAllE2ESkills,
  reconcileE2ESkill,
  toggleE2ESkill,
  writeE2ESkillManagementConfig,
  writeE2ESkillMarkdown,
} from '../../e2e/fixtures/skills-e2e-fixture.server';
import { joinSkillObservations } from './skill-observation-join';

/**
 * The skill names of the shared synthetic home (`seedHarnessHome({ skillSignals: true })`) that
 * resolve to no managed inventory entry: a Claude Code bundled skill, a Codex skill both offered
 * and read, and a Codex skill offered but never read.
 */
const E2E_UNMANAGED_OBSERVED_SKILLS = {
  claudeBundled: 'artifact-design',
  codexOfferedAndRead: 'pr-review',
  codexOfferedOnly: 'imagegen',
} as const;

/**
 * The project-local skill the project inventory above already carries. Kept out of
 * `E2E_UNMANAGED_OBSERVED_SKILLS`, which is pinned to the names the shared synthetic harness home
 * seeds; this one is a fixture of *this* runtime's project inventory, not of that home.
 */
const E2E_PROJECT_OBSERVED_SKILL = 'skill-name';

/**
 * The unmanaged runtime-directory entry the snapshot already carries. Naming it here as an observed
 * skill is what turns it into a runtime-installed adoption candidate through the real join.
 */
const E2E_RUNTIME_INSTALLED_OBSERVED_SKILL = 'legacy-local-copy';

const e2eObservation = (
  harnessKey: string,
  tier: SkillObservation['tier'],
  skillName: string,
  ordinal: number,
  resolvedPath: string | null = null,
): SkillObservation => ({
  argsPresent: null,
  harnessKey,
  observationKey: `${harnessKey}-${tier}-${skillName}-${ordinal}`,
  observedAt: new Date(Date.UTC(2026, 7, 1, 9, ordinal)).toISOString(),
  projectPath: '/fixture/projects/alpha',
  resolvedPath,
  sessionId: `${harnessKey}-fixture-session`,
  skillName,
  success: null,
  tier,
});

/**
 * A deterministic observation set covering every reading the surface has to get right:
 * a mixed-tier managed skill, a managed skill nothing observed (deletion candidate), unmanaged
 * skills that were observed (adoption candidates), a skill offered but never read, and Cursor —
 * which contributes nothing because it cannot observe, and must never be drawn as a zero.
 */
const e2eObservations: readonly SkillObservation[] = [
  e2eObservation('claude', 'declared', 'alpha-skill', 1, '/fixture/source/skills/alpha-skill'),
  e2eObservation('claude', 'declared', 'alpha-skill', 2, '/fixture/source/skills/alpha-skill'),
  e2eObservation('claude', 'declared', 'alpha-skill', 3, '/fixture/source/skills/alpha-skill'),
  e2eObservation('opencode', 'declared', 'alpha-skill', 4),
  e2eObservation('codex', 'exposed', 'alpha-skill', 5),
  e2eObservation('codex', 'exposed', 'alpha-skill', 6),
  e2eObservation('codex', 'inferred', 'alpha-skill', 7),
  e2eObservation('claude', 'declared', E2E_UNMANAGED_OBSERVED_SKILLS.claudeBundled, 8),
  e2eObservation('codex', 'exposed', E2E_UNMANAGED_OBSERVED_SKILLS.codexOfferedAndRead, 9),
  e2eObservation('codex', 'inferred', E2E_UNMANAGED_OBSERVED_SKILLS.codexOfferedAndRead, 10),
  e2eObservation('codex', 'exposed', E2E_UNMANAGED_OBSERVED_SKILLS.codexOfferedOnly, 11),
  // A skill that lives in a project's own runtime directory rather than the managed source
  // repository. Deliberately named for the project inventory above, so selecting it in the tree
  // exercises the project-skill detail branch — the branch that shipped with no observations at all
  // because every fixture before this one selected a global skill.
  e2eObservation(
    'opencode',
    'declared',
    E2E_PROJECT_OBSERVED_SKILL,
    12,
    '/fixture/projects/opaque-project-source/.agents/skills/skill-name',
  ),
  e2eObservation('codex', 'inferred', E2E_PROJECT_OBSERVED_SKILL, 13),
  // The adoptable backlog: a copy sitting in a runtime skills directory with no managed source
  // behind it, which some harness recorded being used. Without this the "To adopt" group had no
  // population at all, so nothing exercised the ranked backlog or its gated action.
  e2eObservation(
    'claude',
    'declared',
    E2E_RUNTIME_INSTALLED_OBSERVED_SKILL,
    14,
    '/fixture/targets/codex/legacy-local-copy',
  ),
  e2eObservation('codex', 'inferred', E2E_RUNTIME_INSTALLED_OBSERVED_SKILL, 15),
];

describe('Skills E2E mutation backend', () => {
  test('keeps the stable visual fixture free of opaque route data', () => {
    const knownPaths = readE2EKnownSkillProjectPaths();
    const inventories = readE2ESkillProjectInventories();
    expect(knownPaths.ok && knownPaths.data.some((entry) => entry.path.includes('opaque'))).toBe(false);
    expect(inventories.ok && inventories.data.some((entry) => entry.projectPath.includes('opaque'))).toBe(false);
  });

  test('keeps the opaque project routes backed by synthetic data', () => {
    const knownPaths = readExtendedE2EKnownSkillProjectPaths();
    const inventories = readExtendedE2ESkillProjectInventories();
    expect(knownPaths.ok && knownPaths.data[0]).toMatchObject({
      label: 'opaque-project-source',
      path: '/fixture/projects/opaque-project-source',
    });
    expect(inventories.ok && inventories.data[0]).toMatchObject({
      observations: [{ name: 'skill-name' }],
      projectPath: '/fixture/projects/opaque-project-source',
    });
    expect(knownPaths.ok && knownPaths.data).toContainEqual(
      expect.objectContaining({
        label: 'opaque-project-source',
        path: '/fixture/work/opaque-project-source',
      }),
    );
    expect(inventories.ok && inventories.data).toContainEqual(
      expect.objectContaining({
        observations: [expect.objectContaining({ name: 'twin-skill' })],
        projectPath: '/fixture/work/opaque-project-source',
      }),
    );
  });

  test('serves an observation set covering all three tiers with Cursor not observable', () => {
    const result = readE2ESkillObservations();
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    // It must survive the same presentation edge the real read does.
    expect(isSuccess(decodeOwned(skillObservationsSchema)(result.data))).toBe(true);
    expect(result.data.producerProofValidUntil).toBe('2099-01-01T00:00:00.000Z');
    expect(result.data.harnesses).toEqual([
      { harnessKey: 'claude', label: 'Claude Code', observability: 'observable' },
      { harnessKey: 'codex', label: 'Codex', observability: 'observable' },
      { harnessKey: 'opencode', label: 'OpenCode', observability: 'observable' },
      { harnessKey: 'cursor', label: 'Cursor', observability: 'not-observable' },
    ]);
    const tiers = new Set(result.data.skills.flatMap((skill) => skill.tallies.map(({ tier }) => tier)));
    expect([...tiers].sort()).toEqual(['declared', 'exposed', 'inferred']);
    // Cursor contributes no tally at all, so nothing downstream can render it as a count.
    expect(result.data.skills.flatMap((skill) => skill.tallies).some(({ harnessKey }) => harnessKey === 'cursor')).toBe(
      false,
    );
    // A managed skill observed at more than one tier, and unmanaged names that resolve to nothing.
    expect(result.data.skills.find(({ skillName }) => skillName === 'alpha-skill')?.tallies.length).toBeGreaterThan(2);
    expect(result.data.skills.find(({ skillName }) => skillName === 'artifact-design')?.resolvedPaths).toEqual([]);
  });

  test('serves what the join of this server makes of those observations', () => {
    const { projections, skills, targets, unmanagedEntries } = readE2ESkillManagementSnapshot().data;
    expect(readE2ESkillObservations().data).toEqual(
      joinSkillObservations({
        observations: createSkillObservationDataset(
          e2eObservations,
          COMPLETE_SKILL_OBSERVATION_EVIDENCE,
          '2099-01-01T00:00:00.000Z',
        ),
        // The same residence inputs production wires: the snapshot's runtime-directory entries and the
        // scan's project roots, so `skill-name` classifies as project-owned and the bundled ones as
        // external.
        projectPathPrefixes: ['/fixture/projects/opaque-project-source', '/fixture/work/opaque-project-source'],
        projections,
        skills,
        targets,
        unmanagedEntryNames: unmanagedEntries.map((entry) => entry.entryName),
      }),
    );
  });

  test('names the same unmanaged skills the shared synthetic home seeds', () => {
    // The e2e runtime serves a fixture rather than a collected store, so this keeps its vocabulary
    // pinned to what `seedHarnessHome({ skillSignals: true })` actually produces. If that fixture's
    // names change, the surface under test stops standing in for a real collection and this fails.
    const seededUnmanaged = [
      FIXTURE_SKILL_NAMES.claudeUnresolved,
      FIXTURE_SKILL_NAMES.codexExposed,
      FIXTURE_SKILL_NAMES.codexUnread,
    ];
    expect(Object.values(E2E_UNMANAGED_OBSERVED_SKILLS).sort()).toEqual([...seededUnmanaged].sort());
  });

  test('provides deterministic responses for every Skills mutation', () => {
    expect(writeE2ESkillManagementConfig({ sourceRepoPath: '/fixture/changed' }).ok).toBe(true);
    expect(toggleE2ESkill({ enabled: false, skillName: 'alpha-skill' }).ok).toBe(true);
    expect(reconcileE2ESkill('alpha-skill').ok).toBe(true);
    expect(reconcileAllE2ESkills().ok).toBe(true);
    expect(previewE2EReconcileAllSkills().ok).toBe(true);
    expect(createE2ESkillTargetDirectory({ targetId: 'codex' }).ok).toBe(true);
    expect(
      writeE2ESkillMarkdown({
        baseSha256: 'a'.repeat(64),
        content: '# Changed fixture\n',
        skillName: 'alpha-skill',
      }).ok,
    ).toBe(true);
  });
});
