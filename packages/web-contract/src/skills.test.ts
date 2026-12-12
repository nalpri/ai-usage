import { describe, expect, test } from 'bun:test';
import {
  knownSkillProjectPathsSchema,
  projectSkillInventoriesSchema,
  projectSkillMarkdownDocumentSchema,
  projectSkillMarkdownInputSchema,
  saveSkillMarkdownInputSchema,
  skillManagementConfigSchema,
  skillManagementSnapshotSchema,
  skillMarkdownDocumentSchema,
  skillMarkdownSaveResultSchema,
  skillNameInputSchema,
  skillObservationsSchema,
  skillObservationVerdicts,
  skillsContract,
  skillsErrorMap,
  skillsProcedureIntents,
} from './skills';
import { standardValidate } from './test-fixtures/standard-schema';

const emptySnapshot = {
  config: { sourceRepoPath: '/synthetic/source' },
  configured: true,
  diagnostics: [],
  nativeRuleFindings: [],
  projections: [],
  skills: [],
  sourceState: { skillEnabledByName: {}, version: 1 },
  summary: {
    activeSkillCount: 0,
    diagnosticCount: 0,
    healthyProjectionCount: 0,
    skillCount: 0,
    targetCount: 0,
    unhealthyProjectionCount: 0,
    unmanagedEntryCount: 0,
  },
  targets: [],
  unmanagedEntries: [],
};

const procedureNames = [
  'createTargetDirectory',
  'knownProjectPaths',
  'managedMarkdown',
  'observations',
  'previewReconcileAll',
  'projectInventories',
  'projectMarkdown',
  'reconcileAll',
  'reconcileOne',
  'refreshSnapshot',
  'saveConfig',
  'saveManagedMarkdown',
  'snapshot',
  'toggleProjection',
];

describe('Skills oRPC contract', () => {
  test('declares all fourteen operations and the frozen semantic intents', () => {
    expect(Object.keys(skillsContract).sort()).toEqual(procedureNames);
    expect(skillsProcedureIntents).toEqual({
      createTargetDirectory: 'mutation',
      projectInventories: 'query',
      knownProjectPaths: 'query',
      observations: 'query',
      managedMarkdown: 'query',
      previewReconcileAll: 'query',
      projectMarkdown: 'query',
      reconcileAll: 'mutation',
      reconcileOne: 'mutation',
      refreshSnapshot: 'mutation',
      saveConfig: 'mutation',
      saveManagedMarkdown: 'mutation',
      snapshot: 'query',
      toggleProjection: 'mutation',
    });
  });

  test('preserves the frozen HTTP methods independently of semantic query intent', () => {
    expect(
      Object.fromEntries(
        Object.entries(skillsContract).map(([name, procedure]) => [name, procedure['~orpc'].route.method]),
      ),
    ).toEqual({
      createTargetDirectory: 'POST',
      knownProjectPaths: 'GET',
      managedMarkdown: 'POST',
      observations: 'GET',
      previewReconcileAll: 'GET',
      projectInventories: 'GET',
      projectMarkdown: 'GET',
      reconcileAll: 'POST',
      reconcileOne: 'POST',
      refreshSnapshot: 'POST',
      saveConfig: 'POST',
      saveManagedMarkdown: 'POST',
      snapshot: 'GET',
      toggleProjection: 'POST',
    });
  });

  test('exposes only the approved sanitized error families', () => {
    expect(Object.keys(skillsErrorMap).sort()).toEqual([
      'ForbiddenDemo',
      'InvalidInput',
      'SkillsConflict',
      'Unavailable',
    ]);
    expect(skillsErrorMap.SkillsConflict).toMatchObject({ status: 409 });
    expect(JSON.stringify(skillsErrorMap)).not.toContain('/synthetic');
  });

  test('validates a complete synthetic snapshot and rejects unknown wire fields', () => {
    expect(standardValidate(skillManagementSnapshotSchema, emptySnapshot).ok).toBe(true);
    expect(
      standardValidate(skillManagementSnapshotSchema, {
        ...emptySnapshot,
        privatePath: '/real/user/state',
      }).ok,
    ).toBe(false);
  });

  test('accepts discovered entry names a managed skill could never carry', () => {
    // A runtime target holds whatever is on disk. Codex writes a `.system` directory of its own, and
    // validating that name like a managed skill name rejected the entire snapshot, taking every valid
    // entry with it.
    const withDiscoveredEntry = (entryName: string) => ({
      ...emptySnapshot,
      unmanagedEntries: [
        {
          diagnostics: [],
          entryName,
          expectedPath: '/synthetic/target/entry',
          state: 'unmanaged-copy',
          targetId: 'codex',
        },
      ],
    });

    for (const accepted of ['.system', 'Legacy_Skill', 'skill.backup', 'réviseur']) {
      expect(standardValidate(skillManagementSnapshotSchema, withDiscoveredEntry(accepted)).ok).toBe(true);
    }

    for (const rejected of [
      '',
      '.',
      '..',
      'nested/name',
      'nested\\name',
      'bell\u0007',
      'next-line\u0085',
      'application-command\u009f',
      'a'.repeat(256),
    ]) {
      expect(standardValidate(skillManagementSnapshotSchema, withDiscoveredEntry(rejected)).ok).toBe(false);
    }

    // Managed projections keep the strict identifier pattern.
    expect(
      standardValidate(skillManagementSnapshotSchema, {
        ...emptySnapshot,
        projections: withDiscoveredEntry('.system').unmanagedEntries,
      }).ok,
    ).toBe(false);
  });

  test('performs non-invoking JSON-wire preflight before transforms', () => {
    let reads = 0;
    const rootAccessor: Record<string, unknown> = {};
    Object.defineProperty(rootAccessor, 'skillName', {
      enumerable: true,
      get: () => {
        reads += 1;
        return 'valid-skill';
      },
    });
    expect(standardValidate(skillNameInputSchema, rootAccessor).ok).toBe(false);

    const nestedAccessor: Record<string, unknown> = {};
    Object.defineProperty(nestedAccessor, 'sourceRepoPath', {
      enumerable: true,
      get: () => {
        reads += 1;
        return '/synthetic/source';
      },
    });
    expect(
      standardValidate(skillManagementSnapshotSchema, {
        ...emptySnapshot,
        config: nestedAccessor,
      }).ok,
    ).toBe(false);
    expect(reads).toBe(0);

    expect(standardValidate(skillManagementConfigSchema, { nested: { value: Number.POSITIVE_INFINITY } }).ok).toBe(
      false,
    );
    expect(standardValidate(skillManagementConfigSchema, { nested: new Date(0) }).ok).toBe(false);
    expect(standardValidate(skillManagementConfigSchema, { nested: new Blob(['synthetic']) }).ok).toBe(false);
  });

  test('uses the authoritative pure Skills config parser and bounded config collections', () => {
    const parsed = standardValidate(skillManagementConfigSchema, {
      connectors: {
        'agents-project': { consumesTargets: ['codex', 'claude'], enabled: true },
      },
      ignoredTargetFindings: ['synthetic-finding'],
      projectPaths: ['/synthetic/project'],
      projectsRootPath: '/synthetic/projects',
      sourceRepoPath: '/synthetic/source',
      targets: {
        codex: {
          enabled: true,
          kind: 'standard-interop',
          path: '/synthetic/target',
          scope: 'system',
        },
      },
      tokenThresholds: {
        referenceFile: { high: 2, warn: 1 },
        skillMd: { high: 2, warn: 1 },
        totalSkill: { high: 2, warn: 1 },
      },
    });
    expect(parsed.ok).toBe(true);
    expect(standardValidate(skillManagementConfigSchema, { sourceRepoPath: '   ' }).ok).toBe(false);
    expect(
      standardValidate(skillManagementConfigSchema, {
        connectors: { 'Bad Connector': { consumesTargets: [], enabled: true } },
      }).ok,
    ).toBe(false);
    expect(
      standardValidate(skillManagementConfigSchema, {
        connectors: { valid: { consumesTargets: ['bad/target'], enabled: true } },
      }).ok,
    ).toBe(false);
    expect(
      standardValidate(skillManagementConfigSchema, {
        targets: {
          valid: { enabled: true, kind: 'custom', path: ' ', scope: 'project' },
        },
      }).ok,
    ).toBe(false);
    expect(standardValidate(skillManagementConfigSchema, { sourceRepoPath: `/${'a'.repeat(4096)}` }).ok).toBe(false);
    expect(
      standardValidate(skillManagementConfigSchema, {
        ignoredTargetFindings: Array.from({ length: 4097 }, () => 'synthetic'),
      }).ok,
    ).toBe(false);
  });

  test('preflights Skills lists once and still checks the shape of every entry', () => {
    const inventory = { diagnostics: [], observations: [], projectPath: '/synthetic/project' };
    const path = { label: 'Synthetic', path: '/synthetic/project', project: 'synthetic', sessions: 1 };
    for (const [schema, entry] of [
      [projectSkillInventoriesSchema, inventory],
      [knownSkillProjectPathsSchema, path],
    ] as const) {
      let visits = 0;
      const item = new Proxy(entry, {
        getPrototypeOf(target) {
          visits += 1;
          return Reflect.getPrototypeOf(target);
        },
      });
      const result = standardValidate<unknown>(schema, [item]);
      expect(visits).toBe(1);
      expect(result).toEqual({ ok: true, value: [entry] });
      expect(standardValidate<unknown>(schema, [entry, { ...entry, extra: true }])).toEqual({
        ok: false,
        paths: ['1.extra'],
      });
      const accessor = Object.defineProperty({ ...entry }, 'extra', {
        enumerable: true,
        get: () => {
          throw new Error('An entry accessor must never run');
        },
      });
      expect(standardValidate<unknown>(schema, [accessor])).toEqual({ ok: false, paths: [''] });
    }
  });

  test('enforces explicit collection and aggregate output budgets', () => {
    const knownPath = {
      label: 'Synthetic',
      path: '/synthetic/project',
      project: 'synthetic',
      sessions: 1,
    };
    expect(
      standardValidate(
        knownSkillProjectPathsSchema,
        Array.from({ length: 4097 }, () => knownPath),
      ).ok,
    ).toBe(false);
    expect(
      standardValidate(
        knownSkillProjectPathsSchema,
        Array.from({ length: 2050 }, () => ({ ...knownPath, path: `/${'a'.repeat(4095)}` })),
      ).ok,
    ).toBe(false);

    const inventory = { diagnostics: [], observations: [], projectPath: '/synthetic/project' };
    expect(
      standardValidate(
        projectSkillInventoriesSchema,
        Array.from({ length: 4097 }, () => inventory),
      ).ok,
    ).toBe(false);
    expect(
      standardValidate(skillManagementSnapshotSchema, {
        ...emptySnapshot,
        diagnostics: Array.from({ length: 4096 }, () => ({
          code: 'synthetic',
          message: 'a'.repeat(2050),
          severity: 'warning',
        })),
      }).ok,
    ).toBe(false);
  });

  test('uses strict validated names and project markdown inputs', () => {
    expect(standardValidate(skillNameInputSchema, { skillName: 'valid-skill' }).ok).toBe(true);
    expect(standardValidate(skillNameInputSchema, { skillName: '../escape' }).ok).toBe(false);
    expect(standardValidate(skillNameInputSchema, { extra: true, skillName: 'valid-skill' })).toEqual({
      ok: false,
      paths: ['extra'],
    });
    expect(standardValidate(skillNameInputSchema, ['valid-skill'])).toEqual({ ok: false, paths: [''] });

    const parsed = standardValidate(projectSkillMarkdownInputSchema, {
      projectPath: '  /synthetic/project  ',
      runtimeDirId: 'agents-project',
      skillName: 'valid-skill',
    });
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.value.projectPath).toBe('/synthetic/project');
    }
    expect(
      standardValidate(projectSkillMarkdownInputSchema, {
        projectPath: ' ',
        runtimeDirId: 'agents-project',
        skillName: 'valid-skill',
      }).ok,
    ).toBe(false);
  });

  test('enforces the markdown limit in UTF-8 bytes and a lowercase SHA-256', () => {
    const baseSha256 = 'a'.repeat(64);
    const snapshotWithManifestMarkdown = (markdown: string) => ({
      ...emptySnapshot,
      skills: [
        {
          description: 'Synthetic skill',
          diagnostics: [],
          enabled: true,
          manifest: { fields: [], markdown },
          name: 'valid-skill',
          path: '/synthetic/source/valid-skill',
          skillMdPath: '/synthetic/source/valid-skill/SKILL.md',
          validationStatus: 'valid',
        },
      ],
    });
    expect(
      standardValidate(saveSkillMarkdownInputSchema, {
        baseSha256,
        content: 'a'.repeat(262_144),
        skillName: 'valid-skill',
      }).ok,
    ).toBe(true);
    expect(
      standardValidate(saveSkillMarkdownInputSchema, {
        baseSha256,
        content: 'é'.repeat(131_073),
        skillName: 'valid-skill',
      }).ok,
    ).toBe(false);
    expect(
      standardValidate(saveSkillMarkdownInputSchema, {
        baseSha256: 'A'.repeat(64),
        content: '',
        skillName: 'valid-skill',
      }).ok,
    ).toBe(false);

    expect(
      standardValidate(skillMarkdownDocumentSchema, {
        content: 'é'.repeat(131_073),
        path: '/synthetic/source/valid-skill/SKILL.md',
        sha256: baseSha256,
        skillName: 'valid-skill',
      }).ok,
    ).toBe(false);
    expect(
      standardValidate(projectSkillMarkdownDocumentSchema, {
        content: 'é'.repeat(32_769),
        path: '/synthetic/project/.agents/skills/valid-skill/SKILL.md',
        skillName: 'valid-skill',
        truncated: true,
      }).ok,
    ).toBe(false);

    expect(standardValidate(skillManagementSnapshotSchema, snapshotWithManifestMarkdown('a'.repeat(262_144))).ok).toBe(
      true,
    );
    expect(standardValidate(skillManagementSnapshotSchema, snapshotWithManifestMarkdown('a'.repeat(262_145))).ok).toBe(
      false,
    );
    expect(standardValidate(skillManagementSnapshotSchema, snapshotWithManifestMarkdown('é'.repeat(131_073))).ok).toBe(
      false,
    );
  });

  test('carries every observation tier with its harness and never a place to sum them', () => {
    const observations = {
      harnesses: [
        { harnessKey: 'claude', label: 'Claude Code', observability: 'observable' },
        { harnessKey: 'codex', label: 'Codex', observability: 'observable' },
        { harnessKey: 'opencode', label: 'OpenCode', observability: 'observable' },
        { harnessKey: 'cursor', label: 'Cursor', observability: 'not-observable' },
      ],
      harnessIncompleteness: {
        exposure: [],
        exposureUnattributed: false,
        invocation: [],
        invocationUnattributed: false,
      },
      invocationLowerBound: false,
      lowerBound: false,
      producerCompletenessMissing: false,
      producerProofValidUntil: '2026-08-01T10:01:00.000Z',
      skills: [
        {
          deletionCandidate: false,
          lastObservedAt: '2026-08-03T09:01:00.000Z',
          managed: true,
          projectedEverywhere: true,
          resolvedPaths: ['/home/alex/.agents/skills/pr-review'],
          resolvedPathsTruncated: false,
          skillName: 'pr-review',
          tallies: [
            {
              count: 2,
              harnessKey: 'claude',
              harnessLabel: 'Claude Code',
              lastObservedAt: '2026-08-01T09:00:00.000Z',
              tier: 'declared',
            },
            {
              count: 1,
              harnessKey: 'codex',
              harnessLabel: 'Codex',
              lastObservedAt: '2026-08-03T09:01:00.000Z',
              tier: 'inferred',
            },
            {
              count: 4,
              harnessKey: 'codex',
              harnessLabel: 'Codex',
              lastObservedAt: '2026-08-03T09:00:00.000Z',
              tier: 'exposed',
            },
          ],
          unmanagedResidence: null,
          verdict: 'invoked',
          verdictProvisional: false,
        },
      ],
      skipped: 0,
    };

    expect(standardValidate(skillObservationsSchema, observations).ok).toBe(true);
    // A tally without its tier, or without its harness, is not a thing this wire shape can carry.
    expect(
      standardValidate(skillObservationsSchema, {
        ...observations,
        skills: [
          {
            ...observations.skills[0],
            tallies: [{ count: 3, harnessLabel: 'Claude Code', lastObservedAt: '2026-08-01T09:00:00.000Z' }],
          },
        ],
      }).ok,
    ).toBe(false);
    // And there is no field a sum of declared and inferred could be written into.
    expect(
      standardValidate(skillObservationsSchema, {
        ...observations,
        skills: [{ ...observations.skills[0], total: 7 }],
      }).ok,
    ).toBe(false);
    expect(standardValidate(skillObservationsSchema, { ...observations, total: 7 }).ok).toBe(false);
  });

  test('carries invocation, pooled, and producer-completeness state separately and requires each', () => {
    const base = {
      harnesses: [{ harnessKey: 'codex', label: 'Codex', observability: 'observable' }],
      harnessIncompleteness: {
        exposure: [],
        exposureUnattributed: false,
        invocation: [],
        invocationUnattributed: false,
      },
      invocationLowerBound: false,
      lowerBound: true,
      producerCompletenessMissing: false,
      producerProofValidUntil: '2026-08-01T10:01:00.000Z',
      skills: [],
      skipped: 0,
    };

    // The ordinary state of a real store: the exposure catalogue outran the read budget while every
    // recorded invocation is present. One flag cannot express that, which is why there are two.
    expect(standardValidate(skillObservationsSchema, base).ok).toBe(true);
    expect(standardValidate(skillObservationsSchema, { ...base, invocationLowerBound: true }).ok).toBe(true);

    // Required, not optional: a producer that omitted it would leave a consumer guessing whether an
    // absence verdict is safe, and the safe guess and the useful guess are opposites.
    const { invocationLowerBound, ...withoutInvocationBound } = base;
    expect(invocationLowerBound).toBe(false);
    expect(standardValidate(skillObservationsSchema, withoutInvocationBound).ok).toBe(false);
    const { producerCompletenessMissing, ...withoutProducerState } = base;
    expect(producerCompletenessMissing).toBe(false);
    expect(standardValidate(skillObservationsSchema, withoutProducerState).ok).toBe(false);
    const { producerProofValidUntil, ...withoutProducerProofDeadline } = base;
    expect(producerProofValidUntil).toBe('2026-08-01T10:01:00.000Z');
    expect(standardValidate(skillObservationsSchema, withoutProducerProofDeadline).ok).toBe(false);
    expect(standardValidate(skillObservationsSchema, { ...base, producerProofValidUntil: null }).ok).toBe(true);
    expect(standardValidate(skillObservationsSchema, { ...base, producerProofValidUntil: '2026-08-01' }).ok).toBe(
      false,
    );
  });

  test('carries the verdict the server decided, and only the verdicts it may decide', () => {
    const base = {
      harnesses: [{ harnessKey: 'claude', label: 'Claude Code', observability: 'observable' }],
      harnessIncompleteness: {
        exposure: [],
        exposureUnattributed: false,
        invocation: [],
        invocationUnattributed: false,
      },
      invocationLowerBound: false,
      lowerBound: false,
      producerCompletenessMissing: false,
      producerProofValidUntil: '2026-08-01T10:01:00.000Z',
      skills: [
        {
          deletionCandidate: true,
          // A skill with no observation at all still travels: dropping it would erase the deletion
          // verdict this family exists to produce.
          lastObservedAt: null,
          managed: true,
          projectedEverywhere: true,
          resolvedPaths: [],
          resolvedPathsTruncated: false,
          skillName: 'never-used',
          tallies: [],
          unmanagedResidence: null,
          verdict: 'never-observed',
          verdictProvisional: false,
        },
      ],
      skipped: 0,
    };

    expect(standardValidate(skillObservationsSchema, base).ok).toBe(true);
    for (const verdict of skillObservationVerdicts) {
      expect(standardValidate(skillObservationsSchema, { ...base, skills: [{ ...base.skills[0], verdict }] }).ok).toBe(
        true,
      );
    }
    // "observed" is not a verdict: it does not distinguish being used from being offered.
    for (const verdict of ['observed', 'unmanaged', 'exposed']) {
      expect(standardValidate(skillObservationsSchema, { ...base, skills: [{ ...base.skills[0], verdict }] }).ok).toBe(
        false,
      );
    }
    // The provisional marker is required, so a producer cannot omit the fact that an absence claim
    // rests on an incomplete read.
    const { verdictProvisional, ...withoutProvisional } = base.skills[0] as Record<string, unknown>;
    expect(verdictProvisional).toBe(false);
    expect(standardValidate(skillObservationsSchema, { ...base, skills: [withoutProvisional] }).ok).toBe(false);
  });

  test('carries the residence of an unmanaged name, and only the residences the join may decide', () => {
    const base = {
      harnesses: [{ harnessKey: 'claude', label: 'Claude Code', observability: 'observable' }],
      harnessIncompleteness: {
        exposure: [],
        exposureUnattributed: false,
        invocation: [],
        invocationUnattributed: false,
      },
      invocationLowerBound: false,
      lowerBound: false,
      producerCompletenessMissing: false,
      producerProofValidUntil: '2026-08-01T10:01:00.000Z',
      skills: [
        {
          deletionCandidate: false,
          lastObservedAt: '2026-08-01T09:05:00.000Z',
          managed: false,
          projectedEverywhere: false,
          resolvedPaths: [],
          resolvedPathsTruncated: false,
          skillName: 'agent-memory',
          tallies: [],
          unmanagedResidence: 'runtime-installed',
          verdict: 'never-observed',
          verdictProvisional: false,
        },
      ],
      skipped: 0,
    };

    for (const unmanagedResidence of ['runtime-installed', 'project-owned', 'external', null]) {
      expect(
        standardValidate(skillObservationsSchema, { ...base, skills: [{ ...base.skills[0], unmanagedResidence }] }).ok,
      ).toBe(true);
    }
    // Required, and a closed vocabulary: a producer cannot invent a fourth population, and cannot
    // silently omit the classification the adoption surface segments by.
    for (const unmanagedResidence of ['bundled', 'unknown', 'managed']) {
      expect(
        standardValidate(skillObservationsSchema, { ...base, skills: [{ ...base.skills[0], unmanagedResidence }] }).ok,
      ).toBe(false);
    }
    const { unmanagedResidence, ...withoutResidence } = base.skills[0] as Record<string, unknown>;
    expect(unmanagedResidence).toBe('runtime-installed');
    expect(standardValidate(skillObservationsSchema, { ...base, skills: [withoutResidence] }).ok).toBe(false);
  });

  test('accepts an unresolved observation and refuses to lose it to the managed-name pattern', () => {
    const unresolved = {
      harnesses: [{ harnessKey: 'claude', label: 'Claude Code', observability: 'observable' }],
      harnessIncompleteness: {
        exposure: [],
        exposureUnattributed: false,
        invocation: [],
        invocationUnattributed: false,
      },
      invocationLowerBound: false,
      lowerBound: false,
      producerCompletenessMissing: false,
      producerProofValidUntil: '2026-08-01T10:01:00.000Z',
      skills: [
        {
          deletionCandidate: false,
          lastObservedAt: '2026-08-01T09:05:00.000Z',
          managed: false,
          projectedEverywhere: false,
          // A harness-bundled skill: it resolves to no inventory entry and to no directory. Both
          // are states, and both must survive the presentation edge (ADR 0022).
          resolvedPaths: [],
          resolvedPathsTruncated: false,
          skillName: 'artifact-design',
          tallies: [
            {
              count: 1,
              harnessKey: 'claude',
              harnessLabel: 'Claude Code',
              lastObservedAt: '2026-08-01T09:05:00.000Z',
              tier: 'declared',
            },
          ],
          unmanagedResidence: 'external',
          verdict: 'invoked-unmanaged',
          verdictProvisional: false,
        },
      ],
      skipped: 0,
    };

    expect(standardValidate(skillObservationsSchema, unresolved).ok).toBe(true);
    // Names the managed pattern would reject are still valid observed names.
    for (const skillName of ['Artifact_Design', 'plugin:code-review', 'skill.with.dots', 'ünïcødé']) {
      expect(
        standardValidate(skillObservationsSchema, { ...unresolved, skills: [{ ...unresolved.skills[0], skillName }] }),
      ).toMatchObject({ ok: true });
    }
    // Control characters are the one class that cannot be rendered as text.
    expect(
      standardValidate(skillObservationsSchema, {
        ...unresolved,
        skills: [{ ...unresolved.skills[0], skillName: `bad${String.fromCodePoint(7)}name` }],
      }).ok,
    ).toBe(false);
    expect(
      standardValidate(skillObservationsSchema, { ...unresolved, skills: [{ ...unresolved.skills[0], skillName: '' }] })
        .ok,
    ).toBe(false);
  });

  test('requires the harness roster and a canonical timestamp on every observation count', () => {
    const base = {
      harnesses: [{ harnessKey: 'cursor', label: 'Cursor', observability: 'not-observable' }],
      harnessIncompleteness: {
        exposure: [],
        exposureUnattributed: false,
        invocation: [],
        invocationUnattributed: true,
      },
      invocationLowerBound: true,
      lowerBound: true,
      producerCompletenessMissing: false,
      producerProofValidUntil: null,
      skills: [],
      skipped: 2,
    };

    expect(standardValidate(skillObservationsSchema, base).ok).toBe(true);
    // An empty roster would leave a consumer unable to tell "cannot observe" from "observed nothing".
    expect(standardValidate(skillObservationsSchema, { ...base, harnesses: [] }).ok).toBe(false);
    expect(
      standardValidate(skillObservationsSchema, {
        ...base,
        harnesses: [{ harnessKey: 'cursor', label: 'Cursor', observability: 'partial' }],
      }).ok,
    ).toBe(false);
    expect(
      standardValidate(skillObservationsSchema, {
        ...base,
        skills: [
          {
            deletionCandidate: false,
            lastObservedAt: '2026-08-01',
            managed: true,
            projectedEverywhere: false,
            resolvedPaths: [],
            resolvedPathsTruncated: false,
            skillName: 'improve',
            tallies: [
              {
                count: 1,
                harnessKey: 'claude',
                harnessLabel: 'Claude Code',
                lastObservedAt: '2026-08-01T09:00:00.000Z',
                tier: 'declared',
              },
            ],
            unmanagedResidence: null,
            verdict: 'invoked',
            verdictProvisional: false,
          },
        ],
      }).ok,
    ).toBe(false);
    expect(standardValidate(skillObservationsSchema, { ...base, skipped: -1 }).ok).toBe(false);
  });

  test('keeps dirty-draft save outcomes in the successful output channel', () => {
    for (const reason of ['conflict', 'not-found', 'too-large'] as const) {
      expect(standardValidate(skillMarkdownSaveResultSchema, { reason }).ok).toBe(true);
    }
    expect(standardValidate(skillMarkdownSaveResultSchema, { reason: 'raw-filesystem-error' }).ok).toBe(false);
    expect(
      standardValidate(skillMarkdownSaveResultSchema, {
        document: {
          content: '# Skill',
          path: '/synthetic/source/valid-skill/SKILL.md',
          sha256: 'b'.repeat(64),
          skillName: 'valid-skill',
        },
        snapshot: emptySnapshot,
      }).ok,
    ).toBe(true);
  });
});
