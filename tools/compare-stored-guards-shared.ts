/**
 * What the families of `compare-stored-guards.ts` share: the digest, the non-empty string check and the failure
 * name that keeps store paths out of the output.
 */
import { createHash } from 'node:crypto';

export const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');

export const nonEmptyString = (value: unknown): value is string => typeof value === 'string' && value.length > 0;

/**
 * Names a failure by its tag (or error name) and reason only: store error messages carry the database path,
 * and this output is meant to be pasted into reports.
 */
export const describeFailure = (error: unknown): string => {
  if (!(typeof error === 'object' && error !== null)) {
    return typeof error;
  }
  let name = error instanceof Error ? error.name : 'unknown';
  if ('_tag' in error && typeof error._tag === 'string') {
    name = error._tag;
  }
  return 'reason' in error && typeof error.reason === 'string' ? `${name}, ${error.reason}` : name;
};
