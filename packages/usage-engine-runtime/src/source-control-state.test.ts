import { describe, expect, test } from 'bun:test';
import { parseSourceControlSnapshot } from '@ai-usage/report-core/source-control';
import {
  admitPublicationJob,
  admitSourceJob,
  applyDetectionTransition,
  finishPublicationJobTransition,
  finishSourceJobTransition,
  initialSourceControlState,
  lifecycleAfterPolicyChange,
  outcomeAfterRun,
  type PublicationJob,
  publicationRetryDelayMs,
  publicationSettleDecision,
  reasonAfterCompletion,
  reasonForAvailability,
  requestPublicationTransition,
  scheduleSourceTransition,
  setSourcePolicyTransition,
  sourceControlView,
  startPublicationJobTransition,
  startSourceJobTransition,
} from './source-control-state';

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

describe('source control state transitions', () => {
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
          running: true,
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
    expect(lifecycleAfterPolicyChange({ ...source, availability: 'not-detected' }, true)).toBe('dormant');
    expect(reasonForAvailability('not-detected').code).toBe('input-missing');
  });

  test('keeps a picked run in pausing when policy is disabled', () => {
    const source = initialSourceControlState('instance-a', ['claude.sessions'], {}, 0).sources['claude.sessions'];
    expect(lifecycleAfterPolicyChange({ ...source, lifecycle: 'running', running: true }, false)).toBe('pausing');
  });

  test('balances queue depth for accepted, rejected, stale, and completed source jobs', () => {
    const initial = detectedState('claude.sessions');
    const accepted = admitSourceJob(initial, 'claude.sessions', true, 10, 'detection');
    const rejected = admitSourceJob(accepted.state, 'claude.sessions', true, 11, 'manual');
    expect(accepted.state.queueDepth).toBe(1);
    expect(rejected.decision).toBeUndefined();
    expect(rejected.state).toBe(accepted.state);

    const disabled = setSourcePolicyTransition(accepted.state, 'claude.sessions', false, 12);
    expect(disabled.state.sources['claude.sessions'].queued).toBe(true);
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
    expect(finished.state.sources['claude.sessions'].running).toBe(false);
  });

  test('preserves disable-after-pick and re-enables unavailable sources with an availability reason', () => {
    const initial = detectedState('claude.sessions');
    const queued = admitSourceJob(initial, 'claude.sessions', true, 10, 'detection');
    const started = startSourceJobTransition(queued.state, queued.decision!, 11);
    const disabled = setSourcePolicyTransition(started.state, 'claude.sessions', false, 12);
    expect(disabled.state.sources['claude.sessions'].lifecycle).toBe('pausing');
    const finished = finishSourceJobTransition(
      disabled.state,
      queued.decision!,
      11,
      started.decision.rtkTargetGeneration,
      { _tag: 'success', result: { changed: false, inputCount: 0, outputCount: 0, warnings: [] } },
      13,
    );
    expect(finished.state.sources['claude.sessions']).toMatchObject({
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
    expect(reEnabled.sources['claude.sessions']).toMatchObject({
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
      expect(lost.sources['claude.sessions']).toMatchObject({ availability, lifecycle: 'dormant', queued: true });
      expect(lost.queueDepth).toBe(1);
      const lostView = parseSourceControlSnapshot(sourceControlView(lost));
      expect(lostView.sources.find(({ id }) => id === 'claude.sessions')?.lifecycle).toBe('dormant');

      // The skip keeps the reason detection gave: nothing about the policy is stale.
      const skipped = startSourceJobTransition(lost, queued.decision!, 12);
      expect(skipped.decision).toMatchObject({ run: false, staleRequeue: false });
      expect(skipped.state.sources['claude.sessions']).toMatchObject({
        lastOutcome: 'skipped',
        lifecycle: 'dormant',
        queued: false,
        reason: reasonForAvailability(availability),
      });
      expect(skipped.state.queueDepth).toBe(0);

      // Detection finding the input again before the job starts makes the same job runnable again.
      const found = applyDetectionTransition(lost, 'claude.sessions', detected, 12);
      expect(found.decision.shouldQueue).toBe(false);
      expect(found.state.sources['claude.sessions']).toMatchObject({ lifecycle: 'queued', queued: true });
      const foundView = parseSourceControlSnapshot(sourceControlView(found.state));
      expect(foundView.sources.find(({ id }) => id === 'claude.sessions')?.lifecycle).toBe('queued');
      expect(startSourceJobTransition(found.state, queued.decision!, 13).decision.run).toBe(true);
    },
  );

  test('keeps a queued source that was disabled before its job started dormant when detection reports it again', () => {
    const queued = admitSourceJob(detectedState('claude.sessions'), 'claude.sessions', true, 10, 'detection');
    const disabled = setSourcePolicyTransition(queued.state, 'claude.sessions', false, 11).state;
    const redetected = applyDetectionTransition(disabled, 'claude.sessions', detected, 12).state;
    expect(redetected.sources['claude.sessions']).toMatchObject({ enabled: false, lifecycle: 'dormant', queued: true });
    expect(() => parseSourceControlSnapshot(sourceControlView(redetected))).not.toThrow();
  });

  test('shows a queued source re-enabled before its job started as queued, since that job is requeued', () => {
    const queued = admitSourceJob(detectedState('claude.sessions'), 'claude.sessions', true, 10, 'detection');
    const disabled = setSourcePolicyTransition(queued.state, 'claude.sessions', false, 11).state;
    expect(disabled.sources['claude.sessions']).toMatchObject({ lifecycle: 'dormant', queued: true });

    const reEnabled = setSourcePolicyTransition(disabled, 'claude.sessions', true, 12);
    expect(reEnabled.decision.shouldQueue).toBe(false);
    expect(reEnabled.state.sources['claude.sessions']).toMatchObject({ lifecycle: 'queued', queued: true });
    const view = parseSourceControlSnapshot(sourceControlView(reEnabled.state));
    expect(view.sources.find(({ id }) => id === 'claude.sessions')?.lifecycle).toBe('queued');

    // The job carries the old policy revision: it is skipped as stale and requeued, so a run follows.
    const started = startSourceJobTransition(reEnabled.state, queued.decision!, 13);
    expect(started.decision).toMatchObject({ run: false, staleRequeue: true });
    expect(started.state.sources['claude.sessions'].reason.code).toBe('stale-policy');

    const lost = applyDetectionTransition(
      disabled,
      'claude.sessions',
      { availability: 'not-detected', reason: reasonForAvailability('not-detected') },
      12,
    ).state;
    expect(setSourcePolicyTransition(lost, 'claude.sessions', true, 13).state.sources['claude.sessions']).toMatchObject(
      {
        lifecycle: 'dormant',
        queued: true,
      },
    );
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
    expect(producerFinish.decision.needsRtk).toBe(true);

    const rtk = admitSourceJob(state, 'rtk.savings', true, 13, 'dependency');
    const rtkStart = startSourceJobTransition(rtk.state, rtk.decision!, 14);
    const rtkFinish = finishSourceJobTransition(
      rtkStart.state,
      rtk.decision!,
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
    ): ReturnType<typeof finishSourceJobTransition> => {
      const admitted = admitSourceJob(current, sourceId, true, at, 'manual');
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

    const releasing = finish(producer.state, 'rtk.savings', false, 20);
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
      needsRtk: false,
      servedProjectionChanged: true,
    });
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
    expect(failed.decision).toEqual({ delayMs: 1000, requeue: 'after' });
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
    expect(firstFailure.decision).toEqual({ delayMs: 1000, requeue: 'after' });
    expect(firstFailure.state.publication).toMatchObject({ consecutiveFailures: 1, retryDueAt: 1010 });

    const second = runningAttempt(firstFailure.state, 1010);
    const secondFailure = finish(second, second.state, undefined, 1020);
    expect(secondFailure.decision).toEqual({ delayMs: 2000, requeue: 'after' });
    expect(secondFailure.state.publication).toMatchObject({ consecutiveFailures: 2, retryDueAt: 3020 });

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
    const attempt = runningAttempt(initialSourceControlState('instance-a', [], {}, 0), 2);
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
    expect(failed.decision).toEqual({ delayMs: 1000, requeue: 'after' });
  });

  test('refuses a retry admission after a success ended the backoff or when no demand is pending', () => {
    const attempt = runningAttempt(requested(), 2);
    const failed = finish(attempt, attempt.state, undefined, 10).state;
    expect(admitPublicationJob(failed, 1010, 'retry').decision).toMatchObject({ reason: 'retry' });

    const explicit = runningAttempt(requestPublicationTransition(failed, 20).state, 20);
    const succeeded = finish(explicit, explicit.state, { revision: 'b'.repeat(64) }, 30).state;
    expect(succeeded.publication.retryDueAt).toBeUndefined();
    const obsolete = admitPublicationJob(succeeded, 1010, 'retry');
    expect(obsolete.decision).toBeUndefined();
    expect(obsolete.state).toBe(succeeded);

    const withoutDemand = { ...succeeded, publication: { ...succeeded.publication, retryDueAt: 1010 } };
    expect(admitPublicationJob(withoutDemand, 1010, 'retry').decision).toBeUndefined();
  });

  test('never settles a retry behind a queued source', () => {
    const queued = admitSourceJob(detectedState('codex.sessions'), 'codex.sessions', true, 1000, 'manual').state;
    const retry: PublicationJob = { _tag: 'publication', deferrals: 0, queuedAt: 1000, reason: 'retry' };
    expect(publicationSettleDecision(queued, retry, 1000, 5000, 2)).toEqual({ defer: false });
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
    const requested = requestPublicationTransition(detectedState('claude.sessions', 'codex.sessions'), 1000).state;
    const admitted = admitPublicationJob(requested, 1000, 'source-wake');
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
    const woken = admitPublicationJob(detectedState('claude.sessions', 'codex.sessions'), 1000, 'source-wake');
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

  test('leaves the explicit marker clear when a request is admitted as its own job', () => {
    const requested = requestPublicationTransition(detectedState('claude.sessions'), 1000);
    expect(requested.decision).toEqual({ requestGeneration: 1, shouldQueue: true });
    expect(requested.state.publication.explicitRequestPending).toBe(false);
  });

  test('ignores disabled and unavailable sources even when queued or due soon', () => {
    const initial = detectedState('claude.sessions', 'codex.sessions');
    const scheduled = scheduleSourceTransition(initial, 'claude.sessions', 4000, 1000).state;
    const queued = admitSourceJob(scheduled, 'codex.sessions', true, 1000, 'manual').state;
    const ignored = {
      ...queued,
      sources: {
        ...queued.sources,
        'claude.sessions': { ...queued.sources['claude.sessions'], enabled: false, queued: true },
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
