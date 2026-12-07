import { flushSync } from 'svelte';
import {
  createRetainedQueryFailure,
  createSurfaceRefusal,
  type QueryFailureObservation,
  reportSurfaceRead,
  type SurfaceRead,
} from './retained-failure.svelte';

/**
 * `reportSurfaceRead` over a query the test drives, outside a component (tests). Each `notify` hands the
 * helper a new observation object, as the query adapter does on every observer notification, even when
 * the error it carries is the same.
 */
export const mountSurfaceRead = (options: {
  readonly initial: QueryFailureObservation;
  readonly ownedByOwner: (failure: Error) => boolean;
  readonly ownerFailure: Error | null;
}) => {
  let observed = $state.raw(options.initial);
  let ownerFailure = $state.raw(options.ownerFailure);
  let refetches = 0;
  let reported: SurfaceRead | null = null;
  const refetch = (): Promise<void> => {
    refetches += 1;
    return Promise.resolve();
  };
  const dispose = $effect.root(() => {
    reported = reportSurfaceRead({
      ownedByOwner: options.ownedByOwner,
      ownerFailure: () => ownerFailure,
      query: () => ({ ...observed, refetch }),
      retry: () => Promise.resolve(),
    });
  });
  flushSync();
  return {
    dispose(): void {
      dispose();
      flushSync();
    },
    /** The query notified its observer with this observation. */
    notify(next: QueryFailureObservation): void {
      observed = { ...next };
      flushSync();
    },
    /** How many times the helper asked the query again. */
    get refetches(): number {
      return refetches;
    },
    get reported(): SurfaceRead | null {
      return reported;
    },
    setOwnerFailure(next: Error | null): void {
      ownerFailure = next;
      flushSync();
    },
  };
};

/** What the owner's region renders at one render: the failure it names and whether its Retry is busy. */
export interface SurfaceRender {
  /** Whether the read the last Retry asked is being fetched, as the region is told. */
  readonly fetching: boolean;
  /** Whether that read is being fetched, as its query says at that render. */
  readonly fetchingNow: boolean;
  readonly shown: Error | null;
}

/**
 * A kept report's surface over two queries the test drives, wired as the components are: `report-root`
 * keeps the bootstrap's failure and hands it to the owner with its fetch status; the owner's one region
 * names the first failing read; the destination hands the owner its own read once, when it is created,
 * after the owner's region. Every render of that region is recorded. After mounting, the reader has
 * pressed the region's Retry and that request has settled. `deliver` hands both queries their next
 * observation in one flush, in the order given.
 */
export const mountReportSurface = (options: {
  readonly bootstrap: QueryFailureObservation;
  readonly destination: QueryFailureObservation;
  readonly ownedByOwner: (failure: Error) => boolean;
  /** The read whose failure is shown when the reader presses Retry. */
  readonly retried: 'bootstrap' | 'destination';
}) => {
  let bootstrapObserved = $state.raw(options.bootstrap);
  let destinationObserved = $state.raw(options.destination);
  const renders: SurfaceRender[] = [];
  const refetch = (): Promise<void> => Promise.resolve();
  let retryShown: () => Promise<void> = refetch;
  const dispose = $effect.root(() => {
    const liveFailure = createRetainedQueryFailure(() => bootstrapObserved);
    // The owner.
    let destinationRead = $state.raw<SurfaceRead | null>(null);
    const refusal = createSurfaceRefusal(() => [
      [
        'bootstrap',
        {
          failure: liveFailure.current,
          fetching: bootstrapObserved.fetchStatus !== 'idle',
          retry: refetch,
        },
      ],
      ['destination', destinationRead],
    ]);
    retryShown = refusal.retry;
    // The region's template, which comes before the destination in the page.
    $effect.pre(() => {
      renders.push({
        fetching: refusal.fetching,
        fetchingNow: (options.retried === 'bootstrap' ? bootstrapObserved : destinationObserved).fetchStatus !== 'idle',
        shown: refusal.shown?.failure ?? null,
      });
    });
    // The destination.
    destinationRead = reportSurfaceRead({
      ownedByOwner: options.ownedByOwner,
      ownerFailure: () => liveFailure.current,
      query: () => ({ ...destinationObserved, refetch }),
      retry: refetch,
    });
  });
  flushSync();
  retryShown().catch(() => undefined);
  flushSync();
  return {
    /** Hands both queries their next observation in one flush; a query left out does not change. */
    deliver(
      next: {
        readonly bootstrap?: QueryFailureObservation | undefined;
        readonly destination?: QueryFailureObservation | undefined;
      },
      order: 'bootstrap first' | 'destination first',
    ): void {
      renders.length = 0;
      const setBootstrap = () => {
        if (next.bootstrap) {
          bootstrapObserved = { ...next.bootstrap };
        }
      };
      const setDestination = () => {
        if (next.destination) {
          destinationObserved = { ...next.destination };
        }
      };
      if (order === 'bootstrap first') {
        setBootstrap();
        setDestination();
      } else {
        setDestination();
        setBootstrap();
      }
      flushSync();
    },
    dispose(): void {
      dispose();
      flushSync();
    },
    /** The renders of the region since the last `deliver` (or since mounting). */
    get renders(): readonly SurfaceRender[] {
      return renders;
    },
  };
};
