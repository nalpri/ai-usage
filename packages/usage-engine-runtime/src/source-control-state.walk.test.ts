import { describe, expect, test } from 'bun:test';
import {
  type CollectionSourceId,
  collectionSourceDefinitions,
  parseSourceControlSnapshot,
  type SourceAvailability,
  type SourceProgressPhase,
} from '@ai-usage/report-core/source-control';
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
  type PublicationJob,
  type PublicationRetryPolicy,
  publicationDemandPending,
  requestPublicationTransition,
  type SourceExecutionCompletion,
  type SourceJob,
  scheduleSourceTransition,
  setSourcePolicyTransition,
  sourceControlView,
  startPublicationJobTransition,
  startSourceJobTransition,
  updateSourceProgressTransition,
} from './source-control-state';

/**
 * A seeded random walk over the pure source-control transitions. Each step picks one of the ten
 * transitions with valid arguments, the way the runtime calls them: a job is started, cancelled or
 * finished only while the walk holds it, a publication is finished only while it runs. Jobs enter
 * the queue through `admitSourceJob` and `admitPublicationJob` whenever a transition's decision
 * says the runtime would queue one (a finish that needs RTK admits that job itself, in the same
 * step; the policy command requests a publication). In the late-wake walks a publication wake can
 * also arrive late, in a later `deliverLateWake` step, as the runtime admits a wake after the step
 * that computed it; the other walks admit every wake in its own step, so a lost wake is caught there
 * with no wake in flight to cover it. After every step the invariants below must hold; a failure
 * names its walk, seed and step, so `walk(seed, sourceIds, lateWakes)` replays it exactly.
 */

const SEEDS = 200;
const STEPS = 200;
const SOURCE_IDS: readonly CollectionSourceId[] = collectionSourceDefinitions.map(({ id }) => id);
// A producer, a source RTK does not wait for, and RTK: walks over them reach the RTK holds and their endings.
const RTK_FOCUS_SOURCE_IDS: readonly CollectionSourceId[] = ['claude.sessions', 'checkouts.status', 'rtk.savings'];
const AVAILABILITIES: readonly SourceAvailability[] = ['detected', 'detected', 'not-detected', 'misconfigured'];
const PROGRESS_PHASES: readonly SourceProgressPhase[] = ['discovering', 'reading', 'normalizing', 'importing'];
// The runtime's policy (source-control.ts): 1, 2, 4, 8, 16 and 32 s, then only on new demand.
const RETRY_POLICY: PublicationRetryPolicy = { baseMs: 1000, maxAutomaticRetries: 6, maxDelayMs: 60_000 };

type Random = () => number;

// biome-ignore-start lint/suspicious/noBitwiseOperators: mulberry32 is defined by 32-bit integer arithmetic.
const mulberry32 = (seed: number): Random => {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d_2b_79_f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), state | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
};
// biome-ignore-end lint/suspicious/noBitwiseOperators: end of mulberry32.

const integerBelow = (random: Random, bound: number): number => Math.floor(random() * bound);

const pick = <Item>(random: Random, items: readonly Item[]): Item => {
  const item = items[integerBelow(random, items.length)];
  if (item === undefined) {
    throw new Error('pick needs a non-empty list');
  }
  return item;
};

const completionOf = (random: Random): SourceExecutionCompletion => {
  const roll = integerBelow(random, 6);
  if (roll === 0) {
    return { _tag: 'failed', cause: { tag: 'Error' }, failureKind: 'source-run-error' };
  }
  if (roll === 1) {
    return { _tag: 'timed-out', failureKind: 'source-timeout' };
  }
  return {
    _tag: 'success',
    result: {
      changed: random() < 0.6,
      inputCount: integerBelow(random, 50),
      outputCount: integerBelow(random, 50),
      ...(random() < 0.2 ? { servedProjectionChanged: true } : {}),
      ...(roll === 2 ? { unavailable: { code: 'input-missing' as const, message: 'Input is missing.' } } : {}),
      warnings: random() < 0.2 ? [{ code: 'walk-warning' }] : [],
    },
  };
};

interface RunningSourceJob {
  readonly job: SourceJob;
  readonly rtkTargetGeneration: number;
  readonly startedAt: number;
}

interface RunningPublication {
  readonly dataTarget: number;
  readonly requestTarget: number;
  readonly startedAt: number;
}

/** What the runtime holds besides the state: the queued jobs, the runs in flight and the retry timer. */
interface WalkRuntime {
  /** The targets of the last failed attempt: once the automatic retries are spent, only newer demand is owed one. */
  lastFailedAttempt: { readonly dataTarget: number; readonly requestTarget: number } | undefined;
  /**
   * Publication wakes a decision asked for that have not reached the admission yet, oldest first:
   * the runtime admits a wake in a later step than the one that computed it, so another attempt
   * can start and finish in between. Each is admitted by a `deliverLateWake` step.
   */
  readonly lateWakes: Exclude<PublicationJob['reason'], 'retry'>[];
  /** Late wakes that reached the admission with nothing owed. */
  lateWakesWithNothingOwed: number;
  now: number;
  /** Whether the next policy write fails; its own seeded stream, so it leaves the steps' choices unchanged. */
  readonly policyWriteFails: () => boolean;
  publicationJob: PublicationJob | undefined;
  publicationRun: RunningPublication | undefined;
  queuedSourceJobs: SourceJob[];
  /** When the publication retry timer fires, as the runtime's timer fiber would; undefined without one. */
  retryTimer: { readonly firesAt: number; readonly generation: number } | undefined;
  /** The RTK holds a detection, a skipped RTK start or a policy change ended with an attempt owed: their decision woke it. */
  readonly rtkHoldsEnded: { detection: number; policy: number; skippedStart: number };
  runningSourceJobs: RunningSourceJob[];
  /** The sources the steps pick from. */
  readonly sourceIds: readonly CollectionSourceId[];
  state: InternalControlState;
  /** Whether the next wake arrives late; its own seeded stream, so it leaves the steps' choices unchanged. */
  readonly wakeArrivesLate: () => boolean;
}

type StepName =
  | 'applyDetection'
  | 'cancelQueuedSourceJob'
  | 'deliverLateWake'
  | 'finishPublicationJob'
  | 'finishSourceJob'
  | 'requestPublication'
  | 'scheduleSource'
  | 'setSourcePolicy'
  | 'startPublicationJob'
  | 'startSourceJob'
  | 'updateSourceProgress';

const admitSource = (runtime: WalkRuntime, sourceId: CollectionSourceId, trigger: SourceJob['trigger']): void => {
  const admitted = admitSourceJob(runtime.state, sourceId, true, runtime.now, trigger);
  runtime.state = admitted.state;
  if (admitted.decision) {
    runtime.queuedSourceJobs.push(admitted.decision);
  }
};

/** Holds an admitted publication job: at most one publication is queued or running. */
const holdPublicationJob = (runtime: WalkRuntime, job: PublicationJob): void => {
  if (runtime.publicationJob || runtime.publicationRun) {
    throw new Error('a second publication was admitted while one was queued or running');
  }
  runtime.publicationJob = job;
};

const deliverWake = (runtime: WalkRuntime, reason: Exclude<PublicationJob['reason'], 'retry'>): void => {
  const admitted = admitPublicationJob(runtime.state, runtime.now, reason);
  runtime.state = admitted.state;
  if (admitted.decision) {
    holdPublicationJob(runtime, admitted.decision);
  }
};

/** A wake a decision asked for: admitted in this step, or later by `deliverLateWake`. */
const admitPublication = (runtime: WalkRuntime, reason: Exclude<PublicationJob['reason'], 'retry'>): void => {
  if (runtime.wakeArrivesLate()) {
    runtime.lateWakes.push(reason);
    return;
  }
  deliverWake(runtime, reason);
};

const takeAt = <Item>(items: Item[], index: number): Item => {
  const [item] = items.splice(index, 1);
  if (item === undefined) {
    throw new Error('takeAt needs an index inside the list');
  }
  return item;
};

/** The steps whose preconditions hold in `runtime`; the always-valid ones are always listed. */
const availableSteps = (runtime: WalkRuntime): StepName[] => [
  'applyDetection',
  'requestPublication',
  'scheduleSource',
  'setSourcePolicy',
  'updateSourceProgress',
  ...(runtime.queuedSourceJobs.length > 0 ? (['startSourceJob', 'cancelQueuedSourceJob'] as const) : []),
  ...(runtime.lateWakes.length > 0 ? (['deliverLateWake'] as const) : []),
  ...(runtime.runningSourceJobs.length > 0 ? (['finishSourceJob'] as const) : []),
  ...(runtime.publicationJob && !runtime.publicationRun ? (['startPublicationJob'] as const) : []),
  ...(runtime.publicationRun ? (['finishPublicationJob'] as const) : []),
];

const sourceSteps = {
  applyDetection: (runtime: WalkRuntime, random: Random): void => {
    const sourceId = pick(random, runtime.sourceIds);
    const availability = pick(random, AVAILABILITIES);
    const applied = applyDetectionTransition(
      runtime.state,
      sourceId,
      { availability, reason: availability === 'detected' ? { code: 'none' } : { code: 'input-missing' } },
      runtime.now,
    );
    runtime.state = applied.state;
    if (applied.decision.wakePublication) {
      runtime.rtkHoldsEnded.detection += 1;
      admitPublication(runtime, 'source-wake');
    }
    if (applied.decision.shouldQueue) {
      admitSource(runtime, sourceId, 'detection');
    }
  },
  cancelQueuedSourceJob: (runtime: WalkRuntime, random: Random): void => {
    const job = takeAt(runtime.queuedSourceJobs, integerBelow(random, runtime.queuedSourceJobs.length));
    const cancelled = cancelQueuedSourceJobTransition(runtime.state, job, runtime.now);
    runtime.state = cancelled.state;
    if (cancelled.decision.wakePublication) {
      runtime.rtkHoldsEnded.skippedStart += 1;
      admitPublication(runtime, 'source-wake');
    }
  },
  finishSourceJob: (runtime: WalkRuntime, random: Random): void => {
    const run = takeAt(runtime.runningSourceJobs, integerBelow(random, runtime.runningSourceJobs.length));
    const finished = finishSourceJobTransition(
      runtime.state,
      run.job,
      run.startedAt,
      run.rtkTargetGeneration,
      completionOf(random),
      runtime.now,
    );
    runtime.state = finished.state;
    // As runSourceJobBody does: it offers the RTK job the finish admitted, then wakes the publication.
    if (finished.decision.rtkJob) {
      runtime.queuedSourceJobs.push(finished.decision.rtkJob);
    }
    if (finished.decision.needsPublicationWake) {
      admitPublication(runtime, 'source-wake');
    }
  },
  scheduleSource: (runtime: WalkRuntime, random: Random): void => {
    const dueAt = runtime.now + integerBelow(random, 60_000);
    runtime.state = scheduleSourceTransition(runtime.state, pick(random, runtime.sourceIds), dueAt, runtime.now).state;
  },
  // As the policy command does: the policy applies at once and wakes a publication whose RTK hold it
  // ended; once the policy is saved, it admits the run and requests a publication. A failed write
  // does neither: its rollback is another policy change, which a later step makes.
  setSourcePolicy: (runtime: WalkRuntime, random: Random): void => {
    const sourceId = pick(random, runtime.sourceIds);
    const changed = setSourcePolicyTransition(runtime.state, sourceId, random() < 0.6, runtime.now);
    runtime.state = changed.state;
    if (changed.decision.wakePublication) {
      runtime.rtkHoldsEnded.policy += 1;
      admitPublication(runtime, 'source-wake');
    }
    if (runtime.policyWriteFails()) {
      return;
    }
    if (changed.decision.shouldQueue) {
      admitSource(runtime, sourceId, 'manual');
    }
    publicationSteps.requestPublication(runtime);
  },
  startSourceJob: (runtime: WalkRuntime, random: Random): void => {
    const job = takeAt(runtime.queuedSourceJobs, integerBelow(random, runtime.queuedSourceJobs.length));
    const started = startSourceJobTransition(runtime.state, job, runtime.now);
    runtime.state = started.state;
    if (started.decision.run) {
      runtime.runningSourceJobs.push({
        job,
        rtkTargetGeneration: started.decision.rtkTargetGeneration,
        startedAt: started.decision.startedAt,
      });
    } else if (started.decision.requeuedJob) {
      // A stale job requeued itself in the skipping step; the runtime offers it to its queue.
      runtime.queuedSourceJobs.push(started.decision.requeuedJob);
    }
  },
  updateSourceProgress: (runtime: WalkRuntime, random: Random): void => {
    const total = integerBelow(random, 100) + 1;
    runtime.state = updateSourceProgressTransition(
      runtime.state,
      pick(random, runtime.sourceIds),
      { completed: integerBelow(random, total + 1), phase: pick(random, PROGRESS_PHASES), total },
      runtime.now,
    ).state;
  },
} as const;

const publicationSteps = {
  // The oldest wake in flight reaches the admission, whatever ran since its decision computed it.
  deliverLateWake: (runtime: WalkRuntime): void => {
    const reason = runtime.lateWakes.shift();
    if (reason === undefined) {
      throw new Error('deliverLateWake needs a late wake');
    }
    if (!publicationDemandPending(runtime.state.publication)) {
      runtime.lateWakesWithNothingOwed += 1;
    }
    deliverWake(runtime, reason);
  },
  finishPublicationJob: (runtime: WalkRuntime, random: Random): boolean => {
    const run = runtime.publicationRun;
    if (!run) {
      throw new Error('finishPublicationJob needs a running publication');
    }
    runtime.publicationRun = undefined;
    const succeeded = random() < 0.75;
    const finished = finishPublicationJobTransition(
      runtime.state,
      run.startedAt,
      run.requestTarget,
      run.dataTarget,
      succeeded ? { revision: `revision-${runtime.now}` } : undefined,
      runtime.now,
      RETRY_POLICY,
    );
    runtime.state = finished.state;
    runtime.lastFailedAttempt = succeeded
      ? undefined
      : { dataTarget: run.dataTarget, requestTarget: run.requestTarget };
    // As followPublicationAttempt does: a success or an immediate requeue ends the retry timer,
    // `now` queues at once and `after` (re)arms the timer.
    const follow = finished.decision;
    if (succeeded || follow.requeue === 'now') {
      runtime.retryTimer = undefined;
    }
    if (follow.requeue === 'now') {
      admitPublication(runtime, 'request');
    } else if (follow.requeue === 'after') {
      runtime.retryTimer = { firesAt: runtime.now + follow.delayMs, generation: follow.generation };
    }
    return succeeded;
  },
  requestPublication: (runtime: WalkRuntime): void => {
    const requested = requestPublicationTransition(runtime.state, runtime.now);
    runtime.state = requested.state;
    if (requested.decision.shouldQueue) {
      admitPublication(runtime, 'request');
    }
  },
  startPublicationJob: (runtime: WalkRuntime): void => {
    runtime.publicationJob = undefined;
    const started = startPublicationJobTransition(runtime.state, runtime.now);
    runtime.state = started.state;
    if (started.decision.ready) {
      runtime.publicationRun = {
        dataTarget: started.decision.dataTarget,
        requestTarget: started.decision.requestTarget,
        startedAt: started.decision.startedAt,
      };
    }
  },
} as const;

/**
 * Fires the retry timer once the clock reached it: the runtime then admits the retry of the
 * backoff it was armed for, or sleeps again for the open one.
 */
const fireDueRetryTimer = (runtime: WalkRuntime): void => {
  const timer = runtime.retryTimer;
  if (timer === undefined || runtime.now < timer.firesAt) {
    return;
  }
  runtime.retryTimer = undefined;
  const admitted = admitPublicationRetry(runtime.state, runtime.now, timer.generation, RETRY_POLICY);
  runtime.state = admitted.state;
  if (admitted.decision._tag === 'admitted') {
    holdPublicationJob(runtime, admitted.decision.job);
  } else if (admitted.decision._tag === 'rearm') {
    runtime.retryTimer = { firesAt: runtime.now + admitted.decision.delayMs, generation: admitted.decision.generation };
  }
};

/** Applies one step and reports whether it was a successful publication finish. */
const applyStep = (runtime: WalkRuntime, step: StepName, random: Random): boolean => {
  switch (step) {
    case 'deliverLateWake':
      publicationSteps.deliverLateWake(runtime);
      return false;
    case 'finishPublicationJob':
      return publicationSteps.finishPublicationJob(runtime, random);
    case 'requestPublication':
      publicationSteps.requestPublication(runtime);
      return false;
    case 'startPublicationJob':
      publicationSteps.startPublicationJob(runtime);
      return false;
    default:
      sourceSteps[step](runtime, random);
      return false;
  }
};

/**
 * A queued job whose source detection then reports missing: the state plan 142 F found the view
 * rejected (seed 2 step 55, 52 of 200 seeds). The walk must keep reaching it.
 */
const hasQueuedUndetectedSource = (state: InternalControlState): boolean =>
  Object.values(state.sources).some((source) => source.queued && source.availability !== 'detected');

/** RTK holds publications back: enabled, detected, behind, with a job queued or running that can catch up. */
const rtkHolds = ({ rtkCompletedGeneration, rtkRequiredGeneration, sources }: InternalControlState): boolean => {
  const rtk = sources['rtk.savings'];
  return (
    rtk.enabled &&
    rtk.availability === 'detected' &&
    rtkRequiredGeneration > rtkCompletedGeneration &&
    (rtk.queued || rtk.running)
  );
};

/** Every invariant broken between `before` and `after`, as messages; empty when all hold. */
const brokenInvariants = (
  before: InternalControlState,
  after: InternalControlState,
  successfulPublicationFinish: boolean,
): string[] => {
  const broken: string[] = [];
  try {
    parseSourceControlSnapshot(sourceControlView(after));
  } catch (error) {
    broken.push(`the view no longer parses: ${error instanceof Error ? error.message : String(error)}`);
  }
  const previous = before.publication;
  const next = after.publication;
  if (next.requestedGeneration < previous.requestedGeneration) {
    broken.push(`requestedGeneration fell from ${previous.requestedGeneration} to ${next.requestedGeneration}`);
  }
  if (next.publishedGeneration < previous.publishedGeneration) {
    broken.push(`publishedGeneration fell from ${previous.publishedGeneration} to ${next.publishedGeneration}`);
  }
  if (next.acknowledgedRequestGeneration > next.requestedGeneration) {
    broken.push(
      `acknowledgedRequestGeneration ${next.acknowledgedRequestGeneration} exceeds requestedGeneration ${next.requestedGeneration}`,
    );
  }
  if (next.acknowledgedRequestGeneration !== previous.acknowledgedRequestGeneration && !successfulPublicationFinish) {
    broken.push('acknowledgedRequestGeneration moved without a successful publication finish');
  }
  if (after.queueDepth < 0) {
    broken.push(`queueDepth is ${after.queueDepth}`);
  }
  if (next.running && !previous.running && rtkHolds(before)) {
    broken.push('an attempt started while RTK held publications back');
  }
  // A pending explicit request is owed demand, so the admission never refuses it for want of demand.
  if (next.explicitRequestPending && !publicationDemandPending(next)) {
    broken.push('an explicit request is pending while nothing is owed');
  }
  // Demand falls only when an attempt finishes, so a job admitted with demand keeps it until it ran.
  if ((next.queued || next.running) && !publicationDemandPending(next)) {
    broken.push(
      `a publication is ${next.running ? 'running' : 'queued'} while nothing is owed: ` +
        `dirty ${next.dirtyGeneration} published ${next.publishedGeneration}, ` +
        `requested ${next.requestedGeneration} acknowledged ${next.acknowledgedRequestGeneration}, ` +
        `retryDueAt ${next.retryDueAt ?? 'none'}, consecutiveFailures ${next.consecutiveFailures}`,
    );
  }
  return broken;
};

/**
 * A publication attempt that is owed is never left with nothing that will start it: when demand is
 * pending and no publication is queued or running, RTK holds it (enabled, detected, behind, with a
 * job queued or running that can release it), or the demand is not explicit and either the open
 * backoff's timer will retry it or the automatic retries are spent and the demand is no newer than
 * the last failed attempt covered (ADR 0097: then only new demand starts an attempt). Returns the broken rule with the state fields that matter, or undefined.
 */
const unownedPublicationDemand = (runtime: WalkRuntime): string | undefined => {
  const { publication, rtkCompletedGeneration, rtkRequiredGeneration, sources } = runtime.state;
  // A wake in flight will reach the admission: it owns the demand until then.
  if (
    !publicationDemandPending(publication) ||
    publication.queued ||
    publication.running ||
    runtime.lateWakes.length > 0
  ) {
    return;
  }
  const rtk = sources['rtk.savings'];
  const failed = runtime.lastFailedAttempt;
  const retriesSpentOnThisDemand =
    publication.consecutiveFailures > RETRY_POLICY.maxAutomaticRetries &&
    failed !== undefined &&
    publication.dirtyGeneration <= failed.dataTarget &&
    publication.requestedGeneration <= failed.requestTarget;
  const retryOwns =
    !publication.explicitRequestPending &&
    ((publication.retryDueAt !== undefined && runtime.retryTimer !== undefined) || retriesSpentOnThisDemand);
  if (rtkHolds(runtime.state) || retryOwns) {
    return;
  }
  return (
    'an owed publication attempt has nothing that will start it: ' +
    `explicitRequestPending ${publication.explicitRequestPending}, ` +
    `dirty ${publication.dirtyGeneration} published ${publication.publishedGeneration}, ` +
    `requested ${publication.requestedGeneration} acknowledged ${publication.acknowledgedRequestGeneration}, ` +
    `rtk ${rtk.enabled ? 'enabled' : 'disabled'} ${rtk.availability} queued ${rtk.queued} running ${rtk.running}, ` +
    `rtk required ${rtkRequiredGeneration} completed ${rtkCompletedGeneration}, ` +
    `retryDueAt ${publication.retryDueAt ?? 'none'}, consecutiveFailures ${publication.consecutiveFailures}`
  );
};
const newRuntime = (seed: number, sourceIds: readonly CollectionSourceId[], lateWakes: boolean): WalkRuntime => ({
  lastFailedAttempt: undefined,
  lateWakes: [],
  lateWakesWithNothingOwed: 0,
  now: 1000,
  publicationJob: undefined,
  publicationRun: undefined,
  queuedSourceJobs: [],
  retryTimer: undefined,
  policyWriteFails: (
    (writes: Random) => () =>
      writes() < 0.25
  )(mulberry32(seed + 0x5b_d1_e9_95)),
  rtkHoldsEnded: { detection: 0, policy: 0, skippedStart: 0 },
  runningSourceJobs: [],
  sourceIds,
  state: initialSourceControlState(`walk-${seed}`, SOURCE_IDS, {}, 1000),
  wakeArrivesLate: lateWakes
    ? (
        (lateness: Random) => () =>
          lateness() < 0.3
      )(mulberry32(seed + 0x27_d4_eb_2f))
    : () => false,
});

/**
 * The walks: over every source, and over the RTK focus, whose steps reach the RTK holds far more
 * often. Each runs once with every wake admitted in its own step, so no wake in flight ever covers
 * owed demand, and once with late wakes, which reach the admission after other attempts ran.
 */
const WALKS = [
  { lateWakes: false, name: 'all sources', sourceIds: SOURCE_IDS },
  { lateWakes: false, name: 'RTK focus', sourceIds: RTK_FOCUS_SOURCE_IDS },
  { lateWakes: true, name: 'all sources, late wakes', sourceIds: SOURCE_IDS },
  { lateWakes: true, name: 'RTK focus, late wakes', sourceIds: RTK_FOCUS_SOURCE_IDS },
] as const;

/** Walks `STEPS` steps from the initial state; returns the first broken invariants with their step, and the runtime. */
const walk = (seed: number, sourceIds: readonly CollectionSourceId[], lateWakes: boolean) => {
  const random = mulberry32(seed);
  const runtime = newRuntime(seed, sourceIds, lateWakes);
  for (let index = 0; index < STEPS; index += 1) {
    runtime.now += integerBelow(random, 1000) + 1;
    const before = runtime.state;
    fireDueRetryTimer(runtime);
    const step = pick(random, availableSteps(runtime));
    const successfulPublicationFinish = applyStep(runtime, step, random);
    const unowned = unownedPublicationDemand(runtime);
    const broken = [
      ...brokenInvariants(before, runtime.state, successfulPublicationFinish),
      ...(unowned === undefined ? [] : [unowned]),
    ];
    if (broken.length > 0) {
      return { failure: `seed ${seed}, step ${index} (${step}): ${broken.join('; ')}`, runtime };
    }
  }
  return { failure: undefined, runtime };
};

describe('source control state seeded walk', () => {
  test(`keeps the publication generations, the view and every owed attempt valid over ${SEEDS} seeds of ${STEPS} steps per walk`, () => {
    const failures: string[] = [];
    const focusHoldsEnded = { detection: 0, policy: 0, skippedStart: 0 };
    let lateWakesWithNothingOwed = 0;
    for (const { lateWakes, name, sourceIds } of WALKS) {
      for (let seed = 1; seed <= SEEDS; seed += 1) {
        const { failure, runtime } = walk(seed, sourceIds, lateWakes);
        if (failure) {
          failures.push(`${name}: ${failure}`);
        }
        lateWakesWithNothingOwed += runtime.lateWakesWithNothingOwed;
        // Counted where every wake is admitted in its own step, so no wake in flight hides a lost one.
        if (sourceIds === RTK_FOCUS_SOURCE_IDS && !lateWakes) {
          focusHoldsEnded.detection += runtime.rtkHoldsEnded.detection;
          focusHoldsEnded.skippedStart += runtime.rtkHoldsEnded.skippedStart;
          focusHoldsEnded.policy += runtime.rtkHoldsEnded.policy;
        }
      }
    }

    expect(failures).toEqual([]);
    // The owed-attempt invariant is exercised where it matters: the RTK focus without late wakes
    // reaches holds that a detection, a skipped RTK start and a policy change ended with an attempt
    // owed (a few seeds each).
    expect(focusHoldsEnded.detection).toBeGreaterThan(0);
    expect(focusHoldsEnded.skippedStart).toBeGreaterThan(0);
    expect(focusHoldsEnded.policy).toBeGreaterThan(0);
    // And it reaches wakes that arrive after another attempt served their demand.
    expect(lateWakesWithNothingOwed).toBeGreaterThan(0);
    // A fixed amount of pure computation (4 × SEEDS × STEPS steps): about 6 s alone, more on a CI
    // runner that runs every package's tests at once. The budget only catches a hang.
  }, 60_000);

  test('reaches every transition and a queued source detection lost, so the walk exercises more than the always-valid steps', () => {
    const reached = new Set<StepName>();
    let queuedUndetectedStates = 0;
    for (let seed = 1; seed <= 20; seed += 1) {
      const random = mulberry32(seed);
      const runtime = newRuntime(seed, SOURCE_IDS, true);
      for (let index = 0; index < STEPS; index += 1) {
        runtime.now += integerBelow(random, 1000) + 1;
        fireDueRetryTimer(runtime);
        const step = pick(random, availableSteps(runtime));
        reached.add(step);
        applyStep(runtime, step, random);
        queuedUndetectedStates += hasQueuedUndetectedSource(runtime.state) ? 1 : 0;
      }
    }

    expect(queuedUndetectedStates).toBeGreaterThan(0);
    expect([...reached].sort()).toEqual([
      'applyDetection',
      'cancelQueuedSourceJob',
      'deliverLateWake',
      'finishPublicationJob',
      'finishSourceJob',
      'requestPublication',
      'scheduleSource',
      'setSourcePolicy',
      'startPublicationJob',
      'startSourceJob',
      'updateSourceProgress',
    ]);
  });
});
