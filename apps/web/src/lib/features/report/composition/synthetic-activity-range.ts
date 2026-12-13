import { matchesFocusedReportQuery } from '@ai-usage/report-core/focused-report-query';
import {
  activitySessionScope,
  buildReportActivityRange,
  localDayKeyForTime,
  type ReportActivityHour,
  type ReportActivityRange,
  type ReportActivitySelection,
  reportActivityPeriodDays,
} from '@ai-usage/report-core/report-activity-range';
import type { SerializedRow, UsageReportPayload } from '@ai-usage/report-core/report-data';
import { enrichSessionPresentationRow } from '@ai-usage/report-core/session-query';
import { campaignMapFixtureGeneratedAt, campaignMapFixtureRows } from '../../../foundation/campaign-map-fixture';
import { demoReportPayload } from '../../../foundation/report-data';

/** Apply the same hourly grouping to each synthetic selection, including e2e row variants. */
export const projectSyntheticActivityRange = (
  rows: readonly SerializedRow[],
  { generatedAt: stamp, timeZone }: Pick<UsageReportPayload, 'generatedAt' | 'timeZone'>,
  selection: ReportActivitySelection,
  revision: string,
): ReportActivityRange => {
  const scope = activitySessionScope(selection, revision);
  const hours = new Map<string, ReportActivityHour>();
  for (const row of rows) {
    const enriched = enrichSessionPresentationRow(row);
    const { activeTime } = enriched;
    if (activeTime === null || !matchesFocusedReportQuery(enriched, scope, timeZone)) {
      continue;
    }
    const day = localDayKeyForTime(activeTime);
    const hour = new Date(activeTime).getHours();
    const counted = hours.get(`${day}|${hour}`);
    hours.set(`${day}|${hour}`, {
      day,
      hour,
      latest: Math.max(counted?.latest ?? activeTime, activeTime),
      sessions: (counted?.sessions ?? 0) + 1,
    });
  }
  const generatedAt = Date.parse(stamp);
  return buildReportActivityRange({
    generatedAt: stamp,
    hours: [...hours.values()],
    period: reportActivityPeriodDays(selection.range, generatedAt, localDayKeyForTime),
    revision,
  });
};

export const syntheticActivityRange = (
  selection: ReportActivitySelection,
  revision: string,
  campaigns = false,
): ReportActivityRange => {
  if (campaigns) {
    return projectSyntheticActivityRange(
      campaignMapFixtureRows,
      { generatedAt: campaignMapFixtureGeneratedAt, timeZone: demoReportPayload.timeZone },
      selection,
      revision,
    );
  }
  return projectSyntheticActivityRange(demoReportPayload.rows, demoReportPayload, selection, revision);
};
