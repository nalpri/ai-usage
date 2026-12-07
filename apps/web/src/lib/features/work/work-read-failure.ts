import type { FetchStatus, QueryStatus } from '@tanstack/svelte-query';
import { askUntilReadEnds, type QueryFailureObservation } from '../../query/retained-failure.svelte';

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

/**
 * The Retry of a Work read (one query or every page of one): asks each again and says whether all of
 * them answered, so a Retry that failed stays named. A request already in flight (a focus refresh, a
 * publication) is joined, never cancelled and sent again; when a publication cancels the joined
 * request and asks again, the new request is joined too (`askUntilReadEnds`), so the Retry neither
 * says it failed nor stops being busy while its read is still being asked. `mounted` says whether
 * the component that owns the queries is still there: once it is gone the Retry stops waiting and
 * reports that the read did not answer.
 */
export const refetchAll = async (
  reads: readonly {
    readonly refetch: (options: {
      readonly cancelRefetch: false;
    }) => Promise<{ readonly error: Error | null; readonly fetchStatus: FetchStatus }>;
  }[],
  mounted: () => boolean,
): Promise<boolean> => {
  const results = await Promise.all(
    reads.map((read) => {
      const join = () => read.refetch({ cancelRefetch: false });
      return askUntilReadEnds(join, join, mounted);
    }),
  );
  return results.every((result) => result.error === null && result.fetchStatus === 'idle');
};
