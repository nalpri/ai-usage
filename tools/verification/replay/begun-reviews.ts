import type { JsonValue } from '../digest';

/** A reviewer that speaks before the application wrote down that it was started is at work by then. */
const BEGUN = ['running', 'starting'];
const IN_LOG = /\breview-attempt=(?:running|starting)\b/g;

/**
 * `value` with one word for both states in which whoever asked for a review may find it, in their answer and in the line
 * that the log has of it. Which one it is depends on whether the reviewer or the application is the faster one. How far
 * a review is when somebody looks at it later stays as it is.
 */
export const nameBegunReviews = (value: JsonValue): JsonValue => {
  if (typeof value === 'string') {
    return value.replaceAll(IN_LOG, 'review-attempt=begun');
  }
  if (Array.isArray(value)) {
    return value.map(nameBegunReviews);
  }
  if (typeof value !== 'object' || value === null) {
    return value;
  }
  const named = Object.fromEntries(
    Object.entries(value).map(([key, entry]) => [key, nameBegunReviews(entry as JsonValue)]),
  );
  const isNew = typeof named.attemptId === 'string' && named.reused === false;
  return isNew && BEGUN.includes(String(named.state)) ? { ...named, state: 'begun' } : named;
};
