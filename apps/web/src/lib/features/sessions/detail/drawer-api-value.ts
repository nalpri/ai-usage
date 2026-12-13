import type { SessionPresentationRow } from '@ai-usage/report-core/session-query';
import { apiValuePresentation, sessionsWithoutTokenCountersLabel } from '../../../foundation/presentation/report-value';

/**
 * The campaign display row flags missing usage only if every rolled-up member lacks counters.
 * A measured automated review still contributes to the amount when filters hide that review.
 */
export const drawerApiValue = (row: SessionPresentationRow) => {
  if (row.usageUnavailable) {
    const sessions = row.campaignVisibleCount ?? 1;
    return {
      label: '—',
      mention: sessionsWithoutTokenCountersLabel(sessions, sessions),
      title: 'The API value is unavailable because token counters are missing.',
    };
  }
  return { ...apiValuePresentation(row), mention: null };
};
