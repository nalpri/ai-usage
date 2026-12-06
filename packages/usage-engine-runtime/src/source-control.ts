import { randomUUID } from 'node:crypto';
import { scheduler as hostScheduler } from 'node:timers/promises';
import {
  annotateWideEvent,
  type BoundaryClassification,
  classifyExit,
  type LogValue,
  runBoundaryEffect,
  type SanitizedTaggedError,
  type WideEventResourceService,
  type WideEventService,
  type WideEventSink,
  withMeasured,
} from '@ai-usage/effect-runtime';
import { withPerfSpan } from '@ai-usage/local-collectors/perf';
import {
  type CollectionSourceId,
  type SourceControlView,
  type SourcePolicyOverrides,
  sanitizeSourceWarningCodes,
  sourceControlBounds,
} from '@ai-usage/report-core/source-control';
import {
  Cause,
  Clock,
  Context,
  Data,
  Deferred,
  Duration,
  Effect,
  Exit,
  FiberHandle,
  FiberMap,
  Layer,
  Option,
  Queue,
  Semaphore,
  Stream,
  SubscriptionRef,
} from 'effect';
import { ENGINE_ERROR_POLICY, projectEngineFailureCause } from './runtime-errors';
import type { ScheduledSource } from './source-adapters';
import {
  awaitRun,
  awaitRuns,
  CANCELLED_RUN,
  COMMAND_ADMISSION,
  createSourceControlRequests,
  modifyAndSettle,
  type PublicationOutcome,
  type PublicationWaiter,
  type SourceAdmission,
  type SourceControlRequests,
  type SourcePublicationError,
  type SourceRunOutcome,
  type SourceRunWaiter,
} from './source-control-requests';
import {
  admitPublicationJob,
  admitPublicationRetry,
  admitSourceJob,
  applyDetectionTransition,
  cancelQueuedSourceJobTransition,
  finishPublicationJobTransition,
  finishSourceJobTransition,
  type InternalControlState,
  initialSourceControlState,
  outcomeAfterRun,
  type PublicationFinishDecision,
  type PublicationJob,
  type PublicationRetryPolicy,
  publicationBackoffOpen,
  publicationSettleDecision,
  requestPublicationTransition,
  type SourceExecutionCompletion,
  type SourceFinishDecision,
  type SourceJob,
  type SourceJobTrigger,
  type StateTransition,
  scheduleSourceTransition,
  setSourcePolicyTransition,
  sourceControlView,
  startPublicationJobTransition,
  startSourceJobTransition,
  updateSourceProgressTransition,
} from './source-control-state';
import type { UsageEngineWriterGate } from './writer-gate';

export { type PublicationOutcome, SourcePublicationError, type SourceRunOutcome } from './source-control-requests';

const AUTONOMOUS_SOURCE_TRIGGERS = new Set<SourceJobTrigger>(['cadence', 'detection']);

export interface SourcePolicyStore {
  readonly load: Effect.Effect<SourcePolicyOverrides, unknown>;
  readonly setEnabled: (sourceId: CollectionSourceId, enabled: boolean) => Effect.Effect<void, unknown>;
}

export interface ReportPublicationResult {
  readonly changed: boolean;
  /** Present when a previous complete revision existed; the event records the deltas. */
  readonly previousRowCount?: number;
  readonly previousRowsBytes?: number;
  readonly publishedAt?: string;
  readonly renewed?: boolean;
  readonly revision?: string;
  readonly rowCount?: number;
  readonly rowsBytes?: number;
}

/** The size of a publication and its delta from the previous revision: counts only. */
export const publicationSizeAnnotations = (result: ReportPublicationResult): Readonly<Record<string, LogValue>> => ({
  ...(result.renewed === undefined ? {} : { renewed: result.renewed }),
  ...(result.rowCount === undefined ? {} : { rowCount: result.rowCount }),
  ...(result.rowsBytes === undefined ? {} : { rowsBytes: result.rowsBytes }),
  ...(result.rowCount === undefined || result.previousRowCount === undefined
    ? {}
    : { rowCountDelta: result.rowCount - result.previousRowCount }),
  ...(result.rowsBytes === undefined || result.previousRowsBytes === undefined
    ? {}
    : { rowsBytesDelta: result.rowsBytes - result.previousRowsBytes }),
});

export interface ReportPublicationPort {
  readonly publish: Effect.Effect<ReportPublicationResult, unknown>;
}

export interface SourceControlOptions {
  readonly autonomousCollection?: boolean;
  readonly beforeInitialCollection?: Effect.Effect<void>;
  readonly initialDetection?: 'automatic' | 'deferred';
  readonly initialPublicationOrder?: 'after-collection' | 'before-collection' | 'externally-published';
  readonly instanceId?: string;
  readonly policyStore: SourcePolicyStore;
  readonly publication: ReportPublicationPort;
  readonly sources: ReadonlyMap<CollectionSourceId, ScheduledSource>;
  readonly sourceTimeout?: Duration.Input;
  readonly workerCount?: number;
  readonly writerGate?: UsageEngineWriterGate;
}

export type SourceControlCommandErrorReason = 'disabled' | 'not-detected' | 'policy-write-failed' | 'unknown-source';

export class SourceControlCommandError extends Data.TaggedError('SourceControlCommandError')<{
  readonly cause?: unknown;
  readonly message: string;
  readonly reason: SourceControlCommandErrorReason;
  readonly sourceId?: CollectionSourceId;
}> {}

/**
 * The source policy could not be read at startup: a typed failure, or a defect such as a malformed
 * config file whose parse throws. Interruption stays interruption.
 */
export class SourceControlStartupError extends Data.TaggedError('SourceControlStartupError')<{
  readonly cause: unknown;
  readonly reason: 'policy-unreadable';
}> {}

type SourceRunOutcomes = ReadonlyMap<CollectionSourceId, SourceRunOutcome>;
type SourceCommandFailure = SourceControlCommandError | SourcePublicationError;

/** Commands resolve with the terminal outcome of what they admitted or joined; snapshots are for display. */
export interface SourceControlService {
  readonly changes: Stream.Stream<SourceControlView>;
  /** Detects every source; resolves after each run it admitted or joined, as `runAllEnabled`. */
  readonly detectAll: Effect.Effect<SourceRunOutcomes, SourcePublicationError>;
  /** Detects one source and admits or joins its run; `null`: no run to wait for. */
  readonly detectSource: (
    sourceId: CollectionSourceId,
  ) => Effect.Effect<SourceRunOutcome | null, SourcePublicationError>;
  readonly getSnapshot: Effect.Effect<SourceControlView>;
  /** Records one request; resolves when an attempt that captured it succeeded, fails when one failed. */
  readonly publish: Effect.Effect<PublicationOutcome, SourcePublicationError>;
  /** Admits or joins every enabled detected source (and joins any active job); resolves after each, as `runSource`. */
  readonly runAllEnabled: Effect.Effect<SourceRunOutcomes, SourcePublicationError>;
  /** Admits or joins one run; resolves after it and, when it changed served inputs, the publication covering them. */
  readonly runSource: (sourceId: CollectionSourceId) => Effect.Effect<SourceRunOutcome, SourceCommandFailure>;
  /** Saves the policy; resolves after its publication request and, when enabling, the run it admitted or joined. */
  readonly setEnabled: (
    sourceId: CollectionSourceId,
    enabled: boolean,
  ) => Effect.Effect<SourceRunOutcome | null, SourceCommandFailure>;
  readonly stopAutonomousCollection: Effect.Effect<void>;
}

export class SourceControl extends Context.Service<SourceControl, SourceControlService>()(
  '@ai-usage/usage-engine-runtime/SourceControl',
) {}

type ControlPlaneJob = PublicationJob | SourceJob;

const DEFAULT_WORKER_COUNT = 1;
const DEFAULT_SOURCE_TIMEOUT = Duration.millis(sourceControlBounds.sourceRunTimeoutMs);
const PUBLICATION_SETTLE_MS = 5000;
const PUBLICATION_MAX_DEFERRALS = 2;
const PUBLICATION_SETTLE_MIN_WAIT_MS = 250;
// A failed publication retries after 1, 2, 4, 8, 16 and 32 s, then only on new
// demand (ADR 0097). The wait runs on a timer fiber, never on the worker.
const PUBLICATION_RETRY_POLICY: PublicationRetryPolicy = { baseMs: 1000, maxAutomaticRetries: 6, maxDelayMs: 60_000 };
const yieldToHost = Effect.promise(() => hostScheduler.yield());

interface ValidatedSourceControlOptions {
  readonly sourceTimeout: Duration.Duration;
  readonly workerCount: number;
}

interface SourceControlRuntime {
  readonly autonomousCollection: { open: boolean };
  readonly beforeInitialCollection: Effect.Effect<void>;
  readonly options: SourceControlOptions;
  readonly publicationRetry: FiberHandle.FiberHandle;
  readonly publicationSettle: FiberHandle.FiberHandle;
  readonly queue: Queue.Queue<ControlPlaneJob>;
  readonly requests: SourceControlRequests;
  readonly sourceIds: readonly CollectionSourceId[];
  readonly sourceTimeout: Duration.Duration;
  readonly stateRef: SubscriptionRef.SubscriptionRef<InternalControlState>;
  readonly timers: FiberMap.FiberMap<CollectionSourceId>;
}

type SourceControlScheduler = ReturnType<typeof createSourceControlScheduler>;

const validateSourceControlOptions = (options: SourceControlOptions): Effect.Effect<ValidatedSourceControlOptions> =>
  Effect.gen(function* () {
    const workerCount = options.workerCount ?? DEFAULT_WORKER_COUNT;
    if (!(Number.isSafeInteger(workerCount) && workerCount > 0 && workerCount <= sourceControlBounds.maxRunningCount)) {
      return yield* Effect.die(
        new Error(
          `Source control workerCount must be an integer from 1 through ${sourceControlBounds.maxRunningCount}.`,
        ),
      );
    }
    const sourceTimeout = Duration.fromInputUnsafe(options.sourceTimeout ?? DEFAULT_SOURCE_TIMEOUT);
    const sourceTimeoutMs = Duration.toMillis(sourceTimeout);
    if (!(sourceTimeoutMs > 0 && sourceTimeoutMs <= sourceControlBounds.maxDurationMs)) {
      return yield* Effect.die(new Error('Source control timeout must be positive and no longer than 24 hours.'));
    }
    return { sourceTimeout, workerCount };
  });

const createSourceControlRuntime = (
  options: SourceControlOptions,
  sourceTimeout: Duration.Duration,
): Effect.Effect<SourceControlRuntime, SourceControlStartupError, import('effect').Scope.Scope> =>
  Effect.gen(function* () {
    const policies = yield* options.policyStore.load.pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : Effect.fail(new SourceControlStartupError({ cause: Cause.squash(cause), reason: 'policy-unreadable' })),
      ),
    );
    const beforeInitialCollection = yield* Effect.cached(options.beforeInitialCollection ?? Effect.void);
    const now = yield* Clock.currentTimeMillis;
    const sourceIds = [...options.sources.keys()];
    const stateRef = yield* SubscriptionRef.make(
      initialSourceControlState(options.instanceId ?? randomUUID(), sourceIds, policies, now),
    );
    const queue = yield* Queue.bounded<ControlPlaneJob>(sourceControlBounds.maxQueueDepth);
    yield* Effect.addFinalizer(() => Queue.shutdown(queue));
    // Runs after the workers stop (they are forked later, so closed first): no caller hangs.
    const requests = createSourceControlRequests();
    yield* Effect.addFinalizer(() => requests.interruptAll);
    const timers = yield* FiberMap.make<CollectionSourceId>();
    const publicationSettle = yield* FiberHandle.make();
    const publicationRetry = yield* FiberHandle.make();
    return {
      autonomousCollection: { open: options.autonomousCollection ?? true },
      beforeInitialCollection,
      options,
      publicationRetry,
      publicationSettle,
      queue,
      requests,
      sourceIds,
      sourceTimeout,
      stateRef,
      timers,
    };
  });

const modifyControlState = <Decision>(
  runtime: SourceControlRuntime,
  update: (state: InternalControlState, modifiedAt: number) => StateTransition<Decision>,
): Effect.Effect<Decision> =>
  Effect.gen(function* () {
    const modifiedAt = yield* Clock.currentTimeMillis;
    return yield* SubscriptionRef.modify(runtime.stateRef, (state) => {
      const result = update(state, modifiedAt);
      return [result.decision, result.state] as const;
    });
  });

/** Settles the waiter of a source no job owns any more (cancelled, or a refused stale requeue). */
const dropIdleRun = (runtime: SourceControlRuntime, next: InternalControlState, sourceId: CollectionSourceId) =>
  next.sources[sourceId].queued || next.sources[sourceId].running ? Effect.void : runtime.requests.cancelRun(sourceId);

const createSourceControlScheduler = (runtime: SourceControlRuntime) => {
  /** Admits a job or joins the queued or running one; returns its waiter when attached. */
  const admitOrJoin = (
    sourceId: CollectionSourceId,
    trigger: SourceJobTrigger,
    admission: SourceAdmission,
  ): Effect.Effect<SourceRunWaiter | undefined> =>
    Effect.gen(function* () {
      const admitted = yield* modifyAndSettle(
        runtime.stateRef,
        (state, queuedAt) =>
          admission.admit && !(AUTONOMOUS_SOURCE_TRIGGERS.has(trigger) && !runtime.autonomousCollection.open)
            ? admitSourceJob(state, sourceId, runtime.options.sources.has(sourceId), queuedAt, trigger)
            : { decision: undefined, state },
        (job, next) => {
          const owned = next.sources[sourceId].queued || next.sources[sourceId].running;
          const waiter = owned && admission.attach ? runtime.requests.attachRun(sourceId) : undefined;
          return [{ job, waiter }, dropIdleRun(runtime, next, sourceId)] as const;
        },
      );
      if (admitted.job) {
        yield* Queue.offer(runtime.queue, admitted.job);
      }
      return admitted.waiter;
    });

  const enqueueSource = (sourceId: CollectionSourceId, trigger: SourceJobTrigger): Effect.Effect<void> =>
    Effect.asVoid(admitOrJoin(sourceId, trigger, { admit: true, attach: false }));

  const ensurePublicationQueued = (reason: Exclude<PublicationJob['reason'], 'retry'>): Effect.Effect<boolean> =>
    Effect.gen(function* () {
      const job = yield* modifyControlState(runtime, (state, queuedAt) => admitPublicationJob(state, queuedAt, reason));
      if (!job) {
        return false;
      }
      yield* Queue.offer(runtime.queue, job);
      return true;
    });

  /** Sleeps, then admits the retry of backoff `generation`, or sleeps on for the backoff open then. */
  const retryPublicationAfter = (delayMs: number, generation: number): Effect.Effect<void> =>
    Effect.gen(function* () {
      yield* Effect.sleep(Duration.millis(delayMs));
      const admission = yield* modifyControlState(runtime, (state, queuedAt) =>
        admitPublicationRetry(state, queuedAt, generation, PUBLICATION_RETRY_POLICY),
      );
      if (admission._tag === 'admitted') {
        yield* Queue.offer(runtime.queue, admission.job);
      } else if (admission._tag === 'rearm') {
        yield* retryPublicationAfter(admission.delayMs, admission.generation);
      }
    });

  const requestPublication: Effect.Effect<PublicationWaiter> = Effect.gen(function* () {
    const requested = yield* modifyAndSettle(runtime.stateRef, requestPublicationTransition, (decision) => [
      { shouldQueue: decision.shouldQueue, waiter: runtime.requests.requestWaiter(decision.requestGeneration) },
      Effect.void,
    ]);
    if (requested.shouldQueue) {
      yield* ensurePublicationQueued('request');
    }
    return requested.waiter;
  });

  const scheduleCadenceAt = (sourceId: CollectionSourceId, dueAt: number): Effect.Effect<void> =>
    Effect.gen(function* () {
      if (!runtime.autonomousCollection.open) {
        return;
      }
      const source = runtime.options.sources.get(sourceId);
      if (!source) {
        return;
      }
      const currentTime = yield* Clock.currentTimeMillis;
      const scheduled = yield* modifyControlState(runtime, (state, modifiedAt) =>
        scheduleSourceTransition(state, sourceId, dueAt, modifiedAt),
      );
      if (!scheduled) {
        return;
      }
      yield* FiberMap.run(
        runtime.timers,
        sourceId,
        Effect.sleep(Duration.millis(Math.max(0, dueAt - currentTime))).pipe(
          Effect.flatMap(() => enqueueSource(sourceId, 'cadence')),
          Effect.asVoid,
        ),
      );
    });

  const scheduleCadence = (sourceId: CollectionSourceId): Effect.Effect<void> =>
    Effect.gen(function* () {
      const source = runtime.options.sources.get(sourceId);
      if (!source) {
        return;
      }
      const currentTime = yield* Clock.currentTimeMillis;
      yield* scheduleCadenceAt(sourceId, currentTime + Duration.toMillis(source.cadence));
    });

  const runDetection = (
    sourceId: CollectionSourceId,
    trigger: Extract<SourceJobTrigger, 'detection' | 'manual'>,
    attach: boolean,
  ): Effect.Effect<SourceRunWaiter | undefined> =>
    Effect.gen(function* () {
      const source = runtime.options.sources.get(sourceId);
      if (!source) {
        return;
      }
      const result = yield* source.detect;
      const decision = yield* modifyControlState(runtime, (state, modifiedAt) =>
        applyDetectionTransition(state, sourceId, result, modifiedAt),
      );
      if (decision.cancelTimer) {
        yield* FiberMap.remove(runtime.timers, sourceId);
      }
      if (!(decision.shouldQueue || attach)) {
        return;
      }
      return yield* admitOrJoin(sourceId, trigger, { admit: decision.shouldQueue, attach });
    });

  const explicitDetectionTrigger = (): Extract<SourceJobTrigger, 'detection' | 'manual'> =>
    runtime.autonomousCollection.open ? 'detection' : 'manual';

  return {
    admitOrJoin,
    detectAll: (attach: boolean): Effect.Effect<ReadonlyMap<CollectionSourceId, SourceRunWaiter>> =>
      Effect.suspend(() => {
        const trigger = explicitDetectionTrigger();
        return Effect.forEach(runtime.sourceIds, (sourceId) =>
          runDetection(sourceId, trigger, attach).pipe(Effect.map((waiter) => [sourceId, waiter] as const)),
        );
      }).pipe(Effect.map((entries) => new Map(entries.flatMap(([id, run]) => (run ? [[id, run] as const] : []))))),
    detectSource: (sourceId: CollectionSourceId, attach: boolean) =>
      runDetection(sourceId, explicitDetectionTrigger(), attach),
    enqueueSource,
    ensurePublicationQueued,
    requestPublication,
    retryPublicationAfter,
    scheduleCadence,
    scheduleCadenceAt,
  };
};

const sourceRunAnnotations = (
  completion: SourceExecutionCompletion,
  changed: boolean,
  servedProjectionChanged: boolean,
): Readonly<Record<string, LogValue>> => {
  const result = completion._tag === 'success' ? completion.result : undefined;
  const domainOutcome = outcomeAfterRun(completion, result?.unavailable, result?.warnings.length ?? 0);
  const warningCodes = sanitizeSourceWarningCodes(result?.warnings ?? []);
  return {
    changed,
    domainOutcome,
    servedProjectionChanged,
    ...(completion._tag === 'success' && completion.result.unavailable
      ? { unavailableCode: completion.result.unavailable.code }
      : {}),
    ...(completion._tag === 'success'
      ? {
          inputCount: completion.result.inputCount,
          outputCount: completion.result.outputCount,
          warningsCount: completion.result.warnings.length,
          ...(warningCodes.length === 0 ? {} : { warningCodes }),
        }
      : { failureKind: completion.failureKind }),
  };
};

const boundedQueueDelayMs = (queuedAt: number, startedAt: number): number => {
  const elapsed = startedAt - queuedAt;
  return Number.isSafeInteger(elapsed) && elapsed >= 0 ? Math.min(elapsed, sourceControlBounds.maxQueueDelayMs) : 0;
};

const classifySourceRunOutcome = (exit: Exit.Exit<SourceExecutionCompletion, never>): BoundaryClassification => {
  if (Exit.isFailure(exit)) {
    return classifyExit(exit, ENGINE_ERROR_POLICY);
  }
  const completion = exit.value;
  if (completion._tag === 'timed-out') {
    return { outcome: 'timed-out', annotations: { failureKind: completion.failureKind } };
  }
  if (completion._tag === 'failed') {
    return { outcome: 'failure', error: completion.cause, annotations: { failureKind: completion.failureKind } };
  }
  const { unavailable, warnings } = completion.result;
  return { outcome: unavailable || warnings.length > 0 ? 'degraded' : 'success' };
};

const runSourceJobBody = (
  runtime: SourceControlRuntime,
  scheduler: SourceControlScheduler,
  job: SourceJob,
  source: ScheduledSource,
  decision: { readonly rtkTargetGeneration: number; readonly startedAt: number },
): Effect.Effect<SourceExecutionCompletion, never, WideEventResourceService | WideEventService | WideEventSink> =>
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: legacy, plan 127
  Effect.gen(function* () {
    const controller = new AbortController();
    const sourceExecution = withPerfSpan(
      `aiUsage.engine.source.${job.sourceId}`,
      source.run({
        reportProgress: (progress) =>
          modifyControlState(runtime, (state, modifiedAt) =>
            updateSourceProgressTransition(state, job.sourceId, progress, modifiedAt),
          ),
        signal: controller.signal,
      }),
      (result) => ({
        changed: result.changed,
        inputCount: result.inputCount,
        outputCount: result.outputCount,
        trigger: job.trigger,
      }),
    ).pipe(
      withMeasured('source.execute'),
      Effect.onInterrupt(() => Effect.sync(() => controller.abort())),
      Effect.timeoutOption(runtime.sourceTimeout),
      Effect.match({
        onFailure: (error): SourceExecutionCompletion => ({
          _tag: 'failed',
          cause: projectEngineFailureCause(error),
          failureKind: 'source-run-error',
        }),
        onSuccess: (value): SourceExecutionCompletion =>
          Option.isNone(value)
            ? { _tag: 'timed-out', failureKind: 'source-timeout' }
            : { _tag: 'success', result: value.value },
      }),
    );
    const observedExecution =
      job.sourceId === 'rtk.savings'
        ? runBoundaryEffect(
            {
              boundary: 'enrichment',
              annotations: { sourceId: job.sourceId, trigger: job.trigger },
              classify: classifySourceRunOutcome,
            },
            sourceExecution,
          )
        : sourceExecution;
    const completion = yield* observedExecution;
    if (completion._tag === 'timed-out') {
      controller.abort();
    }
    const completed: SourceFinishDecision = yield* modifyAndSettle(
      runtime.stateRef,
      (state, finishedAt) =>
        finishSourceJobTransition(state, job, decision.startedAt, decision.rtkTargetGeneration, completion, finishedAt),
      (finish, next) => [
        finish,
        runtime.requests.finishRun(job.sourceId, next.sources[job.sourceId].lastOutcome, finish),
      ],
    );
    yield* annotateWideEvent({
      ...sourceRunAnnotations(completion, completed.changed, completed.servedProjectionChanged),
      ...(completed.publicationDataGeneration === undefined
        ? {}
        : { publicationDataGeneration: completed.publicationDataGeneration }),
    });
    if (completed.needsRtk || completed.needsRtkRerun) {
      yield* scheduler.enqueueSource('rtk.savings', 'dependency');
    }
    // A result may name the sources it produced inputs for; each is queued once as a dependency
    // run. Admission refuses a source already queued or running, so nothing is doubled, and a
    // source never wakes itself. Only the autonomous engine follows wakes: a foreground
    // collection runs exactly what it was asked for.
    if (completion._tag === 'success' && runtime.autonomousCollection.open) {
      for (const sourceId of completion.result.wake ?? []) {
        if (sourceId !== job.sourceId) {
          yield* scheduler.enqueueSource(sourceId, 'dependency');
        }
      }
    }
    if (completed.needsPublicationWake) {
      yield* scheduler.ensurePublicationQueued('source-wake');
    }
    if (completed.enabled && completed.detected) {
      if (completion._tag === 'success' && completion.result.continueSoon && runtime.autonomousCollection.open) {
        yield* scheduler.scheduleCadenceAt(job.sourceId, (yield* Clock.currentTimeMillis) + 1000);
      } else {
        yield* scheduler.scheduleCadence(job.sourceId);
      }
    } else {
      yield* FiberMap.remove(runtime.timers, job.sourceId);
    }
    return completion;
  });

const cancelQueuedSourceJob = (runtime: SourceControlRuntime, job: SourceJob): Effect.Effect<void> =>
  modifyAndSettle(
    runtime.stateRef,
    (state, modifiedAt) => cancelQueuedSourceJobTransition(state, job, modifiedAt),
    (_, next) => [undefined, dropIdleRun(runtime, next, job.sourceId)],
  );

const processSourceJob = (
  runtime: SourceControlRuntime,
  scheduler: SourceControlScheduler,
  job: SourceJob,
): Effect.Effect<void, never, WideEventResourceService | WideEventSink> =>
  Effect.gen(function* () {
    if (AUTONOMOUS_SOURCE_TRIGGERS.has(job.trigger) && !runtime.autonomousCollection.open) {
      yield* cancelQueuedSourceJob(runtime, job);
      return;
    }
    // A stale skip that requeues keeps the waiter for the requeued job; any other skip drops it.
    const decision = yield* modifyAndSettle(
      runtime.stateRef,
      (state, startedAt) => startSourceJobTransition(state, job, startedAt),
      (start) => [start, start.run || start.staleRequeue ? Effect.void : runtime.requests.cancelRun(job.sourceId)],
    );
    if (!decision.run) {
      if (decision.staleRequeue) {
        yield* scheduler.enqueueSource(job.sourceId, job.trigger);
      }
      return;
    }
    const source = runtime.options.sources.get(job.sourceId);
    if (!source) {
      return;
    }
    const sourceOperation = runSourceJobBody(runtime, scheduler, job, source, decision);
    yield* runBoundaryEffect(
      {
        boundary: 'source.run',
        annotations: {
          queueDelayMs: boundedQueueDelayMs(job.queuedAt, decision.startedAt),
          sourceId: job.sourceId,
          trigger: job.trigger,
        },
        classify: classifySourceRunOutcome,
      },
      sourceOperation,
    );
  });

/** One publication attempt: the port's result, or the projected cause of its failure (never the raw value). */
type PublicationAttempt =
  | { readonly _tag: 'failed'; readonly cause: SanitizedTaggedError }
  | { readonly _tag: 'published'; readonly result: ReportPublicationResult };

/** A finished attempt and what follows it; the follow-up runs after the protected publication body. */
interface FinishedPublicationAttempt {
  readonly attempt: PublicationAttempt;
  readonly finish: PublicationFinishDecision;
}

const classifyPublicationOutcome = (exit: Exit.Exit<FinishedPublicationAttempt, never>): BoundaryClassification => {
  if (Exit.isFailure(exit)) {
    return classifyExit(exit, ENGINE_ERROR_POLICY);
  }
  const { attempt } = exit.value;
  return attempt._tag === 'failed'
    ? { outcome: 'failure', error: attempt.cause, annotations: { failureKind: 'publication-failed' } }
    : { outcome: 'success' };
};

/** Finishes a started attempt and settles the waiters it captured, or every one if it failed and nothing follows. */
const finishPublicationAttempt = (
  runtime: SourceControlRuntime,
  decision: { readonly dataTarget: number; readonly requestTarget: number; readonly startedAt: number },
  result: ReportPublicationResult | SourcePublicationError['reason'],
): Effect.Effect<PublicationFinishDecision> =>
  modifyAndSettle(
    runtime.stateRef,
    (state, finishedAt) =>
      finishPublicationJobTransition(
        state,
        decision.startedAt,
        decision.requestTarget,
        decision.dataTarget,
        typeof result === 'string' ? undefined : result,
        finishedAt,
        PUBLICATION_RETRY_POLICY,
      ),
    (followUp) => {
      const followed = followUp.requeue !== 'none';
      return [
        followUp,
        runtime.requests.settlePublication(decision.requestTarget, decision.dataTarget, result, followed),
      ];
    },
  );

const runPublicationJobBody = (
  runtime: SourceControlRuntime,
  decision: {
    readonly dataTarget: number;
    readonly previousPublishedGeneration: number;
    readonly requestTarget: number;
    readonly startedAt: number;
  },
): Effect.Effect<FinishedPublicationAttempt, never, WideEventService> =>
  Effect.gen(function* () {
    const attempt = yield* withPerfSpan('aiUsage.engine.publication', runtime.options.publication.publish, (value) => ({
      changed: value.changed,
    })).pipe(
      withMeasured('publication.publish'),
      Effect.match({
        onFailure: (error): PublicationAttempt => ({ _tag: 'failed', cause: projectEngineFailureCause(error) }),
        onSuccess: (value): PublicationAttempt => ({ _tag: 'published', result: value }),
      }),
    );
    const result = attempt._tag === 'published' ? attempt.result : undefined;
    if (result !== undefined) {
      yield* annotateWideEvent({
        changed: result.changed,
        dataTarget: decision.dataTarget,
        previousPublishedGeneration: decision.previousPublishedGeneration,
        ...(result.publishedAt === undefined ? {} : { publishedAt: result.publishedAt }),
        requestTarget: decision.requestTarget,
        ...(result.revision === undefined ? {} : { revision: result.revision }),
        ...publicationSizeAnnotations(result),
      });
    }
    const finish = yield* finishPublicationAttempt(runtime, decision, result ?? 'attempt-failed');
    return { attempt, finish };
  });

/**
 * Schedules what follows a finished attempt. It runs after the protected body, on the worker, and
 * never waits there: a retry sleeps on its own interruptible timer fiber and only re-offers the job
 * (ADR 0097), armed only while its backoff is the open one. With several workers a failure can open
 * another backoff between that check and the arming: the timer then sleeps on for it by the wall
 * clock, so the retry comes late by at most this timer's delay plus a backward step of the wall clock
 * (the re-armed sleep is capped at the policy's `maxDelayMs`), and early only by a forward step.
 */
const followPublicationAttempt = (
  runtime: SourceControlRuntime,
  scheduler: SourceControlScheduler,
  { attempt, finish }: FinishedPublicationAttempt,
): Effect.Effect<void> =>
  Effect.gen(function* () {
    if (attempt._tag === 'published' || finish.requeue === 'now') {
      yield* FiberHandle.clear(runtime.publicationRetry);
    }
    const state = yield* SubscriptionRef.get(runtime.stateRef);
    if (finish.requeue === 'now') {
      yield* scheduler.ensurePublicationQueued('request');
    } else if (finish.requeue === 'after' && publicationBackoffOpen(state, finish.generation)) {
      yield* FiberHandle.run(
        runtime.publicationRetry,
        Effect.interruptible(scheduler.retryPublicationAfter(finish.delayMs, finish.generation)),
      );
    }
  });

const processPublicationJob = (
  runtime: SourceControlRuntime,
  scheduler: SourceControlScheduler,
  job: PublicationJob,
): Effect.Effect<void, never, WideEventResourceService | WideEventSink> =>
  Effect.gen(function* () {
    // A source-woken publication lets the rest of the burst land first: wait,
    // bounded, while another source is queued or due, then re-queue behind it.
    const now = yield* Clock.currentTimeMillis;
    const state = yield* SubscriptionRef.get(runtime.stateRef);
    const settle = publicationSettleDecision(
      state,
      job,
      now,
      PUBLICATION_SETTLE_MS,
      PUBLICATION_MAX_DEFERRALS,
      PUBLICATION_SETTLE_MIN_WAIT_MS,
    );
    if (settle.defer) {
      // The wait runs off the worker so the writer stays free for the burst
      // and for commands; an explicit request joining this job ends it early.
      const explicitRequestJoined = SubscriptionRef.changes(runtime.stateRef).pipe(
        Stream.filter((current) => current.publication.explicitRequestPending),
        Stream.take(1),
        Stream.runDrain,
      );
      yield* FiberHandle.run(
        runtime.publicationSettle,
        Effect.race(Effect.sleep(settle.waitMs), explicitRequestJoined).pipe(
          Effect.andThen(Queue.offer(runtime.queue, { ...job, deferrals: job.deferrals + 1 })),
          Effect.asVoid,
        ),
      );
      return;
    }
    const decision = yield* modifyControlState(runtime, startPublicationJobTransition);
    if (!decision.ready) {
      return;
    }
    const finished = yield* runBoundaryEffect(
      {
        boundary: 'publication',
        annotations: {
          dataTarget: decision.dataTarget,
          previousPublishedGeneration: decision.previousPublishedGeneration,
          queueDelayMs: boundedQueueDelayMs(job.queuedAt, decision.startedAt),
          requestTarget: decision.requestTarget,
        },
        classify: classifyPublicationOutcome,
      },
      Effect.uninterruptible(runPublicationJobBody(runtime, decision)),
    );
    yield* followPublicationAttempt(runtime, scheduler, finished);
  });

const startSourceControlWorkers = (
  runtime: SourceControlRuntime,
  scheduler: SourceControlScheduler,
  workerCount: number,
): Effect.Effect<void, never, import('effect').Scope.Scope | WideEventResourceService | WideEventSink> =>
  Effect.gen(function* () {
    const cancelJobAfterWriterGateClosed = (job: ControlPlaneJob): Effect.Effect<void> =>
      job._tag === 'source'
        ? cancelQueuedSourceJob(runtime, job)
        : Effect.gen(function* () {
            const decision = yield* modifyControlState(runtime, startPublicationJobTransition);
            if (!decision.ready) {
              return;
            }
            // The gate is closed: nothing is retried, so the follow-up decision is ignored.
            yield* finishPublicationAttempt(runtime, decision, 'writer-closed');
          });
    const processJobWithoutGate = (
      job: ControlPlaneJob,
    ): Effect.Effect<void, never, WideEventResourceService | WideEventSink> =>
      job._tag === 'source'
        ? runtime.beforeInitialCollection.pipe(Effect.andThen(processSourceJob(runtime, scheduler, job)))
        : processPublicationJob(runtime, scheduler, job);
    const processJob = (job: ControlPlaneJob): Effect.Effect<void, never, WideEventResourceService | WideEventSink> => {
      const operation = processJobWithoutGate(job);
      const gate = runtime.options.writerGate;
      return gate
        ? gate.withPermit(Effect.suspend(() => (gate.isClosed() ? cancelJobAfterWriterGateClosed(job) : operation)))
        : operation;
    };
    for (let workerIndex = 0; workerIndex < workerCount; workerIndex++) {
      yield* Effect.forkScoped(
        Effect.forever(
          Queue.take(runtime.queue).pipe(Effect.flatMap((job) => yieldToHost.pipe(Effect.andThen(processJob(job))))),
        ),
      );
    }
  });

const createSourceControlCommands = (
  runtime: SourceControlRuntime,
  scheduler: SourceControlScheduler,
): Pick<SourceControlService, 'runAllEnabled' | 'runSource' | 'setEnabled'> => {
  const policyMutationSemaphore = Semaphore.makeUnsafe(1);
  const runSource = (sourceId: CollectionSourceId): Effect.Effect<SourceRunOutcome, SourceCommandFailure> =>
    Effect.gen(function* () {
      if (!runtime.options.sources.has(sourceId)) {
        return yield* Effect.fail(
          new SourceControlCommandError({ message: 'Unknown collection source.', reason: 'unknown-source', sourceId }),
        );
      }
      const current = (yield* SubscriptionRef.get(runtime.stateRef)).sources[sourceId];
      if (!current.enabled) {
        return yield* Effect.fail(
          new SourceControlCommandError({
            message: 'The collection source is disabled.',
            reason: 'disabled',
            sourceId,
          }),
        );
      }
      if (current.availability !== 'detected') {
        return yield* Effect.fail(
          new SourceControlCommandError({
            message: 'The collection source is not detected.',
            reason: 'not-detected',
            sourceId,
          }),
        );
      }
      if (!(current.queued || current.running)) {
        yield* FiberMap.remove(runtime.timers, sourceId);
      }
      return yield* awaitRun(yield* scheduler.admitOrJoin(sourceId, 'manual', COMMAND_ADMISSION), CANCELLED_RUN);
    });

  const runAllEnabled = Effect.gen(function* () {
    const waiters = new Map<CollectionSourceId, SourceRunWaiter>();
    for (const sourceId of runtime.sourceIds) {
      const state = (yield* SubscriptionRef.get(runtime.stateRef)).sources[sourceId];
      if (!(state.queued || state.running)) {
        if (!(state.enabled && state.availability === 'detected')) {
          continue;
        }
        yield* FiberMap.remove(runtime.timers, sourceId);
      }
      const waiter = yield* scheduler.admitOrJoin(sourceId, 'manual', COMMAND_ADMISSION);
      if (waiter) {
        waiters.set(sourceId, waiter);
      }
    }
    return yield* awaitRuns(waiters);
  });

  const setEnabledOptimistically = (sourceId: CollectionSourceId, enabled: boolean) =>
    Effect.gen(function* () {
      if (!runtime.options.sources.has(sourceId)) {
        return yield* Effect.fail(
          new SourceControlCommandError({ message: 'Unknown collection source.', reason: 'unknown-source', sourceId }),
        );
      }
      const previous = (yield* SubscriptionRef.get(runtime.stateRef)).sources[sourceId];
      if (!enabled) {
        yield* FiberMap.remove(runtime.timers, sourceId);
      }
      const decision = yield* modifyControlState(runtime, (state, modifiedAt) =>
        setSourcePolicyTransition(state, sourceId, enabled, modifiedAt),
      );
      const rollback = Effect.gen(function* () {
        const rollbackDecision = yield* modifyControlState(runtime, (state, modifiedAt) =>
          setSourcePolicyTransition(state, sourceId, previous.enabled, modifiedAt),
        );
        if (!previous.enabled) {
          yield* FiberMap.remove(runtime.timers, sourceId);
          return;
        }
        if (previous.queued && rollbackDecision.shouldQueue) {
          yield* scheduler.enqueueSource(sourceId, 'manual');
          return;
        }
        const previousDueAt = previous.nextDueAt === undefined ? Number.NaN : Date.parse(previous.nextDueAt);
        if (Number.isFinite(previousDueAt)) {
          yield* scheduler.scheduleCadenceAt(sourceId, previousDueAt);
          return;
        }
        yield* scheduler.scheduleCadence(sourceId);
      });
      const commit = Effect.gen(function* () {
        yield* runtime.options.policyStore.setEnabled(sourceId, enabled).pipe(
          Effect.mapError(
            (cause) =>
              new SourceControlCommandError({
                cause,
                message: 'The source policy could not be saved.',
                reason: 'policy-write-failed',
                sourceId,
              }),
          ),
        );
        // Enabling waits for the run it admits or joins; disabling waits for its publication only.
        const run = enabled
          ? yield* scheduler.admitOrJoin(sourceId, 'manual', { admit: decision.shouldQueue, attach: true })
          : undefined;
        return { request: yield* scheduler.requestPublication, run };
      }).pipe(Effect.catch((error) => rollback.pipe(Effect.andThen(Effect.fail(error)))));
      return yield* runtime.options.writerGate ? runtime.options.writerGate.withEffect(commit) : commit;
    });
  const setEnabled = (sourceId: CollectionSourceId, enabled: boolean) =>
    Effect.gen(function* () {
      const policy = setEnabledOptimistically(sourceId, enabled);
      const { request, run } = yield* policyMutationSemaphore.withPermits(1)(Effect.uninterruptible(policy));
      const outcome = yield* awaitRun(run, null);
      yield* Deferred.await(request);
      return outcome;
    });

  return { runAllEnabled, runSource, setEnabled };
};

export const createSourceControl = (
  options: SourceControlOptions,
): Effect.Effect<
  SourceControlService,
  SourceControlStartupError,
  import('effect').Scope.Scope | WideEventResourceService | WideEventSink
> =>
  Effect.gen(function* () {
    const validatedOptions = yield* validateSourceControlOptions(options);
    const runtime = yield* createSourceControlRuntime(options, validatedOptions.sourceTimeout);
    const scheduler = createSourceControlScheduler(runtime);
    const commands = createSourceControlCommands(runtime, scheduler);
    const stopAutonomousCollection = Effect.gen(function* () {
      runtime.autonomousCollection.open = false;
      yield* Effect.forEach(runtime.sourceIds, (sourceId) => FiberMap.remove(runtime.timers, sourceId), {
        discard: true,
      });
    });
    if (options.initialPublicationOrder === 'before-collection') {
      yield* scheduler.requestPublication;
    }
    if (options.initialDetection !== 'deferred') {
      yield* scheduler.detectAll(false);
    }
    if (
      options.initialPublicationOrder !== 'before-collection' &&
      options.initialPublicationOrder !== 'externally-published'
    ) {
      yield* scheduler.requestPublication;
    }
    yield* startSourceControlWorkers(runtime, scheduler, validatedOptions.workerCount);
    return {
      changes: Stream.map(SubscriptionRef.changes(runtime.stateRef), sourceControlView),
      detectAll: scheduler.detectAll(true).pipe(Effect.flatMap(awaitRuns)),
      detectSource: (sourceId) =>
        scheduler.detectSource(sourceId, true).pipe(Effect.flatMap((run) => awaitRun(run, null))),
      getSnapshot: SubscriptionRef.get(runtime.stateRef).pipe(Effect.map(sourceControlView)),
      publish: scheduler.requestPublication.pipe(Effect.flatMap(Deferred.await)),
      stopAutonomousCollection,
      ...commands,
    };
  });

export const sourceControlLayer = (
  options: SourceControlOptions,
): Layer.Layer<SourceControl, SourceControlStartupError, WideEventResourceService | WideEventSink> =>
  Layer.effect(SourceControl, createSourceControl(options));
