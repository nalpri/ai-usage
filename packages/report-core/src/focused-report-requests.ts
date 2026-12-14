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
  type SelectionGroup,
  timelineGranularities,
} from './focused-report-model';
import { buildSelectionBreakdown } from './focused-report-selection';
import { assertAllowedKeys, assertExactKeys, requireRecord } from './focused-report-validation';
import { type BoundaryIssue, boundaryFailureMessage, decodeOwned, normalizedBy } from './schema-boundary';
import { isServedRevision, parseServedRevision } from './served-revision';
import {
  canonicalSessionQueryFilters,
  matchesSessionQuery,
  NormalizedSessionQueryFiltersSchema,
  parseSessionQueryRequest,
  SessionFilterSnapshotSchema,
  type SessionPresentationRow,
  SessionQueryRangeSchema,
} from './session-query';

const parseRevision = (value: unknown): string => parseServedRevision(value, 'revision');

// ---------------------------------------------------------------------------------------------------
// Request schemas. Build only from decoded fields. For refusals, the checks run in the order they always
// have, after the schema refused it (the fallback, never reached while the two agree, names the first
// schema issue).
// ---------------------------------------------------------------------------------------------------

const ServedRevisionSchema = Schema.declare((value: unknown): value is string => isServedRevision(value), {
  expected: 'a canonical opaque identifier',
});

/** The scope every focused read shares: the Session filters and range at one served revision. */
const FocusedReportQueryScopeInputSchema = Schema.Struct({
  filters: SessionFilterSnapshotSchema,
  range: SessionQueryRangeSchema,
  revision: ServedRevisionSchema,
});

type FocusedReportQueryScopeInput = (typeof FocusedReportQueryScopeInputSchema)['Type'];

const decodeFocusedReportQueryScope = decodeOwned(FocusedReportQueryScopeInputSchema);

const buildFocusedReportQueryScope = (scope: FocusedReportQueryScopeInput): FocusedReportQueryScope => ({
  filters: scope.filters.canonical,
  range: { ...scope.range },
  revision: scope.revision,
});

const transportFor = <Request extends { query: FocusedReportQueryScope }>(
  request: Request,
  input: FocusedReportQueryScopeInput,
): Request => ({
  ...request,
  query: { ...request.query, filters: input.filters.transport },
});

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
      encode: (scope) => ({ ...scope, filters: { canonical: scope.filters, transport: scope.filters } }),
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
  return buildFocusedReportQueryScope(decoded.success);
};

/** An overview request, its scope normalized as the parser normalizes it. */
export const FocusedOverviewRequestSchema = Schema.Struct({
  includeAdvanced: Schema.Boolean,
  includeCounterCoverage: Schema.optionalKey(Schema.Literal(true)),
  query: FocusedReportQueryScopeSchema,
  timeline: Schema.Struct({
    dimension: Schema.Literals(focusedTimelineDimensions),
    granularity: Schema.Literals(focusedTimelineGranularities),
  }),
});

const FocusedOverviewInputSchema = Schema.Struct({
  ...FocusedOverviewRequestSchema.fields,
  query: FocusedReportQueryScopeInputSchema,
});
type FocusedOverviewInput = typeof FocusedOverviewInputSchema.Type;
const decodeFocusedOverviewRequest = decodeOwned(FocusedOverviewInputSchema);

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

const readFocusedOverview = (value: unknown): FocusedOverviewInput => {
  const decoded = decodeFocusedOverviewRequest(value);
  if (Result.isFailure(decoded)) {
    return refuseFocusedOverviewRequest(value, decoded.failure);
  }
  return decoded.success;
};

const buildFocusedOverviewRequest = (request: FocusedOverviewInput): FocusedOverviewRequest => ({
  includeAdvanced: request.includeAdvanced,
  ...(request.includeCounterCoverage ? { includeCounterCoverage: true } : {}),
  query: buildFocusedReportQueryScope(request.query),
  timeline: { ...request.timeline },
});

export const parseFocusedOverviewRequest = (value: unknown): FocusedOverviewRequest =>
  buildFocusedOverviewRequest(readFocusedOverview(value));

export const FocusedOverviewTransportSchema = normalizedBy(
  FocusedOverviewInputSchema,
  (input) => transportFor(buildFocusedOverviewRequest(input), input.query),
  'a bounded overview request',
);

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
  ...(request.partition ? { partition: [...request.partition] } : {}),
  ...(request.partitionText ? { partitionText: request.partitionText } : {}),
  ...(request.includeObservatory === true ? { includeObservatory: true } : {}),
});

/** A breakdown request as `parseFocusedBreakdownRequest` returns it. */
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
      encode: (request) => ({
        ...request,
        query: { ...request.query, filters: { canonical: request.query.filters, transport: request.query.filters } },
      }),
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

const readFocusedBreakdown = (value: unknown): FocusedBreakdownRequestInput => {
  const decoded = decodeFocusedBreakdownRequest(value);
  if (Result.isFailure(decoded)) {
    return refuseFocusedBreakdownRequest(value, decoded.failure);
  }
  return decoded.success;
};
export const parseFocusedBreakdownRequest = (value: unknown): FocusedBreakdownRequest =>
  buildFocusedBreakdownRequest(readFocusedBreakdown(value));

export const FocusedBreakdownTransportSchema = normalizedBy(
  FocusedBreakdownRequestInputSchema,
  (input) => transportFor(buildFocusedBreakdownRequest(input), input.query),
  'a bounded breakdown request',
);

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

export const prepareOverviewRequest = (value: unknown) => {
  const input = readFocusedOverview(value);
  const request = buildFocusedOverviewRequest(input);
  const identity = fingerprint('overview', {
    includeAdvanced: request.includeAdvanced,
    ...(request.includeCounterCoverage ? { includeCounterCoverage: true } : {}),
    query: canonicalFocusedScope(request.query),
    timeline: { dimension: request.timeline.dimension, granularity: request.timeline.granularity },
  });
  return { request, transport: transportFor(request, input.query), fingerprint: identity };
};
export const focusedOverviewFingerprint = (input: FocusedOverviewRequest): string =>
  prepareOverviewRequest(input).fingerprint;

export const prepareBreakdownRequest = (value: unknown) => {
  const input = readFocusedBreakdown(value);
  const request = buildFocusedBreakdownRequest(input);
  const identity = fingerprint('breakdown', {
    query: canonicalFocusedScope(request.query),
    ...(request.partition ? { partition: request.partition } : {}),
    ...(request.partitionText ? { partitionText: request.partitionText } : {}),
    ...(request.includeObservatory === true ? { includeObservatory: true } : {}),
  });
  return {
    request,
    transport: transportFor(request, input.query),
    fingerprint: identity,
    selectionResult: (groups: readonly SelectionGroup[]) =>
      buildSelectionBreakdown(request.query.revision, identity, groups),
  };
};
export const focusedBreakdownFingerprint = (input: FocusedBreakdownRequest): string =>
  prepareBreakdownRequest(input).fingerprint;

export const focusedRevisionFingerprint = (kind: 'support', input: FocusedRevisionRequest): string =>
  fingerprint(kind, { revision: parseFocusedRevisionRequest(input).revision });

export const matchesFocusedReportQuery = (
  row: SessionPresentationRow,
  query: FocusedReportQueryScope,
  timeZone = 'UTC',
): boolean => matchesSessionQuery(row, query, timeZone);
