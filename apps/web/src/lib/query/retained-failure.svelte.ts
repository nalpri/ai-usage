import type { FetchStatus, QueryStatus } from '@tanstack/svelte-query';
import { untrack } from 'svelte';

export interface QueryFailureObservation {
  readonly error: Error | null;
  readonly fetchStatus: FetchStatus;
  readonly status: QueryStatus;
}

/**
 * The failure a surface keeps showing. Query clears the error of a query without data as soon as it
 * asks again, so a surface that keys on `error` would drop the failure and its focused Retry during
 * the new attempt and come back, if it fails again, as a fresh region that never says the retry
 * failed. The last failure therefore stays while an attempt runs or waits for the network, and goes
 * once an answer succeeds or the attempt settles without one.
 */
export const retainedQueryFailure = (previous: Error | null, observed: QueryFailureObservation): Error | null => {
  if (observed.error !== null) {
    return observed.error;
  }
  if (observed.status === 'success' || observed.fetchStatus === 'idle') {
    return null;
  }
  return previous;
};

/**
 * `retainedQueryFailure` over a live query result, for a component to read as `.current`. It must be
 * created during component initialisation: an effect records every failure as it happens, whether
 * or not the component reads `.current` at that moment (a short-circuited template condition would
 * otherwise never see it).
 */
export const createRetainedQueryFailure = (
  observe: () => QueryFailureObservation,
): { readonly current: Error | null } => {
  let retained = $state<Error | null>(null);
  $effect.pre(() => {
    const observed = observe();
    const next = retainedQueryFailure(
      untrack(() => retained),
      { error: observed.error, fetchStatus: observed.fetchStatus, status: observed.status },
    );
    retained = next;
  });
  return {
    get current() {
      return retainedQueryFailure(retained, observe());
    },
  };
};
