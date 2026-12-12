import { isRecord } from './datasets';
import type { SerializedUsageRow, UsageReportWarning } from './report-data';
import { isSessionVcsContext } from './session-vcs';
import { isOriginProvenanceKind, isSessionOrigin, type UsageRowSource } from './types';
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
export const SERIALIZED_SOURCE_KEYS: ReadonlySet<string> = new Set([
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

const isNonEmptyString = (value: unknown): value is string => typeof value === 'string' && value.length > 0;

const isOptionalNullableString = (value: unknown): boolean =>
  value === undefined || value === null || typeof value === 'string';

type FieldRules = Readonly<Record<string, (value: unknown) => boolean>>;

/**
 * The rule of each field of a serialized row source but `delegatedSessions` (read apart, with its own reason). The
 * source check names each field (a property read by name is several times faster than a loop over this table).
 */
export const SERIALIZED_SOURCE_FIELD_RULES = {
  artifactPath: isOptionalNullableString,
  harnessKey: isNonEmptyString,
  launchMode: (value) => value === undefined || value === 'exec' || value === 'interactive',
  machineId: isNonEmptyString,
  machineLabel: (value) => typeof value === 'string',
  parentSourceSessionId: isOptionalNullableString,
  rootSourceSessionId: isOptionalNullableString,
  sourcePath: isOptionalNullableString,
  sourceSessionId: (value) => value === null || typeof value === 'string',
  vcs: (value) => value === undefined || isSessionVcsContext(value),
} as const satisfies FieldRules;

const source = SERIALIZED_SOURCE_FIELD_RULES;

const hasValidSerializedSourceFields = (value: unknown): value is Record<string, unknown> =>
  isRecord(value) &&
  hasOnlyKeys(value, SERIALIZED_SOURCE_KEYS) &&
  source.artifactPath(value.artifactPath) &&
  source.harnessKey(value.harnessKey) &&
  source.launchMode(value.launchMode) &&
  source.sourceSessionId(value.sourceSessionId) &&
  source.parentSourceSessionId(value.parentSourceSessionId) &&
  source.rootSourceSessionId(value.rootSourceSessionId) &&
  source.sourcePath(value.sourcePath) &&
  source.machineId(value.machineId) &&
  source.machineLabel(value.machineLabel) &&
  source.vcs(value.vcs);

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

/**
 * The rule of each field of a serialized usage row, alone. `hasValidSerializedUsageFields` applies every rule, each
 * field by name, and the one rule across fields (an origin provenance only without an origin).
 */
export const SERIALIZED_USAGE_FIELD_RULES = {
  activeDate: isNullableIsoTimestamp,
  ambiguous: isOptionalBoolean,
  calls: isNonNegativeSafeInteger,
  costActual: isNullableNonNegativeFiniteNumber,
  costApprox: isNonNegativeFiniteNumber,
  costKnown: (value) => typeof value === 'boolean',
  costQuota: isOptionalNullableNonNegativeFiniteNumber,
  date: isNullableIsoTimestamp,
  durationMs: isNullableNonNegativeFiniteNumber,
  endDate: isNullableIsoTimestamp,
  freshTokens: isNonNegativeSafeInteger,
  harness: (value) => typeof value === 'string',
  lineDelta: isNullableNonNegativeSafeInteger,
  linesAdded: isNullableNonNegativeSafeInteger,
  linesDeleted: isNullableNonNegativeSafeInteger,
  model: isNonEmptyString,
  modelSegments: isOptionalUsageModelSegments,
  models: isOptionalStringArray,
  name: (value) => typeof value === 'string',
  origin: (value) => value === undefined || isSessionOrigin(value),
  originProvenance: (value) => value === undefined || isOriginProvenanceKind(value),
  partial: isOptionalBoolean,
  project: (value) => typeof value === 'string',
  projectGroupId: isOptionalString,
  projectSourceId: isOptionalString,
  provider: (value) => typeof value === 'string',
  rawProject: isOptionalString,
  rtkCommandCount: isOptionalNonNegativeSafeInteger,
  rtkInputTokens: isOptionalNonNegativeSafeInteger,
  rtkOutputTokens: isOptionalNonNegativeSafeInteger,
  rtkSavedTokens: isOptionalNonNegativeSafeInteger,
  sessionLabel: (value) => typeof value === 'string',
  source: (value) => value === undefined || isSerializedUsageRowSource(value),
  subagent: isOptionalBoolean,
  titleSource: isTitleSource,
  tokCr: isNonNegativeSafeInteger,
  tokCw: isNonNegativeSafeInteger,
  tokIn: isNonNegativeSafeInteger,
  tokOut: isNonNegativeSafeInteger,
  tokenTotal: isNonNegativeSafeInteger,
  tools: isNonNegativeSafeInteger,
  turns: isNonNegativeSafeInteger,
  usageUnavailable: isOptionalBoolean,
} as const satisfies FieldRules;

const usage = SERIALIZED_USAGE_FIELD_RULES;

const hasValidSerializedUsageFields = (
  value: Record<string, unknown>,
): value is Record<string, unknown> & SerializedUsageRowWithSource =>
  usage.activeDate(value.activeDate) &&
  usage.ambiguous(value.ambiguous) &&
  usage.calls(value.calls) &&
  usage.costActual(value.costActual) &&
  usage.costApprox(value.costApprox) &&
  usage.costKnown(value.costKnown) &&
  usage.costQuota(value.costQuota) &&
  usage.date(value.date) &&
  usage.durationMs(value.durationMs) &&
  usage.endDate(value.endDate) &&
  usage.freshTokens(value.freshTokens) &&
  usage.harness(value.harness) &&
  usage.lineDelta(value.lineDelta) &&
  usage.linesAdded(value.linesAdded) &&
  usage.linesDeleted(value.linesDeleted) &&
  usage.model(value.model) &&
  usage.modelSegments(value.modelSegments) &&
  usage.models(value.models) &&
  usage.name(value.name) &&
  usage.origin(value.origin) &&
  usage.originProvenance(value.originProvenance) &&
  (value.originProvenance === undefined || value.origin === undefined) &&
  usage.partial(value.partial) &&
  usage.project(value.project) &&
  usage.projectGroupId(value.projectGroupId) &&
  usage.projectSourceId(value.projectSourceId) &&
  usage.provider(value.provider) &&
  usage.rawProject(value.rawProject) &&
  usage.rtkCommandCount(value.rtkCommandCount) &&
  usage.rtkInputTokens(value.rtkInputTokens) &&
  usage.rtkOutputTokens(value.rtkOutputTokens) &&
  usage.rtkSavedTokens(value.rtkSavedTokens) &&
  usage.sessionLabel(value.sessionLabel) &&
  usage.subagent(value.subagent) &&
  usage.titleSource(value.titleSource) &&
  usage.tokCr(value.tokCr) &&
  usage.tokCw(value.tokCw) &&
  usage.tokIn(value.tokIn) &&
  usage.tokOut(value.tokOut) &&
  usage.tokenTotal(value.tokenTotal) &&
  usage.tools(value.tools) &&
  usage.turns(value.turns) &&
  usage.usageUnavailable(value.usageUnavailable) &&
  usage.source(value.source);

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
