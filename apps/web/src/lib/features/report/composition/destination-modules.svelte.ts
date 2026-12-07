import type { FetchStatus } from '@tanstack/svelte-query';
import { askUntilReadEnds } from '../../../query/retained-failure.svelte';
import { createLazyModuleLoader } from './lazy-module-loader';

/** A report destination whose view is a lazily loaded module. */
export type LazyDestinationView = 'breakdown' | 'sessions';

/**
 * The lazily loaded views of a report destination. A module that failed to load is a failure of its own:
 * the surface shows it, beside any read failure, with a Retry that asks that module again and nothing
 * else. It must be created during component initialisation (its effect starts the requested module).
 */
export const createDestinationModules = <Breakdown, Sessions>(options: {
  readonly breakdown: () => Promise<Breakdown>;
  /** The view the reader asked for; its module starts loading as soon as it is asked. */
  readonly requested: () => 'overview' | LazyDestinationView;
  readonly sessions: () => Promise<Sessions>;
}): {
  readonly breakdown: Breakdown | undefined;
  /** The requested view when its module failed to load, decided while the surface renders. */
  readonly failure: LazyDestinationView | null;
  /** Asks the module of the failure shown again; settles when that load ends. It never asks a read. */
  readonly retry: () => Promise<void>;
  readonly sessions: Sessions | undefined;
} => {
  let breakdown = $state<Breakdown>();
  let sessions = $state<Sessions>();
  let breakdownFailed = $state(false);
  let sessionsFailed = $state(false);
  const loaders = {
    breakdown: createLazyModuleLoader({
      importModule: options.breakdown,
      // A failure stays while its module is asked again, so its region and focused Retry stay mounted.
      onFailureChange: (failed) => {
        if (failed) {
          breakdownFailed = true;
        }
      },
      onLoaded: (module) => {
        breakdown = module;
        breakdownFailed = false;
      },
    }),
    sessions: createLazyModuleLoader({
      importModule: options.sessions,
      // A failure stays while its module is asked again, so its region and focused Retry stay mounted.
      onFailureChange: (failed) => {
        if (failed) {
          sessionsFailed = true;
        }
      },
      onLoaded: (module) => {
        sessions = module;
        sessionsFailed = false;
      },
    }),
  };
  const failure = $derived.by((): LazyDestinationView | null => {
    const requested = options.requested();
    if (requested === 'breakdown') {
      return breakdownFailed ? 'breakdown' : null;
    }
    if (requested === 'sessions') {
      return sessionsFailed ? 'sessions' : null;
    }
    return null;
  });
  $effect(() => {
    const requested = options.requested();
    if (requested === 'breakdown' && breakdown === undefined) {
      loaders.breakdown.start();
    } else if (requested === 'sessions' && sessions === undefined) {
      loaders.sessions.start();
    }
  });
  return {
    get breakdown() {
      return breakdown;
    },
    get failure() {
      return failure;
    },
    retry: async () => {
      const view = failure;
      if (view !== null) {
        await loaders[view].retry();
      }
    },
    get sessions() {
      return sessions;
    },
  };
};

interface RefetchableRead {
  readonly refetch: (options?: {
    readonly cancelRefetch?: boolean;
    readonly throwOnError?: boolean;
  }) => Promise<{ readonly fetchStatus: FetchStatus }>;
}

/**
 * The data Retry of a live report destination: it always asks the destination's read, the read the refusal
 * region names, whatever the state of its modules (they have their own Retry). Without `throwOnError` it
 * settles once that read has ended (`askUntilReadEnds`), so the Retry is busy exactly as long as its own
 * request, and it stops asking once its destination is gone (`mounted`).
 */
export const destinationReadRetry =
  (read: () => RefetchableRead, mounted: () => boolean) =>
  async (throwOnError = false): Promise<void> => {
    if (throwOnError) {
      await read().refetch({ throwOnError });
      return;
    }
    await askUntilReadEnds(
      () => read().refetch(),
      () => read().refetch({ cancelRefetch: false }),
      mounted,
    );
  };
