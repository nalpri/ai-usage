import type { SanitizedTaggedError } from '@ai-usage/effect-runtime';
import {
  type CollectionSourceId,
  collectionSourceDefinitions,
  getCollectionSourceDefinition,
  resolveSourceEnabled,
  type SourceAvailability,
  type SourceControlEntryView,
  type SourceControlView,
  type SourceDetectionResult,
  type SourceLastOutcome,
  type SourceLifecycle,
  type SourcePolicyOverrides,
  type SourceProgress,
  type SourceReason,
  type SourceRunResult,
  type SourceWarning,
  sanitizeSourceWarningCode,
  sourceControlBounds,
} from '@ai-usage/report-core/source-control';

export interface InternalSourceState {
  readonly availability: SourceAvailability;
  readonly durationMs?: number;
  readonly enabled: boolean;
  readonly inputCount?: number;
  readonly lastFinishedAt?: string;
  readonly lastOutcome: SourceLastOutcome;
  readonly lastStartedAt?: string;
  readonly lastSuccessAt?: string;
  readonly lifecycle: SourceLifecycle;
  readonly nextDueAt?: string;
  readonly outputCount?: number;
  readonly policyRevision: number;
  readonly progress?: SourceProgress;
  readonly queueDelayMs?: number;
  readonly queued: boolean;
  readonly reason: SourceReason;
  readonly running: boolean;
  readonly warnings: readonly SourceWarning[];
}

export interface InternalPublicationState {
  readonly acknowledgedRequestGeneration: number;
  /** Failed attempts since the last success; drives the retry backoff (ADR 0097). */
  readonly consecutiveFailures: number;
  readonly dirtyGeneration: number;
  /**
   * An explicit publication request arrived that no started attempt has
   * captured yet: every request sets it, an attempt's start clears it. A queued
   * job cannot be re-tagged, so the settle decision reads this: explicit demand
   * is never deferred behind a burst. Admission reads it too: while it is set,
   * the retry backoff does not refuse a source wake (ADR 0097).
   */
  readonly explicitRequestPending: boolean;
  readonly lastDurationMs?: number;
  readonly lastOutcome: 'not-run' | 'success' | 'failed';
  readonly lastPublishedAt?: string;
  readonly publishedGeneration: number;
  readonly queued: boolean;
  readonly requestedGeneration: number;
  /**
   * The deadline of the open backoff (milliseconds), set from a failure until
   * its timer fires or the next attempt ends. A source wake before it is
   * refused: the retry covers its data. Internal only, never in the view.
   */
  readonly retryDueAt?: number;
  /** Counts the backoffs opened; the open one's timer carries its count (ADR 0097). */
  readonly retryGeneration: number;
  readonly revision?: string;
  readonly running: boolean;
}

export interface InternalControlState {
  readonly generatedAt: string;
  readonly generation: number;
  readonly instanceId: string;
  readonly publication: InternalPublicationState;
  readonly queueDepth: number;
  readonly rtkCompletedGeneration: number;
  readonly rtkRequiredGeneration: number;
  readonly sources: Readonly<Record<CollectionSourceId, InternalSourceState>>;
}

export type SourceExecutionCompletion =
  // The projected cause only: a raw error object never enters control state (plan 037).
  | { readonly _tag: 'failed'; readonly cause: SanitizedTaggedError; readonly failureKind: 'source-run-error' }
  | { readonly _tag: 'success'; readonly result: SourceRunResult }
  | { readonly _tag: 'timed-out'; readonly failureKind: 'source-timeout' };

export type SourceJobTrigger = 'cadence' | 'dependency' | 'detection' | 'manual';

export interface SourceJob {
  readonly _tag: 'source';
  readonly policyRevision: number;
  readonly queuedAt: number;
  readonly sourceId: CollectionSourceId;
  readonly trigger: SourceJobTrigger;
}

export interface PublicationJob {
  readonly _tag: 'publication';
  readonly deferrals: number;
  readonly queuedAt: number;
  readonly reason: 'request' | 'retry' | 'source-wake';
}

export interface PublicationRetryPolicy {
  readonly baseMs: number;
  readonly maxAutomaticRetries: number;
  readonly maxDelayMs: number;
}

/** What follows a finished publication attempt; the scheduler acts on it outside the attempt. */
export type PublicationFinishDecision =
  | { readonly requeue: 'none' }
  | { readonly requeue: 'now' }
  | { readonly delayMs: number; readonly generation: number; readonly requeue: 'after' };

/** What a retry timer does when it fires: queue the retry, sleep again for the open backoff, or stop. */
export type PublicationRetryAdmission =
  | { readonly _tag: 'admitted'; readonly job: PublicationJob }
  | { readonly _tag: 'rearm'; readonly delayMs: number; readonly generation: number }
  | { readonly _tag: 'refused' };

export interface SourceStartDecision {
  /** The job a stale-revision skip admitted again in the same step, for the runtime to offer to its queue. */
  readonly requeuedJob?: SourceJob;
  readonly rtkTargetGeneration: number;
  readonly run: boolean;
  readonly startedAt: number;
}

export type PublicationStartDecision =
  | { readonly ready: false }
  | {
      readonly dataTarget: number;
      readonly previousPublishedGeneration: number;
      readonly ready: true;
      readonly requestTarget: number;
      readonly startedAt: number;
    };

export interface SourceFinishDecision {
  readonly changed: boolean;
  readonly detected: boolean;
  readonly enabled: boolean;
  readonly needsPublicationWake: boolean;
  readonly publicationDataGeneration?: number;
  /**
   * The data generation a publication must cover to serve what this run released: defined
   * whenever `needsPublicationWake`. It equals `publicationDataGeneration` when the run changed
   * the served projection, and the dirty generation at finish when it only released an RTK
   * dependency (the producer data that release lets through).
   */
  readonly publicationWaitGeneration?: number;
  /** The RTK dependency job the finish admitted itself (a producer change, or RTK still behind), for the runtime to offer to its queue. */
  readonly rtkJob?: SourceJob;
  readonly servedProjectionChanged: boolean;
}

export interface StateTransition<Decision> {
  readonly decision: Decision;
  readonly state: InternalControlState;
}

export const toIso = (milliseconds: number): string => new Date(milliseconds).toISOString();

/**
 * The lifecycle of a source that is not running. A queued job stays queued whatever detection or
 * policy say: it still owes its waiter an outcome, and `startSourceJobTransition` skips it when the
 * source is no longer eligible, or skips and requeues it after a policy change. So the lifecycle
 * shows `queued` only while that job leads to a run, and `dormant` while the source is disabled or
 * not detected.
 */
const lifecycleAtRest = ({
  availability,
  enabled,
  queued,
}: Pick<InternalSourceState, 'availability' | 'enabled' | 'queued'>): SourceLifecycle => {
  if (!(enabled && availability === 'detected')) {
    return 'dormant';
  }
  return queued ? 'queued' : 'scheduled';
};

/** The lifecycle of a source whose queued job just left the queue (skipped or cancelled). */
export const lifecycleForIdleSource = (state: InternalSourceState): SourceLifecycle =>
  lifecycleAtRest({ ...state, queued: false });

export const lifecycleAfterDetection = (
  source: InternalSourceState,
  availability: SourceAvailability,
): SourceLifecycle => {
  if (source.running) {
    return source.enabled ? 'running' : 'pausing';
  }
  return lifecycleAtRest({ ...source, availability });
};

export const outcomeAfterRun = (
  completion: SourceExecutionCompletion,
  unavailable: SourceReason | undefined,
  warningCount: number,
): SourceLastOutcome => {
  if (completion._tag === 'timed-out') {
    return 'timed-out';
  }
  if (completion._tag === 'failed') {
    return 'failed';
  }
  if (unavailable) {
    return 'skipped';
  }
  return warningCount > 0 ? 'warning' : 'success';
};

const reasonAfterRun = (failed: boolean, unavailable: SourceReason | undefined, enabled: boolean): SourceReason => {
  if (failed) {
    return { code: 'run-failed', message: 'The source run failed; previously stored data was preserved.' };
  }
  if (unavailable) {
    return unavailable;
  }
  return enabled ? { code: 'none' } : { code: 'policy-disabled', message: 'Collection is disabled.' };
};

export const reasonAfterCompletion = (
  completion: SourceExecutionCompletion,
  unavailable: SourceReason | undefined,
  enabled: boolean,
): SourceReason => {
  if (completion._tag === 'timed-out') {
    return { code: 'timed-out', message: 'The source run timed out; previously stored data was preserved.' };
  }
  return reasonAfterRun(completion._tag === 'failed', unavailable, enabled);
};

export const lifecycleAfterPolicyChange = (source: InternalSourceState, enabled: boolean): SourceLifecycle => {
  if (source.running) {
    return enabled ? 'running' : 'pausing';
  }
  return lifecycleAtRest({ ...source, enabled });
};

export const reasonForAvailability = (availability: SourceAvailability): SourceReason => {
  switch (availability) {
    case 'detected':
      return { code: 'none' };
    case 'misconfigured':
      return { code: 'misconfigured', message: 'The source configuration is invalid.' };
    case 'not-detected':
      return { code: 'input-missing', message: 'No supported local input was found.' };
    case 'unsupported':
      return { code: 'unsupported-platform', message: 'This source is not supported on the current platform.' };
    default:
      return { code: 'input-missing', message: 'Source availability is unknown.' };
  }
};

export const sanitizeCount = (value: number): number =>
  Number.isSafeInteger(value) && value >= 0 ? Math.min(value, sourceControlBounds.maxCount) : 0;

const sanitizeDuration = (value: number, maximum: number): number =>
  Number.isSafeInteger(value) && value >= 0 ? Math.min(value, maximum) : 0;

export const sanitizeWarnings = (warnings: readonly SourceWarning[]): readonly SourceWarning[] =>
  warnings.slice(0, sourceControlBounds.maxWarningsPerSource).map((warning) => ({
    code: sanitizeSourceWarningCode(warning.code),
    ...(warning.message === undefined
      ? {}
      : { message: warning.message.slice(0, sourceControlBounds.maxMessageLength) }),
  }));

export const sanitizeProgress = (progress: SourceProgress): SourceProgress => ({
  phase: progress.phase,
  ...(progress.completed === undefined ? {} : { completed: sanitizeCount(progress.completed) }),
  ...(progress.total === undefined ? {} : { total: sanitizeCount(progress.total) }),
  ...(progress.message === undefined
    ? {}
    : { message: progress.message.slice(0, sourceControlBounds.maxMessageLength) }),
});

const initialSourceState = (enabled: boolean): InternalSourceState => ({
  availability: 'not-detected',
  enabled,
  lastOutcome: 'not-run',
  lifecycle: 'dormant',
  policyRevision: 0,
  queued: false,
  reason: enabled
    ? { code: 'input-missing', message: 'Source detection has not completed.' }
    : { code: 'policy-disabled', message: 'Collection is disabled.' },
  running: false,
  warnings: [],
});

export const initialSourceControlState = (
  instanceId: string,
  sourceIds: readonly CollectionSourceId[],
  policies: SourcePolicyOverrides,
  now: number,
): InternalControlState => {
  const sources = Object.fromEntries(
    collectionSourceDefinitions.map(({ id }) => [
      id,
      initialSourceState(sourceIds.includes(id) && resolveSourceEnabled(id, policies)),
    ]),
  ) as Record<CollectionSourceId, InternalSourceState>;
  return {
    generatedAt: toIso(now),
    generation: 0,
    instanceId,
    publication: {
      acknowledgedRequestGeneration: 0,
      consecutiveFailures: 0,
      dirtyGeneration: 0,
      explicitRequestPending: false,
      lastOutcome: 'not-run',
      publishedGeneration: 0,
      queued: false,
      requestedGeneration: 0,
      retryGeneration: 0,
      running: false,
    },
    queueDepth: 0,
    rtkCompletedGeneration: 0,
    rtkRequiredGeneration: 0,
    sources,
  };
};

const sourceEntryView = (sourceId: CollectionSourceId, state: InternalSourceState): SourceControlEntryView => {
  const definition = getCollectionSourceDefinition(sourceId);
  return {
    availability: state.availability,
    cadenceMs: definition.cadenceMs,
    id: sourceId,
    label: definition.label,
    lastOutcome: state.lastOutcome,
    lifecycle: state.lifecycle,
    policy: state.enabled ? 'enabled' : 'disabled',
    reason: state.reason,
    warnings: state.warnings,
    ...(state.durationMs === undefined ? {} : { durationMs: state.durationMs }),
    ...(state.inputCount === undefined ? {} : { inputCount: state.inputCount }),
    ...(state.lastFinishedAt === undefined ? {} : { lastFinishedAt: state.lastFinishedAt }),
    ...(state.lastStartedAt === undefined ? {} : { lastStartedAt: state.lastStartedAt }),
    ...(state.lastSuccessAt === undefined ? {} : { lastSuccessAt: state.lastSuccessAt }),
    ...(state.nextDueAt === undefined ? {} : { nextDueAt: state.nextDueAt }),
    ...(state.outputCount === undefined ? {} : { outputCount: state.outputCount }),
    ...(state.progress === undefined ? {} : { progress: state.progress }),
    ...(state.queueDelayMs === undefined ? {} : { queueDelayMs: state.queueDelayMs }),
  };
};

export const sourceControlView = (state: InternalControlState): SourceControlView => ({
  generatedAt: state.generatedAt,
  generation: state.generation,
  instanceId: state.instanceId,
  publication: {
    acknowledgedRequestGeneration: state.publication.acknowledgedRequestGeneration,
    dirty: state.publication.dirtyGeneration > state.publication.publishedGeneration,
    dirtyGeneration: state.publication.dirtyGeneration,
    lastOutcome: state.publication.lastOutcome,
    pendingDemand:
      state.publication.requestedGeneration > state.publication.acknowledgedRequestGeneration ||
      state.publication.dirtyGeneration > state.publication.publishedGeneration,
    publishedGeneration: state.publication.publishedGeneration,
    queued: state.publication.queued,
    requestedGeneration: state.publication.requestedGeneration,
    rtkCompletedGeneration: state.rtkCompletedGeneration,
    rtkRequiredGeneration: state.rtkRequiredGeneration,
    running: state.publication.running,
    ...(state.publication.lastDurationMs === undefined ? {} : { lastDurationMs: state.publication.lastDurationMs }),
    ...(state.publication.lastPublishedAt === undefined ? {} : { lastPublishedAt: state.publication.lastPublishedAt }),
    ...(state.publication.revision === undefined ? {} : { revision: state.publication.revision }),
  },
  queueDepth: state.queueDepth,
  runningCount: collectionSourceDefinitions.filter(({ id }) => state.sources[id].running).length,
  sources: collectionSourceDefinitions.map(({ id }) => sourceEntryView(id, state.sources[id])),
});

export const withSourceState = (
  state: InternalControlState,
  sourceId: CollectionSourceId,
  update: (source: InternalSourceState) => InternalSourceState,
): InternalControlState => ({
  ...state,
  sources: { ...state.sources, [sourceId]: update(state.sources[sourceId]) },
});

export const sourceNeedsRtk = (sourceId: CollectionSourceId): boolean =>
  sourceId === 'claude.sessions' ||
  sourceId === 'codex.sessions' ||
  sourceId === 'opencode.sessions' ||
  sourceId === 'cursor.sessions';

const transition = <Decision>(
  state: InternalControlState,
  next: InternalControlState,
  decision: Decision,
  modifiedAt: number,
): StateTransition<Decision> => {
  if (next === state) {
    return { decision, state };
  }
  return {
    decision,
    state: {
      ...next,
      generatedAt: toIso(modifiedAt),
      generation: state.generation + 1,
    },
  };
};

export const admitSourceJob = (
  state: InternalControlState,
  sourceId: CollectionSourceId,
  sourceExists: boolean,
  queuedAt: number,
  trigger: SourceJobTrigger,
): StateTransition<SourceJob | undefined> => {
  const source = state.sources[sourceId];
  if (!(sourceExists && source.enabled) || source.availability !== 'detected' || source.queued || source.running) {
    return transition(state, state, undefined, queuedAt);
  }
  const job: SourceJob = {
    _tag: 'source',
    policyRevision: source.policyRevision,
    queuedAt,
    sourceId,
    trigger,
  };
  const next = withSourceState({ ...state, queueDepth: state.queueDepth + 1 }, sourceId, (current) => {
    const { nextDueAt: _nextDueAt, ...rest } = current;
    return {
      ...rest,
      lifecycle: 'queued',
      queued: true,
      reason: { code: 'none' },
    };
  });
  return transition(state, next, job, queuedAt);
};

/** Whether a publication attempt is owed: data or a request no successful attempt covered yet (ADR 0097). */
export const publicationDemandPending = (publication: InternalPublicationState): boolean =>
  publication.dirtyGeneration > publication.publishedGeneration ||
  publication.requestedGeneration > publication.acknowledgedRequestGeneration;

/** RTK holds publications back: enabled, detected, behind, with a job queued or running to catch up. */
const rtkHoldsPublication = (state: InternalControlState): boolean => {
  const rtk = state.sources['rtk.savings'];
  return (
    rtk.enabled &&
    rtk.availability === 'detected' &&
    state.rtkRequiredGeneration > state.rtkCompletedGeneration &&
    (rtk.queued || rtk.running)
  );
};

/** Whether `before` to `after` ended an RTK hold with an attempt owed and none queued or running: wake one (ADR 0097). */
const rtkHoldEndedWithDemand = (before: InternalControlState, after: InternalControlState): boolean =>
  rtkHoldsPublication(before) &&
  !rtkHoldsPublication(after) &&
  !(after.publication.queued || after.publication.running) &&
  publicationDemandPending(after.publication);

/**
 * A wake is admitted only while an attempt is owed now, wherever it was computed:
 * one delayed past the attempt that served its demand starts nothing. A source
 * wake also waits for a scheduled retry, which covers its data, unless an
 * explicit request is pending: one that RTK held back is attempted on RTK's
 * wake. A pending explicit request is never refused here: it is owed demand.
 */
const publicationAdmissionRefused = (
  publication: InternalPublicationState,
  queuedAt: number,
  reason: Exclude<PublicationJob['reason'], 'retry'>,
): boolean => {
  if (publication.queued || publication.running || !publicationDemandPending(publication)) {
    return true;
  }
  return (
    reason === 'source-wake' &&
    !publication.explicitRequestPending &&
    publication.retryDueAt !== undefined &&
    queuedAt < publication.retryDueAt
  );
};

const queuePublicationJob = (
  state: InternalControlState,
  queuedAt: number,
  reason: PublicationJob['reason'],
): StateTransition<PublicationJob> =>
  transition(
    state,
    {
      ...state,
      publication: { ...state.publication, queued: true },
      queueDepth: state.queueDepth + 1,
    },
    { _tag: 'publication', deferrals: 0, queuedAt, reason },
    queuedAt,
  );

export const admitPublicationJob = (
  state: InternalControlState,
  queuedAt: number,
  reason: Exclude<PublicationJob['reason'], 'retry'>,
): StateTransition<PublicationJob | undefined> =>
  publicationAdmissionRefused(state.publication, queuedAt, reason)
    ? transition(state, state, undefined, queuedAt)
    : queuePublicationJob(state, queuedAt, reason);

/** Whether backoff `generation` is the open one: only its timer admits a retry (ADR 0097). */
export const publicationBackoffOpen = ({ publication }: InternalControlState, generation: number): boolean =>
  publication.retryDueAt !== undefined && publication.retryGeneration === generation;

/**
 * The firing of the timer armed for backoff `armedFor`. The open backoff's
 * timer closes it, whatever the wall clock reads, and admits the retry unless
 * a publication is queued or running or no demand is pending. Another timer
 * admits nothing; while a backoff is open and no attempt is running (whose end
 * arms the next timer; a queued job may be held back for RTK) it sleeps on
 * until that deadline by the wall clock (at most `maxDelayMs`): a backward step
 * of the wall clock makes that retry later, a forward step earlier, by at most
 * the step.
 */
export const admitPublicationRetry = (
  state: InternalControlState,
  queuedAt: number,
  armedFor: number,
  policy: PublicationRetryPolicy,
): StateTransition<PublicationRetryAdmission> => {
  const { retryDueAt, ...publication } = state.publication;
  const busy = publication.queued || publication.running;
  const open = publicationBackoffOpen(state, armedFor);
  if (retryDueAt === undefined || (publication.running && !open)) {
    return transition(state, state, { _tag: 'refused' }, queuedAt);
  }
  if (!open) {
    const delayMs = Math.min(Math.max(retryDueAt - queuedAt, 0), policy.maxDelayMs);
    return transition(state, state, { _tag: 'rearm', delayMs, generation: publication.retryGeneration }, queuedAt);
  }
  const closed = { ...state, publication };
  if (busy || !publicationDemandPending(publication)) {
    return transition(state, closed, { _tag: 'refused' }, queuedAt);
  }
  const queued = queuePublicationJob(closed, queuedAt, 'retry');
  return transition(state, queued.state, { _tag: 'admitted', job: queued.decision }, queuedAt);
};

export const publicationSettleDecision = (
  state: InternalControlState,
  job: PublicationJob,
  now: number,
  settleMs: number,
  maxDeferrals: number,
  minWaitMs = 0,
): { readonly defer: false } | { readonly defer: true; readonly waitMs: number } => {
  if (job.reason !== 'source-wake' || state.publication.explicitRequestPending || job.deferrals >= maxDeferrals) {
    return { defer: false };
  }
  let waitMs: number | undefined;
  for (const source of Object.values(state.sources)) {
    if (!source.enabled || source.availability !== 'detected') {
      continue;
    }
    if (source.queued) {
      return { defer: true, waitMs: 0 };
    }
    if (source.nextDueAt !== undefined) {
      const untilDue = Math.max(0, Date.parse(source.nextDueAt) - now);
      if (untilDue <= settleMs) {
        // A source that is due but not yet queued has a cadence timer about to
        // fire; waiting at least `minWaitMs` keeps a scheduling lag of a few
        // milliseconds from spending the whole deferral budget on zero waits.
        waitMs = Math.min(waitMs ?? settleMs, Math.max(untilDue, minWaitMs));
      }
    }
  }
  return waitMs === undefined ? { defer: false } : { defer: true, waitMs };
};

export const requestPublicationTransition = (
  state: InternalControlState,
  requestedAt: number,
): StateTransition<{ readonly requestGeneration: number; readonly shouldQueue: boolean }> => {
  const shouldQueue = !(state.publication.queued || state.publication.running);
  const requestGeneration = state.publication.requestedGeneration + 1;
  return transition(
    state,
    {
      ...state,
      publication: {
        ...state.publication,
        // The marker stays until an attempt starts: a request that joins a queued
        // or running job rides it, and one whose own job RTK held back is
        // attempted on RTK's wake; neither settles nor waits for a retry.
        explicitRequestPending: true,
        requestedGeneration: requestGeneration,
      },
    },
    { requestGeneration, shouldQueue },
    requestedAt,
  );
};

export const scheduleSourceTransition = (
  state: InternalControlState,
  sourceId: CollectionSourceId,
  dueAt: number,
  modifiedAt: number,
): StateTransition<boolean> => {
  const source = state.sources[sourceId];
  if (!source.enabled || source.availability !== 'detected' || source.queued || source.running) {
    return transition(state, state, false, modifiedAt);
  }
  return transition(
    state,
    withSourceState(state, sourceId, (entry) => ({
      ...entry,
      lifecycle: 'scheduled',
      nextDueAt: toIso(dueAt),
    })),
    true,
    modifiedAt,
  );
};

export const applyDetectionTransition = (
  state: InternalControlState,
  sourceId: CollectionSourceId,
  detection: SourceDetectionResult,
  modifiedAt: number,
): StateTransition<{
  readonly cancelTimer: boolean;
  readonly shouldQueue: boolean;
  readonly wakePublication: boolean;
}> => {
  const current = state.sources[sourceId];
  const cancelTimer = detection.availability !== 'detected';
  const lifecycle = lifecycleAfterDetection(current, detection.availability);
  const next = withSourceState(state, sourceId, (entry) => {
    const { nextDueAt: _nextDueAt, ...entryWithoutDueAt } = entry;
    return {
      ...(cancelTimer ? entryWithoutDueAt : entry),
      availability: detection.availability,
      lifecycle,
      reason: entry.enabled ? detection.reason : { code: 'policy-disabled', message: 'Collection is disabled.' },
    };
  });
  return transition(
    state,
    next,
    {
      cancelTimer,
      shouldQueue: current.enabled && detection.availability === 'detected' && !current.queued && !current.running,
      wakePublication: rtkHoldEndedWithDemand(state, next),
    },
    modifiedAt,
  );
};

/** Why a queued job was skipped at start: the policy, the availability detection reported, or a stale revision. */
const skippedJobReason = (source: InternalSourceState): SourceReason => {
  if (!source.enabled) {
    return { code: 'policy-disabled', message: 'Collection is disabled.' };
  }
  if (source.availability !== 'detected') {
    return source.reason;
  }
  return { code: 'stale-policy', message: 'A stale queued job was skipped.' };
};

export const startSourceJobTransition = (
  state: InternalControlState,
  job: SourceJob,
  startedAt: number,
): StateTransition<SourceStartDecision> => {
  const source = state.sources[job.sourceId];
  const valid =
    source.queued &&
    source.enabled &&
    source.availability === 'detected' &&
    source.policyRevision === job.policyRevision;
  const queueDepth = Math.max(0, state.queueDepth - 1);
  if (!valid) {
    const skipped = withSourceState({ ...state, queueDepth }, job.sourceId, (entry) => ({
      ...entry,
      lastOutcome: 'skipped',
      lifecycle: lifecycleForIdleSource(entry),
      queued: false,
      reason: skippedJobReason(entry),
    }));
    // A stale revision is admitted again in this step: no other step sees the source, RTK included, without its job.
    const requeued =
      source.policyRevision === job.policyRevision
        ? { decision: undefined, state: skipped }
        : admitSourceJob(skipped, job.sourceId, true, startedAt, job.trigger);
    return transition(
      state,
      requeued.state,
      {
        ...(requeued.decision === undefined ? {} : { requeuedJob: requeued.decision }),
        rtkTargetGeneration: state.rtkRequiredGeneration,
        run: false,
        startedAt,
      },
      startedAt,
    );
  }
  const next = withSourceState({ ...state, queueDepth }, job.sourceId, (entry) => {
    const { progress: _progress, ...rest } = entry;
    return {
      ...rest,
      lastStartedAt: toIso(startedAt),
      lifecycle: 'running',
      queueDelayMs: sanitizeDuration(startedAt - job.queuedAt, sourceControlBounds.maxQueueDelayMs),
      queued: false,
      reason: { code: 'none' },
      running: true,
      warnings: [],
    };
  });
  return transition(state, next, { rtkTargetGeneration: state.rtkRequiredGeneration, run: true, startedAt }, startedAt);
};

export const cancelQueuedSourceJobTransition = (
  state: InternalControlState,
  job: SourceJob,
  modifiedAt: number,
): StateTransition<{ readonly wakePublication: boolean }> => {
  const source = state.sources[job.sourceId];
  if (!source.queued) {
    return transition(state, state, { wakePublication: false }, modifiedAt);
  }
  const next = withSourceState({ ...state, queueDepth: Math.max(0, state.queueDepth - 1) }, job.sourceId, (entry) => {
    const { nextDueAt: _nextDueAt, ...entryWithoutDueAt } = entry;
    return {
      ...entryWithoutDueAt,
      lifecycle: lifecycleForIdleSource(entry),
      queued: false,
    };
  });
  return transition(state, next, { wakePublication: rtkHoldEndedWithDemand(state, next) }, modifiedAt);
};

export const updateSourceProgressTransition = (
  state: InternalControlState,
  sourceId: CollectionSourceId,
  progress: SourceProgress,
  modifiedAt: number,
): StateTransition<void> => {
  if (!state.sources[sourceId].running) {
    return transition(state, state, undefined, modifiedAt);
  }
  return transition(
    state,
    withSourceState(state, sourceId, (entry) => ({ ...entry, progress: sanitizeProgress(progress) })),
    undefined,
    modifiedAt,
  );
};

export const finishSourceJobTransition = (
  state: InternalControlState,
  job: SourceJob,
  startedAt: number,
  rtkTargetGeneration: number,
  completion: SourceExecutionCompletion,
  finishedAt: number,
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: legacy, plan 127
): StateTransition<SourceFinishDecision> => {
  const source = state.sources[job.sourceId];
  const result = completion._tag === 'success' ? completion.result : undefined;
  const unavailable = result?.unavailable;
  const successfulAvailable = completion._tag === 'success' && !unavailable;
  const warnings = result ? sanitizeWarnings(result.warnings) : [];
  const availability = unavailable ? 'not-detected' : source.availability;
  const lastOutcome = outcomeAfterRun(completion, unavailable, warnings.length);
  const changed = result?.changed === true && !unavailable;
  const servedProjectionChanged = (changed || result?.servedProjectionChanged === true) && !unavailable;
  let dirtyGeneration = state.publication.dirtyGeneration;
  let rtkRequiredGeneration = state.rtkRequiredGeneration;
  let rtkCompletedGeneration = state.rtkCompletedGeneration;
  const rtkAvailable = state.sources['rtk.savings'];
  const needsRtk =
    changed && sourceNeedsRtk(job.sourceId) && rtkAvailable.enabled && rtkAvailable.availability === 'detected';
  if (servedProjectionChanged) {
    dirtyGeneration++;
    if (needsRtk) {
      rtkRequiredGeneration = dirtyGeneration;
    }
  }
  if (job.sourceId === 'rtk.savings') {
    rtkCompletedGeneration = Math.max(rtkCompletedGeneration, rtkTargetGeneration);
  }
  const releasedRtkDependency =
    job.sourceId === 'rtk.savings' &&
    state.rtkRequiredGeneration > state.rtkCompletedGeneration &&
    rtkCompletedGeneration >= state.rtkRequiredGeneration;
  const { progress: _progress, ...sourceWithoutProgress } = source;
  const nextSource: InternalSourceState = {
    ...sourceWithoutProgress,
    availability,
    durationMs: sanitizeDuration(finishedAt - startedAt, sourceControlBounds.maxDurationMs),
    lastFinishedAt: toIso(finishedAt),
    lastOutcome,
    lifecycle: source.enabled && availability === 'detected' ? 'scheduled' : 'dormant',
    reason: reasonAfterCompletion(completion, unavailable, source.enabled),
    running: false,
    warnings,
    ...(result === undefined
      ? {}
      : { inputCount: sanitizeCount(result.inputCount), outputCount: sanitizeCount(result.outputCount) }),
    ...(successfulAvailable ? { lastSuccessAt: toIso(finishedAt) } : {}),
  };
  const nextState = withSourceState(
    {
      ...state,
      publication: {
        ...state.publication,
        dirtyGeneration,
        requestedGeneration: state.publication.requestedGeneration + (servedProjectionChanged ? 1 : 0),
      },
      rtkCompletedGeneration,
      rtkRequiredGeneration,
    },
    job.sourceId,
    () => nextSource,
  );
  const needsRtkRerun = job.sourceId === 'rtk.savings' && rtkRequiredGeneration > rtkCompletedGeneration;
  // The RTK dependency is admitted in this step: no other worker sees the target raised without its job.
  // RTK is enabled whenever it is needed, so it is a configured source.
  const rtk =
    needsRtk || needsRtkRerun
      ? admitSourceJob(nextState, 'rtk.savings', true, finishedAt, 'dependency')
      : { decision: undefined, state: nextState };
  const needsPublicationWake =
    servedProjectionChanged || releasedRtkDependency || rtkHoldEndedWithDemand(state, rtk.state);
  return transition(
    state,
    rtk.state,
    {
      changed,
      detected: availability === 'detected',
      enabled: source.enabled,
      needsPublicationWake,
      ...(rtk.decision === undefined ? {} : { rtkJob: rtk.decision }),
      servedProjectionChanged,
      ...(servedProjectionChanged ? { publicationDataGeneration: dirtyGeneration } : {}),
      // Unchanged by an RTK-only release, `dirtyGeneration` is then the producer data it lets through.
      ...(needsPublicationWake ? { publicationWaitGeneration: dirtyGeneration } : {}),
    },
    finishedAt,
  );
};

export const startPublicationJobTransition = (
  state: InternalControlState,
  startedAt: number,
): StateTransition<PublicationStartDecision> => {
  const queueDepth = Math.max(0, state.queueDepth - 1);
  if (rtkHoldsPublication(state)) {
    return transition(
      state,
      { ...state, publication: { ...state.publication, queued: false }, queueDepth },
      { ready: false },
      startedAt,
    );
  }
  return transition(
    state,
    {
      ...state,
      publication: { ...state.publication, explicitRequestPending: false, queued: false, running: true },
      queueDepth,
    },
    {
      dataTarget: state.publication.dirtyGeneration,
      previousPublishedGeneration: state.publication.publishedGeneration,
      ready: true,
      requestTarget: state.publication.requestedGeneration,
      startedAt,
    },
    startedAt,
  );
};

/**
 * The automatic retry delay after `consecutiveFailures` failed attempts:
 * doubling from `baseMs`, capped at `maxDelayMs`; undefined once the
 * automatic retries are spent (ADR 0097).
 */
export const publicationRetryDelayMs = (
  consecutiveFailures: number,
  policy: PublicationRetryPolicy,
): number | undefined =>
  consecutiveFailures > policy.maxAutomaticRetries
    ? undefined
    : Math.min(policy.baseMs * 2 ** (consecutiveFailures - 1), policy.maxDelayMs);

const failedPublicationFollowUp = (
  publication: InternalPublicationState,
  pending: boolean,
  policy: PublicationRetryPolicy,
): PublicationFinishDecision => {
  // An explicit request that joined this attempt queued no job of its own and
  // lies beyond its request target: it is attempted now, whatever the budget.
  if (publication.explicitRequestPending) {
    return { requeue: 'now' };
  }
  const delayMs = publicationRetryDelayMs(publication.consecutiveFailures + 1, policy);
  return pending && delayMs !== undefined
    ? { delayMs, generation: publication.retryGeneration + 1, requeue: 'after' }
    : { requeue: 'none' };
};

export const finishPublicationJobTransition = (
  state: InternalControlState,
  startedAt: number,
  requestTarget: number,
  dataTarget: number,
  result: { readonly publishedAt?: string; readonly revision?: string } | undefined,
  finishedAt: number,
  policy: PublicationRetryPolicy,
): StateTransition<PublicationFinishDecision> => {
  const publishedGeneration = result
    ? Math.max(state.publication.publishedGeneration, dataTarget)
    : state.publication.publishedGeneration;
  const acknowledgedRequestGeneration = result
    ? Math.max(state.publication.acknowledgedRequestGeneration, requestTarget)
    : state.publication.acknowledgedRequestGeneration;
  const pending =
    state.publication.dirtyGeneration > publishedGeneration ||
    state.publication.requestedGeneration > acknowledgedRequestGeneration;
  const followUp: PublicationFinishDecision = result
    ? { requeue: pending ? 'now' : 'none' }
    : failedPublicationFollowUp(state.publication, pending, policy);
  const { retryDueAt: _previousRetryDueAt, ...publication } = state.publication;
  const next = {
    ...state,
    publication: {
      ...publication,
      acknowledgedRequestGeneration,
      consecutiveFailures: result ? 0 : state.publication.consecutiveFailures + 1,
      lastDurationMs: sanitizeDuration(finishedAt - startedAt, sourceControlBounds.maxDurationMs),
      lastOutcome: result ? ('success' as const) : ('failed' as const),
      publishedGeneration,
      running: false,
      ...(followUp.requeue === 'after'
        ? { retryDueAt: finishedAt + followUp.delayMs, retryGeneration: followUp.generation }
        : {}),
      ...(result
        ? {
            lastPublishedAt: result.publishedAt ?? toIso(finishedAt),
            ...(result.revision === undefined ? {} : { revision: result.revision }),
          }
        : {}),
    },
  };
  return transition(state, next, followUp, finishedAt);
};

export const setSourcePolicyTransition = (
  state: InternalControlState,
  sourceId: CollectionSourceId,
  enabled: boolean,
  modifiedAt: number,
): StateTransition<{ readonly shouldQueue: boolean; readonly wakePublication: boolean }> => {
  const current = state.sources[sourceId];
  if (current.enabled === enabled) {
    return transition(state, state, { shouldQueue: false, wakePublication: false }, modifiedAt);
  }
  const next = withSourceState(state, sourceId, (entry) => {
    const { nextDueAt: _nextDueAt, ...entryWithoutDueAt } = entry;
    return {
      ...(enabled ? entry : entryWithoutDueAt),
      enabled,
      lifecycle: lifecycleAfterPolicyChange(entry, enabled),
      policyRevision: entry.policyRevision + 1,
      reason: enabled
        ? reasonForAvailability(entry.availability)
        : { code: 'policy-disabled', message: 'Collection is disabled.' },
    };
  });
  return transition(
    state,
    next,
    {
      shouldQueue: enabled && current.availability === 'detected' && !current.queued && !current.running,
      wakePublication: rtkHoldEndedWithDemand(state, next),
    },
    modifiedAt,
  );
};
