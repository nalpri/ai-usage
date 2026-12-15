import { describe, expect, test } from 'bun:test';
import {
  type CollectionSourceId,
  collectionSourceDefinitions,
  parseSourceControlSnapshot,
  type SourceAvailability,
  type SourceLifecycle,
} from '@ai-usage/report-core/source-control';
import {
  admitPublicationJob as admitPublicationJobUnchecked,
  admitPublicationRetry as admitPublicationRetryUnchecked,
  admitSourceJob as admitSourceJobUnchecked,
  applyDetectionTransition as applyDetectionTransitionUnchecked,
  cancelQueuedSourceJobTransition as cancelQueuedSourceJobTransitionUnchecked,
  finishPublicationJobTransition as finishPublicationJobTransitionUnchecked,
  finishSourceJobTransition as finishSourceJobTransitionUnchecked,
  type InternalControlState,
  type InternalSourceState,
  initialSourceControlState as initialSourceControlStateUnchecked,
  outcomeAfterRun,
  type PublicationJob,
  publicationRetryDelayMs,
  publicationSettleDecision,
  reasonAfterCompletion,
  reasonForAvailability,
  requestPublicationTransition as requestPublicationTransitionUnchecked,
  type SourceJob,
  type StateTransition,
  scheduleSourceTransition as scheduleSourceTransitionUnchecked,
  setSourcePolicyTransition as setSourcePolicyTransitionUnchecked,
  sourceControlView,
  sourceLifecycle,
  startPublicationJobTransition as startPublicationJobTransitionUnchecked,
  startSourceJobTransition as startSourceJobTransitionUnchecked,
} from './source-control-state';

/** A source with the lifecycle it shows, for assertions on the internal state. */
const withLifecycle = (source: InternalSourceState) => ({ ...source, lifecycle: sourceLifecycle(source) });

/**
 * What breaks "the lifecycle a source shows follows from its one job" in `source`, if anything.
 * The exact rule is pinned once, by literal values, in the `sourceLifecycle` table test below.
 */
const incoherence = ({ job }: InternalSourceState, lifecycle: SourceLifecycle): string | undefined => {
  if ((job === 'running') !== (lifecycle === 'running' || lifecycle === 'pausing')) {
    return `job ${job} with lifecycle ${lifecycle}`;
  }
  if (job === 'none' && !(lifecycle === 'scheduled' || lifecycle === 'dormant')) {
    return `no job with lifecycle ${lifecycle}`;
  }
  if (job === 'queued' && !(lifecycle === 'queued' || lifecycle === 'dormant')) {
    return `queued with lifecycle ${lifecycle}`;
  }
  return undefined;
};

/** Throws when the view of `state` is incoherent with its sources' jobs (an assertion helper outside `test()`, as the walk does). */
const expectCoherent = (state: InternalControlState): InternalControlState => {
  const view = sourceControlView(state);
  for (const entry of view.sources) {
    const broken = incoherence(state.sources[entry.id], entry.lifecycle);
    if (broken !== undefined) {
      throw new Error(`${entry.id}: ${broken}`);
    }
  }
  const running = collectionSourceDefinitions.filter(({ id }) => state.sources[id].job === 'running').length;
  if (view.runningCount !== running) {
    throw new Error(`runningCount ${view.runningCount} with ${running} running jobs`);
  }
  return state;
};

/** The transition, checking every state it returns with `expectCoherent`. */
const checked =
  <Args extends unknown[], Decision>(transition: (...args: Args) => StateTransition<Decision>) =>
  (...args: Args): StateTransition<Decision> => {
    const result = transition(...args);
    expectCoherent(result.state);
    return result;
  };

const initialSourceControlState = (
  ...args: Parameters<typeof initialSourceControlStateUnchecked>
): InternalControlState => expectCoherent(initialSourceControlStateUnchecked(...args));
const admitPublicationJob = checked(admitPublicationJobUnchecked);
const admitPublicationRetry = checked(admitPublicationRetryUnchecked);
const admitSourceJob = checked(admitSourceJobUnchecked);
const applyDetectionTransition = checked(applyDetectionTransitionUnchecked);
const cancelQueuedSourceJobTransition = checked(cancelQueuedSourceJobTransitionUnchecked);
const finishPublicationJobTransition = checked(finishPublicationJobTransitionUnchecked);
const finishSourceJobTransition = checked(finishSourceJobTransitionUnchecked);
const requestPublicationTransition = checked(requestPublicationTransitionUnchecked);
const scheduleSourceTransition = checked(scheduleSourceTransitionUnchecked);
const setSourcePolicyTransition = checked(setSourcePolicyTransitionUnchecked);
const startPublicationJobTransition = checked(startPublicationJobTransitionUnchecked);
const startSourceJobTransition = checked(startSourceJobTransitionUnchecked);

const detected = { availability: 'detected', reason: { code: 'none' } } as const;

const retryPolicy = { baseMs: 1000, maxAutomaticRetries: 6, maxDelayMs: 60_000 } as const;

const completionCases = [
  ['timed-out', { _tag: 'timed-out', failureKind: 'source-timeout' } as const, 'timed-out', 'timed-out'],
  [
    'failed',
    { _tag: 'failed', cause: { tag: 'Error' }, failureKind: 'source-run-error' } as const,
    'failed',
    'run-failed',
  ],
  [
    'unavailable',
    {
      _tag: 'success',
      result: {
        changed: false,
        inputCount: 0,
        outputCount: 0,
        unavailable: { code: 'input-missing', message: 'Missing.' },
        warnings: [],
      },
    } as const,
    'skipped',
    'input-missing',
  ],
] as const;

const detectedState = (...sourceIds: Parameters<typeof initialSourceControlState>[1]) => {
  let state = initialSourceControlState('instance-a', sourceIds, {}, 0);
  let now = 1;
  for (const sourceId of sourceIds) {
    state = applyDetectionTransition(state, sourceId, detected, now++).state;
  }
  return state;
};

/**
 * Runs one source to its finish as the runtime does: from `queuedJob` when one is queued (an RTK
 * dependency), else from a manual admission. Returns the finish decision, the state and the RTK
 * job the finish queued in the same step, if any.
 */
const runSourceToFinish = (
  state: InternalControlState,
  sourceId: CollectionSourceId,
  queuedJob: SourceJob | undefined,
  completion: Parameters<typeof finishSourceJobTransition>[4],
  at: number,
) => {
  const admitted = queuedJob ? { decision: queuedJob, state } : admitSourceJob(state, sourceId, true, at, 'manual');
  if (admitted.decision === undefined) {
    throw new Error(`Expected ${sourceId} to be admitted`);
  }
  const started = startSourceJobTransition(admitted.state, admitted.decision, at);
  const finished = finishSourceJobTransition(
    started.state,
    admitted.decision,
    at,
    started.decision.rtkTargetGeneration,
    completion,
    at,
  );
  return { decision: finished.decision, rtkJob: finished.decision.rtkJob, state: finished.state };
};

describe('source control state transitions', () => {
  test.each(collectionSourceDefinitions)('requires RTK only for changes from session sources (%j)', ({ group, id }) => {
    const initial = detectedState(id, 'rtk.savings');
    for (const changed of [false, true]) {
      const finished = runSourceToFinish(
        initial,
        id,
        undefined,
        { _tag: 'success', result: { changed, inputCount: 1, outputCount: 1, warnings: [] } },
        10,
      );
      const requiresRtk = changed && group === 'sessions';
      expect(finished.state.rtkRequiredGeneration).toBe(requiresRtk ? 1 : 0);
      expect(finished.rtkJob?.sourceId).toBe(requiresRtk ? 'rtk.savings' : undefined);
      const requested = requestPublicationTransition(finished.state, 11).state;
      const started = startPublicationJobTransition(admitPublicationJob(requested, 11, 'request').state, 12);
      expect(started.decision.ready).toBe(!requiresRtk);
    }
  });

  test('omits retired source state and outcomes from the Sources status projection', () => {
    const initial = initialSourceControlState('instance-a', ['cursor.sessions'], {}, 0);
    const legacyState = {
      ...initial,
      sources: {
        ...initial.sources,
        'cursor.commit-attribution': {
          ...initial.sources['cursor.sessions'],
          lastOutcome: 'success',
          lastFinishedAt: '2026-07-16T10:00:00.000Z',
          job: 'running',
        },
      },
    };
    // Status is catalogue-driven, never an enumeration/decoder of historical source IDs.
    const view = sourceControlView(legacyState);
    expect(view.sources.some(({ id }) => String(id) === 'cursor.commit-attribution')).toBe(false);
    expect(view.sources.find(({ id }) => id === 'cursor.sessions')?.policy).toBe('enabled');
    expect(view.runningCount).toBe(0);
    expect(legacyState.sources['cursor.commit-attribution'].lastOutcome).toBe('success');
  });

  test('projects monotonic publication demand and independent RTK watermarks', () => {
    const initial = initialSourceControlState('instance-a', ['claude.sessions'], {}, 0);
    const state = {
      ...initial,
      publication: {
        ...initial.publication,
        acknowledgedRequestGeneration: 2,
        dirtyGeneration: 4,
        publishedGeneration: 3,
        requestedGeneration: 5,
      },
      rtkCompletedGeneration: 2,
      rtkRequiredGeneration: 4,
    };
    expect(sourceControlView(state).publication).toMatchObject({
      dirty: true,
      pendingDemand: true,
      rtkCompletedGeneration: 2,
      rtkRequiredGeneration: 4,
    });
  });

  test('classifies timeout distinctly and re-enables unavailable state without a disabled reason', () => {
    const source = initialSourceControlState('instance-a', ['claude.sessions'], {}, 0).sources['claude.sessions'];
    const timedOut = { _tag: 'timed-out', failureKind: 'source-timeout' } as const;
    expect(outcomeAfterRun(timedOut, undefined, 0)).toBe('timed-out');
    expect(reasonAfterCompletion(timedOut, undefined, true).code).toBe('timed-out');
    expect(sourceLifecycle({ ...source, availability: 'not-detected', enabled: true })).toBe('dormant');
    expect(reasonForAvailability('not-detected').code).toBe('input-missing');
  });

  test('derives the lifecycle a source shows from its job, policy and availability', () => {
    // enabled, availability, then the lifecycle for no job, a queued job and a running job.
    const table = [
      [true, 'detected', 'scheduled', 'queued', 'running'],
      [true, 'not-detected', 'dormant', 'dormant', 'running'],
      [true, 'unsupported', 'dormant', 'dormant', 'running'],
      [true, 'misconfigured', 'dormant', 'dormant', 'running'],
      [false, 'detected', 'dormant', 'dormant', 'pausing'],
      [false, 'not-detected', 'dormant', 'dormant', 'pausing'],
      [false, 'unsupported', 'dormant', 'dormant', 'pausing'],
      [false, 'misconfigured', 'dormant', 'dormant', 'pausing'],
    ] as const satisfies readonly (readonly [
      boolean,
      SourceAvailability,
      SourceLifecycle,
      SourceLifecycle,
      SourceLifecycle,
    ])[];
    const derived = table.map(([enabled, availability]) => [
      enabled,
      availability,
      sourceLifecycle({ availability, enabled, job: 'none' }),
      sourceLifecycle({ availability, enabled, job: 'queued' }),
      sourceLifecycle({ availability, enabled, job: 'running' }),
    ]);
    expect(derived).toEqual(table.map((row) => [...row]));
  });

  test('keeps a picked run in pausing when policy is disabled', () => {
    const source = initialSourceControlState('instance-a', ['claude.sessions'], {}, 0).sources['claude.sessions'];
    expect(sourceLifecycle({ ...source, enabled: false, job: 'running' })).toBe('pausing');
  });

  test('balances queue depth for accepted, rejected, stale, and completed source jobs', () => {
    const initial = detectedState('claude.sessions');
    const accepted = admitSourceJob(initial, 'claude.sessions', true, 10, 'detection');
    const rejected = admitSourceJob(accepted.state, 'claude.sessions', true, 11, 'manual');
    expect(accepted.state.queueDepth).toBe(1);
    expect(rejected.decision).toBeUndefined();
    expect(rejected.state).toBe(accepted.state);

    const disabled = setSourcePolicyTransition(accepted.state, 'claude.sessions', false, 12);
    expect(disabled.state.sources['claude.sessions'].job === 'queued').toBe(true);
    const stale = startSourceJobTransition(disabled.state, accepted.decision!, 13);
    expect(stale.decision.run).toBe(false);
    expect(stale.state.queueDepth).toBe(0);

    const reEnabled = setSourcePolicyTransition(stale.state, 'claude.sessions', true, 14).state;
    const queued = admitSourceJob(reEnabled, 'claude.sessions', true, 15, 'manual');
    const started = startSourceJobTransition(queued.state, queued.decision!, 16);
    const finished = finishSourceJobTransition(
      started.state,
      queued.decision!,
      16,
      started.decision.rtkTargetGeneration,
      { _tag: 'success', result: { changed: false, inputCount: 1, outputCount: 1, warnings: [] } },
      17,
    );
    expect(started.state.queueDepth).toBe(0);
    expect(finished.state.queueDepth).toBe(0);
    expect(finished.state.sources['claude.sessions'].job === 'running').toBe(false);
  });

  test('preserves disable-after-pick and re-enables unavailable sources with an availability reason', () => {
    const initial = detectedState('claude.sessions');
    const queued = admitSourceJob(initial, 'claude.sessions', true, 10, 'detection');
    const started = startSourceJobTransition(queued.state, queued.decision!, 11);
    const disabled = setSourcePolicyTransition(started.state, 'claude.sessions', false, 12);
    expect(sourceLifecycle(disabled.state.sources['claude.sessions'])).toBe('pausing');
    const finished = finishSourceJobTransition(
      disabled.state,
      queued.decision!,
      11,
      started.decision.rtkTargetGeneration,
      { _tag: 'success', result: { changed: false, inputCount: 0, outputCount: 0, warnings: [] } },
      13,
    );
    expect(withLifecycle(finished.state.sources['claude.sessions'])).toMatchObject({
      enabled: false,
      lifecycle: 'dormant',
      reason: { code: 'policy-disabled' },
    });

    const unavailable = applyDetectionTransition(
      finished.state,
      'claude.sessions',
      { availability: 'not-detected', reason: { code: 'input-missing', message: 'Missing.' } },
      14,
    ).state;
    const reEnabled = setSourcePolicyTransition(unavailable, 'claude.sessions', true, 15).state;
    expect(withLifecycle(reEnabled.sources['claude.sessions'])).toMatchObject({
      lifecycle: 'dormant',
      reason: { code: 'input-missing' },
    });
  });

  test.each(['not-detected', 'misconfigured', 'unsupported'] as const)(
    'shows a queued source that detection reports %s as dormant while its job stays owed',
    (availability) => {
      const queued = admitSourceJob(detectedState('claude.sessions'), 'claude.sessions', true, 10, 'detection');
      const lost = applyDetectionTransition(
        queued.state,
        'claude.sessions',
        { availability, reason: reasonForAvailability(availability) },
        11,
      ).state;
      // The job is still in the queue and still owes its waiter an outcome; only the projection changes.
      expect(withLifecycle(lost.sources['claude.sessions'])).toMatchObject({
        availability,
        job: 'queued',
        lifecycle: 'dormant',
      });
      expect(lost.queueDepth).toBe(1);
      const lostView = parseSourceControlSnapshot(sourceControlView(lost));
      expect(lostView.sources.find(({ id }) => id === 'claude.sessions')?.lifecycle).toBe('dormant');

      // The skip keeps the reason detection gave: nothing about the policy is stale.
      const skipped = startSourceJobTransition(lost, queued.decision!, 12);
      expect(skipped.decision).toMatchObject({ run: false });
      expect(skipped.decision.requeuedJob).toBeUndefined();
      expect(withLifecycle(skipped.state.sources['claude.sessions'])).toMatchObject({
        lastOutcome: 'skipped',
        lifecycle: 'dormant',
        reason: reasonForAvailability(availability),
      });
      expect(skipped.state.sources['claude.sessions'].job === 'queued').toBe(false);
      expect(skipped.state.queueDepth).toBe(0);

      // Detection finding the input again before the job starts makes the same job runnable again.
      const found = applyDetectionTransition(lost, 'claude.sessions', detected, 12);
      expect(found.decision.shouldQueue).toBe(false);
      expect(withLifecycle(found.state.sources['claude.sessions'])).toMatchObject({
        job: 'queued',
        lifecycle: 'queued',
      });
      const foundView = parseSourceControlSnapshot(sourceControlView(found.state));
      expect(foundView.sources.find(({ id }) => id === 'claude.sessions')?.lifecycle).toBe('queued');
      expect(startSourceJobTransition(found.state, queued.decision!, 13).decision.run).toBe(true);
    },
  );

  test('keeps a queued source that was disabled before its job started dormant when detection reports it again', () => {
    const queued = admitSourceJob(detectedState('claude.sessions'), 'claude.sessions', true, 10, 'detection');
    const disabled = setSourcePolicyTransition(queued.state, 'claude.sessions', false, 11).state;
    const redetected = applyDetectionTransition(disabled, 'claude.sessions', detected, 12).state;
    expect(withLifecycle(redetected.sources['claude.sessions'])).toMatchObject({
      enabled: false,
      job: 'queued',
      lifecycle: 'dormant',
    });
    expect(() => parseSourceControlSnapshot(sourceControlView(redetected))).not.toThrow();
  });

  test('shows a queued source re-enabled before its job started as queued, since that job is requeued', () => {
    const queued = admitSourceJob(detectedState('claude.sessions'), 'claude.sessions', true, 10, 'detection');
    const disabled = setSourcePolicyTransition(queued.state, 'claude.sessions', false, 11).state;
    expect(withLifecycle(disabled.sources['claude.sessions'])).toMatchObject({ job: 'queued', lifecycle: 'dormant' });

    const reEnabled = setSourcePolicyTransition(disabled, 'claude.sessions', true, 12);
    expect(reEnabled.decision.shouldQueue).toBe(false);
    expect(withLifecycle(reEnabled.state.sources['claude.sessions'])).toMatchObject({
      job: 'queued',
      lifecycle: 'queued',
    });
    const view = parseSourceControlSnapshot(sourceControlView(reEnabled.state));
    expect(view.sources.find(({ id }) => id === 'claude.sessions')?.lifecycle).toBe('queued');

    // The job carries the old policy revision: it is skipped as stale and requeued in the same step,
    // at the current revision, so a run follows and the source never shows as idle in between.
    const started = startSourceJobTransition(reEnabled.state, queued.decision!, 13);
    expect(started.decision).toMatchObject({ requeuedJob: { policyRevision: 2, trigger: 'detection' }, run: false });
    expect(withLifecycle(started.state.sources['claude.sessions'])).toMatchObject({
      job: 'queued',
      lastOutcome: 'skipped',
      lifecycle: 'queued',
      reason: { code: 'none' },
    });
    expect(started.state.queueDepth).toBe(1);

    const lost = applyDetectionTransition(
      disabled,
      'claude.sessions',
      { availability: 'not-detected', reason: reasonForAvailability('not-detected') },
      12,
    ).state;
    expect(
      withLifecycle(setSourcePolicyTransition(lost, 'claude.sessions', true, 13).state.sources['claude.sessions']),
    ).toMatchObject({
      job: 'queued',
      lifecycle: 'dormant',
    });
  });

  test.each(completionCases)('classifies %s source completion', (_label, completion, outcome, reason) => {
    const initial = detectedState('claude.sessions');
    const queued = admitSourceJob(initial, 'claude.sessions', true, 10, 'detection');
    const started = startSourceJobTransition(queued.state, queued.decision!, 11);
    const finished = finishSourceJobTransition(
      started.state,
      queued.decision!,
      11,
      started.decision.rtkTargetGeneration,
      completion,
      12,
    );
    expect(finished.state.sources['claude.sessions'].lastOutcome).toBe(outcome);
    expect(finished.state.sources['claude.sessions'].reason.code).toBe(reason);
  });

  // A run that cannot use the ai-usage config says so: the operator fixes the config, not the input.
  test.each([
    ['config-invalid', { code: 'misconfigured', message: 'The source configuration is invalid.' }],
    [
      'source-run-error',
      { code: 'run-failed', message: 'The source run failed; previously stored data was preserved.' },
    ],
  ] as const)('records the reason of a run that failed as %s, keeping availability', (failureKind, reason) => {
    const initial = detectedState('cursor.sessions');
    const queued = admitSourceJob(initial, 'cursor.sessions', true, 10, 'detection');
    const started = startSourceJobTransition(queued.state, queued.decision!, 11);
    const finished = finishSourceJobTransition(
      started.state,
      queued.decision!,
      11,
      started.decision.rtkTargetGeneration,
      { _tag: 'failed', cause: { tag: 'SourceRunError' }, failureKind },
      12,
    );

    const source = finished.state.sources['cursor.sessions'];
    expect(source.lastOutcome).toBe('failed');
    expect(source.reason).toEqual(reason);
    expect(source.availability).toBe('detected');
    expect(source.lastSuccessAt).toBeUndefined();
  });

  test('does not record a first success when a source run times out', () => {
    const initial = detectedState('claude.sessions');
    const queued = admitSourceJob(initial, 'claude.sessions', true, 10, 'detection');
    const started = startSourceJobTransition(queued.state, queued.decision!, 11);
    const finished = finishSourceJobTransition(
      started.state,
      queued.decision!,
      11,
      started.decision.rtkTargetGeneration,
      { _tag: 'timed-out', failureKind: 'source-timeout' },
      12,
    );

    expect(finished.state.sources['claude.sessions'].lastSuccessAt).toBeUndefined();
  });

  test('preserves the previous success timestamp when a later source run times out', () => {
    const initial = detectedState('claude.sessions');
    const firstQueued = admitSourceJob(initial, 'claude.sessions', true, 10, 'detection');
    const firstStarted = startSourceJobTransition(firstQueued.state, firstQueued.decision!, 11);
    const succeeded = finishSourceJobTransition(
      firstStarted.state,
      firstQueued.decision!,
      11,
      firstStarted.decision.rtkTargetGeneration,
      { _tag: 'success', result: { changed: false, inputCount: 1, outputCount: 1, warnings: [] } },
      12,
    );
    const lastSuccessAt = succeeded.state.sources['claude.sessions'].lastSuccessAt;
    const secondQueued = admitSourceJob(succeeded.state, 'claude.sessions', true, 20, 'cadence');
    const secondStarted = startSourceJobTransition(secondQueued.state, secondQueued.decision!, 21);
    const timedOut = finishSourceJobTransition(
      secondStarted.state,
      secondQueued.decision!,
      21,
      secondStarted.decision.rtkTargetGeneration,
      { _tag: 'timed-out', failureKind: 'source-timeout' },
      22,
    );

    expect(lastSuccessAt).toBe('1970-01-01T00:00:00.012Z');
    expect(timedOut.state.sources['claude.sessions'].lastSuccessAt).toBe(lastSuccessAt);
  });

  test('releases producer dirty data only after the captured RTK dependency completes', () => {
    let state = detectedState('claude.sessions', 'rtk.savings');
    const producer = admitSourceJob(state, 'claude.sessions', true, 10, 'detection');
    const producerStart = startSourceJobTransition(producer.state, producer.decision!, 11);
    const producerFinish = finishSourceJobTransition(
      producerStart.state,
      producer.decision!,
      11,
      producerStart.decision.rtkTargetGeneration,
      { _tag: 'success', result: { changed: true, inputCount: 1, outputCount: 1, warnings: [] } },
      12,
    );
    state = producerFinish.state;
    expect(state.publication.dirtyGeneration).toBe(1);
    expect(state.rtkRequiredGeneration).toBe(1);
    expect(producerFinish.decision.rtkJob).toMatchObject({ sourceId: 'rtk.savings', trigger: 'dependency' });

    // The finish queued the RTK dependency in the same step.
    const rtkJob = producerFinish.decision.rtkJob!;
    expect(state.sources['rtk.savings'].job === 'queued').toBe(true);
    const rtkStart = startSourceJobTransition(state, rtkJob, 14);
    const rtkFinish = finishSourceJobTransition(
      rtkStart.state,
      rtkJob,
      14,
      rtkStart.decision.rtkTargetGeneration,
      { _tag: 'success', result: { changed: false, inputCount: 1, outputCount: 1, warnings: [] } },
      15,
    );
    expect(rtkFinish.state.rtkCompletedGeneration).toBe(1);
    expect(rtkFinish.decision.needsPublicationWake).toBe(true);
  });

  test('names the data generation a woken publication must cover, also for a released RTK dependency', () => {
    const state = detectedState('claude.sessions', 'rtk.savings');
    const finish = (
      current: typeof state,
      sourceId: 'claude.sessions' | 'rtk.savings',
      changed: boolean,
      at: number,
      queued?: SourceJob,
    ): ReturnType<typeof finishSourceJobTransition> => {
      const admitted = queued
        ? { decision: queued, state: current }
        : admitSourceJob(current, sourceId, true, at, 'manual');
      const started = startSourceJobTransition(admitted.state, admitted.decision!, at + 1);
      return finishSourceJobTransition(
        started.state,
        admitted.decision!,
        at + 1,
        started.decision.rtkTargetGeneration,
        { _tag: 'success', result: { changed, inputCount: 1, outputCount: 1, warnings: [] } },
        at + 2,
      );
    };

    const producer = finish(state, 'claude.sessions', true, 10);
    expect(producer.decision).toMatchObject({
      needsPublicationWake: true,
      publicationDataGeneration: 1,
      publicationWaitGeneration: 1,
    });

    // The producer finish queued the RTK dependency that releases it.
    const releasing = finish(producer.state, 'rtk.savings', false, 20, producer.decision.rtkJob);
    expect(releasing.decision.needsPublicationWake).toBe(true);
    expect(releasing.decision.publicationDataGeneration).toBeUndefined();
    expect(releasing.decision.publicationWaitGeneration).toBe(producer.state.publication.dirtyGeneration);

    const idle = finish(releasing.state, 'rtk.savings', false, 30);
    expect(idle.decision.needsPublicationWake).toBe(false);
    expect(idle.decision.publicationWaitGeneration).toBeUndefined();
  });

  test('returns the generation each publication request records', () => {
    const first = requestPublicationTransition(detectedState('claude.sessions'), 1);
    const joined = requestPublicationTransition(first.state, 2);

    expect(first.decision.requestGeneration).toBe(1);
    expect(joined.decision.requestGeneration).toBe(2);
    expect(joined.state.publication.requestedGeneration).toBe(2);
  });

  test('publishes fleet-only observations without scheduling RTK', () => {
    const initial = detectedState('claude.sessions', 'rtk.savings');
    const producer = admitSourceJob(initial, 'claude.sessions', true, 10, 'detection');
    const started = startSourceJobTransition(producer.state, producer.decision!, 11);
    const finished = finishSourceJobTransition(
      started.state,
      producer.decision!,
      11,
      started.decision.rtkTargetGeneration,
      {
        _tag: 'success',
        result: { changed: false, inputCount: 1, outputCount: 1, servedProjectionChanged: true, warnings: [] },
      },
      12,
    );

    expect(finished.decision).toMatchObject({
      changed: false,
      needsPublicationWake: true,
      servedProjectionChanged: true,
    });
    expect(finished.decision.rtkJob).toBeUndefined();
    expect(finished.state.publication.dirtyGeneration).toBe(1);
    expect(finished.state.publication.requestedGeneration).toBe(1);
    expect(finished.state.rtkRequiredGeneration).toBe(0);
  });

  test('captures and acknowledges publication targets without losing demand arriving during a run', () => {
    const requested = requestPublicationTransition(initialSourceControlState('instance-a', [], {}, 0), 1);
    const admitted = admitPublicationJob(requested.state, 2, 'request');
    const started = startPublicationJobTransition(admitted.state, 3);
    if (!started.decision.ready) {
      throw new Error('Expected publication to start');
    }
    const demandedAgain = requestPublicationTransition(started.state, 4);
    const firstFinish = finishPublicationJobTransition(
      demandedAgain.state,
      started.decision.startedAt,
      started.decision.requestTarget,
      started.decision.dataTarget,
      { revision: 'a'.repeat(64) },
      5,
      retryPolicy,
    );
    expect(firstFinish.decision).toEqual({ requeue: 'now' });
    expect(firstFinish.state.publication.acknowledgedRequestGeneration).toBe(1);

    const durablePublishedAt = '2026-07-30T10:00:00.000Z';
    const durableFinish = finishPublicationJobTransition(
      started.state,
      started.decision.startedAt,
      started.decision.requestTarget,
      started.decision.dataTarget,
      { publishedAt: durablePublishedAt, revision: 'b'.repeat(64) },
      10_000,
      retryPolicy,
    );
    expect(durableFinish.decision).toEqual({ requeue: 'none' });
    expect(durableFinish.state.publication.acknowledgedRequestGeneration).toBe(
      durableFinish.state.publication.requestedGeneration,
    );
    expect(durableFinish.state.publication.lastPublishedAt).toBe(durablePublishedAt);
    expect(durableFinish.state.publication.lastOutcome).toBe('success');

    const successor = admitPublicationJob(firstFinish.state, 6, 'request');
    const successorStart = startPublicationJobTransition(successor.state, 7);
    if (!successorStart.decision.ready) {
      throw new Error('Expected successor publication to start');
    }
    const successorFinish = finishPublicationJobTransition(
      successorStart.state,
      successorStart.decision.startedAt,
      successorStart.decision.requestTarget,
      successorStart.decision.dataTarget,
      {},
      8,
      retryPolicy,
    );
    expect(successorFinish.decision).toEqual({ requeue: 'none' });
    expect(successorFinish.state.publication.acknowledgedRequestGeneration).toBe(2);
    expect(successorFinish.state.generation).toBeGreaterThan(requested.state.generation);
  });

  test('preserves publication demand after failure', () => {
    const requested = requestPublicationTransition(initialSourceControlState('instance-a', [], {}, 0), 1);
    const admitted = admitPublicationJob(requested.state, 2, 'request');
    const started = startPublicationJobTransition(admitted.state, 3);
    if (!started.decision.ready) {
      throw new Error('Expected publication to start');
    }
    const failed = finishPublicationJobTransition(
      started.state,
      started.decision.startedAt,
      started.decision.requestTarget,
      started.decision.dataTarget,
      undefined,
      4,
      retryPolicy,
    );
    expect(failed.decision).toEqual({ delayMs: 1000, generation: 1, requeue: 'after' });
    expect(failed.state.publication).toMatchObject({
      acknowledgedRequestGeneration: 0,
      lastOutcome: 'failed',
      requestedGeneration: 1,
    });
  });
});

describe('publication retry backoff', () => {
  const policy = retryPolicy;

  const runningAttempt = (state: ReturnType<typeof initialSourceControlState>, at: number) => {
    const admitted = admitPublicationJob(state, at, 'request');
    if (admitted.decision === undefined) {
      throw new Error('Expected publication to be admitted');
    }
    const started = startPublicationJobTransition(admitted.state, at + 1);
    if (!started.decision.ready) {
      throw new Error('Expected publication to start');
    }
    return { decision: started.decision, state: started.state };
  };

  const finish = (
    attempt: ReturnType<typeof runningAttempt>,
    state: ReturnType<typeof initialSourceControlState>,
    result: { readonly revision?: string } | undefined,
    finishedAt: number,
  ) =>
    finishPublicationJobTransition(
      state,
      attempt.decision.startedAt,
      attempt.decision.requestTarget,
      attempt.decision.dataTarget,
      result,
      finishedAt,
      policy,
    );

  const requested = () => requestPublicationTransition(initialSourceControlState('instance-a', [], {}, 0), 1).state;

  test('doubles the delay from the base, caps it, and stops after the last automatic retry', () => {
    expect([1, 2, 3, 4, 5, 6, 7].map((failures) => publicationRetryDelayMs(failures, policy))).toEqual([
      1000,
      2000,
      4000,
      8000,
      16_000,
      32_000,
      undefined,
    ]);
    const longer = { ...policy, maxAutomaticRetries: 9 };
    expect([6, 7, 8, 9, 10].map((failures) => publicationRetryDelayMs(failures, longer))).toEqual([
      32_000,
      60_000,
      60_000,
      60_000,
      undefined,
    ]);
  });

  test('backs off after a failure with pending demand and resets after a success', () => {
    const first = runningAttempt(requested(), 2);
    const firstFailure = finish(first, first.state, undefined, 10);
    expect(firstFailure.decision).toEqual({ delayMs: 1000, generation: 1, requeue: 'after' });
    expect(firstFailure.state.publication).toMatchObject({
      consecutiveFailures: 1,
      retryDueAt: 1010,
      retryGeneration: 1,
    });

    const second = runningAttempt(firstFailure.state, 1010);
    const secondFailure = finish(second, second.state, undefined, 1020);
    expect(secondFailure.decision).toEqual({ delayMs: 2000, generation: 2, requeue: 'after' });
    expect(secondFailure.state.publication).toMatchObject({
      consecutiveFailures: 2,
      retryDueAt: 3020,
      retryGeneration: 2,
    });

    const third = runningAttempt(secondFailure.state, 3020);
    const success = finish(third, third.state, { revision: 'a'.repeat(64) }, 3030);
    expect(success.decision).toEqual({ requeue: 'none' });
    expect(success.state.publication.consecutiveFailures).toBe(0);
    expect(success.state.publication.retryDueAt).toBeUndefined();
    expect(success.state.publication.lastOutcome).toBe('success');
  });

  test('refuses a source wake before the retry is due and admits it at or after the due time', () => {
    const attempt = runningAttempt(requested(), 2);
    const failed = finish(attempt, attempt.state, undefined, 10).state;
    expect(failed.publication.retryDueAt).toBe(1010);

    const early = admitPublicationJob(failed, 1009, 'source-wake');
    expect(early.decision).toBeUndefined();
    expect(early.state).toBe(failed);
    expect(admitPublicationJob(failed, 1010, 'source-wake').decision).toMatchObject({ reason: 'source-wake' });
    expect(admitPublicationJob(failed, 5000, 'source-wake').decision).toMatchObject({ reason: 'source-wake' });
  });

  test('admits an explicit request at once during a backoff', () => {
    const attempt = runningAttempt(requested(), 2);
    const failed = finish(attempt, attempt.state, undefined, 10).state;

    const explicit = requestPublicationTransition(failed, 11);
    expect(explicit.decision).toMatchObject({ shouldQueue: true });
    expect(admitPublicationJob(explicit.state, 11, 'request').decision).toMatchObject({ reason: 'request' });
  });

  test('requeues nothing after a failure without pending demand', () => {
    const initial = initialSourceControlState('instance-a', [], {}, 0);
    // Admission starts no attempt while nothing is owed; the follow-up of one started anyway stays none.
    expect(admitPublicationJob(initial, 2, 'request').decision).toBeUndefined();
    const started = startPublicationJobTransition(initial, 3);
    if (!started.decision.ready) {
      throw new Error('Expected publication to start');
    }
    const attempt = { decision: started.decision, state: started.state };
    const failed = finish(attempt, attempt.state, undefined, 10);
    expect(failed.decision).toEqual({ requeue: 'none' });
    expect(failed.state.publication.retryDueAt).toBeUndefined();
    expect(failed.state.publication).toMatchObject({ consecutiveFailures: 1, lastOutcome: 'failed' });
  });

  test('requeues at once after a failure an explicit request joined, even past the retry budget', () => {
    const fresh = requested();
    const exhausted = {
      ...fresh,
      publication: { ...fresh.publication, consecutiveFailures: policy.maxAutomaticRetries + 3 },
    };
    for (const state of [fresh, exhausted]) {
      const attempt = runningAttempt(state, 2);
      const joined = requestPublicationTransition(attempt.state, 5);
      expect(joined.decision).toMatchObject({ shouldQueue: false });
      const failed = finish(attempt, joined.state, undefined, 10);
      expect(failed.decision).toEqual({ requeue: 'now' });
      expect(failed.state.publication.retryDueAt).toBeUndefined();
      expect(failed.state.publication.consecutiveFailures).toBe(state.publication.consecutiveFailures + 1);
    }
  });

  test('backs off after a failure when only a finishing source advanced the requested generation', () => {
    const attempt = runningAttempt(requestPublicationTransition(detectedState('claude.sessions'), 10).state, 11);
    const source = admitSourceJob(attempt.state, 'claude.sessions', true, 12, 'cadence');
    if (source.decision === undefined) {
      throw new Error('Expected the source job to be admitted');
    }
    const sourceStart = startSourceJobTransition(source.state, source.decision, 13);
    const sourceFinish = finishSourceJobTransition(
      sourceStart.state,
      source.decision,
      13,
      sourceStart.decision.rtkTargetGeneration,
      { _tag: 'success', result: { changed: true, inputCount: 1, outputCount: 1, warnings: [] } },
      14,
    );
    expect(sourceFinish.state.publication.requestedGeneration).toBeGreaterThan(attempt.decision.requestTarget);
    expect(sourceFinish.state.publication.explicitRequestPending).toBe(false);

    const failed = finish(attempt, sourceFinish.state, undefined, 20);
    expect(failed.decision).toEqual({ delayMs: 1000, generation: 1, requeue: 'after' });
  });

  test('stops a retry timer after a success ended the backoff, while a job is queued, or when no demand is pending', () => {
    const attempt = runningAttempt(requested(), 2);
    const failed = finish(attempt, attempt.state, undefined, 10).state;
    expect(admitPublicationRetry(failed, 1010, 1, retryPolicy).decision).toMatchObject({
      _tag: 'admitted',
      job: { reason: 'retry' },
    });

    // Firing while a job is queued closes the backoff without a second job.
    const queued = admitPublicationJob(failed, 20, 'request').state;
    const firedWhileQueued = admitPublicationRetry(queued, 1010, 1, retryPolicy);
    expect(firedWhileQueued.decision).toEqual({ _tag: 'refused' });
    expect(firedWhileQueued.state.publication.retryDueAt).toBeUndefined();
    expect(firedWhileQueued.state.queueDepth).toBe(queued.queueDepth);

    const explicit = runningAttempt(requestPublicationTransition(failed, 20).state, 20);
    const succeeded = finish(explicit, explicit.state, { revision: 'b'.repeat(64) }, 30).state;
    expect(succeeded.publication.retryDueAt).toBeUndefined();
    const obsolete = admitPublicationRetry(succeeded, 1010, 1, retryPolicy);
    expect(obsolete.decision).toEqual({ _tag: 'refused' });
    expect(obsolete.state).toBe(succeeded);

    const withoutDemand = { ...succeeded, publication: { ...succeeded.publication, retryDueAt: 1010 } };
    expect(admitPublicationRetry(withoutDemand, 1010, 1, retryPolicy).decision).toEqual({ _tag: 'refused' });
  });

  test('admits the retry of the open backoff once, whatever the wall clock reads, and closes it', () => {
    const attempt = runningAttempt(requested(), 2);
    const failed = finish(attempt, attempt.state, undefined, 10).state;
    expect(failed.publication.retryDueAt).toBe(1010);
    // The wall clock stepped back 500 ms while the timer slept its 1000 ms.
    const admitted = admitPublicationRetry(failed, 510, 1, retryPolicy);
    expect(admitted.decision).toMatchObject({ _tag: 'admitted' });
    expect(admitted.state.publication.retryDueAt).toBeUndefined();
  });

  test('sends a timer whose backoff a later failure replaced to sleep until the open deadline', () => {
    const attempt = runningAttempt(requested(), 2);
    const failed = finish(attempt, attempt.state, undefined, 10).state;
    const early = runningAttempt(requestPublicationTransition(failed, 20).state, 20);
    const failedAgain = finish(early, early.state, undefined, 30).state;
    expect(failedAgain.publication).toMatchObject({ retryDueAt: 2030, retryGeneration: 2 });

    const stale = admitPublicationRetry(failedAgain, 1010, 1, retryPolicy);
    expect(stale.decision).toEqual({ _tag: 'rearm', delayMs: 1020, generation: 2 });
    expect(stale.state).toBe(failedAgain);
    // Even when the wall clock reads the open deadline.
    expect(admitPublicationRetry(failedAgain, 2030, 1, retryPolicy).decision).toMatchObject({ _tag: 'rearm' });
    expect(admitPublicationRetry(failedAgain, 2030, 2, retryPolicy).decision).toMatchObject({ _tag: 'admitted' });
    // A wall clock far behind the deadline sleeps at most the longest retry delay.
    expect(admitPublicationRetry(failedAgain, -100_000, 1, retryPolicy).decision).toEqual({
      _tag: 'rearm',
      delayMs: 60_000,
      generation: 2,
    });
  });

  test('never settles a retry behind a queued source', () => {
    const queued = admitSourceJob(detectedState('codex.sessions'), 'codex.sessions', true, 1000, 'manual').state;
    const retry: PublicationJob = { _tag: 'publication', deferrals: 0, queuedAt: 1000, reason: 'retry' };
    expect(publicationSettleDecision(queued, retry, 1000, 5000, 2)).toEqual({ defer: false });
  });
});

/**
 * Orderings of the events around an explicit request while a failed attempt's retry is pending,
 * driven through the transitions the way the runtime calls them. Each row lists its events and
 * the events on which a publication attempt started after the first one. A producer change queues
 * the RTK job it needs; the RTK events run that queued job. `settle-wait` lets the settle wait of
 * a deferred source wake elapse, so a deferred job starts after its last deferral (ADR 0048).
 */
describe('publication orderings around a backoff and the RTK wait', () => {
  type Event =
    | 'attempt-fails'
    | 'attempt-succeeds'
    | 'explicit'
    | 'late-attempt-fails'
    | 'other-wake'
    | 'producer-change'
    | 'retry-timer'
    | 'rtk-cancelled'
    | 'rtk-detected'
    | 'rtk-disabled'
    | 'rtk-failure'
    | 'rtk-finishes'
    | 'rtk-flaps'
    | 'rtk-misconfigured'
    | 'rtk-starts'
    | 'rtk-success'
    | 'rtk-undetected'
    | 'rtk-unsupported'
    | 'settle-wait'
    | 'wake-delayed'
    | 'wake-delivered';

  interface Simulation {
    /** Source wakes `wake-delayed` computed that have not reached the admission yet. */
    delayedWakes: number;
    explicitGeneration: number;
    job: PublicationJob | undefined;
    now: number;
    retryTimer: { readonly firesAt: number; readonly generation: number } | undefined;
    /** The queued RTK job, or the running one with its target (a second worker runs it). */
    rtkJob: SourceJob | undefined;
    rtkRun: { readonly job: SourceJob; readonly target: number } | undefined;
    running: { readonly dataTarget: number; readonly requestTarget: number; readonly startedAt: number } | undefined;
    readonly started: { readonly coversExplicit: boolean; readonly event: Event }[];
    state: ReturnType<typeof initialSourceControlState>;
  }

  const admit = (simulation: Simulation, reason: Exclude<PublicationJob['reason'], 'retry'>): void => {
    const admitted = admitPublicationJob(simulation.state, simulation.now, reason);
    simulation.state = admitted.state;
    simulation.job = admitted.decision ?? simulation.job;
  };

  /** Starts the queued job unless the settle window defers it (a codex source is due within it). */
  const drain = (simulation: Simulation, event: Event): void => {
    const job = simulation.job;
    if (job === undefined) {
      return;
    }
    if (publicationSettleDecision(simulation.state, job, simulation.now, 5000, 2).defer) {
      simulation.job = { ...job, deferrals: job.deferrals + 1 };
      return;
    }
    simulation.job = undefined;
    const started = startPublicationJobTransition(simulation.state, simulation.now);
    simulation.state = started.state;
    if (started.decision.ready) {
      simulation.running = started.decision;
      simulation.started.push({
        coversExplicit: started.decision.requestTarget >= simulation.explicitGeneration,
        event,
      });
    }
  };

  const wakeIf = (simulation: Simulation, wake: boolean): void => {
    if (wake) {
      admit(simulation, 'source-wake');
    }
  };

  const runSource = (
    simulation: Simulation,
    sourceId: 'checkouts.status' | 'claude.sessions' | 'rtk.savings',
    completion: Parameters<typeof finishSourceJobTransition>[4],
  ): void => {
    const queued = sourceId === 'rtk.savings' ? simulation.rtkJob : undefined;
    simulation.rtkJob = sourceId === 'rtk.savings' ? undefined : simulation.rtkJob;
    const finished = runSourceToFinish(simulation.state, sourceId, queued, completion, simulation.now);
    simulation.state = finished.state;
    simulation.rtkJob = finished.rtkJob ?? simulation.rtkJob;
    wakeIf(simulation, finished.decision.needsPublicationWake);
  };

  const changed = { _tag: 'success', result: { changed: true, inputCount: 1, outputCount: 1, warnings: [] } } as const;
  const rtkUnchanged = {
    _tag: 'success',
    result: { changed: false, inputCount: 1, outputCount: 1, warnings: [] },
  } as const;

  const finishAttempt = (simulation: Simulation, result: { readonly revision: string } | undefined): void => {
    const running = simulation.running;
    if (running === undefined) {
      throw new Error('finishing an attempt needs a running attempt');
    }
    simulation.running = undefined;
    const finished = finishPublicationJobTransition(
      simulation.state,
      running.startedAt,
      running.requestTarget,
      running.dataTarget,
      result,
      simulation.now,
      retryPolicy,
    );
    simulation.state = finished.state;
    // As followPublicationAttempt does: `now` queues at once, `after` arms the retry timer.
    if (finished.decision.requeue === 'now') {
      admit(simulation, 'request');
    } else if (finished.decision.requeue === 'after') {
      const { delayMs, generation } = finished.decision;
      simulation.retryTimer = { firesAt: simulation.now + delayMs, generation };
    }
  };

  const requestExplicitly = (simulation: Simulation): void => {
    const requested = requestPublicationTransition(simulation.state, simulation.now);
    simulation.state = requested.state;
    simulation.explicitGeneration = requested.decision.requestGeneration;
    if (requested.decision.shouldQueue) {
      admit(simulation, 'request');
    }
  };

  /** Applies an RTK detection as runDetection does: a hold it ends wakes the publication, a new detection queues RTK. */
  const detectRtk = (simulation: Simulation, availability: SourceAvailability): void => {
    const applied = applyDetectionTransition(
      simulation.state,
      'rtk.savings',
      { availability, reason: availability === 'detected' ? { code: 'none' } : { code: 'input-missing' } },
      simulation.now,
    );
    simulation.state = applied.state;
    wakeIf(simulation, applied.decision.wakePublication);
    if (applied.decision.shouldQueue) {
      const queued = admitSourceJob(simulation.state, 'rtk.savings', true, simulation.now, 'detection');
      simulation.state = queued.state;
      simulation.rtkJob = queued.decision ?? simulation.rtkJob;
    }
  };

  const takeRtkJob = (simulation: Simulation): SourceJob => {
    const job = simulation.rtkJob;
    if (job === undefined) {
      throw new Error('Expected a queued RTK job');
    }
    simulation.rtkJob = undefined;
    return job;
  };

  const apply: Record<Event, (simulation: Simulation) => void> = {
    'attempt-fails': (simulation) => finishAttempt(simulation, undefined),
    'attempt-succeeds': (simulation) => finishAttempt(simulation, { revision: 'a'.repeat(64) }),
    explicit: requestExplicitly,
    // The attempt a delayed wake started, if one runs, fails.
    'late-attempt-fails': (simulation) => {
      if (simulation.running) {
        finishAttempt(simulation, undefined);
      }
    },
    'other-wake': (simulation) => runSource(simulation, 'checkouts.status', changed),
    'producer-change': (simulation) => runSource(simulation, 'claude.sessions', changed),
    'retry-timer': (simulation) => {
      const timer = simulation.retryTimer;
      if (timer === undefined) {
        return;
      }
      simulation.now = Math.max(simulation.now, timer.firesAt);
      simulation.retryTimer = undefined;
      const admitted = admitPublicationRetry(simulation.state, simulation.now, timer.generation, retryPolicy);
      simulation.state = admitted.state;
      if (admitted.decision._tag === 'admitted') {
        simulation.job = admitted.decision.job;
      }
    },
    // As processSourceJob does once autonomous collection closed: the queued RTK job is skipped at its start.
    'rtk-cancelled': (simulation) => {
      const cancelled = cancelQueuedSourceJobTransition(simulation.state, takeRtkJob(simulation), simulation.now);
      simulation.state = cancelled.state;
      wakeIf(simulation, cancelled.decision.wakePublication);
    },
    'rtk-detected': (simulation) => detectRtk(simulation, 'detected'),
    // The policy command records the change, then requests a publication explicitly.
    'rtk-disabled': (simulation) => {
      simulation.state = setSourcePolicyTransition(simulation.state, 'rtk.savings', false, simulation.now).state;
      requestExplicitly(simulation);
    },
    'rtk-failure': (simulation) =>
      runSource(simulation, 'rtk.savings', {
        _tag: 'failed',
        cause: { tag: 'Error' },
        failureKind: 'source-run-error',
      }),
    // The second worker finishes the RTK run `rtk-starts` began.
    'rtk-finishes': (simulation) => {
      const run = simulation.rtkRun;
      if (run === undefined) {
        throw new Error('rtk-finishes needs a running RTK job');
      }
      simulation.rtkRun = undefined;
      const finished = finishSourceJobTransition(
        simulation.state,
        run.job,
        simulation.now,
        run.target,
        rtkUnchanged,
        simulation.now,
      );
      simulation.state = finished.state;
      simulation.rtkJob = finished.decision.rtkJob ?? simulation.rtkJob;
      wakeIf(simulation, finished.decision.needsPublicationWake);
    },
    // Detection reports RTK missing, then found again, before a worker takes the woken job.
    'rtk-flaps': (simulation) => {
      detectRtk(simulation, 'not-detected');
      detectRtk(simulation, 'detected');
    },
    'rtk-misconfigured': (simulation) => detectRtk(simulation, 'misconfigured'),
    // A second worker starts the queued RTK job; it runs until `rtk-finishes`.
    'rtk-starts': (simulation) => {
      const job = takeRtkJob(simulation);
      const started = startSourceJobTransition(simulation.state, job, simulation.now);
      simulation.state = started.state;
      simulation.rtkRun = { job, target: started.decision.rtkTargetGeneration };
    },
    'rtk-success': (simulation) => runSource(simulation, 'rtk.savings', rtkUnchanged),
    'rtk-undetected': (simulation) => detectRtk(simulation, 'not-detected'),
    'rtk-unsupported': (simulation) => detectRtk(simulation, 'unsupported'),
    'settle-wait': () => undefined,
    // Another source changes; the wake its finish computed reaches the admission only at `wake-delivered`.
    'wake-delayed': (simulation) => {
      const finished = runSourceToFinish(simulation.state, 'checkouts.status', undefined, changed, simulation.now);
      simulation.state = finished.state;
      simulation.delayedWakes += finished.decision.needsPublicationWake ? 1 : 0;
    },
    'wake-delivered': (simulation) => {
      if (simulation.delayedWakes === 0) {
        throw new Error('wake-delivered needs a delayed wake');
      }
      simulation.delayedWakes -= 1;
      admit(simulation, 'source-wake');
    },
  };

  /** Runs `events` after a first attempt captured one request; returns the simulation at the end. */
  const simulateAll = (events: readonly Event[]): Simulation => {
    const initial = detectedState('claude.sessions', 'codex.sessions', 'checkouts.status', 'rtk.savings');
    const simulation: Simulation = {
      delayedWakes: 0,
      explicitGeneration: Number.POSITIVE_INFINITY,
      job: undefined,
      now: 10,
      retryTimer: undefined,
      rtkJob: undefined,
      rtkRun: undefined,
      running: undefined,
      started: [],
      // A source due within the settle window defers a source-woken job that may settle.
      state: scheduleSourceTransition(requestPublicationTransition(initial, 10).state, 'codex.sessions', 3000, 10)
        .state,
    };
    admit(simulation, 'request');
    drain(simulation, 'explicit');
    simulation.started.length = 0;
    for (const event of events) {
      simulation.now += 10;
      apply[event](simulation);
      drain(simulation, event);
    }
    return simulation;
  };

  /** The attempts started after the first one. */
  const simulate = (events: readonly Event[]): Simulation['started'] => simulateAll(events).started;

  test.each<[string, readonly Event[], Simulation['started']]>([
    [
      'an explicit request held for RTK starts when RTK completes, not at the retry',
      ['attempt-fails', 'producer-change', 'explicit', 'rtk-success'],
      [{ coversExplicit: true, event: 'rtk-success' }],
    ],
    [
      'an explicit request held for RTK starts when RTK fails',
      ['attempt-fails', 'producer-change', 'explicit', 'rtk-failure'],
      [{ coversExplicit: true, event: 'rtk-failure' }],
    ],
    [
      'a retry due while RTK still runs is held too, and the attempt starts when RTK completes',
      ['attempt-fails', 'producer-change', 'explicit', 'retry-timer', 'rtk-success'],
      [{ coversExplicit: true, event: 'rtk-success' }],
    ],
    [
      'another source waking during the RTK wait is held, and the attempt starts when RTK completes',
      ['attempt-fails', 'producer-change', 'explicit', 'other-wake', 'rtk-success'],
      [{ coversExplicit: true, event: 'rtk-success' }],
    ],
    [
      'an explicit request with no RTK wait starts at once during a backoff',
      ['attempt-fails', 'explicit'],
      [{ coversExplicit: true, event: 'explicit' }],
    ],
    [
      'an explicit request after RTK completed starts at once during a backoff',
      ['attempt-fails', 'producer-change', 'rtk-success', 'explicit'],
      [{ coversExplicit: true, event: 'explicit' }],
    ],
    [
      'a request that joined the failing attempt, then held for RTK, starts when RTK completes',
      ['producer-change', 'explicit', 'attempt-fails', 'rtk-success'],
      [{ coversExplicit: true, event: 'rtk-success' }],
    ],
    [
      'disabling RTK while the request waits starts the attempt with the policy command',
      ['attempt-fails', 'producer-change', 'explicit', 'rtk-disabled'],
      [{ coversExplicit: true, event: 'rtk-disabled' }],
    ],
    [
      'RTK becoming undetected while the request waits starts the attempt at once; the next wake adds none',
      ['attempt-fails', 'producer-change', 'explicit', 'rtk-undetected', 'other-wake'],
      [{ coversExplicit: true, event: 'rtk-undetected' }],
    ],
    [
      'RTK becoming undetected while the request waits starts the attempt at once; the retry adds none',
      ['attempt-fails', 'producer-change', 'explicit', 'rtk-undetected', 'retry-timer'],
      [{ coversExplicit: true, event: 'rtk-undetected' }],
    ],
    [
      'RTK reported misconfigured while the request waits starts the attempt at once',
      ['attempt-fails', 'producer-change', 'explicit', 'rtk-misconfigured'],
      [{ coversExplicit: true, event: 'rtk-misconfigured' }],
    ],
    [
      'RTK reported unsupported while the request waits starts the attempt at once',
      ['attempt-fails', 'producer-change', 'explicit', 'rtk-unsupported'],
      [{ coversExplicit: true, event: 'rtk-unsupported' }],
    ],
    [
      'RTK undetected then detected again before the woken job starts: RTK holds it again until it completes',
      ['attempt-fails', 'producer-change', 'explicit', 'rtk-flaps', 'rtk-success'],
      [{ coversExplicit: true, event: 'rtk-success' }],
    ],
    [
      'RTK detected again after the woken attempt started adds no attempt while it runs',
      ['attempt-fails', 'producer-change', 'explicit', 'rtk-undetected', 'rtk-detected'],
      [{ coversExplicit: true, event: 'rtk-undetected' }],
    ],
    [
      'the queued RTK job skipped at its start, with no detection step, starts the waiting request at once',
      ['attempt-fails', 'producer-change', 'explicit', 'rtk-cancelled'],
      [{ coversExplicit: true, event: 'rtk-cancelled' }],
    ],
    [
      'a detection that changes nothing for RTK wakes nothing: the request still waits for RTK',
      ['attempt-fails', 'producer-change', 'explicit', 'rtk-detected', 'rtk-success'],
      [{ coversExplicit: true, event: 'rtk-success' }],
    ],
    [
      'a source wake held for RTK, no backoff open: RTK undetected wakes it, and it starts after its settle wait',
      [
        'attempt-succeeds',
        'producer-change',
        'settle-wait',
        'settle-wait',
        'rtk-undetected',
        'settle-wait',
        'settle-wait',
      ],
      [{ coversExplicit: false, event: 'settle-wait' }],
    ],
    [
      'a source wake held for RTK during a backoff: RTK undetected leaves it to the retry',
      ['attempt-fails', 'producer-change', 'rtk-undetected', 'other-wake', 'retry-timer'],
      [{ coversExplicit: false, event: 'retry-timer' }],
    ],
    [
      'two workers: RTK running on one when detection drops it, the request starts on the other; the RTK finish adds none',
      ['attempt-fails', 'producer-change', 'explicit', 'rtk-starts', 'rtk-undetected', 'rtk-finishes'],
      [{ coversExplicit: true, event: 'rtk-undetected' }],
    ],
    [
      'two workers: RTK running on one keeps holding the request, which starts when it finishes',
      ['attempt-fails', 'producer-change', 'explicit', 'rtk-starts', 'other-wake', 'rtk-finishes'],
      [{ coversExplicit: true, event: 'rtk-finishes' }],
    ],
    [
      'without an explicit request an RTK release waits for the retry',
      ['attempt-fails', 'producer-change', 'rtk-success', 'retry-timer'],
      [{ coversExplicit: false, event: 'retry-timer' }],
    ],
    [
      'without an explicit request another source waking waits for the retry',
      ['attempt-fails', 'other-wake', 'retry-timer'],
      [{ coversExplicit: false, event: 'retry-timer' }],
    ],
  ])('%s', (_name, events, expected) => {
    expect(simulate(events)).toEqual(expected);
  });

  // A wake computed before another attempt and admitted after it: it starts an attempt only when
  // one is owed at its admission, so it never spends a step of the retry budget on nothing.
  test.each<
    [
      string,
      readonly Event[],
      {
        readonly consecutiveFailures: number;
        readonly retryDueAt: number | undefined;
        readonly started: Simulation['started'];
      },
    ]
  >([
    [
      'a wake delayed past the attempt of a newer explicit request starts nothing',
      [
        'attempt-succeeds',
        'wake-delayed',
        'explicit',
        'attempt-succeeds',
        'wake-delivered',
        'settle-wait',
        'settle-wait',
      ],
      { consecutiveFailures: 0, retryDueAt: undefined, started: [{ coversExplicit: true, event: 'explicit' }] },
    ],
    [
      'a wake delayed past the attempt of a newer explicit request spends no retry step',
      [
        'attempt-succeeds',
        'wake-delayed',
        'explicit',
        'attempt-succeeds',
        'wake-delivered',
        'settle-wait',
        'settle-wait',
        'late-attempt-fails',
      ],
      { consecutiveFailures: 0, retryDueAt: undefined, started: [{ coversExplicit: true, event: 'explicit' }] },
    ],
    [
      'a wake delayed past the attempt another source wake started starts nothing',
      [
        'attempt-succeeds',
        'wake-delayed',
        'other-wake',
        'settle-wait',
        'settle-wait',
        'attempt-succeeds',
        'wake-delivered',
        'settle-wait',
        'settle-wait',
        'late-attempt-fails',
      ],
      { consecutiveFailures: 0, retryDueAt: undefined, started: [{ coversExplicit: false, event: 'settle-wait' }] },
    ],
    [
      'a delayed wake is admitted when another change left demand owed again',
      [
        'attempt-succeeds',
        'wake-delayed',
        'explicit',
        'attempt-succeeds',
        'wake-delayed',
        'wake-delivered',
        'settle-wait',
        'settle-wait',
      ],
      {
        consecutiveFailures: 0,
        retryDueAt: undefined,
        started: [
          { coversExplicit: true, event: 'explicit' },
          { coversExplicit: true, event: 'settle-wait' },
        ],
      },
    ],
    [
      'a delayed wake after the attempt that served it failed leaves the owed demand to the retry',
      ['attempt-succeeds', 'wake-delayed', 'explicit', 'attempt-fails', 'wake-delivered', 'retry-timer'],
      {
        consecutiveFailures: 1,
        retryDueAt: undefined,
        started: [
          { coversExplicit: true, event: 'explicit' },
          { coversExplicit: true, event: 'retry-timer' },
        ],
      },
    ],
  ])('%s', (_name, events, expected) => {
    const simulation = simulateAll(events);
    expect({
      consecutiveFailures: simulation.state.publication.consecutiveFailures,
      retryDueAt: simulation.state.publication.retryDueAt,
      started: simulation.started,
    }).toEqual(expected);
  });
});

/**
 * Who owns the automatic retry (ADR 0097). A failed attempt with pending demand opens a backoff;
 * only the timer armed for the backoff still open admits a retry, at most one; its firing closes
 * the backoff whatever the wall clock reads, and so does the end of any attempt. Obsolete timers
 * stay alive here, as a late follow-up on another worker can leave one. `fail-held` is a failure
 * whose follow-up has not run yet; `late-arm:k` runs it after it passed its check while backoff k
 * was open: its timer replaces the open backoff's one. The rule is checked after every step; each
 * row lists the steps on which an attempt started after the first one.
 */
describe('publication retry ownership', () => {
  type Step =
    | 'explicit'
    | 'fail'
    | 'fail-held'
    | 'hold-start'
    | 'other-wake'
    | 'producer-change'
    | 'rtk'
    | 'start'
    | 'succeed'
    | `clock:${number}`
    | `late-arm:${number}`
    | `timer:${number}`;

  interface Backoff {
    admitted: number;
    /** How far the wall clock has stood behind (`backwardMs`) or ahead (`forwardMs`) of where it was at the opening. */
    backwardMs: number;
    readonly delayMs: number;
    forwardMs: number;
    readonly identity: number;
    /** The delay of an obsolete timer a late follow-up armed over this backoff's own timer. */
    lateMs: number;
    readonly openedAt: number;
    readonly wallOffsetAtOpen: number;
  }

  interface Simulation {
    backoffs: Backoff[];
    readonly broken: string[];
    job: PublicationJob | undefined;
    /** Monotonic time: what timers sleep on. */
    now: number;
    open: number | undefined;
    /** Set by `hold-start`: the worker leaves the queued job waiting until `start`. */
    parked: boolean;
    /** The RTK job a producer change queued; the `rtk` step runs it. */
    rtkJob: SourceJob | undefined;
    running: { readonly dataTarget: number; readonly requestTarget: number; readonly startedAt: number } | undefined;
    readonly started: Step[];
    state: ReturnType<typeof initialSourceControlState>;
    /** Each timer by the backoff that armed it (`timer:1` is the first): the backoff it sleeps for and when it fires. */
    readonly timers: ({ backoff: number; firesAt: number } | undefined)[];
    wallOffset: number;
  }

  const wall = (simulation: Simulation): number => simulation.now + simulation.wallOffset;

  const publicationIdle = (simulation: Simulation): boolean =>
    !(simulation.state.publication.queued || simulation.state.publication.running);

  const admit = (simulation: Simulation, reason: Exclude<PublicationJob['reason'], 'retry'>): boolean => {
    const admitted = admitPublicationJob(simulation.state, wall(simulation), reason);
    simulation.state = admitted.state;
    simulation.job = admitted.decision ?? simulation.job;
    return admitted.decision !== undefined;
  };

  const finishAttempt = (
    simulation: Simulation,
    step: string,
    result: { readonly revision: string } | undefined,
    armTimer = true,
  ) => {
    const running = simulation.running;
    if (running === undefined) {
      throw new Error(`${step} needs a running attempt`);
    }
    simulation.running = undefined;
    const finished = finishPublicationJobTransition(
      simulation.state,
      running.startedAt,
      running.requestTarget,
      running.dataTarget,
      result,
      wall(simulation),
      retryPolicy,
    );
    simulation.state = finished.state;
    // The end of an attempt closes the backoff; a failure may open the next one.
    simulation.open = undefined;
    if (finished.decision.requeue === 'now') {
      admit(simulation, 'request');
    } else if (finished.decision.requeue === 'after') {
      const index = simulation.backoffs.length;
      simulation.backoffs.push({
        admitted: 0,
        backwardMs: 0,
        delayMs: finished.decision.delayMs,
        forwardMs: 0,
        identity: finished.decision.generation,
        lateMs: 0,
        openedAt: simulation.now,
        wallOffsetAtOpen: simulation.wallOffset,
      });
      simulation.open = index;
      if (armTimer) {
        simulation.timers[index] = { backoff: index, firesAt: simulation.now + finished.decision.delayMs };
      }
    }
  };

  const stepWallClock = (simulation: Simulation, stepMs: number): void => {
    simulation.wallOffset += stepMs;
    for (const backoff of simulation.backoffs) {
      const displacement = simulation.wallOffset - backoff.wallOffsetAtOpen;
      backoff.forwardMs = Math.max(backoff.forwardMs, displacement);
      backoff.backwardMs = Math.max(backoff.backwardMs, -displacement);
    }
  };

  /** The held follow-up of backoff `index` arms its timer now; the open backoff's timer is replaced. */
  const lateArm = (simulation: Simulation, label: string, index: number): void => {
    const backoff = simulation.backoffs[index];
    if (backoff === undefined || simulation.timers[index] !== undefined) {
      throw new Error(`${label} needs a held follow-up`);
    }
    const openIndex = simulation.open;
    const open = openIndex === undefined || openIndex === index ? undefined : simulation.backoffs[openIndex];
    if (openIndex !== undefined && open !== undefined) {
      simulation.timers[openIndex] = undefined;
      open.lateMs = Math.max(open.lateMs, backoff.delayMs);
    }
    simulation.timers[index] = { backoff: index, firesAt: simulation.now + backoff.delayMs };
  };

  const changed = { _tag: 'success', result: { changed: true, inputCount: 1, outputCount: 1, warnings: [] } } as const;
  const unchanged = {
    _tag: 'success',
    result: { changed: false, inputCount: 1, outputCount: 1, warnings: [] },
  } as const;

  const runSource = (
    simulation: Simulation,
    label: string,
    sourceId: 'checkouts.status' | 'claude.sessions' | 'rtk.savings',
    completion: typeof changed | typeof unchanged,
  ): void => {
    const queued = sourceId === 'rtk.savings' ? simulation.rtkJob : undefined;
    simulation.rtkJob = sourceId === 'rtk.savings' ? undefined : simulation.rtkJob;
    const finished = runSourceToFinish(simulation.state, sourceId, queued, completion, wall(simulation));
    simulation.state = finished.state;
    simulation.rtkJob = finished.rtkJob ?? simulation.rtkJob;
    if (!finished.decision.needsPublicationWake) {
      return;
    }
    const idle = publicationIdle(simulation);
    if (!admit(simulation, 'source-wake') && idle && simulation.open === undefined) {
      simulation.broken.push(`${label}: a source wake was refused while no backoff is open`);
    }
  };

  const fireTimer = (simulation: Simulation, label: string, timerIndex: number): void => {
    const timer = simulation.timers[timerIndex];
    if (timer === undefined) {
      // A stopped timer fires nothing, as an interrupted fiber does.
      return;
    }
    simulation.now = Math.max(simulation.now, timer.firesAt);
    simulation.timers[timerIndex] = undefined;
    const backoff = simulation.backoffs[timer.backoff];
    if (backoff === undefined) {
      throw new Error(`${label}: the timer sleeps for no backoff`);
    }
    const owner = timer.backoff === simulation.open;
    const idle = publicationIdle(simulation);
    const running = simulation.state.publication.running;
    const demand = sourceControlView(simulation.state).publication.pendingDemand;
    const admission = admitPublicationRetry(simulation.state, wall(simulation), backoff.identity, retryPolicy);
    simulation.state = admission.state;
    if (owner) {
      simulation.open = undefined;
    }
    if (admission.decision._tag === 'admitted') {
      simulation.job = admission.decision.job;
      backoff.admitted += 1;
      if (!owner) {
        simulation.broken.push(`${label}: a timer of a backoff that is not open admitted a retry`);
      }
      if (backoff.admitted > 1) {
        simulation.broken.push(`${label}: a second retry was admitted for one backoff`);
      }
      // The wall clock only shapes a rearm: a forward step brings the retry earlier by at most the
      // step; a backward step and an obsolete timer armed over it make it later by at most the step
      // plus that timer's delay.
      const dueAt = backoff.openedAt + backoff.delayMs;
      if (timer.firesAt < dueAt - backoff.forwardMs) {
        simulation.broken.push(`${label}: a retry was admitted before its delay`);
      }
      if (timer.firesAt > dueAt + backoff.backwardMs + backoff.lateMs) {
        simulation.broken.push(
          `${label}: a retry was admitted later than a backward step plus an obsolete timer's delay allows`,
        );
      }
    } else if (owner && idle && demand) {
      simulation.broken.push(`${label}: the open backoff's timer admitted nothing`);
    }
    if (admission.decision._tag === 'rearm' && running) {
      // Design invariant: the running attempt arms the next timer when it ends.
      simulation.broken.push(`${label}: an obsolete timer went on sleeping while an attempt was running`);
    }
    if (admission.decision._tag === 'rearm') {
      const { delayMs, generation } = admission.decision;
      const target = simulation.backoffs.findIndex((candidate) => candidate.identity === generation);
      if (target !== simulation.open) {
        simulation.broken.push(`${label}: a timer went on sleeping for a backoff that is not open`);
      }
      simulation.timers[timerIndex] = { backoff: target, firesAt: simulation.now + delayMs };
    }
  };

  const apply = (simulation: Simulation, step: Step, label: string): void => {
    if (step.startsWith('clock:')) {
      stepWallClock(simulation, Number(step.slice('clock:'.length)));
    } else if (step.startsWith('late-arm:')) {
      lateArm(simulation, label, Number(step.slice('late-arm:'.length)) - 1);
    } else if (step.startsWith('timer:')) {
      fireTimer(simulation, label, Number(step.slice('timer:'.length)) - 1);
    } else if (step === 'explicit') {
      const requested = requestPublicationTransition(simulation.state, wall(simulation));
      simulation.state = requested.state;
      if (requested.decision.shouldQueue) {
        admit(simulation, 'request');
      }
    } else if (step === 'fail' || step === 'fail-held' || step === 'succeed') {
      finishAttempt(
        simulation,
        label,
        step === 'succeed' ? { revision: 'c'.repeat(64) } : undefined,
        step !== 'fail-held',
      );
    } else if (step === 'hold-start' || step === 'start') {
      simulation.parked = step === 'hold-start';
    } else if (step === 'other-wake') {
      runSource(simulation, label, 'checkouts.status', changed);
    } else if (step === 'producer-change') {
      runSource(simulation, label, 'claude.sessions', changed);
    } else {
      runSource(simulation, label, 'rtk.savings', unchanged);
    }
  };

  /** Starts the queued job, as the worker does: RTK lagging holds it back without an attempt. */
  const drain = (simulation: Simulation, step: Step): void => {
    if (simulation.job === undefined || simulation.parked) {
      return;
    }
    simulation.job = undefined;
    const started = startPublicationJobTransition(simulation.state, wall(simulation));
    simulation.state = started.state;
    if (started.decision.ready) {
      simulation.running = started.decision;
      simulation.started.push(step);
    }
  };

  /** Runs `steps` after a first attempt captured one request; returns what broke and what started. */
  const simulate = (steps: readonly Step[]) => {
    const simulation: Simulation = {
      backoffs: [],
      broken: [],
      job: undefined,
      now: 10_000,
      open: undefined,
      parked: false,
      rtkJob: undefined,
      running: undefined,
      started: [],
      state: requestPublicationTransition(detectedState('claude.sessions', 'checkouts.status', 'rtk.savings'), 10_000)
        .state,
      timers: [],
      wallOffset: 0,
    };
    admit(simulation, 'request');
    drain(simulation, 'explicit');
    simulation.started.length = 0;
    for (const [index, step] of steps.entries()) {
      simulation.now += 10;
      apply(simulation, step, `step ${index + 1} (${step})`);
      drain(simulation, step);
    }
    return { broken: simulation.broken, started: simulation.started };
  };

  test.each<[string, readonly Step[], readonly Step[]]>([
    [
      'a retry held back for RTK after a backward clock step starts when RTK completes',
      ['fail', 'producer-change', 'clock:-5000', 'timer:1', 'rtk'],
      ['rtk'],
    ],
    [
      'after the timer fired, another source waking is admitted whatever the wall clock reads',
      ['fail', 'producer-change', 'clock:-5000', 'timer:1', 'other-wake', 'rtk'],
      ['rtk'],
    ],
    [
      'a timer whose backoff a second failure replaced admits nothing, even at the same deadline',
      ['fail', 'explicit', 'clock:-1030', 'fail', 'timer:1', 'timer:2', 'timer:1'],
      ['explicit', 'timer:2'],
    ],
    [
      'with both timers alive, the open backoff admits one retry at its own delay',
      ['fail', 'explicit', 'fail', 'timer:1', 'timer:2', 'timer:1'],
      ['explicit', 'timer:2'],
    ],
    [
      'an obsolete timer left alone sleeps on for the open backoff and admits its retry at its delay',
      ['fail', 'explicit', 'fail', 'timer:1', 'timer:1'],
      ['explicit', 'timer:1'],
    ],
    [
      'a follow-up that arms an obsolete timer over the open one: late by at most that delay, not lost, not early',
      [
        'fail',
        'timer:1',
        'fail',
        'timer:2',
        'fail-held',
        'explicit',
        'succeed',
        'explicit',
        'fail',
        'late-arm:3',
        'timer:3',
        'timer:3',
      ],
      ['timer:1', 'timer:2', 'explicit', 'explicit', 'timer:3'],
    ],
    [
      'an obsolete timer firing during an attempt stops: it takes over no backoff opened after two forward steps',
      [
        'fail',
        'explicit',
        'fail',
        'explicit',
        'clock:1000',
        'timer:1',
        'fail',
        'clock:4000',
        'timer:1',
        'timer:1',
        'timer:3',
      ],
      ['explicit', 'explicit', 'timer:3'],
    ],
    [
      'an obsolete timer firing while a job waits to start sleeps on, so a start RTK holds back loses no retry',
      [
        'fail-held',
        'explicit',
        'fail',
        'late-arm:1',
        'clock:3000',
        'hold-start',
        'producer-change',
        'clock:-5000',
        'timer:1',
        'start',
        'rtk',
        'timer:1',
      ],
      ['explicit', 'timer:1'],
    ],
    [
      'a backward clock step holds a source wake until the timer, which admits the retry',
      ['fail', 'clock:-5000', 'other-wake', 'timer:1'],
      ['timer:1'],
    ],
    [
      'a forward clock step admits a source wake early; the timer then admits nothing',
      ['fail', 'clock:5000', 'other-wake', 'succeed', 'timer:1'],
      ['other-wake'],
    ],
    [
      'an explicit request held for RTK starts when RTK completes; the backoff it ended admits nothing',
      ['fail', 'producer-change', 'explicit', 'rtk', 'timer:1', 'fail', 'timer:2'],
      ['rtk', 'timer:2'],
    ],
    ['a success closes the backoff', ['fail', 'explicit', 'succeed', 'timer:1'], ['explicit']],
    [
      'six automatic retries, then only new demand',
      [
        'fail',
        'timer:1',
        'fail',
        'timer:2',
        'fail',
        'timer:3',
        'fail',
        'timer:4',
        'fail',
        'timer:5',
        'fail',
        'timer:6',
        'fail',
        'other-wake',
      ],
      ['timer:1', 'timer:2', 'timer:3', 'timer:4', 'timer:5', 'timer:6', 'other-wake'],
    ],
  ])('%s', (_name, steps, expected) => {
    expect(simulate(steps)).toEqual({ broken: [], started: [...expected] });
  });
});

describe('the end of an RTK hold', () => {
  const undetected = { availability: 'not-detected', reason: { code: 'input-missing' } } as const;

  /** A Claude change queued RTK and an explicit request's job started: RTK holds it back. */
  const heldRequest = () => {
    const producer = runSourceToFinish(
      detectedState('claude.sessions', 'rtk.savings'),
      'claude.sessions',
      undefined,
      { _tag: 'success', result: { changed: true, inputCount: 1, outputCount: 1, warnings: [] } },
      10,
    );
    if (producer.rtkJob === undefined) {
      throw new Error('Expected the RTK job to be queued');
    }
    const requested = requestPublicationTransition(producer.state, 11).state;
    const held = startPublicationJobTransition(admitPublicationJob(requested, 11, 'request').state, 12);
    if (held.decision.ready) {
      throw new Error('Expected RTK to hold the request back');
    }
    return { rtkJob: producer.rtkJob, state: held.state };
  };

  test.each(['not-detected', 'misconfigured', 'unsupported'] as const)(
    'a detection reporting RTK %s wakes the held publication once; repeating it wakes nothing',
    (availability) => {
      const { state } = heldRequest();
      const lost = applyDetectionTransition(state, 'rtk.savings', { availability, reason: { code: 'none' } }, 13);
      expect(lost.decision.wakePublication).toBe(true);
      const again = applyDetectionTransition(lost.state, 'rtk.savings', { availability, reason: { code: 'none' } }, 14);
      expect(again.decision.wakePublication).toBe(false);
    },
  );

  test('a detection that leaves RTK detected wakes nothing, and the publication stays held', () => {
    const { state } = heldRequest();
    const same = applyDetectionTransition(state, 'rtk.savings', detected, 13);
    expect(same.decision).toMatchObject({ shouldQueue: false, wakePublication: false });
    expect(startPublicationJobTransition(admitPublicationJob(same.state, 14, 'request').state, 15).decision.ready).toBe(
      false,
    );
  });

  test('a hold that ends while a publication is queued or running wakes nothing more', () => {
    const { rtkJob, state } = heldRequest();
    const queued = admitPublicationJob(state, 13, 'request').state;
    expect(applyDetectionTransition(queued, 'rtk.savings', undetected, 14).decision.wakePublication).toBe(false);
    expect(cancelQueuedSourceJobTransition(queued, rtkJob, 14).decision.wakePublication).toBe(false);

    const lost = applyDetectionTransition(queued, 'rtk.savings', undetected, 14).state;
    const running = startPublicationJobTransition(lost, 15);
    expect(running.decision.ready).toBe(true);
    const redetected = applyDetectionTransition(running.state, 'rtk.savings', detected, 16).state;
    expect(applyDetectionTransition(redetected, 'rtk.savings', undetected, 17).decision.wakePublication).toBe(false);
  });

  test('a hold with no attempt owed wakes nothing when it ends', () => {
    const { state } = heldRequest();
    const started = startPublicationJobTransition(
      admitPublicationJob(applyDetectionTransition(state, 'rtk.savings', undetected, 13).state, 13, 'source-wake')
        .state,
      14,
    );
    if (!started.decision.ready) {
      throw new Error('Expected the attempt to start once RTK is missing');
    }
    const published = finishPublicationJobTransition(
      started.state,
      14,
      started.decision.requestTarget,
      started.decision.dataTarget,
      { revision: 'b'.repeat(64) },
      15,
      retryPolicy,
    ).state;
    // RTK comes back still behind with its job still queued: it holds again, but nothing is owed,
    // so losing it again wakes nothing.
    const back = applyDetectionTransition(published, 'rtk.savings', detected, 16).state;
    expect(back.sources['rtk.savings']).toMatchObject({ availability: 'detected', job: 'queued' });
    expect(applyDetectionTransition(back, 'rtk.savings', undetected, 17).decision.wakePublication).toBe(false);
  });

  test('an RTK run that finishes unavailable before catching up wakes the held publication', () => {
    const { rtkJob, state } = heldRequest();
    const started = startSourceJobTransition(state, rtkJob, 13);
    // Another Claude change raises the target while RTK runs, so its run cannot release the hold.
    const claude = runSourceToFinish(
      started.state,
      'claude.sessions',
      undefined,
      { _tag: 'success', result: { changed: true, inputCount: 1, outputCount: 1, warnings: [] } },
      14,
    );
    // As the runtime does: that change wakes the publication, and RTK, still running, holds it again.
    const reheld = startPublicationJobTransition(admitPublicationJob(claude.state, 14, 'source-wake').state, 14);
    expect(reheld.decision.ready).toBe(false);
    const finished = finishSourceJobTransition(
      reheld.state,
      rtkJob,
      13,
      started.decision.rtkTargetGeneration,
      {
        _tag: 'success',
        result: {
          changed: false,
          inputCount: 0,
          outputCount: 0,
          unavailable: { code: 'input-missing', message: 'Missing.' },
          warnings: [],
        },
      },
      15,
    );
    // RTK is still behind, but reported missing: no rerun is queued, and the hold ends with this step.
    expect(finished.decision).toMatchObject({ detected: false, needsPublicationWake: true });
    expect(finished.decision.rtkJob).toBeUndefined();
    expect(finished.state.rtkRequiredGeneration).toBeGreaterThan(finished.state.rtkCompletedGeneration);
  });

  test('an RTK run that finishes behind and detected is rerun, and wakes nothing', () => {
    const { rtkJob, state } = heldRequest();
    const started = startSourceJobTransition(state, rtkJob, 13);
    const claude = runSourceToFinish(
      started.state,
      'claude.sessions',
      undefined,
      { _tag: 'success', result: { changed: true, inputCount: 1, outputCount: 1, warnings: [] } },
      14,
    );
    // As the runtime does: that change wakes the publication, and RTK, still running, holds it again.
    const reheld = startPublicationJobTransition(admitPublicationJob(claude.state, 14, 'source-wake').state, 14);
    expect(reheld.decision.ready).toBe(false);
    const finished = finishSourceJobTransition(
      reheld.state,
      rtkJob,
      13,
      started.decision.rtkTargetGeneration,
      { _tag: 'success', result: { changed: false, inputCount: 1, outputCount: 1, warnings: [] } },
      15,
    );
    expect(finished.decision).toMatchObject({
      needsPublicationWake: false,
      rtkJob: { sourceId: 'rtk.savings', trigger: 'dependency' },
    });
  });

  test('a producer finish queues RTK in its own step, so a publication another worker starts next is held', () => {
    const requested = requestPublicationTransition(detectedState('claude.sessions', 'rtk.savings'), 10).state;
    const queued = admitPublicationJob(requested, 10, 'request').state;
    const producer = admitSourceJob(queued, 'claude.sessions', true, 11, 'manual');
    if (producer.decision === undefined) {
      throw new Error('Expected Claude to be admitted');
    }
    const started = startSourceJobTransition(producer.state, producer.decision, 11);
    const finished = finishSourceJobTransition(
      started.state,
      producer.decision,
      11,
      started.decision.rtkTargetGeneration,
      { _tag: 'success', result: { changed: true, inputCount: 1, outputCount: 1, warnings: [] } },
      12,
    );
    // No step between the finish and the start: the publication job already queued is held.
    expect(startPublicationJobTransition(finished.state, 13).decision.ready).toBe(false);
    expect(finished.decision.rtkJob).toMatchObject({ sourceId: 'rtk.savings', trigger: 'dependency' });
    expect(finished.state.sources['rtk.savings'].job === 'queued').toBe(true);
  });

  test('an RTK rerun is queued by the finish, so a detection dropping RTK right after it wakes the publication', () => {
    const { rtkJob, state } = heldRequest();
    const started = startSourceJobTransition(state, rtkJob, 13);
    const claude = runSourceToFinish(
      started.state,
      'claude.sessions',
      undefined,
      { _tag: 'success', result: { changed: true, inputCount: 1, outputCount: 1, warnings: [] } },
      14,
    );
    const reheld = startPublicationJobTransition(admitPublicationJob(claude.state, 14, 'source-wake').state, 14);
    expect(reheld.decision.ready).toBe(false);
    const finished = finishSourceJobTransition(
      reheld.state,
      rtkJob,
      13,
      started.decision.rtkTargetGeneration,
      { _tag: 'success', result: { changed: false, inputCount: 1, outputCount: 1, warnings: [] } },
      15,
    );
    // Detection reports RTK missing before the rerun starts: that ends the hold the rerun keeps.
    const lost = applyDetectionTransition(finished.state, 'rtk.savings', undetected, 16);
    expect(lost.decision.wakePublication).toBe(true);
    expect(finished.decision).toMatchObject({ needsPublicationWake: false, rtkJob: { sourceId: 'rtk.savings' } });
  });

  test('an RTK rerun the finish cannot queue (RTK reported unavailable) ends the hold and wakes', () => {
    const { rtkJob, state } = heldRequest();
    const started = startSourceJobTransition(state, rtkJob, 13);
    const claude = runSourceToFinish(
      started.state,
      'claude.sessions',
      undefined,
      { _tag: 'success', result: { changed: true, inputCount: 1, outputCount: 1, warnings: [] } },
      14,
    );
    const reheld = startPublicationJobTransition(admitPublicationJob(claude.state, 14, 'source-wake').state, 14);
    const finished = finishSourceJobTransition(
      reheld.state,
      rtkJob,
      13,
      started.decision.rtkTargetGeneration,
      {
        _tag: 'success',
        result: {
          changed: false,
          inputCount: 0,
          outputCount: 0,
          unavailable: { code: 'input-missing', message: 'Missing.' },
          warnings: [],
        },
      },
      15,
    );
    expect(finished.decision.rtkJob).toBeUndefined();
    expect(finished.state.sources['rtk.savings'].job === 'queued').toBe(false);
    expect(finished.decision.needsPublicationWake).toBe(true);
  });

  test('a policy change that disables RTK wakes the held publication; one that ends no hold wakes nothing', () => {
    const { state } = heldRequest();
    // The optimistic disable, and the rollback of a failed enable, both apply this transition.
    const disabled = setSourcePolicyTransition(state, 'rtk.savings', false, 13);
    expect(disabled.decision.wakePublication).toBe(true);
    expect(
      startPublicationJobTransition(admitPublicationJob(disabled.state, 14, 'source-wake').state, 14).decision.ready,
    ).toBe(true);
    // Enabling RTK again ends no hold; disabling a source RTK does not depend on ends none either.
    expect(setSourcePolicyTransition(disabled.state, 'rtk.savings', true, 15).decision.wakePublication).toBe(false);
    expect(setSourcePolicyTransition(state, 'claude.sessions', false, 15).decision.wakePublication).toBe(false);
    // A hold that ends while a publication is queued queues nothing more.
    const queued = admitPublicationJob(state, 13, 'request').state;
    expect(setSourcePolicyTransition(queued, 'rtk.savings', false, 14).decision.wakePublication).toBe(false);
  });

  test('a stale RTK job requeues itself in the skipping step, so RTK keeps holding the publication', () => {
    const { rtkJob, state } = heldRequest();
    // A disable and an enable while the job waits leave it one policy revision behind.
    const disabled = setSourcePolicyTransition(state, 'rtk.savings', false, 13).state;
    const reEnabled = setSourcePolicyTransition(disabled, 'rtk.savings', true, 14).state;
    const skipped = startSourceJobTransition(reEnabled, rtkJob, 15);
    expect(skipped.decision).toMatchObject({
      requeuedJob: { policyRevision: 2, sourceId: 'rtk.savings', trigger: 'dependency' },
      run: false,
    });
    expect(withLifecycle(skipped.state.sources['rtk.savings'])).toMatchObject({ job: 'queued', lifecycle: 'queued' });
    expect(skipped.state.queueDepth).toBe(reEnabled.queueDepth);
    // No step between the skip and the requeue: another worker's publication start stays held, and a
    // detection dropping RTK right after the skip ends that hold and wakes the publication.
    expect(
      startPublicationJobTransition(admitPublicationJob(skipped.state, 16, 'request').state, 16).decision.ready,
    ).toBe(false);
    expect(applyDetectionTransition(skipped.state, 'rtk.savings', undetected, 16).decision.wakePublication).toBe(true);
  });
});

describe('publication settling', () => {
  const job: PublicationJob = { _tag: 'publication', deferrals: 0, queuedAt: 1000, reason: 'source-wake' };

  test.each(['request', 'source-wake'] as const)('records %s admission without allowing a second job', (reason) => {
    const initial = requestPublicationTransition(detectedState('claude.sessions'), 1000).state;
    const admitted = admitPublicationJob(initial, 1000, reason);
    expect(admitted.decision).toEqual({ ...job, reason });
    expect(admitted.state.queueDepth).toBe(1);
    expect(admitted.state.publication.queued).toBe(true);
    expect(admitPublicationJob(admitted.state, 1001, reason).decision).toBeUndefined();
    const started = startPublicationJobTransition(admitted.state, 1002);
    expect(admitPublicationJob(started.state, 1003, reason).decision).toBeUndefined();
  });

  test('runs when no source is queued or due soon', () => {
    expect(publicationSettleDecision(detectedState('claude.sessions'), job, 1000, 5000, 2)).toEqual({ defer: false });
  });

  test('yields immediately to a queued source without mutating pending publication demand', () => {
    const source = admitSourceJob(
      detectedState('claude.sessions', 'codex.sessions'),
      'claude.sessions',
      true,
      990,
      'cadence',
    );
    if (source.decision === undefined) {
      throw new Error('Expected the source job to be admitted');
    }
    const sourceStart = startSourceJobTransition(source.state, source.decision, 991);
    const changed = finishSourceJobTransition(
      sourceStart.state,
      source.decision,
      991,
      sourceStart.decision.rtkTargetGeneration,
      { _tag: 'success', result: { changed: true, inputCount: 1, outputCount: 1, warnings: [] } },
      992,
    );
    expect(changed.decision.needsPublicationWake).toBe(true);
    const admitted = admitPublicationJob(changed.state, 1000, 'source-wake');
    const queued = admitSourceJob(admitted.state, 'codex.sessions', true, 1000, 'cadence').state;

    expect(publicationSettleDecision(queued, job, 1000, 5000, 2)).toEqual({ defer: true, waitMs: 0 });
    expect(queued.publication).toMatchObject({
      acknowledgedRequestGeneration: 0,
      queued: true,
      requestedGeneration: 1,
      running: false,
    });
    expect(queued.queueDepth).toBe(2);
  });

  test.each([
    [3000, { defer: true, waitMs: 3000 }],
    [5000, { defer: true, waitMs: 5000 }],
    [8000, { defer: false }],
    [-1000, { defer: true, waitMs: 0 }],
  ] as const)('handles a source due in %i ms', (untilDue, expected) => {
    const scheduled = scheduleSourceTransition(
      detectedState('claude.sessions', 'codex.sessions'),
      'codex.sessions',
      1000 + untilDue,
      1000,
    ).state;
    expect(publicationSettleDecision(scheduled, job, 1000, 5000, 2)).toEqual(expected);
  });

  test.each([
    [-1000, { defer: true, waitMs: 250 }],
    [100, { defer: true, waitMs: 250 }],
    [3000, { defer: true, waitMs: 3000 }],
  ] as const)('waits at least the minimum for a due but unqueued source (%i ms)', (untilDue, expected) => {
    const scheduled = scheduleSourceTransition(
      detectedState('claude.sessions', 'codex.sessions'),
      'codex.sessions',
      1000 + untilDue,
      1000,
    ).state;
    expect(publicationSettleDecision(scheduled, job, 1000, 5000, 2, 250)).toEqual(expected);
    // A queued source still yields immediately: the re-offer lands behind it.
    const queued = admitSourceJob(scheduled, 'codex.sessions', true, 1000, 'cadence').state;
    expect(publicationSettleDecision(queued, job, 1000, 5000, 2, 250)).toEqual({ defer: true, waitMs: 0 });
  });

  test('chooses the earliest due source', () => {
    const initial = detectedState('claude.sessions', 'codex.sessions');
    const first = scheduleSourceTransition(initial, 'claude.sessions', 5000, 1000).state;
    const second = scheduleSourceTransition(first, 'codex.sessions', 3000, 1000).state;
    expect(publicationSettleDecision(second, job, 1000, 5000, 2)).toEqual({ defer: true, waitMs: 2000 });
  });

  test('never defers an explicit request or a job at its deferral limit', () => {
    const queued = admitSourceJob(detectedState('codex.sessions'), 'codex.sessions', true, 1000, 'manual').state;
    expect(publicationSettleDecision(queued, { ...job, reason: 'request' }, 1000, 5000, 2)).toEqual({ defer: false });
    expect(publicationSettleDecision(queued, { ...job, deferrals: 1 }, 1000, 5000, 2)).toEqual({
      defer: true,
      waitMs: 0,
    });
    expect(publicationSettleDecision(queued, { ...job, deferrals: 2 }, 1000, 5000, 2)).toEqual({ defer: false });
    expect(publicationSettleDecision(queued, { ...job, deferrals: 3 }, 1000, 5000, 2)).toEqual({ defer: false });
  });

  test('keeps an explicit request that joins a queued source-wake job from settling', () => {
    // A finished source left data to publish: the wake it owes is admitted.
    const sources = detectedState('claude.sessions', 'codex.sessions');
    const dirty = { ...sources, publication: { ...sources.publication, dirtyGeneration: 1 } };
    const woken = admitPublicationJob(dirty, 1000, 'source-wake');
    expect(woken.decision).toMatchObject({ reason: 'source-wake' });
    const queuedSource = admitSourceJob(woken.state, 'codex.sessions', true, 1000, 'cadence').state;
    expect(publicationSettleDecision(queuedSource, job, 1000, 5000, 2)).toEqual({ defer: true, waitMs: 0 });

    const joined = requestPublicationTransition(queuedSource, 1001);
    expect(joined.decision).toEqual({ requestGeneration: 1, shouldQueue: false });
    expect(joined.state.publication).toMatchObject({
      explicitRequestPending: true,
      queued: true,
      requestedGeneration: 1,
    });
    expect(publicationSettleDecision(joined.state, job, 1001, 5000, 2)).toEqual({ defer: false });

    const started = startPublicationJobTransition(joined.state, 1002);
    expect(started.decision.ready).toBe(true);
    expect(started.state.publication).toMatchObject({ explicitRequestPending: false, queued: false, running: true });
  });

  test('keeps the explicit marker of a request admitted as its own job until an attempt starts', () => {
    const requested = requestPublicationTransition(detectedState('claude.sessions'), 1000);
    expect(requested.decision).toEqual({ requestGeneration: 1, shouldQueue: true });
    expect(requested.state.publication.explicitRequestPending).toBe(true);
    const started = startPublicationJobTransition(admitPublicationJob(requested.state, 1000, 'request').state, 1001);
    expect(started.decision.ready).toBe(true);
    expect(started.state.publication.explicitRequestPending).toBe(false);
  });

  test('keeps the explicit marker while RTK holds back the request job, so the wake that follows never settles', () => {
    const producer = admitSourceJob(
      detectedState('claude.sessions', 'codex.sessions', 'rtk.savings'),
      'claude.sessions',
      true,
      990,
      'cadence',
    );
    if (producer.decision === undefined) {
      throw new Error('Expected the producer job to be admitted');
    }
    const producerStart = startSourceJobTransition(producer.state, producer.decision, 991);
    const producerFinish = finishSourceJobTransition(
      producerStart.state,
      producer.decision,
      991,
      producerStart.decision.rtkTargetGeneration,
      { _tag: 'success', result: { changed: true, inputCount: 1, outputCount: 1, warnings: [] } },
      992,
    );
    expect(producerFinish.decision.rtkJob).toMatchObject({ sourceId: 'rtk.savings', trigger: 'dependency' });
    // That finish queued the RTK job, and it holds the publication.
    const requested = requestPublicationTransition(producerFinish.state, 1000).state;
    const held = startPublicationJobTransition(admitPublicationJob(requested, 1000, 'request').state, 1001);
    expect(held.decision.ready).toBe(false);
    expect(held.state.publication).toMatchObject({ explicitRequestPending: true, queued: false, running: false });

    const dueSoon = scheduleSourceTransition(held.state, 'codex.sessions', 2000, 1002).state;
    const woken = admitPublicationJob(dueSoon, 1003, 'source-wake');
    if (woken.decision === undefined) {
      throw new Error('Expected the source wake to be admitted');
    }
    expect(publicationSettleDecision(woken.state, woken.decision, 1003, 5000, 2)).toEqual({ defer: false });
  });

  test('ignores disabled and unavailable sources even when queued or due soon', () => {
    const initial = detectedState('claude.sessions', 'codex.sessions');
    const scheduled = scheduleSourceTransition(initial, 'claude.sessions', 4000, 1000).state;
    const queued = admitSourceJob(scheduled, 'codex.sessions', true, 1000, 'manual').state;
    const ignored = {
      ...queued,
      sources: {
        ...queued.sources,
        'claude.sessions': { ...queued.sources['claude.sessions'], enabled: false, job: 'queued' as const },
        'codex.sessions': {
          ...queued.sources['codex.sessions'],
          availability: 'not-detected' as const,
          nextDueAt: new Date(4000).toISOString(),
        },
      },
    };
    expect(publicationSettleDecision(ignored, job, 1000, 5000, 2)).toEqual({ defer: false });
  });
});
