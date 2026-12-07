import type { FetchStatus, QueryStatus } from '@tanstack/svelte-query';
import type { QueryFailureObservation } from '../../query/retained-failure.svelte';

interface ReadObservation {
  readonly error: Error | null;
  readonly fetchStatus: FetchStatus;
  readonly status: QueryStatus;
}

/**
 * Several pages of one read, observed as one query for `createRetainedQueryFailure`: the first
 * failing page names the failure; the read succeeded once every page has; it is being fetched while
 * any page is. A failure is therefore kept while a Retry of its pages runs, and goes once every page
 * answers or the attempt settles without a failure.
 */
export const combinedReadObservation = (reads: readonly ReadObservation[]): QueryFailureObservation => {
  const error = reads.find((read) => read.error !== null)?.error ?? null;
  let status: QueryStatus = 'pending';
  if (error !== null) {
    status = 'error';
  } else if (reads.length > 0 && reads.every((read) => read.status === 'success')) {
    status = 'success';
  }
  let fetchStatus: FetchStatus = 'idle';
  if (reads.some((read) => read.fetchStatus === 'fetching')) {
    fetchStatus = 'fetching';
  } else if (reads.some((read) => read.fetchStatus === 'paused')) {
    fetchStatus = 'paused';
  }
  return { error, fetchStatus, status };
};

/** Asks every page again and says whether all of them answered: a Retry that failed stays named. */
export const refetchAll = async (
  reads: readonly { readonly refetch: () => Promise<{ readonly error: Error | null }> }[],
): Promise<boolean> => {
  const results = await Promise.all(reads.map((read) => read.refetch()));
  return results.every((result) => result.error === null);
};
