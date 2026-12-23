import type { Rejection } from '../checks';
import { SUCCESS } from './timeline';

/** A time in which no attempt could be expected, and why. It is told apart from the healthy time, never left out. */
export interface Exemption {
  readonly fromMs: number;
  readonly reason: 'asleep' | 'disabled' | 'provider failing' | 'stopped' | 'unknown';
  readonly toMs: number;
}

export interface Attempt {
  /** When it ended, after it had reached the provider. */
  readonly atMs: number;
  readonly outcome: string;
}

export interface ScheduleInput {
  readonly attempts: readonly Attempt[];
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
  /** All the time in which attempts were expected. */
  readonly awakeMs: number;
  /** Shorter than half the cadence, and not to catch up after a gap or a time that is exempt. */
  readonly early: readonly Interval[];
  readonly exempt: readonly (Exemption & {
    readonly attempts: number;
    /** From the end of the exemption to the next attempt, if one came. */
    readonly recoveredAfterMs: number | null;
  })[];
  /** Attempts without a result, outside the time that is exempt. */
  readonly failed: readonly Attempt[];
  /** More than a quarter of the cadence behind, but not a whole one. */
  readonly late: readonly Interval[];
  readonly longestAwakeMs: number;
  /** From one attempt to the next they were late every time, and more than once. */
  readonly wereAlwaysLate: boolean;
}

const LATE = 1.25;
const EARLY = 0.5;

type Span = Pick<Interval, 'fromMs' | 'toMs'>;

/** The same time without counting any of it twice. */
const unionOf = (spans: readonly Span[]): readonly Span[] => {
  const union: Span[] = [];
  for (const { fromMs, toMs } of spans.toSorted((left, right) => left.fromMs - right.fromMs)) {
    const last = union.at(-1);
    if (last !== undefined && fromMs <= last.toMs) {
      union[union.length - 1] = { fromMs: last.fromMs, toMs: Math.max(last.toMs, toMs) };
    } else {
      union.push({ fromMs, toMs });
    }
  }
  return union;
};

const overlapMs = (interval: Span, exempt: Span): number =>
  Math.max(0, Math.min(interval.toMs, exempt.toMs) - Math.max(interval.fromMs, exempt.fromMs));

/** Holds the attempts at one source against its cadence. The start and the end of the time count like attempts. */
export const assessSchedule = ({ attempts, cadenceMs, exemptions = [], fromMs, toMs }: ScheduleInput): Schedule => {
  const counted = attempts.filter(({ atMs }) => atMs >= fromMs && atMs <= toMs);
  const within = counted.map(({ atMs }) => atMs).sort((left, right) => left - right);
  const exemptSpans = unionOf(exemptions);
  const marks = [fromMs, ...within, toMs];
  const intervals = marks.slice(1).map((endMs, index): Interval => {
    const interval = { fromMs: marks[index] ?? fromMs, toMs: endMs };
    const exemptMs = exemptSpans.reduce((total, span) => total + overlapMs(interval, span), 0);
    const awakeMs = interval.toMs - interval.fromMs - exemptMs;
    return { ...interval, absent: Math.max(0, Math.round(awakeMs / cadenceMs) - 1), awakeMs };
  });
  const isLate = ({ absent, awakeMs }: Interval): boolean => absent === 0 && awakeMs > LATE * cadenceMs;
  // The first interval begins with the engine and the last one ends with it, so neither can be too short.
  const between = intervals.slice(1, -1);
  // What was under way ends first, and what is overdue comes right after it.
  const isCatchingUp = (index: number): boolean => {
    const before = intervals[index];
    return before !== undefined && (before.absent > 0 || before.awakeMs < before.toMs - before.fromMs);
  };
  return {
    absent: intervals.filter(({ absent }) => absent > 0),
    attempts: within.length,
    awakeMs: intervals.reduce((total, { awakeMs }) => total + awakeMs, 0),
    early: between.filter(
      ({ awakeMs, fromMs: from, toMs: to }, index) =>
        awakeMs === to - from && awakeMs < EARLY * cadenceMs && !isCatchingUp(index),
    ),
    exempt: exemptions.map((exemption) => {
      const next = within.find((atMs) => atMs >= exemption.toMs);
      return {
        ...exemption,
        attempts: within.filter((atMs) => atMs >= exemption.fromMs && atMs < exemption.toMs).length,
        recoveredAfterMs: next === undefined ? null : next - exemption.toMs,
      };
    }),
    failed: counted.filter(
      ({ atMs, outcome }) =>
        outcome !== SUCCESS && !exemptSpans.some((exempt) => atMs >= exempt.fromMs && atMs <= exempt.toMs),
    ),
    late: intervals.filter(isLate),
    longestAwakeMs: Math.max(0, ...intervals.map(({ awakeMs }) => awakeMs)),
    wereAlwaysLate: between.length > 1 && between.every(isLate),
  };
};

/** Two attempts in a row may fail to come before the reading that is shown is too old. */
const LONGEST_GAP = 3;

/**
 * What a healthy schedule never shows. An attempt that is only late is reported, and nothing more, unless they all are:
 * polls that keep coming late are fewer than the cadence promises although none of them is absent.
 */
export const rejectSchedule = (
  { absent, attempts, awakeMs, early, failed, longestAwakeMs, wereAlwaysLate }: Schedule,
  cadenceMs: number,
): Rejection[] => {
  const areRare = absent.length === 0 && (wereAlwaysLate || attempts < Math.floor(awakeMs / (LATE * cadenceMs)));
  return [
    ...(absent.length > 0 ? [{ code: 'schedule.poll-absent' }] : []),
    ...(areRare ? [{ code: 'schedule.polls-too-rare' }] : []),
    ...(early.length > 0 ? [{ code: 'schedule.poll-early' }] : []),
    ...(failed.length > 0 ? [{ code: 'schedule.poll-failed' }] : []),
    ...(longestAwakeMs > LONGEST_GAP * cadenceMs ? [{ code: 'schedule.gap-too-long' }] : []),
  ];
};
