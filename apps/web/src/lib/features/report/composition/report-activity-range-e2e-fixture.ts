import {
  buildReportActivityRange,
  localDayKeyForTime,
  type ReportActivityRange,
} from '@ai-usage/report-core/report-activity-range';
import { enrichSessionPresentationRow } from '@ai-usage/report-core/session-query';
import { demoReportPayload } from '../../../foundation/report-data';
import { FOCUSED_REPORT_E2E_REVISION } from './focused-report-e2e-fixture';

/**
 * The e2e activity range: the e2e report payload's sessions counted per local day of their active
 * time, over the window ending on the local day of the payload's `generatedAt`. Deterministic for a
 * given process time zone (the e2e dev server runs with `TZ=UTC`); a new object on every call.
 */
export const createE2EReportActivityRangeFixture = (): ReportActivityRange => {
  const sessionsByDay = new Map<string, number>();
  for (const row of demoReportPayload.rows) {
    const { activeTime } = enrichSessionPresentationRow(row);
    if (activeTime !== null) {
      const day = localDayKeyForTime(activeTime);
      sessionsByDay.set(day, (sessionsByDay.get(day) ?? 0) + 1);
    }
  }
  return buildReportActivityRange({
    generatedAt: demoReportPayload.generatedAt,
    revision: FOCUSED_REPORT_E2E_REVISION,
    sessionsByDay,
    to: localDayKeyForTime(Date.parse(demoReportPayload.generatedAt)),
  });
};
