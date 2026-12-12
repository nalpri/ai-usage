import { matchesFocusedReportQuery } from '@ai-usage/report-core/focused-report-query';
import {
  buildReportActivityRange,
  localDayKeyForTime,
  type ReportActivityHour,
  type ReportActivityRange,
  type ReportActivitySelection,
  reportActivityPeriodDays,
} from '@ai-usage/report-core/report-activity-range';
import { enrichSessionPresentationRow } from '@ai-usage/report-core/session-query';
import { demoReportPayload } from '../../../foundation/report-data';
import { FOCUSED_REPORT_E2E_REVISION } from './focused-report-e2e-fixture';

/**
 * The e2e activity range: the e2e report payload's sessions that pass the selection's filters, counted
 * per local day and hour of their active time over the selection's period at the payload's
 * `generatedAt`. Deterministic for a given process time zone (the e2e dev server runs with `TZ=UTC`);
 * a new object on every call.
 */
export const createE2EReportActivityRangeFixture = (selection: ReportActivitySelection): ReportActivityRange => {
  const scope = {
    filters: {
      fields: {},
      harness: [...selection.harness],
      machine: [...selection.machine],
      origin: [...selection.origin],
      query: '',
    },
    range: { from: null, to: null },
    revision: FOCUSED_REPORT_E2E_REVISION,
  };
  const hours = new Map<string, ReportActivityHour>();
  for (const row of demoReportPayload.rows) {
    const enriched = enrichSessionPresentationRow(row);
    const { activeTime } = enriched;
    if (activeTime === null || !matchesFocusedReportQuery(enriched, scope)) {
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
  const generatedAt = Date.parse(demoReportPayload.generatedAt);
  return buildReportActivityRange({
    generatedAt: demoReportPayload.generatedAt,
    hours: [...hours.values()],
    period: reportActivityPeriodDays(selection.range, generatedAt, localDayKeyForTime),
    revision: FOCUSED_REPORT_E2E_REVISION,
  });
};
