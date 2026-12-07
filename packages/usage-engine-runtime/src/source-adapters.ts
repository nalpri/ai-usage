// biome-ignore-all lint/style/noExcessiveLinesPerFile: legacy, plan 127
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import {
  type HarnessAdapter,
  type IncrementalHarnessCollector,
  selectedHarnessAdapters,
} from '@ai-usage/local-collectors/collectors';
import { withPerfSpan } from '@ai-usage/local-collectors/perf';
import { type CollectorRow, stripProjectPath } from '@ai-usage/local-collectors/rtk-enrichment';
import { LocalHistoryError } from '@ai-usage/local-machine/errors';
import {
  LocalHistoryStorage,
  type LocalHistoryStorage as LocalHistoryStorageService,
} from '@ai-usage/local-machine/local-history';
import { ensureMachineConfig, readMergedAiUsageConfigFrom } from '@ai-usage/local-machine/machine-config';
import { firstExisting, resolvePathCandidates } from '@ai-usage/local-machine/platform-paths';
import type { CodexWorkObservation } from '@ai-usage/report-core/codex-work-observation';
import type { SessionLaunchEvidence } from '@ai-usage/report-core/session-lineage';
import {
  MAX_SKILL_OBSERVATION_BATCH,
  parseSkillObservation,
  SKILL_OBSERVATION_EXPOSURE_RETENTION_MS,
  type SkillObservation,
  type SkillObservationCollectionCompleteness,
} from '@ai-usage/report-core/skill-observation';
import type { UsageMachine } from '@ai-usage/report-core/snapshot';
import type { CollectionSourceId, SourceDetectionResult } from '@ai-usage/report-core/source-control';
import { collectionSourceDefinitions } from '@ai-usage/report-core/source-control';
import type { HeldSourceTurns, UsageRowWithOptionalSource } from '@ai-usage/report-core/types';
import {
  importCodexWorkObservations,
  importLocalRows,
  importSkillObservations,
  type LocalRowsWatermark,
  MAX_CODEX_WORK_BATCH,
  queryLocalRowsWatermark,
  retireLocalRows,
  supersedeHeldSourceTurnRows,
  supersedeReproducedLocalRows,
  USAGE_ROW_FRESHNESS_HEARTBEAT_MS,
  usageStorePath,
} from '@ai-usage/usage-store/writer';
import { Effect, Exit } from 'effect';
import { createClaudeDesktopSessionSource } from './claude-desktop-session-source';
import {
  abortIfRequested,
  collectionSource,
  detected,
  misconfigured,
  notDetected,
  reportProgress,
  type ScheduledSource,
  type SourceAdapterOptions,
  type SourceRunContext,
  SourceRunError,
  sourceFailure,
  sourceUnavailableResult,
} from './collection-source';
import { createDesktopWakeLedger, type DesktopWakeLedger, type DesktopWakeTarget } from './desktop-work-fact-wake';
import { createExecutorCapabilitiesSource } from './executor-capabilities-source';
import { listManagedCursorUsageExportPaths } from './input-file';
import { createJiraIssueSource } from './jira-issue-source';
import { CLAUDE_QUOTA_SOURCE_IDENTITY, OPENCODE_QUOTA_SOURCE_IDENTITY } from './provider-quota-refresh';
import { createPullRequestSource } from './pull-request-source';
import { createRtkSource } from './rtk-source';
import { importCollectedSessionLaunchEvidence } from './session-launch-evidence-import';
import { type SanitizableSourceWarning, sanitizeSourceWarnings } from './source-warnings';
import { createProviderQuotaSource, createQuotaHelperSources } from './usage-limits-sources';
import { createCheckoutStatusSource } from './work-fact-sources';

export {
  type ScheduledSource,
  type SourceAdapterOptions,
  type SourceRunContext,
  SourceRunError,
  type WorkFactInputs,
} from './collection-source';
export { pullRequestRunWarnings } from './pull-request-source';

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
