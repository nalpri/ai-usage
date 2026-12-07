/**
 * Why a report destination shows no session: the store holds none yet, or the active filters exclude
 * every one. Overview, Sessions and Analysis share this so they never disagree about an empty view.
 */
export type ReportEmptyState =
  | {
      readonly actionIntent: 'open-sources';
      readonly actionLabel: 'Open Sources';
      readonly description: string;
      readonly kind: 'no-local-data';
      readonly title: 'No local usage yet';
    }
  | {
      readonly actionIntent: 'clear-filters';
      readonly actionLabel: 'Clear filters';
      readonly description: string;
      readonly kind: 'filtered-zero';
      /** "No sessions match these filters", followed by the active period when the destination names it. */
      readonly title: string;
    };

export interface ReportEmptyStateInput {
  /** Sessions the current request matches. */
  readonly matchingSessionCount: number;
  /**
   * The active period as the period control states it (`reportRangeProjection(...).summary`), so a
   * filtered-zero view says which period it searched.
   */
  readonly periodSummary?: string;
  /** Sessions in the whole served revision, before filters. */
  readonly totalSessionCount: number;
}

const FILTERED_ZERO_TITLE = 'No sessions match these filters';

export const reportEmptyStateFor = ({
  matchingSessionCount,
  periodSummary,
  totalSessionCount,
}: ReportEmptyStateInput): ReportEmptyState | null => {
  if (matchingSessionCount > 0) {
    return null;
  }
  if (totalSessionCount === 0) {
    return {
      actionIntent: 'open-sources',
      actionLabel: 'Open Sources',
      description: 'Connect or refresh a source to begin analyzing local usage.',
      kind: 'no-local-data',
      title: 'No local usage yet',
    };
  }
  return {
    actionIntent: 'clear-filters',
    actionLabel: 'Clear filters',
    description: 'Change or clear the active filters to restore matching sessions.',
    kind: 'filtered-zero',
    title: periodSummary === undefined ? FILTERED_ZERO_TITLE : `${FILTERED_ZERO_TITLE} · ${periodSummary}`,
  };
};
