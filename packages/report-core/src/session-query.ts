// biome-ignore-all lint/style/noExcessiveLinesPerFile: legacy, plan 127
import * as Exit from 'effect/Exit';
import * as Result from 'effect/Result';
import * as Schema from 'effect/Schema';
import * as SchemaIssue from 'effect/SchemaIssue';
import * as SchemaTransformation from 'effect/SchemaTransformation';
import { buildCampaignChronology, type CampaignChronology } from './campaign-chronology';
import { rtkSavingsPct } from './csv';
import { isRecord } from './datasets';
import { fnv1a64 } from './fnv1a64';
import { modelGroupKey } from './model-identity';
import { freezePreparedSearch } from './prepared-search';
import { normalizeProjectIdentity } from './project-group';
import { type ApiPriceMeasurement, combineApiPriceMeasurements, parseApiPriceMeasurement } from './provenance';
import { MAX_SESSION_QUERY_PAGE_SIZE, MAX_SESSION_QUERY_RESULT_BYTES } from './report-budgets';
import type { SerializedRow } from './report-data';
import { type BoundaryIssue, boundaryFailureMessage, decodeOwned, normalizedBy } from './schema-boundary';
import {
  hasOnlyKeys,
  hasValidSerializedUsageDerivedFields,
  isSerializedUsageRowShape,
  isStrictIsoTimestamp,
  SERIALIZED_SOURCE_FIELD_RULES,
  SERIALIZED_USAGE_FIELD_RULES,
  SERIALIZED_USAGE_ROW_KEYS,
} from './serialized-usage-validation';
import { isServedRevision, parseServedRevision } from './served-revision';
import { zonedWeekdayHourForTimestamp } from './time-zone';
import { isSessionOrigin, type SessionOrigin, sessionOrigins } from './types';
import { usageRowApiPriceMeasurement, usageRowModelContributions } from './usage-row';

export {
  buildCampaignChronology,
  type CampaignChronology,
  type CampaignChronologyAccumulator,
  type CampaignTimingRow,
  createCampaignChronologyAccumulator,
} from './campaign-chronology';
export { MAX_SESSION_QUERY_PAGE_SIZE } from './report-budgets';
export type { SessionOrigin } from './types';
export { isSessionOrigin, sessionOrigins } from './types';

const MAX_CURSOR_LENGTH = 4096;
const MAX_FILTER_LIST_LENGTH = 100;
const MAX_STRING_LENGTH = 512;
const CURSOR_PATTERN = /^sq1\.([0-9a-f]{16})\.([0-9a-z]+)$/;
const OPENCODE_PROVIDER_SUFFIX = /\s*\(OC\)\s*$/;

export const sessionSortFields = [
  'date',
  'session',
  'harness',
  'machine',
  'provider',
  'project',
  'model',
  'tokIn',
  'tokOut',
  'cache',
  'tokCw',
  'fresh',
  'total',
  'rtkSaved',
  'cost',
  'actual',
  'quota',
  'duration',
  'calls',
  'turns',
  'tools',
  'lines',
  'subagent',
  'partial',
  'ambiguous',
] as const;

export type SessionSortField = (typeof sessionSortFields)[number];

export const sessionTextSortFields = [
  'session',
  'harness',
  'machine',
  'provider',
  'project',
  'model',
] as const satisfies readonly SessionSortField[];
export type SessionTextSortField = (typeof sessionTextSortFields)[number];

export const sessionFieldFilterKeys = ['campaign', 'provider', 'model', 'project'] as const;
export type SessionFieldFilterKey = (typeof sessionFieldFilterKeys)[number];
export type SessionFieldFilters = Partial<Record<SessionFieldFilterKey, string | readonly string[]>>;

export const fieldValues = (value: SessionFieldFilters[SessionFieldFilterKey]): readonly string[] => {
  if (typeof value === 'string') {
    return [value];
  }
  return value ?? [];
};

export type LocalTimeHour =
  | 0
  | 1
  | 2
  | 3
  | 4
  | 5
  | 6
  | 7
  | 8
  | 9
  | 10
  | 11
  | 12
  | 13
  | 14
  | 15
  | 16
  | 17
  | 18
  | 19
  | 20
  | 21
  | 22
  | 23;
export type LocalTimeWeekday = 0 | 1 | 2 | 3 | 4 | 5 | 6;

export interface LocalTimeCell {
  hour: LocalTimeHour;
  weekday: LocalTimeWeekday;
}

export const localTimeWeekdayNames = [
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
  'Sunday',
] as const;

export const localTimeCellLabel = (cell: LocalTimeCell): string => {
  const hour = String(cell.hour).padStart(2, '0');
  return `${localTimeWeekdayNames[cell.weekday]} ${hour}:00–${hour}:59`;
};

export interface SessionQueryFilters {
  fields: SessionFieldFilters;
  harness: string[];
  localTimeCell?: LocalTimeCell;
  machine: string[];
  origin?: SessionOrigin[];
  query: string;
}

export interface SessionQueryRange {
  from: string | null;
  to: string | null;
}

export interface SessionQuerySort {
  desc: boolean;
  id: SessionSortField;
}

export interface SessionQueryRequest {
  cursor: string | null;
  filters: SessionQueryFilters;
  pageSize: number;
  range: SessionQueryRange;
  revision: string;
  sort: SessionQuerySort[];
}

export interface SessionCampaignChildrenRequest {
  campaignKey: string;
  query: SessionQueryRequest;
}

export interface SessionNeighborRequest {
  query: SessionQueryRequest;
  rowId: string;
}

/** The source session a presentation row reads, which outlives a row identity that hashes changing fields. */
export interface SessionLookupSource {
  harness: string;
  machineId: string;
  sourceSessionId: string;
}

/**
 * One presentation row by its identity at an exact revision, for a deep-linked detail. The row identity
 * hashes fields that change while a session runs or is retitled, so a detail opened at an older revision
 * may also name its `source`: when no row has `rowId`, the one plain session row of that source session
 * answers, and zero or several such rows answer missing (never a guess).
 */
export interface SessionLookupRequest {
  revision: string;
  rowId: string;
  source?: SessionLookupSource;
}

export class SessionQueryValidationError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'SessionQueryValidationError';
  }
}

export class SessionQueryCursorError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SessionQueryCursorError';
  }
}

const assertSessionQueryResultSize = (value: unknown, label: string): void => {
  let serialized: string;
  try {
    serialized = JSON.stringify(value);
  } catch (error) {
    throw new SessionQueryValidationError(`${label} must be JSON serializable`, { cause: error });
  }
  if (new TextEncoder().encode(serialized).byteLength > MAX_SESSION_QUERY_RESULT_BYTES) {
    throw new SessionQueryValidationError(`${label} exceeds the ${MAX_SESSION_QUERY_RESULT_BYTES}-byte limit`);
  }
};

export type SessionPresentationRow = SerializedRow & {
  activeTime: number | null;
  /** Campaign members that reported no actual cost; present only when `costActual` is a known subtotal. */
  campaignActualUnknownCount?: number;
  campaignClassifierCount?: number;
  campaignClassifierFreshTokens?: number;
  campaignKey?: string;
  /** Campaign members that reported no subscription value; present only when `costQuota` is a known subtotal. */
  campaignQuotaUnknownCount?: number;
  campaignTotalCount?: number;
  campaignVisibleCount?: number;
  children?: SessionPresentationRow[];
  modelLabel: string;
  modelKey: string;
  origin?: SessionOrigin;
  priceMeasurement?: ApiPriceMeasurement;
  projectLabel: string;
  projectKey: string;
  providerDisplay: string;
  rowId: string;
  searchText: string;
  sortDate: number;
  sortHarness: string;
  sortMachine: string;
  sortModel: string;
  sortProject: string;
  sortProvider: string;
  sortSession: string;
};

export const sessionOriginLabels = {
  classifier: 'Automated review',
  human: 'Human',
  subagent: 'Delegated',
} as const satisfies Record<SessionOrigin, string>;

export const sessionOriginLabel = (origin: SessionOrigin): string => sessionOriginLabels[origin];

export interface SessionCampaignTotals {
  actualCost: number | null;
  /** Members whose actual cost is unknown; a non-null `actualCost` with a count above 0 is a known subtotal. */
  actualUnknownCount: number;
  cacheRead: number;
  cacheWrite: number;
  calls: number;
  costKnown: boolean;
  costQuota: number | null;
  durationMs: number | null;
  freshTokens: number;
  lineDelta: number | null;
  linesAdded: number | null;
  linesDeleted: number | null;
  priceMeasurement: ApiPriceMeasurement;
  /** Whether any member declares a subscription value (only the Cursor export does). */
  quotaDeclared: boolean;
  /** Members whose subscription value is unknown; a non-null `costQuota` with a count above 0 is a known subtotal. */
  quotaUnknownCount: number;
  rtkCommandCount: number;
  rtkInputTokens: number;
  rtkOutputTokens: number;
  rtkSavedTokens: number;
  tokenTotal: number;
  tokIn: number;
  tokOut: number;
  tools: number;
  totalCost: number;
  turns: number;
}

export interface SessionCampaignView {
  allChildren: SessionPresentationRow[];
  allClassifiers: SessionPresentationRow[];
  allRows: SessionPresentationRow[];
  allTotals: SessionCampaignTotals;
  campaignKey: string;
  /** Members that satisfy the current query; the classifier rollup is excluded. */
  matchedRows: SessionPresentationRow[];
  root: SessionPresentationRow;
  rootSourceSessionId: string;
  totalCount: number;
  visibleChildren: SessionPresentationRow[];
  visibleCount: number;
  visibleRows: SessionPresentationRow[];
  visibleTotals: SessionCampaignTotals;
}

export interface SessionCampaignTableItem {
  campaign: SessionCampaignView;
  children: SessionPresentationRow[];
  kind: 'campaign';
  row: SessionPresentationRow;
}

export interface SessionPageItem {
  campaignKey: string;
  /** Observed chronology of every campaign member, including those outside the discovery filters. */
  chronology: CampaignChronology;
  kind: 'campaign';
  row: SessionPresentationRow;
}

export interface SessionPageResult {
  itemCount: number;
  items: SessionPageItem[];
  nextCursor: string | null;
  requestFingerprint: string;
  revision: string;
  sessionCount: number;
}

export interface SessionCampaignChildrenResult {
  campaignKey: string;
  itemCount: number;
  items: SessionPresentationRow[];
  nextCursor: string | null;
  requestFingerprint: string;
  revision: string;
  root: SessionPresentationRow | null;
  sessionCount: number;
}

export interface SessionNeighborResult {
  found: boolean;
  next: SessionPresentationRow | null;
  previous: SessionPresentationRow | null;
  requestFingerprint: string;
  revision: string;
}

export interface SessionLookupResult {
  found: boolean;
  requestFingerprint: string;
  revision: string;
  row: SessionPresentationRow | null;
}

export type SessionQueryProtocolErrorTag = 'QueryFailed' | 'RevisionExpired';

export interface SessionQueryProtocolError {
  message: string;
  revision: string;
  tag: SessionQueryProtocolErrorTag;
}

export type SessionQueryServerResult<Result> =
  | { data: Result; ok: true; requestFingerprint: string; revision: string }
  | {
      error: SessionQueryProtocolError;
      ok: false;
      requestFingerprint: string;
      revision: string;
    };

const sessionSortFieldSet = new Set<string>(sessionSortFields);
const sessionFieldFilterKeySet = new Set<string>(sessionFieldFilterKeys);
/** Every key a presentation row may hold: its serialized usage row's, then the presentation fields. */
export const SESSION_PRESENTATION_ROW_KEYS: ReadonlySet<string> = new Set([
  ...SERIALIZED_USAGE_ROW_KEYS,
  'activeTime',
  'campaignActualUnknownCount',
  'campaignClassifierCount',
  'campaignClassifierFreshTokens',
  'campaignKey',
  'campaignQuotaUnknownCount',
  'campaignTotalCount',
  'campaignVisibleCount',
  'modelLabel',
  'modelKey',
  'origin',
  'priceMeasurement',
  'projectLabel',
  'projectKey',
  'providerDisplay',
  'rowId',
  'searchText',
  'sortDate',
  'sortHarness',
  'sortMachine',
  'sortModel',
  'sortProject',
  'sortProvider',
  'sortSession',
]);

export const isSessionSortField = (value: unknown): value is SessionSortField =>
  typeof value === 'string' && sessionSortFieldSet.has(value);

export const isSessionFieldFilterKey = (value: unknown): value is SessionFieldFilterKey =>
  typeof value === 'string' && sessionFieldFilterKeySet.has(value);

const requireRecord = (value: unknown, label: string): Record<string, unknown> => {
  if (!isRecord(value)) {
    throw new SessionQueryValidationError(`${label} must be an object`);
  }
  return value;
};

const assertExactKeys = (value: Record<string, unknown>, keys: readonly string[], label: string): void => {
  const allowed = new Set(keys);
  const actualKeys = Object.keys(value);
  if (actualKeys.length !== keys.length || actualKeys.some((key) => !allowed.has(key))) {
    throw new SessionQueryValidationError(`${label} has unknown or missing fields`);
  }
};

const requireTrimmedString = (value: unknown, label: string, maxLength = MAX_STRING_LENGTH): string => {
  if (typeof value !== 'string' || value.length === 0 || value.length > maxLength || value !== value.trim()) {
    throw new SessionQueryValidationError(`${label} must be a non-empty trimmed string`);
  }
  return value;
};

export const compareSessionIdentityValues = (left: string, right: string): number => {
  if (left === right) {
    return 0;
  }
  return left < right ? -1 : 1;
};

export const compareSessionTextValues = (left: string, right: string): number => left.localeCompare(right);

const normalizeStringList = (value: unknown, label: string): string[] => {
  if (!Array.isArray(value) || value.length > MAX_FILTER_LIST_LENGTH) {
    throw new SessionQueryValidationError(`${label} must be a bounded string array`);
  }
  const unique = new Set<string>();
  for (const entry of value) {
    if (typeof entry !== 'string') {
      throw new SessionQueryValidationError(`${label} must contain only strings`);
    }
    const normalized = entry.trim();
    if (normalized.length === 0 || normalized.length > MAX_STRING_LENGTH) {
      throw new SessionQueryValidationError(`${label} contains an invalid string`);
    }
    unique.add(normalized);
  }
  return [...unique].sort(compareSessionIdentityValues);
};

const parseFieldFilters = (value: unknown): SessionFieldFilters => {
  const record = requireRecord(value, 'filters.fields');
  const filters: SessionFieldFilters = {};
  for (const [key, fieldValue] of Object.entries(record)) {
    if (!isSessionFieldFilterKey(key)) {
      throw new SessionQueryValidationError(`Unknown session field filter: ${key}`);
    }
    if (Array.isArray(fieldValue) && fieldValue.length > 0) {
      const values = normalizeStringList(fieldValue, `filters.fields.${key}`);
      filters[key] = values.length === 1 ? values[0]! : values;
    } else {
      filters[key] = requireTrimmedString(fieldValue, `filters.fields.${key}`);
    }
  }
  return Object.fromEntries(
    sessionFieldFilterKeys.flatMap((key) => (filters[key] === undefined ? [] : [[key, filters[key]]])),
  );
};

export const isLocalTimeHour = (value: unknown): value is LocalTimeHour =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 23;
export const isLocalTimeWeekday = (value: unknown): value is LocalTimeWeekday =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 6;

const parseLocalTimeCell = (value: unknown): LocalTimeCell => {
  const record = requireRecord(value, 'filters.localTimeCell');
  assertExactKeys(record, ['hour', 'weekday'], 'filters.localTimeCell');
  if (!(isLocalTimeHour(record.hour) && isLocalTimeWeekday(record.weekday))) {
    throw new SessionQueryValidationError(
      'filters.localTimeCell must contain a weekday from 0 to 6 and an hour from 0 to 23',
    );
  }
  return { hour: record.hour, weekday: record.weekday };
};

const parseFilters = (value: unknown): SessionQueryFilters => {
  const record = requireRecord(value, 'filters');
  assertExactKeys(
    record,
    [
      'fields',
      'harness',
      ...(record.localTimeCell === undefined ? [] : ['localTimeCell']),
      'machine',
      ...(record.origin === undefined ? [] : ['origin']),
      'query',
    ],
    'filters',
  );
  if (typeof record.query !== 'string' || record.query.length > MAX_STRING_LENGTH) {
    throw new SessionQueryValidationError('filters.query must be a bounded string');
  }
  const origin = record.origin === undefined ? [] : normalizeStringList(record.origin, 'filters.origin');
  if (origin.some((candidate) => !isSessionOrigin(candidate))) {
    throw new SessionQueryValidationError('filters.origin contains an invalid origin');
  }
  return {
    fields: parseFieldFilters(record.fields),
    harness: normalizeStringList(record.harness, 'filters.harness'),
    ...(record.localTimeCell === undefined ? {} : { localTimeCell: parseLocalTimeCell(record.localTimeCell) }),
    machine: normalizeStringList(record.machine, 'filters.machine'),
    origin: origin as SessionOrigin[],
    query: record.query.trim().toLowerCase(),
  };
};

const parseIsoDate = (value: unknown, label: string): string | null => {
  if (value === null) {
    return null;
  }
  if (typeof value !== 'string') {
    throw new SessionQueryValidationError(`${label} must be an ISO timestamp or null`);
  }
  const parsed = new Date(value);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString() !== value) {
    throw new SessionQueryValidationError(`${label} must be a canonical ISO timestamp`);
  }
  return value;
};

const parseRange = (value: unknown): SessionQueryRange => {
  const record = requireRecord(value, 'range');
  assertExactKeys(record, ['from', 'to'], 'range');
  const from = parseIsoDate(record.from, 'range.from');
  const to = parseIsoDate(record.to, 'range.to');
  if (from && to && from > to) {
    throw new SessionQueryValidationError('range.from must not be after range.to');
  }
  return { from, to };
};

const parseSort = (value: unknown): SessionQuerySort[] => {
  if (!Array.isArray(value) || value.length === 0 || value.length > sessionSortFields.length) {
    throw new SessionQueryValidationError('sort must be a non-empty bounded array');
  }
  const seen = new Set<SessionSortField>();
  return value.map((entry, index) => {
    const record = requireRecord(entry, `sort[${index}]`);
    assertExactKeys(record, ['desc', 'id'], `sort[${index}]`);
    if (typeof record.desc !== 'boolean' || !isSessionSortField(record.id)) {
      throw new SessionQueryValidationError(`sort[${index}] is invalid`);
    }
    if (seen.has(record.id)) {
      throw new SessionQueryValidationError(`sort contains duplicate field: ${record.id}`);
    }
    seen.add(record.id);
    return { desc: record.desc, id: record.id };
  });
};

const parseCursor = (value: unknown): string | null => {
  if (value === null) {
    return null;
  }
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_CURSOR_LENGTH) {
    throw new SessionQueryValidationError('cursor must be a bounded opaque string or null');
  }
  return value;
};

const parseSessionRevision = (value: unknown): string => {
  try {
    return parseServedRevision(value, 'revision');
  } catch (cause) {
    throw new SessionQueryValidationError(cause instanceof Error ? cause.message : 'revision is invalid', { cause });
  }
};

// ---------------------------------------------------------------------------------------------------
// Request schemas. Build only from decoded fields. For refusals, the `refuse*` functions run the checks
// in the order they have always run and throw the first fault (the fallback, never reached while the two
// agree, names the first schema issue).
// ---------------------------------------------------------------------------------------------------

const trimmedText = (maxLength: number) =>
  Schema.String.check(
    Schema.makeFilter((value: string) => value.length > 0 && value.length <= maxLength && value === value.trim(), {
      expected: `a non-empty trimmed string of at most ${maxLength} characters`,
    }),
  );

const sourceIdentityText = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(MAX_CURSOR_LENGTH));

const isFilterListEntry = (value: string): boolean => {
  const normalized = value.trim();
  return normalized.length > 0 && normalized.length <= MAX_STRING_LENGTH;
};

/** A filter list as it arrives: entries are trimmed, de-duplicated and sorted after decoding. */
const FilterListSchema = Schema.Array(
  Schema.String.check(Schema.makeFilter(isFilterListEntry, { expected: 'a string that is not blank once trimmed' })),
).check(Schema.isMaxLength(MAX_FILTER_LIST_LENGTH));

const OriginListSchema = Schema.Array(
  Schema.String.check(
    Schema.makeFilter((value: string) => isSessionOrigin(value.trim()), { expected: 'a session origin' }),
  ),
).check(Schema.isMaxLength(MAX_FILTER_LIST_LENGTH));

const exactValues = Schema.optionalKey(
  Schema.Union([trimmedText(MAX_STRING_LENGTH), FilterListSchema.check(Schema.isMinLength(1))]),
);
const SessionFieldFiltersSchema = Schema.Struct({
  campaign: exactValues,
  model: exactValues,
  project: exactValues,
  provider: exactValues,
});
const LocalTimeCellSchema = Schema.Struct({
  hour: Schema.Number.check(Schema.makeFilter(isLocalTimeHour, { expected: 'an hour from 0 to 23' })),
  weekday: Schema.Number.check(Schema.makeFilter(isLocalTimeWeekday, { expected: 'a weekday from 0 to 6' })),
});

/** The filters of a Session query as they arrive; the focused report scope reads the same filters. */
export const SessionQueryFiltersSchema = Schema.Struct({
  fields: SessionFieldFiltersSchema,
  harness: FilterListSchema,
  localTimeCell: Schema.optionalKey(LocalTimeCellSchema),
  machine: FilterListSchema,
  origin: Schema.optionalKey(OriginListSchema),
  query: Schema.String.check(Schema.isMaxLength(MAX_STRING_LENGTH)),
});

const IsoTimestampSchema = Schema.declare(isStrictIsoTimestamp, { expected: 'a canonical ISO timestamp' });

/** A range of canonical instants, either bound open; the focused report scope reads the same range. */
export const SessionQueryRangeSchema = Schema.Struct({
  from: Schema.NullOr(IsoTimestampSchema),
  to: Schema.NullOr(IsoTimestampSchema),
}).check(
  Schema.makeFilter(({ from, to }) => !(from && to && from > to), {
    expected: 'a range whose start is not after its end',
  }),
);

const SessionQuerySortEntrySchema = Schema.Struct({ desc: Schema.Boolean, id: Schema.Literals(sessionSortFields) });
const decodeSortEntry = decodeOwned(SessionQuerySortEntrySchema);

/**
 * A non-empty, bounded sort with each field once. A declared array rather than `Schema.Array`: the request
 * has always skipped holes (and kept them), so only the present entries are read.
 */
const SessionQuerySortSchema = Schema.declareConstructor<readonly SessionQuerySort[]>()(
  [],
  () => (value, ast) => {
    if (!Array.isArray(value) || value.length === 0 || value.length > sessionSortFields.length) {
      return Exit.fail(new SchemaIssue.InvalidType(ast));
    }
    const sort: SessionQuerySort[] = new Array(value.length);
    const seen = new Set<string>();
    for (let index = 0; index < sort.length; index += 1) {
      if (!(index in value)) {
        continue;
      }
      const entry = decodeSortEntry(value[index]);
      if (Result.isFailure(entry) || seen.has(entry.success.id)) {
        return Exit.fail(new SchemaIssue.InvalidType(ast));
      }
      seen.add(entry.success.id);
      sort[index] = { desc: entry.success.desc, id: entry.success.id };
    }
    return Exit.succeed(sort);
  },
  { expected: 'a non-empty bounded sort with each field once' },
);

const normalizedStringList = (list: readonly string[]): string[] =>
  [...new Set(list.map((entry) => entry.trim()))].sort(compareSessionIdentityValues);

/**
 * The filters once normalized. The query carries no bound: lower-casing can lengthen a query that was
 * within its bound as sent (U+0130 becomes two units), and the parser has always accepted it.
 */
export const NormalizedSessionQueryFiltersSchema = Schema.Struct({
  ...SessionQueryFiltersSchema.fields,
  query: Schema.String,
});

// Read the spelling once from decoded fields. Lowercasing can expand a valid search
// beyond the raw input bound, in which case the wire must keep the original spelling.
const snapshotFilters = (input: typeof SessionQueryFiltersSchema.Type) => {
  const { fields, localTimeCell } = input;
  const filters: SessionQueryFilters = {
    fields: parseFieldFilters(fields),
    harness: normalizedStringList(input.harness),
    ...(localTimeCell === undefined
      ? {}
      : { localTimeCell: { hour: localTimeCell.hour, weekday: localTimeCell.weekday } as LocalTimeCell }),
    machine: normalizedStringList(input.machine),
    origin: normalizedStringList(input.origin ?? []) as SessionOrigin[],
    query: input.query.trim().toLowerCase(),
  };
  const transport = filters.query.length <= MAX_STRING_LENGTH ? filters : { ...filters, query: input.query };
  return { canonical: filters, transport };
};

const decodeFilterSnapshot = decodeOwned(
  Schema.Struct({
    canonical: NormalizedSessionQueryFiltersSchema,
    transport: SessionQueryFiltersSchema,
  }),
);

export const SessionFilterSnapshotSchema = SessionQueryFiltersSchema.pipe(
  Schema.decodeTo(
    Schema.declare(
      (value: unknown): value is ReturnType<typeof snapshotFilters> => Result.isSuccess(decodeFilterSnapshot(value)),
      { expected: 'a validated search with its bounded spelling' },
    ),
    SchemaTransformation.transform<ReturnType<typeof snapshotFilters>, typeof SessionQueryFiltersSchema.Type>({
      decode: snapshotFilters,
      encode: (snapshot) => snapshot.transport,
    }),
  ),
);

const SessionQueryRequestInputSchema = Schema.Struct({
  cursor: Schema.NullOr(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(MAX_CURSOR_LENGTH))),
  filters: SessionFilterSnapshotSchema,
  pageSize: Schema.Number.check(
    Schema.makeFilter(
      (value: number) => Number.isSafeInteger(value) && value >= 1 && value <= MAX_SESSION_QUERY_PAGE_SIZE,
      { expected: `an integer from 1 to ${MAX_SESSION_QUERY_PAGE_SIZE}` },
    ),
  ),
  range: SessionQueryRangeSchema,
  revision: Schema.declare((value: unknown): value is string => isServedRevision(value), {
    expected: 'a canonical opaque identifier',
  }),
  sort: SessionQuerySortSchema,
});

type SessionQueryRequestInput = (typeof SessionQueryRequestInputSchema)['Type'];

const decodeSessionQueryRequest = decodeOwned(SessionQueryRequestInputSchema);

const buildSessionQueryRequest = (input: SessionQueryRequestInput): SessionQueryRequest => ({
  cursor: input.cursor,
  filters: input.filters.canonical,
  pageSize: input.pageSize,
  range: { ...input.range },
  revision: input.revision,
  sort: input.sort.slice(),
});

const transportQuery = (request: SessionQueryRequest, input: SessionQueryRequestInput): SessionQueryRequest => ({
  ...request,
  filters: input.filters.transport,
});

export const SessionQueryTransportSchema = normalizedBy(
  SessionQueryRequestInputSchema,
  (input) => transportQuery(buildSessionQueryRequest(input), input),
  'a bounded Session request',
);

const decodeNormalizedSessionQueryRequest = decodeOwned(
  Schema.Struct({ ...SessionQueryRequestInputSchema.fields, filters: NormalizedSessionQueryFiltersSchema }),
);

/**
 * A Session query request as `parseSessionQueryRequest` returns it: decided by the same schema, then
 * normalized by the same build. Transport schemas keep bounded search text for the next decoder.
 */
export const SessionQueryRequestSchema = SessionQueryRequestInputSchema.pipe(
  Schema.decodeTo(
    // A normalized request has the shape of a request, its query unbounded.
    Schema.declare(
      (value: unknown): value is SessionQueryRequest => Result.isSuccess(decodeNormalizedSessionQueryRequest(value)),
      { expected: 'a normalized Session query request' },
    ),
    SchemaTransformation.transform<SessionQueryRequest, SessionQueryRequestInput>({
      decode: (request) => buildSessionQueryRequest(request),
      encode: (request) => ({ ...request, filters: { canonical: request.filters, transport: request.filters } }),
    }),
  ),
);

const refuseSessionQueryRequest = (value: unknown, issues: readonly BoundaryIssue[]): never => {
  const record = requireRecord(value, 'session query request');
  assertExactKeys(record, ['cursor', 'filters', 'pageSize', 'range', 'revision', 'sort'], 'request');
  if (
    typeof record.pageSize !== 'number' ||
    !Number.isSafeInteger(record.pageSize) ||
    record.pageSize < 1 ||
    record.pageSize > MAX_SESSION_QUERY_PAGE_SIZE
  ) {
    throw new SessionQueryValidationError(`pageSize must be between 1 and ${MAX_SESSION_QUERY_PAGE_SIZE}`);
  }
  parseCursor(record.cursor);
  parseFilters(record.filters);
  parseRange(record.range);
  parseSessionRevision(record.revision);
  parseSort(record.sort);
  throw new SessionQueryValidationError(boundaryFailureMessage('session query request', issues));
};

const readSessionQuery = (value: unknown) => {
  const decoded = decodeSessionQueryRequest(value);
  if (Result.isFailure(decoded)) {
    return refuseSessionQueryRequest(value, decoded.failure);
  }
  return decoded.success;
};

export const parseSessionQueryRequest = (value: unknown): SessionQueryRequest =>
  buildSessionQueryRequest(readSessionQuery(value));

/** A campaign-children request, its query normalized as the parser normalizes it. */
export const SessionCampaignChildrenRequestSchema = Schema.Struct({
  campaignKey: trimmedText(MAX_STRING_LENGTH),
  query: SessionQueryRequestSchema,
});

const SessionCampaignChildrenInputSchema = Schema.Struct({
  ...SessionCampaignChildrenRequestSchema.fields,
  query: SessionQueryRequestInputSchema,
});
const decodeSessionCampaignChildrenRequest = decodeOwned(SessionCampaignChildrenInputSchema);
export const SessionCampaignChildrenTransportSchema = Schema.Struct({
  ...SessionCampaignChildrenRequestSchema.fields,
  query: SessionQueryTransportSchema,
});

const readSessionCampaignChildren = (value: unknown) => {
  const decoded = decodeSessionCampaignChildrenRequest(value);
  if (Result.isFailure(decoded)) {
    const record = requireRecord(value, 'campaign children request');
    assertExactKeys(record, ['campaignKey', 'query'], 'campaign children request');
    requireTrimmedString(record.campaignKey, 'campaignKey');
    parseSessionQueryRequest(record.query);
    throw new SessionQueryValidationError(boundaryFailureMessage('campaign children request', decoded.failure));
  }
  return decoded.success;
};

export const parseSessionCampaignChildrenRequest = (value: unknown): SessionCampaignChildrenRequest => {
  const input = readSessionCampaignChildren(value);
  return { campaignKey: input.campaignKey, query: buildSessionQueryRequest(input.query) };
};

/** A neighbor request, its query normalized as the parser normalizes it. */
export const SessionNeighborRequestSchema = Schema.Struct({
  query: SessionQueryRequestSchema,
  rowId: trimmedText(MAX_CURSOR_LENGTH),
});

const SessionNeighborInputSchema = Schema.Struct({
  ...SessionNeighborRequestSchema.fields,
  query: SessionQueryRequestInputSchema,
});
const decodeSessionNeighborRequest = decodeOwned(SessionNeighborInputSchema);
export const SessionNeighborTransportSchema = Schema.Struct({
  ...SessionNeighborRequestSchema.fields,
  query: SessionQueryTransportSchema,
});

const readSessionNeighbor = (value: unknown) => {
  const decoded = decodeSessionNeighborRequest(value);
  if (Result.isFailure(decoded)) {
    const record = requireRecord(value, 'session neighbor request');
    assertExactKeys(record, ['query', 'rowId'], 'session neighbor request');
    parseSessionQueryRequest(record.query);
    requireTrimmedString(record.rowId, 'rowId', MAX_CURSOR_LENGTH);
    throw new SessionQueryValidationError(boundaryFailureMessage('session neighbor request', decoded.failure));
  }
  return decoded.success;
};

export const parseSessionNeighborRequest = (value: unknown): SessionNeighborRequest => {
  const input = readSessionNeighbor(value);
  return { query: buildSessionQueryRequest(input.query), rowId: input.rowId };
};

// A source identity is asked as the store holds it and compared byte for byte, so
// surrounding whitespace is part of the value, never a reason to reject it.
const SessionLookupSourceSchema = Schema.Struct({
  harness: sourceIdentityText,
  machineId: sourceIdentityText,
  sourceSessionId: sourceIdentityText,
});

const decodeSessionLookupSource = decodeOwned(SessionLookupSourceSchema);

const requireSourceIdentityString = (value: unknown, label: string): string => {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_CURSOR_LENGTH) {
    throw new SessionQueryValidationError(`${label} must be a non-empty string of at most ${MAX_CURSOR_LENGTH}`);
  }
  return value;
};

const refuseSessionLookupSource = (value: unknown, issues: readonly BoundaryIssue[]): never => {
  const record = requireRecord(value, 'session lookup request.source');
  assertExactKeys(record, ['harness', 'machineId', 'sourceSessionId'], 'session lookup request.source');
  requireSourceIdentityString(record.harness, 'source.harness');
  requireSourceIdentityString(record.machineId, 'source.machineId');
  requireSourceIdentityString(record.sourceSessionId, 'source.sourceSessionId');
  throw new SessionQueryValidationError(boundaryFailureMessage('session lookup request.source', issues));
};

const buildSessionLookupSource = (source: SessionLookupSource): SessionLookupSource => ({
  harness: source.harness,
  machineId: source.machineId,
  sourceSessionId: source.sourceSessionId,
});

/** A lookup request by row identity, optionally by source session. Exported for the web contract. */
export const SessionLookupRequestSchema = Schema.Struct({
  revision: trimmedText(MAX_CURSOR_LENGTH),
  rowId: trimmedText(MAX_CURSOR_LENGTH),
  source: Schema.optionalKey(SessionLookupSourceSchema),
});

const decodeSessionLookupRequest = decodeOwned(SessionLookupRequestSchema);

const refuseSessionLookupRequest = (value: unknown, issues: readonly BoundaryIssue[]): never => {
  const record = requireRecord(value, 'session lookup request');
  assertExactKeys(
    record,
    record.source === undefined ? ['revision', 'rowId'] : ['revision', 'rowId', 'source'],
    'session lookup request',
  );
  requireTrimmedString(record.revision, 'revision', MAX_CURSOR_LENGTH);
  requireTrimmedString(record.rowId, 'rowId', MAX_CURSOR_LENGTH);
  if (record.source !== undefined) {
    const source = decodeSessionLookupSource(record.source);
    if (Result.isFailure(source)) {
      refuseSessionLookupSource(record.source, source.failure);
    }
  }
  throw new SessionQueryValidationError(boundaryFailureMessage('session lookup request', issues));
};

export const parseSessionLookupRequest = (value: unknown): SessionLookupRequest => {
  const decoded = decodeSessionLookupRequest(value);
  if (Result.isFailure(decoded)) {
    return refuseSessionLookupRequest(value, decoded.failure);
  }
  const request = value as (typeof SessionLookupRequestSchema)['Type'];
  return {
    revision: request.revision,
    rowId: request.rowId,
    ...(request.source === undefined ? {} : { source: buildSessionLookupSource(request.source) }),
  };
};

/** The source identity a lookup can name for this row, or null when the row does not carry a whole one. */
export const sessionLookupSourceFor = (row: SerializedRow): SessionLookupSource | null => {
  const candidate = {
    harness: row.harness,
    machineId: row.source?.machineId,
    sourceSessionId: row.source?.sourceSessionId,
  };
  return Result.isSuccess(decodeSessionLookupSource(candidate))
    ? buildSessionLookupSource(candidate as SessionLookupSource)
    : null;
};

/** True when the row reads the named source session and is a plain session row, never a campaign aggregate. */
export const sessionRowMatchesLookupSource = (row: SessionPresentationRow, source: SessionLookupSource): boolean =>
  (row.campaignTotalCount ?? 1) <= 1 &&
  row.harness === source.harness &&
  row.source?.machineId === source.machineId &&
  row.source?.sourceSessionId === source.sourceSessionId;

/**
 * The filters as a fingerprint hashes them: every object is rebuilt with its keys in one fixed order, so
 * the text never depends on the order in which a parsed (or decoded) object holds its keys.
 */
export const canonicalSessionQueryFilters = (filters: SessionQueryFilters) => ({
  fields: Object.fromEntries(
    sessionFieldFilterKeys.flatMap((key) => (filters.fields[key] === undefined ? [] : [[key, filters.fields[key]]])),
  ),
  harness: filters.harness,
  ...(filters.localTimeCell === undefined
    ? {}
    : { localTimeCell: { hour: filters.localTimeCell.hour, weekday: filters.localTimeCell.weekday } }),
  machine: filters.machine,
  origin: filters.origin ?? [],
  query: filters.query,
});

const canonicalQueryScope = (request: SessionQueryRequest): string =>
  JSON.stringify({
    filters: canonicalSessionQueryFilters(request.filters),
    pageSize: request.pageSize,
    range: { from: request.range.from, to: request.range.to },
    sort: request.sort.map((entry) => ({ desc: entry.desc, id: entry.id })),
  });

/** Bind matching, transport and response checks to the same validated request. */
export const prepareSessionQuery = (value: unknown) => {
  const input = readSessionQuery(value);
  const request = buildSessionQueryRequest(input);
  const fingerprint = `session-query-v1:${fnv1a64(canonicalQueryScope(request))}`;
  const validateResult = (data: unknown) => readSessionPageResult(data, request, fingerprint);
  return freezePreparedSearch({
    request,
    fingerprint,
    transport: transportQuery(request, input),
    validateResult,
    validateServerResult: (response: unknown) =>
      parseSessionQueryServerResult(response, request.revision, fingerprint, validateResult),
  });
};

export const prepareSessionCampaignChildren = (value: unknown) => {
  const { campaignKey, query: input } = readSessionCampaignChildren(value);
  const query = buildSessionQueryRequest(input);
  const request = { campaignKey, query };
  const fingerprint = `session-campaign-children-v2:${fnv1a64(`${campaignKey}\n${canonicalQueryScope(query)}`)}`;
  const validateResult = (data: unknown) => readSessionCampaignChildrenResult(data, request, fingerprint);
  return freezePreparedSearch({
    request,
    fingerprint,
    transport: { campaignKey, query: transportQuery(query, input) },
    validateResult,
    validateServerResult: (response: unknown) =>
      parseSessionQueryServerResult(response, query.revision, fingerprint, validateResult),
  });
};

export const prepareSessionNeighbor = (value: unknown) => {
  const { rowId, query: input } = readSessionNeighbor(value);
  const query = buildSessionQueryRequest(input);
  const request = { query, rowId };
  const fingerprint = `session-neighbor-v1:${fnv1a64(`${rowId}\n${canonicalQueryScope(query)}`)}`;
  const validateResult = (data: unknown) => readSessionNeighborResult(data, request, fingerprint);
  return freezePreparedSearch({
    request,
    fingerprint,
    transport: { query: transportQuery(query, input), rowId },
    validateResult,
    validateServerResult: (response: unknown) =>
      parseSessionQueryServerResult(response, query.revision, fingerprint, validateResult),
  });
};

export const sessionQueryFingerprint = (request: SessionQueryRequest): string =>
  prepareSessionQuery(request).fingerprint;
export const sessionCampaignChildrenFingerprint = (request: SessionCampaignChildrenRequest): string =>
  prepareSessionCampaignChildren(request).fingerprint;
export const sessionNeighborFingerprint = (request: SessionNeighborRequest): string =>
  prepareSessionNeighbor(request).fingerprint;

export const sessionLookupFingerprint = (request: SessionLookupRequest): string => {
  const validated = parseSessionLookupRequest(request);
  // A request without `source` keeps the fingerprint plan 142 froze. A request with
  // one has its own namespace: a row id may spell the JSON text hashed below, and the
  // two lookups answer differently.
  return validated.source === undefined
    ? `session-lookup-v1:${fnv1a64(validated.rowId)}`
    : `session-lookup-source-v1:${fnv1a64(
        JSON.stringify([
          validated.rowId,
          validated.source.machineId,
          validated.source.harness,
          validated.source.sourceSessionId,
        ]),
      )}`;
};

// ---------------------------------------------------------------------------------------------------
// Result schemas: request-independent structure (what any answer must be). The parsers add the checks
// that tie an answer to its request (identity, page size, campaign key, looked-up row), then build the
// result from the value they were given. Refused answers keep the message of the first fault in the
// order the checks have always run.
// ---------------------------------------------------------------------------------------------------

const NonNegativeSafeIntegerSchema = Schema.Number.check(
  Schema.makeFilter((value: number) => Number.isSafeInteger(value) && value >= 0, {
    expected: 'a non-negative safe integer',
  }),
);
const PositiveSafeIntegerSchema = Schema.Number.check(
  Schema.makeFilter((value: number) => Number.isSafeInteger(value) && value >= 1, {
    expected: 'a positive safe integer',
  }),
);
const FiniteNumberSchema = Schema.Number.check(Schema.makeFilter(Number.isFinite, { expected: 'a finite number' }));

const isApiPriceMeasurement = (value: unknown): value is ApiPriceMeasurement => {
  try {
    parseApiPriceMeasurement(value);
    return true;
  } catch {
    return false;
  }
};

/** The fields a presentation row adds to its serialized usage row. */
const SessionPresentationFieldsSchema = Schema.Struct({
  activeTime: Schema.NullOr(FiniteNumberSchema),
  campaignActualUnknownCount: Schema.optional(PositiveSafeIntegerSchema),
  campaignClassifierCount: Schema.optional(NonNegativeSafeIntegerSchema),
  campaignClassifierFreshTokens: Schema.optional(NonNegativeSafeIntegerSchema),
  campaignKey: Schema.optional(trimmedText(MAX_CURSOR_LENGTH)),
  campaignQuotaUnknownCount: Schema.optional(PositiveSafeIntegerSchema),
  campaignTotalCount: Schema.optional(NonNegativeSafeIntegerSchema),
  campaignVisibleCount: Schema.optional(NonNegativeSafeIntegerSchema),
  modelKey: Schema.String,
  modelLabel: Schema.String,
  origin: Schema.optional(Schema.Literals(sessionOrigins)),
  // The row filter below validates the measurement once, alongside the subtotal it must match.
  priceMeasurement: Schema.optional(Schema.Unknown),
  projectKey: Schema.String,
  projectLabel: Schema.String,
  providerDisplay: Schema.String,
  rowId: Schema.String.check(Schema.isMinLength(1)),
  searchText: Schema.String,
  sortDate: FiniteNumberSchema,
  sortHarness: Schema.String,
  sortMachine: Schema.String,
  sortModel: Schema.String,
  sortProject: Schema.String,
  sortProvider: Schema.String,
  sortSession: Schema.String,
});

/** The keys of the presentation fields, read from their schema. */
export const SESSION_PRESENTATION_FIELD_KEYS: readonly string[] = Object.keys(SessionPresentationFieldsSchema.fields);
const decodeSessionPresentationFields = decodeOwned(SessionPresentationFieldsSchema);

/** The presentation fields a row holds, read apart from the serialized usage fields beside them. */
const presentationFieldsOf = (row: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(
    SESSION_PRESENTATION_FIELD_KEYS.filter((key) => Object.hasOwn(row, key)).map((key) => [key, row[key]]),
  );

const isPresentationRowShape = (value: unknown): value is SessionPresentationRow =>
  isRecord(value) && isSerializedUsageRowShape(value, SESSION_PRESENTATION_ROW_KEYS);

const fieldsOf = (row: SessionPresentationRow): Record<string, unknown> => row as unknown as Record<string, unknown>;

const hasKnownSubtotal = (
  row: Record<string, unknown>,
  countKey: 'campaignActualUnknownCount' | 'campaignQuotaUnknownCount',
  valueKey: 'costActual' | 'costQuota',
): boolean => row[countKey] === undefined || (row[valueKey] !== null && row[valueKey] !== undefined);

const priceMeasurementMatchesRow = (row: Record<string, unknown>): boolean => {
  const { priceMeasurement } = row;
  if (priceMeasurement === undefined) {
    return row.campaignVisibleCount === undefined;
  }
  return (
    isApiPriceMeasurement(priceMeasurement) &&
    priceMeasurement.knownCost === row.costApprox &&
    row.costKnown === (priceMeasurement.state !== 'partially measured')
  );
};

/**
 * One presentation row: a serialized usage row (read by its own guards, with the presentation keys allowed)
 * whose totals agree unless it is a campaign aggregate, plus valid presentation fields. A campaign's
 * unknown-member count sits beside a known subtotal, and a campaign row's API value has its measurement.
 */
export const SessionPresentationRowSchema = Schema.declare(isPresentationRowShape, {
  expected: 'a serialized usage row with presentation fields',
}).check(
  Schema.makeFilter(
    (row: SessionPresentationRow) =>
      row.campaignKey !== undefined || hasValidSerializedUsageDerivedFields(fieldsOf(row)),
    { expected: 'consistent serialized usage totals' },
  ),
  Schema.makeFilter(
    (row: SessionPresentationRow) =>
      Result.isSuccess(decodeSessionPresentationFields(presentationFieldsOf(fieldsOf(row)))),
    { expected: 'valid presentation fields' },
  ),
  Schema.makeFilter(
    (row: SessionPresentationRow) =>
      hasKnownSubtotal(fieldsOf(row), 'campaignActualUnknownCount', 'costActual') &&
      hasKnownSubtotal(fieldsOf(row), 'campaignQuotaUnknownCount', 'costQuota'),
    { expected: 'unknown-member counts beside known subtotals' },
  ),
  Schema.makeFilter((row: SessionPresentationRow) => priceMeasurementMatchesRow(fieldsOf(row)), {
    expected: 'an API price measurement that matches the row',
  }),
);

const decodeSessionPresentationRow = decodeOwned(SessionPresentationRowSchema);

/**
 * The keys of a stored presentation row (and of its `source`) the advanced Overview's fast path knows, in lists that
 * together hold every key of `SESSION_PRESENTATION_ROW_KEYS` (and of `SERIALIZED_SOURCE_KEYS`) exactly once:
 *
 * - `checkedRow`, `checkedSource`: keys the advanced Overview reads from a stored row; the fast path applies the rule
 *   the full check gives each one.
 * - `uncheckedRow`, `uncheckedSource`: keys the fast path allows without a rule, because the advanced Overview does
 *   not read them from a stored row, or reads them only where a wrong value fails visibly (the reason per key).
 * - `fullDecodeRow`: keys the publisher never writes on a stored row (`enrichSessionPresentationRow` adds none of
 *   them); a row that holds one is decoded in full.
 *
 * Any other key, or a key of `fullDecodeRow`, sends the row to the full decode.
 */
export const OVERVIEW_FAST_PATH_KEYS = {
  checkedRow: [
    'activeTime',
    'ambiguous',
    'calls',
    'costActual',
    'costApprox',
    'costKnown',
    'costQuota',
    'durationMs',
    'freshTokens',
    'harness',
    'linesAdded',
    'linesDeleted',
    'model',
    'modelKey',
    'modelSegments',
    'models',
    'name',
    'origin',
    'partial',
    'projectKey',
    'projectLabel',
    'providerDisplay',
    'rowId',
    'rtkCommandCount',
    'rtkInputTokens',
    'rtkOutputTokens',
    'rtkSavedTokens',
    'searchText',
    'sortDate',
    'source',
    'tokCr',
    'tokCw',
    'tokIn',
    'tokOut',
    'tokenTotal',
    'tools',
    'turns',
    'usageUnavailable',
  ],
  // `parentSourceSessionId` tells a Codex fork whose usage its root owns from a session without token counters in the
  // Overview's unmeasured counts (`codexForkUsageOwnedByRoot`, ADR 0118).
  checkedSource: [
    'harnessKey',
    'machineId',
    'machineLabel',
    'parentSourceSessionId',
    'rootSourceSessionId',
    'sourceSessionId',
  ],
  fullDecodeRow: [
    'campaignActualUnknownCount',
    'campaignClassifierCount',
    'campaignClassifierFreshTokens',
    'campaignKey',
    'campaignQuotaUnknownCount',
    'campaignTotalCount',
    'campaignVisibleCount',
    'priceMeasurement',
  ],
  uncheckedRow: [
    // Pinned by the derived-totals check, which always runs: `activeDate` equals `endDate ?? date`, `lineDelta` the
    // checked line counts, `sessionLabel` the checked `name` (or its legacy label). The dates reach an answer only
    // through a shown campaign row (its `activeDate` and the root's spread fields), which the answer parser decodes
    // in full.
    'activeDate',
    'date',
    'endDate',
    'lineDelta',
    'sessionLabel',
    // Read on a shown row only (the campaign row's `modelLabel` and `sortModel` come from its root), which the answer
    // parser decodes in full; the other sort keys serve only the session table's sort columns.
    'modelLabel',
    'sortHarness',
    'sortMachine',
    'sortModel',
    'sortProject',
    'sortProvider',
    'sortSession',
    // Inputs of the presentation fields, read when the row was enriched, not by the Overview: the checked
    // `projectKey`, `projectLabel`, `providerDisplay` and `searchText` carry them.
    'project',
    'projectGroupId',
    'projectSourceId',
    'rawProject',
    'titleSource',
    // Read only by the session table's `subagent` sort column.
    'subagent',
    // Copied into an analytics field the executive groups do not output.
    'provider',
    // The cause of an unclassified origin group, read only when `origin` is absent; a wrong value reaches the
    // answer's origin causes, which the answer parser refuses.
    'originProvenance',
  ],
  uncheckedSource: [
    // Read by session lineage, merge and the row identity, never by the Overview.
    'artifactPath',
    'delegatedSessions',
    'launchMode',
    'sourcePath',
    'vcs',
  ],
} as const satisfies Readonly<Record<string, readonly string[]>>;

const OVERVIEW_ROW_KEYS: ReadonlySet<string> = new Set([
  ...OVERVIEW_FAST_PATH_KEYS.checkedRow,
  ...OVERVIEW_FAST_PATH_KEYS.uncheckedRow,
]);
const OVERVIEW_SOURCE_KEYS: ReadonlySet<string> = new Set([
  ...OVERVIEW_FAST_PATH_KEYS.checkedSource,
  ...OVERVIEW_FAST_PATH_KEYS.uncheckedSource,
]);

// The rules of the checked keys, each the one the full check gives the field. The checks below name every field
// (a property read by name is several times faster than a loop over a list of keys).
const usageRule = SERIALIZED_USAGE_FIELD_RULES;
const sourceRule = SERIALIZED_SOURCE_FIELD_RULES;
const presentationField = SessionPresentationFieldsSchema.fields;
const isActiveTime = Schema.is(presentationField.activeTime);
const isModelKey = Schema.is(presentationField.modelKey);
const isProjectKey = Schema.is(presentationField.projectKey);
const isProjectLabel = Schema.is(presentationField.projectLabel);
const isProviderDisplay = Schema.is(presentationField.providerDisplay);
const isRowId = Schema.is(presentationField.rowId);
const isSearchText = Schema.is(presentationField.searchText);
const isSortDate = Schema.is(presentationField.sortDate);

/** `OVERVIEW_FAST_PATH_KEYS.checkedSource`, each with its rule, in a source that holds no key outside its lists. */
const isOverviewSource = (value: unknown): boolean =>
  value === undefined ||
  (isRecord(value) &&
    hasOnlyKeys(value, OVERVIEW_SOURCE_KEYS) &&
    sourceRule.harnessKey(value.harnessKey) &&
    sourceRule.machineId(value.machineId) &&
    sourceRule.machineLabel(value.machineLabel) &&
    sourceRule.parentSourceSessionId(value.parentSourceSessionId) &&
    sourceRule.rootSourceSessionId(value.rootSourceSessionId) &&
    sourceRule.sourceSessionId(value.sourceSessionId));

/** `OVERVIEW_FAST_PATH_KEYS.checkedRow`, each with its rule. */
const hasValidOverviewFields = (row: Record<string, unknown>): boolean =>
  isActiveTime(row.activeTime) &&
  usageRule.ambiguous(row.ambiguous) &&
  usageRule.calls(row.calls) &&
  usageRule.costActual(row.costActual) &&
  usageRule.costApprox(row.costApprox) &&
  usageRule.costKnown(row.costKnown) &&
  usageRule.costQuota(row.costQuota) &&
  usageRule.durationMs(row.durationMs) &&
  usageRule.freshTokens(row.freshTokens) &&
  usageRule.harness(row.harness) &&
  usageRule.linesAdded(row.linesAdded) &&
  usageRule.linesDeleted(row.linesDeleted) &&
  usageRule.model(row.model) &&
  isModelKey(row.modelKey) &&
  usageRule.modelSegments(row.modelSegments) &&
  usageRule.models(row.models) &&
  usageRule.name(row.name) &&
  usageRule.origin(row.origin) &&
  usageRule.partial(row.partial) &&
  isProjectKey(row.projectKey) &&
  isProjectLabel(row.projectLabel) &&
  isProviderDisplay(row.providerDisplay) &&
  isRowId(row.rowId) &&
  usageRule.rtkCommandCount(row.rtkCommandCount) &&
  usageRule.rtkInputTokens(row.rtkInputTokens) &&
  usageRule.rtkOutputTokens(row.rtkOutputTokens) &&
  usageRule.rtkSavedTokens(row.rtkSavedTokens) &&
  isSearchText(row.searchText) &&
  isSortDate(row.sortDate) &&
  isOverviewSource(row.source) &&
  usageRule.tokCr(row.tokCr) &&
  usageRule.tokCw(row.tokCw) &&
  usageRule.tokIn(row.tokIn) &&
  usageRule.tokOut(row.tokOut) &&
  usageRule.tokenTotal(row.tokenTotal) &&
  usageRule.tools(row.tools) &&
  usageRule.turns(row.turns) &&
  usageRule.usageUnavailable(row.usageUnavailable);

/**
 * The fast path of the advanced Overview read, which reads every row of a served revision: whether a stored
 * presentation row holds only keys of `OVERVIEW_FAST_PATH_KEYS`' checked and unchecked lists, its checked keys pass
 * their rules, and its derived totals agree, in one pass that stops at the first failure. A row it refuses is decoded
 * in full by the caller, so a refusal costs one full decode and never changes an answer or a failure: the fast path
 * may refuse anything unusual. It never throws: a value it cannot read (one that throws while it is checked) is a
 * refusal, so the full decode names the failure. It judges a row as `JSON.parse` returns it, by its own enumerable
 * string keys: a non-enumerable or inherited key (a `priceMeasurement` on the prototype) or a symbol key escapes the
 * key-set check, which is why the readers always parse the stored JSON text first.
 */
export const isOverviewPresentationRow = (value: unknown): boolean => {
  try {
    return (
      isRecord(value) &&
      hasOnlyKeys(value, OVERVIEW_ROW_KEYS) &&
      hasValidOverviewFields(value) &&
      hasValidSerializedUsageDerivedFields(value)
    );
  } catch {
    return false;
  }
};

/** A declared list rather than `Schema.Array`: the result has always skipped holes (and kept them). */
const presentList = <T>(decode: (value: unknown) => Result.Result<unknown, unknown>, expected: string) =>
  Schema.declare(
    (value: unknown): value is T[] =>
      Array.isArray(value) &&
      value.length <= MAX_SESSION_QUERY_PAGE_SIZE &&
      value.every((entry) => Result.isSuccess(decode(entry))),
    { expected },
  );

const CampaignInstantSchema = Schema.NullOr(IsoTimestampSchema);

const isCoherentCampaignChronology = (chronology: CampaignChronology): boolean => {
  const { endedAt, observedFrom, observedTo, sessionCount, startedAt, timedSessionCount } = chronology;
  if (sessionCount < 1 || timedSessionCount > sessionCount || (observedFrom === null) !== (observedTo === null)) {
    return false;
  }
  if (observedFrom !== null && observedTo !== null && Date.parse(observedFrom) > Date.parse(observedTo)) {
    return false;
  }
  if ((startedAt === null && observedTo !== endedAt) || (endedAt === null && observedFrom !== startedAt)) {
    return false;
  }
  const insideEnvelope = [startedAt, endedAt].every(
    (bound) =>
      bound === null ||
      (observedFrom !== null &&
        observedTo !== null &&
        Date.parse(bound) >= Date.parse(observedFrom) &&
        Date.parse(bound) <= Date.parse(observedTo)),
  );
  if (!insideEnvelope) {
    return false;
  }
  if (
    timedSessionCount > 0 &&
    (startedAt === null || endedAt === null || Date.parse(startedAt) > Date.parse(endedAt))
  ) {
    return false;
  }
  return !(timedSessionCount === sessionCount && (observedFrom !== startedAt || observedTo !== endedAt));
};

/** The observed chronology of a campaign's members, with counts and bounds that agree. */
const CampaignChronologySchema = Schema.Struct({
  endedAt: CampaignInstantSchema,
  observedFrom: CampaignInstantSchema,
  observedTo: CampaignInstantSchema,
  sessionCount: NonNegativeSafeIntegerSchema,
  startedAt: CampaignInstantSchema,
  timedSessionCount: NonNegativeSafeIntegerSchema,
}).check(Schema.makeFilter(isCoherentCampaignChronology, { expected: 'a coherent campaign chronology' }));

const decodeCampaignChronology = decodeOwned(CampaignChronologySchema);

const campaignChronologyFrom = (chronology: CampaignChronology): CampaignChronology => ({
  endedAt: chronology.endedAt,
  observedFrom: chronology.observedFrom,
  observedTo: chronology.observedTo,
  sessionCount: chronology.sessionCount,
  startedAt: chronology.startedAt,
  timedSessionCount: chronology.timedSessionCount,
});

const SessionPageItemSchema = Schema.Struct({
  campaignKey: trimmedText(MAX_CURSOR_LENGTH),
  chronology: CampaignChronologySchema,
  kind: Schema.Literal('campaign'),
  row: SessionPresentationRowSchema,
}).check(
  Schema.makeFilter(
    ({ chronology, row }) => row.campaignTotalCount === undefined || chronology.sessionCount === row.campaignTotalCount,
    { expected: 'a chronology that matches its campaign member count' },
  ),
);

const decodeSessionPageItem = decodeOwned(SessionPageItemSchema);

const sessionPageItemFrom = (item: SessionPageItem): SessionPageItem => ({
  campaignKey: item.campaignKey,
  chronology: campaignChronologyFrom(item.chronology),
  kind: 'campaign',
  row: item.row,
});

const ResultCursorSchema = Schema.NullOr(
  Schema.String.check(Schema.isMaxLength(MAX_CURSOR_LENGTH), Schema.isPattern(CURSOR_PATTERN)),
);

const resultBytes = (value: unknown): number | null => {
  try {
    return new TextEncoder().encode(JSON.stringify(value)).byteLength;
  } catch {
    return null;
  }
};

/** Checks the answer as given against the result byte budget before the structure reads it. */
const withinResultBudget = <S extends Schema.Top>(schema: S) =>
  Schema.declare(
    (value: unknown): value is S['Encoded'] => {
      const bytes = resultBytes(value);
      return bytes !== null && bytes <= MAX_SESSION_QUERY_RESULT_BYTES;
    },
    { expected: `a JSON value of at most ${MAX_SESSION_QUERY_RESULT_BYTES} bytes` },
  ).pipe(Schema.decodeTo(schema));

const countsCoverPage = Schema.makeFilter(
  (result: { readonly itemCount: number; readonly items: readonly unknown[]; readonly sessionCount: number }) =>
    result.itemCount >= result.items.length && result.sessionCount >= result.items.length,
  { expected: 'counts at least as large as the returned page' },
);

export const SessionPageResultSchema = withinResultBudget(
  Schema.Struct({
    itemCount: NonNegativeSafeIntegerSchema,
    items: presentList<SessionPageItem>(decodeSessionPageItem, 'a bounded list of session page items'),
    nextCursor: ResultCursorSchema,
    requestFingerprint: Schema.String,
    revision: Schema.String,
    sessionCount: NonNegativeSafeIntegerSchema,
  }).check(countsCoverPage),
);

const decodeSessionPageResult = decodeOwned(SessionPageResultSchema);

export const SessionCampaignChildrenResultSchema = withinResultBudget(
  Schema.Struct({
    campaignKey: Schema.String,
    itemCount: NonNegativeSafeIntegerSchema,
    items: presentList<SessionPresentationRow>(decodeSessionPresentationRow, 'a bounded list of presentation rows'),
    nextCursor: ResultCursorSchema,
    requestFingerprint: Schema.String,
    revision: Schema.String,
    root: Schema.NullOr(SessionPresentationRowSchema),
    sessionCount: NonNegativeSafeIntegerSchema,
  }).check(countsCoverPage),
);

const decodeSessionCampaignChildrenResult = decodeOwned(SessionCampaignChildrenResultSchema);

export const SessionNeighborResultSchema = withinResultBudget(
  Schema.Struct({
    found: Schema.Boolean,
    next: Schema.NullOr(SessionPresentationRowSchema),
    previous: Schema.NullOr(SessionPresentationRowSchema),
    requestFingerprint: Schema.String,
    revision: Schema.String,
  }).check(
    Schema.makeFilter(({ found, next, previous }) => found || (next === null && previous === null), {
      expected: 'no neighbors when the row is missing',
    }),
  ),
);

const decodeSessionNeighborResult = decodeOwned(SessionNeighborResultSchema);

export const SessionLookupResultSchema = withinResultBudget(
  Schema.Struct({
    found: Schema.Boolean,
    requestFingerprint: Schema.String,
    revision: Schema.String,
    row: Schema.NullOr(SessionPresentationRowSchema),
  }).check(
    Schema.makeFilter(({ found, row }) => found === (row !== null), {
      expected: 'found exactly when a row is present',
    }),
  ),
);

const decodeSessionLookupResult = decodeOwned(SessionLookupResultSchema);

/** The envelope of a server answer; its data is read by the parser of the answer it carries. */
const SessionQueryServerEnvelopeSchema = withinResultBudget(
  Schema.Union([
    Schema.Struct({
      data: Schema.Unknown,
      ok: Schema.Literal(true),
      requestFingerprint: Schema.String,
      revision: Schema.String,
    }),
    Schema.Struct({
      error: Schema.Struct({
        message: Schema.String.check(Schema.isMinLength(1)),
        revision: Schema.String,
        tag: Schema.Literals(['QueryFailed', 'RevisionExpired']),
      }),
      ok: Schema.Literal(false),
      requestFingerprint: Schema.String,
      revision: Schema.String,
    }),
  ]),
);

const decodeSessionQueryServerEnvelope = decodeOwned(SessionQueryServerEnvelopeSchema);

// ---------------------------------------------------------------------------------------------------
// Refusal messages of the answers, in the order the checks have always run.
// ---------------------------------------------------------------------------------------------------

const requireNonNegativeSafeInteger = (value: unknown, label: string): number => {
  if (!Number.isSafeInteger(value) || Number(value) < 0) {
    throw new SessionQueryValidationError(`${label} must be a non-negative safe integer`);
  }
  return Number(value);
};

const requireFiniteNumberOrNull = (value: unknown, label: string): number | null => {
  if (value === null) {
    return null;
  }
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new SessionQueryValidationError(`${label} must be a finite number or null`);
  }
  return value;
};

/** A campaign's unknown-member count is a positive integer beside a known subtotal, and absent otherwise. */
const requireCampaignUnknownCount = (
  record: Record<string, unknown>,
  countKey: 'campaignActualUnknownCount' | 'campaignQuotaUnknownCount',
  valueKey: 'costActual' | 'costQuota',
  label: string,
): void => {
  const count = record[countKey];
  if (count === undefined) {
    return;
  }
  if (!Number.isSafeInteger(count) || Number(count) < 1) {
    throw new SessionQueryValidationError(`${label}.${countKey} must be a positive safe integer`);
  }
  if (record[valueKey] === null || record[valueKey] === undefined) {
    throw new SessionQueryValidationError(`${label}.${countKey} requires a known ${valueKey} subtotal`);
  }
};

// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: legacy, plan 127
const refuseSessionPresentationRow = (value: unknown, label: string, issues: readonly BoundaryIssue[]): never => {
  const record = requireRecord(value, label);
  if (!isSerializedUsageRowShape(record, SESSION_PRESENTATION_ROW_KEYS)) {
    throw new SessionQueryValidationError(`${label} contains an invalid serialized usage row`);
  }
  if (record.campaignKey === undefined && !hasValidSerializedUsageDerivedFields(record)) {
    throw new SessionQueryValidationError(`${label} contains inconsistent serialized usage totals`);
  }
  const requiredStrings = [
    'modelLabel',
    'modelKey',
    'projectLabel',
    'projectKey',
    'providerDisplay',
    'rowId',
    'searchText',
    'sortHarness',
    'sortMachine',
    'sortModel',
    'sortProject',
    'sortProvider',
    'sortSession',
  ] as const;
  for (const key of requiredStrings) {
    if (typeof record[key] !== 'string' || (key === 'rowId' && record[key].length === 0)) {
      throw new SessionQueryValidationError(`${label}.${key} must be a string`);
    }
  }
  if (record.origin !== undefined && !isSessionOrigin(record.origin)) {
    throw new SessionQueryValidationError(`${label}.origin is invalid`);
  }
  requireFiniteNumberOrNull(record.activeTime, `${label}.activeTime`);
  if (typeof record.sortDate !== 'number' || !Number.isFinite(record.sortDate)) {
    throw new SessionQueryValidationError(`${label}.sortDate must be a finite number`);
  }
  if (record.campaignKey !== undefined) {
    requireTrimmedString(record.campaignKey, `${label}.campaignKey`, MAX_CURSOR_LENGTH);
  }
  if (record.campaignClassifierCount !== undefined) {
    requireNonNegativeSafeInteger(record.campaignClassifierCount, `${label}.campaignClassifierCount`);
  }
  if (record.campaignClassifierFreshTokens !== undefined) {
    requireNonNegativeSafeInteger(record.campaignClassifierFreshTokens, `${label}.campaignClassifierFreshTokens`);
  }
  if (record.campaignTotalCount !== undefined) {
    requireNonNegativeSafeInteger(record.campaignTotalCount, `${label}.campaignTotalCount`);
  }
  if (record.campaignVisibleCount !== undefined) {
    requireNonNegativeSafeInteger(record.campaignVisibleCount, `${label}.campaignVisibleCount`);
  }
  requireCampaignUnknownCount(record, 'campaignActualUnknownCount', 'costActual', label);
  requireCampaignUnknownCount(record, 'campaignQuotaUnknownCount', 'costQuota', label);
  if (record.priceMeasurement !== undefined) {
    let priceMeasurement: ApiPriceMeasurement;
    try {
      priceMeasurement = parseApiPriceMeasurement(record.priceMeasurement);
    } catch (error) {
      throw new SessionQueryValidationError(`${label}.priceMeasurement is invalid`, { cause: error });
    }
    if (
      priceMeasurement.knownCost !== record.costApprox ||
      record.costKnown !== (priceMeasurement.state !== 'partially measured')
    ) {
      throw new SessionQueryValidationError(`${label}.priceMeasurement must match the campaign API value`);
    }
  }
  if (record.campaignVisibleCount !== undefined && record.priceMeasurement === undefined) {
    throw new SessionQueryValidationError(`${label}.priceMeasurement is required for campaign rows`);
  }
  throw new SessionQueryValidationError(boundaryFailureMessage(label, issues));
};

/** Returns the row itself once `SessionPresentationRowSchema` accepts it. */
export const parseSessionPresentationRow = (value: unknown, label: string): SessionPresentationRow => {
  const decoded = decodeSessionPresentationRow(value);
  if (Result.isFailure(decoded)) {
    return refuseSessionPresentationRow(value, label, decoded.failure);
  }
  return value as SessionPresentationRow;
};

const parseResultCursor = (value: unknown, label: string): string | null => {
  if (value === null) {
    return null;
  }
  if (typeof value !== 'string' || value.length > MAX_CURSOR_LENGTH || !CURSOR_PATTERN.test(value)) {
    throw new SessionQueryValidationError(`${label} must be a valid opaque cursor or null`);
  }
  return value;
};

const refuseCampaignChronology = (value: unknown, label: string, issues: readonly BoundaryIssue[]): never => {
  const record = requireRecord(value, label);
  assertExactKeys(
    record,
    ['startedAt', 'endedAt', 'observedFrom', 'observedTo', 'sessionCount', 'timedSessionCount'],
    label,
  );
  const instant = (key: string): string | null => {
    const next = record[key];
    if (next === null || isStrictIsoTimestamp(next)) {
      return next;
    }
    throw new SessionQueryValidationError(`${label}.${key} must be a canonical timestamp or null`);
  };
  const endedAt = instant('endedAt');
  const observedFrom = instant('observedFrom');
  const observedTo = instant('observedTo');
  const sessionCount = requireNonNegativeSafeInteger(record.sessionCount, `${label}.sessionCount`);
  const startedAt = instant('startedAt');
  const timedSessionCount = requireNonNegativeSafeInteger(record.timedSessionCount, `${label}.timedSessionCount`);
  if (sessionCount < 1 || timedSessionCount > sessionCount) {
    throw new SessionQueryValidationError(`${label} contains inconsistent member counts`);
  }
  if ((observedFrom === null) !== (observedTo === null)) {
    throw new SessionQueryValidationError(`${label} contains an incomplete observed envelope`);
  }
  if (observedFrom !== null && observedTo !== null && Date.parse(observedFrom) > Date.parse(observedTo)) {
    throw new SessionQueryValidationError(`${label} contains a reversed observed envelope`);
  }
  if ((startedAt === null && observedTo !== endedAt) || (endedAt === null && observedFrom !== startedAt)) {
    throw new SessionQueryValidationError(`${label} contains observed bounds unsupported by its timestamps`);
  }
  for (const bound of [startedAt, endedAt]) {
    if (
      bound !== null &&
      (observedFrom === null ||
        observedTo === null ||
        Date.parse(bound) < Date.parse(observedFrom) ||
        Date.parse(bound) > Date.parse(observedTo))
    ) {
      throw new SessionQueryValidationError(`${label} contains a timestamp outside the observed envelope`);
    }
  }
  if (
    timedSessionCount > 0 &&
    (startedAt === null || endedAt === null || Date.parse(startedAt) > Date.parse(endedAt))
  ) {
    throw new SessionQueryValidationError(`${label} omits valid interval bounds`);
  }
  if (timedSessionCount === sessionCount && (observedFrom !== startedAt || observedTo !== endedAt)) {
    throw new SessionQueryValidationError(`${label} contains inconsistent complete interval bounds`);
  }
  throw new SessionQueryValidationError(boundaryFailureMessage(label, issues));
};

const parseCampaignChronology = (value: unknown, label: string): CampaignChronology => {
  const decoded = decodeCampaignChronology(value);
  if (Result.isFailure(decoded)) {
    return refuseCampaignChronology(value, label, decoded.failure);
  }
  return campaignChronologyFrom(value as CampaignChronology);
};

const refuseSessionPageItem = (value: unknown, label: string, issues: readonly BoundaryIssue[]): never => {
  const record = requireRecord(value, label);
  if (record.kind !== 'campaign') {
    throw new SessionQueryValidationError(`${label}.kind is invalid`);
  }
  assertExactKeys(record, ['campaignKey', 'chronology', 'kind', 'row'], label);
  const row = parseSessionPresentationRow(record.row, `${label}.row`);
  const chronology = parseCampaignChronology(record.chronology, `${label}.chronology`);
  if (row.campaignTotalCount !== undefined && chronology.sessionCount !== row.campaignTotalCount) {
    throw new SessionQueryValidationError(`${label}.chronology does not match its campaign member count`);
  }
  requireTrimmedString(record.campaignKey, `${label}.campaignKey`, MAX_CURSOR_LENGTH);
  throw new SessionQueryValidationError(boundaryFailureMessage(label, issues));
};

const parseSessionPageItem = (value: unknown, label: string): SessionPageItem => {
  const decoded = decodeSessionPageItem(value);
  if (Result.isFailure(decoded)) {
    return refuseSessionPageItem(value, label, decoded.failure);
  }
  return sessionPageItemFrom(value as SessionPageItem);
};

const assertResultIdentity = (
  record: Record<string, unknown>,
  revision: string,
  requestFingerprint: string,
  label: string,
): void => {
  if (record.revision !== revision || record.requestFingerprint !== requestFingerprint) {
    throw new SessionQueryValidationError(`${label} has a mismatched revision or request fingerprint`);
  }
};

const answersRequest = (
  result: { readonly requestFingerprint: string; readonly revision: string },
  revision: string,
  requestFingerprint: string,
): boolean => result.revision === revision && result.requestFingerprint === requestFingerprint;

/** The issue of an answer the schema accepts but that answers another request (never a message on its own). */
const UNANSWERED_REQUEST: readonly BoundaryIssue[] = [{ message: 'does not answer its request', path: '' }];

const refuseSessionPageResult = (
  value: unknown,
  request: SessionQueryRequest,
  requestFingerprint: string,
  issues: readonly BoundaryIssue[],
): never => {
  assertSessionQueryResultSize(value, 'session page result');
  const record = requireRecord(value, 'session page result');
  assertExactKeys(
    record,
    ['itemCount', 'items', 'nextCursor', 'requestFingerprint', 'revision', 'sessionCount'],
    'session page result',
  );
  assertResultIdentity(record, request.revision, requestFingerprint, 'session page result');
  if (!Array.isArray(record.items) || record.items.length > request.pageSize) {
    throw new SessionQueryValidationError('session page result items exceed the requested page size');
  }
  const itemCount = requireNonNegativeSafeInteger(record.itemCount, 'session page result.itemCount');
  const sessionCount = requireNonNegativeSafeInteger(record.sessionCount, 'session page result.sessionCount');
  if (itemCount < record.items.length || sessionCount < record.items.length) {
    throw new SessionQueryValidationError('session page result counts are smaller than the returned page');
  }
  record.items.map((item, index) => parseSessionPageItem(item, `session page result.items[${index}]`));
  parseResultCursor(record.nextCursor, 'session page result.nextCursor');
  throw new SessionQueryValidationError(boundaryFailureMessage('session page result', issues));
};

export const parseSessionPageResult = (value: unknown, input: SessionQueryRequest): SessionPageResult =>
  prepareSessionQuery(input).validateResult(value);

const readSessionPageResult = (
  value: unknown,
  request: SessionQueryRequest,
  requestFingerprint: string,
): SessionPageResult => {
  const decoded = decodeSessionPageResult(value);
  if (Result.isFailure(decoded)) {
    return refuseSessionPageResult(value, request, requestFingerprint, decoded.failure);
  }
  if (
    !answersRequest(decoded.success, request.revision, requestFingerprint) ||
    decoded.success.items.length > request.pageSize
  ) {
    return refuseSessionPageResult(value, request, requestFingerprint, UNANSWERED_REQUEST);
  }
  const result = value as SessionPageResult;
  return {
    itemCount: result.itemCount,
    items: result.items.map(sessionPageItemFrom),
    nextCursor: result.nextCursor,
    requestFingerprint,
    revision: request.revision,
    sessionCount: result.sessionCount,
  };
};

const refuseSessionCampaignChildrenResult = (
  value: unknown,
  request: SessionCampaignChildrenRequest,
  requestFingerprint: string,
  issues: readonly BoundaryIssue[],
): never => {
  assertSessionQueryResultSize(value, 'campaign children result');
  const record = requireRecord(value, 'campaign children result');
  assertExactKeys(
    record,
    ['campaignKey', 'itemCount', 'items', 'nextCursor', 'requestFingerprint', 'revision', 'root', 'sessionCount'],
    'campaign children result',
  );
  assertResultIdentity(record, request.query.revision, requestFingerprint, 'campaign children result');
  if (record.campaignKey !== request.campaignKey) {
    throw new SessionQueryValidationError('campaign children result has a mismatched campaign key');
  }
  if (!Array.isArray(record.items) || record.items.length > request.query.pageSize) {
    throw new SessionQueryValidationError('campaign children result items exceed the requested page size');
  }
  const itemCount = requireNonNegativeSafeInteger(record.itemCount, 'campaign children result.itemCount');
  const sessionCount = requireNonNegativeSafeInteger(record.sessionCount, 'campaign children result.sessionCount');
  if (itemCount < record.items.length || sessionCount < record.items.length) {
    throw new SessionQueryValidationError('campaign children result counts are smaller than the returned page');
  }
  const root = record.root === null ? null : parseSessionPresentationRow(record.root, 'campaign children result.root');
  if (root && sessionCampaignIdentityForRow(root).campaignKey !== request.campaignKey) {
    throw new SessionQueryValidationError('campaign children result root has a mismatched campaign key');
  }
  record.items.map((item, index) => parseSessionPresentationRow(item, `campaign children result.items[${index}]`));
  parseResultCursor(record.nextCursor, 'campaign children result.nextCursor');
  throw new SessionQueryValidationError(boundaryFailureMessage('campaign children result', issues));
};

export const parseSessionCampaignChildrenResult = (
  value: unknown,
  input: SessionCampaignChildrenRequest,
): SessionCampaignChildrenResult => prepareSessionCampaignChildren(input).validateResult(value);

const readSessionCampaignChildrenResult = (
  value: unknown,
  request: SessionCampaignChildrenRequest,
  requestFingerprint: string,
): SessionCampaignChildrenResult => {
  const decoded = decodeSessionCampaignChildrenResult(value);
  if (Result.isFailure(decoded)) {
    return refuseSessionCampaignChildrenResult(value, request, requestFingerprint, decoded.failure);
  }
  const { root } = decoded.success;
  if (
    !answersRequest(decoded.success, request.query.revision, requestFingerprint) ||
    decoded.success.campaignKey !== request.campaignKey ||
    decoded.success.items.length > request.query.pageSize ||
    (root !== null && sessionCampaignIdentityForRow(root).campaignKey !== request.campaignKey)
  ) {
    return refuseSessionCampaignChildrenResult(value, request, requestFingerprint, UNANSWERED_REQUEST);
  }
  const result = value as SessionCampaignChildrenResult;
  return {
    campaignKey: request.campaignKey,
    itemCount: result.itemCount,
    items: result.items.map((item) => item),
    nextCursor: result.nextCursor,
    requestFingerprint,
    revision: request.query.revision,
    root: result.root,
    sessionCount: result.sessionCount,
  };
};

const refuseSessionNeighborResult = (
  value: unknown,
  request: SessionNeighborRequest,
  requestFingerprint: string,
  issues: readonly BoundaryIssue[],
): never => {
  assertSessionQueryResultSize(value, 'session neighbor result');
  const record = requireRecord(value, 'session neighbor result');
  assertExactKeys(record, ['found', 'next', 'previous', 'requestFingerprint', 'revision'], 'session neighbor result');
  assertResultIdentity(record, request.query.revision, requestFingerprint, 'session neighbor result');
  if (typeof record.found !== 'boolean') {
    throw new SessionQueryValidationError('session neighbor result.found must be a boolean');
  }
  const next = record.next === null ? null : parseSessionPresentationRow(record.next, 'session neighbor result.next');
  const previous =
    record.previous === null ? null : parseSessionPresentationRow(record.previous, 'session neighbor result.previous');
  if (!record.found && (next !== null || previous !== null)) {
    throw new SessionQueryValidationError('a missing session neighbor result cannot contain neighbors');
  }
  throw new SessionQueryValidationError(boundaryFailureMessage('session neighbor result', issues));
};

export const parseSessionNeighborResult = (value: unknown, input: SessionNeighborRequest): SessionNeighborResult =>
  prepareSessionNeighbor(input).validateResult(value);

const readSessionNeighborResult = (
  value: unknown,
  request: SessionNeighborRequest,
  requestFingerprint: string,
): SessionNeighborResult => {
  const decoded = decodeSessionNeighborResult(value);
  if (Result.isFailure(decoded)) {
    return refuseSessionNeighborResult(value, request, requestFingerprint, decoded.failure);
  }
  if (!answersRequest(decoded.success, request.query.revision, requestFingerprint)) {
    return refuseSessionNeighborResult(value, request, requestFingerprint, UNANSWERED_REQUEST);
  }
  const result = value as SessionNeighborResult;
  return {
    found: result.found,
    next: result.next,
    previous: result.previous,
    requestFingerprint,
    revision: request.query.revision,
  };
};

const refuseSessionQueryServerResult = (
  value: unknown,
  revision: string,
  requestFingerprint: string,
  issues: readonly BoundaryIssue[],
): never => {
  assertSessionQueryResultSize(value, 'session query server result');
  const record = requireRecord(value, 'session query server result');
  if (record.ok === true) {
    assertExactKeys(record, ['data', 'ok', 'requestFingerprint', 'revision'], 'session query server result');
    assertResultIdentity(record, revision, requestFingerprint, 'session query server result');
    throw new SessionQueryValidationError(boundaryFailureMessage('session query server result', issues));
  }
  if (record.ok !== false) {
    throw new SessionQueryValidationError('session query server result.ok must be a boolean');
  }
  assertExactKeys(record, ['error', 'ok', 'requestFingerprint', 'revision'], 'session query server result');
  assertResultIdentity(record, revision, requestFingerprint, 'session query server result');
  const error = requireRecord(record.error, 'session query server result.error');
  assertExactKeys(error, ['message', 'revision', 'tag'], 'session query server result.error');
  if (
    (error.tag !== 'QueryFailed' && error.tag !== 'RevisionExpired') ||
    error.revision !== revision ||
    typeof error.message !== 'string' ||
    error.message.length === 0
  ) {
    throw new SessionQueryValidationError('session query server result.error is invalid');
  }
  throw new SessionQueryValidationError(boundaryFailureMessage('session query server result', issues));
};

const parseSessionQueryServerResult = <Data>(
  value: unknown,
  revision: string,
  requestFingerprint: string,
  parseData: (data: unknown) => Data,
): SessionQueryServerResult<Data> => {
  const decoded = decodeSessionQueryServerEnvelope(value);
  if (Result.isFailure(decoded)) {
    return refuseSessionQueryServerResult(value, revision, requestFingerprint, decoded.failure);
  }
  const envelope = decoded.success;
  if (
    !answersRequest(envelope, revision, requestFingerprint) ||
    (!envelope.ok && envelope.error.revision !== revision)
  ) {
    return refuseSessionQueryServerResult(value, revision, requestFingerprint, UNANSWERED_REQUEST);
  }
  if (envelope.ok) {
    return { data: parseData((value as { data: unknown }).data), ok: true, requestFingerprint, revision };
  }
  const { error } = value as { error: SessionQueryProtocolError };
  return {
    error: { message: error.message, revision, tag: error.tag },
    ok: false,
    requestFingerprint,
    revision,
  };
};

export const parseSessionPageServerResult = (
  value: unknown,
  input: SessionQueryRequest,
): SessionQueryServerResult<SessionPageResult> => prepareSessionQuery(input).validateServerResult(value);

export const parseSessionCampaignChildrenServerResult = (
  value: unknown,
  input: SessionCampaignChildrenRequest,
): SessionQueryServerResult<SessionCampaignChildrenResult> =>
  prepareSessionCampaignChildren(input).validateServerResult(value);

const refuseSessionLookupResult = (
  value: unknown,
  request: SessionLookupRequest,
  requestFingerprint: string,
  issues: readonly BoundaryIssue[],
): never => {
  assertSessionQueryResultSize(value, 'session lookup result');
  const record = requireRecord(value, 'session lookup result');
  assertExactKeys(record, ['found', 'requestFingerprint', 'revision', 'row'], 'session lookup result');
  assertResultIdentity(record, request.revision, requestFingerprint, 'session lookup result');
  if (typeof record.found !== 'boolean') {
    throw new SessionQueryValidationError('session lookup result.found must be a boolean');
  }
  const row = record.row === null ? null : parseSessionPresentationRow(record.row, 'session lookup result.row');
  if (record.found !== (row !== null)) {
    throw new SessionQueryValidationError('session lookup result.found must match the presence of its row');
  }
  if (row !== null && !lookupRowMatchesRequest(row, request)) {
    throw new SessionQueryValidationError('session lookup result.row does not match the requested identity');
  }
  throw new SessionQueryValidationError(boundaryFailureMessage('session lookup result', issues));
};

const lookupRowMatchesRequest = (row: SessionPresentationRow, request: SessionLookupRequest): boolean =>
  row.rowId === request.rowId || (request.source !== undefined && sessionRowMatchesLookupSource(row, request.source));

export const parseSessionLookupResult = (value: unknown, input: SessionLookupRequest): SessionLookupResult => {
  const request = parseSessionLookupRequest(input);
  const requestFingerprint = sessionLookupFingerprint(request);
  const decoded = decodeSessionLookupResult(value);
  if (Result.isFailure(decoded)) {
    return refuseSessionLookupResult(value, request, requestFingerprint, decoded.failure);
  }
  const { row } = decoded.success;
  if (
    !answersRequest(decoded.success, request.revision, requestFingerprint) ||
    (row !== null && !lookupRowMatchesRequest(row, request))
  ) {
    return refuseSessionLookupResult(value, request, requestFingerprint, UNANSWERED_REQUEST);
  }
  const result = value as SessionLookupResult;
  return { found: result.found, requestFingerprint, revision: request.revision, row: result.row };
};

export const parseSessionLookupServerResult = (
  value: unknown,
  input: SessionLookupRequest,
): SessionQueryServerResult<SessionLookupResult> => {
  const request = parseSessionLookupRequest(input);
  return parseSessionQueryServerResult(value, request.revision, sessionLookupFingerprint(request), (data) =>
    parseSessionLookupResult(data, request),
  );
};

export const parseSessionNeighborServerResult = (
  value: unknown,
  input: SessionNeighborRequest,
): SessionQueryServerResult<SessionNeighborResult> => prepareSessionNeighbor(input).validateServerResult(value);

export const localTimeCellForTimestamp = (timestamp: number, timeZone = 'UTC'): LocalTimeCell => {
  const { hour, weekday } = zonedWeekdayHourForTimestamp(timestamp, timeZone);
  if (!(isLocalTimeHour(hour) && isLocalTimeWeekday(weekday))) {
    throw new Error('Cannot derive a local time cell from an invalid timestamp');
  }
  return { hour, weekday };
};

export const activeTimeMatchesLocalTimeCell = (
  activeTime: number | null,
  cell: LocalTimeCell | undefined,
  timeZone = 'UTC',
): boolean => {
  if (cell === undefined) {
    return true;
  }
  if (activeTime === null || !Number.isFinite(activeTime)) {
    return false;
  }
  const activeCell = localTimeCellForTimestamp(activeTime, timeZone);
  return activeCell.weekday === cell.weekday && activeCell.hour === cell.hour;
};

const activeTimeForRow = (row: SerializedRow): number | null => {
  const value = row.activeDate ?? row.date;
  if (!value) {
    return null;
  }
  const time = new Date(value).getTime();
  return Number.isFinite(time) ? time : null;
};

export const sessionRowIdentity = (row: SerializedRow): string =>
  `session-row-v1:${fnv1a64(
    JSON.stringify([
      row.source?.machineId ?? '',
      row.source?.sourceSessionId ?? '',
      row.projectSourceId ?? '',
      row.source?.sourcePath ?? '',
      row.source?.artifactPath ?? '',
      row.activeDate ?? row.date ?? '',
      row.harness,
      row.provider,
      row.model,
      row.models ?? [],
      row.project,
      row.sessionLabel,
    ]),
  )}`;

const sessionModelLabel = (row: SerializedRow): string => (row.models?.length ? row.models.join(' → ') : row.model);

export const sessionModelKeys = (row: SerializedRow): string[] => [
  ...new Set([
    ...usageRowModelContributions(row).map(({ key }) => key),
    ...(row.models?.length ? row.models : [row.model]).map((model) => modelGroupKey(model)),
  ]),
];

const providerPresentationLabel = (provider: string): string =>
  provider.replace(OPENCODE_PROVIDER_SUFFIX, ' · via OpenCode');

export const enrichSessionPresentationRow = (row: SerializedRow): SessionPresentationRow => {
  const activeTime = activeTimeForRow(row);
  const modelLabel = sessionModelLabel(row);
  const modelKey = modelGroupKey(row.model);
  const projectLabel = row.project || '(unknown)';
  const projectKey =
    row.projectGroupId ??
    row.projectSourceId ??
    (normalizeProjectIdentity(row.rawProject ?? projectLabel) || '(unknown)');
  const providerDisplay = providerPresentationLabel(row.provider);
  const machineLabel = row.source?.machineLabel ?? '';
  return {
    ...row,
    activeTime,
    modelLabel,
    modelKey,
    projectLabel,
    projectKey,
    providerDisplay,
    rowId: sessionRowIdentity(row),
    searchText:
      `${row.sessionLabel} ${row.project} ${row.rawProject ?? ''} ${projectLabel} ${modelLabel} ${row.provider} ${providerDisplay} ${row.harness} ${machineLabel}`.toLowerCase(),
    sortDate: activeTime ?? 0,
    sortHarness: row.harness.toLowerCase(),
    sortMachine: machineLabel.toLowerCase(),
    sortModel: modelKey.toLowerCase(),
    sortProject: projectLabel.toLowerCase(),
    sortProvider: providerDisplay.toLowerCase(),
    sortSession: row.sessionLabel.toLowerCase(),
  };
};

export const sortValueForSessionColumn = (row: SessionPresentationRow, columnId: SessionSortField): number | string => {
  switch (columnId) {
    case 'date':
      return row.sortDate;
    case 'session':
      return row.sortSession;
    case 'harness':
      return row.sortHarness;
    case 'machine':
      return row.sortMachine;
    case 'provider':
      return row.sortProvider;
    case 'project':
      return row.sortProject;
    case 'model':
      return row.sortModel;
    case 'tokIn':
      return row.tokIn;
    case 'tokOut':
      return row.tokOut;
    case 'cache':
      return row.tokCr;
    case 'tokCw':
      return row.tokCw;
    case 'fresh':
      return row.freshTokens;
    case 'total':
      return row.tokenTotal;
    case 'rtkSaved':
      return rtkSavingsPct(row) ?? 0;
    case 'cost':
      return row.costKnown || row.costApprox > 0 ? row.costApprox : Number.NEGATIVE_INFINITY;
    case 'actual':
      return row.costActual ?? Number.NEGATIVE_INFINITY;
    case 'quota':
      return row.costQuota ?? 0;
    case 'duration':
      return row.durationMs ?? 0;
    case 'calls':
      return row.calls;
    case 'turns':
      return row.turns;
    case 'tools':
      return row.tools;
    case 'lines':
      return row.lineDelta ?? 0;
    case 'subagent':
      return row.subagent ? 1 : 0;
    case 'partial':
      return row.partial ? 1 : 0;
    case 'ambiguous':
      return row.ambiguous ? 1 : 0;
    default:
      throw new Error(`Unknown session sort field: ${columnId}`);
  }
};

const compareSortValues = (left: number | string, right: number | string): number => {
  if (typeof left === 'string' || typeof right === 'string') {
    return compareSessionTextValues(String(left), String(right));
  }
  if (left === right) {
    return 0;
  }
  return left > right ? 1 : -1;
};

export const compareSessionPresentationRows =
  (sorting: readonly { desc: boolean; id: string }[]) =>
  (left: SessionPresentationRow, right: SessionPresentationRow): number => {
    for (const sort of sorting) {
      if (!isSessionSortField(sort.id)) {
        continue;
      }
      const comparison = compareSortValues(
        sortValueForSessionColumn(left, sort.id),
        sortValueForSessionColumn(right, sort.id),
      );
      if (comparison !== 0) {
        return sort.desc ? -comparison : comparison;
      }
    }
    return compareSessionIdentityValues(left.rowId, right.rowId);
  };

export const buildSortedSessionPresentationRows = (
  rows: SessionPresentationRow[],
  sorting: readonly { desc: boolean; id: string }[],
): SessionPresentationRow[] => [...rows].sort(compareSessionPresentationRows(sorting));

export const sessionCampaignKeyFor = (row: SessionPresentationRow, rootSourceSessionId: string): string =>
  [row.source?.machineId ?? 'local', row.source?.harnessKey ?? row.harness, rootSourceSessionId].join(':');

// Missing lineage defaults to the row itself, which makes a parentless automated review a standalone
// campaign. An explicitly declared root remains authoritative and is validated when the campaign is built.
export const sessionCampaignIdentityForRow = (row: SessionPresentationRow) => {
  const declaredSourceSessionId = row.source?.sourceSessionId ?? null;
  const declaredRootSourceSessionId = row.source?.rootSourceSessionId ?? null;
  const sourceSessionId = declaredSourceSessionId ?? row.rowId;
  const rootSourceSessionId = declaredRootSourceSessionId ?? declaredSourceSessionId ?? row.rowId;
  return {
    campaignKey: sessionCampaignKeyFor(row, rootSourceSessionId),
    rootSourceSessionId,
    sourceSessionId,
  };
};

const sumNullable = (
  rows: SessionPresentationRow[],
  value: (row: SessionPresentationRow) => number | null | undefined,
): number | null => {
  let present = false;
  let total = 0;
  for (const row of rows) {
    const next = value(row);
    if (next == null) {
      continue;
    }
    present = true;
    total += next;
  }
  return present ? total : null;
};

const campaignRootFromRows = (rows: SessionPresentationRow[]): SessionPresentationRow | undefined =>
  rows.find((row) => {
    const sourceSessionId = row.source?.sourceSessionId;
    return Boolean(sourceSessionId && sourceSessionId === row.source?.rootSourceSessionId);
  });

/**
 * The root duration represents the orchestrator's active work. Child
 * rollout spans overlap the root and each other, so summing them inflates the
 * campaign duration.
 */
export const buildSessionCampaignTotals = (
  rows: SessionPresentationRow[],
  campaignRoot = campaignRootFromRows(rows),
): SessionCampaignTotals => {
  const priceMeasurement = combineApiPriceMeasurements(rows.map(usageRowApiPriceMeasurement));
  return {
    // Unknown stays unknown (null); a sum of known and unknown members is a known subtotal (ADR 0016).
    actualCost: sumNullable(rows, (row) => row.costActual),
    actualUnknownCount: rows.filter((row) => row.costActual == null).length,
    cacheRead: rows.reduce((sum, row) => sum + row.tokCr, 0),
    cacheWrite: rows.reduce((sum, row) => sum + row.tokCw, 0),
    calls: rows.reduce((sum, row) => sum + row.calls, 0),
    costKnown: priceMeasurement.state !== 'partially measured',
    costQuota: sumNullable(rows, (row) => row.costQuota),
    durationMs: campaignRoot?.durationMs ?? null,
    freshTokens: rows.reduce((sum, row) => sum + row.freshTokens, 0),
    lineDelta: sumNullable(rows, (row) => row.lineDelta),
    linesAdded: sumNullable(rows, (row) => row.linesAdded),
    linesDeleted: sumNullable(rows, (row) => row.linesDeleted),
    priceMeasurement,
    quotaDeclared: rows.some((row) => Object.hasOwn(row, 'costQuota')),
    quotaUnknownCount: rows.filter((row) => row.costQuota == null).length,
    rtkCommandCount: rows.reduce((sum, row) => sum + (row.rtkCommandCount ?? 0), 0),
    rtkInputTokens: rows.reduce((sum, row) => sum + (row.rtkInputTokens ?? 0), 0),
    rtkOutputTokens: rows.reduce((sum, row) => sum + (row.rtkOutputTokens ?? 0), 0),
    rtkSavedTokens: rows.reduce((sum, row) => sum + (row.rtkSavedTokens ?? 0), 0),
    tokenTotal: rows.reduce((sum, row) => sum + row.tokenTotal, 0),
    tokIn: rows.reduce((sum, row) => sum + row.tokIn, 0),
    tokOut: rows.reduce((sum, row) => sum + row.tokOut, 0),
    tools: rows.reduce((sum, row) => sum + row.tools, 0),
    totalCost: priceMeasurement.knownCost,
    turns: rows.reduce((sum, row) => sum + row.turns, 0),
  };
};

export const buildSessionCampaignViews = (
  allRows: SessionPresentationRow[],
  visibleRows: SessionPresentationRow[],
): SessionCampaignView[] => {
  const visibleIds = new Set(visibleRows.map((row) => row.rowId));
  const groups = new Map<string, SessionPresentationRow[]>();
  for (const row of allRows) {
    const identity = sessionCampaignIdentityForRow(row);
    const group = groups.get(identity.campaignKey) ?? [];
    group.push(row);
    groups.set(identity.campaignKey, group);
  }

  const campaigns: SessionCampaignView[] = [];
  for (const [campaignKey, rows] of groups) {
    const firstIdentity = sessionCampaignIdentityForRow(rows[0]!);
    const root =
      rows.find(
        (row) =>
          row.source?.sourceSessionId === firstIdentity.rootSourceSessionId ||
          (!row.source?.sourceSessionId && row.rowId === firstIdentity.rootSourceSessionId),
      ) ?? (rows.some((row) => row.origin === 'classifier') ? undefined : rows[0]);
    if (!root) {
      throw new Error(`Classifier campaign ${campaignKey} has no resolvable parent session`);
    }
    const allChildren = rows.filter((row) => row !== root);
    // A parentless automated review is the campaign root itself, not a
    // classifier child to roll up into its own totals a second time.
    const allClassifiers = rows.filter((row) => row !== root && row.origin === 'classifier');
    const matchedRows = rows.filter((row) => visibleIds.has(row.rowId));
    if (matchedRows.length === 0) {
      continue;
    }
    const visibleIdsWithClassifierRollup = new Set([...matchedRows, ...allClassifiers].map((row) => row.rowId));
    const visibleRowsForTotals = rows.filter((row) => visibleIdsWithClassifierRollup.has(row.rowId));
    const visibleChildren = allChildren.filter((row) => visibleIdsWithClassifierRollup.has(row.rowId));
    campaigns.push({
      allChildren,
      allClassifiers,
      allRows: rows,
      allTotals: buildSessionCampaignTotals(rows, root),
      campaignKey,
      matchedRows,
      root,
      rootSourceSessionId: firstIdentity.rootSourceSessionId,
      totalCount: rows.length,
      visibleChildren,
      visibleCount: matchedRows.length,
      visibleRows: visibleRowsForTotals,
      visibleTotals: buildSessionCampaignTotals(visibleRowsForTotals, root),
    });
  }
  return campaigns;
};

export interface SessionCampaignTimelineIdentity {
  key: string;
  label: string;
}

export const buildSessionCampaignTimelineIdentities = (
  rows: SessionPresentationRow[],
): ReadonlyMap<string, SessionCampaignTimelineIdentity> => {
  const identities = new Map<string, SessionCampaignTimelineIdentity>();
  for (const row of rows) {
    identities.set(row.rowId, { key: `session:${row.rowId}`, label: row.sessionLabel });
  }
  for (const campaign of buildSessionCampaignViews(rows, rows)) {
    const identity = { key: `campaign:${campaign.campaignKey}`, label: campaign.root.sessionLabel };
    for (const row of campaign.allRows) {
      identities.set(row.rowId, identity);
    }
  }
  return identities;
};

const campaignSortValue = (campaign: SessionCampaignView, columnId: SessionSortField): number | string => {
  const { matchedRows, root, visibleRows, visibleTotals: totals } = campaign;
  switch (columnId) {
    case 'date':
      return Math.max(...matchedRows.map((row) => row.sortDate));
    case 'tokIn':
      return totals.tokIn;
    case 'tokOut':
      return totals.tokOut;
    case 'cache':
      return totals.cacheRead;
    case 'tokCw':
      return totals.cacheWrite;
    case 'fresh':
      return totals.freshTokens;
    case 'total':
      return totals.tokenTotal;
    case 'rtkSaved':
      return totals.rtkInputTokens ? (totals.rtkSavedTokens / totals.rtkInputTokens) * 100 : 0;
    case 'cost':
      return totals.costKnown || totals.totalCost > 0 ? totals.totalCost : Number.NEGATIVE_INFINITY;
    // An unknown campaign value sorts like an unknown child value (`sortValueForSessionColumn`).
    case 'actual':
      return totals.actualCost ?? Number.NEGATIVE_INFINITY;
    case 'quota':
      return totals.costQuota ?? 0;
    case 'duration':
      return totals.durationMs ?? 0;
    case 'calls':
      return totals.calls;
    case 'turns':
      return totals.turns;
    case 'tools':
      return totals.tools;
    case 'lines':
      return totals.lineDelta ?? 0;
    case 'subagent':
      return visibleRows.some((row) => row.subagent) ? 1 : 0;
    case 'partial':
      return visibleRows.some((row) => row.partial) ? 1 : 0;
    case 'ambiguous':
      return visibleRows.some((row) => row.ambiguous) ? 1 : 0;
    default:
      return sortValueForSessionColumn(root, columnId);
  }
};

const campaignItemIdentity = (item: SessionCampaignTableItem): string => `campaign:${item.campaign.campaignKey}`;

const campaignItemSortValue = (item: SessionCampaignTableItem, columnId: SessionSortField): number | string =>
  campaignSortValue(item.campaign, columnId);

const compareCampaignItems =
  (sorting: readonly { desc: boolean; id: string }[]) =>
  (left: SessionCampaignTableItem, right: SessionCampaignTableItem): number => {
    for (const sort of sorting) {
      if (!isSessionSortField(sort.id)) {
        continue;
      }
      const comparison = compareSortValues(campaignItemSortValue(left, sort.id), campaignItemSortValue(right, sort.id));
      if (comparison !== 0) {
        return sort.desc ? -comparison : comparison;
      }
    }
    return compareSessionIdentityValues(campaignItemIdentity(left), campaignItemIdentity(right));
  };

export const buildSessionCampaignTableItems = (
  allRows: SessionPresentationRow[],
  visibleRows: SessionPresentationRow[],
  sorting: readonly { desc: boolean; id: string }[],
  preparedCampaigns?: SessionCampaignView[],
): SessionCampaignTableItem[] => {
  const campaigns = preparedCampaigns ?? buildSessionCampaignViews(allRows, visibleRows);
  const campaignByKey = new Map(campaigns.map((campaign) => [campaign.campaignKey, campaign]));
  const emittedCampaigns = new Set<string>();
  const items: SessionCampaignTableItem[] = [];

  for (const row of visibleRows) {
    const identity = sessionCampaignIdentityForRow(row);
    const campaign = campaignByKey.get(identity.campaignKey);
    if (campaign && !emittedCampaigns.has(campaign.campaignKey)) {
      emittedCampaigns.add(campaign.campaignKey);
      items.push({ campaign, children: campaign.visibleChildren, kind: 'campaign', row: campaign.root });
    }
  }
  for (const campaign of campaigns) {
    if (!emittedCampaigns.has(campaign.campaignKey)) {
      emittedCampaigns.add(campaign.campaignKey);
      items.push({ campaign, children: campaign.visibleChildren, kind: 'campaign', row: campaign.root });
    }
  }
  return items.sort(compareCampaignItems(sorting));
};

/**
 * A campaign row's actual cost and subscription value. Unknown stays `null`; a known subtotal that
 * left members out carries their count, so it presents as a lower bound (ADR 0016). Subscription
 * value is declared only when a contributing member declares it, as on session rows (only the
 * Cursor export does). Exported so the SQLite projection emits exactly the same keys (ADR 0018).
 */
export const sessionCampaignCostFields = (
  totals: Pick<
    SessionCampaignTotals,
    'actualCost' | 'actualUnknownCount' | 'costQuota' | 'quotaDeclared' | 'quotaUnknownCount'
  >,
): Pick<
  SessionPresentationRow,
  'campaignActualUnknownCount' | 'campaignQuotaUnknownCount' | 'costActual' | 'costQuota'
> => ({
  costActual: totals.actualCost,
  ...(totals.actualCost !== null && totals.actualUnknownCount > 0
    ? { campaignActualUnknownCount: totals.actualUnknownCount }
    : {}),
  ...(totals.quotaDeclared ? { costQuota: totals.costQuota } : {}),
  ...(totals.costQuota !== null && totals.quotaUnknownCount > 0
    ? { campaignQuotaUnknownCount: totals.quotaUnknownCount }
    : {}),
});

export const sessionCampaignDisplayRow = (
  campaign: SessionCampaignView,
  sorting: readonly { desc: boolean; id: string }[],
  includeChildren = true,
): SessionPresentationRow => {
  const totals = campaign.visibleTotals;
  const rootWithoutModelAttribution = { ...campaign.root };
  Reflect.deleteProperty(rootWithoutModelAttribution, 'modelSegments');
  // The campaign declares its own subscription value (`sessionCampaignCostFields`), never the root's.
  Reflect.deleteProperty(rootWithoutModelAttribution, 'costQuota');
  const latestVisibleRow = campaign.matchedRows.reduce(
    (latest, row) => (row.sortDate > latest.sortDate ? row : latest),
    campaign.matchedRows[0] ?? campaign.root,
  );
  return {
    ...rootWithoutModelAttribution,
    activeDate: latestVisibleRow.activeDate,
    activeTime: latestVisibleRow.activeTime,
    ambiguous: campaign.visibleRows.some((row) => row.ambiguous),
    campaignClassifierCount: campaign.allClassifiers.length,
    campaignClassifierFreshTokens: campaign.allClassifiers.reduce((sum, row) => sum + row.freshTokens, 0),
    campaignKey: campaign.campaignKey,
    campaignTotalCount: campaign.totalCount,
    campaignVisibleCount: campaign.visibleCount,
    calls: totals.calls,
    ...(includeChildren ? { children: buildSortedSessionPresentationRows(campaign.visibleChildren, sorting) } : {}),
    ...sessionCampaignCostFields(totals),
    costApprox: totals.totalCost,
    costKnown: totals.costKnown,
    durationMs: totals.durationMs,
    freshTokens: totals.freshTokens,
    lineDelta: totals.lineDelta,
    linesAdded: totals.linesAdded,
    linesDeleted: totals.linesDeleted,
    // The latest child only controls campaign recency; model identity remains
    // representative of the root orchestrator session.
    model: campaign.root.model,
    modelKey: campaign.root.modelKey,
    modelLabel: campaign.root.modelLabel,
    partial: campaign.visibleRows.some((row) => row.partial),
    priceMeasurement: totals.priceMeasurement,
    rtkCommandCount: totals.rtkCommandCount,
    rtkInputTokens: totals.rtkInputTokens,
    rtkOutputTokens: totals.rtkOutputTokens,
    rtkSavedTokens: totals.rtkSavedTokens,
    sessionLabel: campaign.root.sessionLabel,
    sortDate: latestVisibleRow.sortDate,
    sortModel: campaign.root.sortModel,
    tokCr: totals.cacheRead,
    tokCw: totals.cacheWrite,
    tokenTotal: totals.tokenTotal,
    tokIn: totals.tokIn,
    tokOut: totals.tokOut,
    tools: totals.tools,
    turns: totals.turns,
    usageUnavailable: campaign.visibleRows.every((row) => row.usageUnavailable),
  };
};

export const campaignBadgeLabelForSessionRow = (row: SessionPresentationRow): string | null => {
  if (!row.campaignKey || row.campaignTotalCount == null || row.campaignVisibleCount == null) {
    return null;
  }
  // A one-session campaign is just a session; the qualifier only earns its
  // place when there are members to qualify. A filtered campaign says how
  // many of its members the current filters show.
  if (row.campaignTotalCount <= 1) {
    return null;
  }
  const count =
    row.campaignVisibleCount < row.campaignTotalCount
      ? `${row.campaignVisibleCount} of ${row.campaignTotalCount}`
      : `${row.campaignVisibleCount}`;
  return `Campaign · ${count} sessions`;
};

export const classifierRollupLabelForSessionRow = (row: SessionPresentationRow): string | null => {
  const count = row.campaignClassifierCount ?? 0;
  return count > 0 ? `+ ${count} automated ${count === 1 ? 'review' : 'reviews'}` : null;
};

const matchesExactFields = (row: SessionPresentationRow, fields: SessionFieldFilters): boolean => {
  if (
    fields.campaign !== undefined &&
    !fieldValues(fields.campaign).includes(sessionCampaignIdentityForRow(row).campaignKey)
  ) {
    return false;
  }
  if (fields.provider !== undefined && !fieldValues(fields.provider).includes(row.providerDisplay)) {
    return false;
  }
  if (fields.model !== undefined && !sessionModelKeys(row).some((key) => fieldValues(fields.model).includes(key))) {
    return false;
  }
  if (fields.project !== undefined && !fieldValues(fields.project).includes(row.projectKey)) {
    return false;
  }
  return true;
};

export const matchesSessionQuery = (
  row: SessionPresentationRow,
  request: Pick<SessionQueryRequest, 'filters' | 'range'>,
  timeZone: string,
): boolean => {
  const { fields } = request.filters;
  if (request.filters.query && !row.searchText.includes(request.filters.query)) {
    return false;
  }
  if (request.filters.harness.length && !request.filters.harness.includes(row.harness)) {
    return false;
  }
  if (request.filters.machine.length && !request.filters.machine.includes(row.source?.machineId ?? '')) {
    return false;
  }
  if (!activeTimeMatchesLocalTimeCell(row.activeTime, request.filters.localTimeCell, timeZone)) {
    return false;
  }
  if (request.filters.origin?.length && row.origin !== undefined && !request.filters.origin.includes(row.origin)) {
    return false;
  }
  if (!matchesExactFields(row, fields)) {
    return false;
  }
  if (request.range.from && (row.activeTime === null || row.activeTime < Date.parse(request.range.from))) {
    return false;
  }
  if (request.range.to && (row.activeTime === null || row.activeTime > Date.parse(request.range.to))) {
    return false;
  }
  return true;
};

const cursorScopeHash = (revision: string, requestFingerprint: string): string =>
  fnv1a64(`${revision}\n${requestFingerprint}`);

const parseCursorScope = (
  request: Pick<SessionQueryRequest, 'cursor' | 'revision'>,
  requestFingerprint: string,
): { cursor: string | null; requestFingerprint: string; revision: string } => ({
  cursor: parseCursor(request.cursor),
  requestFingerprint: requireTrimmedString(requestFingerprint, 'requestFingerprint'),
  revision: parseSessionRevision(request.revision),
});

const offsetFromCursor = (cursor: string | null, revision: string, requestFingerprint: string): number => {
  if (cursor === null) {
    return 0;
  }
  const match = CURSOR_PATTERN.exec(cursor);
  if (!match || match[1] !== cursorScopeHash(revision, requestFingerprint)) {
    throw new SessionQueryCursorError('Session query cursor does not match the requested revision and query');
  }
  const offset = Number.parseInt(match[2] ?? '', 36);
  if (!Number.isSafeInteger(offset) || offset < 0) {
    throw new SessionQueryCursorError('Session query cursor contains an invalid offset');
  }
  return offset;
};

/** Validate an opaque cursor and return its storage offset for a validated query scope. */
export const sessionQueryPageOffset = (
  request: Pick<SessionQueryRequest, 'cursor' | 'revision'>,
  requestFingerprint: string,
): number => {
  const scope = parseCursorScope(request, requestFingerprint);
  return offsetFromCursor(scope.cursor, scope.revision, scope.requestFingerprint);
};

/** Issue the next opaque cursor after storage has fetched pageSize + 1 rows. */
export const sessionQueryNextCursor = (
  request: Pick<SessionQueryRequest, 'cursor' | 'revision'>,
  requestFingerprint: string,
  nextOffset: number,
): string => {
  const scope = parseCursorScope(request, requestFingerprint);
  if (!Number.isSafeInteger(nextOffset) || nextOffset < 0) {
    throw new SessionQueryCursorError('Session query cursor offset must be a non-negative safe integer');
  }
  return `sq1.${cursorScopeHash(scope.revision, scope.requestFingerprint)}.${nextOffset.toString(36)}`;
};

const boundedPage = <T>(
  items: T[],
  pageSize: number,
  offset: number,
): { hasMore: boolean; items: T[]; nextOffset: number } => {
  const pageWithSentinel = items.slice(offset, offset + pageSize + 1);
  const hasMore = pageWithSentinel.length > pageSize;
  return {
    hasMore,
    items: hasMore ? pageWithSentinel.slice(0, pageSize) : pageWithSentinel,
    nextOffset: offset + pageSize,
  };
};

/**
 * Static/fixture projection for parity with the storage query contract. Served
 * adapters must page in SQLite with LIMIT pageSize + 1 rather than use this
 * in-memory helper as a storage implementation.
 */
export const projectSessionPage = (
  rows: SerializedRow[],
  input: SessionQueryRequest,
  timeZone = 'UTC',
): SessionPageResult => {
  const { request, fingerprint: requestFingerprint } = prepareSessionQuery(input);
  const offset = sessionQueryPageOffset(request, requestFingerprint);
  const allRows = rows.map(enrichSessionPresentationRow);
  const visibleRows = allRows.filter((row) => matchesSessionQuery(row, request, timeZone));
  const campaignItems = buildSessionCampaignTableItems(allRows, visibleRows, request.sort);
  const page = boundedPage(campaignItems, request.pageSize, offset);
  const items: SessionPageItem[] = page.items.map((item) => ({
    campaignKey: item.campaign.campaignKey,
    chronology: buildCampaignChronology(item.campaign.allRows),
    kind: 'campaign',
    row: sessionCampaignDisplayRow(item.campaign, request.sort, false),
  }));
  return {
    itemCount: campaignItems.length,
    items,
    nextCursor: page.hasMore ? sessionQueryNextCursor(request, requestFingerprint, page.nextOffset) : null,
    requestFingerprint,
    revision: request.revision,
    sessionCount: visibleRows.length,
  };
};

export const projectSessionCampaignChildren = (
  rows: SerializedRow[],
  input: SessionCampaignChildrenRequest,
  timeZone = 'UTC',
): SessionCampaignChildrenResult => {
  const { request, fingerprint: requestFingerprint } = prepareSessionCampaignChildren(input);
  const offset = sessionQueryPageOffset(request.query, requestFingerprint);
  const allRows = rows.map(enrichSessionPresentationRow);
  const visibleRows = allRows.filter((row) => matchesSessionQuery(row, request.query, timeZone));
  const campaign = buildSessionCampaignViews(allRows, visibleRows).find(
    (candidate) => candidate.campaignKey === request.campaignKey,
  );
  const root = buildSessionCampaignViews(allRows, allRows).find(
    (candidate) => candidate.campaignKey === request.campaignKey,
  )?.root;
  const children = campaign ? buildSortedSessionPresentationRows(campaign.visibleChildren, request.query.sort) : [];
  const visibleIds = new Set(visibleRows.map((row) => row.rowId));
  const visibleSessionCount = campaign?.allChildren.filter((row) => visibleIds.has(row.rowId)).length ?? 0;
  const page = boundedPage(children, request.query.pageSize, offset);
  return {
    campaignKey: request.campaignKey,
    itemCount: children.length,
    items: page.items,
    nextCursor: page.hasMore ? sessionQueryNextCursor(request.query, requestFingerprint, page.nextOffset) : null,
    requestFingerprint,
    revision: request.query.revision,
    root: root ?? null,
    sessionCount: visibleSessionCount,
  };
};

export const projectSessionLookup = (rows: SerializedRow[], input: SessionLookupRequest): SessionLookupResult => {
  const request = parseSessionLookupRequest(input);
  const presentationRows = rows.map(enrichSessionPresentationRow);
  const exact = presentationRows.find((candidate) => candidate.rowId === request.rowId);
  const { source } = request;
  const bySource =
    exact === undefined && source !== undefined
      ? presentationRows.filter((candidate) => sessionRowMatchesLookupSource(candidate, source))
      : [];
  const row = exact ?? (bySource.length === 1 ? (bySource[0] ?? null) : null);
  return {
    found: row !== null,
    requestFingerprint: sessionLookupFingerprint(request),
    revision: request.revision,
    row,
  };
};

export const projectSessionNeighbors = (
  rows: SerializedRow[],
  input: SessionNeighborRequest,
  timeZone = 'UTC',
): SessionNeighborResult => {
  const { request, fingerprint: requestFingerprint } = prepareSessionNeighbor(input);
  const sequence = buildSortedSessionPresentationRows(
    rows.map(enrichSessionPresentationRow).filter((row) => matchesSessionQuery(row, request.query, timeZone)),
    request.query.sort,
  );
  const index = sequence.findIndex((row) => row.rowId === request.rowId);
  return {
    found: index >= 0,
    next: index >= 0 ? (sequence[index + 1] ?? null) : null,
    previous: index >= 0 ? (sequence[index - 1] ?? null) : null,
    requestFingerprint,
    revision: request.query.revision,
  };
};
