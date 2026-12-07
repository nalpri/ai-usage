import type { FetchStatus } from '@tanstack/svelte-query';
import { askUntilReadEnds } from '../../../query/retained-failure.svelte';
import { createLazyModuleLoader, LazyModuleUnavailableError } from './lazy-module-loader';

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
  /** The view on screen: the previous one while the requested destination commits. */
  readonly shown: () => 'overview' | LazyDestinationView;
}): {
  readonly breakdown: Breakdown | undefined;
  /**
   * A view whose module failed to load, decided while the surface renders: the requested view first, else
   * the view on screen (a failed module there still blocks what the reader sees).
   */
  readonly failure: LazyDestinationView | null;
  /**
   * Asks every failed module the failure stands for again; settles when those loads end. Never a read. It
   * rejects with a `LazyModuleUnavailableError` when any of them failed again: a failed Retry for the region.
   */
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
  const moduleFailed = (view: 'overview' | LazyDestinationView): view is LazyDestinationView =>
    (view === 'breakdown' && breakdownFailed) || (view === 'sessions' && sessionsFailed);
  const failures = $derived.by((): readonly LazyDestinationView[] => {
    const views = [options.requested(), options.shown()].filter(moduleFailed);
    return [...new Set(views)];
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
      return failures[0] ?? null;
    },
    retry: async () => {
      const outcomes = await Promise.all(failures.map((view) => loaders[view].retry()));
      if (outcomes.includes('failed')) {
        throw new LazyModuleUnavailableError('A report view module did not load.');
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

/**
 * The read of the synthetic destination, answered by its e2e response fixture. A new request clears the
 * failure it replaces. A Retry keeps the failure until the read answers, so the refusal region and its
 * focused Retry stay one mounted element while a failure exists, and a Retry that fails again says so.
 * Must be created during component initialisation (its state is reactive).
 */
export const createSyntheticDestinationRead = (options: {
  /** Settles when the fixture answers the request, rejects when it refuses it. */
  readonly wait: () => Promise<void>;
  /** Receives every refusal; it reports only an unexpected one. */
  readonly reportFailure: (cause: unknown) => void;
}): {
  /** Asks a new request; `answered` runs only if it answers and is still the latest request. */
  readonly acquire: (answered: () => void) => Promise<void>;
  /** The refusal the region shows, or null. */
  readonly failure: string | null;
  readonly pending: boolean;
  /** Asks the refused request again, keeping the refusal until it answers; nothing without a refusal. */
  readonly retry: (answered: () => void) => Promise<void>;
  /** The owner is gone: no request settles into it any more. */
  readonly stop: () => void;
} => {
  let pending = $state(false);
  let refusal = $state<string | null>(null);
  let retryFailed = $state(false);
  let generation = 0;
  const ask = async (answered: () => void, retrying: boolean): Promise<void> => {
    const own = ++generation;
    pending = true;
    // A Retry drops only the "Retry failed" of the one before it: the refusal stays mounted, and a Retry that
    // fails again changes the announced text once more.
    retryFailed = false;
    if (!retrying) {
      refusal = null;
    }
    try {
      await options.wait();
      if (own === generation) {
        refusal = null;
        answered();
      }
    } catch (cause) {
      if (own === generation) {
        refusal = cause instanceof Error ? cause.message : 'The report request failed.';
        retryFailed = retrying;
      }
      options.reportFailure(cause);
    } finally {
      if (own === generation) {
        pending = false;
      }
    }
  };
  return {
    acquire: (answered) => ask(answered, false),
    get failure() {
      if (refusal === null) {
        return null;
      }
      return retryFailed ? `${refusal} Retry failed. Try again.` : refusal;
    },
    get pending() {
      return pending;
    },
    retry: (answered) => (refusal === null ? Promise.resolve() : ask(answered, true)),
    stop: () => {
      generation += 1;
    },
  };
};
