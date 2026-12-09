/**
 * The lifecycle of the worker processes one engine service started (delegation jobs, review
 * attempts): a start in flight is held so shutdown waits for it, a launched worker is tracked until
 * its end is recorded, and shutdown terminates every tracked worker and waits for each end. What a
 * family records for an outcome, how it terminates one run, and what it marks lost afterwards stay
 * in that family. Promise-hosted, like both services (plan 145, DD-6).
 */

/** What tracking needs of a launch: the promise of its outcome. */
export interface WorkerLaunch<Outcome> {
  readonly outcome: Promise<Outcome>;
}

export interface TrackedWorkerEnd<Outcome> {
  /**
   * Runs once the run left `live()`, before its end counts as settled. A failure here is not
   * reported to `onError`: the end's promise rejects with it, and `settle` and `stopAll` with it.
   */
  readonly afterRemove?: () => Promise<void>;
  /**
   * Records the end. `stopping` is read at the instant the outcome resolved, so an outcome that
   * arrived after shutdown began knows the stop may have caused it.
   */
  readonly onEnd: (outcome: Outcome, context: { readonly stopping: boolean }) => Promise<void>;
  /** Reports an outcome that rejected or an `onEnd` that threw; the run is removed all the same. */
  readonly onError: (error: unknown) => void;
}

export interface TrackedWorkerRuns<Outcome, Launch extends WorkerLaunch<Outcome>> {
  /** The tracked launch for one id: what a family does to one run stays in the family. */
  readonly get: (id: string) => Launch | undefined;
  /** Holds a start in flight so `stopAll` waits for it (and stops what it launches). */
  readonly holdStart: <Value>(start: Promise<Value>) => Promise<Value>;
  /** True from the moment `stopAll` is called. */
  readonly isStopping: () => boolean;
  /** The ids of the workers tracked now. */
  readonly live: () => readonly string[];
  /** Waits until every worker tracked now has ended and been recorded. */
  readonly settle: () => Promise<void>;
  /**
   * Sets stopping, waits for every held start, terminates every tracked worker, and waits for each
   * end; returns how many workers it stopped.
   */
  readonly stopAll: () => Promise<number>;
  /** Tracks a launched worker until its end is recorded. */
  readonly track: (id: string, launch: Launch, end: TrackedWorkerEnd<Outcome>) => void;
}

interface TrackedRun<Launch> {
  readonly launch: Launch;
  readonly settled: Promise<void>;
}

export const createTrackedWorkerRuns = <Outcome, Launch extends WorkerLaunch<Outcome>>(options: {
  /** How this family stops one worker at shutdown. */
  readonly terminate: (launch: Launch) => void;
}): TrackedWorkerRuns<Outcome, Launch> => {
  const runs = new Map<string, TrackedRun<Launch>>();
  const starts = new Set<Promise<unknown>>();
  let stopping = false;

  const holdStart = async <Value>(start: Promise<Value>): Promise<Value> => {
    starts.add(start);
    try {
      return await start;
    } finally {
      starts.delete(start);
    }
  };

  const track = (id: string, launch: Launch, end: TrackedWorkerEnd<Outcome>): void => {
    const settled = (async () => {
      try {
        const outcome = await launch.outcome;
        await end.onEnd(outcome, { stopping });
      } catch (error) {
        end.onError(error);
      } finally {
        runs.delete(id);
        await end.afterRemove?.();
      }
    })();
    runs.set(id, { launch, settled });
  };

  const settle = async (): Promise<void> => {
    await Promise.all([...runs.values()].map((run) => run.settled));
  };

  const stopAll = async (): Promise<number> => {
    stopping = true;
    // A start in flight either launched (and is tracked once it returns) or recorded its failure.
    await Promise.allSettled([...starts]);
    const tracked = [...runs.values()];
    for (const run of tracked) {
      options.terminate(run.launch);
    }
    await Promise.all(tracked.map((run) => run.settled));
    return tracked.length;
  };

  return {
    get: (id) => runs.get(id)?.launch,
    holdStart,
    isStopping: () => stopping,
    live: () => [...runs.keys()],
    settle,
    stopAll,
    track,
  };
};
