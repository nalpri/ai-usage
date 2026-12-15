import {
  type AnalyticsGroup,
  type AnalyticsRowInput,
  groupApiPriceMeasurements,
  groupModelAnalytics,
} from './analytics';
import { type CampaignMembership, groupUnmeasuredSessions, unmeasuredSessionsIn } from './focused-report-coverage';
import type { FocusedBreakdownGroup, FocusedReportSummary } from './focused-report-model';
import { type ApiPriceMeasurement, apiPriceMeasurement, combineApiPriceMeasurements } from './provenance';
import type { SessionPresentationRow } from './session-query';
import { usageRowApiPriceMeasurement, usageRowModelContributions } from './usage-row';

const emptySummary = (): FocusedReportSummary => ({
  actualCost: 0,
  cacheRead: 0,
  cacheWrite: 0,
  costQuota: 0,
  fresh: 0,
  meanCost: 0,
  priceMeasurement: apiPriceMeasurement({ costKnown: true, freshTokens: 0, knownCost: 0 }),
  pricedSessions: 0,
  rtkInput: 0,
  rtkOutput: 0,
  rtkSaved: 0,
  rtkSessions: 0,
  sessionCount: 0,
  tokIn: 0,
  tokOut: 0,
  tools: 0,
  totalCost: 0,
  turns: 0,
  unknownActual: 0,
  unmeasuredSessions: 0,
});

export const buildFocusedReportSummary = (
  rows: readonly SessionPresentationRow[],
  membership: CampaignMembership,
  includeCounterCoverage = false,
): FocusedReportSummary => {
  const summary = emptySummary();
  summary.unmeasuredSessions = unmeasuredSessionsIn(rows, membership);
  const priceMeasurements: ApiPriceMeasurement[] = [];
  let fullyPricedCost = 0;
  let unpriced = 0;
  for (const row of rows) {
    summary.sessionCount++;
    const measurement = usageRowApiPriceMeasurement(row);
    priceMeasurements.push(measurement);
    if (!row.usageUnavailable && measurement.state === 'partially measured') {
      unpriced++;
    }
    if (row.costKnown) {
      fullyPricedCost += row.costApprox;
      summary.pricedSessions++;
    }
    summary.actualCost += row.costActual ?? 0;
    summary.costQuota += row.costQuota ?? 0;
    summary.unknownActual += row.costActual === null ? 1 : 0;
    summary.fresh += row.freshTokens;
    summary.cacheRead += row.tokCr;
    summary.cacheWrite += row.tokCw;
    summary.tokIn += row.tokIn;
    summary.tokOut += row.tokOut;
    summary.rtkSaved += row.rtkSavedTokens ?? 0;
    summary.rtkInput += row.rtkInputTokens ?? 0;
    summary.rtkOutput += row.rtkOutputTokens ?? 0;
    summary.rtkSessions += row.rtkSavedTokens ? 1 : 0;
    summary.turns += row.turns;
    summary.tools += row.tools;
  }
  summary.priceMeasurement = combineApiPriceMeasurements(priceMeasurements);
  if (includeCounterCoverage) {
    summary.pricedMeasuredSessions = summary.sessionCount - summary.unmeasuredSessions - unpriced;
  }
  summary.totalCost = summary.priceMeasurement.knownCost;
  summary.meanCost = fullyPricedCost / (summary.pricedSessions || 1);
  return summary;
};

// Known subtotal of every visible session — fully priced or not. Overview
// groups, breakdown groups, project groups and `buildFocusedReportSummary` must
// all sum this; only means use fully priced rows.
export const analyticsInput = (row: SessionPresentationRow): AnalyticsRowInput => ({
  ambiguous: row.ambiguous ?? false,
  cache: row.tokCr,
  costLowerBound: usageRowApiPriceMeasurement(row).knownCost,
  fresh: row.freshTokens,
  harness: row.harness,
  inp: row.tokIn,
  linesAdded: row.linesAdded ?? 0,
  linesDeleted: row.linesDeleted ?? 0,
  pricedCost: row.costKnown ? row.costApprox : null,
  provider: row.provider,
  tools: row.tools,
  turns: row.turns,
  unpricedFreshTokens:
    row.priceMeasurement?.unpricedFreshTokens ?? usageRowApiPriceMeasurement(row).unpricedFreshTokens,
  usageUnavailable: row.usageUnavailable ?? false,
});

/**
 * The price measurement of an analytics group: its known cost and unpriced fresh tokens, partial only when `partial`
 * says one of its rows (or model segments) has tokens on a model without a price.
 */
const analyticsGroupPriceMeasurement = (
  group: Pick<AnalyticsGroup, 'costSum' | 'unpricedFreshTokens'>,
  partial: boolean,
): ApiPriceMeasurement =>
  apiPriceMeasurement({ costKnown: !partial, freshTokens: group.unpricedFreshTokens, knownCost: group.costSum });

export const groupCount = (counts: ReadonlyMap<string, number>, key: string): number => {
  const count = counts.get(key);
  if (count === undefined) {
    throw new Error(`analytics group ${key} has no rows to count`);
  }
  return count;
};

/**
 * Session-level groups measured by their rows (`groupApiPriceMeasurements` over the same rows and keys), with each
 * group's sessions without token counters.
 */
export const measuredSessionGroups = (
  groups: readonly AnalyticsGroup[],
  rows: readonly SessionPresentationRow[],
  keyFn: (row: SessionPresentationRow) => string,
  membership: CampaignMembership,
): FocusedBreakdownGroup[] => {
  const measurements = groupApiPriceMeasurements(rows, keyFn);
  const unmeasured = groupUnmeasuredSessions(rows, (row) => [keyFn(row)], membership);
  return groups.map((group) => {
    const measured = measurements.get(group.key);
    if (measured === undefined) {
      throw new Error(`analytics group ${group.key} has no rows to measure`);
    }
    return {
      ...group,
      priceMeasurement: analyticsGroupPriceMeasurement(group, measured.state === 'partially measured'),
      unmeasuredSessions: groupCount(unmeasured, group.key),
    };
  });
};

/** The model groups a row belongs to: one per model it contributes a segment to, as `groupModelAnalytics` places it. */
const modelKeysOf = (row: SessionPresentationRow): readonly string[] =>
  usageRowModelContributions(row).map(({ key }) => key);

/**
 * Model groups are already on the rule: `groupModelAnalytics` counts a model segment as unpriced only when it has
 * tokens without a price (`segmentCostKnown`), so `unpriced` is the measurement's partiality. A fork is covered
 * by a measured root with a segment on the same model.
 */
export const measuredModelGroups = (
  rows: readonly SessionPresentationRow[],
  membership: CampaignMembership,
): FocusedBreakdownGroup[] => {
  const unmeasured = groupUnmeasuredSessions(rows, modelKeysOf, membership);
  return groupModelAnalytics(rows).map((group) => ({
    ...group,
    priceMeasurement: analyticsGroupPriceMeasurement(group, group.unpriced > 0),
    unmeasuredSessions: groupCount(unmeasured, group.key),
  }));
};
export const harnessKey = (row: SessionPresentationRow): string => row.harness;
