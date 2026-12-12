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
import { enrichSessionPresentationRow } from '@ai-usage/report-core/session-query';
import { campaignMapFixtureGeneratedAt, campaignMapFixtureRows } from '../../../foundation/campaign-map-fixture';
import { demoReportPayload } from '../../../foundation/report-data';

/** Apply the same hourly grouping to the isolated demo and the browser fixture. */
export const syntheticActivityRange = (
  selection: ReportActivitySelection,
  revision: string,
  campaigns = false,
): ReportActivityRange => {
  const scope = activitySessionScope(selection, revision);
  const stamp = campaigns ? campaignMapFixtureGeneratedAt : demoReportPayload.generatedAt;
  const hours = new Map<string, ReportActivityHour>();
  for (const row of campaigns ? campaignMapFixtureRows : demoReportPayload.rows) {
    const enriched = enrichSessionPresentationRow(row);
    const { activeTime } = enriched;
    if (activeTime === null || !matchesFocusedReportQuery(enriched, scope, demoReportPayload.timeZone)) {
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
