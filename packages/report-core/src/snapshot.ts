import * as Result from 'effect/Result';
import * as Schema from 'effect/Schema';
import { parseReportDatasets, type ReportDatasets, withoutRetiredCursorFacet } from './datasets';
import { assertPortableUsageByteLength, assertPortableUsageRowCount, MAX_PORTABLE_USAGE_BYTES } from './portable-usage';
import { mergeProviderStatusDatasets, type ProviderStatusDataset, parseProviderStatusDataset } from './provider-status';
import { type SerializedUsageRow, serializeUsageRow, type UsageReportWarning } from './report-data';
import { type BoundaryIssue, decodeForeign, decodeOwned } from './schema-boundary';
import { isSerializedUsageRowWithSource } from './serialized-usage-row-schema';
import {
  isJsonSafeObject,
  isStrictIsoTimestamp,
  isUsageMachine,
  isUsageReportWarnings,
} from './serialized-usage-validation';
import type { CollectedUsageRow, UsageRowSource, UsageRowWithOptionalSource } from './types';
import { usageRowTokenTotal } from './usage-row';

const LEGACY_USAGE_SNAPSHOT_SCHEMA_VERSION = 1 as const;
const LEGACY_USAGE_SNAPSHOT_SCHEMA_VERSION_V2 = 2 as const;
export const USAGE_SNAPSHOT_SCHEMA_VERSION = 3 as const;
// Manual merge is measured and supported through 50,000 rows. Keeping the file
// format at that same boundary bounds validation work without truncating history.

const SNAPSHOT_KEYS = new Set([
  'datasets',
  'facets',
  'generatedAt',
  'machine',
  'rows',
  'schemaVersion',
  'snapshotId',
  'source',
  'warnings',
]);

export interface UsageMachine {
  id: string;
  label: string;
}

export interface UsageSnapshotSource {
  appVersion: string | null;
  hostname?: string;
  platform: 'macos' | 'linux' | 'windows';
}

export interface SnapshotUsageRow extends SerializedUsageRow {
  source: UsageRowSource & {
    machineId: string;
    machineLabel: string;
  };
}

export interface UsageSnapshot {
  datasets?: ReportDatasets;
  facets?: Record<string, unknown>;
  generatedAt: string;
  machine: UsageMachine;
  rows: SnapshotUsageRow[];
  schemaVersion: typeof USAGE_SNAPSHOT_SCHEMA_VERSION;
  snapshotId: string;
  source: UsageSnapshotSource;
  warnings?: UsageReportWarning[];
}

export interface SnapshotMergeWarning extends UsageReportWarning {
  key?: string;
  message: string;
}

export interface SnapshotMergeResult {
  datasets?: ReportDatasets;
  duplicatesDropped: number;
  rows: CollectedUsageRow[];
  warnings: SnapshotMergeWarning[];
}

/** Maps a Node platform name, read by the caller, to the platform a snapshot records. */
export const snapshotPlatform = (nodePlatform: string): UsageSnapshotSource['platform'] => {
  switch (nodePlatform) {
    case 'darwin':
      return 'macos';
    case 'win32':
      return 'windows';
    default:
      return 'linux';
  }
};

export const createUsageSnapshot = (input: {
  machine: UsageMachine;
  rows: UsageRowWithOptionalSource[];
  generatedAt?: Date;
  appVersion?: string | null;
  warnings?: UsageReportWarning[];
  facets?: Record<string, unknown>;
  datasets?: ReportDatasets;
  /** Host facts read by the caller: report-core reads no host state. */
  source: { platform: UsageSnapshotSource['platform']; hostname: string };
}): UsageSnapshot => {
  assertPortableUsageRowCount(input.rows, 'Snapshot');
  const generatedAt = input.generatedAt ?? new Date();
  const datasets = parseReportDatasets(input.datasets);
  const facets = withoutRetiredCursorFacet(input.facets);
  return {
    schemaVersion: USAGE_SNAPSHOT_SCHEMA_VERSION,
    snapshotId: crypto.randomUUID(),
    generatedAt: generatedAt.toISOString(),
    machine: input.machine,
    source: {
      appVersion: input.appVersion ?? null,
      platform: input.source.platform,
      hostname: input.source.hostname,
    },
    rows: input.rows.map((row) => toSnapshotRow(row, input.machine)),
    ...(input.warnings?.length ? { warnings: input.warnings } : {}),
    ...(datasets && Object.keys(datasets).length ? { datasets } : {}),
    ...(facets && Object.keys(facets).length ? { facets } : {}),
  };
};

const toSnapshotRow = (row: UsageRowWithOptionalSource, machine: UsageMachine): SnapshotUsageRow => {
  const source = row.source;
  return {
    ...serializeUsageRow(row),
    source: {
      ...(source?.artifactPath === undefined ? {} : { artifactPath: source.artifactPath }),
      ...(source?.delegatedSessions === undefined ? {} : { delegatedSessions: source.delegatedSessions }),
      harnessKey: source?.harnessKey ?? row.harness.toLowerCase(),
      ...(source?.launchMode === undefined ? {} : { launchMode: source.launchMode }),
      sourceSessionId: source?.sourceSessionId ?? null,
      ...(source?.parentSourceSessionId === undefined ? {} : { parentSourceSessionId: source.parentSourceSessionId }),
      ...(source?.rootSourceSessionId === undefined ? {} : { rootSourceSessionId: source.rootSourceSessionId }),
      ...(source?.sourcePath === undefined ? {} : { sourcePath: source.sourcePath }),
      ...(source?.vcs === undefined ? {} : { vcs: source.vcs }),
      machineId: machine.id,
      machineLabel: machine.label,
    },
  };
};

type SnapshotSchemaVersion = 1 | 2 | typeof USAGE_SNAPSHOT_SCHEMA_VERSION;

const SNAPSHOT_SCHEMA_VERSIONS: readonly SnapshotSchemaVersion[] = [
  LEGACY_USAGE_SNAPSHOT_SCHEMA_VERSION,
  LEGACY_USAGE_SNAPSHOT_SCHEMA_VERSION_V2,
  USAGE_SNAPSHOT_SCHEMA_VERSION,
];

const isSnapshotSchemaVersion = (value: unknown): value is SnapshotSchemaVersion =>
  SNAPSHOT_SCHEMA_VERSIONS.some((version) => version === value);

const unsupportedSnapshotSchemaVersion = 'Unsupported snapshot schemaVersion';
const unknownSnapshotFields = 'Snapshot contains unknown fields';

/** Reads the schema version alone (plan 148 decision 4), every other key ignored. */
const SnapshotVersionProbe = Schema.Struct({ schemaVersion: Schema.Unknown });

/** The snapshot source: exact keys, an application version that is null or not empty. */
const UsageSnapshotSourceSchema = Schema.Struct({
  appVersion: Schema.NullOr(Schema.String.check(Schema.isMinLength(1))),
  hostname: Schema.optional(Schema.String),
  platform: Schema.Literals(['macos', 'linux', 'windows']),
});

/** A yes or no on the source: the snapshot keeps the original object, never a decoded copy (key order kept). */
const isUsageSnapshotSource = (value: unknown): value is UsageSnapshotSource =>
  Result.isSuccess(decodeOwned(UsageSnapshotSourceSchema)(value));

const isSnapshotRow = (value: unknown): value is SnapshotUsageRow => isSerializedUsageRowWithSource(value);

/** JSON-safe datasets whose provider status, when present, is one `parseProviderStatusDataset` accepts. */
const isUsageSnapshotDatasets = (value: unknown): value is ReportDatasets =>
  isJsonSafeObject(value) &&
  (value.providerStatus === undefined || parseProviderStatusDataset(value.providerStatus) !== null);

/**
 * The fields checked before any row, in the order their faults are reported. The values that other modules
 * share a guard for are that guard, embedded as is; the sections judged after the rows are read here only as
 * present or absent.
 */
const SnapshotHead = Schema.Struct({
  schemaVersion: Schema.Literals(SNAPSHOT_SCHEMA_VERSIONS),
  snapshotId: Schema.String.check(Schema.isMinLength(1)),
  generatedAt: Schema.declare(isStrictIsoTimestamp),
  machine: Schema.declare(isUsageMachine),
  source: Schema.declare(isUsageSnapshotSource),
  rows: Schema.Array(Schema.Unknown),
  warnings: Schema.optionalKey(Schema.Unknown),
  datasets: Schema.optionalKey(Schema.Unknown),
  facets: Schema.optionalKey(Schema.Unknown),
});

const snapshotHeadFaults: readonly (readonly [field: string, message: string])[] = [
  ['schemaVersion', unsupportedSnapshotSchemaVersion],
  ['snapshotId', 'Snapshot missing snapshotId'],
  ['generatedAt', 'Snapshot contains an invalid generatedAt'],
  ['machine', 'Snapshot missing machine'],
  ['source', 'Snapshot contains an invalid source'],
  ['rows', 'Snapshot missing rows'],
];

/** The optional sections, judged after the rows, in the order their faults are reported. */
const SnapshotSections = Schema.Struct({
  warnings: Schema.optionalKey(Schema.declare(isUsageReportWarnings)),
  datasets: Schema.optionalKey(Schema.declare(isUsageSnapshotDatasets)),
  facets: Schema.optionalKey(Schema.declare(isJsonSafeObject)),
});

const snapshotSectionFaults: readonly (readonly [field: string, message: string])[] = [
  ['warnings', 'Snapshot contains invalid warnings'],
  ['datasets', 'Snapshot contains invalid datasets'],
  ['facets', 'Snapshot contains invalid facets'],
];

/**
 * The message of a refused part: an unknown key first, then the first faulty field in the order given. Every
 * issue sits at one top-level key, since each field is a literal, a string, an opaque guard or an array of
 * anything.
 */
const snapshotFailure = (
  issues: readonly BoundaryIssue[],
  faults: readonly (readonly [field: string, message: string])[],
): string => {
  const paths = new Set(issues.map((issue) => issue.path));
  if ([...paths].some((path) => !SNAPSHOT_KEYS.has(path))) {
    return unknownSnapshotFields;
  }
  return faults.find(([field]) => paths.has(field))?.[1] ?? unknownSnapshotFields;
};

/** The object and version checks that come before the structure: a present, unsupported version is reported alone. */
const assertSnapshotObjectAndVersion = (value: unknown): void => {
  const probe = decodeForeign(SnapshotVersionProbe)(value);
  if (Result.isFailure(probe) && probe.failure.some((issue) => issue.path === '')) {
    throw new Error('Snapshot must be an object');
  }
  if (
    Result.isSuccess(probe) &&
    probe.success.schemaVersion !== undefined &&
    !isSnapshotSchemaVersion(probe.success.schemaVersion)
  ) {
    throw new Error(unsupportedSnapshotSchemaVersion);
  }
};

/** Each row through E1's snapshot-row guard, then the legacy rules (version 1 predates model segments, 1 and 2 VCS). */
const snapshotRowsOf = (schemaVersion: SnapshotSchemaVersion, candidates: readonly unknown[]): SnapshotUsageRow[] => {
  assertPortableUsageRowCount(candidates, 'Snapshot');
  const rows: SnapshotUsageRow[] = [];
  for (const row of candidates) {
    if (!isSnapshotRow(row)) {
      throw new Error('Snapshot contains invalid row');
    }
    rows.push(row);
  }
  if (schemaVersion === LEGACY_USAGE_SNAPSHOT_SCHEMA_VERSION && rows.some((row) => row.modelSegments !== undefined)) {
    throw new Error('Snapshot legacy v1 rows cannot contain modelSegments');
  }
  if (schemaVersion !== USAGE_SNAPSHOT_SCHEMA_VERSION && rows.some((row) => row.source.vcs !== undefined)) {
    throw new Error(`Snapshot legacy v${schemaVersion} rows cannot contain source.vcs`);
  }
  return rows;
};

const assertRowsCarrySnapshotMachine = (rows: readonly SnapshotUsageRow[], machine: UsageMachine): void => {
  for (const row of rows) {
    if (row.source.machineId !== machine.id) {
      throw new Error('Snapshot row machineId does not match snapshot machine');
    }
    if (row.source.machineLabel !== machine.label) {
      throw new Error('Snapshot row machineLabel does not match snapshot machine');
    }
  }
};

/**
 * Version first, then the head (unknown keys, schema version, snapshot id, generatedAt, machine, source, rows),
 * the row bound, each row, the legacy rules, the row machine provenance and the optional sections, in the
 * order the hand checks ran. The schemas only decide: the snapshot returned is built over the original values.
 */
export const parseUsageSnapshot = (text: string): UsageSnapshot => {
  assertPortableUsageByteLength(text, 'Snapshot');
  const value = JSON.parse(text) as unknown;
  assertSnapshotObjectAndVersion(value);
  const head = decodeOwned(SnapshotHead)(value);
  if (Result.isFailure(head)) {
    throw new Error(snapshotFailure(head.failure, snapshotHeadFaults));
  }
  const {
    schemaVersion,
    snapshotId,
    generatedAt,
    machine,
    source,
    rows: candidates,
    ...candidateSections
  } = head.success;
  const rows = snapshotRowsOf(schemaVersion, candidates);
  assertRowsCarrySnapshotMachine(rows, machine);
  const decodedSections = decodeOwned(SnapshotSections)(candidateSections);
  if (Result.isFailure(decodedSections)) {
    throw new Error(snapshotFailure(decodedSections.failure, snapshotSectionFaults));
  }
  const sections = decodedSections.success;
  const datasets = parseReportDatasets(sections.datasets);
  const facets = withoutRetiredCursorFacet(sections.facets);
  return {
    schemaVersion: USAGE_SNAPSHOT_SCHEMA_VERSION,
    snapshotId,
    generatedAt,
    machine,
    source,
    rows,
    ...(sections.warnings === undefined ? {} : { warnings: sections.warnings }),
    ...(datasets === undefined ? {} : { datasets }),
    ...(facets === undefined ? {} : { facets }),
  };
};

export const serializeUsageSnapshot = (snapshot: UsageSnapshot, maxBytes = MAX_PORTABLE_USAGE_BYTES): string => {
  const validated = parseUsageSnapshot(JSON.stringify(snapshot));
  const text = `${JSON.stringify(validated, null, 2)}\n`;
  assertPortableUsageByteLength(text, 'Snapshot', maxBytes);
  return text;
};

interface SnapshotDatasets {
  readonly byKey: Map<string, { generatedAt: number; value: unknown }>;
  readonly providerStatus: ProviderStatusDataset[];
}

const addSnapshotDatasets = (target: SnapshotDatasets, input: ReportDatasets | undefined, generatedAt: number) => {
  const datasets = parseReportDatasets(input);
  const providerStatus = parseProviderStatusDataset(datasets?.providerStatus);
  if (providerStatus) {
    target.providerStatus.push(providerStatus);
  }
  for (const [key, value] of Object.entries(datasets ?? {})) {
    if (key === 'providerStatus') {
      continue;
    }
    const existing = target.byKey.get(key);
    if (!existing || generatedAt >= existing.generatedAt) {
      target.byKey.set(key, { generatedAt, value });
    }
  }
};

const mergedSnapshotDatasets = (input: SnapshotDatasets): ReportDatasets => {
  const datasets: ReportDatasets = {};
  for (const [key, { value }] of input.byKey) {
    datasets[key] = value;
  }
  const providerStatus = mergeProviderStatusDatasets(input.providerStatus);
  if (providerStatus) {
    datasets.providerStatus = providerStatus;
  }
  return datasets;
};

/** The index identifies the winning input in this call only. It never comes from a serialized row. */
export const mergeUsageSnapshotsWithProvenance = (snapshots: readonly UsageSnapshot[]) => {
  const byKey = new Map<string, { snapshotIndex: number; generatedAt: number; row: SnapshotUsageRow }>();
  const warnings: SnapshotMergeWarning[] = [];
  const snapshotDatasets: SnapshotDatasets = { byKey: new Map(), providerStatus: [] };
  let duplicatesDropped = 0;

  for (const [snapshotIndex, snapshot] of snapshots.entries()) {
    const generatedAt = new Date(snapshot.generatedAt).getTime();
    addSnapshotDatasets(snapshotDatasets, snapshot.datasets, generatedAt);
    if (snapshot.warnings?.length) {
      warnings.push(...snapshot.warnings);
    }
    for (const row of snapshot.rows) {
      const key = usageSnapshotRowDedupeKey(row);
      const existing = byKey.get(key);
      if (existing) {
        duplicatesDropped++;
        if (JSON.stringify(existing.row) !== JSON.stringify(row)) {
          warnings.push({
            operation: 'mergeUsageSnapshots',
            message: 'Duplicate source row differs; kept newest snapshot row',
            key,
          });
        }
      }
      if (!existing || generatedAt >= existing.generatedAt) {
        byKey.set(key, { snapshotIndex, generatedAt, row });
      }
    }
  }

  const datasets = mergedSnapshotDatasets(snapshotDatasets);
  return {
    winners: Array.from(byKey.values(), ({ row, snapshotIndex }) => ({
      row: deserializeSnapshotRow(row),
      snapshotIndex,
    })),
    warnings,
    duplicatesDropped,
    ...(Object.keys(datasets).length ? { datasets } : {}),
  };
};

export const mergeUsageSnapshots = (snapshots: UsageSnapshot[]): SnapshotMergeResult => {
  const { winners, ...summary } = mergeUsageSnapshotsWithProvenance(snapshots);
  return { rows: winners.map(({ row }) => row), ...summary };
};

export const deserializeSnapshotRow = (row: SnapshotUsageRow): CollectedUsageRow => ({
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

export const usageSnapshotRowDedupeKey = (row: SnapshotUsageRow) => {
  const sessionId = row.source.sourceSessionId;
  if (sessionId) {
    return [row.source.machineId, row.source.harnessKey, sessionId].join('|');
  }
  return [
    row.source.machineId,
    row.harness,
    row.activeDate ?? row.date ?? '',
    row.model,
    row.models?.join('+') ?? '',
    row.project,
    row.name,
    row.tokenTotal,
  ].join('|');
};

export const sourceLabel = (row: UsageRowWithOptionalSource) => row.source?.machineLabel ?? '';

export const rowTokenTotal = usageRowTokenTotal;
