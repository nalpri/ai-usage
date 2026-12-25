import type { JsonValue } from '../digest';

/** A reviewer that speaks before the application wrote down that it was started is at work by then. */
const AT_WORK = new Set<JsonValue | undefined>(['running', 'starting']);
const IN_LOG = /\b(review-attempt|delegation)=(running|starting) (attempt|job)=([\w-]+)/g;

/** The one name of both states. It is an object where only a text can stand, so that nothing an application says reads like it. */
export const BEGUN = { begun: 'at work, or about to be' } as const;

/** The review that an answer says it has just begun: one that the page asked for, or a job that was handed over. */
const begunIn = (row: { readonly [key: string]: JsonValue }): string | null => {
  const review = row.attemptId ?? row.jobId;
  return typeof review === 'string' && row.reused === false && AT_WORK.has(row.state) ? review : null;
};

const isRow = (value: JsonValue): value is { readonly [key: string]: JsonValue } =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Gives one name to both states in which whoever asked for a review may find it, in their answer and in the line that
 * the log has of it. Which one it is depends on whether the reviewer or the application is the faster one. How far a
 * review is when somebody looks at it later stays as it is, and so does a line that says another state than the answer.
 */
export const begunReviews = (): ((value: JsonValue) => JsonValue) => {
  const answered = new Map<string, JsonValue | undefined>();
  const listen = (value: JsonValue): void => {
    if (Array.isArray(value)) {
      value.forEach(listen);
    } else if (isRow(value)) {
      const review = begunIn(value);
      if (review !== null) {
        answered.set(review, value.state);
      }
      Object.values(value).forEach(listen);
    }
  };
  const named = (value: JsonValue): JsonValue => {
    if (typeof value === 'string') {
      return value.replaceAll(IN_LOG, (line, kind: string, state: string, word: string, review: string) =>
        (answered.get(review) ?? state) === state ? `${kind}=<begun> ${word}=${review}` : line,
      );
    }
    if (Array.isArray(value)) {
      return value.map(named);
    }
    if (!isRow(value)) {
      return value;
    }
    const entries = Object.entries(value).map(([key, entry]) => [key, named(entry)]);
    return { ...Object.fromEntries(entries), ...(begunIn(value) === null ? {} : { state: BEGUN }) };
  };
  return (value) => {
    listen(value);
    return named(value);
  };
};
