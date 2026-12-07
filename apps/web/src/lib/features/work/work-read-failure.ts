import type { FetchStatus, QueryCache, QueryClient, QueryKey, QueryStatus } from '@tanstack/svelte-query';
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

/** A read a Work surface observes, named by its query key (the options it observes it with). */
export interface ObservedRead {
  readonly queryKey: QueryKey;
}

/** Where the reads a surface observes now stand, as one read: the turn `askUntilReadEnds` inspects. */
interface ObservedReadsTurn {
  readonly answered: boolean;
  readonly fetchStatus: FetchStatus;
}

const observedQueries = (cache: QueryCache, observed: () => readonly ObservedRead[]) =>
  observed().map((read) => cache.find({ exact: true, queryKey: read.queryKey }));

/**
 * The reads observed now, read from the query cache: being fetched while any of them is, answered when
 * each is there and holds no error. The cache, not the component's query results or observers, because a
 * list of pages (`createQueries`) replaces its observers whenever its options change, so only a query key
 * names a read for the whole Retry.
 */
const observedReadsTurn = (cache: QueryCache, observed: () => readonly ObservedRead[]): ObservedReadsTurn => {
  const queries = observedQueries(cache, observed);
  return {
    answered: queries.every((query) => query !== undefined && query.state.error === null),
    fetchStatus: queries.some((query) => query !== undefined && query.state.fetchStatus !== 'idle')
      ? 'fetching'
      : 'idle',
  };
};

/**
 * The observed reads once a look finds every one idle, or once the owner has left. It subscribes first
 * and keeps that one subscription until it settles, so a change of a read after the subscription (a
 * request starts or ends, an observer comes or goes) is not lost. Its first look, scheduled when the wait
 * starts, sees an answer that landed after the ask and before the subscription, which no cache event
 * then reports. Looks are not taken inside a cache notification: each change schedules one look on a
 * timer (`setTimeout(…, 0)`, one pending at a time), so a read the surface names in place of another,
 * whose observer is moved or built a microtask later, is waited for rather than seen idle or missing.
 */
const observedReadsIdle = (
  cache: QueryCache,
  observed: () => readonly ObservedRead[],
  owner: AbortSignal,
): Promise<ObservedReadsTurn> =>
  new Promise((resolve) => {
    let look: ReturnType<typeof setTimeout> | undefined;
    const settle = () => {
      clearTimeout(look);
      unsubscribe();
      owner.removeEventListener('abort', settle);
      resolve(observedReadsTurn(cache, observed));
    };
    const inspect = () => {
      look = undefined;
      if (observedReadsTurn(cache, observed).fetchStatus === 'idle') {
        settle();
      }
    };
    const scheduleLook = () => {
      look ??= setTimeout(inspect, 0);
    };
    const unsubscribe = cache.subscribe(scheduleLook);
    if (owner.aborted) {
      settle();
      return;
    }
    owner.addEventListener('abort', settle, { once: true });
    scheduleLook();
  });

/**
 * The Retry of a Work surface (one query or every page of one), and the rule it follows: it works on the
 * reads the surface observes now (`observed`, read again at every turn), never on a list captured when it
 * was pressed, so a page the surface stopped observing is never asked or joined again and a page it
 * started observing is waited for. It asks each observed read once: a read already being fetched (a focus
 * refresh, a publication) is joined, never cancelled and asked again. It is busy while any observed read
 * is being fetched, and ends once a look finds every one idle, saying whether none holds an error; it
 * never sends a request after that first ask, it only waits. When no observed read is in the cache yet,
 * the ask asks nothing and decides at once, with no wait: not answered. It also ends, as not answered,
 * once `owner` aborts (the surface that holds the queries is gone). One loop: `askUntilReadEnds`, over
 * the observed reads seen as one read.
 */
export const refetchAll = async (
  client: Pick<QueryClient, 'getQueryCache'>,
  observed: () => readonly ObservedRead[],
  owner: AbortSignal,
): Promise<boolean> => {
  const cache = client.getQueryCache();
  const ask = () => {
    for (const query of observedQueries(cache, observed)) {
      query?.fetch(undefined, { cancelRefetch: false }).catch(() => undefined);
    }
    return Promise.resolve(observedReadsTurn(cache, observed));
  };
  const join = () => observedReadsIdle(cache, observed, owner);
  const ended = await askUntilReadEnds(ask, join, () => !owner.aborted);
  return !owner.aborted && ended.fetchStatus === 'idle' && ended.answered;
};
