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
 * says the runtime would queue one. After every step the invariants below must hold; a failure
 * names its seed and step, so `walk(seed)` replays it exactly.
 */

const SEEDS = 200;
const STEPS = 200;
const SOURCE_IDS: readonly CollectionSourceId[] = collectionSourceDefinitions.map(({ id }) => id);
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
  now: number;
  publicationJob: PublicationJob | undefined;
  publicationRun: RunningPublication | undefined;
  queuedSourceJobs: SourceJob[];
  /** When the publication retry timer fires, as the runtime's timer fiber would; undefined without one. */
  retryTimer: { readonly firesAt: number; readonly generation: number } | undefined;
  runningSourceJobs: RunningSourceJob[];
  state: InternalControlState;
}

type StepName =
  | 'applyDetection'
  | 'cancelQueuedSourceJob'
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

const admitPublication = (runtime: WalkRuntime, reason: Exclude<PublicationJob['reason'], 'retry'>): void => {
  const admitted = admitPublicationJob(runtime.state, runtime.now, reason);
  runtime.state = admitted.state;
  if (admitted.decision) {
    runtime.publicationJob = admitted.decision;
  }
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
  ...(runtime.runningSourceJobs.length > 0 ? (['finishSourceJob'] as const) : []),
  ...(runtime.publicationJob && !runtime.publicationRun ? (['startPublicationJob'] as const) : []),
  ...(runtime.publicationRun ? (['finishPublicationJob'] as const) : []),
];

const sourceSteps = {
  applyDetection: (runtime: WalkRuntime, random: Random): void => {
    const sourceId = pick(random, SOURCE_IDS);
    const availability = pick(random, AVAILABILITIES);
    const applied = applyDetectionTransition(
      runtime.state,
      sourceId,
      { availability, reason: availability === 'detected' ? { code: 'none' } : { code: 'input-missing' } },
      runtime.now,
    );
    runtime.state = applied.state;
    if (applied.decision.shouldQueue) {
      admitSource(runtime, sourceId, 'detection');
    }
  },
  cancelQueuedSourceJob: (runtime: WalkRuntime, random: Random): void => {
    const job = takeAt(runtime.queuedSourceJobs, integerBelow(random, runtime.queuedSourceJobs.length));
    runtime.state = cancelQueuedSourceJobTransition(runtime.state, job, runtime.now).state;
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
    if (finished.decision.needsPublicationWake) {
      admitPublication(runtime, 'source-wake');
    }
  },
  scheduleSource: (runtime: WalkRuntime, random: Random): void => {
    const dueAt = runtime.now + integerBelow(random, 60_000);
    runtime.state = scheduleSourceTransition(runtime.state, pick(random, SOURCE_IDS), dueAt, runtime.now).state;
  },
  setSourcePolicy: (runtime: WalkRuntime, random: Random): void => {
    const sourceId = pick(random, SOURCE_IDS);
    const changed = setSourcePolicyTransition(runtime.state, sourceId, random() < 0.6, runtime.now);
    runtime.state = changed.state;
    if (changed.decision.shouldQueue) {
      admitSource(runtime, sourceId, 'manual');
    }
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
    } else if (started.decision.staleRequeue) {
      admitSource(runtime, job.sourceId, job.trigger);
    }
  },
  updateSourceProgress: (runtime: WalkRuntime, random: Random): void => {
    const total = integerBelow(random, 100) + 1;
    runtime.state = updateSourceProgressTransition(
      runtime.state,
      pick(random, SOURCE_IDS),
      { completed: integerBelow(random, total + 1), phase: pick(random, PROGRESS_PHASES), total },
      runtime.now,
    ).state;
  },
} as const;

const publicationSteps = {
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
    runtime.publicationJob = admitted.decision.job;
  } else if (admitted.decision._tag === 'rearm') {
    runtime.retryTimer = { firesAt: runtime.now + admitted.decision.delayMs, generation: admitted.decision.generation };
  }
};

/** Applies one step and reports whether it was a successful publication finish. */
const applyStep = (runtime: WalkRuntime, step: StepName, random: Random): boolean => {
  switch (step) {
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
  return broken;
};

const newRuntime = (seed: number): WalkRuntime => ({
  now: 1000,
  publicationJob: undefined,
  publicationRun: undefined,
  queuedSourceJobs: [],
  retryTimer: undefined,
  runningSourceJobs: [],
  state: initialSourceControlState(`walk-${seed}`, SOURCE_IDS, {}, 1000),
});

/** Walks `STEPS` steps from the initial state; returns the first broken invariants with their step. */
const walk = (seed: number): string | undefined => {
  const random = mulberry32(seed);
  const runtime = newRuntime(seed);
  for (let index = 0; index < STEPS; index += 1) {
    runtime.now += integerBelow(random, 1000) + 1;
    const before = runtime.state;
    fireDueRetryTimer(runtime);
    const step = pick(random, availableSteps(runtime));
    const successfulPublicationFinish = applyStep(runtime, step, random);
    const broken = brokenInvariants(before, runtime.state, successfulPublicationFinish);
    if (broken.length > 0) {
      return `seed ${seed}, step ${index} (${step}): ${broken.join('; ')}`;
    }
  }
};

describe('source control state seeded walk', () => {
  test(`keeps the publication generations and the view valid over ${SEEDS} seeds of ${STEPS} steps`, () => {
    const failures: string[] = [];
    for (let seed = 1; seed <= SEEDS; seed += 1) {
      const failure = walk(seed);
      if (failure) {
        failures.push(failure);
      }
    }

    expect(failures).toEqual([]);
    // A fixed amount of pure computation (SEEDS × STEPS steps): about 1.5 s alone, above 5 s on a
    // CI runner that runs every package's tests at once. The budget only catches a hang.
  }, 30_000);

  test('reaches every transition and a queued source detection lost, so the walk exercises more than the always-valid steps', () => {
    const reached = new Set<StepName>();
    let queuedUndetectedStates = 0;
    for (let seed = 1; seed <= 20; seed += 1) {
      const random = mulberry32(seed);
      const runtime = newRuntime(seed);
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
