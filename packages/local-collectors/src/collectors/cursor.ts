import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  type LocalHistoryError,
  type LocalHistoryWarning,
  localHistoryWarningFromError,
} from '@ai-usage/local-machine/errors';
import {
  LocalHistoryStorage,
  type LocalHistoryStorage as LocalHistoryStorageService,
} from '@ai-usage/local-machine/local-history';
import { firstExisting, resolvePathCandidates } from '@ai-usage/local-machine/platform-paths';
import { base, isJsonObject, safeJSON, usablePrompt } from '@ai-usage/local-machine/text';
import { toSerializedMergeRow } from '@ai-usage/report-core/merge-bundle';
import type { HeldSourceTurns, TitleSource } from '@ai-usage/report-core/types';
import { actualCost } from '@ai-usage/report-core/usage-row';
import { Effect } from 'effect';
import { type CollectedSession, sessionToUsageRow } from '../collected-session';
import {
  type CollectedDatabaseReading,
  type CollectionCachePersistence,
  collectionCacheWarning,
  databaseFingerprint,
  openCollectionCache,
  reviveCollectedDatabaseReading,
} from '../collector-cache';
import {
  addNonNegativeSafeIntegers,
  metricValidationWarning,
  parseOptionalNonNegativeFiniteNumber,
  parseOptionalNonNegativeSafeInteger,
} from '../metric-validation';
import { withPerfSpan } from '../perf';
import type { CollectorRow } from '../rtk-enrichment';
import {
  type CursorCsvFileTurns,
  type CursorCsvOptions,
  type CursorCsvTurn,
  collectCursorCsvTurnsResult,
  cursorCsvMissingInputWarning,
  declareCursorSourceTurns,
  dedupeCursorCsvTurns,
} from './cursor-csv';
import { type CursorReconcileOptions, reconcileCursorSessions } from './cursor-reconcile';

interface KeyValueRow {
  key: string;
  value: string;
}
const cursorTitleSource = (aiTitle: string | null | undefined, firstPrompt: string | null | undefined): TitleSource => {
  if (aiTitle) {
    return 'ai';
  }
  if (firstPrompt) {
    return 'first-prompt';
  }
  return 'id';
};

const COMPOSER_SQL = "SELECT key, value FROM cursorDiskKV WHERE key LIKE 'composerData:%'";
const TOKEN_SQL = "SELECT key, value FROM cursorDiskKV WHERE key LIKE 'bubbleId:%' AND value LIKE '%\"inputTokens\"%'";
const USER_BUBBLE_SQL = "SELECT key, value FROM cursorDiskKV WHERE key LIKE 'bubbleId:%' AND value LIKE '%\"type\":1%'";
/** Per-workspace composer list: `{ allComposers: [{ composerId, ... }] }` in the workspace `state.vscdb`. */
const WORKSPACE_COMPOSERS_SQL = "SELECT value FROM ItemTable WHERE key = 'composer.composerData'";
const WORKSPACE_JSON_MAX_BYTES = 64 * 1024;
/** Workspaces are dozens on a developer machine; the bound guards a corrupt listing, not volume. */
const MAX_CURSOR_WORKSPACES = 512;

// Bumped to 8: rows now carry the billed model(s) from `usageData`, Cursor's metered cost as the
// quota perspective, the workspace folder as project, and token-less composers keep their model.
// Rows include calculated costs; invalidate them when newly priced models land.
// Bumped to 9: the shared cache entry now carries the (always empty for Cursor) retirement list
// and an entry without it is rejected on read; the bump makes that one-time re-parse explicit.
// Bumped to 10: GPT-6.2 Sol now has a price, and an entry written by version 9 holds its rows unpriced.
// Bumped to 11 for the one collection cache entry contract (plan 146 packet F): an entry is
// `{ fingerprint, reading }` and the reading holds the read's warnings, so a hit reports what the read
// reported (older entries hold none); the fingerprint is read through the history storage. This branch
// first took 10 for that layout, and main took 10 for the GPT-6.2 Sol re-cost; 11 retires the version 10
// entries this branch wrote, which hold the new layout with that model's rows unpriced (an entry main
// wrote at 10 has the older layout and never revives as a hit).
// Reprice cached rows for the December 13 catalog update.
const CURSOR_DB_CACHE_VERSION = 12;
const CURSOR_DB_CACHE_FILE = 'cursor-db-cache.json';

export type CursorCsvIngestionOptions = Partial<CursorCsvOptions> & {
  clusterGapMs?: number;
  maxSessionSpanMs?: number;
  reconcileWindowMs?: number;
};

export interface CursorCollectionResult {
  /**
   * Composers observed in this pass that are deliberately not Cursor usage rows. Cursor imports
   * no other tool's sessions and counts nothing under another harness, so the list is always
   * empty; it exists so the store retires rows on an explicit declaration, never on absence.
   */
  retiredSourceSessionIds: string[];
  rows: CollectorRow[];
  /** Which emitted row holds each export turn read this pass (ADR 0100); absent when nothing was reconciled. */
  sourceTurns?: HeldSourceTurns<CollectorRow>;
  /** Export rows an earlier pass may have stored, rebuilt from this pass's files (ADR 0098). */
  supersededSessionlessRows?: readonly { readonly row: CollectorRow; readonly supersededBy: CollectorRow }[];
  warnings: LocalHistoryWarning[];
}

interface CursorDbRowsResult {
  /** What the pass's collection cache did: a pass-level fact, kept outside the cached reading. */
  cachePersistence: CollectionCachePersistence;
  rejectedMetricRecords: number;
  rows: CollectorRow[];
  warnings: LocalHistoryWarning[];
}

/**
 * Cursor's own request accounting for a composer: `usageData` maps each billed model to its
 * request count and metered cost in cents. It is the only record of which model actually served
 * the requests; `modelConfig` is merely the model selected in the picker when the composer was
 * last saved. Tokens are not split per model, so no segments are fabricated from it.
 */
interface ComposerUsage {
  costCents: number;
  dominantModel: string;
  models: string[];
}

interface ComposerRecord {
  add: number;
  created: number;
  del: number;
  name: string;
  selectedModel: string | null;
  usage: ComposerUsage | null;
}

type ComposerUsageParse = { ok: true; usage: ComposerUsage | null } | { ok: false };

const parseComposerUsage = (value: unknown): ComposerUsageParse => {
  if (value === undefined || value === null) {
    return { ok: true, usage: null };
  }
  if (!isJsonObject(value)) {
    return { ok: false };
  }
  const entries: { cents: number; model: string; requests: number }[] = [];
  for (const [model, record] of Object.entries(value)) {
    if (!(model.length > 0 && isJsonObject(record))) {
      return { ok: false };
    }
    const requests = parseOptionalNonNegativeSafeInteger(record.amount);
    const cents = parseOptionalNonNegativeFiniteNumber(record.costInCents);
    if (!(requests.ok && cents.ok)) {
      return { ok: false };
    }
    entries.push({ cents: cents.value, model, requests: requests.value });
  }
  const first = entries[0];
  if (!first) {
    return { ok: true, usage: null };
  }
  // Stable sort: equal request counts keep Cursor's own key order.
  const ranked = [...entries].sort((left, right) => right.requests - left.requests);
  return {
    ok: true,
    usage: {
      costCents: entries.reduce((total, entry) => total + entry.cents, 0),
      dominantModel: (ranked[0] ?? first).model,
      models: ranked.map((entry) => entry.model),
    },
  };
};

const composerModelFields = (composer: ComposerRecord | undefined): Pick<CollectedSession, 'model' | 'models'> => {
  const model = composer?.usage?.dominantModel ?? composer?.selectedModel ?? 'cursor';
  const models = composer?.usage && composer.usage.models.length > 1 ? composer.usage.models : undefined;
  return { model, ...(models ? { models } : {}) };
};

// Cursor meters every request at API prices against the plan's included amount, then on demand.
// Without the export's `Kind` column the two cannot be told apart, so the metered value is
// reported as the quota perspective; a reconciled export replaces it with the Kind-aware split.
const composerCostFields = (composer: ComposerRecord | undefined): Pick<CollectedSession, 'costQuota'> =>
  composer?.usage ? { costQuota: composer.usage.costCents / 100 } : {};

const composerProjectFields = (
  folder: string | undefined,
): Pick<CollectedSession, 'project'> & { projectPath?: string } =>
  folder ? { project: base(folder), projectPath: folder } : { project: '' };

const hasCursorCsvInput = (cursorCsv: CursorCsvIngestionOptions | undefined) =>
  Boolean(cursorCsv?.usageExportPaths?.length || cursorCsv?.usageExportDir);

const cursorCsvTurnsOptions = (cursorCsv: CursorCsvIngestionOptions): CursorCsvOptions => ({
  usageExportPaths: cursorCsv.usageExportPaths ?? [],
  ...(cursorCsv.usageExportDir ? { usageExportDir: cursorCsv.usageExportDir } : {}),
  ...(cursorCsv.user ? { user: cursorCsv.user } : {}),
});

const cursorCsvReconcileOptions = (cursorCsv: CursorCsvIngestionOptions): CursorReconcileOptions => ({
  clusterGapMs: cursorCsv.clusterGapMs ?? 5 * 60_000,
  maxSessionSpanMs: cursorCsv.maxSessionSpanMs ?? 60 * 60_000,
  reconcileWindowMs: cursorCsv.reconcileWindowMs ?? 3 * 60_000,
});

const cursorSessionsToRows = (sessions: CollectedSession[]) => sessions.map(sessionToUsageRow);

const workspaceFolderPath = (workspaceJson: string): string | null => {
  const folder = safeJSON(workspaceJson)?.folder;
  if (typeof folder !== 'string') {
    // Multi-root (`workspace`) and remote workspaces name no local folder: no project, by design.
    return null;
  }
  try {
    const url = new URL(folder);
    return url.protocol === 'file:' ? fileURLToPath(url) : null;
  } catch {
    return null;
  }
};

const sqliteText = (value: unknown): string | null => {
  if (typeof value === 'string') {
    return value;
  }
  return value instanceof Uint8Array ? new TextDecoder().decode(value) : null;
};

const workspaceComposerIds = (value: unknown): string[] => {
  const text = sqliteText(value);
  const composers = text === null ? null : safeJSON(text)?.allComposers;
  if (!Array.isArray(composers)) {
    return [];
  }
  return composers.flatMap((composer) =>
    isJsonObject(composer) && typeof composer.composerId === 'string' && composer.composerId.length > 0
      ? [composer.composerId]
      : [],
  );
};

const matchFailure =
  <A, E, R>() =>
  (effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.match({
        onFailure: (error) => ({ _tag: 'failure' as const, error }),
        onSuccess: (value) => ({ _tag: 'success' as const, value }),
      }),
    );

/**
 * Composer → workspace folder, from `workspaceStorage/<hash>/{workspace.json,state.vscdb}`.
 * Read-only and bounded; a workspace that cannot be read costs its own attribution and a warning,
 * never the collection. `readFailed` says whether any read failed: the attribution is then a
 * product of the failure, not of the databases, and must not be cached against the state database.
 */
const readCursorWorkspaceProjects = (storage: LocalHistoryStorageService, workspaceStorageDir: string | null) =>
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: legacy, plan 127
  Effect.gen(function* () {
    const projects = new Map<string, string>();
    const warnings: LocalHistoryWarning[] = [];
    let readFailed = false;
    if (!workspaceStorageDir) {
      return { projects, readFailed, warnings };
    }
    const listed = yield* storage.readDir(workspaceStorageDir).pipe(matchFailure());
    if (listed._tag === 'failure') {
      warnings.push(
        localHistoryWarningFromError(listed.error, {
          harness: 'cursor',
          message: 'Failed to list Cursor workspace storage; sessions carry no project',
        }),
      );
      return { projects, readFailed: true, warnings };
    }
    const directories = listed.value
      .filter((entry) => entry.isDirectory)
      .sort((left, right) => left.name.localeCompare(right.name));
    if (directories.length > MAX_CURSOR_WORKSPACES) {
      warnings.push({
        harness: 'cursor',
        operation: 'cursor.workspaceStorage',
        path: workspaceStorageDir,
        message: `Cursor workspace storage lists ${directories.length} workspaces; project attribution read the first ${MAX_CURSOR_WORKSPACES}.`,
      });
    }
    for (const entry of directories.slice(0, MAX_CURSOR_WORKSPACES)) {
      const workspaceDir = path.join(workspaceStorageDir, entry.name);
      const descriptionPath = path.join(workspaceDir, 'workspace.json');
      const dbPath = path.join(workspaceDir, 'state.vscdb');
      const exists = (filePath: string) => storage.exists(filePath).pipe(Effect.catch(() => Effect.succeed(false)));
      // An empty-window workspace has no description; it opened no folder, so it maps nothing.
      if (!((yield* exists(descriptionPath)) && (yield* exists(dbPath)))) {
        continue;
      }
      const description = yield* storage.readText(descriptionPath, WORKSPACE_JSON_MAX_BYTES).pipe(matchFailure());
      if (description._tag === 'failure') {
        readFailed = true;
        warnings.push(
          localHistoryWarningFromError(description.error, {
            harness: 'cursor',
            message: 'Failed to read a Cursor workspace description; its sessions carry no project',
          }),
        );
        continue;
      }
      const folder = workspaceFolderPath(description.value);
      if (!folder) {
        continue;
      }
      const composers = yield* Effect.acquireUseRelease(
        storage.openDatabase(dbPath),
        (db) => db.all<{ value: unknown }>(WORKSPACE_COMPOSERS_SQL),
        (db) => db.close,
      ).pipe(matchFailure());
      if (composers._tag === 'failure') {
        readFailed = true;
        warnings.push(
          localHistoryWarningFromError(composers.error, {
            harness: 'cursor',
            message: 'Failed to read a Cursor workspace database; its sessions carry no project',
          }),
        );
        continue;
      }
      for (const row of composers.value) {
        for (const composerId of workspaceComposerIds(row.value)) {
          if (!projects.has(composerId)) {
            projects.set(composerId, folder);
          }
        }
      }
    }
    return { projects, readFailed, warnings };
  });

const collectCursorSessionsFromDb = (
  storage: LocalHistoryStorageService,
  dbPath: string,
  workspaceStorageDir: string | null,
) =>
  Effect.gen(function* () {
    const comp = new Map<string, ComposerRecord>();
    const agg = new Map<string, { in: number; out: number; cr: number; cw: number; calls: number }>();
    const naming = new Map<string, { turns: number; first: string | null }>();
    let rejectedMetricRecords = 0;

    yield* Effect.acquireUseRelease(
      withPerfSpan('aiUsage.collect.cursor.db.open', storage.openDatabase(dbPath)),
      (db) =>
        Effect.gen(function* () {
          const composerRows = yield* withPerfSpan(
            'aiUsage.collect.cursor.db.query.composers',
            db.all<KeyValueRow>(COMPOSER_SQL),
            (rows) => ({ rows: rows.length }),
          );
          yield* withPerfSpan(
            'aiUsage.collect.cursor.parse.composers',
            // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: legacy, plan 127
            Effect.sync(() => {
              for (const row of composerRows) {
                const id = row.key.slice('composerData:'.length);
                const data = safeJSON(row.value);
                if (!data) {
                  continue;
                }
                const created = parseOptionalNonNegativeSafeInteger(data.createdAt);
                const added = parseOptionalNonNegativeSafeInteger(data.totalLinesAdded);
                const removed = parseOptionalNonNegativeSafeInteger(data.totalLinesRemoved);
                if (!(created.ok && added.ok && removed.ok)) {
                  rejectedMetricRecords++;
                  continue;
                }
                const usage = parseComposerUsage(data.usageData);
                if (!usage.ok) {
                  // The composer stays, attributed to its selected model; only the accounting is lost.
                  rejectedMetricRecords++;
                }
                const modelConfig = isJsonObject(data.modelConfig) ? data.modelConfig : null;
                comp.set(id, {
                  name: typeof data.name === 'string' ? data.name : '',
                  selectedModel:
                    (typeof modelConfig?.modelName === 'string' ? modelConfig.modelName : null) ??
                    (typeof modelConfig?.model === 'string' ? modelConfig.model : null),
                  usage: usage.ok ? usage.usage : null,
                  created: created.value,
                  add: added.value,
                  del: removed.value,
                });
              }
            }),
            () => ({ rows: composerRows.length, composers: comp.size }),
          );

          const tokenRows = yield* withPerfSpan(
            'aiUsage.collect.cursor.db.query.tokens',
            db.all<KeyValueRow>(TOKEN_SQL),
            (rows) => ({ rows: rows.length }),
          );
          yield* withPerfSpan(
            'aiUsage.collect.cursor.parse.tokens',
            // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: legacy, plan 127
            Effect.sync(() => {
              for (const row of tokenRows) {
                const parts = String(row.key).split(':');
                const composerId = parts[1];
                const data = safeJSON(row.value);
                const tokenCount = isJsonObject(data?.tokenCount) ? data.tokenCount : null;
                if (!(tokenCount && composerId)) {
                  continue;
                }
                const input = parseOptionalNonNegativeSafeInteger(tokenCount.inputTokens);
                const output = parseOptionalNonNegativeSafeInteger(tokenCount.outputTokens);
                const cacheRead = parseOptionalNonNegativeSafeInteger(tokenCount.cacheReadTokens);
                const cacheWrite = parseOptionalNonNegativeSafeInteger(tokenCount.cacheWriteTokens);
                if (!(input.ok && output.ok && cacheRead.ok && cacheWrite.ok)) {
                  rejectedMetricRecords++;
                  continue;
                }
                const inputTotal = addNonNegativeSafeIntegers(input.value, output.value);
                const cacheTotal = addNonNegativeSafeIntegers(cacheRead.value, cacheWrite.value);
                const total =
                  inputTotal.ok && cacheTotal.ok
                    ? addNonNegativeSafeIntegers(inputTotal.value, cacheTotal.value)
                    : null;
                if (!total?.ok) {
                  rejectedMetricRecords++;
                  continue;
                }
                if (total.value === 0) {
                  continue;
                }
                const current = agg.getOrInsertComputed(composerId, () => ({ in: 0, out: 0, cr: 0, cw: 0, calls: 0 }));
                const nextInput = addNonNegativeSafeIntegers(current.in, input.value);
                const nextOutput = addNonNegativeSafeIntegers(current.out, output.value);
                const nextCacheRead = addNonNegativeSafeIntegers(current.cr, cacheRead.value);
                const nextCacheWrite = addNonNegativeSafeIntegers(current.cw, cacheWrite.value);
                const nextCalls = addNonNegativeSafeIntegers(current.calls, 1);
                if (!(nextInput.ok && nextOutput.ok && nextCacheRead.ok && nextCacheWrite.ok && nextCalls.ok)) {
                  rejectedMetricRecords++;
                  continue;
                }
                current.in = nextInput.value;
                current.out = nextOutput.value;
                current.cr = nextCacheRead.value;
                current.cw = nextCacheWrite.value;
                current.calls = nextCalls.value;
              }
            }),
            () => ({ rows: tokenRows.length, sessions: agg.size }),
          );

          const namedComposerIds = new Set(comp.keys());
          const userRows = yield* withPerfSpan(
            'aiUsage.collect.cursor.db.query.userBubbles',
            db.all<KeyValueRow>(USER_BUBBLE_SQL),
            (rows) => ({ rows: rows.length }),
          );
          yield* withPerfSpan(
            'aiUsage.collect.cursor.parse.userBubbles',
            // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: legacy, plan 127
            Effect.sync(() => {
              for (const row of userRows) {
                const composerId = String(row.key).split(':')[1];
                if (!(composerId && namedComposerIds.has(composerId))) {
                  continue;
                }
                const data = safeJSON(row.value);
                if (data?.type !== 1) {
                  continue;
                }
                const current = naming.get(composerId) ?? { turns: 0, first: null };
                current.turns++;
                if (!current.first) {
                  current.first = usablePrompt(typeof data.text === 'string' ? data.text : null);
                }
                naming.set(composerId, current);
              }
            }),
            () => ({ rows: userRows.length, sessions: naming.size }),
          );
        }),
      (db) => db.close,
    );

    const workspaces = yield* withPerfSpan(
      'aiUsage.collect.cursor.workspaces',
      readCursorWorkspaceProjects(storage, workspaceStorageDir),
      (result) => ({ composers: result.projects.size, warnings: result.warnings.length }),
    );

    const sessions = yield* withPerfSpan(
      'aiUsage.collect.cursor.mapSessions',
      // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: legacy, plan 127
      Effect.sync(() => {
        const mappedSessions: CollectedSession[] = [];
        for (const [composerId, current] of agg) {
          const composer = comp.get(composerId);
          const name = naming.get(composerId);
          const tokens = {
            in: current.in,
            out: current.out,
            cr: current.cr,
            cw: current.cw,
          };
          mappedSessions.push({
            source: { harnessKey: 'cursor', sourceSessionId: composerId },
            ...composerProjectFields(workspaces.projects.get(composerId)),
            date: composer?.created ? new Date(composer.created) : null,
            endDate: null,
            provider: 'Cursor sub',
            name: composer?.name || name?.first || `cursor ${composerId.slice(0, 8)}`,
            titleSource: cursorTitleSource(composer?.name, name?.first),
            // Cursor interaction-mode fields such as isAgentic and unifiedMode do not state who started the session.
            originProvenance: 'origin-unsupported',
            ...composerModelFields(composer),
            tokens,
            cost: actualCost(0),
            ...composerCostFields(composer),
            calls: current.calls,
            turns: name?.turns || 0,
            tools: 0,
            linesAdded: composer?.add ?? null,
            linesDeleted: composer?.del ?? null,
            partial: true,
          });
        }

        // Cursor stopped persisting per-bubble token counts around Feb 2026, so recent
        // composers carry no usable tokens. Surface them as usage-unavailable rows (like
        // the Claude prompt-history fallback) so the timeline still reflects the sessions.
        // Unlike that fallback, the composer still names its model: unavailability is the
        // `usageUnavailable` flag, which every consumer reads, not a model sentinel.
        for (const [composerId, composer] of comp) {
          if (agg.has(composerId)) {
            continue;
          }
          const name = naming.get(composerId);
          if (!name || name.turns === 0) {
            continue;
          }
          mappedSessions.push({
            source: { harnessKey: 'cursor', sourceSessionId: composerId },
            ...composerProjectFields(workspaces.projects.get(composerId)),
            date: composer.created ? new Date(composer.created) : null,
            endDate: null,
            provider: 'Cursor sub',
            name: composer.name || name.first || `cursor ${composerId.slice(0, 8)}`,
            titleSource: cursorTitleSource(composer.name, name.first),
            originProvenance: 'origin-unsupported',
            ...composerModelFields(composer),
            tokens: { in: 0, out: 0, cr: 0, cw: 0 },
            cost: actualCost(null),
            ...composerCostFields(composer),
            calls: 0,
            turns: name.turns,
            tools: 0,
            linesAdded: composer.add ?? null,
            linesDeleted: composer.del ?? null,
            usageUnavailable: true,
          });
        }
        return mappedSessions;
      }),
      (mappedSessions) => ({ rows: mappedSessions.length }),
    );
    return {
      rejectedMetricRecords,
      sessions,
      warnings: workspaces.warnings,
      workspaceReadFailed: workspaces.readFailed,
    };
  });

/**
 * Rows for the state database, through the collection cache. The cache is the only thing standing
 * between a 200 MB `state.vscdb` and a full re-parse every cycle, so every caller goes through it;
 * export reconciliation is applied on top of the cached rows, never instead of them.
 *
 * The entry is keyed on the state database alone. Its workspace attribution and warnings come from
 * the workspace databases, outside that key, and are replayed as they were read. A reading made while
 * a workspace read failed is not stored: it would be served as complete until the state database
 * changed, so the next pass reads the workspaces again and warns again if they still fail.
 */
const collectCursorRowsFromDb = (
  storage: LocalHistoryStorageService,
  dbPath: string,
  workspaceStorageDir: string | null,
): Effect.Effect<CursorDbRowsResult, import('@ai-usage/local-machine/errors').LocalHistoryError, never> =>
  Effect.gen(function* () {
    const cache = yield* withPerfSpan(
      'aiUsage.collect.cursor.cache.read',
      openCollectionCache(storage, {
        fileName: CURSOR_DB_CACHE_FILE,
        revive: reviveCollectedDatabaseReading,
        version: CURSOR_DB_CACHE_VERSION,
      }),
      (value) => ({ enabled: value.loaded !== null, entries: value.loaded ?? 0 }),
    );
    const read = Effect.map(
      collectCursorSessionsFromDb(storage, dbPath, workspaceStorageDir),
      (result): { cacheable: boolean; reading: CollectedDatabaseReading } => ({
        cacheable: !result.workspaceReadFailed,
        reading: {
          observations: [],
          rejected: 0,
          rejectedMetricRecords: result.rejectedMetricRecords,
          retiredSourceSessionIds: [],
          rows: cursorSessionsToRows(result.sessions),
          truncated: false,
          warnings: result.warnings,
        },
      }),
    );
    const reading = yield* cache.resolve(dbPath, databaseFingerprint(storage, dbPath), read);
    const persisted = yield* withPerfSpan('aiUsage.collect.cursor.cache.write', cache.persist, (value) => ({
      persisted: value,
    }));
    return {
      cachePersistence: persisted,
      rejectedMetricRecords: reading.rejectedMetricRecords,
      rows: reading.rows,
      warnings: reading.warnings,
    };
  });

const findCursorInputs = (storage: LocalHistoryStorageService) =>
  Effect.gen(function* () {
    const candidates = resolvePathCandidates(storage).cursor;
    const dbPath = yield* withPerfSpan(
      'aiUsage.collect.cursor.findDb',
      firstExisting(storage, ...candidates.stateVscdb),
      (found) => ({ found: found !== null }),
    );
    const workspaceStorageDir = yield* firstExisting(storage, ...candidates.workspaceStorageDir);
    return { dbPath, workspaceStorageDir };
  });

/** The subset of a cached row that export reconciliation reads or carries over. */
const cursorRowToSession = (row: CollectorRow): CollectedSession => ({
  source: { ...row.source, harnessKey: 'cursor', sourceSessionId: row.source?.sourceSessionId ?? null },
  ...(row.projectPath === undefined ? {} : { projectPath: row.projectPath }),
  date: row.date,
  endDate: row.endDate,
  provider: row.provider,
  name: row.name,
  ...(row.titleSource === undefined ? {} : { titleSource: row.titleSource }),
  ...(row.originProvenance === undefined ? {} : { originProvenance: row.originProvenance }),
  model: row.model,
  ...(row.models === undefined ? {} : { models: row.models }),
  project: row.project,
  tokens: { in: row.tokIn, out: row.tokOut, cr: row.tokCr, cw: row.tokCw },
  cost: actualCost(row.costActual),
  ...(row.costQuota === undefined ? {} : { costQuota: row.costQuota }),
  calls: row.calls,
  turns: row.turns,
  tools: row.tools,
  linesAdded: row.linesAdded,
  linesDeleted: row.linesDeleted,
  ...(row.partial === undefined ? {} : { partial: row.partial }),
  ...(row.usageUnavailable === undefined ? {} : { usageUnavailable: row.usageUnavailable }),
});

const reconcileCursorRows = (
  rows: CollectorRow[],
  turns: CursorCsvTurn[],
  options: CursorReconcileOptions,
): { readonly heldTurns: readonly (readonly CursorCsvTurn[])[]; readonly rows: CollectorRow[] } => {
  if (!turns.length) {
    return { heldTurns: rows.map(() => []), rows };
  }
  const sessions = rows.map(cursorRowToSession);
  const reconciled = reconcileCursorSessions(sessions, turns, options);
  // A session the export did not touch comes back as the same object: its cached row stays as is.
  return {
    heldTurns: reconciled.heldTurns,
    rows: reconciled.sessions.map((session, index) => {
      const row = rows[index];
      return row && session === sessions[index] ? row : sessionToUsageRow(session);
    }),
  };
};

type SupersededSessionlessRows = NonNullable<CursorCollectionResult['supersededSessionlessRows']>;

/** Above this many CSV inputs a pass rebuilds no earlier export rows (ADR 0098): it bounds the work. */
const CURSOR_SUPERSESSION_MAX_INPUTS = 64;
const CURSOR_SUPERSESSION_SKIPPED_OPERATION = 'cursorCsv.supersessionSkipped';
const CURSOR_CSV_DEFERRED_OPERATION = 'cursorCsv.deferred';
/** Only the machine-independent part of a row key is compared, so any machine identity serves. */
const SUPERSESSION_IDENTITY_MACHINE = { id: 'cursor-supersession', label: 'cursor-supersession' };

const isSessionlessRow = (row: CollectorRow): boolean => row.source?.sourceSessionId == null;

/** The row key and content hash an import of `row` would store, without the machine part. */
const rebuiltRowIdentity = (row: CollectorRow) => {
  const serialized = toSerializedMergeRow(row, SUPERSESSION_IDENTITY_MACHINE);
  return { content: `${serialized.rowKey}|${serialized.contentHash}`, key: serialized.rowKey };
};

const containsInterval = (holder: CollectorRow, row: CollectorRow): boolean => {
  const rowEnd = row.endDate ?? row.date;
  const holderEnd = holder.endDate ?? holder.date;
  return Boolean(
    holder.date &&
      row.date &&
      rowEnd &&
      holderEnd &&
      holder.date <= row.date &&
      rowEnd.getTime() <= holderEnd.getTime(),
  );
};

/**
 * Rebuilds, for each mtime-ordered prefix of this pass's CSV files, the rows a pass that had read only
 * that prefix would have emitted, and pairs each sessionless one this pass no longer emits with the
 * one emitted sessionless row whose interval contains it (ADR 0098). Orphan status is decided per turn
 * from the composer windows alone and clustering a superset only extends or merges clusters, so a
 * rebuilt row's turns all lie in that emitted row; a rebuilt row with none or several holders is
 * dropped. The store supersedes a stored row only when its key and content equal the rebuilt row.
 */
const rebuildSupersededSessionlessRows = (
  dbRows: CollectorRow[],
  filesByMtime: readonly { readonly file: CursorCsvFileTurns; readonly readIndex: number }[],
  emittedRows: readonly CollectorRow[],
  options: CursorReconcileOptions,
): SupersededSessionlessRows => {
  const emitted = emittedRows.filter(isSessionlessRow);
  const emittedKeys = new Set(emitted.map((row) => rebuiltRowIdentity(row).key));
  const pairs = new Map<string, SupersededSessionlessRows[number]>();
  for (let size = 1; size < filesByMtime.length; size++) {
    const prefix = filesByMtime
      .slice(0, size)
      .sort((left, right) => left.readIndex - right.readIndex)
      .map(({ file }) => file);
    for (const rebuilt of reconcileCursorRows(dbRows, dedupeCursorCsvTurns(prefix), options).rows) {
      const identity = isSessionlessRow(rebuilt) ? rebuiltRowIdentity(rebuilt) : null;
      if (identity === null || emittedKeys.has(identity.key) || pairs.has(identity.content)) {
        continue;
      }
      const holders = emitted.filter((row) => containsInterval(row, rebuilt));
      if (holders.length === 1 && holders[0]) {
        pairs.set(identity.content, { row: rebuilt, supersededBy: holders[0] });
      }
    }
  }
  return [...pairs.values()];
};

const supersessionSkippedWarning = (message: string, error?: LocalHistoryError): LocalHistoryWarning => ({
  ...(error ? localHistoryWarningFromError(error, { harness: 'cursor', message }) : { harness: 'cursor', message }),
  operation: CURSOR_SUPERSESSION_SKIPPED_OPERATION,
});

/** Each CSV file's modification time as its directory listing reports it (staging time for a managed export). */
const csvFileMtimes = (storage: LocalHistoryStorageService, filePaths: readonly string[]) =>
  Effect.gen(function* () {
    const mtimes = new Map<string, number>();
    for (const directory of new Set(filePaths.map((filePath) => path.dirname(filePath)))) {
      for (const entry of yield* storage.readDir(directory)) {
        mtimes.set(path.join(directory, entry.name), entry.mtimeMs);
      }
    }
    return mtimes;
  });

const cursorExportSupersession = (
  storage: LocalHistoryStorageService,
  dbRows: CollectorRow[],
  files: readonly CursorCsvFileTurns[],
  emittedRows: readonly CollectorRow[],
  options: CursorReconcileOptions,
): Effect.Effect<{ pairs?: SupersededSessionlessRows; warnings: LocalHistoryWarning[] }> =>
  Effect.gen(function* () {
    if (files.length < 2) {
      return { pairs: [], warnings: [] };
    }
    if (files.length > CURSOR_SUPERSESSION_MAX_INPUTS) {
      const message = `Cursor export supersession skipped: ${files.length} CSV inputs exceed ${CURSOR_SUPERSESSION_MAX_INPUTS}`;
      return { warnings: [supersessionSkippedWarning(message)] };
    }
    const mtimes = yield* csvFileMtimes(
      storage,
      files.map(({ filePath }) => filePath),
    ).pipe(matchFailure());
    if (mtimes._tag === 'failure') {
      return { warnings: [supersessionSkippedWarning('Cursor export supersession skipped', mtimes.error)] };
    }
    const timed = files.map((file, readIndex) => ({ file, mtimeMs: mtimes.value.get(file.filePath), readIndex }));
    if (timed.some(({ mtimeMs }) => mtimeMs === undefined)) {
      return { warnings: [supersessionSkippedWarning('Cursor export supersession skipped: a CSV input vanished')] };
    }
    const byMtime = timed.sort(
      (left, right) => (left.mtimeMs ?? 0) - (right.mtimeMs ?? 0) || left.readIndex - right.readIndex,
    );
    return { pairs: rebuildSupersededSessionlessRows(dbRows, byMtime, emittedRows, options), warnings: [] };
  });

interface CursorCsvCollection {
  readonly rejectedMetricRecords: number;
  readonly rows: CollectorRow[];
  readonly sourceTurns?: HeldSourceTurns<CollectorRow>;
  readonly supersededSessionlessRows?: SupersededSessionlessRows;
  readonly warnings: LocalHistoryWarning[];
}

/**
 * CSV turns reconciled into this pass's composer rows, plus the export rows an earlier pass may have
 * stored. When the database exists but could not be read, the turns are not reconciled at all: every
 * one would become an orphan row beside the stored session row that already holds it, so the export
 * waits on disk for a pass with a readable database (a gap, recoverable).
 */
const collectCursorCsv = (
  storage: LocalHistoryStorageService,
  cursorCsv: CursorCsvIngestionOptions,
  dbRows: CollectorRow[],
  dbReadFailed: boolean,
): Effect.Effect<CursorCsvCollection, never, LocalHistoryStorageService> =>
  Effect.gen(function* () {
    const turnsResult = yield* withPerfSpan(
      'aiUsage.collect.cursorCsv',
      collectCursorCsvTurnsResult(cursorCsvTurnsOptions(cursorCsv)).pipe(matchFailure()),
      (result) => ({ status: result._tag, turns: result._tag === 'success' ? result.value.turns.length : 0 }),
    );
    if (turnsResult._tag === 'failure') {
      const warning = localHistoryWarningFromError(turnsResult.error, {
        harness: 'cursor',
        message: 'Failed to import Cursor CSV usage export',
      });
      return { rejectedMetricRecords: 0, rows: dbRows, warnings: [warning] };
    }
    const { missingInputs, rejectedMetricRecords, turns, turnsByFile } = turnsResult.value;
    const warnings = missingInputs.map(cursorCsvMissingInputWarning);
    if (dbReadFailed) {
      warnings.push({
        harness: 'cursor',
        message: 'Cursor CSV export not reconciled: the Cursor database could not be read',
        operation: CURSOR_CSV_DEFERRED_OPERATION,
      });
      return { rejectedMetricRecords, rows: dbRows, warnings };
    }
    const options = cursorCsvReconcileOptions(cursorCsv);
    const { heldTurns, rows } = reconcileCursorRows(dbRows, turns, options);
    const supersession = yield* cursorExportSupersession(storage, dbRows, turnsByFile, rows, options);
    const declaration = declareCursorSourceTurns(rows, heldTurns, options.reconcileWindowMs);
    return {
      rejectedMetricRecords,
      rows,
      sourceTurns: declaration.sourceTurns,
      ...(supersession.pairs === undefined ? {} : { supersededSessionlessRows: supersession.pairs }),
      warnings: [...warnings, ...supersession.warnings, ...declaration.warnings],
    };
  });

export const collectCursorResult = (
  cursorCsv?: CursorCsvIngestionOptions,
): Effect.Effect<CursorCollectionResult, LocalHistoryError, LocalHistoryStorageService> =>
  withPerfSpan(
    'aiUsage.collect.cursor.ingestion',
    Effect.gen(function* () {
      const storage = yield* LocalHistoryStorage;
      const { dbPath, workspaceStorageDir } = yield* findCursorInputs(storage);
      const warnings: LocalHistoryWarning[] = [];
      let dbRows: CollectorRow[] = [];
      let dbReadFailed = false;
      let rejectedMetricRecords = 0;
      let cachePersistence: CollectionCachePersistence | null = null;

      if (dbPath) {
        const dbResult = yield* collectCursorRowsFromDb(storage, dbPath, workspaceStorageDir).pipe(matchFailure());
        if (dbResult._tag === 'failure') {
          dbReadFailed = true;
          warnings.push(
            localHistoryWarningFromError(dbResult.error, {
              harness: 'cursor',
              message: 'Failed to read Cursor database',
            }),
          );
        } else {
          dbRows = dbResult.value.rows;
          cachePersistence = dbResult.value.cachePersistence;
          rejectedMetricRecords += dbResult.value.rejectedMetricRecords;
          warnings.push(...dbResult.value.warnings);
        }
      }

      const csv =
        cursorCsv && hasCursorCsvInput(cursorCsv)
          ? yield* collectCursorCsv(storage, cursorCsv, dbRows, dbReadFailed)
          : null;
      if (csv) {
        warnings.push(...csv.warnings);
        rejectedMetricRecords += csv.rejectedMetricRecords;
      }

      const metricWarning = metricValidationWarning('cursor', rejectedMetricRecords);
      if (metricWarning) {
        warnings.push(metricWarning);
      }
      // Last: a cache fault costs time, never usage, so the per-source cap drops it before any loss warning.
      const cacheWarning = cachePersistence === null ? null : collectionCacheWarning('cursor', cachePersistence);
      if (cacheWarning) {
        warnings.push(cacheWarning);
      }
      return {
        retiredSourceSessionIds: [],
        rows: csv?.rows ?? dbRows,
        ...(csv?.sourceTurns === undefined ? {} : { sourceTurns: csv.sourceTurns }),
        ...(csv?.supersededSessionlessRows === undefined
          ? {}
          : { supersededSessionlessRows: csv.supersededSessionlessRows }),
        warnings,
      };
    }),
    (result) => ({ rows: result.rows.length, warnings: result.warnings.length }),
  );
