import fs from 'node:fs';
import path from 'node:path';
import {
  isMissingHistoryFileError,
  type LocalHistoryError,
  type LocalHistoryWarning,
} from '@ai-usage/local-machine/errors';
import type { LocalHistoryFileMetadata, LocalHistoryStorage } from '@ai-usage/local-machine/local-history';
import { isRecord } from '@ai-usage/report-core/datasets';
import { isSessionVcsContext } from '@ai-usage/report-core/session-vcs';
import { parseSkillObservation, type SkillObservation } from '@ai-usage/report-core/skill-observation';
import { isOriginProvenanceKind, isSessionOrigin } from '@ai-usage/report-core/types';
import { MAX_USAGE_MODEL_SEGMENTS } from '@ai-usage/report-core/usage-row';
import { Context, Effect } from 'effect';
import { COLLECTOR_CACHE_MAX_BYTES } from './history-budgets';
import {
  addNonNegativeSafeIntegers,
  parseNonNegativeFiniteNumber,
  parseNonNegativeSafeInteger,
} from './metric-validation';
import { readPrivateJson, writePrivateJson } from './private-storage';
import type { CollectorRow } from './rtk-enrichment';

/**
 * The collection cache every JSON-cached collector shares (Claude, OpenCode, Cursor): the revival of stored
 * rows, one entry contract, the fingerprints of history files and databases, and the persistence seam with its
 * file and memory adapters. Codex keeps its own SQLite cache and resident index.
 */

export const reviveDate = (value: unknown): Date | null => {
  if (value == null) {
    return null;
  }
  if (value instanceof Date) {
    return Number.isFinite(value.getTime()) ? value : null;
  }
  if (typeof value !== 'string') {
    return null;
  }
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date : null;
};

const isNullableDate = (value: unknown): boolean => value === null || reviveDate(value) !== null;
const isNullableMetric = (value: unknown): boolean => value === null || parseNonNegativeFiniteNumber(value).ok;
const isNullableCounter = (value: unknown): boolean => value === null || parseNonNegativeSafeInteger(value).ok;
const isOptionalCounter = (value: unknown): boolean => value === undefined || parseNonNegativeSafeInteger(value).ok;
const isOptionalBoolean = (value: unknown): boolean => value === undefined || typeof value === 'boolean';
const isOptionalString = (value: unknown): boolean => value === undefined || typeof value === 'string';

const numbersEqual = (left: number, right: number): boolean =>
  Math.abs(left - right) <= Number.EPSILON * Math.max(1, Math.abs(left), Math.abs(right)) * 16;

const hasValidModelSegmentTotals = (value: Record<string, unknown>): boolean => {
  if (value.modelSegments === undefined) {
    return true;
  }
  if (
    !(
      Array.isArray(value.modelSegments) &&
      value.modelSegments.length > 0 &&
      value.modelSegments.length <= MAX_USAGE_MODEL_SEGMENTS
    )
  ) {
    return false;
  }

  const models = new Set<string>();
  let costApprox = 0;
  let costKnown = true;
  let tokCr = 0;
  let tokCw = 0;
  let tokIn = 0;
  let tokOut = 0;
  for (const segment of value.modelSegments) {
    if (!isRecord(segment)) {
      return false;
    }
    const model = segment.model;
    const segmentCostApprox = parseNonNegativeFiniteNumber(segment.costApprox);
    const segmentTokCr = parseNonNegativeSafeInteger(segment.tokCr);
    const segmentTokCw = parseNonNegativeSafeInteger(segment.tokCw);
    const segmentTokIn = parseNonNegativeSafeInteger(segment.tokIn);
    const segmentTokOut = parseNonNegativeSafeInteger(segment.tokOut);
    if (
      typeof model !== 'string' ||
      model.length === 0 ||
      models.has(model) ||
      !segmentCostApprox.ok ||
      typeof segment.costKnown !== 'boolean' ||
      !segmentTokCr.ok ||
      !segmentTokCw.ok ||
      !segmentTokIn.ok ||
      !segmentTokOut.ok
    ) {
      return false;
    }
    models.add(model);
    const nextTokCr = addNonNegativeSafeIntegers(tokCr, segmentTokCr.value);
    const nextTokCw = addNonNegativeSafeIntegers(tokCw, segmentTokCw.value);
    const nextTokIn = addNonNegativeSafeIntegers(tokIn, segmentTokIn.value);
    const nextTokOut = addNonNegativeSafeIntegers(tokOut, segmentTokOut.value);
    if (!(nextTokCr.ok && nextTokCw.ok && nextTokIn.ok && nextTokOut.ok)) {
      return false;
    }
    tokCr = nextTokCr.value;
    tokCw = nextTokCw.value;
    tokIn = nextTokIn.value;
    tokOut = nextTokOut.value;
    costApprox += segmentCostApprox.value;
    const segmentHasTokens = segmentTokCr.value + segmentTokCw.value + segmentTokIn.value + segmentTokOut.value > 0;
    costKnown = costKnown && (!segmentHasTokens || segment.costKnown);
  }

  return (
    Number.isFinite(costApprox) &&
    numbersEqual(costApprox, Number(value.costApprox)) &&
    costKnown === value.costKnown &&
    tokCr === value.tokCr &&
    tokCw === value.tokCw &&
    tokIn === value.tokIn &&
    tokOut === value.tokOut
  );
};

const parseUniqueModelList = (value: unknown): string[] | null => {
  if (!(Array.isArray(value) && value.length > 0)) {
    return null;
  }
  const models: string[] = [];
  const seen = new Set<string>();
  for (const candidate of value) {
    if (typeof candidate !== 'string' || candidate.length === 0 || seen.has(candidate)) {
      return null;
    }
    seen.add(candidate);
    models.push(candidate);
  }
  return models;
};

const hasCoherentModelIdentity = (value: Record<string, unknown>): boolean => {
  const model = value.model;
  if (!(typeof model === 'string' && model.length > 0)) {
    return false;
  }
  const models = value.models === undefined ? undefined : parseUniqueModelList(value.models);
  if (models === null || (models !== undefined && !models.includes(model))) {
    return false;
  }
  if (value.modelSegments === undefined) {
    return true;
  }
  if (!Array.isArray(value.modelSegments)) {
    return false;
  }
  const segmentModels = value.modelSegments.flatMap((segment) =>
    isRecord(segment) && typeof segment.model === 'string' ? [segment.model] : [],
  );
  const uniqueSegmentModels = parseUniqueModelList(segmentModels);
  if (uniqueSegmentModels === null || !uniqueSegmentModels.includes(model)) {
    return false;
  }
  return (
    models === undefined ||
    (models.length === uniqueSegmentModels.length &&
      models.every((candidate, index) => candidate === uniqueSegmentModels[index]))
  );
};

const isCollectorRowSource = (value: unknown): boolean =>
  value === undefined ||
  (isRecord(value) &&
    Object.keys(value).every((key) =>
      [
        'artifactPath',
        'delegatedSessions',
        'harnessKey',
        'launchMode',
        'machineId',
        'machineLabel',
        'parentSourceSessionId',
        'rootSourceSessionId',
        'sourcePath',
        'sourceSessionId',
        'vcs',
      ].includes(key),
    ) &&
    typeof value.harnessKey === 'string' &&
    (value.launchMode === undefined || value.launchMode === 'exec' || value.launchMode === 'interactive') &&
    // Match serialized source validation: the producer owns the list bound,
    // while cached historical facts remain readable without new restrictions.
    (value.delegatedSessions === undefined ||
      (Array.isArray(value.delegatedSessions) &&
        value.delegatedSessions.every(
          (session) =>
            isRecord(session) &&
            Object.keys(session).every((key) => key === 'harness' || key === 'sourceSessionId') &&
            session.harness === 'codex' &&
            typeof session.sourceSessionId === 'string',
        ))) &&
    (value.sourceSessionId === null || typeof value.sourceSessionId === 'string') &&
    (value.artifactPath === undefined || value.artifactPath === null || typeof value.artifactPath === 'string') &&
    (value.machineId === undefined || typeof value.machineId === 'string') &&
    (value.machineLabel === undefined || typeof value.machineLabel === 'string') &&
    (value.parentSourceSessionId === undefined ||
      value.parentSourceSessionId === null ||
      typeof value.parentSourceSessionId === 'string') &&
    (value.rootSourceSessionId === undefined ||
      value.rootSourceSessionId === null ||
      typeof value.rootSourceSessionId === 'string') &&
    (value.sourcePath === undefined || value.sourcePath === null || typeof value.sourcePath === 'string') &&
    (value.vcs === undefined || isSessionVcsContext(value.vcs)));

const isCachedCollectorRow = (value: unknown): value is CollectorRow & { date: unknown; endDate: unknown } => {
  if (!isRecord(value)) {
    return false;
  }
  return (
    parseNonNegativeSafeInteger(value.calls).ok &&
    isNullableMetric(value.costActual) &&
    parseNonNegativeFiniteNumber(value.costApprox).ok &&
    typeof value.costKnown === 'boolean' &&
    (value.costQuota === undefined || isNullableMetric(value.costQuota)) &&
    isNullableDate(value.date) &&
    isNullableMetric(value.durationMs) &&
    isNullableDate(value.endDate) &&
    typeof value.harness === 'string' &&
    isNullableCounter(value.linesAdded) &&
    isNullableCounter(value.linesDeleted) &&
    typeof value.model === 'string' &&
    value.model.length > 0 &&
    (value.models === undefined ||
      (Array.isArray(value.models) && value.models.every((model) => typeof model === 'string'))) &&
    typeof value.name === 'string' &&
    (value.origin === undefined || isSessionOrigin(value.origin)) &&
    (value.originProvenance === undefined ||
      (value.origin === undefined && isOriginProvenanceKind(value.originProvenance))) &&
    typeof value.project === 'string' &&
    typeof value.provider === 'string' &&
    parseNonNegativeSafeInteger(value.tokCr).ok &&
    parseNonNegativeSafeInteger(value.tokCw).ok &&
    parseNonNegativeSafeInteger(value.tokIn).ok &&
    parseNonNegativeSafeInteger(value.tokOut).ok &&
    parseNonNegativeSafeInteger(value.tools).ok &&
    parseNonNegativeSafeInteger(value.turns).ok &&
    hasCoherentModelIdentity(value) &&
    hasValidModelSegmentTotals(value) &&
    isOptionalCounter(value.rtkCommandCount) &&
    isOptionalCounter(value.rtkInputTokens) &&
    isOptionalCounter(value.rtkOutputTokens) &&
    isOptionalCounter(value.rtkSavedTokens) &&
    isOptionalBoolean(value.ambiguous) &&
    isOptionalBoolean(value.partial) &&
    isOptionalBoolean(value.subagent) &&
    isOptionalBoolean(value.usageUnavailable) &&
    isOptionalString(value.projectPath) &&
    isOptionalString(value.titleSource) &&
    isCollectorRowSource(value.source)
  );
};

export const reviveCollectorRowsResult = (
  value: unknown,
): { rejectedMetricRecords: number; rows: CollectorRow[]; valid: boolean } => {
  if (!Array.isArray(value)) {
    return { rejectedMetricRecords: 0, rows: [], valid: false };
  }
  const validRows = value.filter(isCachedCollectorRow);
  return {
    rejectedMetricRecords: value.length - validRows.length,
    rows: validRows.map((record) => ({
      ...record,
      date: reviveDate(record.date),
      endDate: reviveDate(record.endDate),
    })),
    valid: true,
  };
};

export const reviveCollectorRows = (value: unknown): CollectorRow[] => reviveCollectorRowsResult(value).rows;

/**
 * Skill observations ride in the same cache entry as the rows they were parsed
 * alongside. Keeping them in a separate cache would mean a re-scan that hits
 * the row cache still has to re-read every transcript to rebuild observations,
 * which is exactly the incremental behaviour the cache exists to provide.
 *
 * A cache written before observations existed revives as `valid: false`, so the
 * caller re-parses once rather than persisting an empty observation set forever.
 */
export const reviveSkillObservationsResult = (value: unknown): { observations: SkillObservation[]; valid: boolean } => {
  if (value === undefined) {
    return { observations: [], valid: false };
  }
  if (!Array.isArray(value)) {
    return { observations: [], valid: false };
  }
  const observations: SkillObservation[] = [];
  for (const candidate of value) {
    const observation = parseSkillObservation(candidate);
    if (!observation) {
      return { observations: [], valid: false };
    }
    observations.push(observation);
  }
  return { observations, valid: true };
};

/** A cached retirement list: every element a non-empty string. Anything else invalidates the entry. */
const parseSessionIdList = (value: unknown): string[] | null =>
  Array.isArray(value) && value.every((candidate) => typeof candidate === 'string' && candidate.length > 0)
    ? value
    : null;

const WARNING_STRING_FIELDS = ['harness', 'lastObservedAt', 'path', 'sql'] as const;
const WARNING_COUNT_FIELDS = ['affectedSessions', 'rejectedRecords', 'withheldSessions'] as const;
const WARNING_FIELDS = new Set<string>(['message', 'operation', ...WARNING_STRING_FIELDS, ...WARNING_COUNT_FIELDS]);

/** A cached warning list, each warning exactly as the read produced it. Anything else invalidates the entry. */
const parseWarningList = (value: unknown): LocalHistoryWarning[] | null =>
  Array.isArray(value) &&
  value.every(
    (warning) =>
      isRecord(warning) &&
      Object.keys(warning).every((key) => WARNING_FIELDS.has(key)) &&
      typeof warning.message === 'string' &&
      typeof warning.operation === 'string' &&
      WARNING_STRING_FIELDS.every((key) => isOptionalString(warning[key])) &&
      WARNING_COUNT_FIELDS.every((key) => isOptionalCounter(warning[key])),
  )
    ? (value as LocalHistoryWarning[])
    : null;

/**
 * The skill-observation half of a cached collection. Rejects and truncation are
 * cached with the observations because a warm re-scan must report the same
 * partial-data state as the cold one — a cache hit that dropped the truncation
 * flag would silently upgrade a lower bound into a complete count.
 */
export interface CachedSkillObservations {
  observations: SkillObservation[];
  rejected: number;
  truncated: boolean;
}

/** Everything one read of one harness database returned (OpenCode, Cursor): the reading their cache entries hold. */
export interface CollectedDatabaseReading extends CachedSkillObservations {
  rejectedMetricRecords: number;
  /**
   * Source session ids the read declared retired (ADR 0089) alongside these rows. Cached with them
   * because a warm pass must declare the same retirements: the store retires idempotently, and a
   * first import that was aborted or failed would otherwise lose them until the database changes.
   */
  retiredSourceSessionIds: string[];
  rows: CollectorRow[];
  /** The read's own warnings, so a warm pass reports what the cold pass reported. */
  warnings: LocalHistoryWarning[];
}

/** A stored database reading, or null when any part of it is invalid (the database is then read again). */
export const reviveCollectedDatabaseReading = (value: unknown): CollectedDatabaseReading | null => {
  if (!isRecord(value)) {
    return null;
  }
  const rejectedMetricRecords = parseNonNegativeSafeInteger(value.rejectedMetricRecords);
  const revived = reviveCollectorRowsResult(value.rows);
  const observations = reviveSkillObservationsResult(value.observations);
  const observationRejects = parseNonNegativeSafeInteger(value.rejected);
  const retiredSourceSessionIds = parseSessionIdList(value.retiredSourceSessionIds);
  const warnings = parseWarningList(value.warnings);
  if (
    !(
      rejectedMetricRecords.ok &&
      revived.valid &&
      revived.rejectedMetricRecords === 0 &&
      observations.valid &&
      observationRejects.ok &&
      retiredSourceSessionIds !== null &&
      typeof value.truncated === 'boolean' &&
      warnings !== null
    )
  ) {
    return null;
  }
  return {
    observations: observations.observations,
    rejected: observationRejects.value,
    rejectedMetricRecords: rejectedMetricRecords.value,
    retiredSourceSessionIds,
    rows: revived.rows,
    truncated: value.truncated,
    warnings,
  };
};

/** The shape of a record type name a reader keeps for its unrecognized-record warning, as Claude's. */
const UNRECOGNIZED_TYPE_NAME = /^[a-zA-Z0-9._-]{1,64}$/;

/** A cached list of unrecognized record type names: at most `max` distinct bounded names, or null. */
export const parseUnrecognizedTypeNames = (value: unknown, max: number): string[] | null =>
  Array.isArray(value) &&
  value.length <= max &&
  new Set(value).size === value.length &&
  value.every((name: unknown) => typeof name === 'string' && UNRECOGNIZED_TYPE_NAME.test(name))
    ? value
    : null;

/** Adds `names` to `kept` in order of first sight, keeping at most `max` distinct names. */
export const keepUnrecognizedTypeNames = (kept: string[], names: readonly string[], max: number): void => {
  for (const name of names) {
    if (kept.length >= max) {
      return;
    }
    if (!kept.includes(name)) {
      kept.push(name);
    }
  }
};

/** Distinct unrecognized type names a database reading keeps, and a collection pass over its databases. */
export const MAX_UNRECOGNIZED_DATABASE_TYPES = 8;

/**
 * A database reading that also counts the records its reader could not place (OpenCode). Cursor has no
 * such counter (plan 159 design decision 4), so its entries stay `CollectedDatabaseReading`.
 */
export interface CountedDatabaseReading extends CollectedDatabaseReading {
  /** Records of a type (or role) the reader does not know; nothing collected depends on them. */
  unrecognizedRecords: number;
  /** Their reduced type names, at most `MAX_UNRECOGNIZED_DATABASE_TYPES`. */
  unrecognizedTypes: string[];
}

/** A stored counted reading, or null when any part of it, the two counts included, is invalid. */
export const reviveCountedDatabaseReading = (value: unknown): CountedDatabaseReading | null => {
  const reading = reviveCollectedDatabaseReading(value);
  if (!(reading && isRecord(value))) {
    return null;
  }
  const unrecognizedRecords = parseNonNegativeSafeInteger(value.unrecognizedRecords);
  const unrecognizedTypes = parseUnrecognizedTypeNames(value.unrecognizedTypes, MAX_UNRECOGNIZED_DATABASE_TYPES);
  if (!(unrecognizedRecords.ok && unrecognizedTypes !== null)) {
    return null;
  }
  return { ...reading, unrecognizedRecords: unrecognizedRecords.value, unrecognizedTypes };
};

/**
 * The metadata of a database's `-wal` file, null when there is none. Asking `exists` first keeps the common
 * case, a database without a `-wal`, free of a failed read; a `-wal` removed between the two calls is absent too.
 * A dangling symlink reads as absent: it holds nothing SQLite can read, and once it has a target `exists` sees
 * it and the metadata read refuses it.
 */
const walFileMetadata = (
  storage: LocalHistoryStorage,
  walPath: string,
): Effect.Effect<LocalHistoryFileMetadata | null, LocalHistoryError> =>
  Effect.flatMap(storage.exists(walPath), (present) =>
    present
      ? storage
          .readFileMetadata(walPath)
          .pipe(Effect.catch((error) => (isMissingHistoryFileError(error) ? Effect.succeed(null) : Effect.fail(error))))
      : Effect.succeed(null),
  );

/**
 * The fingerprint of a harness database: the identity, size and modification time of the database file and
 * of its `-wal` file (absent is a value). An empty `-wal` holds no frame and fingerprints like an absent one:
 * a read-only open of a cleanly closed WAL-mode database creates it. `null` when either is not a regular file,
 * or the database cannot be inspected: its reading is then served but never stored. A `-shm` file is
 * coordination, not content.
 */
export const databaseFingerprint = (
  storage: LocalHistoryStorage,
  dbPath: string,
): Effect.Effect<string | null, never, never> =>
  storage.readFileMetadata(dbPath).pipe(
    Effect.flatMap((main) =>
      walFileMetadata(storage, `${dbPath}-wal`).pipe(
        Effect.map((metadata) => (metadata?.size === 0 ? null : metadata)),
        Effect.map((wal) =>
          JSON.stringify([
            main.dev,
            main.ino,
            main.mtimeMs,
            main.size,
            wal?.dev ?? null,
            wal?.ino ?? null,
            wal?.mtimeMs ?? null,
            wal?.size ?? null,
          ]),
        ),
      ),
    ),
    Effect.catch(() => Effect.succeed(null)),
  );

/** The fingerprint of a history file from its own `lstat` facts; `null` for anything but a regular file. */
export const historyFileFingerprint = (file: { isRegularFile?: boolean; mtimeMs: number; size: number }) =>
  file.isRegularFile === false ? null : JSON.stringify([file.mtimeMs, file.size]);

export const collectorCachePath = (storage: Pick<LocalHistoryStorage, 'home'>, fileName: string) =>
  path.join(storage.home, '.config', 'ai-usage', fileName);

/** Whether a home is on disk. One that is not (the in-memory test storage) keeps no file cache: JSON or Codex SQLite. */
export const homeOnDisk = (home: string): boolean => fs.existsSync(home);

/**
 * One collection cache (plan 146 packet F). A collector reads an input (a history file, a database) into a
 * reading: everything the read returned, warnings and loss counts included, so a warm pass returns exactly what
 * the cold pass returned. An entry holds the reading and the input's fingerprint when it was read; a reading
 * the read cannot vouch for (`cacheable: false`) is served and never stored.
 */
export interface CollectionRead<Reading> {
  /** False when the reading depends on something the input's fingerprint does not cover. */
  readonly cacheable: boolean;
  readonly reading: Reading;
}

export interface CollectionCacheEntry<Reading> {
  readonly fingerprint: string;
  readonly reading: Reading;
}

/** The persisted form, the same for every collector: entries by input, under the collector's version and scope. */
export interface CollectionCacheDocument {
  readonly entries: Record<string, CollectionCacheEntry<unknown>>;
  /** What every entry shares and the version does not say (Claude: the pricing provider); null for none. */
  readonly scope: string | null;
  readonly version: number;
}

export type CollectionCacheLoad =
  | { readonly _tag: 'absent' }
  /** This home keeps no cache this pass: nothing is reused and nothing is written. */
  | { readonly _tag: 'disabled'; readonly reason: 'home-absent' | 'unreadable' }
  | { readonly _tag: 'document'; readonly document: unknown };

/**
 * Where collection caches persist. A failing `save` throws (an unsafe cache path, a write error); `persist`
 * catches it and answers `unwritable`, so the pass keeps its rows and warns.
 */
export interface CollectionCacheStore {
  readonly load: (home: string, fileName: string) => CollectionCacheLoad;
  readonly save: (home: string, fileName: string, document: CollectionCacheDocument) => void;
}

/**
 * The file adapter: `<home>/.config/ai-usage/<fileName>`, an owner-only file. A home that is not on disk keeps no
 * cache (the in-memory test storage). A file that does not parse is no document and is replaced; a file the
 * private reader refuses (a symlink, an unreadable path) disables the cache for the pass, never written through,
 * and `persist` answers `unreadable` for it, so the collector warns.
 */
export const fileCollectionCacheStore: CollectionCacheStore = {
  load: (home, fileName) => {
    if (!homeOnDisk(home)) {
      return { _tag: 'disabled', reason: 'home-absent' };
    }
    try {
      const document = readPrivateJson(collectorCachePath({ home }, fileName), COLLECTOR_CACHE_MAX_BYTES);
      return document === undefined ? { _tag: 'absent' } : { _tag: 'document', document };
    } catch (error) {
      return error instanceof SyntaxError || error instanceof TypeError
        ? { _tag: 'absent' }
        : { _tag: 'disabled', reason: 'unreadable' };
    }
  },
  save: (home, fileName, document) => writePrivateJson(collectorCachePath({ home }, fileName), document),
};

/**
 * A memory adapter for tests. Documents round-trip through JSON, so stored readings are revived exactly as
 * from a file. `document` and `put` let a test read or plant a persisted document.
 */
export interface MemoryCollectionCacheStore extends CollectionCacheStore {
  readonly document: (home: string, fileName: string) => unknown;
  readonly put: (home: string, fileName: string, document: unknown) => void;
}

export const createMemoryCollectionCacheStore = (): MemoryCollectionCacheStore => {
  const documents = new Map<string, string>();
  const key = (home: string, fileName: string) => JSON.stringify([home, fileName]);
  return {
    document: (home: string, fileName: string): unknown => {
      const text = documents.get(key(home, fileName));
      return text === undefined ? undefined : JSON.parse(text);
    },
    load: (home: string, fileName: string): CollectionCacheLoad => {
      const text = documents.get(key(home, fileName));
      return text === undefined ? { _tag: 'absent' } : { _tag: 'document', document: JSON.parse(text) };
    },
    put: (home: string, fileName: string, document: unknown) => {
      documents.set(key(home, fileName), JSON.stringify(document));
    },
    save: (home: string, fileName: string, document: CollectionCacheDocument) => {
      documents.set(key(home, fileName), JSON.stringify(document));
    },
  };
};

/** The store collection caches use: the file adapter unless a test provides another. */
export const CollectionCacheStore = Context.Reference<CollectionCacheStore>(
  '@ai-usage/local-collectors/CollectionCacheStore',
  {
    defaultValue: () => fileCollectionCacheStore,
  },
);

/**
 * What `persist` did: `disabled` (the home keeps no cache), `unchanged`, `written`, or what kept the cache from
 * doing its work: `unreadable` (the load was refused, so nothing was reused or written), `unwritable` (the save
 * threw), `oversize` (the document is over the bound, so nothing was written).
 */
export type CollectionCachePersistence =
  | 'disabled'
  | 'oversize'
  | 'unchanged'
  | 'unreadable'
  | 'unwritable'
  | 'written';

const collectionCacheWarningMessages: Readonly<Partial<Record<CollectionCachePersistence, string>>> = {
  oversize:
    'The collection cache is over its size bound and was not saved; a later pass may read the same history again.',
  unreadable: 'The collection cache could not be read; this pass read all its history again.',
  unwritable: 'The collection cache could not be saved; a later pass may read the same history again.',
};

/**
 * The pass warning for a cache that could not do its work, null when it did (or the home keeps none). A cache is
 * disposable, so its failure costs time, never usage: it is said, never silent, and never fails the pass. The
 * message names no path: the location is fixed, and the only error text available is the path itself.
 */
export const collectionCacheWarning = (
  harness: string,
  persisted: CollectionCachePersistence,
): LocalHistoryWarning | null => {
  const message = collectionCacheWarningMessages[persisted];
  return message === undefined ? null : { harness, operation: `collectionCache.${persisted}`, message };
};

export interface CollectionCache<Reading> {
  /** The reading a fresh read of `input` returned: stored under `fingerprint` when cacheable, served either way. */
  readonly keep: (input: string, fingerprint: string | null, read: CollectionRead<Reading>) => Reading;
  /** Entries the pass found on load (for perf spans); `null` when the cache is disabled. */
  readonly loaded: number | null;
  /** The reading stored for `input` under exactly `fingerprint`; synchronous, changes nothing. */
  readonly lookup: (input: string, fingerprint: string | null) => Reading | undefined;
  /** Write the entries this pass retained or kept, dropping every other one, when anything changed. */
  readonly persist: Effect.Effect<CollectionCachePersistence>;
  /**
   * Reuse or read: the stored reading when the input's fingerprint matches; otherwise the read, kept only when
   * the fingerprint is the same after the read as before it.
   */
  readonly resolve: <E, R, F>(
    input: string,
    fingerprint: Effect.Effect<string | null, never, F>,
    read: Effect.Effect<CollectionRead<Reading>, E, R>,
  ) => Effect.Effect<Reading, E, R | F>;
  /** Keep the stored entry of `input` for the next pass, unchanged (a hit). */
  readonly retain: (input: string) => void;
}

export interface CollectionCacheOptions<Reading> {
  readonly fileName: string;
  /** Validates a stored reading; null makes the entry a miss. */
  readonly revive: (reading: unknown) => Reading | null;
  readonly scope?: string;
  readonly version: number;
}

const loadedEntries = (load: CollectionCacheLoad, version: number, scope: string | null): Record<string, unknown> => {
  if (load._tag !== 'document') {
    return {};
  }
  const { document } = load;
  return isRecord(document) &&
    document.version === version &&
    (document.scope ?? null) === scope &&
    isRecord(document.entries)
    ? document.entries
    : {};
};

/** Open one collector's cache for one pass. */
export const openCollectionCache = <Reading>(
  storage: Pick<LocalHistoryStorage, 'home'>,
  options: CollectionCacheOptions<Reading>,
): Effect.Effect<CollectionCache<Reading>> =>
  Effect.gen(function* () {
    const store = yield* CollectionCacheStore;
    const scope = options.scope ?? null;
    const load = store.load(storage.home, options.fileName);
    const disabled = load._tag === 'disabled';
    const stored = loadedEntries(load, options.version, scope);
    const revived = new Map<string, Reading | null>();
    const next = new Map<string, CollectionCacheEntry<unknown>>();
    let changed = false;

    const lookup = (input: string, fingerprint: string | null): Reading | undefined => {
      const entry = Object.hasOwn(stored, input) ? stored[input] : undefined;
      if (fingerprint === null || !isRecord(entry) || entry.fingerprint !== fingerprint) {
        return;
      }
      const reading = revived.getOrInsertComputed(input, () => options.revive(entry.reading));
      return reading ?? undefined;
    };
    const retain = (input: string): void => {
      const entry = Object.hasOwn(stored, input) ? stored[input] : undefined;
      if (isRecord(entry) && typeof entry.fingerprint === 'string') {
        next.set(input, { fingerprint: entry.fingerprint, reading: entry.reading });
      }
    };
    const keep = (input: string, fingerprint: string | null, read: CollectionRead<Reading>): Reading => {
      if (!disabled && read.cacheable && fingerprint !== null) {
        next.set(input, { fingerprint, reading: read.reading });
        changed = true;
      }
      return read.reading;
    };
    const cache: CollectionCache<Reading> = {
      loaded: disabled ? null : Object.keys(stored).length,
      lookup,
      retain,
      keep,
      resolve: (input, fingerprint, read) =>
        disabled
          ? Effect.map(read, ({ reading }) => reading)
          : Effect.flatMap(fingerprint, (before) => {
              const hit = lookup(input, before);
              if (hit !== undefined) {
                retain(input);
                return Effect.succeed(hit);
              }
              return Effect.flatMap(read, (fresh) =>
                Effect.map(fingerprint, (after) => keep(input, before === after ? before : null, fresh)),
              );
            }),
      persist: Effect.sync((): CollectionCachePersistence => {
        if (load._tag === 'disabled') {
          return load.reason === 'unreadable' ? 'unreadable' : 'disabled';
        }
        const pruned = Object.keys(stored).some((input) => !next.has(input));
        if (!(changed || pruned)) {
          return 'unchanged';
        }
        const document: CollectionCacheDocument = {
          version: options.version,
          scope,
          entries: Object.fromEntries(next),
        };
        if (Buffer.byteLength(JSON.stringify(document), 'utf8') > COLLECTOR_CACHE_MAX_BYTES) {
          return 'oversize';
        }
        try {
          store.save(storage.home, options.fileName, document);
        } catch {
          // The collector reports it through `collectionCacheWarning`; the error text is the cache path.
          return 'unwritable';
        }
        return 'written';
      }),
    };
    return cache;
  });
