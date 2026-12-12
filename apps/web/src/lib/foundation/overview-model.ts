import type { FocusedTimelineDimension } from '@ai-usage/report-core/focused-report-query';

export const nextHeatmapFocusIndex = (currentIndex: number, itemCount: number, key: string): number | null => {
  if (itemCount <= 0) {
    return null;
  }
  const lastIndex = itemCount - 1;
  switch (key) {
    case 'ArrowLeft':
      return Math.max(0, currentIndex - 7);
    case 'ArrowRight':
      return Math.min(lastIndex, currentIndex + 7);
    case 'ArrowUp':
      return Math.max(0, currentIndex - 1);
    case 'ArrowDown':
      return Math.min(lastIndex, currentIndex + 1);
    case 'Home':
      return 0;
    case 'End':
      return lastIndex;
    default:
      return null;
  }
};

export type TimelineDimension = FocusedTimelineDimension;
export type TimelineValue = 'cost' | 'sessions' | 'share' | 'tokens';
export type ResolvedTimelineMetric = Exclude<TimelineValue, 'share'>;
export type MigrationGranularity = 'day' | 'month' | 'week';

export const DURATION_TICKS = [
  { value: 60_000, label: '1m' },
  { value: 600_000, label: '10m' },
  { value: 3_600_000, label: '1h' },
  { value: 14_400_000, label: '4h' },
] as const;

export const COST_TICKS = [
  { value: 0.01, label: '$0.01' },
  { value: 0.1, label: '$0.10' },
  { value: 1, label: '$1' },
  { value: 10, label: '$10' },
  { value: 100, label: '$100' },
] as const;

export const SESSION_SHAPE_POINT_RADIUS = 4;

export const punchcardSessionMark = (sessions: number, maxSessions: number): { sizePx: number; opacity: number } => {
  if (sessions <= 0 || maxSessions <= 0) {
    return { sizePx: 0, opacity: 0 };
  }
  const normalizedSessions = Math.min(1, sessions / maxSessions);
  return { sizePx: 4 + 10 * normalizedSessions, opacity: 0.22 + 0.78 * normalizedSessions };
};

export const PUNCH_DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const;
