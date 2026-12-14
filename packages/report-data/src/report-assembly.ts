import { parseReportDatasets, type ReportDatasets, withoutRetiredCursorFacet } from '@ai-usage/report-core/datasets';
import type { ProjectGroupConfig } from '@ai-usage/report-core/project-group';
import {
  createUsageReportPayload,
  type PreparedUsageReport,
  prepareUsageReport,
  type ReportOptions,
  type UsageReportPayload,
  type UsageReportProjectGroup,
  type UsageReportWarning,
} from '@ai-usage/report-core/report-data';
import { normalizeSessionLineage } from '@ai-usage/report-core/session-lineage';
import type { Row } from '@ai-usage/report-core/types';

export interface ReportAssemblyInput<ReportRow extends Row = Row> {
  configuredProjectGroups: ProjectGroupConfig[];
  datasets?: ReportDatasets | undefined;
  facets?: UsageReportPayload['facets'] | undefined;
  generatedAt: Date;
  options: ReportOptions;
  projectGroups: UsageReportProjectGroup[];
  rows: ReportRow[];
  timeZone: string;
  warnings: UsageReportWarning[];
}

export interface ReportAssemblyResult<ReportRow extends Row = Row> {
  payload: UsageReportPayload;
  report: PreparedUsageReport;
  rows: ReportRow[];
}

/** Pure, deterministic owner for the final report projection. All I/O happens before this boundary. */
export const assembleReport = <ReportRow extends Row>(
  input: ReportAssemblyInput<ReportRow>,
): ReportAssemblyResult<ReportRow> => {
  const rows = normalizeSessionLineage(input.rows);
  const report = prepareUsageReport(rows, input.options);
  return {
    payload: createUsageReportPayload(
      report,
      input.options,
      input.generatedAt,
      withoutRetiredCursorFacet(input.facets),
      input.warnings,
      input.projectGroups,
      input.configuredProjectGroups,
      parseReportDatasets(input.datasets),
      input.timeZone,
    ),
    report,
    rows,
  };
};
