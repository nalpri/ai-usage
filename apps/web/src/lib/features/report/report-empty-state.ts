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
      readonly title: 'No sessions match these filters';
    };

export interface ReportEmptyStateInput {
  /** Sessions the current request matches. */
  readonly matchingSessionCount: number;
  /** Sessions in the whole served revision, before filters. */
  readonly totalSessionCount: number;
}

export const reportEmptyStateFor = ({
  matchingSessionCount,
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
    title: 'No sessions match these filters',
  };
};
