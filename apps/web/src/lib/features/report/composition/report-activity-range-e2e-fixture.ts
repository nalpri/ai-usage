import type { ReportActivityRange, ReportActivitySelection } from '@ai-usage/report-core/report-activity-range';
import { FOCUSED_REPORT_E2E_REVISION } from './focused-report-e2e-fixture';
import { syntheticActivityRange } from './synthetic-activity-range';

export const createE2EReportActivityRangeFixture = (selection: ReportActivitySelection): ReportActivityRange =>
  syntheticActivityRange(selection, FOCUSED_REPORT_E2E_REVISION);
