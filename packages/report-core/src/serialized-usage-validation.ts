import * as Schema from 'effect/Schema';
import { isRecord } from './datasets';
import type { SerializedUsageRow, UsageReportWarning } from './report-data';
import { storedGuard } from './schema-boundary';
import { isSessionVcsContext } from './session-vcs';
import {
  isOriginProvenanceKind,
  isSessionOrigin,
  originProvenanceKinds,
  sessionOrigins,
  type UsageRowSource,
} from './types';
import { MAX_USAGE_MODEL_SEGMENTS } from './usage-row';

type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

export type SerializedUsageRowSource = UsageRowSource & {
  machineId: string;
  machineLabel: string;
};

export type SerializedUsageRowWithSource = SerializedUsageRow & {
  source: SerializedUsageRowSource;
};

export const SERIALIZED_USAGE_ROW_KEYS: ReadonlySet<string> = new Set([
  'activeDate',
  'ambiguous',
  'calls',
  'costActual',
  'costApprox',
  'costKnown',
  'costQuota',
  'date',
  'durationMs',
  'endDate',
  'freshTokens',
  'harness',
  'lineDelta',
  'linesAdded',
  'linesDeleted',
  'model',
  'modelSegments',
  'models',
  'name',
  'origin',
  'originProvenance',
  'partial',
  'project',
  'projectGroupId',
  'projectSourceId',
  'provider',
  'rawProject',
  'rtkCommandCount',
  'rtkInputTokens',
  'rtkOutputTokens',
  'rtkSavedTokens',
  'sessionLabel',
  'source',
  'subagent',
  'titleSource',
  'tokCr',
  'tokCw',
  'tokIn',
  'tokOut',
  'tokenTotal',
  'tools',
  'turns',
  'usageUnavailable',
]);

const MACHINE_KEYS = new Set(['id', 'label']);
const SERIALIZED_SOURCE_KEYS = new Set([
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
]);
const WARNING_KEYS = new Set([
  'groupId',
  'groupName',
  'harness',
  'message',
  'operation',
  'path',
  'reason',
  'selectors',
  'sql',
]);
const PROJECT_SOURCE_SELECTOR_KEYS = new Set(['gitRemote', 'machineId', 'project', 'sourcePath']);
const PROJECT_GROUPING_WARNING_REASONS = new Set([
  'broad-selector',
  'legacy-alias',
  'partial-group',
  'unmatched-group',
]);
const MODEL_SEGMENT_KEYS = new Set(['costApprox', 'costKnown', 'model', 'tokCr', 'tokCw', 'tokIn', 'tokOut']);
const DELEGATED_SESSION_KEYS = new Set(['harness', 'sourceSessionId']);

export const hasOnlyKeys = (value: Record<string, unknown>, keys: ReadonlySet<string>): boolean =>
  Object.keys(value).every((key) => keys.has(key));

const isFiniteNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

const isNonNegativeFiniteNumber = (value: unknown): value is number => isFiniteNumber(value) && value >= 0;

const isNonNegativeSafeInteger = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0;

const isNullableNonNegativeFiniteNumber = (value: unknown): value is number | null =>
  value === null || isNonNegativeFiniteNumber(value);

const isNullableNonNegativeSafeInteger = (value: unknown): value is number | null =>
  value === null || isNonNegativeSafeInteger(value);

const isOptionalNonNegativeSafeInteger = (value: unknown): boolean =>
  value === undefined || isNonNegativeSafeInteger(value);

const isOptionalNullableNonNegativeFiniteNumber = (value: unknown): boolean =>
  value === undefined || isNullableNonNegativeFiniteNumber(value);

const isOptionalBoolean = (value: unknown): boolean => value === undefined || typeof value === 'boolean';

const isOptionalString = (value: unknown): boolean => value === undefined || typeof value === 'string';

export const isStrictIsoTimestamp = (value: unknown): value is string => {
  if (typeof value !== 'string') {
    return false;
  }
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString() === value;
};

const isNullableIsoTimestamp = (value: unknown): value is string | null =>
  value === null || isStrictIsoTimestamp(value);

export const isUsageMachine = (value: unknown): value is { id: string; label: string } => {
  if (!isRecord(value)) {
    return false;
  }
  return (
    hasOnlyKeys(value, MACHINE_KEYS) &&
    typeof value.id === 'string' &&
    value.id.length > 0 &&
    typeof value.label === 'string'
  );
};

const hasValidSerializedSourceFields = (value: unknown): value is Record<string, unknown> => {
  if (!isRecord(value)) {
    return false;
  }
  return (
    hasOnlyKeys(value, SERIALIZED_SOURCE_KEYS) &&
    (value.artifactPath === undefined || value.artifactPath === null || typeof value.artifactPath === 'string') &&
    typeof value.harnessKey === 'string' &&
    value.harnessKey.length > 0 &&
    (value.launchMode === undefined || value.launchMode === 'exec' || value.launchMode === 'interactive') &&
    (value.sourceSessionId === null || typeof value.sourceSessionId === 'string') &&
    (value.parentSourceSessionId === undefined ||
      value.parentSourceSessionId === null ||
      typeof value.parentSourceSessionId === 'string') &&
    (value.rootSourceSessionId === undefined ||
      value.rootSourceSessionId === null ||
      typeof value.rootSourceSessionId === 'string') &&
    (value.sourcePath === undefined || value.sourcePath === null || typeof value.sourcePath === 'string') &&
    typeof value.machineId === 'string' &&
    value.machineId.length > 0 &&
    typeof value.machineLabel === 'string' &&
    (value.vcs === undefined || isSessionVcsContext(value.vcs))
  );
};

export type SerializedUsageRowSourceValidationReason = 'invalid-source' | 'invalid-delegated-sessions';

/** Keep historical source fields readable; delegation bounds belong to the producer. */
export const serializedUsageRowSourceValidationReason = (
  value: unknown,
): SerializedUsageRowSourceValidationReason | null => {
  if (!hasValidSerializedSourceFields(value)) {
    return 'invalid-source';
  }
  if (
    value.delegatedSessions !== undefined &&
    !(
      Array.isArray(value.delegatedSessions) &&
      value.delegatedSessions.every(
        (session) =>
          isRecord(session) &&
          hasOnlyKeys(session, DELEGATED_SESSION_KEYS) &&
          session.harness === 'codex' &&
          typeof session.sourceSessionId === 'string',
      )
    )
  ) {
    return 'invalid-delegated-sessions';
  }
  return null;
};

export const isSerializedUsageRowSource = (value: unknown): value is SerializedUsageRowSource =>
  serializedUsageRowSourceValidationReason(value) === null;

const isProjectSourceSelector = (value: unknown): boolean =>
  isRecord(value) &&
  hasOnlyKeys(value, PROJECT_SOURCE_SELECTOR_KEYS) &&
  ['gitRemote', 'machineId', 'project', 'sourcePath'].every(
    (key) => value[key] === undefined || (typeof value[key] === 'string' && value[key].length > 0),
  ) &&
  Object.keys(value).length > 0;

export const isUsageReportWarnings = (value: unknown): value is UsageReportWarning[] =>
  Array.isArray(value) &&
  value.every(
    (warning) =>
      isRecord(warning) &&
      hasOnlyKeys(warning, WARNING_KEYS) &&
      typeof warning.message === 'string' &&
      isOptionalString(warning.groupId) &&
      isOptionalString(warning.groupName) &&
      isOptionalString(warning.harness) &&
      isOptionalString(warning.operation) &&
      isOptionalString(warning.path) &&
      (warning.reason === undefined ||
        (typeof warning.reason === 'string' && PROJECT_GROUPING_WARNING_REASONS.has(warning.reason))) &&
      (warning.selectors === undefined ||
        (Array.isArray(warning.selectors) && warning.selectors.every(isProjectSourceSelector))) &&
      isOptionalString(warning.sql),
  );

const isOptionalStringArray = (value: unknown): boolean =>
  value === undefined || (Array.isArray(value) && value.every((item) => typeof item === 'string'));

const isUsageModelSegment = (value: unknown): boolean =>
  isRecord(value) &&
  hasOnlyKeys(value, MODEL_SEGMENT_KEYS) &&
  isNonNegativeFiniteNumber(value.costApprox) &&
  typeof value.costKnown === 'boolean' &&
  typeof value.model === 'string' &&
  value.model.length > 0 &&
  isNonNegativeSafeInteger(value.tokCr) &&
  isNonNegativeSafeInteger(value.tokCw) &&
  isNonNegativeSafeInteger(value.tokIn) &&
  isNonNegativeSafeInteger(value.tokOut);

const isOptionalUsageModelSegments = (value: unknown): boolean =>
  value === undefined ||
  (Array.isArray(value) &&
    value.length > 0 &&
    value.length <= MAX_USAGE_MODEL_SEGMENTS &&
    value.every(isUsageModelSegment));

const isTitleSource = (value: unknown): boolean =>
  value === undefined ||
  value === 'ai' ||
  value === 'first-prompt' ||
  value === 'agent-role' ||
  value === 'id' ||
  value === 'desktop';

const hasValidSerializedUsageFields = (
  value: Record<string, unknown>,
): value is Record<string, unknown> & SerializedUsageRowWithSource =>
  isNullableIsoTimestamp(value.activeDate) &&
  isOptionalBoolean(value.ambiguous) &&
  isNonNegativeSafeInteger(value.calls) &&
  isNullableNonNegativeFiniteNumber(value.costActual) &&
  isNonNegativeFiniteNumber(value.costApprox) &&
  typeof value.costKnown === 'boolean' &&
  isOptionalNullableNonNegativeFiniteNumber(value.costQuota) &&
  isNullableIsoTimestamp(value.date) &&
  isNullableNonNegativeFiniteNumber(value.durationMs) &&
  isNullableIsoTimestamp(value.endDate) &&
  isNonNegativeSafeInteger(value.freshTokens) &&
  typeof value.harness === 'string' &&
  isNullableNonNegativeSafeInteger(value.lineDelta) &&
  isNullableNonNegativeSafeInteger(value.linesAdded) &&
  isNullableNonNegativeSafeInteger(value.linesDeleted) &&
  typeof value.model === 'string' &&
  isOptionalUsageModelSegments(value.modelSegments) &&
  value.model.length > 0 &&
  isOptionalStringArray(value.models) &&
  typeof value.name === 'string' &&
  (value.origin === undefined || isSessionOrigin(value.origin)) &&
  (value.originProvenance === undefined ||
    (value.origin === undefined && isOriginProvenanceKind(value.originProvenance))) &&
  isOptionalBoolean(value.partial) &&
  typeof value.project === 'string' &&
  isOptionalString(value.projectGroupId) &&
  isOptionalString(value.projectSourceId) &&
  typeof value.provider === 'string' &&
  isOptionalString(value.rawProject) &&
  isOptionalNonNegativeSafeInteger(value.rtkCommandCount) &&
  isOptionalNonNegativeSafeInteger(value.rtkInputTokens) &&
  isOptionalNonNegativeSafeInteger(value.rtkOutputTokens) &&
  isOptionalNonNegativeSafeInteger(value.rtkSavedTokens) &&
  typeof value.sessionLabel === 'string' &&
  isOptionalBoolean(value.subagent) &&
  isTitleSource(value.titleSource) &&
  isNonNegativeSafeInteger(value.tokCr) &&
  isNonNegativeSafeInteger(value.tokCw) &&
  isNonNegativeSafeInteger(value.tokIn) &&
  isNonNegativeSafeInteger(value.tokOut) &&
  isNonNegativeSafeInteger(value.tokenTotal) &&
  isNonNegativeSafeInteger(value.tools) &&
  isNonNegativeSafeInteger(value.turns) &&
  isOptionalBoolean(value.usageUnavailable) &&
  (value.source === undefined || isSerializedUsageRowSource(value.source));

const legacySessionLabel = (value: Record<string, unknown>): string =>
  `${String(value.name)}${value.partial === true ? ' ~' : ''}${value.subagent === true ? ' ↳' : ''}${
    value.ambiguous === true ? ' ?' : ''
  }${value.usageUnavailable === true ? ' (usage unavailable)' : ''}`;

const hasExpectedSessionLabel = (value: Record<string, unknown>): boolean =>
  value.sessionLabel === String(value.name) || value.sessionLabel === legacySessionLabel(value);

const numbersEqual = (left: number, right: number): boolean =>
  Math.abs(left - right) <= Number.EPSILON * Math.max(1, Math.abs(left), Math.abs(right)) * 16;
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

const hasValidModelSegmentTotals = (value: Record<string, unknown>): boolean => {
  if (value.modelSegments === undefined) {
    return true;
  }
  if (!(Array.isArray(value.modelSegments) && value.modelSegments.every(isRecord))) {
    return false;
  }
  let costApprox = 0;
  let costKnown = true;
  let tokCr = 0;
  let tokCw = 0;
  let tokIn = 0;
  let tokOut = 0;
  for (const segment of value.modelSegments) {
    const segmentTokCr = Number(segment.tokCr);
    const segmentTokCw = Number(segment.tokCw);
    const segmentTokIn = Number(segment.tokIn);
    const segmentTokOut = Number(segment.tokOut);
    costApprox += Number(segment.costApprox);
    tokCr += segmentTokCr;
    tokCw += segmentTokCw;
    tokIn += segmentTokIn;
    tokOut += segmentTokOut;
    const tokenTotal = segmentTokCr + segmentTokCw + segmentTokIn + segmentTokOut;
    costKnown = costKnown && (tokenTotal === 0 || segment.costKnown === true);
  }
  return (
    numbersEqual(costApprox, Number(value.costApprox)) &&
    costKnown === value.costKnown &&
    tokCr === value.tokCr &&
    tokCw === value.tokCw &&
    tokIn === value.tokIn &&
    tokOut === value.tokOut
  );
};

export const hasValidSerializedUsageDerivedFields = (value: Record<string, unknown>): boolean => {
  const expectedLineDelta =
    value.linesAdded === null && value.linesDeleted === null
      ? null
      : Number(value.linesAdded ?? 0) + Number(value.linesDeleted ?? 0);
  return (
    value.activeDate === (value.endDate ?? value.date) &&
    value.freshTokens === Number(value.tokIn) + Number(value.tokOut) + Number(value.tokCw) &&
    value.lineDelta === expectedLineDelta &&
    hasCoherentModelIdentity(value) &&
    hasValidModelSegmentTotals(value) &&
    hasExpectedSessionLabel(value) &&
    value.tokenTotal === Number(value.tokIn) + Number(value.tokOut) + Number(value.tokCr) + Number(value.tokCw)
  );
};

// The stored-row schemas (plan 148 decision 6): checked with `storedGuard`, so unknown keys are refused and
// the caller keeps, and hashes, its original object. They accept exactly what the hand checks above accept
// for a row that carries its source (`stored-usage-row-guards.test.ts`); the cross-field rules (derived
// totals, model identity, session label) stay in `hasValidSerializedUsageDerivedFields`, run on the original.
const NonNegativeSafeInteger = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const NonNegativeFiniteNumber = Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0));
const NonEmptyString = Schema.String.check(Schema.isNonEmpty());
const StrictIsoTimestamp = Schema.String.check(
  Schema.makeFilter((value: string) => isStrictIsoTimestamp(value), { expected: 'a canonical ISO-8601 instant' }),
);
const OptionalNullableString = Schema.optional(Schema.NullOr(Schema.String));

const SerializedUsageRowSourceSchema = Schema.Struct({
  artifactPath: OptionalNullableString,
  delegatedSessions: Schema.optional(
    Schema.Array(Schema.Struct({ harness: Schema.Literal('codex'), sourceSessionId: Schema.String })),
  ),
  harnessKey: NonEmptyString,
  launchMode: Schema.optional(Schema.Literals(['exec', 'interactive'])),
  machineId: NonEmptyString,
  machineLabel: Schema.String,
  parentSourceSessionId: OptionalNullableString,
  rootSourceSessionId: OptionalNullableString,
  sourcePath: OptionalNullableString,
  sourceSessionId: Schema.NullOr(Schema.String),
  // Bridge until plan 148 phase C gives the session VCS context its own schema.
  vcs: Schema.optional(Schema.declare(isSessionVcsContext)),
});

const UsageModelSegmentSchema = Schema.Struct({
  costApprox: NonNegativeFiniteNumber,
  costKnown: Schema.Boolean,
  model: NonEmptyString,
  tokCr: NonNegativeSafeInteger,
  tokCw: NonNegativeSafeInteger,
  tokIn: NonNegativeSafeInteger,
  tokOut: NonNegativeSafeInteger,
});

/** The fields of a stored usage row with its source; the merge row adds its own (`merge-bundle.ts`). */
export const serializedUsageRowFields = {
  activeDate: Schema.NullOr(StrictIsoTimestamp),
  ambiguous: Schema.optional(Schema.Boolean),
  calls: NonNegativeSafeInteger,
  costActual: Schema.NullOr(NonNegativeFiniteNumber),
  costApprox: NonNegativeFiniteNumber,
  costKnown: Schema.Boolean,
  costQuota: Schema.optional(Schema.NullOr(NonNegativeFiniteNumber)),
  date: Schema.NullOr(StrictIsoTimestamp),
  durationMs: Schema.NullOr(NonNegativeFiniteNumber),
  endDate: Schema.NullOr(StrictIsoTimestamp),
  freshTokens: NonNegativeSafeInteger,
  harness: Schema.String,
  lineDelta: Schema.NullOr(NonNegativeSafeInteger),
  linesAdded: Schema.NullOr(NonNegativeSafeInteger),
  linesDeleted: Schema.NullOr(NonNegativeSafeInteger),
  model: NonEmptyString,
  modelSegments: Schema.optional(
    Schema.Array(UsageModelSegmentSchema).check(Schema.isMinLength(1), Schema.isMaxLength(MAX_USAGE_MODEL_SEGMENTS)),
  ),
  models: Schema.optional(Schema.Array(Schema.String)),
  name: Schema.String,
  origin: Schema.optional(Schema.Literals(sessionOrigins)),
  originProvenance: Schema.optional(Schema.Literals(originProvenanceKinds)),
  partial: Schema.optional(Schema.Boolean),
  project: Schema.String,
  projectGroupId: Schema.optional(Schema.String),
  projectSourceId: Schema.optional(Schema.String),
  provider: Schema.String,
  rawProject: Schema.optional(Schema.String),
  rtkCommandCount: Schema.optional(NonNegativeSafeInteger),
  rtkInputTokens: Schema.optional(NonNegativeSafeInteger),
  rtkOutputTokens: Schema.optional(NonNegativeSafeInteger),
  rtkSavedTokens: Schema.optional(NonNegativeSafeInteger),
  sessionLabel: Schema.String,
  source: SerializedUsageRowSourceSchema,
  subagent: Schema.optional(Schema.Boolean),
  titleSource: Schema.optional(Schema.Literals(['ai', 'first-prompt', 'agent-role', 'id', 'desktop'])),
  tokCr: NonNegativeSafeInteger,
  tokCw: NonNegativeSafeInteger,
  tokIn: NonNegativeSafeInteger,
  tokOut: NonNegativeSafeInteger,
  tokenTotal: NonNegativeSafeInteger,
  tools: NonNegativeSafeInteger,
  turns: NonNegativeSafeInteger,
  usageUnavailable: Schema.optional(Schema.Boolean),
};

/** An origin provenance explains a missing origin, so a row never carries both. */
export const originProvenanceOnlyWithoutOrigin = Schema.makeFilter(
  (row: { readonly origin?: unknown; readonly originProvenance?: unknown }) =>
    row.originProvenance === undefined || row.origin === undefined,
  { expected: 'an origin provenance only on a row without an origin' },
);

/** A snapshot row: the stored usage row with its source and nothing else. */
export const UsageRowSchema = Schema.Struct(serializedUsageRowFields).check(originProvenanceOnlyWithoutOrigin);

const hasUsageRowShape = storedGuard(UsageRowSchema);

/** The snapshot-row guard: the row's shape, then its derived fields, both on the original object. */
export const isSerializedUsageRowWithSource = (
  value: unknown,
): value is Record<string, unknown> & SerializedUsageRowWithSource =>
  isRecord(value) && hasUsageRowShape(value) && hasValidSerializedUsageDerivedFields(value);

export const isSerializedUsageRowShape = (
  value: unknown,
  allowedKeys: ReadonlySet<string> = SERIALIZED_USAGE_ROW_KEYS,
): boolean => isRecord(value) && hasOnlyKeys(value, allowedKeys) && hasValidSerializedUsageFields(value);

export const isSerializedUsageRow = (
  value: unknown,
  allowedKeys: ReadonlySet<string> = SERIALIZED_USAGE_ROW_KEYS,
): value is SerializedUsageRow =>
  isRecord(value) &&
  hasOnlyKeys(value, allowedKeys) &&
  hasValidSerializedUsageFields(value) &&
  hasValidSerializedUsageDerivedFields(value);

export const isJsonSafeValue = (value: unknown): value is JsonValue => {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') {
    return true;
  }
  if (typeof value === 'number') {
    return Number.isFinite(value);
  }
  if (Array.isArray(value)) {
    return value.every(isJsonSafeValue);
  }
  return isRecord(value) && Object.values(value).every(isJsonSafeValue);
};

export const isJsonSafeObject = (value: unknown): value is Record<string, JsonValue> =>
  isRecord(value) && Object.values(value).every(isJsonSafeValue);
