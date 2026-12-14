import {
  type AnalyticsRowInput,
  accumulateLineMeasurement,
  createLineMeasurementAccumulator,
  groupAnalytics,
  groupApiPriceMeasurements,
  harnessProviderAnalyticsKey,
} from './analytics';
import {
  analyticsInput,
  groupCount,
  harnessKey,
  measuredModelGroups,
  measuredSessionGroups,
} from './focused-report-aggregates';
import { type CampaignMembership, campaignMembership, groupUnmeasuredSessions } from './focused-report-coverage';
import type {
  FocusedBreakdownRequest,
  FocusedBreakdownResult,
  FocusedProjectGroup,
  FocusedReportSupport,
} from './focused-report-model';
import {
  focusedBreakdownFingerprint,
  matchesFocusedReportQuery,
  parseFocusedBreakdownRequest,
} from './focused-report-requests';
import { projectSelectionGroups, selectionBreakdown } from './focused-report-selection';
import { buildTokenFlow } from './observatory';
import { apiPriceMeasurement } from './provenance';
import type { SerializedRow } from './report-data';
import {
  buildSessionCampaignViews,
  enrichSessionPresentationRow,
  fieldValues,
  type SessionPresentationRow,
} from './session-query';
import { usageRowApiPriceMeasurement, usageRowModelContributions } from './usage-row';

const harnessProviderAnalyticsInput = (row: SessionPresentationRow): AnalyticsRowInput => ({
  ...analyticsInput(row),
  provider: row.providerDisplay,
});
const harnessProviderKey = (row: SessionPresentationRow): string =>
  harnessProviderAnalyticsKey(row.harness, row.providerDisplay);
const providerKey = (row: SessionPresentationRow): string => row.providerDisplay;
const projectKey = (row: SessionPresentationRow): string => row.projectKey;

type ProjectGroupDraft = Omit<FocusedProjectGroup, 'priceMeasurement' | 'unmeasuredSessions'>;

const projectGroups = (
  rows: readonly SessionPresentationRow[],
  membership: CampaignMembership,
): FocusedProjectGroup[] => {
  const groups = new Map<string, ProjectGroupDraft>();
  for (const row of rows) {
    const group = groups.get(row.projectKey) ?? {
      ...createLineMeasurementAccumulator(),
      cache: 0,
      cost: 0,
      fresh: 0,
      key: row.projectKey,
      label: row.projectLabel,
      priced: 0,
      sessions: 0,
      tools: 0,
      turns: 0,
    };
    group.sessions++;
    group.fresh += row.freshTokens;
    group.cache += row.tokCr;
    group.turns += row.turns;
    group.tools += row.tools;
    accumulateLineMeasurement(group, row.linesAdded, row.linesDeleted);
    group.cost += usageRowApiPriceMeasurement(row).knownCost;
    if (row.costKnown) {
      group.priced++;
    }
    groups.set(row.projectKey, group);
  }
  const measurements = groupApiPriceMeasurements(rows, projectKey);
  const unmeasured = groupUnmeasuredSessions(rows, (row) => [projectKey(row)], membership);
  return [...groups.values()]
    .map((group) => {
      const measured = measurements.get(group.key);
      if (measured === undefined) {
        throw new Error(`project group ${group.key} has no rows to measure`);
      }
      return {
        ...group,
        priceMeasurement: apiPriceMeasurement({
          costKnown: measured.state !== 'partially measured',
          freshTokens: measured.unpricedFreshTokens,
          knownCost: group.cost,
        }),
        unmeasuredSessions: groupCount(unmeasured, group.key),
      };
    })
    .sort((left, right) => right.cost - left.cost || right.fresh - left.fresh);
};

export const projectFocusedBreakdown = (
  rows: SerializedRow[],
  support: FocusedReportSupport,
  input: FocusedBreakdownRequest,
): FocusedBreakdownResult => {
  const request = parseFocusedBreakdownRequest(input);
  const allRows = rows.map(enrichSessionPresentationRow);
  const visible = allRows.filter((row) => matchesFocusedReportQuery(row, request.query, support.timeZone));
  const partitions = request.partition
    ? projectSelectionGroups(
        visible,
        request.partition,
        request.partitionText,
        fieldValues(request.query.filters.fields.model),
      )
    : undefined;
  if (partitions && !request.includeObservatory) {
    return selectionBreakdown(request, partitions);
  }
  const membership = campaignMembership(buildSessionCampaignViews(allRows, visible));
  const totalCost = visible.reduce((sum, row) => sum + usageRowApiPriceMeasurement(row).knownCost, 0);
  return {
    ...(partitions ? { partitions } : {}),
    ...(request.includeObservatory
      ? {
          tokenFlow: buildTokenFlow(
            visible.flatMap((row) =>
              usageRowModelContributions(row).map((segment) => ({
                projectKey: row.projectKey,
                projectLabel: row.projectLabel,
                model: segment.key,
                input: segment.tokIn,
                cacheRead: segment.tokCr,
                cacheWrite: segment.tokCw,
                output: segment.tokOut,
              })),
            ),
            visible.length,
            visible.filter((row) => row.partial || row.usageUnavailable).length,
          ),
        }
      : {}),
    context: {
      ...(support.projectGroupConfigs === undefined ? {} : { projectGroupConfigs: support.projectGroupConfigs }),
      ...(support.projectGroups === undefined ? {} : { projectGroups: support.projectGroups }),
      ...(support.warnings === undefined ? {} : { warnings: support.warnings }),
    },
    groups: {
      harnesses: measuredSessionGroups(
        groupAnalytics(visible, analyticsInput, harnessKey, totalCost),
        visible,
        harnessKey,
        membership,
      ),
      harnessProviders: measuredSessionGroups(
        groupAnalytics(visible, harnessProviderAnalyticsInput, harnessProviderKey, totalCost),
        visible,
        harnessProviderKey,
        membership,
      ),
      models: measuredModelGroups(visible, membership),
      projects: projectGroups(visible, membership),
      providers: measuredSessionGroups(
        groupAnalytics(visible, analyticsInput, providerKey, totalCost),
        visible,
        providerKey,
        membership,
      ),
    },
    requestFingerprint: focusedBreakdownFingerprint(request),
    revision: request.query.revision,
  };
};
