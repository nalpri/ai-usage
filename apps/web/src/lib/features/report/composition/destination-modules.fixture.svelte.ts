import { flushSync } from 'svelte';
import {
  createRetainedQueryFailure,
  createSurfaceRefusal,
  type QueryFailureObservation,
  reportSurfaceRead,
} from '../../../query/retained-failure.svelte';
import { askUnavailableRegionRetry, unavailableRegionStatus } from '../../shell/unavailable-region-retry';
import {
  createDestinationModules,
  createSyntheticDestinationRead,
  destinationReadRetry,
} from './destination-modules.svelte';

/** What a kept report renders at one render: the refusal region's failure, and the module failure. */
export interface DestinationSurfaceRender {
  readonly module: 'breakdown' | 'sessions' | null;
  readonly refusal: Error | null;
}

/** The label of the module failure region, as the report presentation names it. */
const MODULE_REGION_LABEL = 'Report view';

/**
 * The reader presses the module failure region's Retry, through the region's own Retry seam; returns what
 * the region announces once the Retry settled.
 */
const pressModuleRegion = async (retry: () => Promise<void>): Promise<string> =>
  unavailableRegionStatus(MODULE_REGION_LABEL, (await askUnavailableRegionRetry(retry)) === 'failed');

/** The view the reader asked for, and the view on screen until the asked one commits. */
export interface DestinationSurfaceView {
  readonly requested: 'overview' | 'breakdown' | 'sessions';
  readonly shown: 'overview' | 'breakdown' | 'sessions';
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
  /** The Sessions module: loaded unless it fails to load at every attempt. */
  readonly sessionsModule?: 'keeps failing' | 'loaded';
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
  let askedSessions = 0;
  // The view the reader asked for and the view on screen: they differ while a destination commits.
  let view = $state<DestinationSurfaceView>({ requested: 'breakdown', shown: 'breakdown' });
  const renders: DestinationSurfaceRender[] = [];
  let mounted = true;
  let announced: string | null = null;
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
      requested: () => view.requested,
      sessions: () => {
        askedSessions += 1;
        return options.sessionsModule === 'keeps failing'
          ? Promise.reject(new Error('the sessions module failed to load'))
          : Promise.resolve('sessions module');
      },
      shown: () => view.shown,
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
    /** What the module failure region announced after its last Retry, or null before any. */
    get announced(): string | null {
      return announced;
    },
    /** How many times each read and the module were asked since mounting. */
    get asked(): Readonly<typeof asked> {
      return { ...asked };
    },
    /** How many times the Sessions module was asked since mounting. */
    get askedSessions(): number {
      return askedSessions;
    },
    dispose(): void {
      mounted = false;
      dispose();
      flushSync();
    },
    get loadedBreakdown(): string | undefined {
      return current().modules.breakdown;
    },
    /** The reader asks a view while `shown` is still on screen; resolves once the asked module settled. */
    async navigate(next: DestinationSurfaceView): Promise<void> {
      view = next;
      flushSync();
      await Promise.resolve();
      await Promise.resolve();
      flushSync();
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
      if (region === 'module') {
        announced = await pressModuleRegion(modules.retry);
      } else {
        await refusal.retry();
      }
      flushSync();
      return true;
    },
  };
};

/** What the synthetic destination's refusal region shows at one render, and whether its Retry is busy. */
export interface SyntheticReadRender {
  readonly failure: string | null;
  /** The module failure region, shown beside the refusal region. */
  readonly module: 'breakdown' | 'sessions' | null;
  readonly pending: boolean;
}

/**
 * The synthetic destination's read over its response fixture, wired as the component wires it (tests): the
 * first request is refused, then every answer is the next one of `answers`. `hold` keeps the next request
 * in flight until `release`. The reader is on Analysis, whose module loads unless it keeps failing. Every
 * render records the refusal region's text, its busy state and the module failure region.
 */
export const mountSyntheticDestinationRead = async (options: {
  readonly answers: readonly ('answer' | 'refuse')[];
  readonly module?: 'keeps failing' | 'loaded';
}) => {
  const refusal = new Error('The report request is temporarily unavailable.');
  const answers = ['refuse', ...options.answers];
  let held: (() => void) | undefined;
  let holdNext = false;
  let asked = 0;
  let rendered = 0;
  const reported: unknown[] = [];
  const renders: SyntheticReadRender[] = [];
  let read: ReturnType<typeof createSyntheticDestinationRead> | undefined;
  let modules: ReturnType<typeof createDestinationModules<string, string>> | undefined;
  const dispose = $effect.root(() => {
    const createdModules = createDestinationModules({
      breakdown: () =>
        options.module === 'keeps failing'
          ? Promise.reject(new Error('the breakdown module failed to load'))
          : Promise.resolve('breakdown module'),
      requested: () => 'breakdown',
      sessions: () => Promise.resolve('sessions module'),
      shown: () => 'breakdown',
    });
    const created = createSyntheticDestinationRead({
      reportFailure: (cause) => {
        reported.push(cause);
      },
      wait: async () => {
        const answer = answers[asked] ?? 'answer';
        asked += 1;
        if (holdNext) {
          holdNext = false;
          await new Promise<void>((resolve) => {
            held = resolve;
          });
        }
        if (answer === 'refuse') {
          throw refusal;
        }
      },
    });
    $effect.pre(() => {
      renders.push({ failure: created.failure, module: createdModules.failure, pending: created.pending });
    });
    read = created;
    modules = createdModules;
  });
  const current = (): ReturnType<typeof createSyntheticDestinationRead> => {
    if (!read) {
      throw new Error('The read did not mount.');
    }
    return read;
  };
  const settle = async (): Promise<void> => {
    for (let turn = 0; turn < 4; turn += 1) {
      await Promise.resolve();
    }
    flushSync();
  };
  flushSync();
  await current().acquire(() => {
    rendered += 1;
  });
  flushSync();
  // The module the reader asked for has been asked once and has settled.
  await settle();
  return {
    get asked(): number {
      return asked;
    },
    dispose(): void {
      dispose();
      flushSync();
    },
    /** The next request stays in flight until `release`. */
    hold(): void {
      holdNext = true;
    },
    /** How many answered requests rendered their search. */
    get rendered(): number {
      return rendered;
    },
    /** Lets the held request settle; resolves once it has. */
    async release(): Promise<void> {
      held?.();
      held = undefined;
      await settle();
    },
    /** The renders since the last press. */
    get renders(): readonly SyntheticReadRender[] {
      return renders;
    },
    /** Every refusal the read handed to the report path. */
    get reported(): readonly unknown[] {
      return reported;
    },
    /** The reader presses the refusal region's Retry; `settled` is its request, which settles when it does. */
    async press(): Promise<{ readonly settled: Promise<void> }> {
      renders.length = 0;
      const request = current().retry(() => {
        rendered += 1;
      });
      await settle();
      return { settled: request };
    },
    /** The reader presses the module failure region's Retry; returns what the region announces. */
    async pressModule(): Promise<string> {
      renders.length = 0;
      const announced = await pressModuleRegion(() => modules?.retry() ?? Promise.resolve());
      flushSync();
      return announced;
    },
    get shown(): SyntheticReadRender {
      return { failure: current().failure, module: modules?.failure ?? null, pending: current().pending };
    },
  };
};
