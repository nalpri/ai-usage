import type { FocusedTimelineGap } from '@ai-usage/report-core/focused-report-query';
import { originProvenanceFor } from '@ai-usage/report-core/provenance';
import { fmtNum } from '../../../foundation/presentation/format';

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
