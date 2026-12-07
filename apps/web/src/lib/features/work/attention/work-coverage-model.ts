import type { WorkAttentionCoverage } from '@ai-usage/report-core/work-attention';

/**
 * Which coverage sources the Work line states, and which of them need the reader's attention. The
 * line shows the ones that need attention inline and folds the sources that read normally behind a
 * summary, so a quiet read stays one line. A separate module because `work-attention-model.ts` is
 * over the 1,000-line cap.
 */
export type WorkCoverageSourceKey = 'checkouts' | 'claude-desktop' | 'codex' | 'jira' | 'other' | 'pull-requests';

export interface WorkCoverageItem {
  /** True for a source that was not observed, failed, was disabled or was read only in part. */
  readonly attention: boolean;
  readonly key: WorkCoverageSourceKey;
}

interface ProducerRun {
  readonly failed: number;
  readonly lastRunAt: string | null;
}

const runNeedsAttention = ({ failed, lastRunAt }: ProducerRun): boolean => lastRunAt === null || failed > 0;

const desktopNeedsAttention = ({ desktopSessions: desktop }: WorkAttentionCoverage): boolean =>
  desktop.collectedAt === null ||
  desktop.filesParsed < desktop.filesSeen ||
  desktop.unsupported > 0 ||
  desktop.sessionsRead < desktop.sessionsStored ||
  desktop.truncated ||
  desktop.refusedRows > 0;

// The read bound (ADR 0059) and the page limit both leave Codex campaigns out; either is a partial read.
const codexNeedsAttention = ({ codexSessions, sessions }: WorkAttentionCoverage, rootsShown: number): boolean =>
  sessions.revision === null ||
  codexSessions.campaignsRead < codexSessions.campaignsInWindow ||
  rootsShown < codexSessions.campaignsInWindow;

/**
 * The sources in the order the line has always stated them. `checkoutsUnread` is the summary of the
 * shown roots' checkouts the read could not report on (`workCheckoutUnreadSummary`), `null` when none.
 * `codexRootsShown` counts the Codex roots the page shows.
 */
export const workCoverageItems = (
  coverage: WorkAttentionCoverage,
  checkoutsUnread: string | null,
  codexRootsShown: number,
): readonly WorkCoverageItem[] => [
  { attention: desktopNeedsAttention(coverage), key: 'claude-desktop' },
  { attention: codexNeedsAttention(coverage, codexRootsShown), key: 'codex' },
  // A standing statement of scope, not a read that can go wrong.
  { attention: false, key: 'other' },
  {
    attention: coverage.pullRequests.disabled || runNeedsAttention(coverage.pullRequests),
    key: 'pull-requests',
  },
  { attention: runNeedsAttention(coverage.checkouts) || checkoutsUnread !== null, key: 'checkouts' },
  { attention: coverage.jira.disabled || runNeedsAttention(coverage.jira), key: 'jira' },
];

/** The folded line's summary: how many sources read normally. The harnesses the line does not read are not counted. */
export const workCoverageSummary = (items: readonly WorkCoverageItem[]): string => {
  const normal = items.filter(({ attention, key }) => !attention && key !== 'other').length;
  return `Coverage · ${normal} ${normal === 1 ? 'source' : 'sources'} read normally`;
};
