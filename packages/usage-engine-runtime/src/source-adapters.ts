// biome-ignore-all lint/style/noExcessiveLinesPerFile: legacy, plan 127
import { createHash, randomUUID } from 'node:crypto';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { annotateWideEventIfAvailable } from '@ai-usage/effect-runtime';
import {
  type ClaudeAgentSdkSourceOptions,
  ClaudeQuotaCollectionError,
  createClaudeAgentSdkBatchSource,
  createOpenCodeUsageLimitsBatchSource,
  OpenCodeQuotaCollectionError,
} from '@ai-usage/local-collectors';
import { CHECKOUT_STATUS_DEFAULTS, observeCheckoutStatus } from '@ai-usage/local-collectors/checkout-status';
import { collectClaudeDesktopSessions } from '@ai-usage/local-collectors/claude-desktop-sessions';
import {
  type HarnessAdapter,
  type IncrementalHarnessCollector,
  selectedHarnessAdapters,
} from '@ai-usage/local-collectors/collectors';
import { type BoundedRun, observeExecutors } from '@ai-usage/local-collectors/executor-observations';
import {
  type DiscoveredPullRequestLink,
  discoverPullRequests,
} from '@ai-usage/local-collectors/github-pull-request-discovery';
import {
  GITHUB_PULL_REQUEST_DEFAULTS,
  observePullRequests,
  type PullRequestLink,
} from '@ai-usage/local-collectors/github-pull-requests';
import { discoverJiraIssues } from '@ai-usage/local-collectors/jira-issue-discovery';
import { JIRA_NOT_INSTALLED_MESSAGE, observeJiraIssues } from '@ai-usage/local-collectors/jira-issues';
import { withPerfSpan } from '@ai-usage/local-collectors/perf';
import {
  type CollectorRow,
  matchRtkSavingsWindows,
  type RtkRowWindow,
  rtkRowWindow,
  stripProjectPath,
} from '@ai-usage/local-collectors/rtk-enrichment';
import type { BoundedProcessRunner } from '@ai-usage/local-machine/bounded-process';
import { LocalHistoryError } from '@ai-usage/local-machine/errors';
import {
  LocalHistoryStorage,
  type LocalHistoryStorage as LocalHistoryStorageService,
} from '@ai-usage/local-machine/local-history';
import { ensureMachineConfig, readMergedAiUsageConfigFrom } from '@ai-usage/local-machine/machine-config';
import { firstExisting, resolvePathCandidates } from '@ai-usage/local-machine/platform-paths';
import type { CodexWorkObservation } from '@ai-usage/report-core/codex-work-observation';
import type { AiUsageConfig, AiUsageGitHubConfig } from '@ai-usage/report-core/project-alias';
import { projectSourcePathFromId } from '@ai-usage/report-core/project-group';
import type { SessionLaunchEvidence } from '@ai-usage/report-core/session-lineage';
import {
  MAX_SKILL_OBSERVATION_BATCH,
  parseSkillObservation,
  SKILL_OBSERVATION_EXPOSURE_RETENTION_MS,
  type SkillObservation,
  type SkillObservationCollectionCompleteness,
} from '@ai-usage/report-core/skill-observation';
import type { UsageMachine } from '@ai-usage/report-core/snapshot';
import type {
  CollectionSourceId,
  SourceDetectionResult,
  SourceProgress,
  SourceRunResult,
} from '@ai-usage/report-core/source-control';
import {
  collectionSourceDefinitions,
  getCollectionSourceDefinition,
  sourceControlBounds,
} from '@ai-usage/report-core/source-control';
import type { HeldSourceTurns, UsageRowWithOptionalSource } from '@ai-usage/report-core/types';
import type { PullRequestObservation } from '@ai-usage/report-core/work-attention';
import { jiraKeysInBranch } from '@ai-usage/report-core/work-attention-facts';
import {
  parseWorkThreadLinkKey,
  pullRequestLinkKey as workThreadPullRequestKey,
} from '@ai-usage/report-core/work-thread';
import { workThreadSeedsFromPullRequests } from '@ai-usage/report-core/work-thread-seeds';
import {
  applyWorkThreadWaitObservations,
  attachDeclaredWorkThreadSessions,
  importCheckoutStatusObservations,
  importClaudeDesktopSessions,
  importCodexWorkObservations,
  importExecutorObservations,
  importJiraIssueObservations,
  importLocalRows,
  importPullRequestObservations,
  importSkillObservations,
  type LocalRowsWatermark,
  MAX_CODEX_WORK_BATCH,
  MAX_WORK_FACT_QUERY_LIMIT,
  queryActiveWorkThreadLinks,
  queryCurrentServedLocalProjectSources,
  queryEnrichableUsageRowChanges,
  queryLatestPullRequestObservations,
  queryLocalRowsWatermark,
  queryServedSessionPullRequestLinks,
  queryUsageStoreGenerations,
  queryWorkThreadWaitCandidates,
  recordJiraIntake,
  recordJiraSyncState,
  recordWorkFactRun,
  retireLocalRows,
  type ServedLocalProjectSource,
  seedWorkThreads,
  supersedeHeldSourceTurnRows,
  supersedeReproducedLocalRows,
  USAGE_ROW_FRESHNESS_HEARTBEAT_MS,
  type UsageStoreError,
  type UsageStoreGenerations,
  upsertRtkSavingsContributions,
  usageStorePath,
  type WorkFactSourceId,
} from '@ai-usage/usage-store/writer';
import { Data, Duration, Effect, Exit } from 'effect';
import {
  createDesktopWakeLedger,
  type DesktopWakeLedger,
  type DesktopWakeTarget,
  decideDesktopWake,
  desktopWorkFactTargets,
  pullRequestLinkKey,
  queryDesktopWorkFactSessions,
} from './desktop-work-fact-wake';
import { listManagedCursorUsageExportPaths } from './input-file';
import { prepareJiraSync } from './jira-sync';
import type { ProviderQuotaRuntimeOptions } from './provider-quota';
import { refreshLocalProviderQuotas } from './provider-quota';
import { CLAUDE_QUOTA_SOURCE_IDENTITY, OPENCODE_QUOTA_SOURCE_IDENTITY } from './provider-quota-refresh';
import { importCollectedSessionLaunchEvidence } from './session-launch-evidence-import';
import { type SanitizableSourceWarning, sanitizeSourceWarnings } from './source-warnings';
import { reconcileWorkBranchesFromHome } from './work-branches';

export interface SourceRunContext {
  readonly reportProgress: (progress: SourceProgress) => Effect.Effect<void>;
  readonly signal?: AbortSignal;
}

export interface ScheduledSource {
  readonly cadence: Duration.Duration;
  readonly detect: Effect.Effect<SourceDetectionResult>;
  readonly id: CollectionSourceId;
  readonly run: (context: SourceRunContext) => Effect.Effect<SourceRunResult, SourceRunError>;
}

export class SourceRunError extends Data.TaggedError('SourceRunError')<{
  readonly cause: unknown;
  readonly message: string;
  readonly sourceId: CollectionSourceId;
}> {}

/**
 * Seams for the Work view's fact producers (ADR 0051). The served local Project sources and the
 * pull requests local Sessions recorded are always consulted; these add candidates from inputs
 * this package does not read itself (Claude Desktop session metadata, for one).
 */
export interface WorkFactInputs {
  /** Extra absolute checkout paths to observe beside the served local Project sources. */
  readonly candidateCheckoutPaths?: () => Effect.Effect<readonly string[]>;
  /** Extra explicitly linked pull requests beside those local Sessions recorded. */
  readonly linkedPullRequests?: () => Effect.Effect<readonly PullRequestLink[]>;
}

export interface SourceAdapterOptions {
  /** Defaults to `acli` being on PATH; the Jira issue source is not detected without it. */
  readonly acliAvailable?: () => boolean;
  readonly claudeLiveAvailable?: () => boolean;
  readonly codexLiveAvailable?: () => boolean;
  readonly configCwd?: string;
  readonly dbPath?: string;
  /** Seams for the executor capabilities source: binary lookup and bounded process execution. */
  readonly executorObservation?: {
    readonly run?: BoundedRun;
    readonly which?: (command: string) => string | null;
  };
  /** Defaults to `gh` being on PATH; the pull request source is not detected without it. */
  readonly ghAvailable?: () => boolean;
  /** Defaults to `git` being on PATH; the checkout status source is not detected without it. */
  readonly gitAvailable?: () => boolean;
  readonly machine?: UsageMachine;
  readonly now?: () => Date;
  /** Defaults to `opencode` being on PATH; the OpenCode usage-limits source is not detected without it. */
  readonly opencodeLiveAvailable?: () => boolean;
  readonly providerQuotaOptions?: ProviderQuotaRuntimeOptions;
  /**
   * The empty, owner-only directory the Claude and OpenCode quota helpers run from. The engine
   * creates it at start; without it both quota sources fail their live read as `unsupported`.
   */
  readonly quotaHelperDirectory?: string;
  /** The Claude session opener and OpenCode runner of the quota helpers; tests inject fakes. */
  readonly quotaHelperProcesses?: {
    readonly openClaudeQuery?: ClaudeAgentSdkSourceOptions['openQuery'];
    readonly runOpenCode?: BoundedProcessRunner;
  };
  readonly workFactInputs?: WorkFactInputs;
  /** The bounded runner for `git` and `gh`; tests inject a fake. */
  readonly workFactProcessRunner?: BoundedProcessRunner;
}

const MISSING_QUOTA_HELPER_DIRECTORY = 'No engine-owned working directory was given for the quota helper.';

/** The Claude and OpenCode live quota reads, run from the helper directory or refused as `unsupported` without it. */
const createQuotaHelperSources = (options: SourceAdapterOptions) => {
  const directory = options.quotaHelperDirectory;
  if (directory === undefined) {
    const refusal = { message: MISSING_QUOTA_HELPER_DIRECTORY, reason: 'unsupported' } as const;
    return {
      claude: { collect: () => Effect.fail(new ClaudeQuotaCollectionError(refusal)) },
      opencode: { collect: () => Effect.fail(new OpenCodeQuotaCollectionError(refusal)) },
    };
  }
  const { openClaudeQuery, runOpenCode } = options.quotaHelperProcesses ?? {};
  return {
    claude: createClaudeAgentSdkBatchSource({
      annotate: annotateWideEventIfAvailable,
      ...(openClaudeQuery === undefined ? {} : { openQuery: openClaudeQuery }),
      workingDirectory: directory,
    }),
    opencode: createOpenCodeUsageLimitsBatchSource({
      ...(runOpenCode === undefined ? {} : { run: runOpenCode }),
      workingDirectory: directory,
    }),
  };
};

const detected = (): SourceDetectionResult => ({
  availability: 'detected',
  reason: { code: 'none' },
});

const notDetected = (message = 'No supported local input was found.'): SourceDetectionResult => ({
  availability: 'not-detected',
  reason: { code: 'input-missing', message },
});

const misconfigured = (): SourceDetectionResult => ({
  availability: 'misconfigured',
  reason: { code: 'misconfigured', message: 'The source configuration is invalid.' },
});

const sourceUnavailableResult = (): SourceCollectionResult => ({
  inputCount: 0,
  outputCount: 0,
  unavailable: { code: 'run-unavailable', message: 'The supported local input is no longer available.' },
  warnings: [],
});

const sourceFailure = (sourceId: CollectionSourceId, cause: unknown): SourceRunError =>
  new SourceRunError({
    cause,
    message: 'The source failed while reading or persisting local data.',
    sourceId,
  });

/** What a Collection source's run supplies: everything but the change answer, which the store gives. */
type SourceCollectionResult = Omit<SourceRunResult, 'changed' | 'servedProjectionChanged'>;

interface CollectionSourceInput {
  readonly dbPath: string;
  readonly detect: Effect.Effect<SourceDetectionResult>;
  readonly id: CollectionSourceId;
  readonly run: (context: SourceRunContext) => Effect.Effect<SourceCollectionResult, SourceRunError>;
  /**
   * The Session family states `servedProjectionChanged` on every result, as its row import always
   * did; the other families carry it only on a run whose store writes moved the machine fleet.
   */
  readonly servedProjection: 'always' | 'when-moved';
}

/** The generations of a store that does not exist yet: the zeros its first migration inserts. */
const NO_STORE_GENERATIONS: UsageStoreGenerations = { machineFleetGeneration: 0, usageStoreGeneration: 0 };

const readStoreGenerations = (
  sourceId: CollectionSourceId,
  dbPath: string,
  missingStore: 'none-yet' | 'failure',
): Effect.Effect<UsageStoreGenerations, SourceRunError> =>
  queryUsageStoreGenerations({ dbPath }).pipe(
    Effect.catch((error) =>
      error.reason === 'store-missing' && missingStore === 'none-yet'
        ? Effect.succeed(NO_STORE_GENERATIONS)
        : Effect.fail(sourceFailure(sourceId, error)),
    ),
  );

/**
 * Builds every Collection source. Whether a run changed the report's inputs is the store's answer,
 * not the source's: `changed` is the advance of the store `generation` and `servedProjectionChanged`
 * the advance of `machine_fleet_generation` between the first step of the run and its end, the
 * counters a Source publication compares before it assembles. A source job holds the writer permit
 * for its whole run, so no other engine write moves them in between. A failed run reads no "after".
 * A failed or interrupted run may still have committed writes that advanced a generation (a batch
 * before the failing one): the source's next run then measures from that run's "before", so the
 * advance reaches a publication. At worst it reports one change another source already published,
 * a wake the publication skips. A store that does not exist yet has advanced nothing; it may be
 * missing after the run only if it was missing before it (the run wrote nothing).
 */
const collectionSource = (input: CollectionSourceInput): ScheduledSource => {
  // The "before" of the earliest run since the last one that ended cleanly; runs of one source never overlap.
  let unreported: UsageStoreGenerations | undefined;
  return {
    cadence: Duration.millis(getCollectionSourceDefinition(input.id).cadenceMs),
    detect: input.detect,
    id: input.id,
    run: (context) =>
      Effect.gen(function* () {
        const read = yield* readStoreGenerations(input.id, input.dbPath, 'none-yet');
        // The constant is only ever the answer for a missing store; a store at zero reads a new object.
        const storeExisted = read !== NO_STORE_GENERATIONS;
        const before = unreported ?? read;
        unreported = before;
        const collected = yield* input.run(context);
        const after = yield* readStoreGenerations(input.id, input.dbPath, storeExisted ? 'failure' : 'none-yet');
        unreported = undefined;
        const fleetMoved = after.machineFleetGeneration !== before.machineFleetGeneration;
        return {
          ...collected,
          changed: after.usageStoreGeneration !== before.usageStoreGeneration,
          ...(fleetMoved || input.servedProjection === 'always' ? { servedProjectionChanged: fleetMoved } : {}),
        };
      }),
  };
};

const reportProgress = (context: SourceRunContext, progress: SourceProgress): Effect.Effect<void> =>
  context.reportProgress({
    ...progress,
    ...(progress.message === undefined
      ? {}
      : { message: progress.message.slice(0, sourceControlBounds.maxMessageLength) }),
  });

const abortIfRequested = (signal: AbortSignal | undefined): Effect.Effect<void, never> =>
  signal?.aborted ? Effect.interrupt : Effect.void;

const stripRtkContribution = (row: CollectorRow): CollectorRow => {
  const {
    rtkCommandCount: _rtkCommandCount,
    rtkInputTokens: _rtkInputTokens,
    rtkOutputTokens: _rtkOutputTokens,
    rtkSavedTokens: _rtkSavedTokens,
    ...base
  } = row;
  return base;
};

/**
 * What a session source remembers between two passes of one engine, so a pass imports only the
 * rows that changed while the store keeps the rest (plan 126, step 3b). It never decides what the
 * store holds: a row is left out of an import only when importing it would have been a no-op.
 */
interface SessionSourceMemory {
  /** The incremental collector of the harness, created on first use; null when it has none. */
  collector: IncrementalHarnessCollector | null | undefined;
  /** The clock-hour bucket of the last pass that imported every row. */
  completeImportBucket: number | null;
  /** Row identity to the fingerprint of the row this source last imported under it. */
  imported: Map<string, string>;
  /**
   * False from the start of a pass until it has recorded everything it collected. A pass that
   * fails or is interrupted leaves it false, and the next pass then collects and imports in full.
   */
  settled: boolean;
  /** The store's rows of this harness as the last pass left them. */
  watermark: LocalRowsWatermark | null;
}

const createSessionSourceMemory = (): SessionSourceMemory => ({
  collector: undefined,
  completeImportBucket: null,
  imported: new Map(),
  settled: false,
  watermark: null,
});

/** Null for a row the store keys on its content: such a row is always imported. */
const sessionRowIdentity = (harnessKey: string | undefined, sourceSessionId: string | null | undefined) =>
  harnessKey && sourceSessionId ? JSON.stringify([harnessKey, sourceSessionId]) : null;

const sessionRowFingerprint = (row: UsageRowWithOptionalSource): string =>
  createHash('sha256').update(JSON.stringify(row)).digest('base64');

const sameWatermark = (left: LocalRowsWatermark | null, right: LocalRowsWatermark | null): boolean =>
  left !== null && right !== null && left.rows === right.rows && left.lastUpdatedAt === right.lastUpdatedAt;

const emptyLocalImport = () => ({
  deleted: 0,
  fleetChanged: false,
  inserted: 0,
  superseded: 0,
  unchanged: 0,
  updated: 0,
  warnings: 0,
});

const resolveConfigPath = (configCwd: string | undefined, value: string): string =>
  configCwd && !path.isAbsolute(value) ? path.resolve(configCwd, value) : value;

type CursorInputOptions = NonNullable<Parameters<typeof selectedHarnessAdapters>[0]['cursorCsv']>;

const resolveCursorInputOptions = (
  storage: LocalHistoryStorageService,
  configCwd: string | undefined,
): Effect.Effect<CursorInputOptions | undefined, unknown> =>
  readMergedAiUsageConfigFrom(configCwd).pipe(
    Effect.provideService(LocalHistoryStorage, storage),
    Effect.flatMap((config) =>
      Effect.map(
        configCwd
          ? Effect.tryPromise(() => listManagedCursorUsageExportPaths(configCwd))
          : Effect.succeed<readonly string[]>([]),
        (managedPaths) => {
          const configured = config.cursor;
          const usageExportPaths = [
            ...(configured?.usageExportPaths ?? []).map((filePath) => resolveConfigPath(configCwd, filePath)),
            ...managedPaths,
          ].filter((filePath, index, paths) => paths.indexOf(filePath) === index);
          if (!(configured || usageExportPaths.length > 0)) {
            return;
          }
          return {
            ...configured,
            ...(configured?.usageExportDir
              ? { usageExportDir: resolveConfigPath(configCwd, configured.usageExportDir) }
              : {}),
            ...(usageExportPaths.length > 0 ? { usageExportPaths } : {}),
          };
        },
      ),
    ),
  );

const detectConfiguredCursorInputs = (
  storage: LocalHistoryStorageService,
  configCwd: string | undefined,
): Effect.Effect<SourceDetectionResult> =>
  resolveCursorInputOptions(storage, configCwd).pipe(
    Effect.flatMap((options) => {
      const configuredPaths = [
        ...(options?.usageExportPaths ?? []),
        ...(options?.usageExportDir ? [options.usageExportDir] : []),
      ];
      return Effect.map(
        firstExisting(storage, ...resolvePathCandidates(storage).cursor.stateVscdb, ...configuredPaths),
        (inputPath) => (inputPath ? detected() : notDetected()),
      );
    }),
    Effect.catch(() => Effect.succeed(misconfigured())),
  );

const detectPathCandidates = (
  storage: LocalHistoryStorageService,
  candidates: readonly string[],
): Effect.Effect<SourceDetectionResult> =>
  Effect.map(firstExisting(storage, ...candidates), (inputPath) => (inputPath ? detected() : notDetected()));

const cursorOptions = (
  storage: LocalHistoryStorageService,
  configCwd: string | undefined,
): Effect.Effect<Parameters<typeof selectedHarnessAdapters>[0]['cursorCsv'], SourceRunError> =>
  resolveCursorInputOptions(storage, configCwd).pipe(
    Effect.mapError((cause) =>
      // A config read fails as a `LocalHistoryError` naming the config file.
      cause instanceof LocalHistoryError && cause.path !== undefined
        ? new SourceRunError({
            cause,
            message: `The ai-usage config is invalid: ${cause.path}`,
            sourceId: 'cursor.sessions',
          })
        : sourceFailure('cursor.sessions', cause),
    ),
  );

/** What one session-source pass collected from its harness. */
interface SessionPassCollection {
  /** Dated launches per parsed parent session (ADR 0111); stored beside the rows, never a change. */
  launchEvidence?: readonly SessionLaunchEvidence[];
  // Optional, and deliberately so: a harness that cannot observe skills
  // (Cursor) omits this rather than reporting an empty list, which would be
  // indistinguishable from having observed nothing (ADR 0022).
  observationCompleteness?: SkillObservationCollectionCompleteness;
  /** Set by an incremental collector whose pass returned the observations of changed inputs only. */
  observationScope?: 'changed';
  observations?: readonly SkillObservation[];
  /** Collector-declared retirements (ADR 0089); absent or empty when the pass retires nothing. */
  retiredSourceSessionIds?: readonly string[];
  rows: CollectorRow[];
  /** Every source turn the pass read, grouped by the emitted row holding it (ADR 0100). */
  sourceTurns?: HeldSourceTurns<CollectorRow>;
  /** Collector-rebuilt sessionless rows and the emitted rows holding their turns (ADR 0098). */
  supersededSessionlessRows?: readonly { readonly row: CollectorRow; readonly supersededBy: CollectorRow }[];
  warnings: readonly SanitizableSourceWarning[];
  workObservations?: readonly CodexWorkObservation[];
}

interface SkillObservationImportCandidate {
  readonly index: number;
  readonly normalizedObservedAt: string | null;
  readonly observation: SkillObservation;
}

export interface PreparedSkillObservationImport {
  readonly completeness: SkillObservationCollectionCompleteness;
  readonly observations: readonly SkillObservation[];
}

/**
 * Applies the engine-owned exposure retention and write budgets before the
 * store sees a rescan. Actual invocations get the budget first: catalogue
 * exposure is both much larger and weaker evidence, so letting it compete in
 * one pooled slice can erase the exact observations the Skills surface exists
 * to report.
 */
export const prepareSkillObservationImport = (input: {
  readonly completeness: SkillObservationCollectionCompleteness;
  readonly maximumObservations?: number;
  readonly minimumExposureObservedAt: string;
  readonly observations: readonly SkillObservation[];
}): PreparedSkillObservationImport => {
  const maximumObservations = input.maximumObservations ?? MAX_SKILL_OBSERVATION_BATCH;
  if (
    !Number.isSafeInteger(maximumObservations) ||
    maximumObservations <= 0 ||
    maximumObservations > MAX_SKILL_OBSERVATION_BATCH
  ) {
    throw new RangeError('Skill observation import budget is invalid');
  }

  const retained: SkillObservationImportCandidate[] = input.observations.flatMap((observation, index) => {
    const parsed = parseSkillObservation(observation);
    if (parsed !== null && parsed.tier === 'exposed' && parsed.observedAt < input.minimumExposureObservedAt) {
      return [];
    }
    return [{ index, normalizedObservedAt: parsed?.observedAt ?? null, observation }];
  });
  const completeness: SkillObservationCollectionCompleteness = {
    exposure: { ...input.completeness.exposure },
    invocation: { ...input.completeness.invocation },
  };
  if (retained.length <= maximumObservations) {
    return { completeness, observations: retained.map(({ observation }) => observation) };
  }

  const byRecency = (left: SkillObservationImportCandidate, right: SkillObservationImportCandidate): number => {
    // Invalid internal candidates stay at the front so the store can reject and
    // count them instead of an engine-side bound silently hiding the defect.
    if (left.normalizedObservedAt === null || right.normalizedObservedAt === null) {
      if (left.normalizedObservedAt === right.normalizedObservedAt) {
        return left.index - right.index;
      }
      return left.normalizedObservedAt === null ? -1 : 1;
    }
    if (left.normalizedObservedAt !== right.normalizedObservedAt) {
      return left.normalizedObservedAt < right.normalizedObservedAt ? 1 : -1;
    }
    return left.index - right.index;
  };
  const invocation = retained.filter(({ observation }) => observation.tier !== 'exposed').sort(byRecency);
  const exposure = retained.filter(({ observation }) => observation.tier === 'exposed').sort(byRecency);
  const keptInvocation = invocation.slice(0, maximumObservations);
  const exposureBudget = maximumObservations - keptInvocation.length;
  const keptExposure = exposure.slice(0, exposureBudget);
  completeness.invocation.truncated ||= keptInvocation.length < invocation.length;
  completeness.exposure.truncated ||= keptExposure.length < exposure.length;
  return {
    completeness,
    observations: [...keptInvocation, ...keptExposure].map(({ observation }) => observation),
  };
};

interface SessionSourceInput {
  adapter: () => Effect.Effect<HarnessAdapter, SourceRunError>;
  dbPath: string;
  detect: Effect.Effect<SourceDetectionResult>;
  id: 'claude.sessions' | 'codex.sessions' | 'cursor.sessions' | 'opencode.sessions';
  label: string;
  machine: UsageMachine;
  now: () => Date;
  storage: LocalHistoryStorageService;
}

const collectSessionSource = (
  input: SessionSourceInput,
  memory: SessionSourceMemory,
  adapter: HarnessAdapter,
  complete: boolean,
) => {
  if (memory.collector === undefined) {
    memory.collector = adapter.createIncrementalCollector?.() ?? null;
  }
  return withPerfSpan(
    `aiUsage.engine.${input.id}.collect`,
    memory.collector === null ? adapter.collectResult : memory.collector({ complete }),
    (result) => ({
      complete,
      observations: result.observations?.length ?? 0,
      retiredSourceSessionIds: result.retiredSourceSessionIds?.length ?? 0,
      rows: result.rows.length,
      workObservations: result.workObservations?.length ?? 0,
    }),
  ).pipe(
    Effect.provideService(LocalHistoryStorage, input.storage),
    Effect.mapError((cause) => sourceFailure(input.id, cause)),
  );
};

/**
 * Rows sharing an identity are imported together every time: which one the store keeps
 * depends on their order, which one fingerprint per identity cannot stand for.
 */
const rememberedSessionIdentity = (
  rowIdentities: readonly (string | null)[],
  identityCounts: ReadonlyMap<string, number>,
  index: number,
): string | null => {
  const identity = rowIdentities[index] ?? null;
  return identity !== null && identityCounts.get(identity) === 1 ? identity : null;
};

const countSessionIdentities = (rowIdentities: readonly (string | null)[]): Map<string, number> => {
  const identityCounts = new Map<string, number>();
  for (const identity of rowIdentities) {
    if (identity !== null) {
      identityCounts.set(identity, (identityCounts.get(identity) ?? 0) + 1);
    }
  }
  return identityCounts;
};

const rememberImportedSessionRows = (
  memory: SessionSourceMemory,
  importEveryRow: boolean,
  importBucket: number,
  rowIdentities: readonly (string | null)[],
  rowFingerprints: readonly string[],
  identityCounts: ReadonlyMap<string, number>,
): void => {
  if (importEveryRow) {
    // Rebuilt, not merged: a session this pass did not emit missed its heartbeat, so it must
    // be imported when it comes back.
    memory.imported = new Map();
    memory.completeImportBucket = importBucket;
  }
  for (const [index, fingerprint] of rowFingerprints.entries()) {
    const identity = rememberedSessionIdentity(rowIdentities, identityCounts, index);
    if (identity !== null) {
      memory.imported.set(identity, fingerprint);
    }
  }
  // The store now holds the last of the rows that shared an identity, not the row this source
  // remembered for it: the next single row under that identity must be imported.
  for (const [identity, count] of identityCounts) {
    if (count > 1) {
      memory.imported.delete(identity);
    }
  }
};

/** A pass without a declaration imports its rows alone; the import keeps recorded turns counted (ADR 0100). */
const importUndeclaredSessionRows = (
  input: SessionSourceInput,
  importEveryRow: boolean,
  rows: CollectorRow[],
  rowsToImport: CollectorRow[],
  importedAt: Date,
) =>
  withPerfSpan(
    `aiUsage.engine.${input.id}.importLocalRows`,
    importEveryRow || rowsToImport.length > 0
      ? importLocalRows({
          dbPath: input.dbPath,
          importedAt,
          machine: input.machine,
          rows: rowsToImport,
        })
      : Effect.succeed(emptyLocalImport()),
    (result) => ({
      fleetChanged: result.fleetChanged,
      inserted: result.inserted,
      leftInStore: rows.length - rowsToImport.length,
      rows: rowsToImport.length,
      unchanged: result.unchanged,
      updated: result.updated,
    }),
  ).pipe(Effect.mapError((cause) => sourceFailure(input.id, cause)));

/**
 * A pass with a declaration of source turns (ADR 0100) imports its rows and decides their turns in one store
 * transaction, so the store holds both or neither. Only holders this pass emitted reach the store, which
 * verifies each one, records its turns and supersedes or reactivates rows. The decision runs even when every
 * row is left in the store: a pass that changed no row still records its holders.
 */
const importDeclaredSessionRows = (
  input: SessionSourceInput,
  context: SourceRunContext,
  pass: { readonly importedAt: Date; readonly rows: CollectorRow[]; readonly rowsToImport: CollectorRow[] },
  harnessKey: HarnessAdapter['metadata']['key'],
  declared: HeldSourceTurns<CollectorRow>,
) =>
  Effect.gen(function* () {
    const normalize = (row: CollectorRow) => stripProjectPath(stripRtkContribution(row));
    const emitted = new Set(pass.rows.map(sessionRowFingerprint));
    const holders = declared.holders
      .map(({ row, turns }) => ({ row: normalize(row), turns }))
      .filter(({ row }) => emitted.has(sessionRowFingerprint(row)));
    yield* abortIfRequested(context.signal);
    const { imported, ...decided } = yield* withPerfSpan(
      `aiUsage.engine.${input.id}.supersedeHeldSourceTurnRows`,
      supersedeHeldSourceTurnRows({
        dbPath: input.dbPath,
        emittedRows: pass.rows,
        harnessKey,
        heldTurns: { ...declared, holders },
        machine: input.machine,
        rows: pass.rowsToImport,
        supersededAt: pass.importedAt,
      }),
      ({ imported: rowsImported, ...outcome }) => ({
        declared: declared.holders.length,
        holders: holders.length,
        ...outcome,
        fleetChanged: rowsImported.fleetChanged,
        inserted: rowsImported.inserted,
        leftInStore: pass.rows.length - pass.rowsToImport.length,
        rows: pass.rowsToImport.length,
        unchanged: rowsImported.unchanged,
        updated: rowsImported.updated,
      }),
    ).pipe(Effect.mapError((cause) => sourceFailure(input.id, cause)));
    return { decided, imported };
  });

const importSessionRows = (
  input: SessionSourceInput,
  context: SourceRunContext,
  memory: SessionSourceMemory,
  rows: CollectorRow[],
  harnessKey: HarnessAdapter['metadata']['key'],
  complete: boolean,
  declared: SessionPassCollection['sourceTurns'],
) =>
  Effect.gen(function* () {
    const importedAt = input.now();
    const importBucket = Math.floor(importedAt.getTime() / USAGE_ROW_FRESHNESS_HEARTBEAT_MS);
    // A row is left out only when the store would classify it unchanged and write nothing: this
    // source imported the same row before, no one rewrote this harness's rows since (the
    // watermark), and its hourly freshness heartbeat is not due (same clock-hour bucket as the
    // last pass that imported every row). Anything else imports every row, as before.
    const watermarkBefore = complete
      ? null
      : yield* queryLocalRowsWatermark({ dbPath: input.dbPath, harnessKey, machineId: input.machine.id }).pipe(
          Effect.mapError((cause) => sourceFailure(input.id, cause)),
        );
    const importEveryRow =
      complete || memory.completeImportBucket !== importBucket || !sameWatermark(watermarkBefore, memory.watermark);
    const rowIdentities = rows.map((row) => sessionRowIdentity(row.source?.harnessKey, row.source?.sourceSessionId));
    const rowFingerprints = rows.map(sessionRowFingerprint);
    const identityCounts = countSessionIdentities(rowIdentities);
    const rowsToImport = importEveryRow
      ? rows
      : rows.filter((_row, index) => {
          const identity = rememberedSessionIdentity(rowIdentities, identityCounts, index);
          return identity === null || memory.imported.get(identity) !== rowFingerprints[index];
        });
    const pass =
      declared === undefined
        ? {
            decided: undefined,
            imported: yield* importUndeclaredSessionRows(input, importEveryRow, rows, rowsToImport, importedAt),
          }
        : yield* importDeclaredSessionRows(input, context, { importedAt, rows, rowsToImport }, harnessKey, declared);
    rememberImportedSessionRows(memory, importEveryRow, importBucket, rowIdentities, rowFingerprints, identityCounts);
    // A session row superseded here was not emitted: if it comes back unchanged, it must reach the store.
    if ((pass.decided?.superseded ?? 0) > 0) {
      const emittedIdentities = new Set(rowIdentities);
      for (const identity of memory.imported.keys()) {
        if (!emittedIdentities.has(identity)) {
          memory.imported.delete(identity);
        }
      }
    }
    return pass;
  });

/**
 * Explicit retirement (ADR 0089) follows the import: the store only ever retires what the
 * collector positively declared, never what it stopped emitting. A session both emitted and
 * declared retired in one pass is a collector defect; the emitted row wins (it was observed as
 * usage) and the conflict is reported as a warning instead of being dropped silently.
 */
const retireDeclaredSessions = (
  input: SessionSourceInput,
  context: SourceRunContext,
  memory: SessionSourceMemory,
  rows: CollectorRow[],
  harnessKey: HarnessAdapter['metadata']['key'],
  declaredRetirements: readonly string[],
) =>
  Effect.gen(function* () {
    const emittedSessionIds = new Set(
      rows.flatMap((row) => (row.source?.sourceSessionId == null ? [] : [row.source.sourceSessionId])),
    );
    const conflictingRetirements = declaredRetirements.filter((sessionId) => emittedSessionIds.has(sessionId));
    const retirements = declaredRetirements.filter((sessionId) => !emittedSessionIds.has(sessionId));
    yield* abortIfRequested(context.signal);
    const retired = yield* withPerfSpan(
      `aiUsage.engine.${input.id}.retireLocalRows`,
      retireLocalRows({
        dbPath: input.dbPath,
        harnessKey,
        machine: input.machine,
        retiredAt: input.now(),
        sourceSessionIds: retirements,
      }),
      (result) => ({ declared: retirements.length, retired: result.retired, skipped: result.skipped }),
    ).pipe(Effect.mapError((cause) => sourceFailure(input.id, cause)));
    // A retired session's stored row is no longer the row this source imported: if the collector
    // emits the session again, the row must reach the store to become active again.
    for (const sessionId of retirements) {
      const identity = sessionRowIdentity(harnessKey, sessionId);
      if (identity !== null) {
        memory.imported.delete(identity);
      }
    }
    if (retired.retired > 0) {
      yield* reportProgress(context, {
        completed: rows.length,
        message: `Retired ${retired.retired} ${retired.retired === 1 ? 'session' : 'sessions'} the collector no longer counts as ${input.label}.`,
        phase: 'importing',
        total: rows.length,
      });
    }
    const retirementWarnings: SanitizableSourceWarning[] = [
      ...(conflictingRetirements.length > 0
        ? [{ operation: 'rowRetirement.emittedAndRetired', rejectedRecords: conflictingRetirements.length }]
        : []),
      ...(retired.skipped > 0 ? [{ operation: 'rowRetirement.storeRefused', rejectedRecords: retired.skipped }] : []),
    ];
    return { retirementWarnings };
  });

/**
 * Supersession of sessionless rows the collector rebuilt exactly (ADR 0098) follows the import: only
 * pairs whose holding row this pass emitted reach the store, which re-checks every condition itself.
 */
const supersedeReproducedSessionRows = (
  input: SessionSourceInput,
  context: SourceRunContext,
  rows: CollectorRow[],
  harnessKey: HarnessAdapter['metadata']['key'],
  declared: SessionPassCollection['supersededSessionlessRows'],
  sourceTurnKeyVersion: number | undefined,
) =>
  Effect.gen(function* () {
    if (!declared?.length) {
      return { supersessionWarnings: [] };
    }
    const normalize = (row: CollectorRow) => stripProjectPath(stripRtkContribution(row));
    const emitted = new Set(rows.map(sessionRowFingerprint));
    const pairs = declared
      .map(({ row, supersededBy }) => ({ row: normalize(row), supersededBy: normalize(supersededBy) }))
      .filter(({ supersededBy }) => emitted.has(sessionRowFingerprint(supersededBy)));
    yield* abortIfRequested(context.signal);
    const result = yield* withPerfSpan(
      `aiUsage.engine.${input.id}.supersedeReproducedLocalRows`,
      supersedeReproducedLocalRows({
        dbPath: input.dbPath,
        harnessKey,
        machine: input.machine,
        pairs,
        ...(sourceTurnKeyVersion === undefined ? {} : { sourceTurnKeyVersion }),
        supersededAt: input.now(),
      }),
      (outcome) => ({ declared: declared.length, pairs: pairs.length, ...outcome }),
    ).pipe(Effect.mapError((cause) => sourceFailure(input.id, cause)));
    const supersessionWarnings: SanitizableSourceWarning[] =
      result.skipped > 0 ? [{ operation: 'rowSupersession.storeRefused', rejectedRecords: result.skipped }] : [];
    return { supersessionWarnings };
  });

/**
 * Skill observations are an auxiliary fact family with their own table,
 * written on the same engine-owned pass as the rows they were parsed
 * beside. The engine is the only writer (ADR 0009), so this is the one
 * place they can reach the store.
 */
const importSessionSkillObservations = (
  input: SessionSourceInput,
  context: SourceRunContext,
  harnessKey: HarnessAdapter['metadata']['key'],
  collection: SessionPassCollection,
) =>
  Effect.gen(function* () {
    const minimumExposureObservedAt = new Date(
      input.now().getTime() - SKILL_OBSERVATION_EXPOSURE_RETENTION_MS,
    ).toISOString();
    const preparedObservations = prepareSkillObservationImport({
      completeness: collection.observationCompleteness ?? {
        exposure: { rejected: 0, truncated: true },
        invocation: { rejected: 0, truncated: true },
      },
      minimumExposureObservedAt,
      observations: collection.observations ?? [],
    });
    yield* abortIfRequested(context.signal);
    return collection.observations === undefined
      ? { inserted: 0, rejected: 0, stateChanged: false, unchanged: 0, updated: 0 }
      : yield* withPerfSpan(
          `aiUsage.engine.${input.id}.importSkillObservations`,
          importSkillObservations({
            collection: {
              completeness: preparedObservations.completeness,
              harnessKey,
            },
            dbPath: input.dbPath,
            machineId: input.machine.id,
            minimumExposureObservedAt,
            observations: preparedObservations.observations,
          }),
          (result) => ({
            inserted: result.inserted,
            observations: preparedObservations.observations.length,
            scope: collection.observationScope ?? 'all',
            unchanged: result.unchanged,
            updated: result.updated,
          }),
        ).pipe(Effect.mapError((cause) => sourceFailure(input.id, cause)));
  });

const importSessionWorkObservations = (
  input: SessionSourceInput,
  context: SourceRunContext,
  collection: SessionPassCollection,
  codexCollectionId: string | null,
) =>
  Effect.gen(function* () {
    let rejected = 0;
    const workObservations = collection.workObservations ?? [];
    const observedAt = input.now().toISOString();
    // The store bound applies to each transaction, not to the user's history. Empty snapshots
    // must also survive: they clear request evidence from an earlier parse of that session.
    for (let offset = 0; offset < workObservations.length; offset += MAX_CODEX_WORK_BATCH) {
      yield* abortIfRequested(context.signal);
      const observations = workObservations.slice(offset, offset + MAX_CODEX_WORK_BATCH);
      const batch = yield* withPerfSpan(
        `aiUsage.engine.${input.id}.importCodexWorkObservations`,
        importCodexWorkObservations({
          dbPath: input.dbPath,
          machineId: input.machine.id,
          observedAt,
          observations,
          ...(codexCollectionId === null
            ? {}
            : { collection: { id: codexCollectionId, phase: 'observations' as const } }),
        }),
        (result) => ({ changed: result.changed, observations: observations.length, rejected: result.rejected }),
      ).pipe(Effect.mapError((cause) => sourceFailure(input.id, cause)));
      rejected += batch.rejected;
    }
    if (rejected > 0) {
      return yield* Effect.fail(
        sourceFailure(input.id, new Error(`Codex request import rejected ${rejected} observations`)),
      );
    }
    if (codexCollectionId !== null && collection.workObservations !== undefined) {
      yield* abortIfRequested(context.signal);
      yield* importCodexWorkObservations({
        dbPath: input.dbPath,
        machineId: input.machine.id,
        observedAt,
        observations: [],
        collection: { id: codexCollectionId, phase: 'complete' },
      }).pipe(Effect.mapError((cause) => sourceFailure(input.id, cause)));
    }
  });

// Only the Cursor detection reports `misconfigured`: its config, or a managed export it lists, cannot be used.
// Building the adapter reads both again and fails with the cause, so the run fails instead of reading as a
// missing input. When they read again, they were repaired since: detect again. When that detection finds them
// broken again, the run fails with the cause of the next read, or as a source failure when that read succeeds.
const detectSessionSourceForRun = (input: SessionSourceInput) =>
  Effect.gen(function* () {
    const availability = yield* input.detect;
    if (availability.availability !== 'misconfigured') {
      return availability;
    }
    yield* input.adapter();
    const again = yield* input.detect;
    if (again.availability !== 'misconfigured') {
      return again;
    }
    yield* input.adapter();
    return yield* Effect.fail(
      sourceFailure(input.id, new Error('The source configuration changed while the run read it.')),
    );
  });

const runSessionSource = (input: SessionSourceInput, memory: SessionSourceMemory, context: SourceRunContext) =>
  Effect.gen(function* () {
    // Nothing an earlier pass returned may be taken as recorded unless that pass ended cleanly.
    const complete = !memory.settled;
    memory.settled = false;
    const codexCollectionId = input.id === 'codex.sessions' ? randomUUID() : null;
    if (codexCollectionId !== null) {
      yield* importCodexWorkObservations({
        dbPath: input.dbPath,
        machineId: input.machine.id,
        observedAt: input.now().toISOString(),
        observations: [],
        collection: { id: codexCollectionId, phase: 'start' },
      }).pipe(Effect.mapError((cause) => sourceFailure(input.id, cause)));
    }
    yield* reportProgress(context, { phase: 'reading' });
    const availability = yield* detectSessionSourceForRun(input);
    if (availability.availability !== 'detected') {
      return sourceUnavailableResult();
    }
    const adapter = yield* input.adapter();
    const collection = yield* collectSessionSource(input, memory, adapter, complete);
    yield* abortIfRequested(context.signal);
    yield* reportProgress(context, {
      completed: collection.rows.length,
      phase: 'normalizing',
      total: collection.rows.length,
    });
    const rows = collection.rows.map(stripRtkContribution).map(stripProjectPath);
    yield* reportProgress(context, {
      completed: 0,
      phase: 'importing',
      total: rows.length,
    });
    yield* abortIfRequested(context.signal);
    const harnessKey = adapter.metadata.key;
    const { decided } = yield* importSessionRows(
      input,
      context,
      memory,
      rows,
      harnessKey,
      complete,
      collection.sourceTurns,
    );
    const { retirementWarnings } = yield* retireDeclaredSessions(
      input,
      context,
      memory,
      rows,
      harnessKey,
      collection.retiredSourceSessionIds ?? [],
    );
    const heldTurnWarnings: SanitizableSourceWarning[] =
      decided !== undefined && decided.skipped > 0
        ? [{ operation: 'rowSupersession.storeRefused', rejectedRecords: decided.skipped }]
        : [];
    const { supersessionWarnings } = yield* supersedeReproducedSessionRows(
      input,
      context,
      rows,
      harnessKey,
      collection.supersededSessionlessRows,
      collection.sourceTurns?.keyVersion,
    );
    const importedObservations = yield* importSessionSkillObservations(input, context, harnessKey, collection);
    yield* importSessionWorkObservations(input, context, collection, codexCollectionId);
    yield* abortIfRequested(context.signal);
    // Not report data: the launch evidence store never advances a generation, so it never publishes a revision.
    const launches = yield* importCollectedSessionLaunchEvidence({
      dbPath: input.dbPath,
      harnessKey,
      launchEvidence: collection.launchEvidence,
      machineId: input.machine.id,
      observedAt: input.now().toISOString(),
      sourceId: input.id,
      ...(context.signal === undefined ? {} : { signal: context.signal }),
    }).pipe(Effect.mapError((cause) => sourceFailure(input.id, cause)));
    const warnings = sanitizeSourceWarnings(input.label, [
      ...collection.warnings,
      ...retirementWarnings,
      ...heldTurnWarnings,
      ...supersessionWarnings,
      ...launches.warnings,
    ]);
    // Everything this pass collected is recorded: the next pass may build on it.
    memory.watermark = yield* queryLocalRowsWatermark({
      dbPath: input.dbPath,
      harnessKey,
      machineId: input.machine.id,
    }).pipe(Effect.mapError((cause) => sourceFailure(input.id, cause)));
    // The store adds the observations it refused to the completeness it records. A pass that
    // delivers changed inputs only reports the same figure as a full one as long as nothing
    // delivered before was refused; once the store refuses one, passes are complete until it
    // accepts everything again.
    memory.settled = importedObservations.rejected === 0;
    return {
      inputCount: collection.rows.length,
      outputCount: rows.length,
      warnings,
    };
  });

/**
 * Exported for the adapter-level tests: they inject an adapter whose collection carries
 * `retiredSourceSessionIds` and check the list reaches the store without depending on what the
 * shipped collectors (Claude, Codex and OpenCode declare retirements; Cursor never does) happen to
 * retire. The registry builds the real sources through `createScheduledSourceRegistry`.
 */
export const createSessionSource = (input: SessionSourceInput): ScheduledSource => {
  const memory = createSessionSourceMemory();
  return collectionSource({
    dbPath: input.dbPath,
    detect: input.detect,
    id: input.id,
    run: (context) => runSessionSource(input, memory, context),
    servedProjection: 'always',
  });
};

/** What the RTK source keeps of a stored row: the window the match reads, under its content hash. */
interface RtkKnownRow {
  readonly contentHash: string;
  /** False for a stored row that no longer validates; it is never a candidate. */
  readonly valid: boolean;
  readonly window: RtkRowWindow | null;
}

const createRtkSource = (input: {
  dbPath: string;
  detect: Effect.Effect<SourceDetectionResult>;
  machine: UsageMachine;
  storage: LocalHistoryStorageService;
}): ScheduledSource => {
  // The match needs every active row's window on each run, but a window only changes with its
  // row. Keeping them by content hash means a run reads and validates the stored JSON of the rows
  // that changed since the previous run, not of the whole history.
  let known = new Map<string, RtkKnownRow>();
  return collectionSource({
    dbPath: input.dbPath,
    detect: input.detect,
    id: 'rtk.savings',
    servedProjection: 'when-moved',
    run: (context) =>
      // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: legacy, plan 127
      Effect.gen(function* () {
        yield* reportProgress(context, { phase: 'reading' });
        const availability = yield* input.detect;
        if (availability.availability !== 'detected') {
          return sourceUnavailableResult();
        }
        const changes = yield* withPerfSpan(
          'aiUsage.engine.rtk.savings.queryEnrichableUsageRows',
          queryEnrichableUsageRowChanges({
            dbPath: input.dbPath,
            knownContentHashes: new Map([...known].map(([rowKey, row]) => [rowKey, row.contentHash])),
            originMachineIds: [input.machine.id],
            sourceAuthorities: ['local-observed'],
          }),
          (result) => ({
            read: result.entries.filter((entry) => entry.state !== 'known').length,
            rows: result.entries.length,
          }),
        ).pipe(Effect.mapError((cause) => sourceFailure('rtk.savings', cause)));
        const next = new Map<string, RtkKnownRow>();
        const rowKeys: string[] = [];
        const windows: (RtkRowWindow | null)[] = [];
        for (const entry of changes.entries) {
          let row: RtkKnownRow | undefined;
          if (entry.state === 'known') {
            row = known.get(entry.rowKey);
          } else if (entry.state === 'invalid') {
            row = { contentHash: entry.contentHash, valid: false, window: null };
          } else {
            row = {
              contentHash: entry.contentHash,
              valid: true,
              window: rtkRowWindow({
                date: entry.row.date,
                endDate: entry.row.endDate,
                ...(entry.row.source?.sourcePath ? { projectPath: entry.row.source.sourcePath } : {}),
              }),
            };
          }
          if (row === undefined) {
            continue;
          }
          next.set(entry.rowKey, row);
          if (row.valid) {
            rowKeys.push(entry.rowKey);
            windows.push(row.window);
          }
        }
        known = next;
        yield* reportProgress(context, {
          completed: rowKeys.length,
          phase: 'normalizing',
          total: rowKeys.length,
        });
        const enriched = yield* withPerfSpan('aiUsage.enrich.rtk', matchRtkSavingsWindows(windows), (result) => ({
          matchedRows: result.totals.size,
          rows: windows.length,
          warnings: result.warnings.length,
        })).pipe(Effect.provideService(LocalHistoryStorage, input.storage));
        yield* abortIfRequested(context.signal);
        yield* reportProgress(context, {
          completed: 0,
          phase: 'importing',
          total: rowKeys.length,
        });
        const contributions = rowKeys.flatMap((rowKey, index) => {
          const total = enriched.totals.get(index);
          return total && total.saved > 0
            ? [
                {
                  contribution: {
                    rtkCommandCount: total.commands,
                    rtkInputTokens: total.input,
                    rtkOutputTokens: total.output,
                    rtkSavedTokens: total.saved,
                  },
                  rowKey,
                },
              ]
            : [];
        });
        const imported = yield* withPerfSpan(
          'aiUsage.engine.rtk.savings.upsertContributions',
          upsertRtkSavingsContributions({ contributions, dbPath: input.dbPath }),
          (result) => ({
            contributions: contributions.length,
            inserted: result.inserted,
            unchanged: result.unchanged,
            updated: result.updated,
          }),
        ).pipe(Effect.mapError((cause) => sourceFailure('rtk.savings', cause)));
        return {
          inputCount: rowKeys.length,
          outputCount: imported.inserted + imported.updated + imported.unchanged,
          warnings: sanitizeSourceWarnings('RTK savings', enriched.warnings),
        };
      }),
  });
};

/**
 * Claude Desktop's session registry (ADR 0050). The rows land in their own tables, outside the
 * served revision: this family's store never advances the generation for them, so nearly every run
 * reports no change (a publication per Desktop turn would re-assemble the report for no reader). The
 * one exception (ADR 0050, amended 2026-12-06): the report names id-titled Claude Sessions with their
 * Desktop title, so an import that changed the title some CLI session resolves to advances the
 * generation, and the run reports `changed: true`. Consumers of the rest of this family poll the
 * table on their own cadence (the Work view's collection-SWR policy).
 */
const createClaudeDesktopSessionSource = (input: {
  dbPath: string;
  desktopWake: DesktopWakeLedger;
  detect: Effect.Effect<SourceDetectionResult>;
  machine: UsageMachine;
  now: () => Date;
  storage: LocalHistoryStorageService;
}): ScheduledSource =>
  collectionSource({
    dbPath: input.dbPath,
    detect: input.detect,
    id: 'claude.desktop-sessions',
    servedProjection: 'when-moved',
    run: (context) =>
      Effect.gen(function* () {
        // One sweep identity is shared by its observations and completeness record. A failed
        // detection/read/cancel must not leave an older successful sweep looking current.
        const collectedAt = input.now();
        yield* importClaudeDesktopSessions({
          collectedAt,
          dbPath: input.dbPath,
          machineId: input.machine.id,
          observations: [],
          completeness: { filesSeen: 0, filesParsed: 0, rejected: 0, unsupported: 0, truncated: true },
        }).pipe(Effect.mapError((cause) => sourceFailure('claude.desktop-sessions', cause)));
        yield* reportProgress(context, { phase: 'reading' });
        const availability = yield* input.detect;
        if (availability.availability !== 'detected') {
          return sourceUnavailableResult();
        }
        const collection = yield* collectClaudeDesktopSessions({
          machineId: input.machine.id,
          now: () => collectedAt,
        }).pipe(
          Effect.provideService(LocalHistoryStorage, input.storage),
          Effect.mapError((cause) => sourceFailure('claude.desktop-sessions', cause)),
        );
        yield* reportProgress(context, {
          completed: collection.observations.length,
          phase: 'normalizing',
          total: collection.observations.length,
        });
        yield* abortIfRequested(context.signal);
        yield* reportProgress(context, {
          completed: 0,
          phase: 'importing',
          total: collection.observations.length,
        });
        const imported = yield* importClaudeDesktopSessions({
          collectedAt,
          completeness: collection.completeness,
          dbPath: input.dbPath,
          machineId: input.machine.id,
          observations: collection.observations,
        }).pipe(Effect.mapError((cause) => sourceFailure('claude.desktop-sessions', cause)));
        // A candidate the store refused is a collector defect; it surfaces as a warning count rather
        // than disappearing between the sweep and the table.
        const storeWarnings: SanitizableSourceWarning[] =
          imported.skipped > 0
            ? [{ operation: 'claudeDesktopSessions.storeRefused', rejectedRecords: imported.skipped }]
            : [];
        // Changed rows can name a checkout, pull request, declaration or Jira key a fact producer has not
        // consumed: ask that producer to wake rather than wait for its cadence. A change naming nothing new (turn
        // count, activity time, turn summary) wakes none; no producer wakes anything, so this never chains.
        const { wake, warnings } = yield* decideDesktopWake({
          ...input,
          changedRows: imported.inserted + imported.updated,
          now: collectedAt,
        });
        return {
          inputCount: collection.completeness.filesSeen,
          outputCount: imported.inserted + imported.updated + imported.unchanged,
          ...(wake.length > 0 ? { wake } : {}),
          warnings: sanitizeSourceWarnings('Claude Desktop sessions', [
            ...warnings,
            ...collection.warnings,
            ...storeWarnings,
          ]),
        };
      }),
  });

const createExecutorCapabilitiesSource = (input: {
  dbPath: string;
  detect: Effect.Effect<SourceDetectionResult>;
  machine: UsageMachine;
  now: () => Date;
  observation: SourceAdapterOptions['executorObservation'];
}): ScheduledSource =>
  collectionSource({
    dbPath: input.dbPath,
    detect: input.detect,
    id: 'executors.capabilities',
    servedProjection: 'when-moved',
    run: (context) =>
      Effect.gen(function* () {
        yield* reportProgress(context, { phase: 'reading' });
        const availability = yield* input.detect;
        if (availability.availability !== 'detected') {
          return sourceUnavailableResult();
        }
        const observations = yield* Effect.tryPromise({
          catch: (cause) => sourceFailure('executors.capabilities', cause),
          try: () =>
            observeExecutors({
              machineId: input.machine.id,
              now: input.now,
              ...(input.observation?.run === undefined ? {} : { run: input.observation.run }),
              ...(input.observation?.which === undefined ? {} : { which: input.observation.which }),
            }),
        });
        yield* abortIfRequested(context.signal);
        yield* reportProgress(context, { completed: 0, phase: 'importing', total: observations.length });
        const imported = yield* importExecutorObservations({ dbPath: input.dbPath, observations }).pipe(
          Effect.mapError((cause) => sourceFailure('executors.capabilities', cause)),
        );
        // Observations qualify review routing; they are not report data: this family's store never
        // advances the generation, so a new row never asks for a served-revision publication. An absent
        // binary is an observed fact, not a warning; only a probe that could not conclude (timeout,
        // unreadable output) is worth surfacing.
        return {
          inputCount: observations.length,
          outputCount: imported.inserted,
          warnings: observations
            .filter((observation) => observation.outcome === 'timeout' || observation.outcome === 'invalid')
            .map((observation) => ({
              code: `executor-${observation.harness}-${observation.outcome}`,
              message: `${observation.harness}: ${observation.authEvidence}`.slice(
                0,
                sourceControlBounds.maxMessageLength,
              ),
            })),
        };
      }),
  });

const createProviderQuotaSource = (input: {
  dbPath: string;
  detect: Effect.Effect<SourceDetectionResult>;
  /** Provider-specific refresh overrides: identity and sources. Codex passes none and keeps its defaults. */
  quotaOptions?: ProviderQuotaRuntimeOptions;
  id: 'codex.usage-limits' | 'claude.usage-limits' | 'opencode.usage-limits';
  machine: UsageMachine;
  options: SourceAdapterOptions;
  storage: LocalHistoryStorageService;
}): ScheduledSource =>
  collectionSource({
    dbPath: input.dbPath,
    detect: input.detect,
    id: input.id,
    servedProjection: 'when-moved',
    run: (context) =>
      Effect.gen(function* () {
        yield* reportProgress(context, { phase: 'reading' });
        const availability = yield* input.detect;
        if (availability.availability !== 'detected') {
          return sourceUnavailableResult();
        }
        const result = yield* refreshLocalProviderQuotas({
          dbPath: input.dbPath,
          machine: input.machine,
          options: {
            // Per-source defaults first, caller injection second: a test that stubs a live source must
            // still win, while the provider identity this source was built with survives untouched.
            ...input.quotaOptions,
            ...input.options.providerQuotaOptions,
            liveCadenceMs: 0,
            ...(input.options.now === undefined ? {} : { now: input.options.now }),
          },
          ...(context.signal === undefined ? {} : { signal: context.signal }),
        }).pipe(
          Effect.provideService(LocalHistoryStorage, input.storage),
          Effect.mapError((cause) => sourceFailure(input.id, cause)),
        );
        const warnings = result.warnings
          .slice(0, sourceControlBounds.maxWarningsPerSource)
          .map((message) => ({ code: 'provider-warning', message }));
        return {
          inputCount: result.latest.length,
          outputCount: result.latest.length,
          warnings,
        };
      }),
  });

const usableLocalPath = (value: string): boolean => path.isAbsolute(value) && !value.includes('\0');

/**
 * The checkouts a run observes: every canonical path the served local Project sources decode to,
 * then every linked worktree (the physical path of a source whose published id names another
 * path), the plan ADR 0044 introduced and ADR 0051 keeps, then the injected candidates. Resolved
 * so `/a/b/` and `/a/b` are one checkout; a path appears once.
 */
export const candidateCheckoutPaths = (
  sources: readonly ServedLocalProjectSource[],
  machineId: string,
  injected: readonly string[] = [],
): string[] => {
  const canonical = new Set<string>();
  const worktrees = new Set<string>();
  for (const source of sources) {
    if (source.machineId !== machineId || !usableLocalPath(source.sourcePath)) {
      continue;
    }
    const localPath = path.resolve(source.sourcePath);
    const published =
      source.projectSourceId === null ? null : projectSourcePathFromId(source.projectSourceId, machineId);
    const canonicalPath = published !== null && usableLocalPath(published) ? path.resolve(published) : localPath;
    canonical.add(canonicalPath);
    if (localPath !== canonicalPath) {
      worktrees.add(localPath);
    }
  }
  const ordered = [...canonical];
  for (const worktree of worktrees) {
    if (!canonical.has(worktree)) {
      ordered.push(worktree);
    }
  }
  for (const candidate of injected) {
    if (!usableLocalPath(candidate)) {
      continue;
    }
    const resolved = path.resolve(candidate);
    if (!ordered.includes(resolved)) {
      ordered.push(resolved);
    }
  }
  return ordered;
};

/** A store or revision that does not exist yet means "no served inputs", not a failed run. */
const servedInputsOrEmpty = <Value>(
  sourceId: WorkFactSourceId,
  read: Effect.Effect<Value, UsageStoreError>,
  empty: Value,
): Effect.Effect<Value, SourceRunError> =>
  read.pipe(
    Effect.catch((error) =>
      error.reason === 'revision-unavailable' || error.reason === 'store-missing'
        ? Effect.succeed(empty)
        : Effect.fail(sourceFailure(sourceId, error)),
    ),
  );

interface DesktopWorkFactInputs {
  readonly declarations: readonly { readonly pullRequestKey: string; readonly sessionKey: string }[];
  readonly declarationsTruncated: boolean;
  /** Jira keys written in the sessions' branch names (ADR 0054), never read from titles or paths. */
  readonly jiraKeys: readonly string[];
  readonly links: readonly PullRequestLink[];
  readonly paths: readonly string[];
  readonly warnings: readonly { readonly code: string; readonly message: string }[];
}

const NO_DESKTOP_WORK_FACT_INPUTS: DesktopWorkFactInputs = {
  declarations: [],
  declarationsTruncated: false,
  jiraKeys: [],
  links: [],
  paths: [],
  warnings: [],
};

const normalizedLinkKey = (link: PullRequestLink): string =>
  pullRequestLinkKey({
    host: link.host.trim().toLowerCase(),
    number: link.number,
    repository: link.repository.trim().toLowerCase(),
  });

/** Active Jira links read per run; each run still observes at most `JIRA_ISSUE_DEFAULTS.maxKeys`. */
const JIRA_ISSUE_CANDIDATE_LIMIT = 200;

/**
 * Keys named by the head branches of followed pull requests. The Work view shows these tickets on
 * the pull request's task, so they need observations even when no thread links them explicitly.
 * Merged pull requests stay included: their ticket is often the last open step.
 */
const pullRequestBranchJiraKeys = (
  dbPath: string,
  machineId: string,
): Effect.Effect<{ readonly keys: readonly string[]; readonly truncated: boolean }, UsageStoreError> =>
  Effect.gen(function* () {
    const active = yield* queryActiveWorkThreadLinks({
      dbPath,
      machineId,
      kind: 'pull-request',
      limit: JIRA_ISSUE_CANDIDATE_LIMIT,
    });
    const links = active.links.flatMap((link): PullRequestLink[] => {
      const parsed = parseWorkThreadLinkKey(link.kind, link.key);
      return parsed?.kind === 'pull-request' ? [parsed] : [];
    });
    if (links.length === 0) {
      return { keys: [], truncated: active.truncated };
    }
    const { items } = yield* queryLatestPullRequestObservations({
      dbPath,
      limit: MAX_WORK_FACT_QUERY_LIMIT,
      links,
      machineId,
    });
    const keys = items.flatMap((item) => {
      const fact = item.latest.outcome === 'observed' ? item.latest : item.latestObserved;
      return jiraKeysInBranch(fact?.headRef ?? '');
    });
    return { keys: [...new Set(keys)], truncated: active.truncated };
  });

/**
 * Leaves out the links whose latest stored observation already showed the pull request merged,
 * with its status history. A merge is terminal: re-reading it every cadence for the fourteen days a
 * session stays active spends `gh` calls to learn nothing. Only a successful latest read counts; a
 * failed read after a merge, a merged read whose history was not established (older observations
 * included, read once more to backfill it), or no observation at all keeps the link in the batch.
 * A store that cannot be consulted keeps every link and says so.
 */
const withoutMergedLinks = (
  dbPath: string,
  machineId: string,
  links: readonly PullRequestLink[],
): Effect.Effect<Pick<DesktopWorkFactInputs, 'links' | 'warnings'>> =>
  Effect.gen(function* () {
    const merged = new Set<string>();
    for (let start = 0; start < links.length; start += MAX_WORK_FACT_QUERY_LIMIT) {
      const { items } = yield* queryLatestPullRequestObservations({
        dbPath,
        limit: MAX_WORK_FACT_QUERY_LIMIT,
        links: links.slice(start, start + MAX_WORK_FACT_QUERY_LIMIT),
        machineId,
      });
      for (const { latest } of items) {
        if (latest.outcome === 'observed' && latest.state === 'MERGED' && latest.history != null) {
          merged.add(normalizedLinkKey({ host: latest.host, number: latest.number, repository: latest.repository }));
        }
      }
    }
    return { links: links.filter((link) => !merged.has(normalizedLinkKey(link))), warnings: [] };
  }).pipe(
    Effect.catch(() =>
      Effect.succeed({
        links,
        warnings: [
          {
            code: 'merged-links-unread',
            message:
              'Stored pull request observations could not be read; merged pull requests are re-observed this run.',
          },
        ],
      }),
    ),
  );

/**
 * What the Claude Desktop sessions active in the last fourteen days named: `worktreePath ?? cwd`
 * as the checkout, `prs[]` as the pull requests, the Jira keys written in their branch names as
 * the issues, most recently active session first, each once.
 * The Work read attaches facts only to these families, so they lead the served inputs under the
 * per-run bounds. A store that does not exist yet means no candidates; a read that fails for any
 * other reason also yields none and is said in a warning, so the run goes on with the served and
 * injected inputs instead of failing because of a table it does not own. The targets read are
 * handed to the wake ledger for the reading producer.
 */
const desktopWorkFactInputs = (input: {
  readonly dbPath: string;
  readonly desktopWake: DesktopWakeLedger;
  readonly machineId: string;
  readonly now: () => Date;
  readonly producer: DesktopWakeTarget;
}): Effect.Effect<DesktopWorkFactInputs> =>
  queryDesktopWorkFactSessions({ dbPath: input.dbPath, machineId: input.machineId, now: input.now() }).pipe(
    Effect.flatMap(({ observations, skipped, truncated }) => {
      const targets = desktopWorkFactTargets(observations);
      input.desktopWake.read(input.producer, targets);
      return withoutMergedLinks(input.dbPath, input.machineId, targets.links).pipe(
        Effect.map(
          (open): DesktopWorkFactInputs => ({
            declarations: targets.declarations,
            declarationsTruncated: truncated || skipped > 0 || targets.invalidDeclarations,
            jiraKeys: targets.jiraKeys,
            links: open.links,
            paths: targets.paths,
            warnings: open.warnings,
          }),
        ),
      );
    }),
    Effect.catch((error) =>
      Effect.succeed<DesktopWorkFactInputs>(
        error.reason === 'store-missing'
          ? NO_DESKTOP_WORK_FACT_INPUTS
          : {
              ...NO_DESKTOP_WORK_FACT_INPUTS,
              warnings: [
                {
                  code: 'desktop-sessions-unread',
                  message:
                    'Claude Desktop sessions could not be read; only served and injected inputs were observed this run.',
                },
              ],
            },
      ),
    ),
  );

/** The configured `gh` login for a link's owner, or null for the CLI's active account. */
const accountFor = (github: AiUsageGitHubConfig | undefined, link: PullRequestLink): string | null => {
  const owner = link.repository.split('/')[0]?.toLowerCase() ?? '';
  return (
    github?.accounts?.find(
      (account) => account.host.toLowerCase() === link.host.toLowerCase() && account.owner.toLowerCase() === owner,
    )?.ghUser ?? null
  );
};

/**
 * Named explicitly for `gh`: on Linux its tokens may live in the session keyring, which is reached
 * through the session bus. The address is a socket path, not a credential, and nothing else from
 * this process's environment is forwarded beyond the runner's allow-list.
 */
const ghEnvironment = (): Record<string, string> => {
  const busAddress = process.env.DBUS_SESSION_BUS_ADDRESS;
  return busAddress ? { DBUS_SESSION_BUS_ADDRESS: busAddress } : {};
};

const createCheckoutStatusSource = (input: {
  dbPath: string;
  desktopWake: DesktopWakeLedger;
  detect: Effect.Effect<SourceDetectionResult>;
  machine: UsageMachine;
  now: () => Date;
  options: SourceAdapterOptions;
}): ScheduledSource =>
  collectionSource({
    dbPath: input.dbPath,
    detect: input.detect,
    id: 'checkouts.status',
    servedProjection: 'when-moved',
    run: (context) =>
      // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: legacy, plan 127
      Effect.gen(function* () {
        yield* reportProgress(context, { phase: 'discovering' });
        const availability = yield* input.detect;
        if (availability.availability !== 'detected') {
          return sourceUnavailableResult();
        }
        const served = yield* servedInputsOrEmpty(
          'checkouts.status',
          queryCurrentServedLocalProjectSources({ dbPath: input.dbPath }).pipe(Effect.map(({ sources }) => sources)),
          [] as readonly ServedLocalProjectSource[],
        );
        const desktop = yield* desktopWorkFactInputs({
          dbPath: input.dbPath,
          desktopWake: input.desktopWake,
          machineId: input.machine.id,
          now: input.now,
          producer: 'checkouts.status',
        });
        const injected = input.options.workFactInputs?.candidateCheckoutPaths
          ? yield* input.options.workFactInputs.candidateCheckoutPaths()
          : [];
        // Desktop checkouts first, then the served plan and the injected candidates, each path once.
        const candidates = [
          ...new Set([
            ...candidateCheckoutPaths([], input.machine.id, desktop.paths),
            ...candidateCheckoutPaths(served, input.machine.id, injected),
          ]),
        ];
        let paths = candidates;
        if (candidates.length > CHECKOUT_STATUS_DEFAULTS.maxPaths) {
          const probes = yield* Effect.forEach(
            candidates,
            (candidate) =>
              abortIfRequested(context.signal).pipe(
                Effect.andThen(
                  Effect.tryPromise({
                    try: async () => {
                      try {
                        await stat(candidate);
                        return { candidate, exists: true };
                      } catch (cause) {
                        if (
                          cause !== null &&
                          typeof cause === 'object' &&
                          'code' in cause &&
                          (cause.code === 'ENOENT' || cause.code === 'ENOTDIR')
                        ) {
                          return { candidate, exists: false };
                        }
                        throw cause;
                      }
                    },
                    catch: (cause) => sourceFailure('checkouts.status', cause),
                  }),
                ),
              ),
            { concurrency: 8 },
          );
          paths = [...probes.filter(({ exists }) => exists), ...probes.filter(({ exists }) => !exists)].map(
            ({ candidate }) => candidate,
          );
        }
        yield* reportProgress(context, { completed: 0, phase: 'reading', total: paths.length });
        const batch = yield* observeCheckoutStatus({
          machineId: input.machine.id,
          now: input.now,
          paths,
          ...(input.options.workFactProcessRunner === undefined ? {} : { run: input.options.workFactProcessRunner }),
          ...(context.signal === undefined ? {} : { signal: context.signal }),
        });
        yield* abortIfRequested(context.signal);
        yield* reportProgress(context, { completed: 0, phase: 'importing', total: batch.observations.length });
        yield* importCheckoutStatusObservations({ dbPath: input.dbPath, observations: batch.observations }).pipe(
          Effect.mapError((cause) => sourceFailure('checkouts.status', cause)),
        );
        const observed = batch.observations.filter(({ outcome }) => outcome === 'observed').length;
        const missing = batch.observations.filter(({ outcome }) => outcome === 'missing').length;
        const notRepositories = batch.observations.filter(({ outcome }) => outcome === 'not-a-repository').length;
        const truncation = batch.truncated
          ? `Observed the first ${String(batch.observations.length)} of ${String(paths.length)} candidate checkouts.`
          : null;
        const message =
          [
            truncation,
            missing === 0
              ? null
              : `${String(missing)} known ${missing === 1 ? 'path no longer exists' : 'paths no longer exist'}.`,
            notRepositories === 0
              ? null
              : `${String(notRepositories)} known ${notRepositories === 1 ? 'path is not a repository' : 'paths are not repositories'}.`,
          ]
            .filter(Boolean)
            .join(' ') || null;
        yield* recordWorkFactRun({
          dbPath: input.dbPath,
          disabled: false,
          failed: batch.observations.length - observed - missing - notRepositories,
          machineId: input.machine.id,
          message,
          observed,
          ranAt: input.now(),
          sourceId: 'checkouts.status',
        }).pipe(Effect.mapError((cause) => sourceFailure('checkouts.status', cause)));
        return {
          inputCount: paths.length,
          outputCount: batch.observations.length,
          warnings: [
            ...desktop.warnings,
            ...(truncation === null ? [] : [{ code: 'checkouts-truncated', message: truncation }]),
          ],
        };
      }),
  });

/** The inputs of the process-backed work-fact sources (pull requests, Jira issues). */
interface WorkFactSourceInput {
  dbPath: string;
  desktopWake: DesktopWakeLedger;
  detect: Effect.Effect<SourceDetectionResult>;
  machine: UsageMachine;
  now: () => Date;
  options: SourceAdapterOptions;
  storage: LocalHistoryStorageService;
}

interface SourceWarning {
  code: string;
  message: string;
}

interface PullRequestCandidate {
  account: string | null;
  link: PullRequestLink;
}

const pullRequestCandidateKey = (link: PullRequestLink): string =>
  pullRequestLinkKey({
    host: link.host.trim().toLowerCase(),
    number: link.number,
    repository: link.repository.trim().toLowerCase(),
  });

const recordPullRequestsPolicyDisabled = (
  input: WorkFactSourceInput,
): Effect.Effect<SourceCollectionResult, SourceRunError> =>
  Effect.gen(function* () {
    const message = 'github.enabled is false in the local config.';
    yield* recordWorkFactRun({
      dbPath: input.dbPath,
      disabled: true,
      failed: 0,
      machineId: input.machine.id,
      message,
      observed: 0,
      ranAt: input.now(),
      sourceId: 'github.pull-requests',
    }).pipe(Effect.mapError((cause) => sourceFailure('github.pull-requests', cause)));
    return {
      inputCount: 0,
      outputCount: 0,
      unavailable: { code: 'policy-disabled', message },
      warnings: [],
    };
  });

/**
 * Store eligibility precedes its bound, so completed links cannot crowd out older pending links.
 * Operator-followed links precede session declarations and retain their account on discovery.
 */
const explicitPullRequestCandidates = (
  github: AiUsageGitHubConfig | undefined,
  links: readonly PullRequestLink[],
): Map<string, PullRequestCandidate> => {
  const unique = new Map<string, PullRequestCandidate>();
  for (const link of links) {
    const candidate: PullRequestLink = { host: link.host, number: link.number, repository: link.repository };
    const key = pullRequestCandidateKey(candidate);
    if (!unique.has(key)) {
      unique.set(key, { link: candidate, account: accountFor(github, candidate) });
    }
  }
  return unique;
};

const pullRequestDiscoveryAccounts = (github: AiUsageGitHubConfig | undefined): Map<string | null, string[]> => {
  const accounts = new Map<string | null, string[]>();
  const routedOwners = new Set<string>();
  for (const account of github?.accounts ?? []) {
    const owner = account.owner.toLowerCase();
    // Match accountFor: only the first configured account for an owner can observe its PRs.
    if (account.host === 'github.com' && !routedOwners.has(owner)) {
      routedOwners.add(owner);
      accounts.set(account.ghUser, [...new Set([...(accounts.get(account.ghUser) ?? []), account.owner])]);
    }
  }
  if (accounts.size === 0) {
    accounts.set(null, []);
  }
  return accounts;
};

const mergeDiscoveredPullRequests = (
  unique: Map<string, PullRequestCandidate>,
  links: readonly DiscoveredPullRequestLink[],
  account: string | null,
): void => {
  for (const link of links) {
    const key = pullRequestCandidateKey(link);
    const explicit = unique.get(key);
    if (explicit) {
      // Author takes precedence if multiple accounts discover the same pull request.
      const discoveryRole = explicit.link.discoveryRole === 'author' ? 'author' : link.discoveryRole;
      unique.set(key, { ...explicit, link: { ...explicit.link, discoveryRole } });
    } else {
      unique.set(key, { link, account });
    }
  }
};

const discoverAccountPullRequests = (
  input: WorkFactSourceInput,
  context: SourceRunContext,
  accounts: Map<string | null, string[]>,
  unique: Map<string, PullRequestCandidate>,
  truncatedBefore: boolean,
) =>
  Effect.gen(function* () {
    const discoveryWarnings: SourceWarning[] = [];
    let discoveryFailures = 0;
    let discoveryTruncated = truncatedBefore;
    let discoveryUnauthenticated = false;
    for (const [account, owners] of accounts) {
      yield* abortIfRequested(context.signal);
      const discovery = yield* discoverPullRequests({
        environment: ghEnvironment(),
        ...(account === null ? {} : { account: { ghUser: account }, owners }),
        ...(input.options.workFactProcessRunner === undefined ? {} : { run: input.options.workFactProcessRunner }),
        ...(context.signal === undefined ? {} : { signal: context.signal }),
      });
      discoveryTruncated ||= discovery.truncated;
      discoveryUnauthenticated ||= discovery.outcome === 'unauthenticated';
      if (discovery.outcome !== 'observed') {
        discoveryFailures += 1;
        discoveryWarnings.push({
          code: `pull-request-discovery-${discovery.outcome}`,
          message: discovery.outcomeMessage ?? 'Pull request discovery failed.',
        });
      }
      mergeDiscoveredPullRequests(unique, discovery.links, account);
    }
    return { discoveryFailures, discoveryTruncated, discoveryUnauthenticated, discoveryWarnings };
  });

const observeSelectedPullRequests = (
  input: WorkFactSourceInput,
  context: SourceRunContext,
  selected: readonly PullRequestCandidate[],
) =>
  Effect.gen(function* () {
    const byAccount = new Map<string | null, PullRequestLink[]>();
    for (const { link, account } of selected) {
      byAccount.set(account, [...(byAccount.get(account) ?? []), link]);
    }
    const observations: PullRequestObservation[] = [];
    for (const [account, accountLinks] of byAccount) {
      yield* abortIfRequested(context.signal);
      const batch = yield* observePullRequests({
        environment: ghEnvironment(),
        links: accountLinks,
        machineId: input.machine.id,
        now: input.now,
        ...(account === null ? {} : { account: { ghUser: account } }),
        ...(input.options.workFactProcessRunner === undefined ? {} : { run: input.options.workFactProcessRunner }),
        ...(context.signal === undefined ? {} : { signal: context.signal }),
      });
      observations.push(...batch.observations);
    }
    return observations;
  });

const pullRequestWaitWarnings = (wait: { truncated: boolean; unproven: number }): SourceWarning[] => [
  ...(wait.truncated
    ? [
        {
          code: 'work-thread-waits-truncated',
          message: 'Some identified waits exceeded the bounded transition read and remain waiting.',
        },
      ]
    : []),
  ...(wait.unproven > 0
    ? [
        {
          code: 'pull-request-wait-unproven',
          message: `Stored observations cannot prove a new review decision for ${String(wait.unproven)} identified waits; they remain waiting.`,
        },
      ]
    : []),
];

/** New PRs and their head branches change which tasks hold which branches (ADR 0081). */
const reconcilePullRequestBranches = (input: WorkFactSourceInput, config: AiUsageConfig) =>
  reconcileWorkBranchesFromHome({
    config,
    dbPath: input.dbPath,
    home: input.storage.home,
    machineId: input.machine.id,
    now: input.now(),
  }).pipe(
    Effect.map((result): SourceWarning[] => [
      ...(result.truncated
        ? [{ code: 'work-branches-truncated', message: 'Some branches exceeded the bounded branch reconciliation.' }]
        : []),
      // A rebuild here can be the only one for its revision, so its refused rows are not dropped.
      ...(result.desktopTitlesSkipped > 0
        ? [
            {
              code: 'work-branches-desktop-titles-skipped',
              message: `Branch reconciliation left out ${String(result.desktopTitlesSkipped)} Claude Desktop rows the title read refused.`,
            },
          ]
        : []),
    ]),
    Effect.catch((cause) =>
      Effect.succeed([{ code: 'work-branches-failed', message: `Branch reconciliation failed: ${cause.message}` }]),
    ),
  );

const pullRequestIdentityWarnings = (uncertain: number): SourceWarning[] =>
  uncertain > 0
    ? [
        {
          code: 'work-thread-identity-uncertain',
          message:
            'Session evidence does not establish a unique task identity; pull requests remain independently discovered.',
        },
      ]
    : [];

const pullRequestDeclarationWarnings = (truncated: boolean): SourceWarning[] =>
  truncated
    ? [
        {
          code: 'declared-sessions-truncated',
          message: 'Some declared session links could not be read or exceeded the read or attachment limits.',
        },
      ]
    : [];

const pullRequestRunMessage = (
  truncation: string | null,
  discoveryWarnings: readonly SourceWarning[],
  waitWarnings: readonly SourceWarning[],
  declarationWarnings: readonly SourceWarning[],
  identityWarnings: readonly SourceWarning[],
): string | null =>
  [
    truncation,
    ...discoveryWarnings.map((warning) => warning.message),
    ...waitWarnings.map((warning) => warning.message),
    ...declarationWarnings.map((warning) => warning.message),
    ...identityWarnings.map((warning) => warning.message),
  ]
    .filter(Boolean)
    .join(' ') || null;

/**
 * The warnings of a pull-request run, in the order source control keeps them (the first
 * `maxWarningsPerSource`). Every category but discovery carries a bounded number of warnings, so
 * they come first; discovery carries one warning per failing account and comes last. The cap can
 * then drop only discovery warnings, and keeps one whenever the bounded categories leave a slot.
 */
export const pullRequestRunWarnings = (categories: {
  readonly branches: readonly SourceWarning[];
  readonly declaration: readonly SourceWarning[];
  readonly desktop: readonly SourceWarning[];
  readonly discovery: readonly SourceWarning[];
  readonly identity: readonly SourceWarning[];
  readonly truncation: string | null;
  readonly wait: readonly SourceWarning[];
}): SourceWarning[] => [
  ...categories.desktop,
  ...categories.branches,
  ...categories.wait,
  ...categories.declaration,
  ...categories.identity,
  ...(categories.truncation === null ? [] : [{ code: 'pull-requests-truncated', message: categories.truncation }]),
  ...categories.discovery,
];

const runPullRequestSource = (
  input: WorkFactSourceInput,
  context: SourceRunContext,
): Effect.Effect<SourceCollectionResult, SourceRunError> =>
  Effect.gen(function* () {
    yield* reportProgress(context, { phase: 'discovering' });
    const availability = yield* input.detect;
    if (availability.availability !== 'detected') {
      return sourceUnavailableResult();
    }
    const config = yield* readMergedAiUsageConfigFrom(input.options.configCwd).pipe(
      Effect.provideService(LocalHistoryStorage, input.storage),
      Effect.catchDefect((cause: unknown) => Effect.fail(cause)),
      Effect.mapError((cause) => sourceFailure('github.pull-requests', cause)),
    );
    if (config.github?.enabled === false) {
      return yield* recordPullRequestsPolicyDisabled(input);
    }
    const served = yield* servedInputsOrEmpty(
      'github.pull-requests',
      queryServedSessionPullRequestLinks({
        dbPath: input.dbPath,
        machineId: input.machine.id,
        now: input.now().getTime(),
      }),
      { links: [], declarations: [], truncated: false, revision: '', scannedRows: 0 },
    );
    const desktop = yield* desktopWorkFactInputs({
      dbPath: input.dbPath,
      desktopWake: input.desktopWake,
      machineId: input.machine.id,
      now: input.now,
      producer: 'github.pull-requests',
    });
    const injected = input.options.workFactInputs?.linkedPullRequests
      ? yield* input.options.workFactInputs.linkedPullRequests()
      : [];
    const threadLinks = yield* servedInputsOrEmpty(
      'github.pull-requests',
      queryActiveWorkThreadLinks({
        dbPath: input.dbPath,
        machineId: input.machine.id,
        kind: 'pull-request',
        excludeObservedMerged: true,
        limit: GITHUB_PULL_REQUEST_DEFAULTS.maxLinks,
      }),
      { links: [], truncated: false },
    );
    const threadPullRequests = threadLinks.links.flatMap((link): PullRequestLink[] => {
      const parsed = parseWorkThreadLinkKey(link.kind, link.key);
      return parsed?.kind === 'pull-request' ? [parsed] : [];
    });
    const unique = explicitPullRequestCandidates(config.github, [
      ...threadPullRequests,
      ...desktop.links,
      ...served.links,
      ...injected,
    ]);
    const accounts = pullRequestDiscoveryAccounts(config.github);
    const { discoveryFailures, discoveryTruncated, discoveryUnauthenticated, discoveryWarnings } =
      yield* discoverAccountPullRequests(input, context, accounts, unique, threadLinks.truncated || served.truncated);
    const selected = [...unique.values()].slice(0, GITHUB_PULL_REQUEST_DEFAULTS.maxLinks);
    const links = selected.map(({ link }) => link);
    const truncated = unique.size > links.length || discoveryTruncated;
    const waits = yield* servedInputsOrEmpty(
      'github.pull-requests',
      queryWorkThreadWaitCandidates({
        dbPath: input.dbPath,
        machineId: input.machine.id,
        kind: 'pull-request-review',
        linkKeys: links.map(workThreadPullRequestKey),
      }),
      { candidates: [], truncated: false },
    );
    yield* reportProgress(context, { completed: 0, phase: 'reading', total: links.length });
    const observations = yield* observeSelectedPullRequests(input, context, selected);
    yield* abortIfRequested(context.signal);
    yield* reportProgress(context, { completed: 0, phase: 'importing', total: observations.length });
    yield* importPullRequestObservations({ dbPath: input.dbPath, observations }).pipe(
      Effect.mapError((cause) => sourceFailure('github.pull-requests', cause)),
    );
    const waitResult =
      waits.candidates.length === 0
        ? { satisfied: 0, unchanged: 0, unproven: 0 }
        : yield* applyWorkThreadWaitObservations({
            dbPath: input.dbPath,
            machineId: input.machine.id,
            now: input.now().toISOString(),
            candidates: waits.candidates,
            pullRequests: observations,
          }).pipe(Effect.mapError((cause) => sourceFailure('github.pull-requests', cause)));
    const waitWarnings = pullRequestWaitWarnings({ truncated: waits.truncated, unproven: waitResult.unproven });
    const declarations = [
      ...new Map(
        [...desktop.declarations, ...served.declarations].map((declaration) => [
          JSON.stringify([declaration.pullRequestKey, declaration.sessionKey]),
          declaration,
        ]),
      ).values(),
    ];
    // Candidate selection and PR attachment share the seed writer transaction.
    const pullRequestSeeds = workThreadSeedsFromPullRequests(observations);
    const seeded = yield* seedWorkThreads({
      dbPath: input.dbPath,
      machineId: input.machine.id,
      now: input.now().toISOString(),
      seeds: pullRequestSeeds,
      observedPullRequestKeys: observations
        .filter((observation) => observation.outcome === 'observed')
        .map(workThreadPullRequestKey),
      declarations,
      declarationsTruncated: desktop.declarationsTruncated || served.truncated,
    }).pipe(Effect.mapError((cause) => sourceFailure('github.pull-requests', cause)));
    const attached =
      declarations.length === 0
        ? { truncated: false }
        : yield* attachDeclaredWorkThreadSessions({
            dbPath: input.dbPath,
            machineId: input.machine.id,
            now: input.now().toISOString(),
            declarations,
          }).pipe(Effect.mapError((cause) => sourceFailure('github.pull-requests', cause)));
    const branches = yield* reconcilePullRequestBranches(input, config);
    const identityWarnings = pullRequestIdentityWarnings(seeded.uncertain);
    const declarationWarnings = pullRequestDeclarationWarnings(
      attached.truncated || served.truncated || desktop.declarationsTruncated,
    );
    const observed = observations.filter(({ outcome }) => outcome === 'observed').length;
    const failed =
      discoveryFailures + observations.filter(({ outcome }) => outcome !== 'observed' && outcome !== 'disabled').length;
    const truncation = truncated
      ? `Observed ${String(links.length)} of ${String(unique.size)} candidate pull requests; additional search results may be omitted.`
      : null;
    const message = pullRequestRunMessage(
      truncation,
      discoveryWarnings,
      waitWarnings,
      declarationWarnings,
      identityWarnings,
    );
    yield* recordWorkFactRun({
      dbPath: input.dbPath,
      disabled: false,
      failed,
      machineId: input.machine.id,
      message,
      observed,
      ranAt: input.now(),
      outcomeCode: discoveryUnauthenticated ? 'unauthenticated' : null,
      sourceId: 'github.pull-requests',
    }).pipe(Effect.mapError((cause) => sourceFailure('github.pull-requests', cause)));
    return {
      inputCount: links.length,
      outputCount: observations.length,
      warnings: pullRequestRunWarnings({
        branches,
        declaration: declarationWarnings,
        desktop: desktop.warnings,
        discovery: discoveryWarnings,
        identity: identityWarnings,
        truncation,
        wait: waitWarnings,
      }),
    };
  });

const createPullRequestSource = (input: WorkFactSourceInput): ScheduledSource =>
  collectionSource({
    dbPath: input.dbPath,
    detect: input.detect,
    id: 'github.pull-requests',
    run: (context) => runPullRequestSource(input, context),
    servedProjection: 'when-moved',
  });

type JiraDiscovery = Effect.Success<ReturnType<typeof discoverJiraIssues>>;
type JiraSync = Effect.Success<ReturnType<typeof prepareJiraSync>>;
type JiraIssueBatchObservations = Effect.Success<ReturnType<typeof observeJiraIssues>>['observations'];

const recordJiraRunDisabled = (input: WorkFactSourceInput, message: string) =>
  recordWorkFactRun({
    dbPath: input.dbPath,
    disabled: true,
    failed: 0,
    machineId: input.machine.id,
    message,
    observed: 0,
    ranAt: input.now(),
    sourceId: 'jira.issues',
  }).pipe(Effect.mapError((cause) => sourceFailure('jira.issues', cause)));

const jiraDiscoveryWarnings = (discovery: JiraDiscovery): SourceWarning[] =>
  discovery.outcome === 'observed'
    ? []
    : [
        {
          code: `jira-discovery-${discovery.outcome}`,
          message: discovery.outcomeMessage ?? 'Jira issue discovery failed.',
        },
      ];

const gatherJiraCandidates = (input: WorkFactSourceInput, desktop: DesktopWorkFactInputs, discovery: JiraDiscovery) =>
  Effect.gen(function* () {
    const threadLinks = yield* servedInputsOrEmpty(
      'jira.issues',
      queryActiveWorkThreadLinks({
        dbPath: input.dbPath,
        machineId: input.machine.id,
        kind: 'jira-issue',
        jiraSite: 'default',
        limit: JIRA_ISSUE_CANDIDATE_LIMIT,
      }),
      { links: [], truncated: false },
    );
    const threadKeys = threadLinks.links.flatMap((link) => {
      const parsed = parseWorkThreadLinkKey(link.kind, link.key);
      // The current Jira observation authority is the CLI's default site only.
      return parsed?.kind === 'jira-issue' && parsed.site === 'default' ? [parsed.key] : [];
    });
    const branchKeys = yield* servedInputsOrEmpty(
      'jira.issues',
      pullRequestBranchJiraKeys(input.dbPath, input.machine.id),
      { keys: [], truncated: false },
    );
    const candidateKeys = [...new Set([...threadKeys, ...branchKeys.keys, ...desktop.jiraKeys, ...discovery.keys])];
    const candidates = candidateKeys.slice(0, MAX_WORK_FACT_QUERY_LIMIT);
    const truncated =
      candidateKeys.length > candidates.length || discovery.truncated || threadLinks.truncated || branchKeys.truncated;
    return { candidates, truncated };
  });

/** The operator's workflow names its handed-off statuses; the observation records the verdict. */
const markHandedOffJiraIssues = (config: AiUsageConfig, batchObservations: JiraIssueBatchObservations) => {
  const handedOff = new Set((config.jira?.handedOffStatuses ?? []).map((status) => status.trim().toLowerCase()));
  return batchObservations.map((observation) =>
    observation.status !== null && handedOff.has(observation.status.trim().toLowerCase())
      ? { ...observation, handedOff: true as const }
      : observation,
  );
};

/**
 * A persisted 404 completes this read. Other failures (including unreadable output)
 * move behind unattempted keys and remain durable for retry at normal cadence.
 */
const pendingJiraKeys = (
  syncPendingKeys: readonly string[],
  keys: readonly string[],
  observations: ReturnType<typeof markHandedOffJiraIssues>,
) => {
  const completed = new Set(
    observations
      .filter((observation) => observation.outcome === 'observed' || observation.outcome === 'not-found')
      .map((observation) => observation.key),
  );
  const attempted = new Set(keys);
  const pendingKeys = [
    ...syncPendingKeys.filter((key) => !attempted.has(key)),
    ...keys.filter((key) => !completed.has(key)),
  ];
  return { attempted, pendingKeys };
};

const jiraWaitWarnings = (wait: { truncated: boolean; unproven: number }): SourceWarning[] => [
  ...(wait.truncated
    ? [
        {
          code: 'work-thread-waits-truncated',
          message: 'Some identified waits exceeded the bounded transition read and remain waiting.',
        },
      ]
    : []),
  ...(wait.unproven > 0
    ? [
        {
          code: 'jira-wait-unproven',
          message: `Stored observations cannot prove a status change for ${String(wait.unproven)} identified waits; they remain waiting.`,
        },
      ]
    : []),
];

const jiraRunMessage = (
  notInstalled: boolean,
  truncation: string | null,
  pending: string | null,
  warnings: {
    discovery: readonly SourceWarning[];
    notices: JiraSync['notices'];
    sync: JiraSync['warnings'];
    detail: readonly SourceWarning[];
    wait: readonly SourceWarning[];
  },
): string | null =>
  notInstalled
    ? JIRA_NOT_INSTALLED_MESSAGE
    : [
        truncation,
        pending,
        ...warnings.discovery.map((warning) => warning.message),
        ...warnings.notices.map((notice) => notice.message),
        ...warnings.sync.map((warning) => warning.message),
        ...warnings.detail.map((warning) => warning.message),
        ...warnings.wait.map((warning) => warning.message),
      ]
        .filter(Boolean)
        .join(' ') || null;

const jiraPendingMessage = (pendingKeys: readonly string[]): string | null =>
  pendingKeys.length > 0
    ? `${pendingKeys.length} Jira ${pendingKeys.length === 1 ? 'ticket' : 'tickets'} awaiting details.`
    : null;

const jiraOutcomeCode = (discovery: JiraDiscovery, sync: JiraSync): 'unauthenticated' | null =>
  discovery.outcome === 'unauthenticated' ||
  sync.warnings.some((warning) => warning.code === 'jira-changes-unauthenticated')
    ? 'unauthenticated'
    : null;

const shouldContinueJiraSoon = (
  pendingKeys: readonly string[],
  attempted: ReadonlySet<string>,
  observed: number,
  discoveryWarnings: readonly SourceWarning[],
  sync: JiraSync,
  observations: ReturnType<typeof markHandedOffJiraIssues>,
): boolean =>
  pendingKeys.some((key) => !attempted.has(key)) &&
  observed > 0 &&
  discoveryWarnings.length === 0 &&
  sync.warnings.length === 0 &&
  observations.every((observation) => ['observed', 'invalid', 'not-found'].includes(observation.outcome));

const runJiraIssueSource = (
  input: WorkFactSourceInput,
  context: SourceRunContext,
): Effect.Effect<SourceCollectionResult, SourceRunError> =>
  Effect.gen(function* () {
    yield* reportProgress(context, { phase: 'discovering' });
    const availability = yield* input.detect;
    if (availability.availability !== 'detected') {
      if (availability.availability === 'not-detected') {
        yield* recordJiraRunDisabled(input, JIRA_NOT_INSTALLED_MESSAGE);
      }
      return { ...sourceUnavailableResult(), unavailable: availability.reason };
    }
    const config = yield* readMergedAiUsageConfigFrom(input.options.configCwd).pipe(
      Effect.provideService(LocalHistoryStorage, input.storage),
      Effect.catchDefect((cause: unknown) => Effect.fail(cause)),
      Effect.mapError((cause) => sourceFailure('jira.issues', cause)),
    );
    if (config.jira?.enabled === false) {
      const message = 'jira.enabled is false in the local config.';
      yield* recordJiraRunDisabled(input, message);
      return {
        inputCount: 0,
        outputCount: 0,
        unavailable: { code: 'policy-disabled', message },
        warnings: [],
      };
    }
    const desktop = yield* desktopWorkFactInputs({
      dbPath: input.dbPath,
      desktopWake: input.desktopWake,
      machineId: input.machine.id,
      now: input.now,
      producer: 'jira.issues',
    });
    yield* abortIfRequested(context.signal);
    const discovery = yield* discoverJiraIssues({
      ...(input.options.workFactProcessRunner === undefined ? {} : { run: input.options.workFactProcessRunner }),
      ...(context.signal === undefined ? {} : { signal: context.signal }),
    });
    yield* abortIfRequested(context.signal);
    if (discovery.outcome === 'unavailable') {
      yield* recordJiraRunDisabled(input, JIRA_NOT_INSTALLED_MESSAGE);
      return {
        inputCount: 0,
        outputCount: 0,
        unavailable: { code: 'input-missing', message: JIRA_NOT_INSTALLED_MESSAGE },
        warnings: desktop.warnings,
      };
    }
    return yield* observeJiraCandidates(input, context, config, desktop, discovery);
  });

/** The bounded detail read of a pass: the sync plan, the waits it may settle, and the issue reads. */
const readJiraIssueDetails = (
  input: WorkFactSourceInput,
  context: SourceRunContext,
  discovery: JiraDiscovery,
  candidates: readonly string[],
  truncated: boolean,
) =>
  Effect.gen(function* () {
    const sync = yield* prepareJiraSync({
      dbPath: input.dbPath,
      machineId: input.machine.id,
      candidates,
      now: input.now(),
      completeCandidates: discovery.outcome === 'observed' && !truncated,
      ...(input.options.workFactProcessRunner === undefined ? {} : { run: input.options.workFactProcessRunner }),
      ...(context.signal === undefined ? {} : { signal: context.signal }),
    }).pipe(Effect.mapError((cause) => sourceFailure('jira.issues', cause)));
    const keys = sync.keys;
    const waits = yield* servedInputsOrEmpty(
      'jira.issues',
      queryWorkThreadWaitCandidates({
        dbPath: input.dbPath,
        machineId: input.machine.id,
        kind: 'jira-update',
        linkKeys: keys.map((key) => `jira:default/${key}`),
      }),
      { candidates: [], truncated: false },
    );
    yield* reportProgress(context, { completed: 0, phase: 'reading', total: sync.state.pendingKeys.length });
    const batch = yield* observeJiraIssues({
      concurrency: 3,
      keys,
      machineId: input.machine.id,
      now: input.now,
      ...(input.options.workFactProcessRunner === undefined ? {} : { run: input.options.workFactProcessRunner }),
      ...(context.signal === undefined ? {} : { signal: context.signal }),
    });
    yield* abortIfRequested(context.signal);
    yield* reportProgress(context, { completed: 0, phase: 'importing', total: batch.observations.length });
    return { batch, keys, sync, waits };
  });

const observeJiraCandidates = (
  input: WorkFactSourceInput,
  context: SourceRunContext,
  config: AiUsageConfig,
  desktop: DesktopWorkFactInputs,
  discovery: JiraDiscovery,
): Effect.Effect<SourceCollectionResult, SourceRunError> =>
  Effect.gen(function* () {
    const discoveryWarnings = jiraDiscoveryWarnings(discovery);
    const { candidates, truncated } = yield* gatherJiraCandidates(input, desktop, discovery);
    const { batch, keys, sync, waits } = yield* readJiraIssueDetails(input, context, discovery, candidates, truncated);
    const observations = markHandedOffJiraIssues(config, batch.observations);
    yield* importJiraIssueObservations({ dbPath: input.dbPath, observations }).pipe(
      Effect.mapError((cause) => sourceFailure('jira.issues', cause)),
    );
    const { attempted, pendingKeys } = pendingJiraKeys(sync.state.pendingKeys, keys, observations);

    const waitResult =
      waits.candidates.length === 0
        ? { satisfied: 0, unchanged: 0, unproven: 0 }
        : yield* applyWorkThreadWaitObservations({
            dbPath: input.dbPath,
            machineId: input.machine.id,
            now: input.now().toISOString(),
            candidates: waits.candidates,
            jiraIssues: batch.observations,
          }).pipe(Effect.mapError((cause) => sourceFailure('jira.issues', cause)));
    yield* recordJiraSyncState({
      dbPath: input.dbPath,
      machineId: input.machine.id,
      state: { ...sync.state, pendingKeys },
    }).pipe(Effect.mapError((cause) => sourceFailure('jira.issues', cause)));
    const waitWarnings = jiraWaitWarnings({ truncated: waits.truncated, unproven: waitResult.unproven });
    // Assignment alone is not a commitment (ADR 0079): assigned issues enter the Work intake,
    // where the operator follows, attaches or dismisses them. A failed search proves nothing.
    if (discovery.outcome === 'observed') {
      yield* recordJiraIntake({
        complete: !discovery.truncated,
        dbPath: input.dbPath,
        keys: discovery.keys,
        machineId: input.machine.id,
        now: input.now().toISOString(),
      }).pipe(Effect.mapError((cause) => sourceFailure('jira.issues', cause)));
    }
    const observed = batch.observations.filter(({ outcome }) => outcome === 'observed').length;
    const detailFailures = batch.observations.filter(
      ({ outcome }) => outcome !== 'observed' && outcome !== 'disabled' && outcome !== 'not-found',
    ).length;
    const detailWarnings =
      detailFailures > 0
        ? [{ code: 'jira-details-incomplete', message: `Jira detail reads failed: ${detailFailures}.` }]
        : [];
    const failed = discoveryWarnings.length + sync.warnings.length + detailFailures;
    const notInstalled =
      batch.observations.length > 0 && batch.observations.every(({ outcome }) => outcome === 'disabled');
    const truncation = truncated ? 'Jira candidate discovery is incomplete; additional issues may be omitted.' : null;
    const pending = jiraPendingMessage(pendingKeys);
    yield* recordWorkFactRun({
      dbPath: input.dbPath,
      disabled: notInstalled,
      failed,
      machineId: input.machine.id,
      message: jiraRunMessage(notInstalled, truncation, pending, {
        discovery: discoveryWarnings,
        notices: sync.notices,
        sync: sync.warnings,
        detail: detailWarnings,
        wait: waitWarnings,
      }),
      observed,
      ranAt: input.now(),
      outcomeCode: jiraOutcomeCode(discovery, sync),
      sourceId: 'jira.issues',
    }).pipe(Effect.mapError((cause) => sourceFailure('jira.issues', cause)));
    return {
      inputCount: keys.length,
      outputCount: batch.observations.length,
      ...(shouldContinueJiraSoon(pendingKeys, attempted, observed, discoveryWarnings, sync, observations)
        ? { continueSoon: true }
        : {}),
      ...(notInstalled ? { unavailable: { code: 'input-missing', message: JIRA_NOT_INSTALLED_MESSAGE } } : {}),
      warnings: [
        ...discoveryWarnings,
        ...sync.notices,
        ...sync.warnings,
        ...detailWarnings,
        ...desktop.warnings,
        ...waitWarnings,
        ...(pending === null ? [] : [{ code: 'jira-sync-pending', message: pending }]),
        ...(truncation === null ? [] : [{ code: 'jira-issues-truncated', message: truncation }]),
      ],
    };
  });

/**
 * The Jira issue producer (ADR 0054): personal assigned-issue discovery joins explicit Desktop
 * branch keys before bounded issue reads through the operator's own CLI session. The run records itself
 * `disabled` when `jira.enabled` is false, and also when every read found no `acli` (the binary
 * left between detection and the run), so the Work view can name the reason.
 */
const createJiraIssueSource = (input: WorkFactSourceInput): ScheduledSource =>
  collectionSource({
    dbPath: input.dbPath,
    detect: input.detect,
    id: 'jira.issues',
    run: (context) => runJiraIssueSource(input, context),
    servedProjection: 'when-moved',
  });

const harnessAdapter = (
  sourceId: 'claude.sessions' | 'codex.sessions' | 'opencode.sessions',
): Effect.Effect<HarnessAdapter, SourceRunError> => {
  const harness = sourceId.split('.')[0] as 'claude' | 'codex' | 'opencode';
  const adapter = selectedHarnessAdapters({ harness, includeCursor: true })[0];
  return adapter ? Effect.succeed(adapter) : Effect.fail(sourceFailure(sourceId, new Error('Missing harness adapter')));
};

/** A fact producer whose successful runs record the Desktop targets they read as consumed. */
const consumingDesktopTargets = (
  desktopWake: DesktopWakeLedger,
  producer: DesktopWakeTarget,
  source: ScheduledSource,
): ScheduledSource => ({
  ...source,
  run: (context) => desktopWake.consuming(producer, source.run(context)),
});

export const createScheduledSourceRegistry = (
  options: SourceAdapterOptions = {},
): Effect.Effect<ReadonlyMap<CollectionSourceId, ScheduledSource>, LocalHistoryError, LocalHistoryStorageService> =>
  Effect.gen(function* () {
    const storage = yield* LocalHistoryStorage;
    const machine = options.machine ?? (yield* ensureMachineConfig);
    const dbPath = options.dbPath ?? usageStorePath(storage.home);
    const candidates = resolvePathCandidates(storage);
    const detections = {
      claude: detectPathCandidates(storage, [...candidates.claude.projectsDir, ...candidates.claude.historyFile]),
      claudeDesktop: detectPathCandidates(storage, candidates.claude.desktopSessionsDir),
      codex: detectPathCandidates(storage, [...candidates.codex.sessionsDir, ...candidates.codex.sessionIndexFile]),
      cursor: detectConfiguredCursorInputs(storage, options.configCwd),
      opencode: detectPathCandidates(storage, [...candidates.opencode.liveDb, ...candidates.opencode.stableDb]),
      rtk: detectPathCandidates(storage, candidates.rtk.historyDb),
    };
    const quotaDetection = Effect.gen(function* () {
      const rollout = yield* detections.codex;
      const liveAvailable = options.codexLiveAvailable?.() ?? Bun.which('codex') !== null;
      return liveAvailable || rollout.availability === 'detected' ? detected() : notDetected();
    });
    // The binary AND a local Claude home. Presence of the executable alone is not enough: opening a
    // session against a profile that has never run Claude spawns a process that waits on an onboarding
    // prompt, so a bare `which` would have every isolated environment stall for the whole timeout.
    // Whether that session then carries plan limits still cannot be known until it is open, and the
    // source already handles that by recording a window-less observation.
    const claudeQuotaDetection = Effect.gen(function* () {
      const history = yield* detections.claude;
      const liveAvailable = options.claudeLiveAvailable?.() ?? Bun.which('claude') !== null;
      return liveAvailable && history.availability === 'detected' ? detected() : notDetected();
    });
    // Same rule as Claude: the CLI on PATH and a local OpenCode store. Whether the CLI is recent enough
    // to serve the route, and whether it is signed in to the Console, are outcomes the read records.
    const opencodeQuotaDetection = Effect.gen(function* () {
      const history = yield* detections.opencode;
      const liveAvailable = options.opencodeLiveAvailable?.() ?? Bun.which('opencode') !== null;
      return liveAvailable && history.availability === 'detected' ? detected() : notDetected();
    });
    const quotaHelperSources = createQuotaHelperSources(options);
    // At least one harness CLI on the PATH. Only metadata commands run, so no local history is
    // required: an installed but never-used CLI is still a fact worth recording.
    const executorDetection = Effect.sync(() => {
      const which = options.executorObservation?.which ?? ((command: string) => Bun.which(command));
      return which('claude') !== null || which('codex') !== null ? detected() : notDetected();
    });
    const checkoutStatusDetection = Effect.sync(() =>
      (options.gitAvailable?.() ?? Bun.which('git') !== null)
        ? detected()
        : notDetected('git was not found on PATH, so checkouts cannot be observed.'),
    );
    // The executable is the input; credentials are not. Signing in is an outcome the run records
    // (`unauthenticated`), never a reason to call the source undetected. A malformed `github`
    // section is a misconfiguration, as a malformed Cursor section is.
    const pullRequestDetection = Effect.gen(function* () {
      if (!(options.ghAvailable?.() ?? Bun.which('gh') !== null)) {
        return notDetected('The GitHub CLI (gh) was not found on PATH, so pull requests cannot be observed.');
      }
      // A config file that fails validation throws inside the reader, so only an exit sees it.
      const config = yield* Effect.exit(
        readMergedAiUsageConfigFrom(options.configCwd).pipe(Effect.provideService(LocalHistoryStorage, storage)),
      );
      return Exit.isFailure(config) ? misconfigured() : detected();
    });
    // Same rule for Jira (ADR 0054): the Atlassian CLI is the input, its sign-in is an outcome.
    const jiraIssueDetection = Effect.gen(function* () {
      if (!(options.acliAvailable?.() ?? Bun.which('acli') !== null)) {
        return notDetected('The Atlassian CLI (acli) was not found on PATH, so Jira issues cannot be observed.');
      }
      const config = yield* Effect.exit(
        readMergedAiUsageConfigFrom(options.configCwd).pipe(Effect.provideService(LocalHistoryStorage, storage)),
      );
      return Exit.isFailure(config) ? misconfigured() : detected();
    });
    const desktopWake = createDesktopWakeLedger();
    const sources: ScheduledSource[] = [
      createSessionSource({
        adapter: () => harnessAdapter('claude.sessions'),
        dbPath,
        detect: detections.claude,
        id: 'claude.sessions',
        label: 'Claude sessions',
        machine,
        now: options.now ?? (() => new Date()),
        storage,
      }),
      createSessionSource({
        adapter: () => harnessAdapter('codex.sessions'),
        dbPath,
        detect: detections.codex,
        id: 'codex.sessions',
        label: 'Codex sessions',
        machine,
        now: options.now ?? (() => new Date()),
        storage,
      }),
      createSessionSource({
        adapter: () => harnessAdapter('opencode.sessions'),
        dbPath,
        detect: detections.opencode,
        id: 'opencode.sessions',
        label: 'OpenCode sessions',
        machine,
        now: options.now ?? (() => new Date()),
        storage,
      }),
      createSessionSource({
        adapter: () =>
          cursorOptions(storage, options.configCwd).pipe(
            Effect.flatMap((cursorCsv) => {
              const adapter = selectedHarnessAdapters({
                harness: 'cursor',
                includeCursor: true,
                ...(cursorCsv === undefined ? {} : { cursorCsv }),
              })[0];
              return adapter
                ? Effect.succeed(adapter)
                : Effect.fail(sourceFailure('cursor.sessions', new Error('Missing Cursor adapter')));
            }),
          ),
        dbPath,
        detect: detections.cursor,
        id: 'cursor.sessions',
        label: 'Cursor sessions',
        machine,
        now: options.now ?? (() => new Date()),
        storage,
      }),
      createProviderQuotaSource({
        dbPath,
        detect: quotaDetection,
        id: 'codex.usage-limits',
        machine,
        options,
        storage,
      }),
      createProviderQuotaSource({
        dbPath,
        detect: claudeQuotaDetection,
        id: 'claude.usage-limits',
        machine,
        options,
        quotaOptions: {
          // No Claude quota history exists locally, so there is nothing to backfill.
          backfillSource: null,
          identity: CLAUDE_QUOTA_SOURCE_IDENTITY,
          // The CLI version, or its typed startup refusal, lands on the read's `quota.refresh` hop.
          liveSource: quotaHelperSources.claude,
        },
        storage,
      }),
      createProviderQuotaSource({
        dbPath,
        detect: opencodeQuotaDetection,
        id: 'opencode.usage-limits',
        machine,
        options,
        quotaOptions: {
          backfillSource: null,
          identity: OPENCODE_QUOTA_SOURCE_IDENTITY,
          liveSource: quotaHelperSources.opencode,
        },
        storage,
      }),
      createRtkSource({
        dbPath,
        detect: detections.rtk,
        machine,
        storage,
      }),
      // Before the fact producers it feeds; the registry map keeps this order for the startup runs.
      createClaudeDesktopSessionSource({
        dbPath,
        desktopWake,
        detect: detections.claudeDesktop,
        machine,
        now: options.now ?? (() => new Date()),
        storage,
      }),
      createExecutorCapabilitiesSource({
        dbPath,
        detect: executorDetection,
        machine,
        now: options.now ?? (() => new Date()),
        observation: options.executorObservation,
      }),
      consumingDesktopTargets(
        desktopWake,
        'checkouts.status',
        createCheckoutStatusSource({
          dbPath,
          desktopWake,
          detect: checkoutStatusDetection,
          machine,
          now: options.now ?? (() => new Date()),
          options,
        }),
      ),
      consumingDesktopTargets(
        desktopWake,
        'github.pull-requests',
        createPullRequestSource({
          dbPath,
          desktopWake,
          detect: pullRequestDetection,
          machine,
          now: options.now ?? (() => new Date()),
          options,
          storage,
        }),
      ),
      consumingDesktopTargets(
        desktopWake,
        'jira.issues',
        createJiraIssueSource({
          dbPath,
          desktopWake,
          detect: jiraIssueDetection,
          machine,
          now: options.now ?? (() => new Date()),
          options,
          storage,
        }),
      ),
    ];
    const registry = new Map(sources.map((source) => [source.id, source] as const));
    if (
      registry.size !== collectionSourceDefinitions.length ||
      collectionSourceDefinitions.some(({ id }) => !registry.has(id))
    ) {
      return yield* Effect.die(new Error('The scheduled source registry does not match the source catalogue.'));
    }
    return registry;
  });

export const noSourceProgress: SourceRunContext['reportProgress'] = () => Effect.void;
