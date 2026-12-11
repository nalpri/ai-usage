import type { AnalyticsExportRow, SessionCampaignExportRow } from '@ai-usage/report-core/csv';
import type { FocusedProjectGroup } from '@ai-usage/report-core/focused-report-query';
import type { SessionPresentationRow } from '@ai-usage/report-core/session-query';

export const createAnalyticsExport = async (
  dimension: 'harnesses' | 'models',
  generatedAt: string,
  rows: readonly AnalyticsExportRow[],
): Promise<{ csv: string; filename: string }> => {
  const { analyticsBreakdownCsv, reportCsvFilename } = await import('@ai-usage/report-core/csv');
  return {
    csv: analyticsBreakdownCsv(rows),
    filename: reportCsvFilename(dimension, generatedAt),
  };
};

const loadedSessionCount = (rows: readonly SessionPresentationRow[]): number =>
  rows.reduce((sum, row) => sum + (row.campaignVisibleCount ?? 1), 0);

/**
 * States both pagination units instead of comparing top-level campaign rows to underlying sessions.
 * The reader can now tell whether the export is a complete campaign page and how many filtered
 * sessions those loaded campaign aggregates actually represent.
 */
export const sessionsExportScopeLabel = (
  rows: readonly SessionPresentationRow[],
  totalCampaignRows: number,
  filteredSessions: number,
): string =>
  `Represents ${loadedSessionCount(rows).toLocaleString()} of ${filteredSessions.toLocaleString()} filtered sessions · ${rows.length.toLocaleString()} of ${totalCampaignRows.toLocaleString()} campaign rows loaded`;

/**
 * The action names what it does: the export covers the loaded campaign aggregates, never the whole
 * filtered result. Putting the count on the button is what stops a bounded page being mistaken for
 * a complete export; the scope label beside it carries the session unit.
 */
export const sessionsExportButtonLabel = (rows: readonly SessionPresentationRow[]): string =>
  `Export ${rows.length.toLocaleString()} loaded campaign${rows.length === 1 ? '' : 's'}`;

/** Whether a campaign amount is exact (true), a known subtotal (false) or unknown (null). */
const campaignAmountComplete = (value: number | null | undefined, unknownCount: number | undefined): boolean | null =>
  value === null || value === undefined ? null : unknownCount === undefined;

const sessionCampaignExportRow = (row: SessionPresentationRow): SessionCampaignExportRow => {
  if (row.campaignKey === undefined || row.campaignVisibleCount === undefined || row.campaignTotalCount === undefined) {
    throw new Error('Sessions export requires top-level campaign presentation rows.');
  }
  return {
    ambiguous: row.ambiguous ?? false,
    calls: row.calls,
    campaignKey: row.campaignKey,
    campaignLabel: row.sessionLabel,
    campaignSessions: row.campaignTotalCount,
    costActual: row.costActual ?? null,
    costActualComplete: campaignAmountComplete(row.costActual, row.campaignActualUnknownCount),
    costApprox: row.costApprox ?? null,
    costKnown: row.costKnown,
    costQuota: row.costQuota ?? null,
    costQuotaComplete: campaignAmountComplete(row.costQuota, row.campaignQuotaUnknownCount),
    durationMs: row.durationMs,
    freshTokens: row.freshTokens,
    lineDelta: row.lineDelta,
    linesAdded: row.linesAdded,
    linesDeleted: row.linesDeleted,
    partial: row.partial ?? false,
    rtkCommandCount: row.rtkCommandCount ?? null,
    rtkInputTokens: row.rtkInputTokens ?? null,
    rtkOutputTokens: row.rtkOutputTokens ?? null,
    rtkSavedTokens: row.rtkSavedTokens ?? null,
    tokCr: row.tokCr,
    tokCw: row.tokCw,
    tokIn: row.tokIn,
    tokOut: row.tokOut,
    tokenTotal: row.tokenTotal,
    tools: row.tools,
    turns: row.turns,
    usageUnavailable: row.usageUnavailable ?? false,
    visibleSessions: row.campaignVisibleCount,
  };
};

/**
 * The Sessions table owns campaign display rows, not raw usage rows. Export them through a schema
 * that says exactly that: aggregate metrics plus campaign identity only. Root-only harness/model/
 * provider/machine/project fields are deliberately omitted because they can disagree with the child
 * rows contributing the filtered totals.
 */
export const createSessionsExport = async (
  generatedAt: string,
  rows: readonly SessionPresentationRow[],
): Promise<{ csv: string; filename: string }> => {
  const { reportCsvFilename, sessionCampaignCsv } = await import('@ai-usage/report-core/csv');
  return {
    csv: sessionCampaignCsv(rows.map(sessionCampaignExportRow)),
    filename: reportCsvFilename('sessions', generatedAt),
  };
};

export const createProjectExport = async (
  generatedAt: string,
  groups: readonly FocusedProjectGroup[],
): Promise<{ csv: string; filename: string }> => {
  const { projectBreakdownCsv, reportCsvFilename } = await import('@ai-usage/report-core/csv');
  return {
    csv: projectBreakdownCsv(groups),
    filename: reportCsvFilename('projects', generatedAt),
  };
};
