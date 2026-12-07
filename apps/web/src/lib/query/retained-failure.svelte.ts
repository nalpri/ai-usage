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

/** One read of a surface: its failure as the surface keeps it, whether it is being fetched, and its Retry. */
export interface SurfaceRead {
  readonly failure: Error | null;
  readonly fetching: boolean;
  readonly retry: () => Promise<void>;
}

/** The failing read a surface shows in its one refusal region, and which of its reads that is. */
export interface SurfaceFailure<Source extends string> {
  readonly failure: Error;
  readonly read: SurfaceRead;
  readonly source: Source;
}

/**
 * The one failure a surface shows. Its reads are listed so that each depends on the ones before it (a
 * report destination reads its bootstrap first), and the first failing read is the one to name and to
 * ask again. A later read that was already past the earlier one can still fail on its own after the
 * earlier one failed, but asking it again starts by reading the earlier one: a report destination reads
 * its bootstrap, which is stale after a failed refresh, and meets that failure again while it lasts. Its
 * Retry can answer only once the earlier read does, so the earlier read's Retry is the one to offer. Each
 * read keeps its own latest failure (`retainedQueryFailure`).
 */
export const currentSurfaceFailure = <Source extends string>(
  reads: readonly (readonly [Source, SurfaceRead | null])[],
): SurfaceFailure<Source> | null => {
  for (const [source, read] of reads) {
    if (read?.failure) {
      return { failure: read.failure, read, source };
    }
  }
  return null;
};

/**
 * The one refusal region of a surface: the failure it shows (`currentSurfaceFailure` over its reads), its
 * Retry, and whether the read that Retry last asked is being fetched now. Everything it renders is read
 * from the reads during render, so a flush that changes several reads at once renders their new state
 * once, never a state between them. It must be created during component initialisation.
 */
export const createSurfaceRefusal = <Source extends string>(
  reads: () => readonly (readonly [Source, SurfaceRead | null])[],
): {
  readonly fetching: boolean;
  readonly retry: () => Promise<void>;
  readonly shown: SurfaceFailure<Source> | null;
} => {
  const shown = $derived(currentSurfaceFailure(reads()));
  let retried = $state<Source | null>(null);
  return {
    get fetching() {
      return reads().some(([source, read]) => source === retried && read?.fetching === true);
    },
    retry: async () => {
      const current = shown;
      if (current === null) {
        return;
      }
      retried = current.source;
      await current.read.retry();
    },
    get shown() {
      return shown;
    },
  };
};

/**
 * The read of a component's query, for the surface that shows its failure: its retained failure, whether
 * it is being fetched, and its Retry. The surface keeps the object it is handed once; each field reads the
 * query when the surface renders, so no effect stands between a notification and what the surface shows.
 * A failure the owner of the surface already shows as its own read's (`ownedByOwner`) is left to it, and
 * the query is asked again once that owner's read answers. It must be created during component
 * initialisation.
 */
export const reportSurfaceRead = (options: {
  readonly ownedByOwner: (failure: Error) => boolean;
  readonly ownerFailure: () => Error | null;
  readonly query: () => QueryFailureObservation & { readonly refetch: () => Promise<unknown> };
  readonly retry: () => Promise<void>;
}): SurfaceRead => {
  const retained = createRetainedQueryFailure(options.query);
  // A boolean, so the effect runs when the owner answers and not on every notification of the query:
  // a second refetch would cancel the acquisition the first one started. The effect only starts work.
  const ownerAnswered = $derived.by(() => {
    const { error } = options.query();
    return error !== null && options.ownedByOwner(error) && options.ownerFailure() === null;
  });
  $effect(() => {
    if (ownerAnswered) {
      untrack(() => options.query().refetch());
    }
  });
  return {
    get failure() {
      const failure = retained.current;
      return failure === null || options.ownedByOwner(failure) ? null : failure;
    },
    get fetching() {
      return options.query().fetchStatus !== 'idle';
    },
    retry: options.retry,
  };
};
