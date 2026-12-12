import type { SessionPageItem } from '@ai-usage/report-core/session-query';
import type { DashboardRow } from '../presentation/report-value';

export type SessionAnalysisTarget =
  | {
      kind: 'session';
      reportRowId: string;
      summaryRow: DashboardRow;
    }
  | {
      campaignKey: string;
      kind: 'campaign-root';
      reportRowId: string;
      summaryRow: DashboardRow;
      totalCount: number;
      visibleCount: number;
    };

export const sessionAnalysisTargetForSession = (row: DashboardRow): SessionAnalysisTarget => ({
  kind: 'session',
  reportRowId: row.rowId,
  summaryRow: row,
});

export const sessionAnalysisTargetForPageItem = (
  item: Pick<SessionPageItem, 'campaignKey' | 'kind' | 'row'>,
): SessionAnalysisTarget => {
  const { campaignTotalCount, campaignVisibleCount } = item.row;
  if (campaignTotalCount === undefined || campaignVisibleCount === undefined) {
    throw new Error('Served campaign rows must include visible and total counts');
  }
  return {
    campaignKey: item.campaignKey,
    kind: 'campaign-root',
    reportRowId: item.row.rowId,
    summaryRow: item.row,
    totalCount: campaignTotalCount,
    visibleCount: campaignVisibleCount,
  };
};

/**
 * Canonical target for a row the Overview hands the drawer. Overview campaign
 * items carry the served campaign aggregate row, so the drawer must open the
 * campaign — not the root session — whenever the row carries campaign identity.
 */
export const sessionAnalysisTargetForOverviewRow = (row: DashboardRow): SessionAnalysisTarget =>
  row.campaignKey !== undefined && row.campaignTotalCount !== undefined && row.campaignVisibleCount !== undefined
    ? sessionAnalysisTargetForPageItem({ campaignKey: row.campaignKey, kind: 'campaign', row })
    : sessionAnalysisTargetForSession(row);
