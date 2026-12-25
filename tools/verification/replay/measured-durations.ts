import type { JsonValue } from '../digest';

/** How long a review took, beside the number of its turns: in an answer, and in the store. */
const FIELDS = [
  ['durationMs', 'numTurns'],
  ['duration_ms', 'num_turns'],
] as const;

/** No review of a scenario goes on for longer. */
const LONGEST_MS = 60_000;

/** It stands where only a number can, so that nothing an application says reads like it. */
const MEASURED = { measuredBy: 'the application' };

const isMeasured = (duration: JsonValue | undefined, turns: JsonValue | undefined): boolean =>
  turns === null && Number.isInteger(duration) && Number(duration) >= 0 && Number(duration) <= LONGEST_MS;

/**
 * `value` with a mark in place of the time that a review took by the clock of the application. A reviewer that comes to
 * its end says itself how long it took, and in how many turns. Of one that was stopped neither is known, and the
 * application measures the time, which is another one in every run.
 */
export const nameMeasuredDurations = (value: JsonValue): JsonValue => {
  if (Array.isArray(value)) {
    return value.map(nameMeasuredDurations);
  }
  if (typeof value !== 'object' || value === null) {
    return value;
  }
  const entries = Object.entries(value).map(([key, entry]) => [key, nameMeasuredDurations(entry as JsonValue)]);
  const row = value as { readonly [key: string]: JsonValue };
  const measured = FIELDS.filter(([duration, turns]) => isMeasured(row[duration], row[turns]));
  return { ...Object.fromEntries(entries), ...Object.fromEntries(measured.map(([duration]) => [duration, MEASURED])) };
};
