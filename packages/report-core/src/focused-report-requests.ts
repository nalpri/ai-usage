import * as Result from 'effect/Result';
import * as Schema from 'effect/Schema';
import * as SchemaTransformation from 'effect/SchemaTransformation';
import { fnv1a64 } from './fnv1a64';
import {
  type FocusedBreakdownRequest,
  type FocusedOverviewRequest,
  type FocusedReportQueryKind,
  type FocusedReportQueryScope,
  type FocusedRevisionRequest,
  type FocusedTimelineGranularity,
  focusedTimelineDimensions,
  focusedTimelineGranularities,
  isFocusedTimelineDimension,
  timelineGranularities,
} from './focused-report-model';
import { assertAllowedKeys, assertExactKeys, requireRecord } from './focused-report-validation';
import { type BoundaryIssue, boundaryFailureMessage, decodeOwned } from './schema-boundary';
import { isServedRevision, parseServedRevision } from './served-revision';
import {
  canonicalSessionQueryFilters,
  matchesSessionQuery,
  NormalizedSessionQueryFiltersSchema,
  parseSessionQueryRequest,
  type SessionPresentationRow,
  SessionQueryFiltersSchema,
  SessionQueryRangeSchema,
} from './session-query';

const parseRevision = (value: unknown): string => parseServedRevision(value, 'revision');

// ---------------------------------------------------------------------------------------------------
// Request schemas. They decide whether a request is valid; the parsers then build the request from the
// value they were given. A refused request keeps its message: the checks run in the order they always
// have, after the schema refused it (the fallback, never reached while the two agree, names the first
// schema issue).
// ---------------------------------------------------------------------------------------------------

const ServedRevisionSchema = Schema.declare((value: unknown): value is string => isServedRevision(value), {
  expected: 'a canonical opaque identifier',
});

/** The scope every focused read shares: the Session filters and range at one served revision. */
const FocusedReportQueryScopeInputSchema = Schema.Struct({
  filters: SessionQueryFiltersSchema,
  range: SessionQueryRangeSchema,
  revision: ServedRevisionSchema,
});

type FocusedReportQueryScopeInput = (typeof FocusedReportQueryScopeInputSchema)['Type'];

const decodeFocusedReportQueryScope = decodeOwned(FocusedReportQueryScopeInputSchema);

/** The scope a valid input reads as, normalized as a Session query normalizes its filters. */
const buildFocusedReportQueryScope = (scope: FocusedReportQueryScopeInput): FocusedReportQueryScope => {
  const parsed = parseSessionQueryRequest({
    cursor: null,
    filters: scope.filters,
    pageSize: 1,
    range: scope.range,
    revision: scope.revision,
    sort: [{ desc: true, id: 'date' }],
  });
  return { filters: parsed.filters, range: parsed.range, revision: parsed.revision };
};

/** A scope once normalized: its query carries no bound, as a normalized Session query's does not. */
const NormalizedFocusedReportQueryScopeSchema = Schema.Struct({
  ...FocusedReportQueryScopeInputSchema.fields,
  filters: NormalizedSessionQueryFiltersSchema,
});

const decodeNormalizedFocusedReportQueryScope = decodeOwned(NormalizedFocusedReportQueryScopeSchema);

/** The scope as `parseFocusedReportQueryScope` returns it: decided by the same schema, normalized by the same build. */
const FocusedReportQueryScopeSchema = FocusedReportQueryScopeInputSchema.pipe(
  Schema.decodeTo(
    // A normalized scope has the shape of a scope, its query unbounded.
    Schema.declare(
      (value: unknown): value is FocusedReportQueryScope =>
        Result.isSuccess(decodeNormalizedFocusedReportQueryScope(value)),
      { expected: 'a normalized focused report scope' },
    ),
    SchemaTransformation.transform<FocusedReportQueryScope, FocusedReportQueryScopeInput>({
      decode: (scope) => buildFocusedReportQueryScope(scope),
      encode: (scope) => scope,
    }),
  ),
);

const refuseFocusedReportQueryScope = (value: unknown, issues: readonly BoundaryIssue[]): never => {
  const record = requireRecord(value, 'focused report query');
  assertExactKeys(record, ['filters', 'range', 'revision'], 'focused report query');
  parseSessionQueryRequest({
    cursor: null,
    filters: record.filters,
    pageSize: 1,
    range: record.range,
    revision: record.revision,
    sort: [{ desc: true, id: 'date' }],
  });
  throw new Error(boundaryFailureMessage('focused report query', issues));
};

export const parseFocusedReportQueryScope = (value: unknown): FocusedReportQueryScope => {
  const decoded = decodeFocusedReportQueryScope(value);
  if (Result.isFailure(decoded)) {
    return refuseFocusedReportQueryScope(value, decoded.failure);
  }
  return buildFocusedReportQueryScope(value as FocusedReportQueryScopeInput);
};

/** An overview request, its scope normalized as the parser normalizes it. Exported for the web contract. */
export const FocusedOverviewRequestSchema = Schema.Struct({
  includeAdvanced: Schema.Boolean,
  includeCounterCoverage: Schema.optionalKey(Schema.Literal(true)),
  query: FocusedReportQueryScopeSchema,
  timeline: Schema.Struct({
    dimension: Schema.Literals(focusedTimelineDimensions),
    granularity: Schema.Literals(focusedTimelineGranularities),
  }),
});

const decodeFocusedOverviewRequest = decodeOwned(FocusedOverviewRequestSchema);

const refuseFocusedOverviewRequest = (value: unknown, issues: readonly BoundaryIssue[]): never => {
  const record = requireRecord(value, 'overview request');
  assertAllowedKeys(record, ['includeAdvanced', 'query', 'timeline'], ['includeCounterCoverage'], 'overview request');
  if (typeof record.includeAdvanced !== 'boolean') {
    throw new Error('overview request includeAdvanced must be a boolean');
  }
  const timeline = requireRecord(record.timeline, 'timeline');
  assertExactKeys(timeline, ['dimension', 'granularity'], 'timeline');
  if (
    !(
      isFocusedTimelineDimension(timeline.dimension) &&
      timelineGranularities.has(timeline.granularity as FocusedTimelineGranularity)
    )
  ) {
    throw new Error('timeline contains an unsupported dimension or granularity');
  }
  parseFocusedReportQueryScope(record.query);
  throw new Error(boundaryFailureMessage('overview request', issues));
};

export const parseFocusedOverviewRequest = (value: unknown): FocusedOverviewRequest => {
  const decoded = decodeFocusedOverviewRequest(value);
  if (Result.isFailure(decoded)) {
    return refuseFocusedOverviewRequest(value, decoded.failure);
  }
  const request = value as Omit<FocusedOverviewRequest, 'query'> & { readonly query: FocusedReportQueryScopeInput };
  return {
    includeAdvanced: request.includeAdvanced,
    ...(request.includeCounterCoverage ? { includeCounterCoverage: true } : {}),
    query: buildFocusedReportQueryScope(request.query),
    timeline: { dimension: request.timeline.dimension, granularity: request.timeline.granularity },
  };
};

const FocusedBreakdownRequestInputSchema = Schema.Struct({
  partitionText: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(512))),
  partition: Schema.optionalKey(
    Schema.Array(Schema.Literals(focusedTimelineDimensions)).check(
      Schema.isMaxLength(2),
      Schema.makeFilter((values) => new Set(values).size === values.length, {
        expected: 'distinct grouping dimensions',
      }),
    ),
  ),
  includeObservatory: Schema.optional(Schema.Literal(true)),
  query: FocusedReportQueryScopeInputSchema,
});

type FocusedBreakdownRequestInput = (typeof FocusedBreakdownRequestInputSchema)['Type'];

const decodeFocusedBreakdownRequest = decodeOwned(FocusedBreakdownRequestInputSchema);

const decodeNormalizedFocusedBreakdownRequest = decodeOwned(
  Schema.Struct({ ...FocusedBreakdownRequestInputSchema.fields, query: NormalizedFocusedReportQueryScopeSchema }),
);

const buildFocusedBreakdownRequest = (request: FocusedBreakdownRequestInput): FocusedBreakdownRequest => ({
  query: buildFocusedReportQueryScope(request.query),
  ...(request.partition ? { partition: request.partition } : {}),
  ...(request.partitionText ? { partitionText: request.partitionText } : {}),
  ...(request.includeObservatory === true ? { includeObservatory: true } : {}),
});

/** A breakdown request as `parseFocusedBreakdownRequest` returns it. Exported for the web contract. */
export const FocusedBreakdownRequestSchema = FocusedBreakdownRequestInputSchema.pipe(
  Schema.decodeTo(
    // A normalized request has the shape of a request, its query unbounded.
    Schema.declare(
      (value: unknown): value is FocusedBreakdownRequest =>
        Result.isSuccess(decodeNormalizedFocusedBreakdownRequest(value)),
      { expected: 'a normalized breakdown request' },
    ),
    SchemaTransformation.transform<FocusedBreakdownRequest, FocusedBreakdownRequestInput>({
      decode: (request) => buildFocusedBreakdownRequest(request),
      encode: (request) => request,
    }),
  ),
);

const refuseFocusedBreakdownRequest = (value: unknown, issues: readonly BoundaryIssue[]): never => {
  const record = requireRecord(value, 'breakdown request');
  assertAllowedKeys(record, ['query'], ['includeObservatory', 'partition', 'partitionText'], 'breakdown request');
  if (record.includeObservatory !== undefined && record.includeObservatory !== true) {
    throw new Error('Invalid observatory request');
  }
  parseFocusedReportQueryScope(record.query);
  throw new Error(boundaryFailureMessage('breakdown request', issues));
};

export const parseFocusedBreakdownRequest = (value: unknown): FocusedBreakdownRequest => {
  const decoded = decodeFocusedBreakdownRequest(value);
  if (Result.isFailure(decoded)) {
    return refuseFocusedBreakdownRequest(value, decoded.failure);
  }
  return buildFocusedBreakdownRequest(value as FocusedBreakdownRequestInput);
};

/** A request for the support of one served revision. Exported for the web contract. */
export const FocusedRevisionRequestSchema = Schema.Struct({ revision: ServedRevisionSchema });

const decodeFocusedRevisionRequest = decodeOwned(FocusedRevisionRequestSchema);

export const parseFocusedRevisionRequest = (value: unknown): FocusedRevisionRequest => {
  const decoded = decodeFocusedRevisionRequest(value);
  if (Result.isFailure(decoded)) {
    const record = requireRecord(value, 'focused revision request');
    assertExactKeys(record, ['revision'], 'focused revision request');
    parseRevision(record.revision);
    throw new Error(boundaryFailureMessage('focused revision request', decoded.failure));
  }
  return { revision: (value as FocusedRevisionRequest).revision };
};

const fingerprint = (kind: FocusedReportQueryKind, scope: unknown): string =>
  `focused-${kind}-v1:${fnv1a64(JSON.stringify(scope))}`;

// Each fingerprint hashes the parsed request rebuilt with its keys in one fixed order, so the text never
// depends on the order in which a parsed (or decoded) object holds its keys.
const canonicalFocusedScope = (scope: FocusedReportQueryScope) => ({
  filters: canonicalSessionQueryFilters(scope.filters),
  range: { from: scope.range.from, to: scope.range.to },
  revision: scope.revision,
});

export const focusedOverviewFingerprint = (input: FocusedOverviewRequest): string => {
  const request = parseFocusedOverviewRequest(input);
  return fingerprint('overview', {
    includeAdvanced: request.includeAdvanced,
    ...(request.includeCounterCoverage ? { includeCounterCoverage: true } : {}),
    query: canonicalFocusedScope(request.query),
    timeline: { dimension: request.timeline.dimension, granularity: request.timeline.granularity },
  });
};

export const focusedBreakdownFingerprint = (input: FocusedBreakdownRequest): string => {
  const request = parseFocusedBreakdownRequest(input);
  return fingerprint('breakdown', {
    query: canonicalFocusedScope(request.query),
    ...(request.partition ? { partition: request.partition } : {}),
    ...(request.partitionText ? { partitionText: request.partitionText } : {}),
    ...(request.includeObservatory === true ? { includeObservatory: true } : {}),
  });
};

export const focusedRevisionFingerprint = (kind: 'support', input: FocusedRevisionRequest): string =>
  fingerprint(kind, { revision: parseFocusedRevisionRequest(input).revision });

export const matchesFocusedReportQuery = (
  row: SessionPresentationRow,
  query: FocusedReportQueryScope,
  timeZone = 'UTC',
): boolean => matchesSessionQuery(row, query, timeZone);
