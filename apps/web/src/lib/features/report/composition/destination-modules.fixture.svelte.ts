import { flushSync } from 'svelte';
import {
  createRetainedQueryFailure,
  createSurfaceRefusal,
  type QueryFailureObservation,
  reportSurfaceRead,
} from '../../../query/retained-failure.svelte';
import { createDestinationModules, destinationReadRetry } from './destination-modules.svelte';

/** What a kept report renders at one render: the refusal region's failure, and the module failure. */
export interface DestinationSurfaceRender {
  readonly module: 'breakdown' | 'sessions' | null;
  readonly refusal: Error | null;
}

/**
 * A live report surface over a bootstrap, a destination read and the destination's lazy module, wired as
 * the components are (tests): the owner's one refusal region over the bootstrap and the destination read
 * (`createSurfaceRefusal`), the destination's data Retry (`destinationReadRetry`) and its modules
 * (`createDestinationModules`), with the reader on Analysis. Every render records what both regions show;
 * every load of the module and every request of a read is counted.
 */
export const mountDestinationSurface = async (options: {
  readonly bootstrap: Error | null;
  readonly destination: Error | null;
  readonly module: 'failed' | 'keeps failing' | 'loaded';
}) => {
  const bootstrapObserved = $state.raw<QueryFailureObservation>(
    options.bootstrap
      ? { error: options.bootstrap, fetchStatus: 'idle', status: 'error' }
      : { error: null, fetchStatus: 'idle', status: 'success' },
  );
  const destinationObserved = $state.raw<QueryFailureObservation>(
    options.destination
      ? { error: options.destination, fetchStatus: 'idle', status: 'error' }
      : { error: null, fetchStatus: 'idle', status: 'success' },
  );
  const asked = { bootstrap: 0, destination: 0, module: 0 };
  let failuresLeft = { failed: 1, 'keeps failing': Number.POSITIVE_INFINITY, loaded: 0 }[options.module];
  const renders: DestinationSurfaceRender[] = [];
  let mounted = true;
  let surface:
    | {
        readonly modules: ReturnType<typeof createDestinationModules<string, string>>;
        readonly refusal: ReturnType<typeof createSurfaceRefusal<'bootstrap' | 'destination'>>;
      }
    | undefined;
  const dispose = $effect.root(() => {
    const bootstrapFailure = createRetainedQueryFailure(() => bootstrapObserved);
    const destinationQuery = () => ({
      ...destinationObserved,
      refetch: () => {
        asked.destination += 1;
        return Promise.resolve({ fetchStatus: 'idle' as const });
      },
    });
    const modules = createDestinationModules({
      breakdown: () => {
        asked.module += 1;
        if (failuresLeft > 0) {
          failuresLeft -= 1;
          return Promise.reject(new Error('the breakdown module failed to load'));
        }
        return Promise.resolve('breakdown module');
      },
      requested: () => 'breakdown',
      sessions: () => Promise.resolve('sessions module'),
    });
    const destinationRead = reportSurfaceRead({
      ownedByOwner: () => false,
      ownerFailure: () => bootstrapFailure.current,
      query: destinationQuery,
      retry: () => destinationReadRetry(destinationQuery, () => mounted)(),
    });
    const refusal = createSurfaceRefusal(() => [
      [
        'bootstrap',
        {
          failure: bootstrapFailure.current,
          retry: () => {
            asked.bootstrap += 1;
            return Promise.resolve();
          },
        },
      ],
      ['destination', destinationRead],
    ]);
    $effect.pre(() => {
      renders.push({ module: modules.failure, refusal: refusal.shown?.failure ?? null });
    });
    surface = { modules, refusal };
  });
  flushSync();
  // The module the reader asked for has been asked once and has settled.
  await Promise.resolve();
  await Promise.resolve();
  flushSync();
  const current = (): NonNullable<typeof surface> => {
    if (!surface) {
      throw new Error('The surface did not mount.');
    }
    return surface;
  };
  return {
    /** How many times each read and the module were asked since mounting. */
    get asked(): Readonly<typeof asked> {
      return { ...asked };
    },
    dispose(): void {
      mounted = false;
      dispose();
      flushSync();
    },
    get loadedBreakdown(): string | undefined {
      return current().modules.breakdown;
    },
    /** The renders since the last press (or since mounting). */
    get renders(): readonly DestinationSurfaceRender[] {
      return renders;
    },
    /** What both regions show now. */
    get shown(): DestinationSurfaceRender {
      return { module: current().modules.failure, refusal: current().refusal.shown?.failure ?? null };
    },
    /** The reader presses the Retry of that region, if it is shown; resolves once its request has settled. */
    async press(region: 'module' | 'refusal'): Promise<boolean> {
      const { modules, refusal } = current();
      const shown = region === 'module' ? modules.failure !== null : refusal.shown !== null;
      if (!shown) {
        return false;
      }
      renders.length = 0;
      await (region === 'module' ? modules.retry() : refusal.retry());
      flushSync();
      return true;
    },
  };
};
