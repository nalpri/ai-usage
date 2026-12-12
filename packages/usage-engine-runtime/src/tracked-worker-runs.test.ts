import { describe, expect, test } from 'bun:test';
import { createTrackedWorkerRuns, type TrackedWorkerEnd } from './tracked-worker-runs';

interface FakeOutcome {
  readonly kind: 'failed' | 'succeeded';
}

interface FakeLaunch {
  readonly outcome: Promise<FakeOutcome>;
  readonly reject: (error: unknown) => void;
  readonly resolve: (outcome: FakeOutcome) => void;
  readonly terminated: string[];
}

/** A launch the test drives: its outcome settles when told; `terminate` is recorded. */
const fakeLaunch = (): FakeLaunch => {
  const deferred = Promise.withResolvers<FakeOutcome>();
  return { outcome: deferred.promise, reject: deferred.reject, resolve: deferred.resolve, terminated: [] };
};

/** Runs whose `terminate` records the reason and settles the outcome as a stopped failure. */
const fakeRuns = (events: string[] = []) =>
  createTrackedWorkerRuns<FakeOutcome, FakeLaunch>({
    terminate: (launch) => {
      events.push('terminate');
      launch.terminated.push('shutdown');
      queueMicrotask(() => launch.resolve({ kind: 'failed' }));
    },
  });

/** An end that records what it saw. */
const recordingEnd = (seen: { outcome: FakeOutcome; stopping: boolean }[]): TrackedWorkerEnd<FakeOutcome> => ({
  onEnd: (outcome, { stopping }) => {
    seen.push({ outcome, stopping });
    return Promise.resolve();
  },
  onError: () => undefined,
});

const flush = async (): Promise<void> => {
  await new Promise((resolve) => setTimeout(resolve, 0));
};

describe('tracked worker runs', () => {
  test('live lists the tracked ids, settle waits for every run, and live is empty afterwards', async () => {
    const runs = fakeRuns();
    const seen: { outcome: FakeOutcome; stopping: boolean }[] = [];
    const first = fakeLaunch();
    const second = fakeLaunch();
    runs.track('first', first, recordingEnd(seen));
    runs.track('second', second, recordingEnd(seen));
    expect(runs.live()).toEqual(['first', 'second']);
    expect(runs.get('first')).toBe(first);
    expect(runs.get('missing')).toBeUndefined();

    let settled = false;
    const settling = runs.settle().then(() => {
      settled = true;
    });
    first.resolve({ kind: 'succeeded' });
    await flush();
    expect(settled).toBe(false);
    expect(runs.live()).toEqual(['second']);

    second.resolve({ kind: 'succeeded' });
    await settling;
    expect(settled).toBe(true);
    expect(runs.live()).toEqual([]);
    expect(seen).toEqual([
      { outcome: { kind: 'succeeded' }, stopping: false },
      { outcome: { kind: 'succeeded' }, stopping: false },
    ]);
  });

  test('stopAll waits for a held start that resolves after it was called and terminates the run that start tracked', async () => {
    const events: string[] = [];
    const runs = fakeRuns(events);
    const seen: { outcome: FakeOutcome; stopping: boolean }[] = [];
    const launch = fakeLaunch();
    const gate = Promise.withResolvers<void>();
    const held = runs.holdStart(
      (async () => {
        await gate.promise;
        runs.track('late', launch, recordingEnd(seen));
        return 'launched';
      })(),
    );

    const stopped: { count: number | null } = { count: null };
    const stopping = runs.stopAll().then((count) => {
      stopped.count = count;
    });
    await flush();
    expect(stopped.count).toBeNull();
    expect(events).toEqual([]);

    gate.resolve();
    expect(await held).toBe('launched');
    await stopping;
    expect(stopped.count).toBe(1);
    expect(launch.terminated).toEqual(['shutdown']);
    expect(seen).toEqual([{ outcome: { kind: 'failed' }, stopping: true }]);
    expect(runs.live()).toEqual([]);
  });

  test('stopAll waits for a held start that fails and stops nothing', async () => {
    const runs = fakeRuns();
    const held = runs.holdStart(Promise.reject(new Error('launch refused')));
    const stopping = runs.stopAll();
    await expect(held).rejects.toThrow('launch refused');
    expect(await stopping).toBe(0);
  });

  test('isStopping turns true when stopAll is called, before any run is terminated', async () => {
    const observed: boolean[] = [];
    const runs = createTrackedWorkerRuns<FakeOutcome, FakeLaunch>({
      terminate: (launch) => {
        observed.push(runs.isStopping());
        launch.resolve({ kind: 'failed' });
      },
    });
    runs.track('one', fakeLaunch(), recordingEnd([]));
    expect(runs.isStopping()).toBe(false);
    const stopping = runs.stopAll();
    expect(runs.isStopping()).toBe(true);
    expect(await stopping).toBe(1);
    expect(observed).toEqual([true]);
  });

  test('onEnd sees stopping false for an outcome resolved before stopAll and true for one resolved after', async () => {
    const runs = fakeRuns();
    const seen: { outcome: FakeOutcome; stopping: boolean }[] = [];
    const before = fakeLaunch();
    const after = fakeLaunch();
    runs.track('before', before, recordingEnd(seen));
    runs.track('after', after, recordingEnd(seen));
    before.resolve({ kind: 'succeeded' });
    await flush();
    expect(await runs.stopAll()).toBe(1);
    expect(seen).toEqual([
      { outcome: { kind: 'succeeded' }, stopping: false },
      { outcome: { kind: 'failed' }, stopping: true },
    ]);
    expect(before.terminated).toEqual([]);
    expect(after.terminated).toEqual(['shutdown']);
  });

  test('a run whose onEnd throws is reported, removed, and its end still settles', async () => {
    const runs = fakeRuns();
    const errors: unknown[] = [];
    const launch = fakeLaunch();
    runs.track('throws', launch, {
      onEnd: async () => {
        await Promise.resolve();
        throw new Error('store write failed');
      },
      onError: (error) => errors.push(error),
    });
    launch.resolve({ kind: 'succeeded' });
    await runs.settle();
    expect(runs.live()).toEqual([]);
    expect(errors).toEqual([new Error('store write failed')]);
  });

  test('a run whose outcome rejects is reported to onError and removed', async () => {
    const runs = fakeRuns();
    const errors: unknown[] = [];
    let ended = false;
    const launch = fakeLaunch();
    runs.track('rejects', launch, {
      onEnd: () => {
        ended = true;
        return Promise.resolve();
      },
      onError: (error) => errors.push(error),
    });
    launch.reject(new Error('pipe closed'));
    await runs.settle();
    expect(ended).toBe(false);
    expect(errors).toEqual([new Error('pipe closed')]);
    expect(runs.live()).toEqual([]);
  });

  test('afterRemove runs once the id left live, and settle waits for it', async () => {
    const runs = fakeRuns();
    const order: string[] = [];
    const removal = Promise.withResolvers<void>();
    const launch = fakeLaunch();
    runs.track('job', launch, {
      afterRemove: async () => {
        order.push(`afterRemove live=${runs.live().join(',')}`);
        await removal.promise;
        order.push('removed');
      },
      onEnd: () => {
        order.push(`onEnd live=${runs.live().join(',')}`);
        return Promise.resolve();
      },
      onError: () => undefined,
    });
    let settled = false;
    const settling = runs.settle().then(() => {
      settled = true;
    });
    launch.resolve({ kind: 'succeeded' });
    await flush();
    expect(order).toEqual(['onEnd live=job', 'afterRemove live=']);
    expect(settled).toBe(false);

    removal.resolve();
    await settling;
    expect(order).toEqual(['onEnd live=job', 'afterRemove live=', 'removed']);
  });

  test('afterRemove also runs after a failed end', async () => {
    const runs = fakeRuns();
    const order: string[] = [];
    const launch = fakeLaunch();
    runs.track('job', launch, {
      afterRemove: () => {
        order.push('afterRemove');
        return Promise.resolve();
      },
      onEnd: () => Promise.reject(new Error('write failed')),
      onError: () => order.push('onError'),
    });
    launch.resolve({ kind: 'succeeded' });
    await runs.settle();
    expect(order).toEqual(['onError', 'afterRemove']);
  });
});
