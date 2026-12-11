import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, test } from 'bun:test';
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  classifyExit,
  makeCaptureWideEventSink,
  makeTestWideEventSinkLayer,
  runBoundaryEffect,
} from '@ai-usage/effect-runtime';
import type { ProviderQuotaBatch, ProviderQuotaBatchSource } from '@ai-usage/local-collectors';
import { createLocalHistoryStorage, LocalHistoryStorage } from '@ai-usage/local-machine/local-history';
import type { ProviderQuotaObservation } from '@ai-usage/report-core/provider-quota';
import { queryProviderQuotaHistory } from '@ai-usage/report-data/provider-quota-history';
import {
  initializeUsageStore,
  queryLatestProviderQuotaObservations,
  usageStorePath,
} from '@ai-usage/usage-store/testing';
import { importProviderQuotaBatch, queryProviderQuotaSourceStates } from '@ai-usage/usage-store/writer';
import { Cause, Deferred, Effect, Exit, Fiber, Option, Ref } from 'effect';
import { refreshLocalProviderQuotas } from './provider-quota';
import {
  CODEX_QUOTA_SOURCE_IDENTITY,
  createProviderQuotaRefresh,
  type ProviderQuotaPersistence,
  type ResolvedProviderQuotaRefreshInput,
} from './provider-quota-refresh';

const providerQuotaTestErrorPolicy = {
  allowedTags: new Set(['ProviderQuotaRefreshAborted']),
  interruptedTags: new Set(['ProviderQuotaRefreshAborted']),
};

const quotaRoots: string[] = [];

afterEach(() => {
  for (const root of quotaRoots.splice(0)) {
    rmSync(root, { force: true, recursive: true });
  }
});

const observation = (observedAt: string): ProviderQuotaObservation => ({
  accountScope: null,
  machineId: 'machine-1',
  machineLabel: 'Laptop',
  observedAt,
  plan: 'plus',
  providerGeneratedAt: null,
  providerKey: 'codex',
  providerLabel: 'Codex',
  source: { confidence: 'authoritative', key: 'codex-app-server', mode: 'poll' },
  state: 'ok',
  windows: [
    {
      blocked: false,
      group: '5h',
      id: 'codex:primary',
      label: '5h',
      limitSeconds: 18_000,
      remainingPercent: 75,
      resetsAt: '2026-07-15T15:00:00.000Z',
      scope: 'provider',
      usedPercent: 25,
    },
  ],
});

const emptyBatch: ProviderQuotaBatch = {
  checkpoints: [],
  hasMore: false,
  observations: [],
  sourceEvents: [],
};

const refreshInput = (
  overrides: Partial<ResolvedProviderQuotaRefreshInput<never>> = {},
): ResolvedProviderQuotaRefreshInput<never> => ({
  backfillSource: null,
  dbPath: '/private/provider-quota-test.sqlite',
  identity: CODEX_QUOTA_SOURCE_IDENTITY,
  liveCadenceMs: 0,
  liveSource: { collect: () => Effect.succeed(emptyBatch) },
  machine: { id: 'machine-1', label: 'Laptop' },
  now: new Date('2026-07-15T10:00:00.000Z'),
  ...overrides,
});

const fakePersistence = (
  importBatch: ProviderQuotaPersistence<never>['importBatch'],
): ProviderQuotaPersistence<never> => ({
  clearCursors: () => Effect.void,
  importBatch,
  queryBackfillStates: () => Effect.succeed([]),
  queryLatest: () => Effect.succeed({ observations: [], skipped: 0, truncated: false }),
  queryLiveState: () => Effect.succeed(null),
  recordAttempt: () => Effect.void,
});

// A joiner suspends in its wait by registering one abort listener on the signal it was given, and
// nothing earlier in a joiner touches that listener list. `waiting` completes on that registration,
// so a test that awaits it before aborting knows from the joiner itself, not from a clock, that the
// abort lands inside the wait.
const joinerAbortController = () => {
  const controller = new AbortController();
  const waiting = Deferred.makeUnsafe<void>();
  const { signal } = controller;
  const register = signal.addEventListener.bind(signal);
  signal.addEventListener = (
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: AddEventListenerOptions | boolean,
  ): void => {
    register(type, listener, options);
    if (type === 'abort') {
      Deferred.doneUnsafe(waiting, Effect.void);
    }
  };
  return { controller, waiting };
};

// The ceiling of every wait on the code under test in the ordering tests, well under the test limit:
// a regression fails the assertion that names the step that did not happen instead of hanging the
// test to its limit. A correct run reaches each step at once and never waits for the ceiling.
const withinBound = <A, E, R>(effect: Effect.Effect<A, E, R>) => effect.pipe(Effect.timeoutOption('1 second'));
const completes = (deferred: Deferred.Deferred<void>) =>
  withinBound(Deferred.await(deferred)).pipe(Effect.map(Option.isSome));
const settles = <A, E>(fiber: Fiber.Fiber<A, E>) => withinBound(Fiber.await(fiber));
const settlesPromise = <A>(promise: Promise<A>) => Effect.runPromise(withinBound(Effect.promise(() => promise)));

describe('provider quota orchestration', () => {
  test('resumes rollout history beyond 1000 checkpoints and revisits appended files', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'quota-lifetime-checkpoints-'));
    quotaRoots.push(home);
    const directory = path.join(home, '.codex', 'sessions');
    mkdirSync(directory, { recursive: true });
    const storage = createLocalHistoryStorage(home);
    const dbPath = usageStorePath(home);
    const source = { providerKey: 'codex', sourceKey: 'codex-rollout', machineId: 'machine-1' };
    const line = (minute: number) =>
      `${JSON.stringify({ timestamp: `2026-07-15T10:${String(minute).padStart(2, '0')}:00.000Z`, payload: { type: 'token_count', rate_limits: { primary: { used_percent: minute, window_minutes: 300, resets_at: '2026-07-15T15:00:00.000Z' } } } })}\n`;
    const files = Array.from({ length: 1003 }, (_, index) =>
      path.join(directory, `${String(index).padStart(4, '0')}.jsonl`),
    );
    for (const file of files) {
      writeFileSync(file, line(1));
    }
    await Effect.runPromise(
      importProviderQuotaBatch({
        dbPath,
        items: [],
        checkpointUpdates: files.slice(0, 1000).map((file) => {
          const { size, mtimeMs } = statSync(file);
          return { ...source, cursorKey: file, cursor: { size, mtimeMs, offset: size } };
        }),
      }),
    );
    const refresh = () =>
      Effect.runPromise(
        refreshLocalProviderQuotas({
          dbPath,
          machine: { id: 'machine-1', label: 'Laptop' },
          options: {
            now: () => new Date('2026-07-15T10:10:00.000Z'),
            liveCadenceMs: 0,
            liveSource: { collect: () => Effect.succeed(emptyBatch) },
          },
        }).pipe(Effect.provideService(LocalHistoryStorage, storage)),
      );
    const first = await refresh();
    expect(first.backfill).toBe('complete');
    expect(first.warnings).toEqual([]);
    const persisted = await Effect.runPromise(
      queryProviderQuotaSourceStates({ dbPath, ...source, cursorKeys: files.slice(1000) }),
    );
    expect(persisted).toHaveLength(3);
    appendFileSync(files[0]!, line(2));
    const second = await refresh();
    expect(second.backfill).toBe('complete');
    expect(second.warnings).toEqual([]);
    expect(second.latest[0]?.windows[0]?.usedPercent).toBe(2);
    const [updated] = await Effect.runPromise(
      queryProviderQuotaSourceStates({ dbPath, ...source, cursorKeys: [files[0]!] }),
    );
    expect(updated?.cursor).toEqual(expect.objectContaining({ offset: statSync(files[0]!).size }));
  });

  test("backfills past an archive that alone holds more snapshots than the store's batch bound", async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'quota-large-archive-'));
    quotaRoots.push(home);
    const directory = path.join(home, '.codex', 'sessions');
    mkdirSync(directory, { recursive: true });
    const line = (minute: number) =>
      `${JSON.stringify({ timestamp: `2026-07-15T10:${String(minute).padStart(2, '0')}:00.000Z`, payload: { type: 'token_count', rate_limits: { primary: { used_percent: minute, window_minutes: 300, resets_at: '2026-07-15T15:00:00.000Z' } } } })}\n`;
    writeFileSync(path.join(directory, 'a-rollout.jsonl.zst'), Bun.zstdCompressSync(line(1).repeat(10_001)));
    writeFileSync(path.join(directory, 'b-rollout.jsonl'), line(5));
    const dbPath = usageStorePath(home);
    await Effect.runPromise(initializeUsageStore({ dbPath }));
    const refresh = () =>
      Effect.runPromise(
        refreshLocalProviderQuotas({
          dbPath,
          machine: { id: 'machine-1', label: 'Laptop' },
          options: {
            liveCadenceMs: 0,
            liveSource: { collect: () => Effect.succeed(emptyBatch) },
            now: () => new Date('2026-07-15T10:10:00.000Z'),
          },
        }).pipe(Effect.provideService(LocalHistoryStorage, createLocalHistoryStorage(home))),
      );
    const first = await refresh();
    expect(first.warnings).toEqual([]);
    expect(first.backfill).toBe('advanced');
    const second = await refresh();
    expect(second.warnings).toEqual([]);
    expect(second.backfill).toBe('complete');
    expect(second.latest[0]?.windows[0]?.usedPercent).toBe(5);
  });

  describe('a stored cursor that no longer decodes', () => {
    const NOW = new Date('2026-07-15T10:10:00.000Z');
    const RESET_WARNING = 'Codex quota cursor could not be read and was reset.';
    const storedCursor = (dbPath: string, sourceKey: string): unknown => {
      const db = new Database(dbPath, { readonly: true });
      try {
        return (
          db.query('SELECT cursor_json FROM provider_quota_source_state WHERE source_key = ?').get(sourceKey) as {
            cursor_json: string | null;
          }
        ).cursor_json;
      } finally {
        db.close();
      }
    };
    const corrupt = (dbPath: string, sourceKey: string): void => {
      const db = new Database(dbPath);
      db.query("UPDATE provider_quota_source_state SET cursor_json = '{' WHERE source_key = ?").run(sourceKey);
      db.close();
    };

    test('the live cursor is reset with one warning, persisted in that refresh, and does not warn again', async () => {
      const home = mkdtempSync(path.join(tmpdir(), 'quota-live-cursor-'));
      quotaRoots.push(home);
      const dbPath = usageStorePath(home);
      await Effect.runPromise(initializeUsageStore({ dbPath }));
      const refresh = () =>
        Effect.runPromise(
          refreshLocalProviderQuotas({
            dbPath,
            machine: { id: 'machine-1', label: 'Laptop' },
            options: {
              backfillSource: null,
              liveCadenceMs: 0,
              liveSource: { collect: () => Effect.succeed(emptyBatch) },
              now: () => NOW,
            },
          }).pipe(Effect.provideService(LocalHistoryStorage, createLocalHistoryStorage(home))),
        );
      expect((await refresh()).warnings).toEqual([]);
      corrupt(dbPath, 'codex-app-server');
      const reset = await refresh();
      expect(reset.live).toBe('refreshed');
      expect(reset.warnings).toEqual([RESET_WARNING]);
      expect(storedCursor(dbPath, 'codex-app-server')).toBeNull();
      expect((await refresh()).warnings).toEqual([]);
    });

    test('a backfill cursor of a file older than the window is reset although the backfill skips that file', async () => {
      const home = mkdtempSync(path.join(tmpdir(), 'quota-backfill-cursor-'));
      quotaRoots.push(home);
      const directory = path.join(home, '.codex', 'sessions');
      mkdirSync(directory, { recursive: true });
      const file = path.join(directory, 'old.jsonl');
      writeFileSync(file, '');
      const old = new Date(NOW.getTime() - 90 * 86_400_000);
      utimesSync(file, old, old);
      const dbPath = usageStorePath(home);
      await Effect.runPromise(
        importProviderQuotaBatch({
          checkpointUpdates: [
            {
              cursor: { offset: 0 },
              cursorKey: file,
              machineId: 'machine-1',
              providerKey: 'codex',
              sourceKey: 'codex-rollout',
            },
          ],
          dbPath,
          items: [],
        }),
      );
      corrupt(dbPath, 'codex-rollout');
      const refresh = () =>
        Effect.runPromise(
          refreshLocalProviderQuotas({
            dbPath,
            machine: { id: 'machine-1', label: 'Laptop' },
            options: { liveCadenceMs: 0, liveSource: { collect: () => Effect.succeed(emptyBatch) }, now: () => NOW },
          }).pipe(Effect.provideService(LocalHistoryStorage, createLocalHistoryStorage(home))),
        );
      const reset = await refresh();
      expect(reset.backfill).toBe('complete');
      expect(reset.warnings).toEqual([RESET_WARNING]);
      expect(storedCursor(dbPath, 'codex-rollout')).toBeNull();
      const next = await refresh();
      expect(next.warnings).toEqual([]);
    });
  });

  test('interrupts the owner inside the durable phase before its commit action', async () => {
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const entered = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        const committed = yield* Ref.make(false);
        const refresh = createProviderQuotaRefresh(
          fakePersistence(() =>
            Deferred.succeed(entered, undefined).pipe(
              Effect.andThen(Deferred.await(release)),
              Effect.andThen(Ref.set(committed, true)),
              Effect.as({ coalesced: 0, inserted: 0, unchanged: 0 }),
            ),
          ),
        );
        const owner = yield* Effect.forkChild(refresh(refreshInput()));
        yield* Deferred.await(entered);
        yield* Fiber.interrupt(owner);
        const ownerExit = yield* Fiber.await(owner);
        yield* Deferred.succeed(release, undefined);
        return { committed: yield* Ref.get(committed), ownerExit };
      }),
    );

    expect(Exit.isFailure(result.ownerExit)).toBe(true);
    if (Exit.isFailure(result.ownerExit)) {
      expect(Cause.hasInterruptsOnly(result.ownerExit.cause)).toBe(true);
    }
    expect(result.committed).toBe(false);
  });

  test('warns when the backfill listing left history files out', async () => {
    const refresh = createProviderQuotaRefresh(
      fakePersistence(() => Effect.succeed({ coalesced: 0, inserted: 0, unchanged: 0 })),
    );
    const collect = (unlistedFiles: number) =>
      Effect.runPromise(
        refresh(
          refreshInput({
            backfillSource: { collect: () => Effect.succeed({ ...emptyBatch, unlistedFiles }) },
          }),
        ),
      );
    const truncated = await collect(3);
    expect(truncated.backfill).toBe('complete');
    expect(truncated.warnings).toEqual([
      'Codex backfill read only the most recently changed history files; 3 older file(s) it would have read were past the file budget.',
    ]);
    expect((await collect(0)).warnings).toEqual([]);
  });

  test('interrupts a backfill checkpoint import before its atomic commit', async () => {
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const entered = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        const committed = yield* Ref.make(false);
        const checkpoint = yield* Ref.make<unknown>(null);
        const persistence: ProviderQuotaPersistence<never> = {
          ...fakePersistence((input) =>
            Ref.set(checkpoint, input.checkpointUpdates[0]?.cursor).pipe(
              Effect.andThen(Deferred.succeed(entered, undefined)),
              Effect.andThen(Deferred.await(release)),
              Effect.andThen(Ref.set(committed, true)),
              Effect.as({ coalesced: 0, inserted: 0, unchanged: 0 }),
            ),
          ),
          queryLiveState: () =>
            Effect.succeed({
              cursor: null,
              cursorDiscarded: false,
              cursorKey: 'refresh',
              lastAttemptAt: '2026-07-15T10:00:00.000Z',
              lastSuccessAt: '2026-07-15T10:00:00.000Z',
              machineId: 'machine-1',
              providerKey: 'codex',
              sourceKey: 'codex-app-server',
              updatedAt: '2026-07-15T10:00:00.000Z',
            }),
        };
        const refresh = createProviderQuotaRefresh(persistence);
        const owner = yield* Effect.forkChild(
          refresh(
            refreshInput({
              backfillSource: {
                collect: () =>
                  Effect.succeed({
                    checkpoints: [{ key: 'rollout-day', value: { offset: 7 } }],
                    hasMore: true,
                    observations: [],
                    sourceEvents: [],
                  }),
              },
              liveCadenceMs: 1,
            }),
          ),
        );
        yield* Deferred.await(entered);
        yield* Fiber.interrupt(owner);
        const ownerExit = yield* Fiber.await(owner);
        yield* Deferred.succeed(release, undefined);
        return {
          checkpoint: yield* Ref.get(checkpoint),
          committed: yield* Ref.get(committed),
          ownerExit,
        };
      }),
    );

    expect(result.checkpoint).toEqual({ offset: 7 });
    expect(Exit.isFailure(result.ownerExit)).toBe(true);
    expect(result.committed).toBe(false);
  });

  test('lets a joined caller cancel without stopping the owner', async () => {
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const entered = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        const collectCalls = yield* Ref.make(0);
        const refresh = createProviderQuotaRefresh(
          fakePersistence(() =>
            Deferred.succeed(entered, undefined).pipe(
              Effect.andThen(Deferred.await(release)),
              Effect.as({ coalesced: 0, inserted: 0, unchanged: 0 }),
            ),
          ),
        );
        const input = refreshInput({
          liveSource: {
            collect: () => Ref.update(collectCalls, (calls) => calls + 1).pipe(Effect.as(emptyBatch)),
          },
        });
        const owner = yield* Effect.forkChild(refresh(input));
        expect(yield* completes(entered), 'the owner reached its blocked write').toBe(true);
        const { controller: joinerController, waiting } = joinerAbortController();
        const joiner = yield* Effect.forkChild(refresh({ ...input, signal: joinerController.signal }));
        expect(yield* completes(waiting), 'the joiner registered its abort listener').toBe(true);
        joinerController.abort();
        const joinerSettled = yield* settles(joiner);
        expect(Option.isSome(joinerSettled), 'the aborted joiner settled').toBe(true);
        yield* Deferred.succeed(release, undefined);
        const ownerSettled = yield* settles(owner);
        expect(Option.isSome(ownerSettled), 'the owner settled').toBe(true);
        return {
          collectCalls: yield* Ref.get(collectCalls),
          joinerExit: Option.getOrThrow(joinerSettled),
          ownerExit: Option.getOrThrow(ownerSettled),
        };
      }),
    );

    expect(Exit.isFailure(result.joinerExit)).toBe(true);
    expect(Exit.isSuccess(result.ownerExit)).toBe(true);
    expect(result.collectCalls).toBe(1);
  });

  test('owner cancellation stops joiners and permits a fresh successful flight', async () => {
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const entered = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        const blockWrite = yield* Ref.make(true);
        const committed = yield* Ref.make(0);
        const refresh = createProviderQuotaRefresh(
          fakePersistence(() =>
            Ref.get(blockWrite).pipe(
              Effect.flatMap((blocked) =>
                blocked
                  ? Deferred.succeed(entered, undefined).pipe(Effect.andThen(Deferred.await(release)))
                  : Effect.void,
              ),
              Effect.andThen(Ref.update(committed, (count) => count + 1)),
              Effect.as({ coalesced: 0, inserted: 0, unchanged: 0 }),
            ),
          ),
        );
        const controller = new AbortController();
        const input = refreshInput({ signal: controller.signal });
        const owner = yield* Effect.forkChild(refresh(input));
        expect(yield* completes(entered), 'the owner reached its blocked write').toBe(true);
        const { controller: joinerController, waiting } = joinerAbortController();
        const joiner = yield* Effect.forkChild(refresh(refreshInput({ signal: joinerController.signal })));
        expect(yield* completes(waiting), 'the joiner registered its abort listener').toBe(true);
        controller.abort();
        // Awaited before `release` completes: an owner that ignores its abort stays blocked on the write.
        const ownerSettled = yield* settles(owner);
        expect(Option.isSome(ownerSettled), 'the aborted owner settled').toBe(true);
        // Released before the joiner is awaited: a joiner that wrongly started its own flight then
        // completes and fails the assertions below instead of blocking the test on `release`.
        yield* Deferred.succeed(release, undefined);
        const joinerSettled = yield* settles(joiner);
        expect(Option.isSome(joinerSettled), 'the joiner settled').toBe(true);
        yield* Ref.set(blockWrite, false);
        const retrySettled = yield* withinBound(refresh(refreshInput()));
        expect(Option.isSome(retrySettled), 'the retry settled').toBe(true);
        return {
          committed: yield* Ref.get(committed),
          joinerExit: Option.getOrThrow(joinerSettled),
          ownerExit: Option.getOrThrow(ownerSettled),
          retry: Option.getOrThrow(retrySettled),
        };
      }),
    );

    expect(Exit.isFailure(result.ownerExit)).toBe(true);
    expect(Exit.isFailure(result.joinerExit)).toBe(true);
    expect(result.retry.live).toBe('refreshed');
    expect(result.committed).toBe(1);
  });

  test('aborts an owner without post-abort writes and allows a clean retry', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'plan052-engine-quota-abort-'));
    quotaRoots.push(home);
    const dbPath = usageStorePath(home);
    await Effect.runPromise(initializeUsageStore({ dbPath }));
    const run = <A, E>(effect: Effect.Effect<A, E, typeof LocalHistoryStorage.Service>) =>
      Effect.runPromise(effect.pipe(Effect.provideService(LocalHistoryStorage, createLocalHistoryStorage(home))));
    const runExit = <A, E>(effect: Effect.Effect<A, E, typeof LocalHistoryStorage.Service>) =>
      Effect.runPromiseExit(effect.pipe(Effect.provideService(LocalHistoryStorage, createLocalHistoryStorage(home))));
    let calls = 0;
    let markListening: () => void = () => undefined;
    // Resolves once the first collect has registered its abort listener, so the abort below lands
    // inside the live collect, not before the refresh reaches it.
    const firstCollectListening = new Promise<void>((resolve) => {
      markListening = resolve;
    });
    const liveSource: ProviderQuotaBatchSource = {
      collect: (request) =>
        Effect.tryPromise({
          try: () =>
            new Promise<ProviderQuotaBatch>((resolve, reject) => {
              calls += 1;
              if (calls > 1) {
                resolve({
                  checkpoints: [],
                  hasMore: false,
                  observations: [observation('2026-07-15T10:01:00.000Z')],
                  sourceEvents: [],
                });
                return;
              }
              const onAbort = (): void => {
                request.signal?.removeEventListener('abort', onAbort);
                reject(new Error('aborted'));
              };
              request.signal?.addEventListener('abort', onAbort, { once: true });
              markListening();
            }),
          catch: (error) => error,
        }),
    };
    const controller = new AbortController();
    const input = {
      dbPath,
      machine: { id: 'machine-1', label: 'Laptop' },
      options: {
        backfillSource: null,
        liveCadenceMs: 0,
        liveSource,
        now: () => new Date('2026-07-15T10:00:00.000Z'),
      },
      signal: controller.signal,
    } as const;
    const aborted = runExit(refreshLocalProviderQuotas(input));
    const reachedCollect = await settlesPromise(
      Promise.race([firstCollectListening.then(() => true), aborted.then(() => false)]),
    );
    expect(Option.isSome(reachedCollect), 'the refresh reached the live collect or settled').toBe(true);
    expect(Option.getOrThrow(reachedCollect), 'the refresh reached the live collect before it settled').toBe(true);
    controller.abort();
    const abortedSettled = await settlesPromise(aborted);
    expect(Option.isSome(abortedSettled), 'the aborted refresh settled').toBe(true);
    const abortedExit = Option.getOrThrow(abortedSettled);
    expect(Exit.isFailure(abortedExit)).toBe(true);
    const failure = Exit.isFailure(abortedExit)
      ? Option.getOrUndefined(Cause.findErrorOption(abortedExit.cause))
      : null;
    expect(failure).toMatchObject({
      _tag: 'ProviderQuotaRefreshAborted',
      message: 'Provider quota refresh was aborted',
    });
    expect(
      (
        await Effect.runPromise(
          queryLatestProviderQuotaObservations({ dbPath, machineId: 'machine-1', providerKey: 'codex' }),
        )
      ).observations,
    ).toHaveLength(0);

    const { signal: _signal, ...retryInput } = input;
    const retrySettled = await run(withinBound(refreshLocalProviderQuotas(retryInput)));
    expect(Option.isSome(retrySettled), 'the retry settled').toBe(true);
    const retried = Option.getOrThrow(retrySettled);
    expect(retried.live).toBe('refreshed');
    expect(calls).toBe(2);
  });

  test('polls once per cadence and exposes independently bounded history', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'plan052-engine-quota-'));
    quotaRoots.push(home);
    const dbPath = usageStorePath(home);
    await Effect.runPromise(initializeUsageStore({ dbPath }));
    const run = <A, E>(effect: Effect.Effect<A, E, typeof LocalHistoryStorage.Service>) =>
      Effect.runPromise(effect.pipe(Effect.provideService(LocalHistoryStorage, createLocalHistoryStorage(home))));
    let calls = 0;
    const liveSource: ProviderQuotaBatchSource = {
      collect: (request) => {
        calls++;
        return Effect.succeed({
          checkpoints: [],
          hasMore: false,
          observations: [observation((request.observedAt ?? new Date()).toISOString())],
          sourceEvents: [],
        });
      },
    };

    const input = {
      dbPath,
      machine: { id: 'machine-1', label: 'Laptop' },
      options: {
        backfillSource: null,
        liveSource,
        now: () => new Date('2026-07-15T10:00:00.000Z'),
      },
    } as const;
    const first = await run(refreshLocalProviderQuotas(input));
    const second = await run(refreshLocalProviderQuotas(input));
    const history = await run(
      queryProviderQuotaHistory({
        dbPath,
        from: '2026-07-15T09:00:00.000Z',
        machineId: 'machine-1',
        maximumPoints: 10,
        providerKey: 'codex',
        to: '2026-07-15T11:00:00.000Z',
      }),
    );

    expect(first.live).toBe('refreshed');
    expect(second.live).toBe('skipped');
    expect(calls).toBe(1);
    expect(history.points).toHaveLength(1);
    expect(history.latest[0]?.source).toBe('live-api');
  });

  test('measures the owner as quota.refresh and a joiner as quota.refresh.wait with no nested event', async () => {
    const sink = makeCaptureWideEventSink();
    const entered = await Effect.runPromise(Deferred.make<void>());
    const release = await Effect.runPromise(Deferred.make<void>());
    const refresh = createProviderQuotaRefresh(
      fakePersistence(() =>
        Deferred.succeed(entered, undefined).pipe(
          Effect.andThen(Deferred.await(release)),
          Effect.as({ coalesced: 0, inserted: 0, unchanged: 0 }),
        ),
      ),
    );
    const input = refreshInput();

    await Effect.runPromise(
      Effect.gen(function* () {
        const owner = yield* Effect.forkChild(runBoundaryEffect({ boundary: 'test.owner' }, refresh(input)));
        expect(yield* completes(entered), 'the owner reached its blocked write').toBe(true);
        const { controller: joinerController, waiting } = joinerAbortController();
        const joiner = yield* Effect.forkChild(
          runBoundaryEffect({ boundary: 'test.joiner' }, refresh({ ...input, signal: joinerController.signal })),
        );
        expect(yield* completes(waiting), 'the joiner registered its abort listener').toBe(true);
        yield* Deferred.succeed(release, undefined);
        expect(Option.isSome(yield* settles(owner)), 'the owner settled').toBe(true);
        expect(Option.isSome(yield* settles(joiner)), 'the joiner settled').toBe(true);
      }).pipe(Effect.provide(makeTestWideEventSinkLayer(sink))),
    );

    const events = sink.events();
    const ownerEvent = events.find((event) => event.boundary === 'test.owner');
    const joinerEvent = events.find((event) => event.boundary === 'test.joiner');
    expect(ownerEvent).toMatchObject({
      outcome: 'success',
      services: [{ name: 'quota.refresh', outcome: 'success' }],
    });
    expect(joinerEvent).toMatchObject({
      outcome: 'success',
      services: [{ name: 'quota.refresh.wait', outcome: 'success' }],
    });
  });

  test('records an interrupted owner hop when its enclosing boundary is cancelled', async () => {
    const sink = makeCaptureWideEventSink();
    const entered = await Effect.runPromise(Deferred.make<void>());
    const release = await Effect.runPromise(Deferred.make<void>());
    const refresh = createProviderQuotaRefresh(
      fakePersistence(() =>
        Deferred.succeed(entered, undefined).pipe(
          Effect.andThen(Deferred.await(release)),
          Effect.as({ coalesced: 0, inserted: 0, unchanged: 0 }),
        ),
      ),
    );

    await Effect.runPromise(
      Effect.gen(function* () {
        const owner = yield* Effect.forkChild(
          runBoundaryEffect({ boundary: 'test.owner-interrupted' }, refresh(refreshInput())),
        );
        yield* Deferred.await(entered);
        yield* Fiber.interrupt(owner);
        yield* Deferred.succeed(release, undefined);
      }).pipe(Effect.provide(makeTestWideEventSinkLayer(sink))),
    );

    expect(sink.events().find(({ boundary }) => boundary === 'test.owner-interrupted')).toMatchObject({
      outcome: 'interrupted',
      services: [{ name: 'quota.refresh', outcome: 'interrupted' }],
    });
  });

  test('records an interrupted joiner without reclassifying the shared owner', async () => {
    const sink = makeCaptureWideEventSink();
    const entered = await Effect.runPromise(Deferred.make<void>());
    const release = await Effect.runPromise(Deferred.make<void>());
    const refresh = createProviderQuotaRefresh(
      fakePersistence(() =>
        Deferred.succeed(entered, undefined).pipe(
          Effect.andThen(Deferred.await(release)),
          Effect.as({ coalesced: 0, inserted: 0, unchanged: 0 }),
        ),
      ),
    );
    const { controller: joinerController, waiting } = joinerAbortController();

    await Effect.runPromise(
      Effect.gen(function* () {
        const owner = yield* Effect.forkChild(
          runBoundaryEffect({ boundary: 'test.owner-shared' }, refresh(refreshInput())),
        );
        expect(yield* completes(entered), 'the owner reached its blocked write').toBe(true);
        const joiner = yield* Effect.forkChild(
          runBoundaryEffect(
            {
              boundary: 'test.joiner-interrupted',
              classify: (exit) => classifyExit(exit, providerQuotaTestErrorPolicy),
            },
            refresh(refreshInput({ signal: joinerController.signal })),
          ),
        );
        expect(yield* completes(waiting), 'the joiner registered its abort listener').toBe(true);
        joinerController.abort();
        expect(Option.isSome(yield* settles(joiner)), 'the aborted joiner settled').toBe(true);
        yield* Deferred.succeed(release, undefined);
        expect(Option.isSome(yield* settles(owner)), 'the owner settled').toBe(true);
      }).pipe(Effect.provide(makeTestWideEventSinkLayer(sink))),
    );

    expect(sink.events().find(({ boundary }) => boundary === 'test.joiner-interrupted')).toMatchObject({
      outcome: 'interrupted',
      services: [{ name: 'quota.refresh.wait', outcome: 'interrupted' }],
    });
    expect(sink.events().find(({ boundary }) => boundary === 'test.owner-shared')).toMatchObject({
      outcome: 'success',
      services: [{ name: 'quota.refresh', outcome: 'success' }],
    });
  });

  test('ends a joiner aborted before it waits as interrupted with no wait recorded and the owner untouched', async () => {
    const sink = makeCaptureWideEventSink();
    const entered = await Effect.runPromise(Deferred.make<void>());
    const release = await Effect.runPromise(Deferred.make<void>());
    const refresh = createProviderQuotaRefresh(
      fakePersistence(() =>
        Deferred.succeed(entered, undefined).pipe(
          Effect.andThen(Deferred.await(release)),
          Effect.as({ coalesced: 0, inserted: 0, unchanged: 0 }),
        ),
      ),
    );
    const { controller: joinerController, waiting } = joinerAbortController();

    const joinerExit = await Effect.runPromise(
      Effect.gen(function* () {
        const owner = yield* Effect.forkChild(
          runBoundaryEffect({ boundary: 'test.owner-shared-early' }, refresh(refreshInput())),
        );
        yield* Deferred.await(entered);
        joinerController.abort();
        const joiner = yield* Effect.forkChild(
          runBoundaryEffect(
            {
              boundary: 'test.joiner-aborted-early',
              classify: (exit) => classifyExit(exit, providerQuotaTestErrorPolicy),
            },
            refresh(refreshInput({ signal: joinerController.signal })),
          ),
        );
        const earlyJoinerExit = yield* Fiber.await(joiner);
        yield* Deferred.succeed(release, undefined);
        yield* Fiber.await(owner);
        return earlyJoinerExit;
      }).pipe(Effect.provide(makeTestWideEventSinkLayer(sink))),
    );

    expect(Deferred.isDoneUnsafe(waiting)).toBe(false);
    expect(
      Exit.isFailure(joinerExit) ? Option.getOrUndefined(Cause.findErrorOption(joinerExit.cause)) : null,
    ).toMatchObject({ _tag: 'ProviderQuotaRefreshAborted' });
    expect(sink.events().find(({ boundary }) => boundary === 'test.joiner-aborted-early')).toMatchObject({
      outcome: 'interrupted',
      services: [],
    });
    expect(sink.events().find(({ boundary }) => boundary === 'test.owner-shared-early')).toMatchObject({
      outcome: 'success',
      services: [{ name: 'quota.refresh', outcome: 'success' }],
    });
  });

  test('classifies a partial live failure with usable latest data as a degraded owner hop', async () => {
    const sink = makeCaptureWideEventSink();
    const persistence: ProviderQuotaPersistence<never> = {
      ...fakePersistence(() => Effect.succeed({ coalesced: 0, inserted: 0, unchanged: 0 })),
      queryLatest: () =>
        Effect.succeed({
          observations: [
            {
              firstObservedAt: '2026-07-15T09:00:00.000Z',
              id: 1,
              lastObservedAt: '2026-07-15T09:00:00.000Z',
              observation: observation('2026-07-15T09:00:00.000Z'),
            },
          ],
          skipped: 0,
          truncated: false,
        }),
    };
    const refresh = createProviderQuotaRefresh(persistence);
    const input: ResolvedProviderQuotaRefreshInput<Error> = {
      backfillSource: null,
      dbPath: '/private/provider-quota-test.sqlite',
      identity: CODEX_QUOTA_SOURCE_IDENTITY,
      liveCadenceMs: 0,
      liveSource: { collect: () => Effect.fail(new Error('live failed')) },
      machine: { id: 'machine-1', label: 'Laptop' },
      now: new Date('2026-07-15T10:00:00.000Z'),
    };

    await Effect.runPromise(
      runBoundaryEffect({ boundary: 'test.degraded' }, refresh(input)).pipe(
        Effect.provide(makeTestWideEventSinkLayer(sink)),
      ),
    );

    const event = sink.events().find((entry) => entry.boundary === 'test.degraded');
    expect(event).toMatchObject({
      outcome: 'success',
      services: [{ name: 'quota.refresh', outcome: 'degraded' }],
    });
  });

  test('classifies a refresh failure without usable latest data as a failed owner hop', async () => {
    const sink = makeCaptureWideEventSink();
    const refresh = createProviderQuotaRefresh(
      fakePersistence(() => Effect.succeed({ coalesced: 0, inserted: 0, unchanged: 0 })),
    );
    const input: ResolvedProviderQuotaRefreshInput<Error> = {
      backfillSource: null,
      dbPath: '/private/provider-quota-test.sqlite',
      identity: CODEX_QUOTA_SOURCE_IDENTITY,
      liveCadenceMs: 0,
      liveSource: { collect: () => Effect.fail(new Error('live failed')) },
      machine: { id: 'machine-1', label: 'Laptop' },
      now: new Date('2026-07-15T10:00:00.000Z'),
    };

    await Effect.runPromise(
      runBoundaryEffect({ boundary: 'test.failed' }, refresh(input)).pipe(
        Effect.provide(makeTestWideEventSinkLayer(sink)),
      ),
    );

    const event = sink.events().find((entry) => entry.boundary === 'test.failed');
    expect(event).toMatchObject({
      outcome: 'success',
      services: [{ name: 'quota.refresh', outcome: 'failure' }],
    });
  });

  test('keeps two providers on one machine in separate flights', async () => {
    // Without the provider in the flight key these two share an in-flight refresh, and the second
    // caller silently receives the first one's windows under its own provider identity.
    const claudeIdentity = {
      backfillSourceKey: 'claude-none',
      cursorKey: 'refresh',
      liveSourceKey: 'claude-agent-sdk',
      providerKey: 'claude',
      providerLabel: 'Claude',
    };
    const collectedBy: string[] = [];
    const recordedProviderKeys: string[] = [];
    const persistence: ProviderQuotaPersistence<never> = {
      ...fakePersistence(() => Effect.succeed({ coalesced: 0, inserted: 0, unchanged: 0 })),
      recordAttempt: (input) =>
        Effect.sync(() => {
          recordedProviderKeys.push(input.providerKey);
        }),
    };
    const refresh = createProviderQuotaRefresh(persistence);
    const entered = await Effect.runPromise(Deferred.make<void>());
    const release = await Effect.runPromise(Deferred.make<void>());
    const blockingSource = (label: string) => ({
      collect: () =>
        Effect.sync(() => collectedBy.push(label)).pipe(
          Effect.andThen(Deferred.succeed(entered, undefined)),
          Effect.andThen(Deferred.await(release)),
          Effect.as(emptyBatch),
        ),
    });

    await Effect.runPromise(
      Effect.gen(function* () {
        const codex = yield* Effect.forkChild(refresh(refreshInput({ liveSource: blockingSource('codex') })));
        expect(yield* completes(entered), 'the Codex refresh reached its blocked collect').toBe(true);
        // Both the owner and the joiner path register an abort listener once they have selected their
        // flight, so `waiting` means Claude chose while the Codex flight was still open.
        const { controller: claudeController, waiting } = joinerAbortController();
        const claude = yield* Effect.forkChild(
          refresh(
            refreshInput({
              identity: claudeIdentity,
              liveSource: blockingSource('claude'),
              signal: claudeController.signal,
            }),
          ),
        );
        expect(yield* completes(waiting), 'the Claude refresh registered its abort listener').toBe(true);
        yield* Deferred.succeed(release, undefined);
        expect(Option.isSome(yield* settles(codex)), 'the Codex refresh settled').toBe(true);
        expect(Option.isSome(yield* settles(claude)), 'the Claude refresh settled').toBe(true);
      }),
    );

    expect(collectedBy.toSorted()).toEqual(['claude', 'codex']);
    expect(recordedProviderKeys.toSorted()).toEqual(['claude', 'codex']);
  });
});
