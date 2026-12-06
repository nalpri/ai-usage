import { flushSync } from 'svelte';
import { type QueryFailureObservation, reportSurfaceRead, type SurfaceRead } from './retained-failure.svelte';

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
    reportSurfaceRead({
      ownedByOwner: options.ownedByOwner,
      ownerFailure: () => ownerFailure,
      query: () => ({ ...observed, refetch }),
      report: (read) => {
        reported = read;
      },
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
