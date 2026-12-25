import type { JsonValue } from '../digest';

/** How long a review took, the number of its turns, and which review it is: in an answer, and in the store. */
const FIELDS = [
  ['durationMs', 'numTurns', 'attemptId'],
  ['duration_ms', 'num_turns', 'attempt_id'],
] as const;

/**
 * No review of a scenario goes on for longer, however busy the machine is: a step is given up after two minutes. A
 * reviewer that says itself how long it took says more in every scenario, and its time is compared as it is.
 */
export const LONGEST_MS = 600_000;
/** Every reviewer whose time is measured waits longer than this before it says a word, and is waited for. */
const SHORTEST_MS = 250;

const isMeasured = (duration: JsonValue | undefined): duration is number =>
  Number.isInteger(duration) && Number(duration) >= SHORTEST_MS && Number(duration) <= LONGEST_MS;

/**
 * Names the times that the application measured in one play, which are others in every run: of a review that was
 * stopped, or whose reviewer did not say how long it took. The name is an object where only a number can stand, so that
 * nothing an application says reads like it. A review has one time, and a second one for it has another name.
 */
export const measuredDurations = (): ((value: JsonValue) => JsonValue) => {
  const timesOf = new Map<JsonValue, number[]>();
  const nameOf = (review: JsonValue, duration: number): JsonValue => {
    const times = timesOf.get(review) ?? [];
    if (!times.includes(duration)) {
      timesOf.set(review, [...times, duration]);
    }
    const others = times.indexOf(duration) < 0 ? times.length : times.indexOf(duration);
    return { measuredBy: 'the application', ...(others === 0 ? {} : { otherTimesBefore: others }) };
  };
  const named = (value: JsonValue): JsonValue => {
    if (Array.isArray(value)) {
      return value.map(named);
    }
    if (typeof value !== 'object' || value === null) {
      return value;
    }
    const row = value as { readonly [key: string]: JsonValue };
    const measured = FIELDS.flatMap(([field, turns, review]) => {
      const duration = row[field];
      return row[turns] !== undefined && isMeasured(duration) ? [[field, nameOf(row[review] ?? null, duration)]] : [];
    });
    return {
      ...Object.fromEntries(Object.entries(row).map(([key, entry]) => [key, named(entry)])),
      ...Object.fromEntries(measured),
    };
  };
  return named;
};
