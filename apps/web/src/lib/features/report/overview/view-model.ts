import type { FocusedTimelineGap } from '@ai-usage/report-core/focused-report-query';
import type { ApiPriceMeasurement } from '@ai-usage/report-core/provenance';
import { originProvenanceFor } from '@ai-usage/report-core/provenance';
import { fmtMoney, fmtNum } from '../../../foundation/presentation/format';
import {
  aggregateApiValuePresentation,
  noMeasuredSession,
  sessionsWithoutTokenCountersLabel,
} from '../../../foundation/presentation/report-value';

/**
 * Daily and hourly totals count their own sessions, including any fork covered within that bucket.
 * An answer without token coverage prices neither its busiest day nor its hours: only their cost is shown.
 */
export const activityValue = (bucket: {
  readonly cost: number;
  readonly sessions: number;
  readonly unmeasuredSessions?: number;
  readonly priceMeasurement?: ApiPriceMeasurement;
}) => {
  const missing = bucket.unmeasuredSessions ?? 0;
  const mention = sessionsWithoutTokenCountersLabel(missing, bucket.sessions);
  if (noMeasuredSession(missing, bucket.sessions)) {
    return { label: '—', mention };
  }
  const label = bucket.priceMeasurement
    ? aggregateApiValuePresentation(bucket.priceMeasurement).label
    : fmtMoney(bucket.cost);
  return { label, mention };
};

export const originGapDescription = (gap: FocusedTimelineGap): string => {
  const causes = gap.causes
    .map(({ kind, sessions }) => {
      const provenance = originProvenanceFor(kind);
      return `${provenance.label}: ${fmtNum(sessions)} ${sessions === 1 ? 'session' : 'sessions'}`;
    })
    .join(' · ');
  const total = `Not classified: ${fmtNum(gap.sessions)} ${gap.sessions === 1 ? 'session' : 'sessions'}`;
  return causes.length > 0 ? `${total} · ${causes}` : total;
};
