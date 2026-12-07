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

/** What the owner's region renders at one render: the failure it names. */
export interface SurfaceRender {
  readonly shown: Error | null;
}

/** Which read a press of the region's Retry asked again. */
export type SurfaceReadSource = 'bootstrap' | 'destination';

/**
 * A kept report's surface over two queries the test drives, wired as the components are: `report-root`
 * keeps the bootstrap's failure and hands it to the owner; the owner's one region
 * names the first failing read; the destination hands the owner its own read once, when it is created,
 * after the owner's region. Every render of that region is recorded, and each read's Retry records its
 * source. `retryShown` presses the region's Retry and waits for it to settle; `deliver` hands both
 * queries their next observation in one flush, in the order given.
 */
export const mountReportSurface = (options: {
  readonly bootstrap: QueryFailureObservation;
  readonly destination: QueryFailureObservation;
  readonly ownedByOwner: (failure: Error) => boolean;
}) => {
  let bootstrapObserved = $state.raw(options.bootstrap);
  let destinationObserved = $state.raw(options.destination);
  const renders: SurfaceRender[] = [];
  const refetch = (): Promise<void> => Promise.resolve();
  const retried: SurfaceReadSource[] = [];
  const retryOf = (source: SurfaceReadSource) => (): Promise<void> => {
    retried.push(source);
    return Promise.resolve();
  };
  let retryShown: () => Promise<void> = refetch;
  const dispose = $effect.root(() => {
    const liveFailure = createRetainedQueryFailure(() => bootstrapObserved);
    // The owner.
    let destinationRead = $state.raw<SurfaceRead | null>(null);
    const refusal = createSurfaceRefusal(() => [
      ['bootstrap', { failure: liveFailure.current, retry: retryOf('bootstrap') }],
      ['destination', destinationRead],
    ]);
    retryShown = refusal.retry;
    // The region's template, which comes before the destination in the page.
    $effect.pre(() => {
      renders.push({ shown: refusal.shown?.failure ?? null });
    });
    // The destination.
    destinationRead = reportSurfaceRead({
      ownedByOwner: options.ownedByOwner,
      ownerFailure: () => liveFailure.current,
      query: () => ({ ...destinationObserved, refetch }),
      retry: retryOf('destination'),
    });
  });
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
    /** The sources the region's Retry asked, in order. */
    get retried(): readonly SurfaceReadSource[] {
      return retried;
    },
    /** The reader presses the region's Retry; resolves once that request has settled. */
    async retryShown(): Promise<void> {
      await retryShown();
      flushSync();
    },
  };
};
