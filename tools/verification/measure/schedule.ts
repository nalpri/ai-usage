import type { Rejection } from '../checks';

/** A time in which no attempt could be expected, and why. It is told apart from the healthy time, never left out. */
export interface Exemption {
  readonly fromMs: number;
  readonly reason: 'asleep' | 'disabled' | 'provider failing' | 'stopped' | 'unknown';
  readonly toMs: number;
}

export interface ScheduleInput {
  /** When each attempt reached the provider, which knows nothing of what the engine says of itself. */
  readonly attempts: readonly number[];
  readonly cadenceMs: number;
  readonly exemptions?: readonly Exemption[];
  readonly fromMs: number;
  readonly toMs: number;
}

export interface Interval {
  /** Attempts that should have come in between. */
  readonly absent: number;
  /** Without the time that is exempt. */
  readonly awakeMs: number;
  readonly fromMs: number;
  readonly toMs: number;
}

export interface Schedule {
  readonly absent: readonly Interval[];
  readonly attempts: number;
  /** Shorter than half the cadence. */
  readonly early: readonly Interval[];
  readonly exempt: readonly (Exemption & {
    readonly attempts: number;
    /** From the end of the exemption to the next attempt, if one came. */
    readonly recoveredAfterMs: number | null;
  })[];
  /** More than a quarter of the cadence behind, but not a whole one. */
  readonly late: readonly Interval[];
  readonly longestAwakeMs: number;
}

const LATE = 1.25;
const EARLY = 0.5;

const overlapMs = (interval: Pick<Interval, 'fromMs' | 'toMs'>, exemption: Exemption): number =>
  Math.max(0, Math.min(interval.toMs, exemption.toMs) - Math.max(interval.fromMs, exemption.fromMs));

/** Holds the attempts at one source against its cadence. The start and the end of the time count like attempts. */
export const assessSchedule = ({ attempts, cadenceMs, exemptions = [], fromMs, toMs }: ScheduleInput): Schedule => {
  const within = attempts.filter((atMs) => atMs >= fromMs && atMs <= toMs).sort((left, right) => left - right);
  const marks = [fromMs, ...within, toMs];
  const intervals = marks.slice(1).map((endMs, index): Interval => {
    const interval = { fromMs: marks[index] ?? fromMs, toMs: endMs };
    const exemptMs = exemptions.reduce((total, exemption) => total + overlapMs(interval, exemption), 0);
    const awakeMs = interval.toMs - interval.fromMs - exemptMs;
    return { ...interval, absent: Math.max(0, Math.round(awakeMs / cadenceMs) - 1), awakeMs };
  });
  // The first interval begins with the engine and the last one ends with it, so neither can be too short.
  const between = intervals.slice(1, -1);
  return {
    absent: intervals.filter(({ absent }) => absent > 0),
    attempts: within.length,
    early: between.filter(
      ({ awakeMs, fromMs: from, toMs: to }) => awakeMs === to - from && awakeMs < EARLY * cadenceMs,
    ),
    exempt: exemptions.map((exemption) => {
      const next = within.find((atMs) => atMs >= exemption.toMs);
      return {
        ...exemption,
        attempts: within.filter((atMs) => atMs >= exemption.fromMs && atMs < exemption.toMs).length,
        recoveredAfterMs: next === undefined ? null : next - exemption.toMs,
      };
    }),
    late: intervals.filter(({ absent, awakeMs }) => absent === 0 && awakeMs > LATE * cadenceMs),
    longestAwakeMs: Math.max(0, ...intervals.map(({ awakeMs }) => awakeMs)),
  };
};

/** Two attempts in a row may fail to come before the reading that is shown is too old. */
const LONGEST_GAP = 3;

/** What a healthy schedule never shows. An attempt that is only late is reported, and nothing more. */
export const rejectSchedule = ({ absent, early, longestAwakeMs }: Schedule, cadenceMs: number): Rejection[] => [
  ...(absent.length > 0 ? [{ code: 'schedule.poll-absent' }] : []),
  ...(early.length > 0 ? [{ code: 'schedule.poll-early' }] : []),
  ...(longestAwakeMs > LONGEST_GAP * cadenceMs ? [{ code: 'schedule.gap-too-long' }] : []),
];
