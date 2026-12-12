import fs from 'node:fs';
import path from 'node:path';
import { createSkillsConfigStore } from '@ai-usage/local-machine/skills-config';
import { readLocalSourcePolicyOverrides } from '@ai-usage/local-machine/source-policy-config';
import {
  SKILL_OBSERVATION_OBSERVABLE_HARNESS_KEYS,
  SKILL_OBSERVATION_PRODUCER_READ_MAX_AGE_MS,
} from '@ai-usage/report-core/skill-observation-evidence';
import type { SkillObservationDataset } from '@ai-usage/report-core/skill-observation-summary';
import { enabledSessionHarnessKeys, type SourcePolicyOverrides } from '@ai-usage/report-core/source-control';
import type { SkillManagementConfig, SkillManagementConfigDocument, SkillManagementSnapshot } from '@ai-usage/skills';
import { projectSkillDirectories } from '@ai-usage/skills';
import { createSkillsApplication } from '@ai-usage/skills/application';
import { usageStoreErrorReasonFrom, usageStorePath } from '@ai-usage/usage-store/reader';
import { joinSkillObservations } from './skill-observation-join';
import type { KnownSkillProjectPath, SkillsServerAdapter, SkillsServerResult } from './skills-contracts';
import { createLiveUsageReadModel, createSqliteUsageReadModel, type UsageReadModel } from './usage-read-model.server';
import { resolveUsageWebRuntimePaths } from './usage-runtime-paths.server';

const toJson = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

// `Effect.runPromise` rejects with the typed failure itself (or the defect), so
// the rejection needs no unwrapping before it is sanitized here.
const errorResult = (error: unknown): SkillsServerResult<never> => {
  const record = typeof error === 'object' && error !== null ? (error as Record<string, unknown>) : {};
  return {
    ok: false,
    error: {
      message: error instanceof Error ? error.message : String(error),
      tag: typeof record._tag === 'string' ? record._tag : 'Error',
    },
  };
};

interface ProjectPathSource {
  label?: string;
  machineId?: string;
  machineLabel?: string;
  project: string;
  sessions?: number;
  sourcePath?: string | null;
}

interface ProjectPathRow {
  project: string;
  rawProject?: string;
  source?: {
    machineId?: string;
    machineLabel?: string;
    sourcePath?: string | null;
  };
}

interface ProjectPathSourcePayload {
  projectGroups?: readonly {
    grouped?: boolean;
    id: string;
    name: string;
    sources: readonly ProjectPathSource[];
  }[];
  rows?: readonly ProjectPathRow[];
  sources?: readonly ProjectPathSource[];
}

interface KnownSkillProjectPathOptions {
  directoryExists?: (projectPath: string) => boolean;
  // Tool-managed data locations (agent worktrees, caches) are not user
  // projects even when they carry a `.git` marker.
  excludedPathPrefixes?: readonly string[];
  homePath?: string;
  isProjectRoot?: (projectPath: string) => boolean;
  localMachineId?: string;
}

export const skillManagementSnapshotForClient = (snapshot: SkillManagementSnapshot): SkillManagementSnapshot => ({
  ...snapshot,
  skills: snapshot.skills.map((skill) => ({
    ...skill,
    manifest: {
      ...skill.manifest,
      markdown: '',
    },
  })),
});

const pathEntryLabel = (entry: { project: string }) => entry.project;

/**
 * Report labels carry a ` — <machine>` suffix so a fleet view can tell two machines apart. This
 * surface is already filtered to the local machine, so the suffix restates the only possible value
 * on every row — and it is what pushed real project names into ellipsis in the tree.
 */
const stripMachineSuffix = (label: string, machineLabel: string | undefined): string => {
  if (!machineLabel) {
    return label;
  }
  const suffix = ` — ${machineLabel}`;
  return label.endsWith(suffix) ? label.slice(0, -suffix.length) : label;
};

/**
 * Agent worktree checkouts under a repo's tool directory are working copies of that repo, not
 * projects of their own. Listing each one duplicated the repo once per concurrent session — the
 * operator's tree carried the same project four times.
 */
const WORKTREE_CHECKOUT_PATTERN = /\/\.claude\/worktrees(?:\/|$)/u;

const addKnownProjectPath = (
  entries: Map<string, KnownSkillProjectPath>,
  input: {
    groupId?: string | undefined;
    groupLabel?: string | undefined;
    label?: string | undefined;
    machineId?: string | undefined;
    machineLabel?: string | undefined;
    path?: string | null | undefined;
    project: string;
    sessions?: number;
  },
  options: KnownSkillProjectPathOptions,
) => {
  if (options.localMachineId && input.machineId && input.machineId !== options.localMachineId) {
    return;
  }
  const rawProjectPath = input.path?.trim();
  if (!rawProjectPath) {
    return;
  }
  const projectPath = path.resolve(rawProjectPath);
  if (options.homePath !== undefined && projectPath === path.resolve(options.homePath)) {
    return;
  }
  if (WORKTREE_CHECKOUT_PATTERN.test(projectPath)) {
    return;
  }
  if (
    options.excludedPathPrefixes?.some((prefix) => {
      const resolvedPrefix = path.resolve(prefix);
      return projectPath === resolvedPrefix || projectPath.startsWith(`${resolvedPrefix}${path.sep}`);
    })
  ) {
    return;
  }
  if (options.directoryExists && !options.directoryExists(projectPath)) {
    return;
  }
  if (options.isProjectRoot && !options.isProjectRoot(projectPath)) {
    return;
  }
  const existing = entries.get(projectPath);
  if (existing) {
    entries.set(projectPath, {
      ...existing,
      sessions: existing.sessions + (input.sessions ?? 0),
    });
    return;
  }
  entries.set(projectPath, {
    ...(input.groupId ? { groupId: input.groupId } : {}),
    ...(input.groupLabel ? { groupLabel: stripMachineSuffix(input.groupLabel, input.machineLabel) } : {}),
    label: stripMachineSuffix(input.label ?? pathEntryLabel(input), input.machineLabel),
    ...(input.machineLabel ? { machineLabel: input.machineLabel } : {}),
    path: projectPath,
    project: input.project,
    sessions: input.sessions ?? 0,
  });
};

export const knownSkillProjectPathsFromReportPayload = (
  payload: ProjectPathSourcePayload,
  options: KnownSkillProjectPathOptions = {},
): readonly KnownSkillProjectPath[] => {
  const entries = new Map<string, KnownSkillProjectPath>();
  const groupedSources = payload.projectGroups?.flatMap((group) => group.sources) ?? [];

  if (groupedSources.length > 0) {
    for (const group of payload.projectGroups ?? []) {
      for (const source of group.sources) {
        addKnownProjectPath(
          entries,
          {
            groupId: group.id,
            groupLabel: group.name,
            label: group.name,
            machineId: source.machineId,
            machineLabel: source.machineLabel,
            path: source.sourcePath,
            project: source.project,
            sessions: source.sessions ?? 0,
          },
          options,
        );
      }
    }
  } else if (payload.sources && payload.sources.length > 0) {
    for (const source of payload.sources) {
      addKnownProjectPath(
        entries,
        {
          label: source.label,
          machineId: source.machineId,
          machineLabel: source.machineLabel,
          path: source.sourcePath,
          project: source.project,
          sessions: source.sessions ?? 0,
        },
        options,
      );
    }
  } else {
    for (const row of payload.rows ?? []) {
      addKnownProjectPath(
        entries,
        {
          machineId: row.source?.machineId,
          machineLabel: row.source?.machineLabel,
          path: row.source?.sourcePath,
          project: row.rawProject ?? row.project,
          sessions: 1,
        },
        options,
      );
    }
  }

  return [...entries.values()].sort(
    (left, right) => right.sessions - left.sessions || left.label.localeCompare(right.label),
  );
};

export const projectSkillScanPathsFrom = (
  skillsConfig: SkillManagementConfig,
  knownProjectPaths: readonly Pick<KnownSkillProjectPath, 'path'>[],
): readonly string[] => [
  ...new Set(
    [...(skillsConfig.projectPaths ?? []), ...knownProjectPaths.map((projectPath) => projectPath.path)].map(
      (projectPath) => path.resolve(projectPath),
    ),
  ),
];

const localDirectoryExists = (projectPath: string) => {
  try {
    return fs.statSync(projectPath).isDirectory();
  } catch {
    return false;
  }
};

export const localProjectRootExists = (projectPath: string) => {
  const gitPath = path.join(projectPath, '.git');
  if (fs.existsSync(gitPath)) {
    return true;
  }
  return projectSkillDirectories.some((directory) => fs.existsSync(path.join(projectPath, directory.relativePath)));
};

const MAX_KNOWN_PROJECT_SOURCES_RESULT_BYTES = 512 * 1024;

export interface SkillsServerAdapterDependencies {
  configCwd: string;
  homePath: string;
  readConfig: () => Promise<SkillManagementConfigDocument>;
  readKnownProjectSources: () => Promise<ProjectPathSourcePayload>;
  /**
   * The skill-observation read (ADR 0022). It lives on the dependencies rather than inside the
   * skills application because the inventory domain must not learn to read the usage store; this
   * seam is where the two meet, and it only ever reads.
   */
  readSkillObservations: () => Promise<SkillObservationDataset>;
  updateSkills: (skills: unknown) => Promise<void>;
}

const runAdapterOperation = async <T>(operation: () => Promise<T>): Promise<SkillsServerResult<T>> => {
  try {
    return { ok: true, data: toJson(await operation()) };
  } catch (error) {
    return errorResult(error);
  }
};

export const createSkillsServerAdapter = (dependencies: SkillsServerAdapterDependencies): SkillsServerAdapter => {
  const loadConfig = dependencies.readConfig;

  const readKnownProjectPaths = async (): Promise<readonly KnownSkillProjectPath[]> => {
    const projectSources = await dependencies.readKnownProjectSources();
    const homePath = dependencies.homePath;
    return knownSkillProjectPathsFromReportPayload(projectSources, {
      directoryExists: localDirectoryExists,
      excludedPathPrefixes: [path.join(homePath, '.local', 'share'), path.join(homePath, '.cache')],
      homePath,
      isProjectRoot: localProjectRootExists,
    });
  };

  const application = createSkillsApplication({
    homePath: dependencies.homePath,
    projectPaths: async () => (await readKnownProjectPaths()).map((project) => project.path),
    readConfig: async (): Promise<SkillManagementConfigDocument> => ({ ...(await loadConfig()) }),
    writeConfig: async (nextConfig: SkillManagementConfigDocument) => {
      await dependencies.updateSkills(nextConfig.skills);
    },
  });

  const clientReconcileResult = (result: Awaited<ReturnType<typeof application.reconcileAll>>) => ({
    actions: result.actions,
    snapshot: skillManagementSnapshotForClient(result.snapshot),
  });

  return {
    createTargetDirectory: (input) =>
      runAdapterOperation(async () => skillManagementSnapshotForClient(await application.createTarget(input.targetId))),
    previewReconcileAll: () =>
      runAdapterOperation(async () => clientReconcileResult(await application.previewReconcile())),
    readKnownProjectPaths: () => runAdapterOperation(readKnownProjectPaths),
    readMarkdown: (skillName) => runAdapterOperation(() => application.readMarkdown(skillName)),
    // The inventory↔observation join, at the seam plan 111 decision 3 names. The snapshot read is
    // what makes it a join at all: managed-ness and projection completeness are inventory facts, and
    // a verdict about a skill's usefulness needs both sides. It costs one more inventory scan per
    // observation read, which is the price of deciding this where the inventory actually is rather
    // than shipping two half-answers to the browser to reconcile.
    readObservations: () =>
      runAdapterOperation(async () => {
        const [snapshot, observations, knownProjectPaths, projectInventories] = await Promise.all([
          application.readSnapshot(),
          dependencies.readSkillObservations(),
          readKnownProjectPaths(),
          application.readProjectInventories(),
        ]);
        return joinSkillObservations({
          observations,
          // The same roots the project scan walks, so "project-owned" and the project tree agree
          // on what counts as a project.
          projectPathPrefixes: projectSkillScanPathsFrom(snapshot.config, knownProjectPaths),
          projectSkillNames: [
            ...new Set(
              projectInventories.flatMap((inventory) => inventory.observations.map((observation) => observation.name)),
            ),
          ],
          projections: snapshot.projections,
          skills: snapshot.skills,
          targets: snapshot.targets,
          unmanagedEntryNames: snapshot.unmanagedEntries.map((entry) => entry.entryName),
        });
      }),
    readProjectInventories: () => runAdapterOperation(() => application.readProjectInventories()),
    readProjectMarkdown: (input) => runAdapterOperation(() => application.readProjectMarkdown(input)),
    readSnapshot: () =>
      runAdapterOperation(async () => skillManagementSnapshotForClient(await application.readSnapshot())),
    reconcileAll: () => runAdapterOperation(async () => clientReconcileResult(await application.reconcileAll())),
    reconcileSkill: (skillName) =>
      runAdapterOperation(async () => clientReconcileResult(await application.reconcileSkill(skillName))),
    refreshSnapshot: () =>
      runAdapterOperation(async () => skillManagementSnapshotForClient(await application.readSnapshot())),
    saveConfig: (skills) =>
      runAdapterOperation(async () => skillManagementSnapshotForClient(await application.writeConfig(skills))),
    saveMarkdown: (input) =>
      runAdapterOperation(async () => {
        const result = await application.writeMarkdown(input);
        if ('reason' in result) {
          return result;
        }
        return {
          document: result.document,
          snapshot: skillManagementSnapshotForClient(result.snapshot),
        };
      }),
    toggleSkill: (input) =>
      runAdapterOperation(async () => clientReconcileResult(await application.toggleSkill(input))),
  };
};

export const createSkillsServerDependencies = (
  options: {
    configCwd?: string;
    homePath?: string;
    now?: () => Date;
    readModel?: Pick<UsageReadModel, 'readCurrentLocalProjectSources' | 'readLocalMachine' | 'readSkillObservations'>;
    readSourcePolicyOverrides?: () => Promise<SourcePolicyOverrides>;
  } = {},
): SkillsServerAdapterDependencies => {
  const runtimePaths =
    options.configCwd === undefined || options.homePath === undefined ? resolveUsageWebRuntimePaths() : undefined;
  const configCwd = options.configCwd ?? runtimePaths?.configCwd ?? process.cwd();
  const homePath = options.homePath ?? runtimePaths?.homeDirectory;
  const configStore = createSkillsConfigStore({
    configCwd,
    ...(homePath === undefined ? {} : { homePath }),
  });
  const readModel =
    options.readModel ??
    (options.homePath === undefined
      ? createLiveUsageReadModel()
      : createSqliteUsageReadModel({ dbPath: usageStorePath(configStore.homePath) }));
  const readSourcePolicyOverrides =
    options.readSourcePolicyOverrides ?? (() => readLocalSourcePolicyOverrides(configStore.homePath));
  const now = options.now ?? (() => new Date());
  const readKnownProjectSources: SkillsServerAdapterDependencies['readKnownProjectSources'] = async () => {
    try {
      const result = await readModel.readCurrentLocalProjectSources();
      const projectSources: ProjectPathSourcePayload = {
        projectGroups: [],
        sources: result.sources.map((source) => ({
          label: source.label,
          machineId: source.machineId,
          machineLabel: source.machineLabel,
          project: source.project,
          sessions: source.sessions,
          sourcePath: source.sourcePath,
        })),
      };
      if (Buffer.byteLength(JSON.stringify(projectSources)) > MAX_KNOWN_PROJECT_SOURCES_RESULT_BYTES) {
        throw new Error('Project discovery exceeds its response budget.');
      }
      return projectSources;
    } catch (error) {
      const reason = usageStoreErrorReasonFrom(error);
      if (reason === 'store-missing' || reason === 'revision-unavailable' || reason === 'revision-expired') {
        return { projectGroups: [], sources: [] };
      }
      if (reason !== undefined) {
        throw new Error('Project discovery is unavailable.', { cause: error });
      }
      throw error;
    }
  };

  /**
   * A store this read cannot reach is not "no observations". Degrading to an empty dataset would
   * render every observable harness as a zero, which is the one reading ADR 0022 forbids, so the
   * failure is raised and the surface reports the observation section as unavailable — per metric,
   * never as a page-level data-quality banner.
   */
  const readSkillObservations: SkillsServerAdapterDependencies['readSkillObservations'] = async () => {
    try {
      const [localMachine, sourcePolicies] = await Promise.all([
        readModel.readLocalMachine(),
        readSourcePolicyOverrides(),
      ]);
      const enabledHarnessKeys = new Set(enabledSessionHarnessKeys(sourcePolicies));
      const expectedProducerHarnessKeys = SKILL_OBSERVATION_OBSERVABLE_HARNESS_KEYS;
      const incompleteProducerHarnessKeys = expectedProducerHarnessKeys.filter(
        (harnessKey) => !enabledHarnessKeys.has(harnessKey),
      );
      const minimumProducerCollectedAt = new Date(
        now().getTime() - SKILL_OBSERVATION_PRODUCER_READ_MAX_AGE_MS,
      ).toISOString();
      return await readModel.readSkillObservations({
        expectedProducerHarnessKeys,
        incompleteProducerHarnessKeys,
        machineId: localMachine.id,
        minimumProducerCollectedAt,
      });
    } catch (error) {
      if (usageStoreErrorReasonFrom(error) !== undefined) {
        throw new Error('Skill observations are unavailable.', { cause: error });
      }
      throw error;
    }
  };

  return {
    configCwd,
    homePath: configStore.homePath,
    readConfig: configStore.read,
    readKnownProjectSources,
    readSkillObservations,
    updateSkills: configStore.updateSkills,
  };
};
