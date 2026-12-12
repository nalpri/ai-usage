import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { scheduler as hostScheduler } from 'node:timers/promises';
import {
  makeCaptureWideEventSink,
  makeTestWideEventSinkLayer,
  noopWideEventSink,
  type WideEventSinkShape,
  type WideEventSnapshot,
} from '@ai-usage/effect-runtime';
import { LocalHistoryError } from '@ai-usage/local-machine/errors';
import { createLocalHistoryStorage, LocalHistoryStorage } from '@ai-usage/local-machine/local-history';
import { aiUsageConfigPath } from '@ai-usage/local-machine/machine-config';
import {
  type CollectionSourceId,
  type SourceControlView,
  type SourceDetectionResult,
  type SourcePolicyOverrides,
  sanitizeSourceWarningCode,
  updateSourcePolicyOverrides,
} from '@ai-usage/report-core/source-control';
import { UsageStoreError } from '@ai-usage/usage-store/writer';
import {
  Cause,
  Clock,
  Context,
  Deferred,
  Duration,
  Effect,
  Exit,
  Fiber,
  Layer,
  Option,
  Ref,
  Scheduler,
  Scope,
} from 'effect';
import { TestClock } from 'effect/testing';
import type { ScheduledSource } from './source-adapters';
import { createScheduledSourceRegistry, SourceRunError } from './source-adapters';
import {
  createSourceControl,
  type ReportPublicationPort,
  type SourceControlService,
  SourceControlStartupError,
  type SourcePolicyStore,
  SourcePublicationError,
} from './source-control';
import { isolatedSourceOptions } from './source-test-fixtures';
import { createUsageEngineWriterGate, type UsageEngineWriterGate } from './writer-gate';

const testEnvLayer = Layer.merge(TestClock.layer(), makeTestWideEventSinkLayer(noopWideEventSink));

/**
 * The test clock plus a record of its pending sleeps, keyed by their deadline in
 * test time. The clock itself no longer exposes them; tests use the record to
 * wait until a timer under test is actually registered before advancing time.
 * `stepWallClock` moves the wall-clock reading (`currentTimeMillis`) without
 * moving sleeps, as a clock correction moves Date.now but not setTimeout.
 */
const makeRecordingTestClockLayer = () => {
  const pending = new Set<{ readonly deadline: number }>();
  let wallClockOffsetMs = 0;
  const layer = Layer.effectContext(
    Effect.gen(function* () {
      const clock = yield* TestClock.testClockWith(Effect.succeed);
      const scheduler = yield* Scheduler.Scheduler;
      const wallClockMillis = () => clock.currentTimeMillisUnsafe() + wallClockOffsetMs;
      const recording: TestClock.TestClock = {
        ...clock,
        currentTimeMillis: Effect.sync(wallClockMillis),
        currentTimeMillisUnsafe: wallClockMillis,
        sleep: (duration) =>
          Effect.suspend(() => {
            const entry = { deadline: clock.currentTimeMillisUnsafe() + Duration.toMillis(duration) };
            pending.add(entry);
            return clock.sleep(duration).pipe(Effect.ensuring(Effect.sync(() => pending.delete(entry))));
          }),
      };
      return Context.make(Clock.Clock, recording).pipe(Context.add(Scheduler.Scheduler, scheduler));
    }),
  ).pipe(Layer.provide(TestClock.layer()));
  return {
    layer,
    pendingSleeps: (): readonly number[] => [...pending].map(({ deadline }) => deadline),
    stepWallClock: (deltaMs: number): void => {
      wallClockOffsetMs += deltaMs;
    },
  };
};

const withCaptureSink = () => {
  const sink = makeCaptureWideEventSink();
  const clock = makeRecordingTestClockLayer();
  return {
    events: sink.events,
    layer: Layer.merge(clock.layer, makeTestWideEventSinkLayer(sink)),
    pendingSleeps: clock.pendingSleeps,
    stepWallClock: clock.stepWallClock,
  };
};

/**
 * A wide-event sink that holds the first `publication` boundary event until
 * `release`: the finalizer of that attempt, and so its follow-up, waits.
 */
const withFirstPublicationEventHeld = () => {
  const clock = makeRecordingTestClockLayer();
  const released = Promise.withResolvers<void>();
  const reached = Promise.withResolvers<void>();
  let held = false;
  const sink: WideEventSinkShape = {
    ...noopWideEventSink,
    submit: (event) => {
      if (held || event.boundary !== 'publication') {
        return Effect.void;
      }
      held = true;
      reached.resolve();
      return Effect.promise(() => released.promise);
    },
  };
  return {
    layer: Layer.merge(clock.layer, makeTestWideEventSinkLayer(sink)),
    pendingSleeps: clock.pendingSleeps,
    reached: Effect.promise(() => reached.promise),
    release: Effect.sync(() => released.resolve()),
  };
};

const boundaryEvents = (events: readonly WideEventSnapshot[], boundary: string): readonly WideEventSnapshot[] =>
  events.filter((event) => event.boundary === boundary);

const detected: SourceDetectionResult = {
  availability: 'detected',
  reason: { code: 'none' },
};

const successResult = (changed = false) => ({
  changed,
  inputCount: 1,
  outputCount: 1,
  warnings: [],
});

const fakeSource = (
  id: CollectionSourceId,
  run: ScheduledSource['run'],
  detect: ScheduledSource['detect'] = Effect.succeed(detected),
  cadence: Duration.Input = Duration.minutes(1),
): ScheduledSource => ({
  cadence: Duration.fromInputUnsafe(cadence),
  detect,
  id,
  run,
});

const waitFor = (
  control: SourceControlService,
  predicate: (snapshot: SourceControlView) => boolean,
): Effect.Effect<SourceControlView> =>
  Effect.gen(function* () {
    for (let attempt = 0; attempt < 1000; attempt++) {
      const snapshot = yield* control.getSnapshot;
      if (predicate(snapshot)) {
        return snapshot;
      }
      yield* Effect.promise(() => hostScheduler.yield());
    }
    return yield* Effect.die(new Error('Timed out waiting for source-control state'));
  });

const sourceView = (snapshot: SourceControlView, sourceId: CollectionSourceId) => {
  const source = snapshot.sources.find(({ id }) => id === sourceId);
  if (!source) {
    throw new Error(`Missing source view: ${sourceId}`);
  }
  return source;
};

const waitForSleeps = (pendingSleeps: () => readonly number[], deadline: number, count: number): Effect.Effect<void> =>
  Effect.gen(function* () {
    for (let attempt = 0; attempt < 1000; attempt++) {
      if (pendingSleeps().filter((scheduledAt) => scheduledAt === deadline).length === count) {
        return;
      }
      yield* Effect.promise(() => hostScheduler.yield());
    }
    return yield* Effect.die(new Error(`Timed out waiting for ${count} sleeps at ${deadline}`));
  });

const makePolicyStore = (
  initial: SourcePolicyOverrides = {},
): Effect.Effect<{ policies: Ref.Ref<SourcePolicyOverrides>; store: SourcePolicyStore }> =>
  Effect.gen(function* () {
    const policies = yield* Ref.make(initial);
    return {
      policies,
      store: {
        load: Ref.get(policies),
        setEnabled: (sourceId, enabled) =>
          Ref.update(policies, (current) => updateSourcePolicyOverrides(current, sourceId, enabled) ?? {}),
      },
    };
  });

const makePublication = (
  events: Ref.Ref<string[]>,
): Effect.Effect<{ calls: Ref.Ref<number>; port: ReportPublicationPort }> =>
  Effect.gen(function* () {
    const calls = yield* Ref.make(0);
    return {
      calls,
      port: {
        publish: Effect.gen(function* () {
          const call = yield* Ref.updateAndGet(calls, (value) => value + 1);
          yield* Ref.update(events, (current) => [...current, `publish:${call}`]);
          return { changed: true, revision: `revision-${call}` };
        }),
      },
    };
  });

/**
 * A publication port that fails every call before `succeedFrom` (1-based) and
 * succeeds from it on. A call listed in `held` signals `started(call)` and
 * waits for `release(call)` before it answers.
 */
const makeFailingPublication = (options: { readonly held?: readonly number[]; readonly succeedFrom?: number } = {}) =>
  Effect.gen(function* () {
    const calls = yield* Ref.make(0);
    const gates = new Map<
      number,
      { readonly release: Deferred.Deferred<void>; readonly started: Deferred.Deferred<void> }
    >();
    for (const call of options.held ?? []) {
      gates.set(call, { release: yield* Deferred.make<void>(), started: yield* Deferred.make<void>() });
    }
    const gate = (call: number) => {
      const entry = gates.get(call);
      if (!entry) {
        throw new Error(`Call ${call} is not held`);
      }
      return entry;
    };
    const port: ReportPublicationPort = {
      publish: Effect.gen(function* () {
        const call = yield* Ref.updateAndGet(calls, (value) => value + 1);
        const held = gates.get(call);
        if (held) {
          yield* Deferred.succeed(held.started, undefined);
          yield* Deferred.await(held.release);
        }
        if (options.succeedFrom !== undefined && call >= options.succeedFrom) {
          return { changed: true, revision: `revision-${call}` };
        }
        return yield* Effect.fail(new Error('publication failed'));
      }),
    };
    return {
      calls,
      port,
      release: (call: number) => Deferred.succeed(gate(call).release, undefined),
      started: (call: number) => Deferred.await(gate(call).started),
    };
  });

const yieldToHost = (turns: number): Effect.Effect<void> =>
  Effect.promise(async () => {
    for (let turn = 0; turn < turns; turn++) {
      await hostScheduler.yield();
    }
  });

const waitForCount = (counter: Ref.Ref<number>, count: number): Effect.Effect<void> =>
  Effect.gen(function* () {
    for (let attempt = 0; attempt < 1000; attempt++) {
      if ((yield* Ref.get(counter)) >= count) {
        return;
      }
      yield* Effect.promise(() => hostScheduler.yield());
    }
    return yield* Effect.die(new Error(`Timed out waiting for count ${count}`));
  });

/** Advances the test clock to the earliest registered sleep once one exists. */
/**
 * Forks a terminal command so the test continues while its work is pending,
 * running it synchronously up to its first wait, as the admission-only
 * commands it replaced returned.
 */
const forkCommand = <Value, Failure>(command: Effect.Effect<Value, Failure>) =>
  Effect.forkChild(command, { startImmediately: true });

const fireNextSleep = (pendingSleeps: () => readonly number[]): Effect.Effect<void> =>
  Effect.gen(function* () {
    for (let attempt = 0; attempt < 1000 && pendingSleeps().length === 0; attempt++) {
      yield* Effect.promise(() => hostScheduler.yield());
    }
    const deadline = Math.min(...pendingSleeps());
    if (!Number.isFinite(deadline)) {
      return yield* Effect.die(new Error('Timed out waiting for a sleep'));
    }
    const now = yield* Clock.currentTimeMillis;
    yield* TestClock.adjust(Duration.millis(deadline - now));
  });

describe('source control plane', () => {
  test('a result that wakes other sources queues each once as a dependency run, without a loop', async () => {
    const wakers = (runs: Ref.Ref<string[]>): ReadonlyMap<CollectionSourceId, ScheduledSource> => {
      const record = (id: CollectionSourceId) => Ref.update(runs, (current) => [...current, id]);
      return new Map<CollectionSourceId, ScheduledSource>([
        // The woken sources sit first, so their detection runs precede the waker's and the wake
        // has to queue them again; the waker also names itself and an unregistered source.
        [
          'checkouts.status',
          fakeSource('checkouts.status', () => record('checkouts.status').pipe(Effect.as(successResult()))),
        ],
        [
          'github.pull-requests',
          fakeSource('github.pull-requests', () => record('github.pull-requests').pipe(Effect.as(successResult()))),
        ],
        [
          'claude.desktop-sessions',
          fakeSource('claude.desktop-sessions', () =>
            record('claude.desktop-sessions').pipe(
              Effect.as({
                ...successResult(),
                wake: ['checkouts.status', 'github.pull-requests', 'claude.desktop-sessions', 'rtk.savings'] as const,
              }),
            ),
          ),
        ],
      ]);
    };
    const waitForRuns = (runs: Ref.Ref<string[]>, count: number): Effect.Effect<string[]> =>
      Effect.gen(function* () {
        for (let attempt = 0; attempt < 2000; attempt++) {
          const seen = yield* Ref.get(runs);
          if (seen.length >= count) {
            return seen;
          }
          yield* Effect.promise(() => hostScheduler.yield());
        }
        return yield* Ref.get(runs);
      });
    const program = Effect.scoped(
      Effect.gen(function* () {
        const events = yield* Ref.make<string[]>([]);
        const runs = yield* Ref.make<string[]>([]);
        const { store } = yield* makePolicyStore();
        const publication = yield* makePublication(events);
        const control = yield* createSourceControl({
          initialPublicationOrder: 'externally-published',
          policyStore: store,
          publication: publication.port,
          sources: wakers(runs),
        });
        expect(yield* waitForRuns(runs, 5)).toEqual([
          'checkouts.status',
          'github.pull-requests',
          'claude.desktop-sessions',
          'checkouts.status',
          'github.pull-requests',
        ]);
        const settled = yield* waitFor(
          control,
          (view) =>
            view.queueDepth === 0 &&
            (['checkouts.status', 'github.pull-requests', 'claude.desktop-sessions'] as const).every(
              (id) => sourceView(view, id).lifecycle === 'scheduled' && sourceView(view, id).lastOutcome === 'success',
            ),
        );
        expect(settled.queueDepth).toBe(0);
        // Nothing wakes anything further: no cadence has elapsed and the woken sources name no wake.
        yield* Effect.promise(() => hostScheduler.yield());
        expect((yield* Ref.get(runs)).length).toBe(5);

        // A foreground engine (autonomous collection closed) runs what it was asked for and follows no wake.
        const foregroundRuns = yield* Ref.make<string[]>([]);
        const foreground = yield* createSourceControl({
          autonomousCollection: false,
          initialPublicationOrder: 'externally-published',
          policyStore: store,
          publication: publication.port,
          sources: wakers(foregroundRuns),
        });
        yield* waitFor(foreground, (view) =>
          (['checkouts.status', 'github.pull-requests', 'claude.desktop-sessions'] as const).every(
            (id) => sourceView(view, id).lastOutcome === 'success',
          ),
        );
        yield* Effect.promise(() => hostScheduler.yield());
        expect(yield* Ref.get(foregroundRuns)).toEqual([
          'checkouts.status',
          'github.pull-requests',
          'claude.desktop-sessions',
        ]);
      }),
    );

    await Effect.runPromise(program.pipe(Effect.provide(testEnvLayer)));
  });

  test('keeps a gated source queued until the writer permit is available', async () => {
    const program = Effect.scoped(
      Effect.gen(function* () {
        const events = yield* Ref.make<string[]>([]);
        const releaseHolder = yield* Deferred.make<void>();
        const holderEntered = yield* Deferred.make<void>();
        const sourceStarted = yield* Ref.make(false);
        const writerGate = createUsageEngineWriterGate();
        yield* Effect.forkScoped(
          writerGate.withEffect(
            Ref.update(events, (current) => [...current, 'holder-enter']).pipe(
              Effect.andThen(Deferred.succeed(holderEntered, undefined)),
              Effect.andThen(Deferred.await(releaseHolder)),
              Effect.andThen(Ref.update(events, (current) => [...current, 'holder-exit'])),
            ),
          ),
        );
        yield* Deferred.await(holderEntered);
        const { store } = yield* makePolicyStore();
        const publication = yield* makePublication(events);
        const control = yield* createSourceControl({
          policyStore: store,
          publication: publication.port,
          sourceTimeout: Duration.seconds(1),
          sources: new Map([
            [
              'claude.sessions',
              fakeSource('claude.sessions', () =>
                Ref.set(sourceStarted, true).pipe(
                  Effect.andThen(Ref.update(events, (current) => [...current, 'source-run'])),
                  Effect.as(successResult(true)),
                ),
              ),
            ],
          ]),
          writerGate,
        });

        const queued = yield* waitFor(control, (view) => sourceView(view, 'claude.sessions').lifecycle === 'queued');
        yield* TestClock.adjust(Duration.seconds(2));
        expect(sourceView(queued, 'claude.sessions').lifecycle).toBe('queued');
        expect(yield* Ref.get(sourceStarted)).toBe(false);

        yield* Deferred.succeed(releaseHolder, undefined);
        yield* waitFor(
          control,
          (view) =>
            sourceView(view, 'claude.sessions').lastOutcome === 'success' &&
            view.publication.revision !== undefined &&
            !view.publication.running,
        );
        expect(yield* Ref.get(events)).toEqual(['holder-enter', 'holder-exit', 'source-run', 'publish:1']);
      }),
    );

    await Effect.runPromise(program.pipe(Effect.provide(testEnvLayer)));
  });

  test('cancels queued bootstrap collection when autonomous admission closes', async () => {
    const program = Effect.scoped(
      Effect.gen(function* () {
        const events = yield* Ref.make<string[]>([]);
        const releaseHolder = yield* Deferred.make<void>();
        const holderEntered = yield* Deferred.make<void>();
        const sourceRuns = yield* Ref.make(0);
        const writerGate = createUsageEngineWriterGate();
        yield* Effect.forkScoped(
          writerGate.withEffect(
            Deferred.succeed(holderEntered, undefined).pipe(Effect.andThen(Deferred.await(releaseHolder))),
          ),
        );
        yield* Deferred.await(holderEntered);
        const { store } = yield* makePolicyStore();
        const publication = yield* makePublication(events);
        const control = yield* createSourceControl({
          policyStore: store,
          publication: publication.port,
          sources: new Map([
            [
              'claude.sessions',
              fakeSource('claude.sessions', () =>
                Ref.update(sourceRuns, (count) => count + 1).pipe(Effect.as(successResult(true))),
              ),
            ],
          ]),
          writerGate,
        });
        yield* waitFor(control, (view) => sourceView(view, 'claude.sessions').lifecycle === 'queued');

        yield* control.stopAutonomousCollection;
        yield* Deferred.succeed(releaseHolder, undefined);
        yield* waitFor(
          control,
          (view) =>
            sourceView(view, 'claude.sessions').lifecycle !== 'queued' &&
            view.queueDepth === 0 &&
            view.runningCount === 0 &&
            view.publication.revision !== undefined &&
            !view.publication.running,
        );
        yield* Effect.promise(() => hostScheduler.yield());

        expect(yield* Ref.get(sourceRuns)).toBe(0);
      }),
    );

    await Effect.runPromise(program.pipe(Effect.provide(testEnvLayer)));
  });

  test('returns a host event-loop turn before initial jobs execute', async () => {
    let hostTurnCompleted = false;
    let sourceObservedHostTurn = false;
    const markHostTurn = new Promise<void>((resolve) => {
      setImmediate(() => {
        hostTurnCompleted = true;
        resolve();
      });
    });
    const program = Effect.scoped(
      Effect.gen(function* () {
        const events = yield* Ref.make<string[]>([]);
        const { store } = yield* makePolicyStore();
        const publication = yield* makePublication(events);
        const control = yield* createSourceControl({
          policyStore: store,
          publication: publication.port,
          sources: new Map([
            [
              'claude.sessions',
              fakeSource('claude.sessions', () =>
                Effect.sync(() => {
                  sourceObservedHostTurn = hostTurnCompleted;
                  return successResult();
                }),
              ),
            ],
          ]),
        });

        yield* waitFor(control, (view) => sourceView(view, 'claude.sessions').lastOutcome === 'success');
      }),
    );

    await Effect.runPromise(program.pipe(Effect.provide(testEnvLayer)));
    await markHostTurn;
    expect(sourceObservedHostTurn).toBe(true);
  });

  test('publishes the stored bootstrap before initial collection begins', async () => {
    const program = Effect.scoped(
      Effect.gen(function* () {
        const events = yield* Ref.make<string[]>([]);
        const allowInitialCollection = yield* Deferred.make<void>();
        const { store } = yield* makePolicyStore();
        const publication = yield* makePublication(events);
        const control = yield* createSourceControl({
          beforeInitialCollection: Deferred.await(allowInitialCollection),
          initialPublicationOrder: 'before-collection',
          policyStore: store,
          publication: publication.port,
          sources: new Map([
            [
              'claude.sessions',
              fakeSource('claude.sessions', () =>
                Ref.update(events, (current) => [...current, 'run:claude']).pipe(Effect.as(successResult())),
              ),
            ],
          ]),
        });

        yield* waitFor(control, (view) => view.publication.revision === 'revision-1');
        expect(yield* Ref.get(events)).toEqual(['publish:1']);
        yield* Deferred.succeed(allowInitialCollection, undefined);
        yield* waitFor(
          control,
          (view) =>
            view.publication.revision === 'revision-1' && sourceView(view, 'claude.sessions').lastOutcome === 'success',
        );
        expect(yield* Ref.get(events)).toEqual(['publish:1', 'run:claude']);
      }),
    );

    await Effect.runPromise(program.pipe(Effect.provide(testEnvLayer)));
  });

  test('wraps each source run and each publication in a perf span when AI_USAGE_PERF is enabled', async () => {
    const previousPerfFlag = process.env.AI_USAGE_PERF;
    const previousConsoleError = console.error;
    const lines: string[] = [];
    console.error = (...values: unknown[]) => {
      lines.push(values.map(String).join(' '));
    };
    process.env.AI_USAGE_PERF = '1';
    try {
      const program = Effect.scoped(
        Effect.gen(function* () {
          const events = yield* Ref.make<string[]>([]);
          const { store } = yield* makePolicyStore();
          const publication = yield* makePublication(events);
          const control = yield* createSourceControl({
            policyStore: store,
            publication: publication.port,
            sources: new Map([
              ['claude.sessions', fakeSource('claude.sessions', () => Effect.succeed(successResult(true)))],
            ]),
          });

          yield* waitFor(
            control,
            (view) =>
              view.publication.revision !== undefined && sourceView(view, 'claude.sessions').lastOutcome === 'success',
          );
        }),
      );
      await Effect.runPromise(program.pipe(Effect.provide(testEnvLayer)));
    } finally {
      console.error = previousConsoleError;
      if (previousPerfFlag === undefined) {
        delete process.env.AI_USAGE_PERF;
      } else {
        process.env.AI_USAGE_PERF = previousPerfFlag;
      }
    }

    const source = lines.find((line) => line.startsWith('[perf] aiUsage.engine.source.claude.sessions ok '));
    const published = lines.find((line) => line.startsWith('[perf] aiUsage.engine.publication ok '));
    expect(source).toContain(' changed=true inputCount=1 outputCount=1 trigger=');
    expect(published).toContain(' changed=true');
    for (const line of [source, published]) {
      for (const field of [
        'cpuMs=',
        'durationMs=',
        'heapUsedMbAfter=',
        'heapUsedMbBefore=',
        'rssMbAfter=',
        'rssMbBefore=',
      ]) {
        expect(line).toContain(` ${field}`);
      }
    }
  });

  test('detects disabled sources, runs enabled sources, and publishes bootstrap last', async () => {
    const capture = withCaptureSink();
    const program = Effect.scoped(
      Effect.gen(function* () {
        const events = yield* Ref.make<string[]>([]);
        const { store } = yield* makePolicyStore({ 'codex.sessions': { enabled: false } });
        const publication = yield* makePublication(events);
        const claudeRuns = yield* Ref.make(0);
        const codexDetections = yield* Ref.make(0);
        const codexRuns = yield* Ref.make(0);
        const sources = new Map<CollectionSourceId, ScheduledSource>([
          [
            'claude.sessions',
            fakeSource('claude.sessions', () =>
              Effect.gen(function* () {
                yield* Ref.update(claudeRuns, (count) => count + 1);
                yield* Ref.update(events, (current) => [...current, 'run:claude']);
                return successResult();
              }),
            ),
          ],
          [
            'codex.sessions',
            fakeSource(
              'codex.sessions',
              () => Ref.updateAndGet(codexRuns, (count) => count + 1).pipe(Effect.as(successResult())),
              Ref.updateAndGet(codexDetections, (count) => count + 1).pipe(Effect.as(detected)),
            ),
          ],
        ]);
        const control = yield* createSourceControl({
          instanceId: 'test-instance',
          policyStore: store,
          publication: publication.port,
          sources,
        });

        const snapshot = yield* waitFor(
          control,
          (view) =>
            sourceView(view, 'claude.sessions').lastOutcome === 'success' && view.publication.revision === 'revision-1',
        );
        expect(yield* Ref.get(claudeRuns)).toBe(1);
        expect(yield* Ref.get(codexDetections)).toBe(1);
        expect(sourceView(snapshot, 'codex.sessions')).toMatchObject({
          availability: 'detected',
          lifecycle: 'dormant',
          policy: 'disabled',
        });
        expect(yield* Ref.get(events)).toEqual(['run:claude', 'publish:1']);

        // Not joined: the test ends before the publication this policy change requested.
        yield* forkCommand(control.setEnabled('codex.sessions', true));
        yield* waitFor(control, (view) => sourceView(view, 'codex.sessions').lastOutcome === 'success');
        expect(yield* Ref.get(codexRuns)).toBe(1);
      }),
    );

    await Effect.runPromise(program.pipe(Effect.provide(capture.layer)));

    const runEvents = boundaryEvents(capture.events(), 'source.run');
    expect(runEvents).toHaveLength(2);
    expect(runEvents[0]).toMatchObject({
      annotations: {
        changed: false,
        domainOutcome: 'success',
        inputCount: 1,
        outputCount: 1,
        queueDelayMs: 0,
        sourceId: 'claude.sessions',
        trigger: 'detection',
        warningsCount: 0,
      },
      outcome: 'success',
      services: [{ name: 'source.execute', outcome: 'success' }],
    });
    expect(runEvents[1]).toMatchObject({
      annotations: { sourceId: 'codex.sessions', trigger: 'manual' },
      outcome: 'success',
    });
    const publicationEvents = boundaryEvents(capture.events(), 'publication');
    expect(publicationEvents).toHaveLength(1);
    expect(publicationEvents[0]).toMatchObject({
      annotations: {
        changed: true,
        dataTarget: 0,
        previousPublishedGeneration: 0,
        queueDelayMs: 0,
        requestTarget: 1,
        revision: 'revision-1',
      },
      outcome: 'success',
      services: [{ name: 'publication.publish', outcome: 'success' }],
    });
  });

  test('emits normalized, deduplicated warning codes within the source budget', async () => {
    const capture = withCaptureSink();
    const unsafeCode = `provider/${'secret'.repeat(20)}`;
    const expectedCode = sanitizeSourceWarningCode(unsafeCode);
    const program = Effect.scoped(
      Effect.gen(function* () {
        const events = yield* Ref.make<string[]>([]);
        const { store } = yield* makePolicyStore();
        const publication = yield* makePublication(events);
        const source = fakeSource('claude.sessions', () =>
          Effect.succeed({
            ...successResult(),
            warnings: [{ code: unsafeCode }, { code: unsafeCode }],
          }),
        );
        const control = yield* createSourceControl({
          policyStore: store,
          publication: publication.port,
          sources: new Map([['claude.sessions', source]]),
        });
        yield* waitFor(control, (view) => sourceView(view, 'claude.sessions').lastOutcome === 'warning');
      }),
    );

    await Effect.runPromise(program.pipe(Effect.provide(capture.layer)));

    expect(boundaryEvents(capture.events(), 'source.run')[0]?.annotations.warningCodes).toEqual([expectedCode]);
  });

  test('continues a successful backlog after one second, then restores ordinary cadence', async () => {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const events = yield* Ref.make<string[]>([]);
          const { store } = yield* makePolicyStore();
          const publication = yield* makePublication(events);
          const runs = yield* Ref.make(0);
          const source = fakeSource('jira.issues', () =>
            Ref.updateAndGet(runs, (count) => count + 1).pipe(
              Effect.map((count) => ({ ...successResult(), continueSoon: count === 1 })),
            ),
          );
          const control = yield* createSourceControl({
            policyStore: store,
            publication: publication.port,
            sources: new Map([['jira.issues', source]]),
          });
          const first = yield* waitFor(control, (view) => sourceView(view, 'jira.issues').nextDueAt !== undefined);
          expect(
            Date.parse(sourceView(first, 'jira.issues').nextDueAt!) -
              Date.parse(sourceView(first, 'jira.issues').lastFinishedAt!),
          ).toBe(1000);
          yield* TestClock.adjust(Duration.seconds(1));
          const second = yield* waitFor(
            control,
            (view) => Effect.runSync(Ref.get(runs)) === 2 && sourceView(view, 'jira.issues').nextDueAt !== undefined,
          );
          expect(
            Date.parse(sourceView(second, 'jira.issues').nextDueAt!) -
              Date.parse(sourceView(second, 'jira.issues').lastFinishedAt!),
          ).toBe(Duration.toMillis(source.cadence));
        }),
      ).pipe(Effect.provide(testEnvLayer)),
    );
  });

  test('uses completion-relative cadence and resets it after a manual run', async () => {
    const program = Effect.scoped(
      Effect.gen(function* () {
        const events = yield* Ref.make<string[]>([]);
        const { store } = yield* makePolicyStore();
        const publication = yield* makePublication(events);
        const runs = yield* Ref.make(0);
        const source = fakeSource('claude.sessions', () =>
          Ref.updateAndGet(runs, (count) => count + 1).pipe(Effect.map(() => successResult())),
        );
        const control = yield* createSourceControl({
          policyStore: store,
          publication: publication.port,
          sources: new Map([['claude.sessions', source]]),
        });
        yield* waitFor(control, (view) => sourceView(view, 'claude.sessions').lastOutcome === 'success');

        yield* TestClock.adjust(Duration.seconds(30));
        const manualRun = yield* forkCommand(control.runSource('claude.sessions'));
        expect(sourceView(yield* control.getSnapshot, 'claude.sessions').lifecycle).toBe('queued');
        const runAll = yield* forkCommand(control.runAllEnabled);
        yield* waitFor(control, () => Effect.runSync(Ref.get(runs)) === 2);
        // Run-all admitted nothing: it joined the queued manual run and shares its outcome.
        const manualOutcome = yield* Fiber.join(manualRun);
        expect(yield* Fiber.join(runAll)).toEqual(new Map([['claude.sessions', manualOutcome]]));
        yield* TestClock.adjust(Duration.seconds(59));
        expect(yield* Ref.get(runs)).toBe(2);
        yield* TestClock.adjust(Duration.seconds(1));
        yield* waitFor(control, () => Effect.runSync(Ref.get(runs)) === 3);
      }),
    );

    await Effect.runPromise(program.pipe(Effect.provide(testEnvLayer)));
  });

  test('stops autonomous cadence admission while preserving explicit command work', async () => {
    const program = Effect.scoped(
      Effect.gen(function* () {
        const events = yield* Ref.make<string[]>([]);
        const { store } = yield* makePolicyStore();
        const publication = yield* makePublication(events);
        const runs = yield* Ref.make(0);
        const source = fakeSource('claude.sessions', () =>
          Ref.updateAndGet(runs, (count) => count + 1).pipe(Effect.map(() => successResult())),
        );
        const control = yield* createSourceControl({
          policyStore: store,
          publication: publication.port,
          sources: new Map([['claude.sessions', source]]),
        });
        yield* waitFor(control, () => Effect.runSync(Ref.get(runs)) === 1);

        yield* control.stopAutonomousCollection;
        yield* TestClock.adjust(Duration.minutes(2));
        expect(yield* Ref.get(runs)).toBe(1);
        const manualRun = yield* forkCommand(control.runSource('claude.sessions'));
        expect(sourceView(yield* control.getSnapshot, 'claude.sessions').lifecycle).toBe('queued');
        yield* waitFor(control, () => Effect.runSync(Ref.get(runs)) === 2);
        expect(yield* Fiber.join(manualRun)).toMatchObject({ kind: 'completed', lastOutcome: 'success' });
      }),
    );

    await Effect.runPromise(program.pipe(Effect.provide(testEnvLayer)));
  });

  test('retries failures at normal cadence', async () => {
    const capture = withCaptureSink();
    const program = Effect.scoped(
      Effect.gen(function* () {
        const events = yield* Ref.make<string[]>([]);
        const { store } = yield* makePolicyStore();
        const publication = yield* makePublication(events);
        const runs = yield* Ref.make(0);
        const source = fakeSource('claude.sessions', () =>
          Effect.gen(function* () {
            const run = yield* Ref.updateAndGet(runs, (count) => count + 1);
            if (run === 1) {
              return yield* Effect.fail(
                new SourceRunError({
                  cause: new Error('private failure'),
                  message: 'safe',
                  sourceId: 'claude.sessions',
                }),
              );
            }
            return successResult();
          }),
        );
        const control = yield* createSourceControl({
          policyStore: store,
          publication: publication.port,
          sources: new Map([['claude.sessions', source]]),
        });
        const failed = yield* waitFor(control, (view) => sourceView(view, 'claude.sessions').lastOutcome === 'failed');
        expect(sourceView(failed, 'claude.sessions').reason.code).toBe('run-failed');

        yield* TestClock.adjust(Duration.minutes(1));
        const recovered = yield* waitFor(
          control,
          (view) => sourceView(view, 'claude.sessions').lastOutcome === 'success',
        );
        expect(sourceView(recovered, 'claude.sessions').lastSuccessAt).toBeDefined();
        expect(yield* Ref.get(runs)).toBe(2);
      }),
    );

    await Effect.runPromise(program.pipe(Effect.provide(capture.layer)));
    const [failedEvent, recoveredEvent] = boundaryEvents(capture.events(), 'source.run');
    expect(failedEvent).toMatchObject({
      annotations: { failureKind: 'source-run-error', trigger: 'detection' },
      error: { tag: 'Error' },
      outcome: 'failure',
    });
    expect(JSON.stringify(failedEvent)).not.toContain('private failure');
    expect(recoveredEvent?.annotations.trigger).toBe('cadence');
  });

  test('records the projected cause of a failed source run without its path or message', async () => {
    const capture = withCaptureSink();
    const privatePath = '/home/operator/.claude/projects/private-project/session.jsonl';
    const program = Effect.scoped(
      Effect.gen(function* () {
        const events = yield* Ref.make<string[]>([]);
        const { store } = yield* makePolicyStore();
        const publication = yield* makePublication(events);
        const source = fakeSource('claude.sessions', () =>
          Effect.fail(
            new SourceRunError({
              cause: new LocalHistoryError({
                cause: Object.assign(new Error(`ENOENT: no such file or directory, open '${privatePath}'`), {
                  code: 'ENOENT',
                }),
                operation: 'readLines',
                path: privatePath,
              }),
              message: `Claude history failed at ${privatePath}`,
              sourceId: 'claude.sessions',
            }),
          ),
        );
        const control = yield* createSourceControl({
          policyStore: store,
          publication: publication.port,
          sources: new Map([['claude.sessions', source]]),
        });
        yield* waitFor(control, (view) => sourceView(view, 'claude.sessions').lastOutcome === 'failed');
      }),
    );

    await Effect.runPromise(program.pipe(Effect.provide(capture.layer)));
    const [failedEvent] = boundaryEvents(capture.events(), 'source.run');
    expect(failedEvent).toMatchObject({
      annotations: { failureKind: 'source-run-error', sourceId: 'claude.sessions' },
      error: { code: 'ENOENT', operation: 'readLines', tag: 'LocalHistoryError' },
      outcome: 'failure',
    });
    expect(failedEvent?.error).toEqual({ code: 'ENOENT', operation: 'readLines', tag: 'LocalHistoryError' });
    const serialized = JSON.stringify(failedEvent);
    expect(serialized).not.toContain('/home/operator');
    expect(serialized).not.toContain('no such file');
    expect(serialized).not.toContain('Claude history failed');
  });

  // The config breaks after the source was admitted: the run's own detection finds it unusable, so the published
  // state says the configuration is invalid, keeps the admitted availability, and the wide event names the kind.
  test('publishes the misconfigured reason after a run that cannot use the ai-usage config', async () => {
    const capture = withCaptureSink();
    const root = mkdtempSync(path.join(tmpdir(), 'source-control-config-invalid-'));
    try {
      const home = path.join(root, 'home');
      const storage = createLocalHistoryStorage(home);
      const configPath = aiUsageConfigPath(storage);
      mkdirSync(path.dirname(configPath), { recursive: true });
      writeFileSync(configPath, '{"projectAliases":7}', { mode: 0o600 });
      const program = Effect.scoped(
        Effect.gen(function* () {
          const events = yield* Ref.make<string[]>([]);
          const { store } = yield* makePolicyStore();
          const publication = yield* makePublication(events);
          const registry = yield* createScheduledSourceRegistry({
            ...isolatedSourceOptions,
            acliAvailable: () => true,
            configCwd: root,
            machine: { id: 'machine-a', label: 'Machine A' },
          }).pipe(Effect.provideService(LocalHistoryStorage, storage));
          const jira = registry.get('jira.issues');
          if (!jira) {
            return yield* Effect.die(new Error('The Jira source is missing'));
          }
          // Admitted while the config still read: the scheduler's detection said detected.
          const admitted: ScheduledSource = { ...jira, detect: Effect.succeed(detected) };
          const control = yield* createSourceControl({
            policyStore: store,
            publication: publication.port,
            sources: new Map([['jira.issues', admitted]]),
          });
          const failed = yield* waitFor(control, (view) => sourceView(view, 'jira.issues').lastOutcome === 'failed');
          const source = sourceView(failed, 'jira.issues');
          expect(source.reason).toEqual({ code: 'misconfigured', message: 'The source configuration is invalid.' });
          expect(source.availability).toBe('detected');
          expect(source.lastSuccessAt).toBeUndefined();
        }),
      );

      await Effect.runPromise(program.pipe(Effect.provide(capture.layer)));
      const [failedEvent] = boundaryEvents(capture.events(), 'source.run');
      expect(failedEvent).toMatchObject({
        annotations: { failureKind: 'config-invalid', sourceId: 'jira.issues' },
        outcome: 'failure',
      });
      expect(JSON.stringify(failedEvent)).not.toContain(root);
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  });

  test('lets a running source finish while disabling prevents future runs', async () => {
    const program = Effect.scoped(
      Effect.gen(function* () {
        const events = yield* Ref.make<string[]>([]);
        const { policies, store } = yield* makePolicyStore();
        const publication = yield* makePublication(events);
        const started = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        const runs = yield* Ref.make(0);
        const source = fakeSource('claude.sessions', () =>
          Effect.gen(function* () {
            yield* Ref.update(runs, (count) => count + 1);
            yield* Deferred.succeed(started, undefined);
            yield* Deferred.await(release);
            return successResult(true);
          }),
        );
        const control = yield* createSourceControl({
          policyStore: store,
          publication: publication.port,
          sources: new Map([['claude.sessions', source]]),
        });
        yield* Deferred.await(started);
        const joinedRun = yield* forkCommand(control.runSource('claude.sessions'));
        const disable = yield* forkCommand(control.setEnabled('claude.sessions', false));
        const pausing = yield* control.getSnapshot;
        expect(sourceView(pausing, 'claude.sessions').lifecycle).toBe('pausing');

        yield* Deferred.succeed(release, undefined);
        const stopped = yield* waitFor(
          control,
          (view) =>
            sourceView(view, 'claude.sessions').lastOutcome === 'success' &&
            sourceView(view, 'claude.sessions').lifecycle === 'dormant',
        );
        expect(sourceView(stopped, 'claude.sessions').policy).toBe('disabled');
        // The command joined the running job: it resolves with that run and the publication covering it.
        expect(yield* Fiber.join(joinedRun)).toEqual({
          kind: 'completed',
          lastOutcome: 'success',
          publication: { changed: true, revision: 'revision-1' },
        });
        expect(yield* Fiber.join(disable)).toBeNull();
        yield* TestClock.adjust(Duration.minutes(5));
        expect(yield* Ref.get(runs)).toBe(1);
        expect((yield* Ref.get(policies))['claude.sessions']).toEqual({ enabled: false });
      }),
    );

    await Effect.runPromise(program.pipe(Effect.provide(testEnvLayer)));
  });

  test('shows pausing immediately while a gated source drains before the policy write', async () => {
    const program = Effect.scoped(
      Effect.gen(function* () {
        const events = yield* Ref.make<string[]>([]);
        const started = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        const runs = yield* Ref.make(0);
        const policyWrites = yield* Ref.make(0);
        const policies = yield* Ref.make<SourcePolicyOverrides>({});
        const writerGate = createUsageEngineWriterGate();
        const source = fakeSource('claude.sessions', () =>
          Effect.gen(function* () {
            yield* Ref.update(runs, (count) => count + 1);
            yield* Ref.update(events, (current) => [...current, 'source-start']);
            yield* Deferred.succeed(started, undefined);
            yield* Deferred.await(release);
            yield* Ref.update(events, (current) => [...current, 'source-exit']);
            return successResult(true);
          }),
        );
        const publication = yield* makePublication(events);
        const control = yield* createSourceControl({
          policyStore: {
            load: Ref.get(policies),
            setEnabled: (sourceId, enabled) =>
              Ref.update(policyWrites, (count) => count + 1).pipe(
                Effect.andThen(Ref.update(events, (current) => [...current, 'policy-write'])),
                Effect.andThen(
                  Ref.update(policies, (current) => updateSourcePolicyOverrides(current, sourceId, enabled) ?? {}),
                ),
              ),
          },
          publication: publication.port,
          sources: new Map([['claude.sessions', source]]),
          writerGate,
        });
        yield* Deferred.await(started);

        const disableFiber = yield* Effect.forkChild(control.setEnabled('claude.sessions', false));
        const pausing = yield* waitFor(control, (view) => sourceView(view, 'claude.sessions').lifecycle === 'pausing');

        expect(sourceView(pausing, 'claude.sessions').policy).toBe('disabled');
        expect(yield* Ref.get(policyWrites)).toBe(0);
        yield* Deferred.succeed(release, undefined);
        yield* Fiber.join(disableFiber);
        const stopped = yield* waitFor(
          control,
          (view) =>
            sourceView(view, 'claude.sessions').lastOutcome === 'success' &&
            sourceView(view, 'claude.sessions').lifecycle === 'dormant' &&
            view.publication.revision !== undefined &&
            !view.publication.running,
        );

        expect(sourceView(stopped, 'claude.sessions').policy).toBe('disabled');
        expect(yield* Ref.get(events)).toEqual(['source-start', 'source-exit', 'policy-write', 'publish:1']);
        yield* TestClock.adjust(Duration.minutes(5));
        expect(yield* Ref.get(runs)).toBe(1);
      }),
    );

    await Effect.runPromise(program.pipe(Effect.provide(testEnvLayer)));
  });

  test('rolls back optimistic source policy when persistence fails', async () => {
    const program = Effect.scoped(
      Effect.gen(function* () {
        const events = yield* Ref.make<string[]>([]);
        const publication = yield* makePublication(events);
        const runs = yield* Ref.make(0);
        const control = yield* createSourceControl({
          policyStore: {
            load: Effect.succeed({}),
            setEnabled: () => Effect.fail(new Error('private policy failure')),
          },
          publication: publication.port,
          sources: new Map([
            [
              'claude.sessions',
              fakeSource('claude.sessions', () =>
                Ref.updateAndGet(runs, (count) => count + 1).pipe(Effect.as(successResult(false))),
              ),
            ],
          ]),
        });
        const initiallyScheduled = yield* waitFor(
          control,
          (view) =>
            sourceView(view, 'claude.sessions').lastOutcome === 'success' && view.publication.revision === 'revision-1',
        );
        const originalDueAt = sourceView(initiallyScheduled, 'claude.sessions').nextDueAt;
        yield* TestClock.adjust(Duration.seconds(30));

        const error = yield* control.setEnabled('claude.sessions', false).pipe(Effect.flip);
        expect(error.reason).toBe('policy-write-failed');
        const rolledBack = yield* control.getSnapshot;
        expect(sourceView(rolledBack, 'claude.sessions')).toMatchObject({
          lifecycle: 'scheduled',
          nextDueAt: originalDueAt,
          policy: 'enabled',
        });
        expect(yield* Ref.get(publication.calls)).toBe(1);

        yield* TestClock.adjust(Duration.seconds(29));
        expect(yield* Ref.get(runs)).toBe(1);
        yield* TestClock.adjust(Duration.seconds(1));
        yield* waitFor(control, () => Effect.runSync(Ref.get(runs)) === 2);
        expect(yield* Ref.get(publication.calls)).toBe(1);
      }),
    );

    await Effect.runPromise(program.pipe(Effect.provide(testEnvLayer)));
  });

  test('consumes stale queued policy jobs and requeues the current revision', async () => {
    const capture = withCaptureSink();
    const program = Effect.scoped(
      Effect.gen(function* () {
        const events = yield* Ref.make<string[]>([]);
        const { store } = yield* makePolicyStore();
        const publication = yield* makePublication(events);
        const releaseClaude = yield* Deferred.make<void>();
        const claudeStarted = yield* Deferred.make<void>();
        const codexRuns = yield* Ref.make(0);
        const sources = new Map<CollectionSourceId, ScheduledSource>([
          [
            'claude.sessions',
            fakeSource('claude.sessions', () =>
              Effect.gen(function* () {
                yield* Deferred.succeed(claudeStarted, undefined);
                yield* Deferred.await(releaseClaude);
                return successResult();
              }),
            ),
          ],
          [
            'codex.sessions',
            fakeSource('codex.sessions', () =>
              Ref.updateAndGet(codexRuns, (count) => count + 1).pipe(Effect.as(successResult())),
            ),
          ],
        ]);
        const control = yield* createSourceControl({
          policyStore: store,
          publication: publication.port,
          sources,
        });
        yield* Deferred.await(claudeStarted);
        const disable = yield* forkCommand(control.setEnabled('codex.sessions', false));
        const enable = yield* forkCommand(control.setEnabled('codex.sessions', true));
        yield* Deferred.succeed(releaseClaude, undefined);
        yield* waitFor(control, (view) => sourceView(view, 'codex.sessions').lastOutcome === 'success');
        expect(yield* Ref.get(codexRuns)).toBe(1);
        expect(yield* Fiber.join(disable)).toBeNull();
        // Enabling joined the stale queued job; its waiter moved to the requeued job that ran.
        expect(yield* Fiber.join(enable)).toEqual({ kind: 'completed', lastOutcome: 'success', publication: null });
      }),
    );

    await Effect.runPromise(program.pipe(Effect.provide(capture.layer)));

    // The stale queued codex job that startSourceJobTransition skipped never gets a boundary event;
    // only the two jobs that actually ran (claude, then the requeued codex) do.
    const runEvents = boundaryEvents(capture.events(), 'source.run');
    expect(runEvents.map((event) => event.annotations.sourceId)).toEqual(['claude.sessions', 'codex.sessions']);
    expect(runEvents.every((event) => event.outcome === 'success')).toBe(true);
  });

  test('keeps an unavailable source dormant until explicit redetection', async () => {
    const program = Effect.scoped(
      Effect.gen(function* () {
        const events = yield* Ref.make<string[]>([]);
        const { store } = yield* makePolicyStore();
        const publication = yield* makePublication(events);
        const availability = yield* Ref.make<SourceDetectionResult>(detected);
        const runs = yield* Ref.make(0);
        const source = fakeSource(
          'claude.sessions',
          () =>
            Ref.updateAndGet(runs, (count) => count + 1).pipe(
              Effect.map((run) =>
                run === 1
                  ? {
                      ...successResult(),
                      unavailable: { code: 'run-unavailable' as const },
                    }
                  : successResult(),
              ),
            ),
          Ref.get(availability),
        );
        const control = yield* createSourceControl({
          policyStore: store,
          publication: publication.port,
          sources: new Map([['claude.sessions', source]]),
        });
        const dormant = yield* waitFor(
          control,
          (view) => sourceView(view, 'claude.sessions').availability === 'not-detected',
        );
        expect(sourceView(dormant, 'claude.sessions').lifecycle).toBe('dormant');
        yield* TestClock.adjust(Duration.minutes(5));
        expect(yield* Ref.get(runs)).toBe(1);

        yield* Ref.set(availability, detected);
        yield* control.detectAll;
        yield* waitFor(control, (view) => sourceView(view, 'claude.sessions').lastOutcome === 'success');
        expect(yield* Ref.get(runs)).toBe(2);
      }),
    );

    await Effect.runPromise(program.pipe(Effect.provide(testEnvLayer)));
  });

  test('orders producer, RTK, and coalesced publication with one worker', async () => {
    const program = Effect.scoped(
      Effect.gen(function* () {
        const events = yield* Ref.make<string[]>([]);
        const { store } = yield* makePolicyStore();
        const publication = yield* makePublication(events);
        const sources = new Map<CollectionSourceId, ScheduledSource>([
          [
            'claude.sessions',
            fakeSource('claude.sessions', () =>
              Ref.update(events, (current) => [...current, 'run:claude']).pipe(Effect.as(successResult(true))),
            ),
          ],
          [
            'rtk.savings',
            fakeSource('rtk.savings', () =>
              Ref.update(events, (current) => [...current, 'run:rtk']).pipe(Effect.as(successResult(true))),
            ),
          ],
        ]);
        const control = yield* createSourceControl({
          policyStore: store,
          publication: publication.port,
          sources,
        });
        yield* waitFor(control, (view) => view.publication.revision === 'revision-1');
        expect(yield* Ref.get(events)).toEqual(['run:claude', 'run:rtk', 'publish:1']);
        expect(yield* Ref.get(publication.calls)).toBe(1);
      }),
    );

    await Effect.runPromise(program.pipe(Effect.provide(testEnvLayer)));
  });

  test('correlates a changed source generation with the publication interval', async () => {
    const capture = withCaptureSink();
    const program = Effect.scoped(
      Effect.gen(function* () {
        const events = yield* Ref.make<string[]>([]);
        const { store } = yield* makePolicyStore();
        const publication = yield* makePublication(events);
        const control = yield* createSourceControl({
          policyStore: store,
          publication: publication.port,
          sources: new Map([
            ['cursor.sessions', fakeSource('cursor.sessions', () => Effect.succeed(successResult(true)))],
          ]),
        });
        yield* waitFor(control, (view) => view.publication.revision === 'revision-1');
      }),
    );

    await Effect.runPromise(program.pipe(Effect.provide(capture.layer)));

    const sourceEvent = boundaryEvents(capture.events(), 'source.run')[0];
    const publicationEvent = boundaryEvents(capture.events(), 'publication')[0];
    expect(sourceEvent?.annotations).toMatchObject({
      publicationDataGeneration: 1,
      sourceId: 'cursor.sessions',
      trigger: 'detection',
    });
    expect(publicationEvent?.annotations).toMatchObject({
      dataTarget: 1,
      previousPublishedGeneration: 0,
      requestTarget: 2,
    });
  });

  test('settles staggered source cadence into one publication covering both completions', async () => {
    const capture = withCaptureSink();
    const program = Effect.scoped(
      Effect.gen(function* () {
        const events = yield* Ref.make<string[]>([]);
        const { store } = yield* makePolicyStore();
        const publication = yield* makePublication(events);
        const claudeRuns = yield* Ref.make(0);
        const codexRuns = yield* Ref.make(0);
        const writerGate = createUsageEngineWriterGate();
        const settleYielded = yield* Deferred.make<void>();
        const releaseSettleYield = yield* Deferred.make<void>();
        const control = yield* createSourceControl({
          initialPublicationOrder: 'externally-published',
          policyStore: store,
          publication: publication.port,
          sources: new Map([
            [
              'claude.sessions',
              fakeSource('claude.sessions', () =>
                Effect.gen(function* () {
                  const run = yield* Ref.updateAndGet(claudeRuns, (count) => count + 1);
                  yield* Ref.update(events, (current) => [...current, `claude:${run}`]);
                  return { ...successResult(), servedProjectionChanged: run > 1 };
                }),
              ),
            ],
            [
              'codex.sessions',
              fakeSource('codex.sessions', () =>
                Effect.gen(function* () {
                  const run = yield* Ref.updateAndGet(codexRuns, (count) => count + 1);
                  if (run === 1) {
                    yield* Effect.sleep(Duration.seconds(1));
                  }
                  yield* Ref.update(events, (current) => [...current, `codex:${run}`]);
                  return { ...successResult(), servedProjectionChanged: run > 1 };
                }),
              ),
            ],
          ]),
          writerGate,
        });
        yield* waitForSleeps(capture.pendingSleeps, 1000, 1);
        yield* TestClock.adjust(Duration.seconds(1));
        yield* waitFor(control, (view) => sourceView(view, 'codex.sessions').nextDueAt !== undefined);
        yield* TestClock.adjust(Duration.seconds(59));
        yield* waitForSleeps(capture.pendingSleeps, 61_000, 2);

        const waiting = yield* control.getSnapshot;
        expect(waiting.publication).toMatchObject({
          dirtyGeneration: 1,
          pendingDemand: true,
          queued: true,
          requestedGeneration: 1,
          running: false,
        });
        expect(yield* Ref.get(publication.calls)).toBe(0);
        expect(boundaryEvents(capture.events(), 'publication')).toHaveLength(0);

        // TestClock resumes equal-deadline sleeps individually. Hold the writer
        // between takes until it has also resumed the source's cadence timer.
        yield* Effect.forkScoped(
          writerGate.withEffect(
            Deferred.succeed(settleYielded, undefined).pipe(Effect.andThen(Deferred.await(releaseSettleYield))),
          ),
        );
        yield* TestClock.adjust(Duration.seconds(1));
        yield* Deferred.await(settleYielded);
        yield* waitFor(control, (view) => sourceView(view, 'codex.sessions').lifecycle === 'queued');
        yield* Deferred.succeed(releaseSettleYield, undefined);
        const settled = yield* waitFor(
          control,
          (view) => view.publication.revision === 'revision-1' && !view.publication.pendingDemand,
        );
        expect(settled.publication).toMatchObject({
          acknowledgedRequestGeneration: 2,
          dirtyGeneration: 2,
          publishedGeneration: 2,
          requestedGeneration: 2,
        });
        expect(settled.queueDepth).toBe(0);
        expect(yield* Ref.get(events)).toEqual(['claude:1', 'codex:1', 'claude:2', 'codex:2', 'publish:1']);
      }),
    );

    await Effect.runPromise(program.pipe(Effect.provide(capture.layer)));

    const publications = boundaryEvents(capture.events(), 'publication');
    expect(publications).toHaveLength(1);
    expect(publications[0]?.annotations).toMatchObject({ dataTarget: 2, queueDelayMs: 1000, requestTarget: 2 });
    const periodicRuns = boundaryEvents(capture.events(), 'source.run').filter(
      (event) => event.annotations.trigger === 'cadence',
    );
    expect(periodicRuns.map((event) => event.annotations.publicationDataGeneration)).toEqual([1, 2]);
    const orderedBoundaries = capture
      .events()
      .filter((event) => event.boundary === 'publication' || event.annotations.trigger === 'cadence');
    expect(orderedBoundaries.map((event) => event.boundary)).toEqual(['source.run', 'source.run', 'publication']);
  });

  test('does not defer an explicit publication request behind a queued source', async () => {
    const capture = withCaptureSink();
    const program = Effect.scoped(
      Effect.gen(function* () {
        const events = yield* Ref.make<string[]>([]);
        const { store } = yield* makePolicyStore();
        const publication = yield* makePublication(events);
        const releaseClaude = yield* Deferred.make<void>();
        const releaseCodex = yield* Deferred.make<void>();
        const control = yield* createSourceControl({
          initialDetection: 'deferred',
          initialPublicationOrder: 'externally-published',
          policyStore: store,
          publication: publication.port,
          sources: new Map([
            [
              'claude.sessions',
              fakeSource('claude.sessions', () =>
                Ref.update(events, (current) => [...current, 'claude']).pipe(
                  Effect.andThen(Deferred.await(releaseClaude)),
                  Effect.as(successResult()),
                ),
              ),
            ],
            [
              'codex.sessions',
              fakeSource('codex.sessions', () =>
                Ref.update(events, (current) => [...current, 'codex']).pipe(
                  Effect.andThen(Deferred.await(releaseCodex)),
                  Effect.as(successResult()),
                ),
              ),
            ],
          ]),
        });
        const claude = yield* forkCommand(control.detectSource('claude.sessions'));
        yield* waitFor(control, (view) => sourceView(view, 'claude.sessions').lifecycle === 'running');
        const request = yield* forkCommand(control.publish);
        expect((yield* control.getSnapshot).publication.requestedGeneration).toBe(1);
        const codex = yield* forkCommand(control.detectSource('codex.sessions'));
        expect(sourceView(yield* control.getSnapshot, 'codex.sessions').lifecycle).toBe('queued');
        yield* Deferred.succeed(releaseClaude, undefined);
        yield* waitFor(
          control,
          (view) =>
            view.publication.revision === 'revision-1' && sourceView(view, 'codex.sessions').lifecycle === 'running',
        );

        expect(yield* Ref.get(events)).toEqual(['claude', 'publish:1', 'codex']);
        expect(yield* Fiber.join(claude)).toEqual({ kind: 'completed', lastOutcome: 'success', publication: null });
        expect(yield* Fiber.join(request)).toEqual({ changed: true, revision: 'revision-1' });
        yield* Deferred.succeed(releaseCodex, undefined);
        yield* waitFor(control, (view) => sourceView(view, 'codex.sessions').lastOutcome === 'success');
        expect(yield* Fiber.join(codex)).toEqual({ kind: 'completed', lastOutcome: 'success', publication: null });
      }),
    );

    await Effect.runPromise(program.pipe(Effect.provide(capture.layer)));
    const publications = boundaryEvents(capture.events(), 'publication');
    expect(publications).toHaveLength(1);
    expect(publications[0]?.annotations).toMatchObject({ dataTarget: 0, queueDelayMs: 0, requestTarget: 1 });
  });

  test('serves an explicit request that joined a queued source-wake publication before the next source', async () => {
    const capture = withCaptureSink();
    const program = Effect.scoped(
      Effect.gen(function* () {
        const events = yield* Ref.make<string[]>([]);
        const { store } = yield* makePolicyStore();
        const publication = yield* makePublication(events);
        const releaseCodex = yield* Deferred.make<void>();
        const releaseClaude = yield* Deferred.make<void>();
        const control = yield* createSourceControl({
          initialDetection: 'deferred',
          initialPublicationOrder: 'externally-published',
          policyStore: store,
          publication: publication.port,
          sources: new Map([
            [
              'codex.sessions',
              fakeSource('codex.sessions', () =>
                Ref.update(events, (current) => [...current, 'codex']).pipe(
                  Effect.andThen(Deferred.await(releaseCodex)),
                  Effect.as({ ...successResult(), servedProjectionChanged: true }),
                ),
              ),
            ],
            [
              'claude.sessions',
              fakeSource('claude.sessions', () =>
                Ref.update(events, (current) => [...current, 'claude']).pipe(
                  Effect.andThen(Deferred.await(releaseClaude)),
                  Effect.as(successResult()),
                ),
              ),
            ],
            [
              'opencode.sessions',
              fakeSource('opencode.sessions', () =>
                Ref.update(events, (current) => [...current, 'opencode']).pipe(Effect.as(successResult())),
              ),
            ],
          ]),
        });
        // Codex runs first; Claude queues behind it. When Codex finishes with a
        // served change, the source-wake publication lands behind Claude.
        const codex = yield* forkCommand(control.detectSource('codex.sessions'));
        yield* waitFor(control, (view) => sourceView(view, 'codex.sessions').lifecycle === 'running');
        const claude = yield* forkCommand(control.detectSource('claude.sessions'));
        expect(sourceView(yield* control.getSnapshot, 'claude.sessions').lifecycle).toBe('queued');
        yield* Deferred.succeed(releaseCodex, undefined);
        yield* waitFor(
          control,
          (view) => sourceView(view, 'claude.sessions').lifecycle === 'running' && view.publication.queued,
        );
        // An explicit request joins the queued source-wake job, and a third
        // source queues behind that job.
        const request = yield* forkCommand(control.publish);
        expect((yield* control.getSnapshot).publication.requestedGeneration).toBe(2);
        const opencode = yield* forkCommand(control.detectSource('opencode.sessions'));
        expect(sourceView(yield* control.getSnapshot, 'opencode.sessions').lifecycle).toBe('queued');
        yield* Deferred.succeed(releaseClaude, undefined);
        yield* waitFor(
          control,
          (view) => view.publication.revision === 'revision-1' && !view.publication.pendingDemand,
        );
        yield* waitFor(control, (view) => sourceView(view, 'opencode.sessions').lastOutcome === 'success');

        // Without the explicit marker the publication would settle behind the
        // queued OpenCode run.
        expect(yield* Ref.get(events)).toEqual(['codex', 'claude', 'publish:1', 'opencode']);
        expect((yield* control.getSnapshot).publication).toMatchObject({
          acknowledgedRequestGeneration: 2,
          requestedGeneration: 2,
        });
        const published = { changed: true, revision: 'revision-1' };
        expect(yield* Fiber.join(codex)).toEqual({ kind: 'completed', lastOutcome: 'success', publication: published });
        expect(yield* Fiber.join(claude)).toEqual({ kind: 'completed', lastOutcome: 'success', publication: null });
        expect(yield* Fiber.join(request)).toEqual(published);
        expect(yield* Fiber.join(opencode)).toEqual({ kind: 'completed', lastOutcome: 'success', publication: null });
      }),
    );

    await Effect.runPromise(program.pipe(Effect.provide(capture.layer)));
    const publications = boundaryEvents(capture.events(), 'publication');
    expect(publications).toHaveLength(1);
    expect(publications[0]?.annotations).toMatchObject({ dataTarget: 1, requestTarget: 2 });
  });

  test('publishes after two deferrals even when another source remains queued', async () => {
    const capture = withCaptureSink();
    const program = Effect.scoped(
      Effect.gen(function* () {
        const events = yield* Ref.make<string[]>([]);
        const { store } = yield* makePolicyStore();
        const publication = yield* makePublication(events);
        const sourceIds = [
          'claude.sessions',
          'codex.sessions',
          'claude.sessions',
          'codex.sessions',
          'claude.sessions',
        ] as const;
        const runs = yield* Effect.forEach(sourceIds, (sourceId) =>
          Effect.gen(function* () {
            return { release: yield* Deferred.make<void>(), sourceId, started: yield* Deferred.make<void>() };
          }),
        );
        const runCount = yield* Ref.make(0);
        const sources = new Map<CollectionSourceId, ScheduledSource>();
        for (const sourceId of ['claude.sessions', 'codex.sessions'] as const) {
          sources.set(
            sourceId,
            fakeSource(sourceId, () =>
              Effect.gen(function* () {
                const runIndex = yield* Ref.updateAndGet(runCount, (count) => count + 1);
                const run = runs[runIndex - 1]!;
                expect(run.sourceId).toBe(sourceId);
                yield* Ref.update(events, (current) => [...current, `run:${runIndex}`]);
                yield* Deferred.succeed(run.started, undefined);
                yield* Deferred.await(run.release);
                return { ...successResult(), servedProjectionChanged: runIndex === 1 };
              }),
            ),
          );
        }
        const control = yield* createSourceControl({
          initialPublicationOrder: 'externally-published',
          policyStore: store,
          publication: publication.port,
          sources,
        });
        yield* Deferred.await(runs[0]!.started);
        yield* Deferred.succeed(runs[0]!.release, undefined);

        // The blocked run puts the next source behind the pending publication.
        // Each release presents another queued source when publication is taken.
        const manualRuns: Fiber.Fiber<unknown, unknown>[] = [];
        for (let runIndex = 1; runIndex <= 3; runIndex++) {
          const run = runs[runIndex]!;
          yield* Deferred.await(run.started);
          expect(yield* Ref.get(publication.calls)).toBe(0);
          const next = runs[runIndex + 1]!.sourceId;
          manualRuns.push(yield* forkCommand(control.runSource(next)));
          const waiting = yield* control.getSnapshot;
          expect(sourceView(waiting, next).lifecycle).toBe('queued');
          expect(waiting.publication.queued).toBe(true);
          expect(waiting.queueDepth).toBe(2);
          yield* Deferred.succeed(run.release, undefined);
        }

        yield* Deferred.await(runs[4]!.started);
        expect(yield* Ref.get(events)).toEqual(['run:1', 'run:2', 'run:3', 'run:4', 'publish:1', 'run:5']);
        expect(yield* Ref.get(publication.calls)).toBe(1);
        expect((yield* control.getSnapshot).publication.pendingDemand).toBe(false);
        yield* Deferred.succeed(runs[4]!.release, undefined);
        yield* waitFor(control, (view) => view.runningCount === 0);
        for (const manualRun of manualRuns) {
          expect(yield* Fiber.join(manualRun)).toEqual({
            kind: 'completed',
            lastOutcome: 'success',
            publication: null,
          });
        }
      }),
    );

    await Effect.runPromise(program.pipe(Effect.provide(capture.layer)));
    const publications = boundaryEvents(capture.events(), 'publication');
    expect(publications).toHaveLength(1);
    expect(publications[0]?.annotations).toMatchObject({ dataTarget: 1, requestTarget: 1 });
  });

  test('preserves pending demand when scope shutdown interrupts a publication settle sleep', async () => {
    const capture = withCaptureSink();
    const program = Effect.gen(function* () {
      const events = yield* Ref.make<string[]>([]);
      const { store } = yield* makePolicyStore();
      const publication = yield* makePublication(events);
      const control = yield* Effect.scoped(
        Effect.gen(function* () {
          const service = yield* createSourceControl({
            initialPublicationOrder: 'externally-published',
            policyStore: store,
            publication: publication.port,
            sources: new Map([
              [
                'claude.sessions',
                fakeSource('claude.sessions', () =>
                  Effect.succeed({ ...successResult(), servedProjectionChanged: true }),
                ),
              ],
              [
                'codex.sessions',
                fakeSource(
                  'codex.sessions',
                  () => Effect.succeed(successResult()),
                  Effect.succeed(detected),
                  Duration.seconds(3),
                ),
              ],
            ]),
          });
          yield* waitForSleeps(capture.pendingSleeps, 3000, 2);
          return service;
        }),
      );

      expect((yield* control.getSnapshot).publication).toMatchObject({
        acknowledgedRequestGeneration: 0,
        dirtyGeneration: 1,
        pendingDemand: true,
        publishedGeneration: 0,
        queued: true,
        requestedGeneration: 1,
        running: false,
      });
      expect(yield* Ref.get(publication.calls)).toBe(0);
    });

    await Effect.runPromise(program.pipe(Effect.provide(capture.layer)));
    expect(boundaryEvents(capture.events(), 'publication')).toHaveLength(0);
  });

  test('frees the writer during a publication settle and ends it when an explicit request joins', async () => {
    const capture = withCaptureSink();
    const program = Effect.scoped(
      Effect.gen(function* () {
        const events = yield* Ref.make<string[]>([]);
        const { store } = yield* makePolicyStore();
        const publication = yield* makePublication(events);
        const writerGate = createUsageEngineWriterGate();
        const control = yield* createSourceControl({
          initialPublicationOrder: 'externally-published',
          policyStore: store,
          publication: publication.port,
          sources: new Map([
            [
              'claude.sessions',
              fakeSource('claude.sessions', () =>
                Ref.update(events, (current) => [...current, 'claude']).pipe(
                  Effect.as({ ...successResult(), servedProjectionChanged: true }),
                ),
              ),
            ],
            [
              'codex.sessions',
              fakeSource(
                'codex.sessions',
                () => Ref.update(events, (current) => [...current, 'codex']).pipe(Effect.as(successResult())),
                Effect.succeed(detected),
                Duration.seconds(3),
              ),
            ],
          ]),
          writerGate,
        });
        // The Codex cadence timer and the publication settle both wait 3 s.
        yield* waitForSleeps(capture.pendingSleeps, 3000, 2);
        expect((yield* control.getSnapshot).publication).toMatchObject({ queued: true, running: false });

        // A writer command is not held behind the settle window.
        yield* writerGate.withEffect(Ref.update(events, (current) => [...current, 'writer-command']));

        const request = yield* forkCommand(control.publish);
        expect((yield* control.getSnapshot).publication.requestedGeneration).toBe(2);
        const published = yield* waitFor(
          control,
          (view) => view.publication.revision === 'revision-1' && !view.publication.pendingDemand,
        );
        expect(published.publication).toMatchObject({ acknowledgedRequestGeneration: 2, requestedGeneration: 2 });
        expect(yield* Ref.get(events)).toEqual(['claude', 'codex', 'writer-command', 'publish:1']);
        expect(yield* Fiber.join(request)).toEqual({ changed: true, revision: 'revision-1' });
      }),
    );

    await Effect.runPromise(program.pipe(Effect.provide(capture.layer)));
    const publications = boundaryEvents(capture.events(), 'publication');
    expect(publications).toHaveLength(1);
    expect(publications[0]?.annotations).toMatchObject({ queueDelayMs: 0 });
  });

  test('records publication demand arriving during a running attempt and coalesces a successor', async () => {
    const capture = withCaptureSink();
    const program = Effect.scoped(
      Effect.gen(function* () {
        const { store } = yield* makePolicyStore();
        const firstStarted = yield* Deferred.make<void>();
        const releaseFirst = yield* Deferred.make<void>();
        const calls = yield* Ref.make(0);
        const control = yield* createSourceControl({
          policyStore: store,
          publication: {
            publish: Effect.gen(function* () {
              const call = yield* Ref.updateAndGet(calls, (value) => value + 1);
              if (call === 1) {
                yield* Deferred.succeed(firstStarted, undefined);
                yield* Deferred.await(releaseFirst);
              }
              return { changed: true, revision: `revision-${call}` };
            }),
          },
          sources: new Map(),
        });
        yield* Deferred.await(firstStarted);
        const first = yield* forkCommand(control.publish);
        expect((yield* control.getSnapshot).publication.requestedGeneration).toBe(2);
        const second = yield* forkCommand(control.publish);
        expect((yield* control.getSnapshot).publication.requestedGeneration).toBe(3);
        yield* Deferred.succeed(releaseFirst, undefined);
        const settled = yield* waitFor(
          control,
          (view) =>
            view.publication.revision === 'revision-2' &&
            view.publication.acknowledgedRequestGeneration === view.publication.requestedGeneration,
        );
        expect(yield* Ref.get(calls)).toBe(2);
        expect(settled.publication.requestedGeneration).toBe(3);
        expect(settled.publication.pendingDemand).toBe(false);
        // Both arrived after the first attempt started: the successor captured them.
        expect(yield* Fiber.join(first)).toEqual({ changed: true, revision: 'revision-2' });
        expect(yield* Fiber.join(second)).toEqual({ changed: true, revision: 'revision-2' });
      }),
    );

    await Effect.runPromise(program.pipe(Effect.provide(capture.layer)));

    const publicationEvents = boundaryEvents(capture.events(), 'publication');
    expect(publicationEvents.map((event) => event.annotations.revision)).toEqual(['revision-1', 'revision-2']);
    expect(publicationEvents.every((event) => event.outcome === 'success')).toBe(true);
  });

  test('retries a failing publication with bounded backoff, then only on new demand', async () => {
    const capture = withCaptureSink();
    const program = Effect.scoped(
      Effect.gen(function* () {
        const { store } = yield* makePolicyStore();
        const port = yield* makeFailingPublication();
        const control = yield* createSourceControl({ policyStore: store, publication: port.port, sources: new Map() });
        yield* waitForCount(port.calls, 1);
        let deadline = 0;
        for (const delayMs of [1000, 2000, 4000, 8000, 16_000, 32_000]) {
          const calls = yield* Ref.get(port.calls);
          deadline += delayMs;
          yield* waitForSleeps(capture.pendingSleeps, deadline, 1);
          yield* TestClock.adjust(Duration.millis(delayMs - 1));
          yield* yieldToHost(20);
          expect(yield* Ref.get(port.calls)).toBe(calls);
          yield* TestClock.adjust(Duration.millis(1));
          yield* waitForCount(port.calls, calls + 1);
        }
        yield* waitFor(control, (view) => view.publication.lastOutcome === 'failed' && !view.publication.running);
        yield* yieldToHost(20);
        expect(capture.pendingSleeps()).toEqual([]);
        yield* TestClock.adjust(Duration.minutes(10));
        yield* yieldToHost(20);
        expect(yield* Ref.get(port.calls)).toBe(7);
        expect((yield* control.getSnapshot).publication.pendingDemand).toBe(true);

        const request = yield* forkCommand(control.publish);
        yield* waitForCount(port.calls, 8);
        yield* waitFor(control, (view) => !(view.publication.running || view.publication.queued));
        yield* yieldToHost(20);
        expect(yield* Ref.get(port.calls)).toBe(8);
        expect(yield* Fiber.join(request).pipe(Effect.flip)).toMatchObject({ reason: 'attempt-failed' });
      }),
    );

    await Effect.runPromise(program.pipe(Effect.provide(capture.layer)));
    const publications = boundaryEvents(capture.events(), 'publication');
    expect(publications).toHaveLength(8);
    expect(publications.every((event) => event.outcome === 'failure')).toBe(true);
  });

  test('retries a publication that failed once after one second and settles on success', async () => {
    const capture = withCaptureSink();
    const program = Effect.scoped(
      Effect.gen(function* () {
        const { store } = yield* makePolicyStore();
        const port = yield* makeFailingPublication({ succeedFrom: 2 });
        const control = yield* createSourceControl({ policyStore: store, publication: port.port, sources: new Map() });
        yield* waitForCount(port.calls, 1);
        yield* waitForSleeps(capture.pendingSleeps, 1000, 1);
        expect(yield* Ref.get(port.calls)).toBe(1);
        yield* TestClock.adjust(Duration.seconds(1));
        const settled = yield* waitFor(control, (view) => view.publication.lastOutcome === 'success');
        expect(settled.publication.pendingDemand).toBe(false);
        expect(settled.publication.revision).toBe('revision-2');
        expect(yield* Ref.get(port.calls)).toBe(2);
      }),
    );

    await Effect.runPromise(program.pipe(Effect.provide(capture.layer)));
  });

  test('preserves pending demand when scope shutdown interrupts a publication retry sleep', async () => {
    const capture = withCaptureSink();
    const program = Effect.gen(function* () {
      const { store } = yield* makePolicyStore();
      const port = yield* makeFailingPublication();
      const control = yield* Effect.scoped(
        Effect.gen(function* () {
          const service = yield* createSourceControl({
            policyStore: store,
            publication: port.port,
            sources: new Map(),
          });
          yield* waitForSleeps(capture.pendingSleeps, 1000, 1);
          return service;
        }),
      );

      expect((yield* control.getSnapshot).publication).toMatchObject({
        lastOutcome: 'failed',
        pendingDemand: true,
        queued: false,
        running: false,
      });
      expect(capture.pendingSleeps()).toEqual([]);
      expect(yield* Ref.get(port.calls)).toBe(1);
    });

    await Effect.runPromise(program.pipe(Effect.provide(capture.layer)));
  });

  test('attempts an explicit request that joined a failing attempt at once, also past the retry budget', async () => {
    const capture = withCaptureSink();
    const program = Effect.scoped(
      Effect.gen(function* () {
        const { store } = yield* makePolicyStore();
        const port = yield* makeFailingPublication({ held: [1, 8] });
        const control = yield* createSourceControl({ policyStore: store, publication: port.port, sources: new Map() });
        yield* port.started(1);
        const joinedFirst = yield* forkCommand(control.publish);
        yield* port.release(1);
        yield* waitForCount(port.calls, 2);

        // Spend the automatic retries: calls 3 to 7 follow 2, 4, 8, 16 and 32 s.
        for (let next = 3; next <= 7; next++) {
          yield* fireNextSleep(capture.pendingSleeps);
          yield* waitForCount(port.calls, next);
        }
        yield* waitFor(control, (view) => !(view.publication.running || view.publication.queued));
        yield* yieldToHost(20);
        expect(capture.pendingSleeps()).toEqual([]);

        const eighth = yield* forkCommand(control.publish);
        yield* port.started(8);
        const joinedEighth = yield* forkCommand(control.publish);
        yield* port.release(8);
        yield* waitForCount(port.calls, 9);
        expect(capture.pendingSleeps()).toEqual([]);
        // Each request fails with the attempt that captured it: calls 2, 8 and 9.
        for (const request of [joinedFirst, eighth, joinedEighth]) {
          expect(yield* Fiber.join(request).pipe(Effect.flip)).toMatchObject({ reason: 'attempt-failed' });
        }
      }),
    );

    await Effect.runPromise(program.pipe(Effect.provide(capture.layer)));
  });

  test('admits nothing from an obsolete retry timer after an explicit attempt succeeded', async () => {
    const capture = withCaptureSink();
    const program = Effect.scoped(
      Effect.gen(function* () {
        const { store } = yield* makePolicyStore();
        const port = yield* makeFailingPublication({ succeedFrom: 2 });
        const control = yield* createSourceControl({ policyStore: store, publication: port.port, sources: new Map() });
        yield* waitForSleeps(capture.pendingSleeps, 1000, 1);
        const request = yield* forkCommand(control.publish);
        yield* waitFor(
          control,
          (view) => view.publication.lastOutcome === 'success' && !view.publication.pendingDemand,
        );
        expect(yield* Fiber.join(request)).toEqual({ changed: true, revision: 'revision-2' });
        yield* TestClock.adjust(Duration.seconds(2));
        yield* yieldToHost(20);
        expect(yield* Ref.get(port.calls)).toBe(2);
      }),
    );

    await Effect.runPromise(program.pipe(Effect.provide(capture.layer)));
  });

  test('admits the armed retry when the wall clock stepped back during its wait', async () => {
    const capture = withCaptureSink();
    const program = Effect.scoped(
      Effect.gen(function* () {
        const { store } = yield* makePolicyStore();
        const port = yield* makeFailingPublication({ succeedFrom: 2 });
        const control = yield* createSourceControl({ policyStore: store, publication: port.port, sources: new Map() });
        yield* waitForSleeps(capture.pendingSleeps, 1000, 1);
        capture.stepWallClock(-500);
        yield* TestClock.adjust(Duration.seconds(1));
        yield* waitForCount(port.calls, 2);
        const settled = yield* waitFor(control, (view) => view.publication.lastOutcome === 'success');
        expect(settled.publication).toMatchObject({ pendingDemand: false, revision: 'revision-2' });
      }),
    );

    await Effect.runPromise(program.pipe(Effect.provide(capture.layer)));
  });

  test('keeps the later retry at its own delay when an earlier attempt follows up last on another worker', async () => {
    const capture = withFirstPublicationEventHeld();
    const program = Effect.scoped(
      Effect.gen(function* () {
        const { store } = yield* makePolicyStore();
        const port = yield* makeFailingPublication({ succeedFrom: 3 });
        // A gate without a permit limit that counts the jobs a worker finished, follow-up included.
        const finishedJobs = yield* Ref.make(0);
        const writerGate: UsageEngineWriterGate = {
          ...createUsageEngineWriterGate(),
          withPermit: (effect) => effect.pipe(Effect.ensuring(Ref.update(finishedJobs, (count) => count + 1))),
        };
        const control = yield* createSourceControl({
          policyStore: store,
          publication: port.port,
          sources: new Map(),
          workerCount: 2,
          writerGate,
        });
        // The first attempt failed (retry due at 1 s); its follow-up waits on its event.
        yield* capture.reached;
        expect(yield* Ref.get(port.calls)).toBe(1);
        // A request runs on the other worker, fails (retry due at 2 s) and arms its timer.
        const request = yield* forkCommand(control.publish);
        expect(yield* Fiber.join(request).pipe(Effect.flip)).toMatchObject({ reason: 'attempt-failed' });
        yield* waitForSleeps(capture.pendingSleeps, 2000, 1);
        yield* waitForCount(finishedJobs, 1);
        expect(yield* Ref.get(finishedJobs)).toBe(1);
        // The first attempt's follow-up then runs: its backoff is no longer the open one, so it
        // arms nothing and the 2 s timer stays.
        yield* capture.release;
        yield* waitForCount(finishedJobs, 2);
        expect(capture.pendingSleeps()).toEqual([2000]);

        yield* TestClock.adjust(Duration.seconds(1));
        yield* yieldToHost(20);
        expect(yield* Ref.get(port.calls)).toBe(2);
        yield* TestClock.adjust(Duration.seconds(1));
        yield* waitForCount(port.calls, 3);
        const settled = yield* waitFor(control, (view) => view.publication.lastOutcome === 'success');
        expect(settled.publication).toMatchObject({ pendingDemand: false, revision: 'revision-3' });
      }),
    );

    await Effect.runPromise(program.pipe(Effect.provide(capture.layer)));
  });

  test('attempts an explicit request that RTK held back during a backoff as soon as RTK completes', async () => {
    const capture = withCaptureSink();
    const program = Effect.scoped(
      Effect.gen(function* () {
        const { store } = yield* makePolicyStore();
        const port = yield* makeFailingPublication({ succeedFrom: 2 });
        const claudeRuns = yield* Ref.make(0);
        const claudeStarted = yield* Deferred.make<void>();
        const releaseClaude = yield* Deferred.make<void>();
        const control = yield* createSourceControl({
          initialDetection: 'deferred',
          initialPublicationOrder: 'externally-published',
          policyStore: store,
          publication: port.port,
          sources: new Map<CollectionSourceId, ScheduledSource>([
            [
              'claude.sessions',
              fakeSource(
                'claude.sessions',
                () =>
                  Effect.gen(function* () {
                    if ((yield* Ref.updateAndGet(claudeRuns, (count) => count + 1)) === 2) {
                      yield* Deferred.succeed(claudeStarted, undefined);
                      yield* Deferred.await(releaseClaude);
                    }
                    return successResult(true);
                  }),
                Effect.succeed(detected),
                Duration.hours(1),
              ),
            ],
            [
              'rtk.savings',
              fakeSource(
                'rtk.savings',
                () => Effect.succeed(successResult()),
                Effect.succeed(detected),
                Duration.hours(1),
              ),
            ],
          ]),
        });
        expect(yield* control.detectSource('rtk.savings')).toMatchObject({ publication: null });
        // Claude's change needs RTK; the publication RTK's run releases fails and arms the 1 s retry.
        const firstRun = yield* forkCommand(control.detectSource('claude.sessions'));
        yield* waitForCount(port.calls, 1);
        const retryDueAt = (yield* Clock.currentTimeMillis) + 1000;
        yield* waitForSleeps(capture.pendingSleeps, retryDueAt, 1);
        expect(yield* Fiber.join(firstRun).pipe(Effect.flip)).toMatchObject({ reason: 'attempt-failed' });

        // The request's own job is queued while Claude runs, so it starts before the RTK run
        // Claude's change queues behind it, and RTK holds it back.
        const secondRun = yield* forkCommand(control.runSource('claude.sessions'));
        yield* Deferred.await(claudeStarted);
        const request = yield* forkCommand(control.publish);
        yield* Deferred.succeed(releaseClaude, undefined);

        // The clock does not move: the attempt starts on RTK's wake, not at the retry.
        yield* waitForCount(port.calls, 2);
        expect(yield* Fiber.join(request)).toEqual({ changed: true, revision: 'revision-2' });
        expect(yield* Clock.currentTimeMillis).toBeLessThan(retryDueAt);
        expect(yield* Fiber.join(secondRun)).toEqual({
          kind: 'completed',
          lastOutcome: 'success',
          publication: { changed: true, revision: 'revision-2' },
        });
        yield* TestClock.adjust(Duration.seconds(2));
        yield* yieldToHost(20);
        expect(yield* Ref.get(port.calls)).toBe(2);
      }),
    );

    await Effect.runPromise(program.pipe(Effect.provide(capture.layer)));
  });

  test('attempts a retry RTK held back on RTK completion after the wall clock stepped back', async () => {
    const capture = withCaptureSink();
    const program = Effect.scoped(
      Effect.gen(function* () {
        const { store } = yield* makePolicyStore();
        const port = yield* makeFailingPublication({ succeedFrom: 2 });
        const claudeRuns = yield* Ref.make(0);
        const claudeStarted = yield* Deferred.make<void>();
        const releaseClaude = yield* Deferred.make<void>();
        const control = yield* createSourceControl({
          initialDetection: 'deferred',
          initialPublicationOrder: 'externally-published',
          policyStore: store,
          publication: port.port,
          sources: new Map<CollectionSourceId, ScheduledSource>([
            [
              'claude.sessions',
              fakeSource(
                'claude.sessions',
                () =>
                  Effect.gen(function* () {
                    if ((yield* Ref.updateAndGet(claudeRuns, (count) => count + 1)) === 2) {
                      yield* Deferred.succeed(claudeStarted, undefined);
                      yield* Deferred.await(releaseClaude);
                    }
                    return successResult(true);
                  }),
                Effect.succeed(detected),
                Duration.hours(1),
              ),
            ],
            [
              'rtk.savings',
              fakeSource(
                'rtk.savings',
                () => Effect.succeed(successResult()),
                Effect.succeed(detected),
                Duration.hours(1),
              ),
            ],
          ]),
        });
        expect(yield* control.detectSource('rtk.savings')).toMatchObject({ publication: null });
        // Claude's change needs RTK; the publication RTK's run releases fails and arms the 1 s retry.
        const firstRun = yield* forkCommand(control.detectSource('claude.sessions'));
        yield* waitForCount(port.calls, 1);
        yield* waitForSleeps(capture.pendingSleeps, (yield* Clock.currentTimeMillis) + 1000, 1);
        expect(yield* Fiber.join(firstRun).pipe(Effect.flip)).toMatchObject({ reason: 'attempt-failed' });
        capture.stepWallClock(-5000);

        // The timer fires while Claude changes again: its retry is queued, then held back for RTK.
        const secondRun = yield* forkCommand(control.runSource('claude.sessions'));
        yield* Deferred.await(claudeStarted);
        yield* TestClock.adjust(Duration.seconds(1));
        yield* waitFor(control, (view) => view.publication.queued);
        yield* Deferred.succeed(releaseClaude, undefined);

        // The wall clock still reads before the retry's deadline: RTK's wake starts the attempt.
        yield* waitForCount(port.calls, 2);
        expect(yield* Fiber.join(secondRun)).toEqual({
          kind: 'completed',
          lastOutcome: 'success',
          publication: { changed: true, revision: 'revision-2' },
        });
      }),
    );

    await Effect.runPromise(program.pipe(Effect.provide(capture.layer)));
  });

  /**
   * An explicit request that RTK holds back while detection then reports RTK missing. One worker:
   * the second Claude run (the first after detection) blocks until `releaseClaude`, so the request's
   * job queues behind it and starts before the RTK job Claude's change queues; the writer gate holds
   * the worker before job `heldJob`, when given, until `releaseWorker`. Every other Claude run changes
   * nothing, so no other wake reaches the publication. `policyStore` replaces the default store.
   */
  const makeRtkHold = (
    options: {
      readonly heldJob?: number;
      readonly policyStore?: SourcePolicyStore;
      readonly succeedFrom?: number;
    } = {},
  ) =>
    Effect.gen(function* () {
      const store = options.policyStore ?? (yield* makePolicyStore()).store;
      const port = yield* makeFailingPublication({ succeedFrom: options.succeedFrom ?? 1 });
      const rtkAvailability = yield* Ref.make<SourceDetectionResult>(detected);
      const claudeRuns = yield* Ref.make(0);
      const claudeStarted = yield* Deferred.make<void>();
      const releaseClaude = yield* Deferred.make<void>();
      const jobs = yield* Ref.make(0);
      const workerHeld = yield* Deferred.make<void>();
      const releaseWorker = yield* Deferred.make<void>();
      const writerGate: UsageEngineWriterGate = {
        ...createUsageEngineWriterGate(),
        withPermit: (effect) =>
          Effect.gen(function* () {
            if ((yield* Ref.updateAndGet(jobs, (count) => count + 1)) === options.heldJob) {
              yield* Deferred.succeed(workerHeld, undefined);
              yield* Deferred.await(releaseWorker);
            }
            return yield* effect;
          }),
      };
      const control = yield* createSourceControl({
        initialDetection: 'deferred',
        initialPublicationOrder: 'externally-published',
        policyStore: store,
        publication: port.port,
        sources: new Map<CollectionSourceId, ScheduledSource>([
          [
            'claude.sessions',
            fakeSource(
              'claude.sessions',
              () =>
                Effect.gen(function* () {
                  if ((yield* Ref.updateAndGet(claudeRuns, (count) => count + 1)) !== 2) {
                    return successResult(false);
                  }
                  yield* Deferred.succeed(claudeStarted, undefined);
                  yield* Deferred.await(releaseClaude);
                  return successResult(true);
                }),
              Effect.succeed(detected),
              Duration.hours(1),
            ),
          ],
          [
            'rtk.savings',
            fakeSource(
              'rtk.savings',
              () => Effect.succeed(successResult()),
              Ref.get(rtkAvailability),
              Duration.hours(1),
            ),
          ],
        ]),
        writerGate,
      });
      // Jobs 1 and 2: RTK and Claude are detected; RTK catches up with nothing, Claude changes nothing.
      yield* control.detectSource('rtk.savings');
      yield* control.detectSource('claude.sessions');
      return {
        claudeStarted: Deferred.await(claudeStarted),
        control,
        port,
        releaseClaude: Deferred.succeed(releaseClaude, undefined),
        releaseWorker: Deferred.succeed(releaseWorker, undefined),
        rtkMissing: Ref.set(rtkAvailability, { availability: 'not-detected', reason: { code: 'input-missing' } }),
        workerHeld: Deferred.await(workerHeld),
      };
    });

  test('attempts an explicit request RTK held back as soon as detectSource reports RTK missing, during a backoff', async () => {
    const capture = withCaptureSink();
    const program = Effect.scoped(
      Effect.gen(function* () {
        // Jobs: 1-2 detection, 3 the failing request, 4 Claude, 5 the request RTK holds back, 6 RTK.
        const hold = yield* makeRtkHold({ heldJob: 6, succeedFrom: 2 });
        const failed = yield* forkCommand(hold.control.publish);
        expect(yield* Fiber.join(failed).pipe(Effect.flip)).toMatchObject({ reason: 'attempt-failed' });
        const retryDueAt = (yield* Clock.currentTimeMillis) + 1000;
        yield* waitForSleeps(capture.pendingSleeps, retryDueAt, 1);

        const claude = yield* forkCommand(hold.control.runSource('claude.sessions'));
        yield* hold.claudeStarted;
        const request = yield* forkCommand(hold.control.publish);
        yield* hold.releaseClaude;
        yield* hold.workerHeld;
        expect((yield* hold.control.getSnapshot).publication).toMatchObject({ queued: false, running: false });

        // Detection reports RTK missing before its queued job starts: that ends the hold.
        yield* hold.rtkMissing;
        const detection = yield* forkCommand(hold.control.detectSource('rtk.savings'));
        expect((yield* hold.control.getSnapshot).publication.queued).toBe(true);
        yield* hold.releaseWorker;

        // The clock does not move: the attempt starts on the detection's wake, not at the retry.
        yield* waitForCount(hold.port.calls, 2);
        expect(yield* Fiber.join(request)).toEqual({ changed: true, revision: 'revision-2' });
        expect(yield* Clock.currentTimeMillis).toBeLessThan(retryDueAt);
        expect(yield* Fiber.join(claude)).toMatchObject({ publication: { revision: 'revision-2' } });
        yield* Fiber.join(detection);
        yield* TestClock.adjust(Duration.seconds(2));
        yield* yieldToHost(20);
        expect(yield* Ref.get(hold.port.calls)).toBe(2);
      }),
    );

    await Effect.runPromise(program.pipe(Effect.provide(capture.layer)));
  });

  test('attempts an explicit request RTK held back even when the detection that drops RTK is interrupted right after it commits', async () => {
    const capture = withCaptureSink();
    const program = Effect.scoped(
      Effect.gen(function* () {
        // Jobs: 1-2 detection, 3 Claude, 4 the request RTK holds back, 5 RTK.
        const hold = yield* makeRtkHold({ heldJob: 5 });
        const claude = yield* forkCommand(hold.control.runSource('claude.sessions'));
        yield* hold.claudeStarted;
        const request = yield* forkCommand(hold.control.publish);
        yield* hold.releaseClaude;
        yield* hold.workerHeld;

        // The detection yields to the scheduler every three operations, so the caller can cancel it
        // between the step that records RTK missing and the publication wake that step owes.
        yield* hold.rtkMissing;
        const detection = yield* forkCommand(
          hold.control.detectSource('rtk.savings').pipe(Effect.provideService(Scheduler.MaxOpsBeforeYield, 3)),
        );
        const rtkMissingRecorded = (snapshot: SourceControlView) =>
          snapshot.sources.some((source) => source.id === 'rtk.savings' && source.availability !== 'detected');
        let view = yield* hold.control.getSnapshot;
        for (let attempt = 0; attempt < 1000 && !rtkMissingRecorded(view); attempt++) {
          yield* Effect.promise(() => hostScheduler.yield());
          view = yield* hold.control.getSnapshot;
        }
        // The cancellation lands after the detection recorded RTK missing, before the wake.
        expect(rtkMissingRecorded(view)).toBe(true);
        expect(view.publication.queued).toBe(false);
        yield* Fiber.interrupt(detection);
        yield* hold.releaseWorker;

        yield* waitForCount(hold.port.calls, 1);
        expect(yield* Fiber.join(request)).toEqual({ changed: true, revision: 'revision-1' });
        expect(yield* Fiber.join(claude)).toMatchObject({ publication: { revision: 'revision-1' } });
      }),
    );

    await Effect.runPromise(program.pipe(Effect.provide(capture.layer)));
  });

  test('attempts an explicit request RTK held back as soon as a failed policy write rolls RTK back to disabled', async () => {
    const capture = withCaptureSink();
    const program = Effect.scoped(
      Effect.gen(function* () {
        const releasePolicyWrite = yield* Deferred.make<void>();
        // RTK starts disabled. Jobs: 1 Claude's detection run, 2 Claude, 3 the request RTK holds back, 4 RTK.
        const hold = yield* makeRtkHold({
          heldJob: 4,
          policyStore: {
            load: Effect.succeed({ 'rtk.savings': { enabled: false } }),
            setEnabled: () =>
              Deferred.await(releasePolicyWrite).pipe(Effect.andThen(Effect.fail(new Error('policy write failed')))),
          },
        });
        const claude = yield* forkCommand(hold.control.runSource('claude.sessions'));
        yield* hold.claudeStarted;
        // Enabling RTK applies at once; its policy write waits.
        const enable = yield* forkCommand(hold.control.setEnabled('rtk.savings', true));
        yield* waitFor(hold.control, (view) => sourceView(view, 'rtk.savings').policy === 'enabled');
        const request = yield* forkCommand(hold.control.publish);
        yield* hold.releaseClaude;
        yield* hold.workerHeld;
        expect((yield* hold.control.getSnapshot).publication).toMatchObject({ queued: false, running: false });

        // The write fails: the rollback disables RTK again, which ends the hold and wakes the publication.
        yield* Deferred.succeed(releasePolicyWrite, undefined);
        expect(yield* Fiber.join(enable).pipe(Effect.flip)).toMatchObject({ reason: 'policy-write-failed' });
        expect((yield* hold.control.getSnapshot).publication.queued).toBe(true);
        yield* hold.releaseWorker;

        yield* waitForCount(hold.port.calls, 1);
        expect(yield* Fiber.join(request)).toEqual({ changed: true, revision: 'revision-1' });
        expect(yield* Fiber.join(claude)).toMatchObject({ publication: { revision: 'revision-1' } });
        expect(yield* Ref.get(hold.port.calls)).toBe(1);
      }),
    );

    await Effect.runPromise(program.pipe(Effect.provide(capture.layer)));
  });

  test('attempts an explicit request RTK held back as soon as detectAll reports RTK missing', async () => {
    const capture = withCaptureSink();
    const program = Effect.scoped(
      Effect.gen(function* () {
        // Jobs: 1-2 detection, 3 Claude, 4 the request RTK holds back, 5 RTK.
        const hold = yield* makeRtkHold({ heldJob: 5 });
        const claude = yield* forkCommand(hold.control.runSource('claude.sessions'));
        yield* hold.claudeStarted;
        const request = yield* forkCommand(hold.control.publish);
        yield* hold.releaseClaude;
        yield* hold.workerHeld;
        expect((yield* hold.control.getSnapshot).publication).toMatchObject({ queued: false, running: false });

        // detectAll queues an unchanged Claude run and reports RTK missing: the hold ends.
        yield* hold.rtkMissing;
        const detection = yield* forkCommand(hold.control.detectAll);
        yield* hold.releaseWorker;

        yield* waitForCount(hold.port.calls, 1);
        expect(yield* Fiber.join(request)).toEqual({ changed: true, revision: 'revision-1' });
        expect(yield* Fiber.join(claude)).toMatchObject({ publication: { revision: 'revision-1' } });
        yield* Fiber.join(detection);
        expect(yield* Ref.get(hold.port.calls)).toBe(1);
      }),
    );

    await Effect.runPromise(program.pipe(Effect.provide(capture.layer)));
  });

  test('attempts an explicit request RTK held back when the RTK job is skipped because autonomous collection stopped', async () => {
    const capture = withCaptureSink();
    const program = Effect.scoped(
      Effect.gen(function* () {
        // Jobs: 1-2 detection, 3 Claude, 4 the request RTK holds back, 5 RTK's detection run, skipped.
        const hold = yield* makeRtkHold();
        const claude = yield* forkCommand(hold.control.runSource('claude.sessions'));
        yield* hold.claudeStarted;
        const request = yield* forkCommand(hold.control.publish);
        // A detection run of RTK queues behind the request, so Claude's change finds RTK queued.
        const detection = yield* forkCommand(hold.control.detectSource('rtk.savings'));
        yield* hold.control.stopAutonomousCollection;
        yield* hold.releaseClaude;

        yield* waitForCount(hold.port.calls, 1);
        expect(yield* Fiber.join(request)).toEqual({ changed: true, revision: 'revision-1' });
        expect(yield* Fiber.join(claude)).toMatchObject({ publication: { revision: 'revision-1' } });
        yield* Fiber.join(detection);
        expect(yield* Ref.get(hold.port.calls)).toBe(1);
      }),
    );

    await Effect.runPromise(program.pipe(Effect.provide(capture.layer)));
  });

  test('records a bounded publication failure kind without the port cause', async () => {
    const capture = withCaptureSink();
    const program = Effect.scoped(
      Effect.gen(function* () {
        const { store } = yield* makePolicyStore();
        const control = yield* createSourceControl({
          policyStore: store,
          publication: { publish: Effect.fail(new Error('private publication cause')) },
          sources: new Map(),
        });
        yield* waitFor(control, (view) => view.publication.lastOutcome === 'failed');
      }),
    );

    await Effect.runPromise(program.pipe(Effect.provide(capture.layer)));
    const event = boundaryEvents(capture.events(), 'publication')[0];
    expect(event).toMatchObject({
      annotations: { failureKind: 'publication-failed' },
      error: { tag: 'Error' },
      outcome: 'failure',
    });
    expect(JSON.stringify(event)).not.toContain('private publication cause');
  });

  test('records the publication size and its delta from the previous revision', async () => {
    const capture = withCaptureSink();
    const program = Effect.scoped(
      Effect.gen(function* () {
        const { store } = yield* makePolicyStore();
        const control = yield* createSourceControl({
          policyStore: store,
          publication: {
            publish: Effect.succeed({
              changed: true,
              previousRowCount: 3,
              previousRowsBytes: 900,
              renewed: false,
              revision: 'revision-sized',
              rowCount: 5,
              rowsBytes: 1500,
            }),
          },
          sources: new Map(),
        });
        yield* waitFor(control, (view) => view.publication.lastOutcome === 'success');
      }),
    );

    await Effect.runPromise(program.pipe(Effect.provide(capture.layer)));
    const event = boundaryEvents(capture.events(), 'publication')[0];
    expect(event).toMatchObject({
      annotations: {
        changed: true,
        renewed: false,
        revision: 'revision-sized',
        rowCount: 5,
        rowCountDelta: 2,
        rowsBytes: 1500,
        rowsBytesDelta: 600,
      },
      outcome: 'success',
    });
    // No Desktop row was refused: the event carries no count for it.
    expect(event?.annotations).not.toHaveProperty('claudeDesktopTitlesSkipped');
  });

  test('records the Desktop rows the publication capture refused, without a flag', async () => {
    const capture = withCaptureSink();
    const program = Effect.scoped(
      Effect.gen(function* () {
        const { store } = yield* makePolicyStore();
        const control = yield* createSourceControl({
          policyStore: store,
          publication: {
            publish: Effect.succeed({ changed: true, claudeDesktopTitlesSkipped: 2, revision: 'revision-refused' }),
          },
          sources: new Map(),
        });
        yield* waitFor(control, (view) => view.publication.lastOutcome === 'success');
      }),
    );

    await Effect.runPromise(program.pipe(Effect.provide(capture.layer)));
    expect(boundaryEvents(capture.events(), 'publication')[0]).toMatchObject({
      annotations: { claudeDesktopTitlesSkipped: 2, revision: 'revision-refused' },
      outcome: 'success',
    });
  });

  test('records the projected store cause of a failed publication without the database path', async () => {
    const capture = withCaptureSink();
    const privateDatabase = '/private/db.sqlite';
    const cause = new Error('database is locked: Bearer private-token');
    const program = Effect.scoped(
      Effect.gen(function* () {
        const { store } = yield* makePolicyStore();
        const control = yield* createSourceControl({
          policyStore: store,
          publication: {
            publish: Effect.fail(
              new UsageStoreError({
                cause,
                message: `publishServedReportRevision ${privateDatabase}: ${cause.message}`,
                operation: 'publishServedReportRevision',
                reason: 'busy',
              }),
            ),
          },
          sources: new Map(),
        });
        yield* waitFor(control, (view) => view.publication.lastOutcome === 'failed');
      }),
    );

    await Effect.runPromise(program.pipe(Effect.provide(capture.layer)));
    const event = boundaryEvents(capture.events(), 'publication')[0];
    expect(event).toMatchObject({ annotations: { failureKind: 'publication-failed' }, outcome: 'failure' });
    expect(event?.error).toEqual({ code: 'busy', operation: 'publishServedReportRevision', tag: 'UsageStoreError' });
    const serialized = JSON.stringify(event);
    expect(serialized).not.toContain('/private');
    expect(serialized).not.toContain('Bearer');
    expect(serialized).not.toContain('database is locked');
  });

  test('does not publish again for an unchanged periodic RTK run', async () => {
    const program = Effect.scoped(
      Effect.gen(function* () {
        const events = yield* Ref.make<string[]>([]);
        const { store } = yield* makePolicyStore();
        const publication = yield* makePublication(events);
        const rtkRuns = yield* Ref.make(0);
        const control = yield* createSourceControl({
          policyStore: store,
          publication: publication.port,
          sources: new Map([
            [
              'rtk.savings',
              fakeSource('rtk.savings', () =>
                Ref.updateAndGet(rtkRuns, (value) => value + 1).pipe(Effect.as(successResult(false))),
              ),
            ],
          ]),
        });
        yield* waitFor(control, (view) => view.publication.revision === 'revision-1');
        yield* TestClock.adjust(Duration.minutes(1));
        yield* waitFor(control, () => Effect.runSync(Ref.get(rtkRuns)) === 2);
        expect(yield* Ref.get(publication.calls)).toBe(1);
      }),
    );

    await Effect.runPromise(program.pipe(Effect.provide(testEnvLayer)));
  });

  test('does not lose a producer change while RTK is already running with multiple workers', async () => {
    const capture = withCaptureSink();
    const program = Effect.scoped(
      Effect.gen(function* () {
        const events = yield* Ref.make<string[]>([]);
        const { store } = yield* makePolicyStore();
        const publication = yield* makePublication(events);
        const claudeStarted = yield* Deferred.make<void>();
        const releaseClaude = yield* Deferred.make<void>();
        const rtkStarted = yield* Deferred.make<void>();
        const releaseFirstRtk = yield* Deferred.make<void>();
        const rtkRuns = yield* Ref.make(0);
        const sources = new Map<CollectionSourceId, ScheduledSource>([
          [
            'claude.sessions',
            fakeSource('claude.sessions', () =>
              Effect.gen(function* () {
                yield* Deferred.succeed(claudeStarted, undefined);
                yield* Deferred.await(releaseClaude);
                yield* Ref.update(events, (current) => [...current, 'run:claude']);
                return successResult(true);
              }),
            ),
          ],
          [
            'rtk.savings',
            fakeSource('rtk.savings', () =>
              Effect.gen(function* () {
                const run = yield* Ref.updateAndGet(rtkRuns, (count) => count + 1);
                if (run === 1) {
                  yield* Deferred.succeed(rtkStarted, undefined);
                  yield* Deferred.await(releaseFirstRtk);
                }
                yield* Ref.update(events, (current) => [...current, `run:rtk:${run}`]);
                return successResult(run === 2);
              }),
            ),
          ],
        ]);
        const control = yield* createSourceControl({
          policyStore: store,
          publication: publication.port,
          sources,
          workerCount: 2,
        });
        yield* Deferred.await(claudeStarted);
        yield* Deferred.await(rtkStarted);
        yield* Deferred.succeed(releaseFirstRtk, undefined);
        yield* Deferred.succeed(releaseClaude, undefined);
        const published = yield* waitFor(
          control,
          (view) =>
            sourceView(view, 'claude.sessions').lastOutcome === 'success' &&
            sourceView(view, 'rtk.savings').lastOutcome === 'success' &&
            view.publication.dirty === false &&
            view.publication.revision !== undefined,
        );

        expect(yield* Ref.get(rtkRuns)).toBe(2);
        expect(sourceView(published, 'claude.sessions').lastOutcome).toBe('success');
        const finalEvents = yield* Ref.get(events);
        expect(finalEvents.indexOf('run:rtk:2')).toBeLessThan(
          finalEvents.findLastIndex((event) => event.startsWith('publish:')),
        );
      }),
    );

    await Effect.runPromise(program.pipe(Effect.provide(capture.layer)));

    // Concurrent workers must produce isolated wide events: distinct ids and a hop tree
    // scoped to its own job, never leaking another worker's hop into it.
    const runEvents = boundaryEvents(capture.events(), 'source.run');
    const enrichmentEvents = boundaryEvents(capture.events(), 'enrichment');
    expect(runEvents).toHaveLength(3);
    expect(enrichmentEvents).toHaveLength(2);
    expect(enrichmentEvents.every((event) => event.annotations.sourceId === 'rtk.savings')).toBe(true);
    expect(new Set(runEvents.map((event) => event.eventId)).size).toBe(3);
    for (const event of runEvents) {
      if (event.annotations.sourceId === 'rtk.savings') {
        expect(event.services).toHaveLength(0);
      } else {
        expect(event.services).toHaveLength(1);
        expect(event.services[0]?.name).toBe('source.execute');
      }
    }
    for (const event of enrichmentEvents) {
      expect(event.services).toHaveLength(1);
      expect(event.services[0]?.name).toBe('source.execute');
    }
  });

  test('fails startup with a typed policy-load error instead of dying, for a failure or a defect', async () => {
    const startWithPolicyLoad = (load: SourcePolicyStore['load']) =>
      Effect.runPromise(
        Effect.scoped(
          createSourceControl({
            policyStore: { load, setEnabled: () => Effect.void },
            publication: { publish: Effect.succeed({ changed: false }) },
            sources: new Map(),
          }).pipe(
            Effect.as('started' as const),
            Effect.catchCause((cause) => Effect.succeed(cause)),
          ),
        ).pipe(Effect.provide(testEnvLayer)),
      );

    const failed = await startWithPolicyLoad(Effect.fail(new Error('/home/operator/.config/ai-usage/config.json')));
    expect(failed).not.toBe('started');
    const failedError = Cause.squash(failed as Cause.Cause<unknown>);
    expect(failedError).toBeInstanceOf(SourceControlStartupError);
    expect(failedError).toMatchObject({ _tag: 'SourceControlStartupError', reason: 'policy-unreadable' });
    expect(Option.isSome(Cause.findErrorOption(failed as Cause.Cause<unknown>))).toBe(true);

    const defect = await startWithPolicyLoad(Effect.die(new SyntaxError('Unexpected token')));
    const defectError = Cause.squash(defect as Cause.Cause<unknown>);
    expect(defectError).toMatchObject({ _tag: 'SourceControlStartupError', reason: 'policy-unreadable' });
    expect((defectError as SourceControlStartupError).cause).toBeInstanceOf(SyntaxError);
    expect(Option.isSome(Cause.findErrorOption(defect as Cause.Cause<unknown>))).toBe(true);

    const interrupted = await startWithPolicyLoad(Effect.interrupt);
    expect(Cause.hasInterruptsOnly(interrupted as Cause.Cause<unknown>)).toBe(true);
  });

  test('interrupts running sources when its scope closes', async () => {
    const capture = withCaptureSink();
    const program = Effect.gen(function* () {
      const events = yield* Ref.make<string[]>([]);
      const interrupted = yield* Ref.make(false);
      const started = yield* Deferred.make<void>();
      const { store } = yield* makePolicyStore();
      const publication = yield* makePublication(events);
      yield* Effect.scoped(
        Effect.gen(function* () {
          yield* createSourceControl({
            policyStore: store,
            publication: publication.port,
            sources: new Map([
              [
                'claude.sessions',
                fakeSource('claude.sessions', () =>
                  Deferred.succeed(started, undefined).pipe(
                    Effect.andThen(Effect.never),
                    Effect.onInterrupt(() => Ref.set(interrupted, true)),
                  ),
                ),
              ],
            ]),
          });
          yield* Deferred.await(started);
        }),
      );
      expect(yield* Ref.get(interrupted)).toBe(true);
    });

    await Effect.runPromise(program.pipe(Effect.provide(capture.layer)));

    // Active shutdown interrupts the boundary's own finalizer, which still emits the event.
    const runEvents = boundaryEvents(capture.events(), 'source.run');
    expect(runEvents).toHaveLength(1);
    expect(runEvents[0]).toMatchObject({ outcome: 'interrupted' });
  });

  test('times out a stuck source, aborts its provider signal, and prevents its write', async () => {
    const capture = withCaptureSink();
    const program = Effect.scoped(
      Effect.gen(function* () {
        const events = yield* Ref.make<string[]>([]);
        const started = yield* Deferred.make<void>();
        const aborted = yield* Ref.make(false);
        const wrote = yield* Ref.make(false);
        const { store } = yield* makePolicyStore();
        const publication = yield* makePublication(events);
        const control = yield* createSourceControl({
          policyStore: store,
          publication: publication.port,
          sourceTimeout: Duration.seconds(30),
          sources: new Map([
            [
              'claude.sessions',
              fakeSource('claude.sessions', (context) =>
                Effect.callback((resume) => {
                  Effect.runSync(Deferred.succeed(started, undefined));
                  const onAbort = (): void => {
                    Effect.runSync(Ref.set(aborted, true));
                    if (!context.signal?.aborted) {
                      Effect.runSync(Ref.set(wrote, true));
                    }
                    resume(Effect.succeed(successResult(true)));
                  };
                  context.signal?.addEventListener('abort', onAbort, { once: true });
                }),
              ),
            ],
          ]),
        });
        yield* Deferred.await(started);
        yield* TestClock.adjust(Duration.seconds(30));
        const snapshot = yield* waitFor(
          control,
          (view) => sourceView(view, 'claude.sessions').lastOutcome === 'timed-out',
        );
        expect(sourceView(snapshot, 'claude.sessions').reason).toEqual({
          code: 'timed-out',
          message: 'The source run timed out; previously stored data was preserved.',
        });
        expect(yield* Ref.get(aborted)).toBe(true);
        expect(yield* Ref.get(wrote)).toBe(false);
      }),
    );

    await Effect.runPromise(program.pipe(Effect.provide(capture.layer)));

    const runEvents = boundaryEvents(capture.events(), 'source.run');
    expect(runEvents).toHaveLength(1);
    expect(runEvents[0]).toMatchObject({
      annotations: {
        domainOutcome: 'timed-out',
        failureKind: 'source-timeout',
        sourceId: 'claude.sessions',
        trigger: 'detection',
      },
      outcome: 'timed-out',
      services: [{ name: 'source.execute', outcome: 'interrupted' }],
    });
  });
});

describe('terminal source-control commands', () => {
  test('resolves a publish issued after a failed attempt with the next successful revision', async () => {
    const capture = withCaptureSink();
    const program = Effect.scoped(
      Effect.gen(function* () {
        const { store } = yield* makePolicyStore();
        const port = yield* makeFailingPublication({ succeedFrom: 2 });
        const control = yield* createSourceControl({ policyStore: store, publication: port.port, sources: new Map() });
        // The startup attempt failed and its retry waits: the snapshot still says `failed`.
        yield* waitForSleeps(capture.pendingSleeps, 1000, 1);
        expect((yield* control.getSnapshot).publication).toMatchObject({ lastOutcome: 'failed', pendingDemand: true });

        expect(yield* control.publish).toEqual({ changed: true, revision: 'revision-2' });
        expect(yield* Ref.get(port.calls)).toBe(2);
      }),
    );

    await Effect.runPromise(program.pipe(Effect.provide(capture.layer)));
  });

  test('resolves publishes captured by one attempt with its revision and a later one with the successor', async () => {
    const program = Effect.scoped(
      Effect.gen(function* () {
        const { store } = yield* makePolicyStore();
        const port = yield* makeFailingPublication({ held: [1], succeedFrom: 1 });
        const control = yield* createSourceControl({
          initialPublicationOrder: 'externally-published',
          policyStore: store,
          publication: port.port,
          sources: new Map(),
        });
        const first = yield* forkCommand(control.publish);
        const second = yield* forkCommand(control.publish);
        yield* port.started(1);
        const afterStart = yield* forkCommand(control.publish);
        yield* port.release(1);

        expect(yield* Fiber.join(first)).toEqual({ changed: true, revision: 'revision-1' });
        expect(yield* Fiber.join(second)).toEqual({ changed: true, revision: 'revision-1' });
        expect(yield* Fiber.join(afterStart)).toEqual({ changed: true, revision: 'revision-2' });
        expect(yield* Ref.get(port.calls)).toBe(2);
      }),
    );

    await Effect.runPromise(program.pipe(Effect.provide(testEnvLayer)));
  });

  test('fails the requests a failed attempt captured and serves one that arrived after it started', async () => {
    const program = Effect.scoped(
      Effect.gen(function* () {
        const { store } = yield* makePolicyStore();
        const port = yield* makeFailingPublication({ held: [1], succeedFrom: 2 });
        const control = yield* createSourceControl({
          initialPublicationOrder: 'externally-published',
          policyStore: store,
          publication: port.port,
          sources: new Map(),
        });
        const captured = yield* forkCommand(control.publish);
        yield* port.started(1);
        const later = yield* forkCommand(control.publish);
        yield* port.release(1);

        const failure = yield* Fiber.join(captured).pipe(Effect.flip);
        expect(failure).toBeInstanceOf(SourcePublicationError);
        expect(failure).toMatchObject({ reason: 'attempt-failed' });
        expect(yield* Fiber.join(later)).toEqual({ changed: true, revision: 'revision-2' });
      }),
    );

    await Effect.runPromise(program.pipe(Effect.provide(testEnvLayer)));
  });

  test('fails a source run whose wake the last failed attempt refused, since no attempt follows it', async () => {
    const capture = withCaptureSink();
    const program = Effect.scoped(
      Effect.gen(function* () {
        const { store } = yield* makePolicyStore();
        const port = yield* makeFailingPublication({ held: [7] });
        const runs = yield* Ref.make(0);
        const control = yield* createSourceControl({
          initialDetection: 'deferred',
          initialPublicationOrder: 'externally-published',
          policyStore: store,
          publication: port.port,
          sources: new Map([
            [
              'claude.sessions',
              // The cadence outlasts the retries, so only the command runs the source again.
              fakeSource(
                'claude.sessions',
                () =>
                  Ref.updateAndGet(runs, (count) => count + 1).pipe(
                    Effect.map((runCount) => successResult(runCount > 1)),
                  ),
                Effect.succeed(detected),
                Duration.hours(1),
              ),
            ],
          ]),
          // A second worker runs the source while the publication attempt holds the first.
          workerCount: 2,
        });
        expect(yield* control.detectSource('claude.sessions')).toMatchObject({ publication: null });
        const request = yield* forkCommand(control.publish);
        yield* waitForCount(port.calls, 1);
        // Calls 2 to 7 are the six automatic retries; the seventh is the last attempt.
        for (let next = 2; next <= 7; next++) {
          yield* fireNextSleep(capture.pendingSleeps);
          yield* waitForCount(port.calls, next);
        }
        yield* port.started(7);
        const run = yield* forkCommand(control.runSource('claude.sessions'));
        // The changed run finished during the attempt; its publication wake was refused.
        yield* waitFor(
          control,
          (view) =>
            view.publication.dirtyGeneration === 1 && sourceView(view, 'claude.sessions').lifecycle === 'scheduled',
        );
        yield* yieldToHost(20);
        yield* port.release(7);
        yield* waitFor(control, (view) => !(view.publication.running || view.publication.queued));
        yield* yieldToHost(20);

        // No retry follows: the only timer left is the source's next cadence.
        expect(capture.pendingSleeps()).toEqual([
          (yield* Clock.currentTimeMillis) + Duration.toMillis(Duration.hours(1)),
        ]);
        expect(yield* Ref.get(port.calls)).toBe(7);
        expect(run.pollUnsafe()).toBeDefined();
        const failure = yield* Fiber.join(run).pipe(Effect.flip);
        expect(failure).toBeInstanceOf(SourcePublicationError);
        expect(failure).toMatchObject({ reason: 'attempt-failed' });
        expect(yield* Fiber.join(request).pipe(Effect.flip)).toMatchObject({ reason: 'attempt-failed' });
      }),
    );

    await Effect.runPromise(program.pipe(Effect.provide(capture.layer)));
  });

  test('joins a running source once and resolves both commands with the same outcome', async () => {
    const program = Effect.scoped(
      Effect.gen(function* () {
        const events = yield* Ref.make<string[]>([]);
        const { store } = yield* makePolicyStore();
        const publication = yield* makePublication(events);
        const started = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        const runs = yield* Ref.make(0);
        const control = yield* createSourceControl({
          initialDetection: 'deferred',
          initialPublicationOrder: 'externally-published',
          policyStore: store,
          publication: publication.port,
          sources: new Map([
            [
              'claude.sessions',
              fakeSource('claude.sessions', () =>
                Ref.update(runs, (count) => count + 1).pipe(
                  Effect.andThen(Deferred.succeed(started, undefined)),
                  Effect.andThen(Deferred.await(release)),
                  Effect.as(successResult()),
                ),
              ),
            ],
          ]),
        });
        const admitting = yield* forkCommand(control.detectSource('claude.sessions'));
        yield* Deferred.await(started);
        const joining = yield* forkCommand(control.runSource('claude.sessions'));
        yield* Deferred.succeed(release, undefined);

        const admitted = yield* Fiber.join(admitting);
        expect(admitted).toEqual({ kind: 'completed', lastOutcome: 'success', publication: null });
        expect(yield* Fiber.join(joining)).toBe(admitted!);
        expect(yield* Ref.get(runs)).toBe(1);
      }),
    );

    await Effect.runPromise(program.pipe(Effect.provide(testEnvLayer)));
  });

  test('resolves a changed source run only after the publication that covers it, RTK first', async () => {
    const program = Effect.scoped(
      Effect.gen(function* () {
        const events = yield* Ref.make<string[]>([]);
        const { store } = yield* makePolicyStore();
        const publication = yield* makePublication(events);
        const control = yield* createSourceControl({
          policyStore: store,
          publication: publication.port,
          sources: new Map<CollectionSourceId, ScheduledSource>([
            [
              'claude.sessions',
              fakeSource('claude.sessions', () =>
                Ref.update(events, (current) => [...current, 'run:claude']).pipe(Effect.as(successResult(true))),
              ),
            ],
            [
              'rtk.savings',
              fakeSource('rtk.savings', () =>
                Ref.update(events, (current) => [...current, 'run:rtk']).pipe(Effect.as(successResult())),
              ),
            ],
          ]),
        });
        yield* waitFor(
          control,
          (view) => view.publication.revision === 'revision-1' && !view.publication.pendingDemand,
        );
        yield* Ref.set(events, []);

        const outcome = yield* control.runSource('claude.sessions');
        const eventsAtResolution = yield* Ref.get(events);

        expect(eventsAtResolution).toEqual(['run:claude', 'run:rtk', 'publish:2']);
        expect(outcome).toEqual({
          kind: 'completed',
          lastOutcome: 'success',
          publication: { changed: true, revision: 'revision-2' },
        });
      }),
    );

    await Effect.runPromise(program.pipe(Effect.provide(testEnvLayer)));
  });

  test('waits for the publication an unchanged RTK run released, and for none when it released nothing', async () => {
    const program = Effect.scoped(
      Effect.gen(function* () {
        const events = yield* Ref.make<string[]>([]);
        const { store } = yield* makePolicyStore();
        const publication = yield* makePublication(events);
        const rtkStarted = yield* Deferred.make<void>();
        const releaseRtk = yield* Deferred.make<void>();
        const rtkRuns = yield* Ref.make(0);
        const control = yield* createSourceControl({
          policyStore: store,
          publication: publication.port,
          sources: new Map<CollectionSourceId, ScheduledSource>([
            ['claude.sessions', fakeSource('claude.sessions', () => Effect.succeed(successResult(true)))],
            [
              'rtk.savings',
              fakeSource('rtk.savings', () =>
                Effect.gen(function* () {
                  if ((yield* Ref.updateAndGet(rtkRuns, (count) => count + 1)) === 1) {
                    yield* Deferred.succeed(rtkStarted, undefined);
                    yield* Deferred.await(releaseRtk);
                  }
                  return successResult();
                }),
              ),
            ],
          ]),
        });
        // Claude's changed data needs RTK; the startup RTK run that releases it is joined.
        yield* Deferred.await(rtkStarted);
        expect((yield* control.getSnapshot).publication).toMatchObject({ dirtyGeneration: 1, publishedGeneration: 0 });
        const releasing = yield* forkCommand(control.runSource('rtk.savings'));
        yield* Deferred.succeed(releaseRtk, undefined);
        expect(yield* Fiber.join(releasing)).toEqual({
          kind: 'completed',
          lastOutcome: 'success',
          publication: { changed: true, revision: 'revision-1' },
        });

        expect(yield* control.runSource('rtk.savings')).toEqual({
          kind: 'completed',
          lastOutcome: 'success',
          publication: null,
        });
        expect(yield* Ref.get(publication.calls)).toBe(1);
      }),
    );

    await Effect.runPromise(program.pipe(Effect.provide(testEnvLayer)));
  });

  test('cancels queued runs and fails captured requests once the writer gate closes', async () => {
    const program = Effect.scoped(
      Effect.gen(function* () {
        const events = yield* Ref.make<string[]>([]);
        const { store } = yield* makePolicyStore();
        const publication = yield* makePublication(events);
        const started = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        const writerGate = createUsageEngineWriterGate();
        const control = yield* createSourceControl({
          initialDetection: 'deferred',
          initialPublicationOrder: 'externally-published',
          policyStore: store,
          publication: publication.port,
          sources: new Map([
            [
              'claude.sessions',
              fakeSource('claude.sessions', () =>
                Deferred.succeed(started, undefined).pipe(
                  Effect.andThen(Deferred.await(release)),
                  Effect.as(successResult()),
                ),
              ),
            ],
            ['codex.sessions', fakeSource('codex.sessions', () => Effect.succeed(successResult(true)))],
          ]),
          writerGate,
        });
        const running = yield* forkCommand(control.detectSource('claude.sessions'));
        yield* Deferred.await(started);
        const queued = yield* forkCommand(control.detectSource('codex.sessions'));
        const request = yield* forkCommand(control.publish);
        writerGate.close();
        yield* Deferred.succeed(release, undefined);

        expect(yield* Fiber.join(running)).toEqual({ kind: 'completed', lastOutcome: 'success', publication: null });
        expect(yield* Fiber.join(queued)).toEqual({ kind: 'cancelled' });
        expect(yield* Fiber.join(request).pipe(Effect.flip)).toMatchObject({ reason: 'writer-closed' });
        expect(yield* Ref.get(publication.calls)).toBe(0);
      }),
    );

    await Effect.runPromise(program.pipe(Effect.provide(testEnvLayer)));
  });

  test('resolves a command that joined an autonomous job as cancelled when autonomous collection stops', async () => {
    const program = Effect.scoped(
      Effect.gen(function* () {
        const events = yield* Ref.make<string[]>([]);
        const { store } = yield* makePolicyStore();
        const publication = yield* makePublication(events);
        const started = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        const codexRuns = yield* Ref.make(0);
        const control = yield* createSourceControl({
          initialPublicationOrder: 'externally-published',
          policyStore: store,
          publication: publication.port,
          sources: new Map([
            [
              'claude.sessions',
              fakeSource('claude.sessions', () =>
                Deferred.succeed(started, undefined).pipe(
                  Effect.andThen(Deferred.await(release)),
                  Effect.as(successResult()),
                ),
              ),
            ],
            [
              'codex.sessions',
              fakeSource('codex.sessions', () =>
                Ref.update(codexRuns, (count) => count + 1).pipe(Effect.as(successResult())),
              ),
            ],
          ]),
        });
        // Startup detection queued Codex behind the blocked Claude run.
        yield* Deferred.await(started);
        expect(sourceView(yield* control.getSnapshot, 'codex.sessions').lifecycle).toBe('queued');
        const joined = yield* forkCommand(control.runSource('codex.sessions'));
        yield* control.stopAutonomousCollection;
        yield* Deferred.succeed(release, undefined);

        expect(yield* Fiber.join(joined)).toEqual({ kind: 'cancelled' });
        expect(yield* Ref.get(codexRuns)).toBe(0);
      }),
    );

    await Effect.runPromise(program.pipe(Effect.provide(testEnvLayer)));
  });

  test('interrupts a waiting run command when the source-control scope closes', async () => {
    const program = Effect.gen(function* () {
      const events = yield* Ref.make<string[]>([]);
      const { store } = yield* makePolicyStore();
      const publication = yield* makePublication(events);
      const started = yield* Deferred.make<void>();
      const scope = yield* Scope.make();
      const control = yield* Scope.provide(scope)(
        createSourceControl({
          initialDetection: 'deferred',
          initialPublicationOrder: 'externally-published',
          policyStore: store,
          publication: publication.port,
          sources: new Map([
            [
              'claude.sessions',
              fakeSource('claude.sessions', () =>
                Deferred.succeed(started, undefined).pipe(Effect.andThen(Effect.never)),
              ),
            ],
          ]),
        }),
      );
      // The waiting command is not a child of the scope: only the registry can end its wait.
      const waiting = yield* forkCommand(control.detectSource('claude.sessions'));
      yield* Deferred.await(started);

      yield* Scope.close(scope, Exit.void);
      const exit = yield* Fiber.await(waiting);

      expect(Exit.hasInterrupts(exit)).toBe(true);
    });

    await Effect.runPromise(program.pipe(Effect.provide(testEnvLayer)));
  });
});
