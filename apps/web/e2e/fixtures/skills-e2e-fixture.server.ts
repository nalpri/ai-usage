import type {
  Projection,
  ProjectionAction,
  ProjectSkillInventory,
  SkillManagementConfig,
  SkillManagementSnapshot,
  SkillMarkdownDocument,
  SkillMarkdownWriteInput,
  SkillTarget,
  SkillTargetDirectoryInput,
  SkillToggleInput,
  SourceSkill,
  UnmanagedEntry,
} from '@ai-usage/skills';
import { ownedParser } from '@ai-usage/web-contract/schema-conventions';
import {
  type ProjectSkillMarkdownDocument,
  type ProjectSkillMarkdownInput,
  type SkillObservations,
  skillObservationsSchema,
} from '@ai-usage/web-contract/skills';
import recordedObservations from './skill-observations.json' with { type: 'json' };

interface Answer<Data> {
  data: Data;
  ok: true;
}

interface KnownProject {
  label: string;
  path: string;
  project: string;
  sessions: number;
}

interface SkillMarkdownSaved {
  document: SkillMarkdownDocument;
  snapshot: SkillManagementSnapshot;
}

interface SkillReconciled {
  actions: readonly ProjectionAction[];
  snapshot: SkillManagementSnapshot;
}

const target = (id: string, label: string, missing = false): SkillTarget => ({
  enabled: true,
  id,
  kind: 'standard-interop',
  label,
  missing,
  observed: !missing,
  path: `/fixture/targets/${id}`,
  scope: 'system',
});

const skill = (name: string): SourceSkill => ({
  description: `${name} deterministic Playwright fixture`,
  diagnostics: [],
  enabled: true,
  manifest: {
    description: `${name} deterministic Playwright fixture`,
    fields: [],
    // The library leaves it out: a page reads the text of one Skill by itself.
    markdown: '',
    name,
  },
  name,
  path: `/fixture/source/skills/${name}`,
  skillMdPath: `/fixture/source/skills/${name}/SKILL.md`,
  tokenCount: { approximate: true, references: 0, skillMd: 4, total: 4 },
  validationStatus: 'valid',
});

const projection = (skillName: string, targetId: string, state: Projection['state']): Projection => ({
  diagnostics: [],
  expectedPath: `/fixture/targets/${targetId}/${skillName}`,
  skillName,
  state,
  targetId,
});

const unmanagedEntry = (entryName: string, targetId: string, state: UnmanagedEntry['state']): UnmanagedEntry => ({
  actualPath: `/fixture/targets/${targetId}/${entryName}`,
  diagnostics: [],
  entryName,
  expectedPath: `/fixture/targets/${targetId}/${entryName}`,
  state,
  targetId,
});

const betaSkill: SourceSkill = {
  ...skill('beta-skill'),
  diagnostics: [
    {
      code: 'SkillMarkdownTokenWarning',
      message: 'SKILL.md is approaching the recommended token limit.',
      severity: 'warning',
      skillName: 'beta-skill',
      tokenMeasurement: { observed: 1240, threshold: 1000, unit: 'tokens' },
    },
    {
      code: 'SkillReferenceTokenWarning',
      message: 'Reference files are approaching the recommended token limit.',
      severity: 'warning',
      skillName: 'beta-skill',
      tokenMeasurement: { observed: 2400, threshold: 2000, unit: 'tokens' },
    },
  ],
  validationStatus: 'warning',
};

const skills = [skill('alpha-skill'), betaSkill];
const targets = [target('claude', 'Claude Code'), target('codex', 'Codex', true)];
const projections = [
  projection('alpha-skill', 'claude', 'linked'),
  projection('alpha-skill', 'codex', 'missing'),
  projection('beta-skill', 'claude', 'linked'),
  projection('beta-skill', 'codex', 'linked'),
];

const snapshot: SkillManagementSnapshot = {
  config: {
    sourceRepoPath: '/fixture/source',
    targets: Object.fromEntries(
      targets.map((entry) => [entry.id, { enabled: true, kind: entry.kind, path: entry.path, scope: entry.scope }]),
    ),
  },
  configured: true,
  diagnostics: [],
  nativeRuleFindings: [],
  projections,
  skills,
  sourceState: {
    skillEnabledByName: { 'alpha-skill': true, 'beta-skill': true },
    version: 1,
  },
  summary: {
    activeSkillCount: 2,
    diagnosticCount: 2,
    healthyProjectionCount: 3,
    skillCount: 2,
    targetCount: 2,
    unhealthyProjectionCount: 1,
    unmanagedEntryCount: 1,
  },
  targets,
  unmanagedEntries: [unmanagedEntry('legacy-local-copy', 'codex', 'unmanaged-copy')],
};

const snapshotCopy = (overrides: Partial<SkillManagementSnapshot> = {}): SkillManagementSnapshot => ({
  ...structuredClone(snapshot),
  ...overrides,
});

const reconciledAction: ProjectionAction = {
  path: '/fixture/targets/codex/alpha-skill',
  skillName: 'alpha-skill',
  sourcePath: '/fixture/source/skills/alpha-skill',
  targetId: 'codex',
  targetIdentity: { canonicalPath: '/fixture/targets/codex', dev: '1', ino: '2' },
  type: 'create-symlink',
};

const reconcileResult = (actions: readonly ProjectionAction[]): Answer<SkillReconciled> => ({
  data: { actions, snapshot: snapshotCopy() },
  ok: true,
});

export const readE2ESkillManagementSnapshot = (): Answer<SkillManagementSnapshot> => ({
  data: snapshotCopy(),
  ok: true,
});

export const readE2ERefreshedSkillManagementSnapshot = (): Answer<SkillManagementSnapshot> => {
  const remainingSkills = skills.filter((entry) => entry.name !== 'alpha-skill');
  return {
    data: snapshotCopy({
      projections: projections.filter((entry) => entry.skillName !== 'alpha-skill'),
      skills: remainingSkills,
      sourceState: { skillEnabledByName: { 'beta-skill': true }, version: 1 },
      summary: {
        ...snapshot.summary,
        activeSkillCount: remainingSkills.length,
        healthyProjectionCount: 2,
        skillCount: remainingSkills.length,
        unhealthyProjectionCount: 0,
      },
    }),
    ok: true,
  };
};
export const readE2EKnownSkillProjectPaths = (): Answer<readonly KnownProject[]> => ({
  data: [
    {
      label: 'customer-analytics-platform-with-an-exceptionally-long-scope-name',
      path: '/fixture/projects/customer-analytics-platform-with-an-exceptionally-long-scope-name',
      project: 'customer-analytics-platform',
      sessions: 1,
    },
  ],
  ok: true,
});

export const readE2ESkillProjectInventories = (): Answer<readonly ProjectSkillInventory[]> => ({
  data: [],
  ok: true,
});

export const readExtendedE2EKnownSkillProjectPaths = (): Answer<readonly KnownProject[]> => ({
  data: [
    {
      label: 'opaque-project-source',
      path: '/fixture/projects/opaque-project-source',
      project: 'opaque-project',
      sessions: 1,
    },
    {
      label: 'opaque-project-source',
      path: '/fixture/work/opaque-project-source',
      project: 'opaque-project-twin',
      sessions: 1,
    },
    {
      label: 'customer-analytics-platform-with-an-exceptionally-long-scope-name',
      path: '/fixture/projects/customer-analytics-platform-with-an-exceptionally-long-scope-name',
      project: 'customer-analytics-platform',
      sessions: 1,
    },
  ],
  ok: true,
});

export const readExtendedE2ESkillProjectInventories = (): Answer<readonly ProjectSkillInventory[]> => ({
  data: [
    {
      diagnostics: [],
      observations: [
        {
          description: 'Opaque project skill fixture',
          diagnostics: [],
          invocation: 'auto',
          markdownReadable: true,
          name: 'skill-name',
          path: '/fixture/projects/opaque-project-source/.agents/skills/skill-name',
          placement: 'owned-directory',
          runtimeDirId: 'agents-project',
          skillMdPath: '/fixture/projects/opaque-project-source/.agents/skills/skill-name/SKILL.md',
          tokenCount: { approximate: true, references: 0, skillMd: 4, total: 4 },
          validationStatus: 'valid',
        },
      ],
      projectPath: '/fixture/projects/opaque-project-source',
    },
    {
      diagnostics: [],
      observations: [
        {
          description: 'Opaque twin project skill fixture',
          diagnostics: [],
          invocation: 'auto',
          markdownReadable: true,
          name: 'twin-skill',
          path: '/fixture/work/opaque-project-source/.agents/skills/twin-skill',
          placement: 'owned-directory',
          runtimeDirId: 'agents-project',
          skillMdPath: '/fixture/work/opaque-project-source/.agents/skills/twin-skill/SKILL.md',
          tokenCount: { approximate: true, references: 0, skillMd: 4, total: 4 },
          validationStatus: 'valid',
        },
      ],
      projectPath: '/fixture/work/opaque-project-source',
    },
  ],
  ok: true,
});

export const writeE2ESkillManagementConfig = (config: SkillManagementConfig): Answer<SkillManagementSnapshot> => ({
  data: snapshotCopy({ config: { ...snapshot.config, ...config } }),
  ok: true,
});

export const toggleE2ESkill = (input: SkillToggleInput): Answer<SkillReconciled> => {
  const nextSkills = skills.map((entry) =>
    entry.name === input.skillName ? { ...entry, enabled: input.enabled } : entry,
  );
  return {
    data: {
      actions: [],
      snapshot: snapshotCopy({
        skills: nextSkills,
        sourceState: {
          skillEnabledByName: Object.fromEntries(nextSkills.map((entry) => [entry.name, entry.enabled])),
          version: 1,
        },
      }),
    },
    ok: true,
  };
};

export const reconcileE2ESkill = (_skillName: string): Answer<SkillReconciled> => reconcileResult([reconciledAction]);

export const reconcileAllE2ESkills = (): Answer<SkillReconciled> => reconcileResult([reconciledAction]);

export const previewE2EReconcileAllSkills = (): Answer<SkillReconciled> => reconcileResult([reconciledAction]);

export const createE2ESkillTargetDirectory = (input: SkillTargetDirectoryInput): Answer<SkillManagementSnapshot> => ({
  data: snapshotCopy({
    targets: targets.map((entry) =>
      entry.id === input.targetId ? { ...entry, missing: false, observed: true } : entry,
    ),
  }),
  ok: true,
});

export const readE2EProjectSkillMarkdown = (
  input: ProjectSkillMarkdownInput,
): Answer<ProjectSkillMarkdownDocument> => ({
  data: {
    content: `# ${input.skillName}\n\nDeterministic project fixture.\n`,
    path: `${input.projectPath}/.agents/skills/${input.skillName}/SKILL.md`,
    skillName: input.skillName,
    truncated: false,
  },
  ok: true,
});

/**
 * What harnesses were seen to do with these skills, as the server joins it with the inventory above. It has every reading
 * that the page has to get right: a managed skill seen in more than one way, one that nothing ever used, unmanaged ones
 * that were used, one that was offered and never read, and Cursor, which cannot tell and is never drawn as a zero.
 */
export const readE2ESkillObservations = (): Answer<SkillObservations> => ({
  data: ownedParser(skillObservationsSchema, 'Skill observations')(recordedObservations),
  ok: true,
});

export const readE2ESkillMarkdown = (skillName: string): Answer<SkillMarkdownDocument> => ({
  data: {
    content: `# ${skillName}\n\nDeterministic Playwright fixture.\n`,
    path: `/fixture/source/skills/${skillName}/SKILL.md`,
    sha256: skillName === 'alpha-skill' ? 'a'.repeat(64) : 'b'.repeat(64),
    skillName,
  },
  ok: true,
});

export const writeE2ESkillMarkdown = (input: SkillMarkdownWriteInput): Answer<SkillMarkdownSaved> => ({
  data: {
    document: {
      content: input.content,
      path: `/fixture/source/skills/${input.skillName}/SKILL.md`,
      sha256: input.baseSha256,
      skillName: input.skillName,
    },
    snapshot: snapshotCopy(),
  },
  ok: true,
});
