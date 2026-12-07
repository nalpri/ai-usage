import { createHash } from 'node:crypto';
import * as Result from 'effect/Result';
import * as Schema from 'effect/Schema';
import { isRecord } from './datasets';
import {
  assertPortableUsageByteLength,
  assertPortableUsageRowCount,
  assertPortableUsageTopLevelRowsPreflight,
  MAX_PORTABLE_USAGE_BYTES,
} from './portable-usage';
import { type SerializedUsageRow, serializeUsageRow, type UsageReportWarning } from './report-data';
import { type BoundaryIssue, decodeForeign, decodeOwned, storedGuard } from './schema-boundary';
import { originProvenanceOnlyWithoutOrigin, serializedUsageRowFields } from './serialized-usage-row-schema';
import {
  hasValidSerializedUsageDerivedFields,
  isStrictIsoTimestamp,
  isUsageMachine,
  isUsageReportWarnings,
} from './serialized-usage-validation';
import type { UsageMachine } from './snapshot';
import type { CollectedUsageRow, UsageRowSource, UsageRowWithOptionalSource } from './types';

const LEGACY_USAGE_MERGE_BUNDLE_VERSION = 1 as const;
const LEGACY_USAGE_MERGE_BUNDLE_VERSION_V2 = 2 as const;
export const USAGE_MERGE_BUNDLE_VERSION = 3 as const;

export type UsageRowStatus = 'active' | 'superseded' | 'deleted';
export type StableUsageRowKey = string;
export type UsageRowContentHash = string;

export interface MergeRowIdentity {
  rowKey: StableUsageRowKey;
  sourceFingerprint: string;
}

export interface SerializedMergeRow extends SerializedUsageRow {
  contentHash: UsageRowContentHash;
  rowKey: StableUsageRowKey;
  source: UsageRowSource & {
    machineId: string;
    machineLabel: string;
  };
  sourceFingerprint: string;
  status: UsageRowStatus;
}

export interface UsageMergeBundle {
  generatedAt: string;
  machine: UsageMachine;
  rows: SerializedMergeRow[];
  version: typeof USAGE_MERGE_BUNDLE_VERSION;
  warnings: UsageReportWarning[];
}

type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

const SHA_256_HEX = /^[0-9a-f]{64}$/;

const Sha256Hex = Schema.String.check(Schema.isPattern(SHA_256_HEX));

/**
 * A stored merge row: the snapshot row's fields plus the merge keys, unknown keys refused (plan 148
 * decision 6). Identity and content hash are recomputed on the original object, never a decoded copy.
 */
const MergeRowSchema = Schema.Struct({
  ...serializedUsageRowFields,
  contentHash: Sha256Hex,
  rowKey: Schema.String,
  sourceFingerprint: Sha256Hex,
  status: Schema.Literals(['active', 'superseded', 'deleted']),
}).check(originProvenanceOnlyWithoutOrigin);

const isMergeRowShape = storedGuard(MergeRowSchema);

// The schema spells an optional field `?: T | undefined`, since a present `undefined` is accepted (as the hand
// guard accepted it); consumers keep the declared row type.
const hasMergeRowShape = (value: unknown): value is SerializedMergeRow => isMergeRowShape(value);

const BUNDLE_KEYS = new Set(['generatedAt', 'machine', 'rows', 'version', 'warnings']);

const normalizeJsonValue = (value: unknown): JsonValue => {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') {
    return value;
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }
  if (Array.isArray(value)) {
    return value.map(normalizeJsonValue);
  }
  if (!isRecord(value)) {
    return null;
  }
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .filter((key) => value[key] !== undefined)
      .map((key) => [key, normalizeJsonValue(value[key])]),
  );
};

export const stableUsageJson = (value: unknown) => JSON.stringify(normalizeJsonValue(value));

export const usageContentHash = (value: unknown): UsageRowContentHash =>
  createHash('sha256').update(stableUsageJson(value)).digest('hex');

const identityParts = (row: SerializedUsageRow, source: SerializedMergeRow['source']) => ({
  activeDate: row.activeDate,
  date: row.date,
  endDate: row.endDate,
  harness: row.harness,
  model: row.model,
  models: row.models ?? [],
  name: row.name,
  project: row.project,
  provider: row.provider,
  sourcePath: source.sourcePath ?? source.artifactPath ?? null,
  tokenTotal: row.tokenTotal,
  vcs: source.vcs ?? null,
});

const legacyIdentityParts = (row: SerializedUsageRow, source: SerializedMergeRow['source']) => ({
  activeDate: row.activeDate,
  date: row.date,
  endDate: row.endDate,
  harness: row.harness,
  model: row.model,
  models: row.models ?? [],
  name: row.name,
  project: row.project,
  provider: row.provider,
  sourcePath: source.sourcePath ?? source.artifactPath ?? null,
  tokenTotal: row.tokenTotal,
});

// Stable identity for rows without a `sourceSessionId` (e.g. Cursor CSV-reconciled daily rows).
// Excludes volatile fields (`tokenTotal`, `date`, `endDate`) that grow as a session/day accumulates,
// so the same logical row keeps the same `rowKey` across re-collection and is updated rather than
// duplicated. `identityParts`/`sourceFingerprint` stays content-based for provenance.
const stableIdentityParts = (row: SerializedUsageRow, source: SerializedMergeRow['source']) => ({
  activeDate: row.activeDate,
  harness: row.harness,
  model: row.model,
  models: row.models ?? [],
  name: row.name,
  project: row.project,
  provider: row.provider,
  sourcePath: source.sourcePath ?? source.artifactPath ?? null,
});

export const mergeRowIdentity = (row: SerializedUsageRow, source: SerializedMergeRow['source']): MergeRowIdentity => {
  const sourceFingerprint = usageContentHash(identityParts(row, source));
  const sourceId = source.sourceSessionId ?? usageContentHash(stableIdentityParts(row, source));
  return {
    sourceFingerprint,
    rowKey: ['v1', source.machineId, source.harnessKey, sourceId].join(':'),
  };
};

const legacyMergeRowIdentity = (row: SerializedUsageRow, source: SerializedMergeRow['source']): MergeRowIdentity => ({
  rowKey: mergeRowIdentity(row, source).rowKey,
  sourceFingerprint: usageContentHash(legacyIdentityParts(row, source)),
});

export const toSerializedMergeRow = (
  row: UsageRowWithOptionalSource,
  machine: UsageMachine,
  status: UsageRowStatus = 'active',
): SerializedMergeRow => {
  const serialized = serializeUsageRow(row);
  const source = serialized.source;
  const mergeSource = {
    harnessKey: source?.harnessKey ?? row.harness.toLowerCase(),
    ...(source?.launchMode === undefined ? {} : { launchMode: source.launchMode }),
    sourceSessionId: source?.sourceSessionId ?? null,
    ...(source?.delegatedSessions === undefined ? {} : { delegatedSessions: source.delegatedSessions }),
    ...(source?.parentSourceSessionId === undefined ? {} : { parentSourceSessionId: source.parentSourceSessionId }),
    ...(source?.rootSourceSessionId === undefined ? {} : { rootSourceSessionId: source.rootSourceSessionId }),
    ...(source?.sourcePath === undefined ? {} : { sourcePath: source.sourcePath }),
    ...(source?.artifactPath === undefined ? {} : { artifactPath: source.artifactPath }),
    ...(source?.vcs === undefined ? {} : { vcs: source.vcs }),
    machineId: machine.id,
    machineLabel: machine.label,
  };
  const identity = mergeRowIdentity(serialized, mergeSource);
  return {
    ...serialized,
    source: mergeSource,
    ...identity,
    contentHash: usageContentHash({
      ...serialized,
      source: mergeSource,
      rowKey: identity.rowKey,
      sourceFingerprint: identity.sourceFingerprint,
      status,
    }),
    status,
  };
};

export const createUsageMergeBundle = (input: {
  machine: UsageMachine;
  rows: UsageRowWithOptionalSource[];
  /** Parallel to `rows`: each row's stored status, so retired and superseded rows travel. Default `active`. */
  statuses?: readonly UsageRowStatus[];
  generatedAt?: Date;
  warnings?: UsageReportWarning[];
}): UsageMergeBundle => {
  assertPortableUsageRowCount(input.rows, 'Usage merge bundle');
  const { statuses } = input;
  if (statuses !== undefined && statuses.length !== input.rows.length) {
    throw new Error('Usage merge bundle rows and statuses must have the same length.');
  }
  return {
    version: USAGE_MERGE_BUNDLE_VERSION,
    machine: input.machine,
    generatedAt: (input.generatedAt ?? new Date()).toISOString(),
    rows: input.rows.map((row, index) => toSerializedMergeRow(row, input.machine, statuses?.[index] ?? 'active')),
    warnings: input.warnings ?? [],
  };
};

const isSerializedMergeRowForVersion = (
  value: unknown,
  version: 1 | 2 | typeof USAGE_MERGE_BUNDLE_VERSION,
): value is SerializedMergeRow => {
  if (!(isRecord(value) && hasMergeRowShape(value) && hasValidSerializedUsageDerivedFields(value))) {
    return false;
  }

  const identity =
    version === USAGE_MERGE_BUNDLE_VERSION
      ? mergeRowIdentity(value, value.source)
      : legacyMergeRowIdentity(value, value.source);
  if (value.rowKey !== identity.rowKey || value.sourceFingerprint !== identity.sourceFingerprint) {
    return false;
  }
  const { contentHash, ...content } = value;
  return contentHash === usageContentHash(content);
};

export const isSerializedMergeRow = (value: unknown): value is SerializedMergeRow =>
  isSerializedMergeRowForVersion(value, USAGE_MERGE_BUNDLE_VERSION);

const migrateLegacyMergeRow = (row: SerializedMergeRow): SerializedMergeRow => {
  const identity = mergeRowIdentity(row, row.source);
  const { contentHash: _legacyContentHash, sourceFingerprint: _legacySourceFingerprint, ...legacyContent } = row;
  const content = {
    ...legacyContent,
    rowKey: identity.rowKey,
    sourceFingerprint: identity.sourceFingerprint,
  };
  return { ...content, contentHash: usageContentHash(content) };
};

export const migrateLegacySerializedMergeRow = (
  value: unknown,
): { legacy: SerializedMergeRow; row: SerializedMergeRow } | null => {
  if (!isSerializedMergeRowForVersion(value, LEGACY_USAGE_MERGE_BUNDLE_VERSION_V2) || value.source.vcs !== undefined) {
    return null;
  }
  return { legacy: value, row: migrateLegacyMergeRow(value) };
};

export const parseSerializedMergeRow = (value: unknown): SerializedMergeRow => {
  if (!isSerializedMergeRow(value)) {
    throw new Error('Usage merge bundle contains an invalid row');
  }
  return value;
};

type MergeBundleVersion = 1 | 2 | typeof USAGE_MERGE_BUNDLE_VERSION;

const MERGE_BUNDLE_VERSIONS: readonly MergeBundleVersion[] = [
  LEGACY_USAGE_MERGE_BUNDLE_VERSION,
  LEGACY_USAGE_MERGE_BUNDLE_VERSION_V2,
  USAGE_MERGE_BUNDLE_VERSION,
];

const isMergeBundleVersion = (value: unknown): value is MergeBundleVersion =>
  MERGE_BUNDLE_VERSIONS.some((version) => version === value);

const unsupportedMergeBundleVersion = 'Unsupported usage merge bundle version';
const unknownMergeBundleFields = 'Usage merge bundle contains unknown fields';
const invalidMergeBundleRows = 'Usage merge bundle contains invalid rows';

/** Reads the version alone (plan 148 decision 4), every other key ignored. */
const MergeBundleVersionProbe = Schema.Struct({ version: Schema.Unknown });

/**
 * The fields checked before any row, in the order their faults are reported. The values that other modules
 * share a guard for are that guard, embedded as is; `warnings` is judged after the rows, so it is read here
 * only as present or absent.
 */
const MergeBundleHead = Schema.Struct({
  version: Schema.Literals(MERGE_BUNDLE_VERSIONS),
  machine: Schema.declare(isUsageMachine),
  generatedAt: Schema.declare(isStrictIsoTimestamp),
  rows: Schema.Array(Schema.Unknown),
  warnings: Schema.optionalKey(Schema.Unknown),
});

const mergeBundleHeadFaults: readonly (readonly [field: string, message: string])[] = [
  ['version', unsupportedMergeBundleVersion],
  ['machine', 'Usage merge bundle missing machine'],
  ['generatedAt', 'Usage merge bundle contains an invalid generatedAt'],
  ['rows', invalidMergeBundleRows],
];

const MergeBundleWarnings = Schema.Struct({ warnings: Schema.declare(isUsageReportWarnings) });

/**
 * The message of a refused head: an unknown key first, then the first faulty field in the order above. Every
 * issue sits at one top-level key, since each field is a literal, an opaque guard or an array of anything.
 */
const mergeBundleHeadFailure = (issues: readonly BoundaryIssue[]): string => {
  const paths = new Set(issues.map((issue) => issue.path));
  if ([...paths].some((path) => !BUNDLE_KEYS.has(path))) {
    return unknownMergeBundleFields;
  }
  return mergeBundleHeadFaults.find(([field]) => paths.has(field))?.[1] ?? unknownMergeBundleFields;
};

/** The object and version checks that come before the structure: a present, unsupported version is reported alone. */
const assertMergeBundleObjectAndVersion = (value: unknown): void => {
  const probe = decodeForeign(MergeBundleVersionProbe)(value);
  if (Result.isFailure(probe) && probe.failure.some((issue) => issue.path === '')) {
    throw new Error('Usage merge bundle must be an object');
  }
  if (Result.isSuccess(probe) && probe.success.version !== undefined && !isMergeBundleVersion(probe.success.version)) {
    throw new Error(unsupportedMergeBundleVersion);
  }
};

/** Legacy bundles predate model segments (version 1) and VCS context (versions 1 and 2), checked before any row. */
const assertLegacyRowsCarryNoNewerFields = (version: MergeBundleVersion, rows: readonly unknown[]): void => {
  if (
    version === LEGACY_USAGE_MERGE_BUNDLE_VERSION &&
    rows.some((row) => isRecord(row) && row.modelSegments !== undefined)
  ) {
    throw new Error('Usage merge bundle legacy v1 rows cannot contain modelSegments');
  }
  if (
    version !== USAGE_MERGE_BUNDLE_VERSION &&
    rows.some((row) => isRecord(row) && isRecord(row.source) && row.source.vcs !== undefined)
  ) {
    throw new Error(`Usage merge bundle legacy v${version} rows cannot contain source.vcs`);
  }
};

const assertRowsCarryBundleMachine = (rows: readonly SerializedMergeRow[], machine: UsageMachine): void => {
  for (const row of rows) {
    if (row.source.machineId !== machine.id) {
      throw new Error('Usage merge bundle row machineId does not match bundle machine');
    }
    if (row.source.machineLabel !== machine.label) {
      throw new Error('Usage merge bundle row machineLabel does not match bundle machine');
    }
  }
};

/**
 * Version first, then the head (unknown keys, version, machine, generatedAt, rows), the row bound, the legacy
 * rules, each row with its version's guard, the warnings and the row machine provenance. The schemas only
 * decide: the bundle returned is built over the original machine, rows and warnings.
 */
export const parseUsageMergeBundleValue = (value: unknown): UsageMergeBundle => {
  assertMergeBundleObjectAndVersion(value);
  const head = decodeOwned(MergeBundleHead)(value);
  if (Result.isFailure(head)) {
    throw new Error(mergeBundleHeadFailure(head.failure));
  }
  const { version, machine, generatedAt, rows: candidateRows, ...sections } = head.success;
  assertPortableUsageRowCount(candidateRows, 'Usage merge bundle');
  assertLegacyRowsCarryNoNewerFields(version, candidateRows);
  const rows = candidateRows.map((row) => {
    if (!isSerializedMergeRowForVersion(row, version)) {
      throw new Error(invalidMergeBundleRows);
    }
    return row;
  });
  const warnings = decodeOwned(MergeBundleWarnings)(sections);
  if (Result.isFailure(warnings)) {
    throw new Error('Usage merge bundle contains invalid warnings');
  }
  assertRowsCarryBundleMachine(rows, machine);
  return {
    version: USAGE_MERGE_BUNDLE_VERSION,
    machine,
    generatedAt,
    rows: version === USAGE_MERGE_BUNDLE_VERSION ? rows : rows.map((row) => migrateLegacyMergeRow(row)),
    warnings: warnings.success.warnings,
  };
};

export const parseUsageMergeBundle = (text: string): UsageMergeBundle => {
  assertPortableUsageByteLength(text, 'Usage merge bundle');
  assertPortableUsageTopLevelRowsPreflight(text, 'Usage merge bundle');
  return parseUsageMergeBundleValue(JSON.parse(text) as unknown);
};

export const serializeUsageMergeBundle = (bundle: UsageMergeBundle, maxBytes = MAX_PORTABLE_USAGE_BYTES): string => {
  const validated = parseUsageMergeBundleValue(bundle);
  const text = `${JSON.stringify(validated, null, 2)}\n`;
  assertPortableUsageByteLength(text, 'Usage merge bundle', maxBytes);
  return text;
};

export const deserializeMergeRow = (row: SerializedMergeRow): CollectedUsageRow => ({
  date: row.date ? new Date(row.date) : null,
  endDate: row.endDate ? new Date(row.endDate) : null,
  harness: row.harness,
  provider: row.provider,
  name: row.name,
  ...(row.origin === undefined ? {} : { origin: row.origin }),
  ...(row.originProvenance === undefined ? {} : { originProvenance: row.originProvenance }),
  model: row.model,
  ...(row.modelSegments === undefined ? {} : { modelSegments: row.modelSegments }),
  ...(row.models === undefined ? {} : { models: row.models }),
  project: row.project,
  tokIn: row.tokIn,
  tokOut: row.tokOut,
  tokCr: row.tokCr,
  tokCw: row.tokCw,
  costActual: row.costActual,
  ...(row.costQuota === undefined ? {} : { costQuota: row.costQuota }),
  costApprox: row.costApprox,
  costKnown: row.costKnown,
  calls: row.calls,
  durationMs: row.durationMs,
  turns: row.turns,
  tools: row.tools,
  linesAdded: row.linesAdded,
  linesDeleted: row.linesDeleted,
  ...(row.rtkSavedTokens === undefined ? {} : { rtkSavedTokens: row.rtkSavedTokens }),
  ...(row.rtkInputTokens === undefined ? {} : { rtkInputTokens: row.rtkInputTokens }),
  ...(row.rtkOutputTokens === undefined ? {} : { rtkOutputTokens: row.rtkOutputTokens }),
  ...(row.rtkCommandCount === undefined ? {} : { rtkCommandCount: row.rtkCommandCount }),
  ...(row.subagent === undefined ? {} : { subagent: row.subagent }),
  ...(row.partial === undefined ? {} : { partial: row.partial }),
  ...(row.usageUnavailable === undefined ? {} : { usageUnavailable: row.usageUnavailable }),
  ...(row.ambiguous === undefined ? {} : { ambiguous: row.ambiguous }),
  ...(row.titleSource === undefined ? {} : { titleSource: row.titleSource }),
  source: row.source,
});
