import type { CollectionSourceId, SourceLastOutcome } from '@ai-usage/report-core/source-control';
import { Clock, Data, Deferred, Effect, Exit, SubscriptionRef } from 'effect';
import type { SourceFinishDecision } from './source-control-state';

/**
 * Terminal outcomes of source-control requests (plan 132, packet F). The worker
 * that runs a job holds its completion, so the waiters live beside it instead of
 * being inferred from snapshots. A separate module because request bookkeeping
 * is a separate concern from scheduling, and `source-control.ts` would pass the
 * file-size cap. One registry belongs to one source-control runtime. Every
 * registration and settlement is computed inside the state transition that
 * decides it, under the state lock, so a waiter is never attached to a job that
 * already ended; the returned `Settlement` is applied once that transition is
 * committed, never under the lock.
 */

export interface PublicationOutcome {
  readonly changed: boolean;
  readonly publishedAt?: string;
  readonly revision?: string;
}

export class SourcePublicationError extends Data.TaggedError('SourcePublicationError')<{
  readonly reason: 'attempt-failed' | 'writer-closed';
}> {}

export type SourceRunOutcome =
  | {
      readonly kind: 'completed';
      readonly lastOutcome: SourceLastOutcome;
      readonly publication: PublicationOutcome | null;
    }
  // Autonomous admission closed, the writer gate closed, or the job was dropped before it ran.
  | { readonly kind: 'cancelled' };

export const CANCELLED_RUN: SourceRunOutcome = { kind: 'cancelled' };

/** Whether a request may admit a run, and whether it waits for the job it admits or joins. */
export interface SourceAdmission {
  readonly admit: boolean;
  readonly attach: boolean;
}

/** A command admits a run or joins the active one, and waits for it. */
export const COMMAND_ADMISSION: SourceAdmission = { admit: true, attach: true };

export type SourceRunWaiter = Deferred.Deferred<SourceRunOutcome, SourcePublicationError>;
export type PublicationWaiter = Deferred.Deferred<PublicationOutcome, SourcePublicationError>;

/** Completions decided by one transition, applied after its commit. */
export type Settlement = Effect.Effect<void>;

export interface SourceControlRequests {
  /** The waiter of the source's queued or running job; a join reuses it, the first caller creates it. */
  readonly attachRun: (sourceId: CollectionSourceId) => SourceRunWaiter;
  /** The source's job was dropped before it ran: its waiter resolves `cancelled`. */
  readonly cancelRun: (sourceId: CollectionSourceId) => Settlement;
  /**
   * The source's job finished. Without a publication to wait for, its waiter
   * resolves now with `publication: null`; otherwise it waits for the attempt
   * that covers `publicationWaitGeneration`.
   */
  readonly finishRun: (
    sourceId: CollectionSourceId,
    lastOutcome: SourceLastOutcome,
    finish: Pick<SourceFinishDecision, 'publicationWaitGeneration'>,
  ) => Settlement;
  /** Interrupts every pending waiter: nobody hangs on a closed scope. */
  readonly interruptAll: Effect.Effect<void>;
  /** Waits for the attempt that captures the request generation the transition recorded. */
  readonly requestWaiter: (requestGeneration: number) => PublicationWaiter;
  /**
   * One attempt ended, published or failed for `reason`: settles exactly the
   * waiters it captured; later ones wait for its successor. A failed attempt
   * without one (`followed` false: no retry or request attempt follows it)
   * fails every pending waiter instead, since no attempt would settle them.
   */
  readonly settlePublication: (
    requestTarget: number,
    dataTarget: number,
    result: PublicationOutcome | SourcePublicationError['reason'],
    followed: boolean,
  ) => Settlement;
}

interface DataWaiter {
  readonly generation: number;
  readonly lastOutcome: SourceLastOutcome;
  readonly waiter: SourceRunWaiter;
}

interface RequestWaiter {
  readonly generation: number;
  readonly waiter: PublicationWaiter;
}

type Completion = () => void;

const settle = (completions: readonly Completion[]): Settlement =>
  completions.length === 0
    ? Effect.void
    : Effect.sync(() => {
        for (const completion of completions) {
          completion();
        }
      });

const resolveRun =
  (waiter: SourceRunWaiter, outcome: SourceRunOutcome): Completion =>
  () => {
    Deferred.doneUnsafe(waiter, Exit.succeed(outcome));
  };

/** Removes and returns the entries at or below `target`, keeping the rest in place. */
const takeCovered = <Entry extends { readonly generation: number }>(entries: Entry[], target: number): Entry[] => {
  const covered = entries.filter((entry) => entry.generation <= target);
  if (covered.length > 0) {
    const remaining = entries.filter((entry) => entry.generation > target);
    entries.splice(0, entries.length, ...remaining);
  }
  return covered;
};

/** Only the fields the outcome promises: a port result also carries sizes and deltas. */
const publicationOutcome = (result: PublicationOutcome): PublicationOutcome => ({
  changed: result.changed,
  ...(result.publishedAt === undefined ? {} : { publishedAt: result.publishedAt }),
  ...(result.revision === undefined ? {} : { revision: result.revision }),
});

export const createSourceControlRequests = (): SourceControlRequests => {
  const runs = new Map<CollectionSourceId, SourceRunWaiter>();
  const dataWaiters: DataWaiter[] = [];
  const requestWaiters: RequestWaiter[] = [];

  const takeRun = (sourceId: CollectionSourceId): SourceRunWaiter | undefined => {
    const waiter = runs.get(sourceId);
    runs.delete(sourceId);
    return waiter;
  };

  return {
    attachRun: (sourceId) => {
      const existing = runs.get(sourceId);
      if (existing) {
        return existing;
      }
      const waiter = Deferred.makeUnsafe<SourceRunOutcome, SourcePublicationError>();
      runs.set(sourceId, waiter);
      return waiter;
    },
    cancelRun: (sourceId) => {
      const waiter = takeRun(sourceId);
      return waiter ? settle([resolveRun(waiter, CANCELLED_RUN)]) : Effect.void;
    },
    finishRun: (sourceId, lastOutcome, { publicationWaitGeneration }) => {
      const waiter = takeRun(sourceId);
      if (!waiter) {
        return Effect.void;
      }
      if (publicationWaitGeneration !== undefined) {
        dataWaiters.push({ generation: publicationWaitGeneration, lastOutcome, waiter });
        return Effect.void;
      }
      return settle([resolveRun(waiter, { kind: 'completed', lastOutcome, publication: null })]);
    },
    interruptAll: Effect.suspend(() => {
      const runWaiters = [...runs.values(), ...dataWaiters.map(({ waiter }) => waiter)];
      const publicationWaiters = requestWaiters.map(({ waiter }) => waiter);
      runs.clear();
      dataWaiters.length = 0;
      requestWaiters.length = 0;
      return Effect.andThen(
        Effect.forEach(runWaiters, Deferred.interrupt, { discard: true }),
        Effect.forEach(publicationWaiters, Deferred.interrupt, { discard: true }),
      );
    }),
    requestWaiter: (requestGeneration) => {
      const waiter = Deferred.makeUnsafe<PublicationOutcome, SourcePublicationError>();
      requestWaiters.push({ generation: requestGeneration, waiter });
      return waiter;
    },
    settlePublication: (requestTarget, dataTarget, result, followed) => {
      const failedLast = typeof result === 'string' && !followed;
      const requests = takeCovered(requestWaiters, failedLast ? Number.POSITIVE_INFINITY : requestTarget);
      const data = takeCovered(dataWaiters, failedLast ? Number.POSITIVE_INFINITY : dataTarget);
      if (typeof result === 'string') {
        const failure = Exit.fail(new SourcePublicationError({ reason: result }));
        return settle([
          ...requests.map(
            ({ waiter }): Completion =>
              () =>
                Deferred.doneUnsafe(waiter, failure),
          ),
          ...data.map(
            ({ waiter }): Completion =>
              () =>
                Deferred.doneUnsafe(waiter, failure),
          ),
        ]);
      }
      const outcome = publicationOutcome(result);
      return settle([
        ...requests.map(
          ({ waiter }): Completion =>
            () =>
              Deferred.doneUnsafe(waiter, Exit.succeed(outcome)),
        ),
        ...data.map(({ lastOutcome, waiter }) =>
          resolveRun(waiter, { kind: 'completed', lastOutcome, publication: outcome }),
        ),
      ]);
    },
  };
};

/** The outcome of an attached run, or `absent` when nothing was admitted or joined. */
export const awaitRun = <Absent>(
  waiter: SourceRunWaiter | undefined,
  absent: Absent,
): Effect.Effect<SourceRunOutcome | Absent, SourcePublicationError> =>
  waiter ? Deferred.await(waiter) : Effect.succeed(absent);

/** Awaits each run waiter: the outcomes by source, or the first publication failure. */
export const awaitRuns = (
  waiters: ReadonlyMap<CollectionSourceId, SourceRunWaiter>,
): Effect.Effect<ReadonlyMap<CollectionSourceId, SourceRunOutcome>, SourcePublicationError> =>
  Effect.forEach([...waiters], ([sourceId, waiter]) =>
    Deferred.await(waiter).pipe(Effect.map((outcome) => [sourceId, outcome] as const)),
  ).pipe(Effect.map((entries) => new Map(entries)));

/**
 * Runs a state transition and the request bookkeeping it decides as one step
 * under the state lock, then applies the settlement after the commit. The step
 * is uninterruptible: a waiter taken from the registry is always completed.
 */
export const modifyAndSettle = <State, Decision, Value>(
  ref: SubscriptionRef.SubscriptionRef<State>,
  update: (state: State, modifiedAt: number) => { readonly decision: Decision; readonly state: State },
  track: (decision: Decision, next: State) => readonly [Value, Settlement],
): Effect.Effect<Value> =>
  Effect.uninterruptible(
    Effect.gen(function* () {
      const modifiedAt = yield* Clock.currentTimeMillis;
      const [value, settlement] = yield* SubscriptionRef.modify(ref, (state) => {
        const result = update(state, modifiedAt);
        return [track(result.decision, result.state), result.state] as const;
      });
      yield* settlement;
      return value;
    }),
  );
