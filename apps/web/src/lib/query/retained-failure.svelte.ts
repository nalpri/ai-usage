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

/** A retained failure and the key of the read that failed. */
export interface KeyedQueryFailure {
  readonly error: Error;
  readonly key: unknown;
}

/** Whether two keys name the same request: the one comparison a kept failure and its observed read go through. */
const sameRead = (failed: unknown, observed: unknown): boolean => Object.is(failed, observed);

/**
 * `retainedQueryFailure` for a read whose key can change (the task a detail pane reads): a failure is
 * kept only while the key that failed is observed, so one key's failure is never shown while another
 * key is being read.
 */
export const retainedQueryFailureFor = (
  previous: KeyedQueryFailure | null,
  key: unknown,
  observed: QueryFailureObservation,
): KeyedQueryFailure | null => {
  const sameKey = previous !== null && sameRead(previous.key, key);
  const error = retainedQueryFailure(sameKey ? previous.error : null, observed);
  if (error === null) {
    return null;
  }
  return sameKey && previous.error === error ? previous : { error, key };
};

/**
 * The failure a server prefetch met for one request, as the page keeps it once the browser observes a
 * request: shown only while that same request is observed (compared as `retainedQueryFailureFor`
 * compares keys) and the browser read of it is still pending, with neither an answer nor a failure of its
 * own. Dropped otherwise, for good: feed the result back as `kept`, so a request the browser has read, or
 * one it left, never shows the server's failure again. A pending request without it says it is being read.
 */
export const retainedServerFailureFor = <Failure extends { readonly request: unknown }>(
  kept: Failure | null,
  observedRequest: unknown,
  browser: QueryStatus,
): Failure | null => (kept !== null && sameRead(kept.request, observedRequest) && browser === 'pending' ? kept : null);

/**
 * `retainedQueryFailure` over a live query result, for a component to read as `.current`. It must be
 * created during component initialisation: an effect records every failure as it happens, whether
 * or not the component reads `.current` at that moment (a short-circuited template condition would
 * otherwise never see it). `key` names the read observed when its key can change
 * (`retainedQueryFailureFor`); without it the query keeps one key.
 */
export const createRetainedQueryFailure = (
  observe: () => QueryFailureObservation,
  key: () => unknown = () => undefined,
): { readonly current: Error | null } => {
  let retained = $state.raw<KeyedQueryFailure | null>(null);
  $effect.pre(() => {
    const observed = observe();
    retained = retainedQueryFailureFor(
      untrack(() => retained),
      key(),
      { error: observed.error, fetchStatus: observed.fetchStatus, status: observed.status },
    );
  });
  return {
    get current() {
      return retainedQueryFailureFor(retained, key(), observe())?.error ?? null;
    },
  };
};

/**
 * Asks a read again and settles once that read has ended, so a Retry is busy exactly as long as its
 * own request: no effect has to watch the fetch status for it. A request that joins a fetch already
 * running receives that fetch's promise, and when a publication cancels that fetch (silently, as the
 * query has data) and asks again, the promise settles while the read is still being fetched. The read is
 * then joined again until a request ends with the read idle. `ask` is the first request (it may join or
 * start one); `join` must only join. Both resolve with the observer's result after their fetch.
 * `mounted` says whether the component that owns the observer is still there. Once it is gone the
 * observer has no listener, and svelte-query's optimistic result reports a stale query as being fetched
 * while nothing is, so a join would start a new request: the loop ends instead, and nothing waits on
 * that Retry any more. It resolves with the last result received: the one the read ended with, unless
 * the owner left first.
 */
export const askUntilReadEnds = async <Result extends { readonly fetchStatus: FetchStatus }>(
  ask: () => Promise<Result>,
  join: () => Promise<Result>,
  mounted: () => boolean,
): Promise<Result> => {
  let result = await ask();
  while (mounted() && result.fetchStatus !== 'idle') {
    result = await join();
  }
  return result;
};

/**
 * One read of a surface: its failure as the surface keeps it, and its Retry, which settles once the read
 * it asked has ended (`askUntilReadEnds`).
 */
export interface SurfaceRead {
  readonly failure: Error | null;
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
 * The one refusal region of a surface: the failure it shows (`currentSurfaceFailure` over its reads) and its
 * Retry, which asks the read named when it is pressed. Everything it renders is read from the reads during
 * render, so a flush that changes several reads at once renders their new state once, never a state
 * between them. It must be created during component initialisation.
 */
export const createSurfaceRefusal = <Source extends string>(
  reads: () => readonly (readonly [Source, SurfaceRead | null])[],
): {
  readonly retry: () => Promise<void>;
  readonly shown: SurfaceFailure<Source> | null;
} => {
  const shown = $derived(currentSurfaceFailure(reads()));
  return {
    retry: async () => {
      await shown?.read.retry();
    },
    get shown() {
      return shown;
    },
  };
};

/**
 * The read of a component's query, for the surface that shows its failure: its retained failure and its
 * Retry. The surface keeps the object it is handed once; its failure reads the query when the surface
 * renders, so no effect stands between a notification and what the surface shows.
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
    retry: options.retry,
  };
};
