import type { SessionPresentationRow } from '@ai-usage/report-core/session-query';
import { fmtCompact, fmtNum } from '../../../foundation/presentation/format';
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

/** What a listed session used, in the words Members and Rounds share: missing counters read "—", never a zero. */
export const drawerUsage = (row: SessionPresentationRow, freshLabel: 'fresh' | 'fresh tokens') => {
  const { label, mention } = drawerApiValue(row);
  return {
    api: `${label} API`,
    counters: [
      `${row.usageUnavailable ? '—' : fmtCompact(row.freshTokens)} ${freshLabel}`,
      `${fmtNum(row.turns)} turns`,
      `${fmtNum(row.tools)} tools`,
    ].join(' · '),
    mention,
  };
};
