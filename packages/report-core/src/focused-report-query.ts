import * as Result from 'effect/Result';
import { parseReportDatasets, withoutRetiredCursorFacet } from './datasets';
import { refuseFocusedBreakdownResult } from './focused-report-breakdown-diagnostics';
import { decodeFocusedBreakdownResult } from './focused-report-breakdown-schema';
import type {
  FocusedBreakdownRequest,
  FocusedBreakdownResult,
  FocusedOverviewRequest,
  FocusedOverviewResult,
  FocusedReportQueryKind,
  FocusedReportQueryResult,
  FocusedReportSupport,
  FocusedRevisionRequest,
  FocusedSupportResult,
  SelectionGroup,
} from './focused-report-model';
import { refuseFocusedOverviewResult } from './focused-report-overview-diagnostics';
import { decodeFocusedOverviewResult, type FocusedOverviewResultSchema } from './focused-report-overview-schema';
import {
  focusedRevisionFingerprint,
  parseFocusedRevisionRequest,
  prepareBreakdownRequest,
  prepareOverviewRequest,
} from './focused-report-requests';
import { refuseFocusedReportSupport, refuseFocusedSupportResult } from './focused-report-support-diagnostics';
import { decodeFocusedReportSupport, decodeFocusedSupportResult } from './focused-report-support-schema';
import { answersRequest, hasAdvancedAnalysis, matchesTimeline } from './focused-report-validation';
import { freezePreparedSearch } from './prepared-search';
import type { BoundaryIssue } from './schema-boundary';
import type { SessionPresentationRow } from './session-query';

export { buildFocusedReportSummary } from './focused-report-aggregates';
export { projectFocusedBreakdown } from './focused-report-breakdown';
export {
  type UnmeasuredSessionFacts,
  unmeasuredSessionCount,
  unmeasuredSessionCounter,
} from './focused-report-coverage';
export {
  type FocusedBootstrapSupport,
  type FocusedBreakdownGroup,
  type FocusedBreakdownRequest,
  type FocusedBreakdownResult,
  type FocusedCalendarHeatmap,
  type FocusedDateDomain,
  type FocusedDayAggregate,
  type FocusedExecutiveGroup,
  type FocusedExecutiveOverview,
  type FocusedFilterOption,
  type FocusedHeatDay,
  type FocusedMachineFreshness,
  type FocusedMachineFreshnessEntry,
  type FocusedOverviewRecords,
  type FocusedOverviewRequest,
  type FocusedOverviewResult,
  type FocusedOverviewSessionItem,
  type FocusedOverviewView,
  type FocusedProjectGroup,
  type FocusedPunchcard,
  type FocusedPunchcardAggregate,
  type FocusedReportQueryKind,
  type FocusedReportQueryResult,
  type FocusedReportQueryScope,
  type FocusedReportSummary,
  type FocusedReportSupport,
  type FocusedRevisionRequest,
  type FocusedSessionShape,
  type FocusedSupportProjectionOptions,
  type FocusedSupportResult,
  type FocusedSupportSourceOmissions,
  type FocusedTimelineAggregate,
  type FocusedTimelineBucket,
  type FocusedTimelineBucketEntry,
  type FocusedTimelineData,
  type FocusedTimelineDimension,
  type FocusedTimelineGap,
  type FocusedTimelineGapCause,
  type FocusedTimelineGranularity,
  type FocusedTimelineMemberSummary,
  type FocusedTimelineRangeTotals,
  type FocusedTimelineSeries,
  focusedTimelineDimensionDefinitions,
  focusedTimelineDimensionLabel,
  focusedTimelineDimensions,
  isFocusedTimelineDimension,
  MAX_SELECTION_GROUPS,
  type SelectionGroup,
} from './focused-report-model';
export {
  buildFocusedExecutiveGroups,
  buildFocusedHeatmapFromAggregates,
  buildFocusedPunchcardFromAggregates,
  buildFocusedRecordsFromAggregates,
  projectFocusedOverview,
  projectFocusedOverviewFromPresentationRows,
} from './focused-report-overview';
export {
  FocusedBreakdownRequestSchema,
  FocusedBreakdownTransportSchema,
  FocusedOverviewRequestSchema,
  FocusedOverviewTransportSchema,
  FocusedRevisionRequestSchema,
  focusedBreakdownFingerprint,
  focusedOverviewFingerprint,
  focusedRevisionFingerprint,
  matchesFocusedReportQuery,
  parseFocusedBreakdownRequest,
  parseFocusedOverviewRequest,
  parseFocusedReportQueryScope,
  parseFocusedRevisionRequest,
} from './focused-report-requests';
export { projectSelectionGroups } from './focused-report-selection';
export { projectFocusedSupport } from './focused-report-support';
export { FocusedReportSupportSchema } from './focused-report-support-schema';
export {
  buildFocusedDateDomain,
  buildFocusedTimeline,
  buildFocusedTimelineFromAggregates,
  type FocusedTimelineIdentity,
  focusedTimelineIdentityForRow,
} from './focused-report-timeline';

export const parseFocusedReportSupport = (value: unknown): FocusedReportSupport => {
  const decoded = decodeFocusedReportSupport(value);
  if (Result.isFailure(decoded)) {
    return refuseFocusedReportSupport(value, decoded.failure);
  }
  const support = value as Record<string, unknown>;
  return {
    ...support,
    ...(support.datasets === undefined ? {} : { datasets: parseReportDatasets(support.datasets) }),
    ...(support.facets === undefined
      ? {}
      : { facets: withoutRetiredCursorFacet(support.facets as Record<string, unknown>) }),
  } as unknown as FocusedReportSupport;
};

// Decode the shape and check the request before running the ordered diagnostics on a refused answer.
/** The issue of an answer the schema accepts but that answers another request (never a message on its own). */
const UNANSWERED_REQUEST: readonly BoundaryIssue[] = [{ message: 'does not answer its request', path: '' }];

export const selectionBreakdown = (
  request: FocusedBreakdownRequest,
  partitions: readonly SelectionGroup[],
): FocusedBreakdownResult => prepareBreakdownRequest(request).selectionResult(partitions);

// Only nonempty buckets carry a count. An absent count never means zero for a client that requested coverage.
// The calendar prices each day whatever was asked; the busiest day and the hours do so along with their count.
const answersCounterCoverage = (result: typeof FocusedOverviewResultSchema.Type, requested: boolean): boolean => {
  const { summary, view } = result;
  const matches = (bucket: { readonly sessions: number; readonly unmeasuredSessions?: number } | null) =>
    bucket === null || Object.hasOwn(bucket, 'unmeasuredSessions') === (requested && bucket.sessions > 0);
  const matchesPriced = (bucket: Parameters<typeof matches>[0]) =>
    matches(bucket) &&
    (bucket === null || Object.hasOwn(bucket, 'priceMeasurement') === Object.hasOwn(bucket, 'unmeasuredSessions'));
  return (
    Object.hasOwn(summary, 'pricedMeasuredSessions') === requested &&
    !Object.hasOwn(view.previousSummary ?? {}, 'pricedMeasuredSessions') &&
    matchesPriced(view.records?.busiest ?? null) &&
    (view.heatmap?.weeks.every(({ days }) => days.every(matches)) ?? true) &&
    (view.punchcard?.cells.every((day) => day.every(matchesPriced)) ?? true)
  );
};

export const prepareFocusedOverview = (value: unknown) => {
  const prepared = prepareOverviewRequest(value);
  return freezePreparedSearch({
    ...prepared,
    validateResult: (data: unknown) => parseFocusedOverviewResult(data, prepared.request, prepared.fingerprint),
  });
};

const parseFocusedOverviewResult = (
  value: unknown,
  request: FocusedOverviewRequest,
  requestFingerprint: string,
): FocusedOverviewResult => {
  const decoded = decodeFocusedOverviewResult(value);
  if (Result.isFailure(decoded)) {
    return refuseFocusedOverviewResult(value, request, requestFingerprint, decoded.failure);
  }
  const { timeline, view } = decoded.success;
  if (
    !(
      answersRequest(decoded.success, request.query.revision, requestFingerprint) &&
      answersCounterCoverage(decoded.success, request.includeCounterCoverage === true)
    ) ||
    (timeline !== null && !matchesTimeline(timeline, request.timeline)) ||
    (!request.includeAdvanced && hasAdvancedAnalysis(view))
  ) {
    return refuseFocusedOverviewResult(value, request, requestFingerprint, UNANSWERED_REQUEST);
  }
  return value as FocusedOverviewResult;
};

export const prepareFocusedBreakdown = (value: unknown) => {
  const prepared = prepareBreakdownRequest(value);
  return freezePreparedSearch({
    ...prepared,
    validateResult: (data: unknown) => parseFocusedBreakdownResult(data, prepared.request, prepared.fingerprint),
  });
};

const parseFocusedBreakdownResult = (
  value: unknown,
  request: FocusedBreakdownRequest,
  requestFingerprint: string,
): FocusedBreakdownResult => {
  const decoded = decodeFocusedBreakdownResult(value);
  if (Result.isFailure(decoded)) {
    return refuseFocusedBreakdownResult(value, request, requestFingerprint, decoded.failure);
  }
  if (
    !answersRequest(decoded.success, request.query.revision, requestFingerprint) ||
    Object.hasOwn(decoded.success, 'partitions') !== Boolean(request.partition) ||
    Object.hasOwn(decoded.success, 'tokenFlow') !== (request.includeObservatory === true)
  ) {
    return refuseFocusedBreakdownResult(value, request, requestFingerprint, UNANSWERED_REQUEST);
  }
  const record = value as Record<string, unknown>;
  const { cursorCommitAttribution: _retired, ...context } = record.context as Record<string, unknown>;
  return { ...record, context } as unknown as FocusedBreakdownResult;
};

const parseFocusedSupportResult = (value: unknown, input: FocusedRevisionRequest): FocusedSupportResult => {
  const request = parseFocusedRevisionRequest(input);
  const requestFingerprint = focusedRevisionFingerprint('support', request);
  const decoded = decodeFocusedSupportResult(value);
  if (Result.isFailure(decoded)) {
    return refuseFocusedSupportResult(value, request, decoded.failure);
  }
  if (!answersRequest(decoded.success, request.revision, requestFingerprint)) {
    return refuseFocusedSupportResult(value, request, UNANSWERED_REQUEST);
  }
  const record = value as Record<string, unknown> & { providerRows: SessionPresentationRow[] };
  return { ...record, providerRows: record.providerRows.map((row) => row) } as unknown as FocusedSupportResult;
};

export function parseFocusedReportQueryResult(
  kind: 'overview',
  value: unknown,
  request: FocusedOverviewRequest,
): FocusedOverviewResult;
export function parseFocusedReportQueryResult(
  kind: 'breakdown',
  value: unknown,
  request: FocusedBreakdownRequest,
): FocusedBreakdownResult;
export function parseFocusedReportQueryResult(
  kind: 'support',
  value: unknown,
  request: FocusedRevisionRequest,
): FocusedSupportResult;
export function parseFocusedReportQueryResult(
  kind: FocusedReportQueryKind,
  value: unknown,
  request: FocusedBreakdownRequest | FocusedOverviewRequest | FocusedRevisionRequest,
): FocusedReportQueryResult;
export function parseFocusedReportQueryResult(
  kind: FocusedReportQueryKind,
  value: unknown,
  request: FocusedBreakdownRequest | FocusedOverviewRequest | FocusedRevisionRequest,
): FocusedReportQueryResult {
  if (kind === 'overview') {
    return prepareFocusedOverview(request).validateResult(value);
  }
  if (kind === 'breakdown') {
    return prepareFocusedBreakdown(request).validateResult(value);
  }
  return parseFocusedSupportResult(value, request as FocusedRevisionRequest);
}
