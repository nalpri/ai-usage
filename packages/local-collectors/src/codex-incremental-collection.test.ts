import { Database } from 'bun:sqlite';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { readCodexSessionAnalysis } from '@ai-usage/local-machine/codex-session-analysis';
import { LocalHistoryError } from '@ai-usage/local-machine/errors';
import {
  createLocalHistoryStorage,
  LocalHistoryStorage,
  type LocalHistoryStorage as LocalHistoryStorageService,
} from '@ai-usage/local-machine/local-history';
import { TestMemoryStorage } from '@ai-usage/local-machine/testing/memory-storage';
import { Effect } from 'effect';
import {
  type CodexSessionCacheConnection,
  CodexSessionCacheStore,
  type CodexSessionCacheStore as CodexSessionCacheStoreService,
  createMemoryCodexSessionCacheStore,
  fileCodexSessionCacheStore,
  readCodexUsageSessionsResult,
  readCodexUsageSessionsResultWith,
} from './codex-history';
import { HARNESS_ADAPTERS } from './collectors';
import { type CodexCollectionResult, collectCodexResult, createCodexIncrementalCollector } from './collectors/codex';

const jsonl = (...events: unknown[]) => `${events.map((event) => JSON.stringify(event)).join('\n')}\n`;

const run = <A, E>(effect: Effect.Effect<A, E, LocalHistoryStorage>, storage: LocalHistoryStorageService) =>
  Effect.runPromise(effect.pipe(Effect.provideService(LocalHistoryStorage, storage)));

/** A pass on a storage with the Codex cache in `store` (the memory adapter, or the file adapter on purpose). */
const runOn = <A, E>(
  effect: Effect.Effect<A, E, LocalHistoryStorage>,
  storage: LocalHistoryStorageService,
  store: CodexSessionCacheStoreService,
) =>
  Effect.runPromise(
    effect.pipe(
      Effect.provideService(LocalHistoryStorage, storage),
      Effect.provideService(CodexSessionCacheStore, store),
    ),
  );

/** The storage with some methods replaced; the others still answer from it (a class instance keeps its methods). */
const withOverrides = (
  storage: LocalHistoryStorageService,
  overrides: Partial<LocalHistoryStorageService>,
): LocalHistoryStorageService => Object.assign(Object.create(storage) as LocalHistoryStorageService, overrides);

const tokenCount = (timestamp: string, total: number) => ({
  timestamp,
  type: 'event_msg',
  payload: {
    type: 'token_count',
    info: {
      total_token_usage: {
        total_tokens: total,
        input_tokens: total - 10,
        cached_input_tokens: 0,
        output_tokens: 10,
      },
    },
  },
});

/** One native turn with usage, and a skill catalogue naming `skill`, so the rollout carries an observation. */
const rollout = (input: { id: string; minute: number; skill: string; total: number }) => {
  const at = (second: number) =>
    `2026-01-01T00:${String(input.minute).padStart(2, '0')}:${String(second).padStart(2, '0')}.000Z`;
  return jsonl(
    { timestamp: at(0), type: 'session_meta', payload: { id: input.id, cwd: `/work/${input.id}` } },
    {
      timestamp: at(1),
      type: 'response_item',
      payload: {
        type: 'message',
        id: `msg-${input.id}`,
        role: 'developer',
        content: [
          {
            type: 'input_text',
            text: `### Available skills\n- ${input.skill}: A skill. (file: /home/alex/.agents/skills/${input.skill}/SKILL.md)`,
          },
        ],
      },
    },
    { timestamp: at(2), type: 'event_msg', payload: { type: 'task_started', turn_id: `turn-${input.id}` } },
    { timestamp: at(3), type: 'turn_context', payload: { model: 'gpt-5.2', turn_id: `turn-${input.id}` } },
    tokenCount(at(4), input.total),
  );
};

/** The whole collection as a value two passes can be compared on, observations left aside. */
const comparable = (result: CodexCollectionResult) => ({
  observationCompleteness: result.observationCompleteness,
  retiredSourceSessionIds: result.retiredSourceSessionIds,
  rows: result.rows,
  warnings: result.warnings,
  workObservations: result.workObservations,
});

const observationKeys = (result: CodexCollectionResult) =>
  result.observations
    .map((observation) => `${observation.sessionId}:${observation.tier}:${observation.skillName}`)
    .sort();

describe('incremental Codex collection', () => {
  let home: string;
  let sessionsDirectory: string;
  let storage: LocalHistoryStorageService;
  let stamp = 1_800_000_000;

  /** Writes a rollout with a distinct mtime, so a rewrite is never hidden by timestamp resolution. */
  const writeRollout = (name: string, content: string) => {
    const filePath = path.join(sessionsDirectory, name);
    writeFileSync(filePath, content);
    stamp += 10;
    utimesSync(filePath, stamp, stamp);
    return filePath;
  };

  /** What a collector with no state returns for the current files. */
  const fullCollection = () => run(collectCodexResult, storage);

  beforeEach(() => {
    home = mkdtempSync(path.join(tmpdir(), 'ai-usage-codex-incremental-'));
    sessionsDirectory = path.join(home, '.codex', 'sessions', '2026');
    mkdirSync(sessionsDirectory, { recursive: true });
    storage = createLocalHistoryStorage(home);
  });

  afterEach(() => {
    rmSync(home, { recursive: true, force: true });
  });

  test('replaces a version 32 reading missing an exact-limit CRLF record before incremental reuse', async () => {
    const id = 'recover';
    const prefix = rollout({ id, minute: 1, skill: 'alpha', total: 100 }).trimEnd().padEnd(65_534);
    const recovered = JSON.stringify(tokenCount('2026-01-01T00:01:05.000Z', 200)).padEnd(65_536);
    const file = writeRollout('rollout-2026-01-01T00-01-00-recover.jsonl', `${prefix}\n${recovered}\r\n`);
    const store = createMemoryCodexSessionCacheStore();
    const reads: string[] = [];
    const bounded = (maxLineBytes: number): LocalHistoryStorageService => ({
      ...storage,
      readLines: (filePath, visit, limits) => {
        reads.push(filePath);
        return storage.readLines(filePath, visit, { ...limits, maxLineBytes });
      },
    });
    // Seed a valid cache reading with the second token count missing.
    const old = await runOn(collectCodexResult, bounded(65_535), store);
    expect(old.rows[0]).toMatchObject({ tokIn: 90, tokOut: 10 });
    expect(old.warnings).toMatchObject([{ operation: 'oversizedHistoryLine', rejectedRecords: 1 }]);
    const cache = await store.open(home);
    cache?.db.exec('UPDATE codex_session_cache SET version = 32');
    expect(cache?.db.query('SELECT version FROM codex_session_cache').all()).toEqual([{ version: 32 }]);

    reads.length = 0;
    const collect = createCodexIncrementalCollector();
    const corrected = await runOn(collect({ complete: true }), bounded(65_536), store);
    expect(reads).toEqual([file]);
    expect(corrected.rows[0]).toMatchObject({ tokIn: 190, tokOut: 10 });
    expect(corrected.warnings).toEqual([]);
    expect(corrected.retiredSourceSessionIds).toEqual([]);
    expect(corrected.observations).toEqual(old.observations);
    expect((await run(readCodexSessionAnalysis(id), storage))?.projection.tokens?.total).toBe(200);
    expect(cache?.db.query('SELECT version FROM codex_session_cache').all()).toEqual([{ version: 34 }]);

    reads.length = 0;
    expect(await runOn(collectCodexResult, bounded(65_536), store)).toEqual(corrected);
    const incremental = await runOn(collect({ complete: false }), bounded(65_536), store);
    expect(comparable(incremental)).toEqual(comparable(corrected));
    expect(incremental.observations).toEqual([]);
    expect(reads).toEqual([]);
  });

  test('a compaction confirmed on append reaches the row, the cache and the detail exactly once', async () => {
    const id = 'compact';
    const name = 'rollout-2026-01-01T00-01-00-compact.jsonl';
    const response = {
      thread_id: id,
      turn_id: 'turn-compact',
      response_id: 'summary',
      usage: { input_tokens: 40, cached_input_tokens: 30, output_tokens: 7, total_tokens: 47 },
    };
    const before =
      rollout({ id, minute: 1, skill: 'alpha', total: 100 }) +
      jsonl({ timestamp: '2026-01-01T00:01:05.000Z', type: 'token_usage_record', payload: response });
    writeRollout(name, before);
    const collect = createCodexIncrementalCollector();
    const initial = await run(collect({ complete: true }), storage);
    expect(initial.rows[0]).toMatchObject({ tokIn: 90, tokCr: 0, tokOut: 10 });
    writeRollout(
      name,
      before +
        jsonl(
          { timestamp: '2026-01-01T00:01:06.000Z', type: 'compacted', payload: { compaction_response_id: 'summary' } },
          {
            timestamp: '2026-01-01T00:01:07.000Z',
            type: 'event_msg',
            payload: { type: 'task_complete', turn_id: 'turn-compact' },
          },
        ),
    );
    const updated = await run(collect({ complete: false }), storage);
    expect(updated.rows[0]).toMatchObject({ tokIn: 100, tokCr: 30, tokOut: 17, turns: 1, model: 'gpt-5.2' });
    expect((await run(collect({ complete: false }), storage)).rows).toEqual(updated.rows);
    expect((await fullCollection()).rows).toEqual(updated.rows);
    const analysis = await run(readCodexSessionAnalysis(id), storage);
    expect(analysis?.projection.tokens?.total).toBe(147);
    expect(analysis?.projection.tokens).toEqual(analysis?.detail.turns[0]?.tokens);
    expect(analysis?.projection.tokens).toEqual(analysis?.detail.phases[0]?.tokens);
  });

  test('a compaction recorded before its context agrees between the report and the detail at every append', async () => {
    const id = 'early-compact';
    const name = 'rollout-2026-01-01T00-01-00-early-compact.jsonl';
    const line = (second: number, type: string, payload: Record<string, unknown>) =>
      jsonl({ timestamp: `2026-01-01T00:02:0${second}.000Z`, type, payload });
    const pair = (second: number, turnId: string, responseId: string) =>
      line(second, 'token_usage_record', {
        thread_id: id,
        turn_id: turnId,
        response_id: responseId,
        usage: { input_tokens: 40, cached_input_tokens: 30, output_tokens: 7, total_tokens: 47 },
      }) + line(second, 'compacted', { compaction_response_id: responseId });
    const taskStart = (second: number, turnId: string) =>
      line(second, 'event_msg', {
        type: 'task_started',
        turn_id: turnId,
        started_at: Date.parse(`2026-01-01T00:02:0${second}.000Z`) / 1000,
      });
    const taskEnd = (second: number, turnId: string) =>
      line(second, 'event_msg', { type: 'task_complete', turn_id: turnId });
    const collect = createCodexIncrementalCollector();
    const expectAgreement = async (
      content: string,
      expected: { turns: number; tokenTotal: number },
      complete: boolean,
    ) => {
      writeRollout(name, content);
      const [row] = (await run(collect({ complete }), storage)).rows;
      if (!row) {
        throw new Error('Expected a row for the rollout');
      }
      expect(row).toMatchObject({ turns: expected.turns, model: 'gpt-5.2' });
      expect(row.tokIn + row.tokCr + row.tokOut).toBe(expected.tokenTotal);
      expect((await run(collect({ complete: false }), storage)).rows).toEqual([row]);
      expect((await fullCollection()).rows).toEqual([row]);
      const analysis = await run(readCodexSessionAnalysis(id), storage);
      expect(analysis?.projection.tokens?.total).toBe(expected.tokenTotal);
      expect(analysis?.detail.turns).toHaveLength(expected.turns);
      expect(analysis?.detail.turns.reduce((sum, turn) => sum + (turn.tokens?.total ?? 0), 0)).toBe(
        expected.tokenTotal,
      );
    };

    const first = rollout({ id, minute: 1, skill: 'alpha', total: 100 }) + taskEnd(0, `turn-${id}`);
    await expectAgreement(first, { turns: 1, tokenTotal: 100 }, true);
    // Read while the compaction waits for its context, then once that context is there: the same total.
    const waiting = first + taskStart(1, 'opened') + pair(2, 'opened', 'opening-summary');
    await expectAgreement(waiting, { turns: 2, tokenTotal: 147 }, false);
    const settled = waiting + line(3, 'turn_context', { turn_id: 'opened', model: 'gpt-5.2' }) + taskEnd(4, 'opened');
    await expectAgreement(settled, { turns: 2, tokenTotal: 147 }, false);
    const manual = settled + taskStart(5, 'manual') + pair(6, 'manual', 'manual-summary') + taskEnd(7, 'manual');
    await expectAgreement(manual, { turns: 3, tokenTotal: 194 }, false);
  });

  test('gives each unchanged sibling its own observations when two session ids change in one pass', async () => {
    writeRollout('rollout-a-first.jsonl', rollout({ id: 'first', minute: 1, skill: 'alpha', total: 900 }));
    writeRollout('rollout-a-second.jsonl', rollout({ id: 'second', minute: 2, skill: 'beta', total: 900 }));
    writeRollout('rollout-b-first.jsonl', rollout({ id: 'first', minute: 5, skill: 'gamma', total: 100 }));
    writeRollout('rollout-b-second.jsonl', rollout({ id: 'second', minute: 6, skill: 'delta', total: 100 }));
    const collect = createCodexIncrementalCollector();
    await run(collect({ complete: true }), storage);

    writeRollout('rollout-b-first.jsonl', rollout({ id: 'first', minute: 5, skill: 'epsilon', total: 120 }));
    writeRollout('rollout-b-second.jsonl', rollout({ id: 'second', minute: 6, skill: 'zeta', total: 120 }));
    const changed = await run(collect({ complete: false }), storage);
    const full = await fullCollection();

    expect(comparable(changed)).toEqual(comparable(full));
    expect(changed.observations).toEqual(full.observations);
    expect(observationKeys(changed)).toEqual([
      'first:exposed:alpha',
      'first:exposed:epsilon',
      'second:exposed:beta',
      'second:exposed:zeta',
    ]);
  });

  test('retries a state database whose identity moved while it was opened', async () => {
    writeRollout(
      'rollout-meta.jsonl',
      jsonl(
        { timestamp: '2026-01-01T00:00:00.000Z', type: 'session_meta', payload: { id: 'meta-thread' } },
        tokenCount('2026-01-01T00:01:00.000Z', 100),
      ),
    );
    const stateDbPath = path.join(home, '.codex', 'state_5.sqlite');
    const state = new Database(stateDbPath);
    state.exec(`
      CREATE TABLE threads (
        id TEXT PRIMARY KEY, cwd TEXT, title TEXT, first_user_message TEXT, source TEXT,
        thread_source TEXT, model TEXT, created_at INTEGER, updated_at INTEGER
      );
      CREATE TABLE thread_spawn_edges (parent_thread_id TEXT, child_thread_id TEXT);
      INSERT INTO threads (id, cwd, thread_source, model) VALUES ('meta-thread', '/work/from-state', 'user', 'gpt-5.2');
    `);
    state.close();

    let failuresLeft = 2;
    let opens = 0;
    const flaky: LocalHistoryStorageService = {
      ...storage,
      openDatabase: (dbPath) => {
        opens++;
        if (failuresLeft > 0) {
          failuresLeft--;
          return Effect.fail(
            new LocalHistoryError({
              cause: new Error('SQLite history identity changed while opening.'),
              operation: 'sqlite.identityChanged',
              path: `${dbPath}-wal`,
            }),
          );
        }
        return storage.openDatabase(dbPath);
      },
    };

    const result = await run(collectCodexResult, flaky);

    expect(opens).toBe(3);
    // The project comes from the state database: a pass that gave up would have left it empty.
    expect(result.rows[0]?.project).toBe('from-state');
    expect(result.rows[0]?.origin).toBe('human');
    expect(result.warnings).toEqual([]);
  });

  test('serves no cached reading for a rollout a symlink replaced after the listing, which the read refuses', async () => {
    const onePath = writeRollout('rollout-one.jsonl', rollout({ id: 'one', minute: 1, skill: 'alpha', total: 100 }));
    writeRollout('rollout-two.jsonl', rollout({ id: 'two', minute: 2, skill: 'beta', total: 200 }));
    const collect = createCodexIncrementalCollector();
    await run(collect({ complete: true }), storage);

    // The same file, size and mtime behind a symlink: a key that followed it would still match the entry.
    const target = path.join(home, 'elsewhere.jsonl');
    renameSync(onePath, target);
    symlinkSync(target, onePath);
    // The walk never lists a symlink; this is the listing taken the moment before the swap.
    const racing = withOverrides(storage, {
      readDir: (dirPath) =>
        storage
          .readDir(dirPath)
          .pipe(
            Effect.map((entries) =>
              entries.map((entry) => (entry.name === 'rollout-one.jsonl' ? { ...entry, isRegularFile: true } : entry)),
            ),
          ),
    });

    for (const result of [await run(collect({ complete: false }), racing), await run(collectCodexResult, racing)]) {
      expect(result.rows.map((row) => row.source?.sourceSessionId)).toEqual(['two']);
      expect(result.warnings).toEqual([
        expect.objectContaining({ operation: 'unreadableHistoryFile', path: onePath, rejectedRecords: 1 }),
      ]);
    }
  });

  test('does not read a sibling back from a cache entry older than the index', async () => {
    const cachePath = path.join(home, '.config', 'ai-usage', 'codex-session-cache.sqlite');
    writeRollout('rollout-a-first.jsonl', rollout({ id: 'shared', minute: 1, skill: 'alpha', total: 900 }));
    writeRollout('rollout-b-resumed.jsonl', rollout({ id: 'shared', minute: 5, skill: 'beta', total: 100 }));
    const collect = createCodexIncrementalCollector();
    await run(collect({ complete: true }), storage);

    // The cache cannot be written while the first rollout is re-read: the index moves on, the
    // cache entry keeps the older parse.
    chmodSync(cachePath, 0o444);
    writeRollout('rollout-a-first.jsonl', rollout({ id: 'shared', minute: 1, skill: 'gamma', total: 950 }));
    const firstChange = await run(collect({ complete: false }), storage);
    chmodSync(cachePath, 0o644);
    expect(observationKeys(firstChange)).toEqual(['shared:exposed:beta', 'shared:exposed:gamma']);

    writeRollout('rollout-b-resumed.jsonl', rollout({ id: 'shared', minute: 5, skill: 'delta', total: 120 }));
    const secondChange = await run(collect({ complete: false }), storage);
    const full = await fullCollection();

    expect(observationKeys(full)).toEqual(['shared:exposed:delta', 'shared:exposed:gamma']);
    expect(observationKeys(secondChange)).toEqual(observationKeys(full));
    expect(comparable(secondChange)).toEqual(comparable(full));
  });

  const cacheDirectory = () => path.join(home, '.config', 'ai-usage');
  const cacheWarnings = (result: CodexCollectionResult) =>
    result.warnings.filter((warning) => warning.operation.startsWith('collectionCache.'));
  /** The rows of the same history with a healthy cache. */
  const healthyRows = async () => (await runOn(collectCodexResult, storage, createMemoryCodexSessionCacheStore())).rows;
  /** Moves the cache folder aside and puts a symlink to an empty directory in its place; returns that directory. */
  const symlinkCacheDirectory = () => {
    const target = path.join(home, 'elsewhere-directory');
    mkdirSync(target);
    rmSync(cacheDirectory(), { force: true, recursive: true });
    mkdirSync(path.dirname(cacheDirectory()), { recursive: true });
    symlinkSync(target, cacheDirectory());
    return target;
  };

  test.each([
    [
      'cache file',
      () => symlinkSync(path.join(home, 'elsewhere.sqlite'), path.join(cacheDirectory(), 'codex-session-cache.sqlite')),
    ],
    ['cache folder', () => symlinkCacheDirectory()],
  ] as const)('a cold pass whose %s is a symlink warns once that it could not read the cache', async (_, refuse) => {
    writeRollout('rollout-one.jsonl', rollout({ id: 'one', minute: 1, skill: 'alpha', total: 100 }));
    writeRollout('rollout-two.jsonl', rollout({ id: 'two', minute: 2, skill: 'beta', total: 200 }));
    mkdirSync(cacheDirectory(), { recursive: true });
    refuse();

    const result = await run(collectCodexResult, storage);
    expect(result.rows).toEqual(await healthyRows());
    expect(cacheWarnings(result)).toEqual([
      expect.objectContaining({ harness: 'codex', operation: 'collectionCache.unreadable' }),
    ]);
  });

  test.each([
    [
      'cache file',
      () => symlinkSync(path.join(home, 'elsewhere.sqlite'), path.join(cacheDirectory(), 'codex-session-cache.sqlite')),
    ],
    ['cache folder', () => symlinkCacheDirectory()],
  ] as const)(
    'a pass that lists no rollout says nothing about a refused %s; one rollout makes it warn',
    async (_, refuse) => {
      // The sessions directory exists and is empty: no history to read again, so no cost to state.
      mkdirSync(cacheDirectory(), { recursive: true });
      refuse();
      const collect = createCodexIncrementalCollector();
      for (const result of [await run(collectCodexResult, storage), await run(collect({ complete: true }), storage)]) {
        expect(result.rows).toEqual([]);
        expect(result.warnings).toEqual([]);
      }

      writeRollout('rollout-one.jsonl', rollout({ id: 'one', minute: 1, skill: 'alpha', total: 100 }));
      const listed = await run(collectCodexResult, storage);
      expect(listed.rows).toHaveLength(1);
      expect(cacheWarnings(listed)).toEqual([
        expect.objectContaining({ harness: 'codex', operation: 'collectionCache.unreadable' }),
      ]);
    },
  );

  test('a cold or incremental pass that opens the cache but cannot write it warns once that it could not save it', async () => {
    const cachePath = path.join(cacheDirectory(), 'codex-session-cache.sqlite');
    writeRollout('rollout-one.jsonl', rollout({ id: 'one', minute: 1, skill: 'alpha', total: 100 }));
    const collect = createCodexIncrementalCollector();
    expect(cacheWarnings(await run(collect({ complete: true }), storage))).toEqual([]);

    // The cache database opened read-only: the load reads it, the write is refused.
    const readOnly: CodexSessionCacheStoreService = {
      open: () => {
        const db = new Database(cachePath, { readonly: true });
        return Promise.resolve({ db: db as CodexSessionCacheConnection['db'], release: () => db.close() });
      },
    };
    writeRollout('rollout-two.jsonl', rollout({ id: 'two', minute: 2, skill: 'beta', total: 200 }));
    for (const result of [
      await runOn(collectCodexResult, storage, readOnly),
      await runOn(collect({ complete: false }), storage, readOnly),
    ]) {
      expect(result.rows).toEqual(await healthyRows());
      expect(cacheWarnings(result)).toEqual([
        expect.objectContaining({ harness: 'codex', operation: 'collectionCache.unwritable' }),
      ]);
    }
  });

  test('an incremental pass whose cache folder became a symlink warns once that it could not save the cache', async () => {
    writeRollout('rollout-one.jsonl', rollout({ id: 'one', minute: 1, skill: 'alpha', total: 100 }));
    writeRollout('rollout-two.jsonl', rollout({ id: 'two', minute: 2, skill: 'beta', total: 200 }));
    const collect = createCodexIncrementalCollector();
    expect(cacheWarnings(await run(collect({ complete: true }), storage))).toEqual([]);

    const target = symlinkCacheDirectory();
    writeRollout('rollout-two.jsonl', rollout({ id: 'two', minute: 2, skill: 'beta', total: 250 }));
    const changed = await run(collect({ complete: false }), storage);
    expect(changed.rows).toEqual(await healthyRows());
    expect(cacheWarnings(changed)).toEqual([
      expect.objectContaining({ harness: 'codex', operation: 'collectionCache.unwritable' }),
    ]);
    expect(readdirSync(target)).toEqual([]);

    // A pass that touches no cache says nothing about it.
    expect(cacheWarnings(await run(collect({ complete: false }), storage))).toEqual([]);
  });

  test('an incremental pass refused for a sibling it cannot read back, redone in full, still warns once', async () => {
    writeRollout('rollout-a-first.jsonl', rollout({ id: 'shared', minute: 1, skill: 'alpha', total: 900 }));
    writeRollout('rollout-b-resumed.jsonl', rollout({ id: 'shared', minute: 5, skill: 'beta', total: 100 }));
    const collect = createCodexIncrementalCollector();
    await run(collect({ complete: true }), storage);

    symlinkCacheDirectory();
    writeRollout('rollout-a-first.jsonl', rollout({ id: 'shared', minute: 1, skill: 'gamma', total: 950 }));
    const changed = await run(collect({ complete: false }), storage);
    expect(changed.rows).toEqual(await healthyRows());
    expect(observationKeys(changed)).toEqual(['shared:exposed:beta', 'shared:exposed:gamma']);
    // The full pass that answered could not read the cache either: its value is the one returned.
    expect(cacheWarnings(changed)).toEqual([
      expect.objectContaining({ harness: 'codex', operation: 'collectionCache.unreadable' }),
    ]);
  });

  const writeStateDatabase = () => {
    const state = new Database(path.join(home, '.codex', 'state_5.sqlite'));
    state.exec(`
      CREATE TABLE threads (
        id TEXT PRIMARY KEY, cwd TEXT, title TEXT, first_user_message TEXT, source TEXT,
        thread_source TEXT, model TEXT, created_at INTEGER, updated_at INTEGER
      );
      CREATE TABLE thread_spawn_edges (parent_thread_id TEXT, child_thread_id TEXT);
      INSERT INTO threads (id, cwd, thread_source, model) VALUES ('meta-thread', '/work/from-state', 'user', 'gpt-5.2');
    `);
    state.close();
  };

  test('reports a state database that stayed unreadable after its retries instead of dropping its metadata silently', async () => {
    writeRollout(
      'rollout-meta.jsonl',
      jsonl(
        { timestamp: '2026-01-01T00:00:00.000Z', type: 'session_meta', payload: { id: 'meta-thread' } },
        tokenCount('2026-01-01T00:01:00.000Z', 100),
      ),
    );
    writeStateDatabase();
    let opens = 0;
    const moving: LocalHistoryStorageService = {
      ...storage,
      openDatabase: (dbPath) => {
        opens++;
        return Effect.fail(
          new LocalHistoryError({
            cause: new Error('SQLite history identity changed while opening.'),
            operation: 'sqlite.identityChanged',
            path: `${dbPath}-wal`,
          }),
        );
      },
    };

    const result = await run(collectCodexResult, moving);

    expect(opens).toBe(3);
    // The session is still collected, without what the database would have added.
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]?.project).not.toBe('from-state');
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toMatchObject({ harness: 'codex', operation: 'codex.threadMetadata' });
    expect(result.warnings[0]?.message).toContain('identity changed');
  });

  test('reports a state database it cannot query, without retrying', async () => {
    writeRollout(
      'rollout-meta.jsonl',
      jsonl(
        { timestamp: '2026-01-01T00:00:00.000Z', type: 'session_meta', payload: { id: 'meta-thread' } },
        tokenCount('2026-01-01T00:01:00.000Z', 100),
      ),
    );
    // A database without the tables the collector reads, as after a Codex schema change.
    const state = new Database(path.join(home, '.codex', 'state_5.sqlite'));
    state.exec('CREATE TABLE unrelated (id TEXT)');
    state.close();
    let opens = 0;
    const counting: LocalHistoryStorageService = {
      ...storage,
      openDatabase: (dbPath) => {
        opens++;
        return storage.openDatabase(dbPath);
      },
    };

    const result = await run(collectCodexResult, counting);
    const incremental = await run(createCodexIncrementalCollector()({ complete: true }), counting);

    expect(opens).toBe(2);
    expect(result.rows).toHaveLength(1);
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toMatchObject({ harness: 'codex', operation: 'codex.threadMetadata' });
    expect(incremental.warnings).toEqual(result.warnings);
  });
});

/**
 * The incremental collector's cases that needed a temporary real home only because the Codex cache was off under
 * the memory storage (plan 146 packet F): the same cases on `TestMemoryStorage` with the memory cache adapter.
 */
describe('incremental Codex collection on the memory storage', () => {
  const sessionsDirectory = '.codex/sessions/2026';
  let storage: TestMemoryStorage;
  let store: CodexSessionCacheStoreService;
  let stamp = 1_800_000_000_000;

  const runCached = <A, E>(effect: Effect.Effect<A, E, LocalHistoryStorage>, through: LocalHistoryStorageService) =>
    runOn(effect, through, store);

  /** Gives a fixture a distinct mtime, as a write on disk does. */
  const touch = (relativePath: string) => {
    stamp += 10_000;
    storage.setMtime(relativePath, stamp);
  };

  /** Writes a rollout with a distinct mtime; returns its path under the home. */
  const writeRollout = (name: string, content: string) => {
    const relativePath = `${sessionsDirectory}/${name}`;
    storage.writeText(relativePath, content);
    touch(relativePath);
    return relativePath;
  };

  /** What a collector with no index returns for the current files. */
  const fullCollection = () => runCached(collectCodexResult, storage);

  beforeEach(() => {
    storage = new TestMemoryStorage();
    store = createMemoryCodexSessionCacheStore();
  });

  test('emits one row for a session id two rollouts share, the copy with the larger counter', async () => {
    writeRollout('rollout-a-first.jsonl', rollout({ id: 'shared', minute: 1, skill: 'alpha', total: 900 }));
    writeRollout('rollout-b-resumed.jsonl', rollout({ id: 'shared', minute: 5, skill: 'beta', total: 100 }));
    writeRollout('rollout-c-other.jsonl', rollout({ id: 'other', minute: 3, skill: 'alpha', total: 50 }));

    const first = await fullCollection();
    const second = await fullCollection();

    expect(first.rows.map((row) => row.source?.sourceSessionId).sort()).toEqual(['other', 'shared']);
    // The copy with the larger cumulative counter, here the earlier rollout (plan 146 C1; before it
    // the later one in session order, 90 tokens in).
    expect(first.rows.find((row) => row.source?.sourceSessionId === 'shared')?.tokIn).toBe(890);
    expect(second.rows).toEqual(first.rows);
  });

  test('returns the full collection on a complete pass and nothing new on an unchanged one', async () => {
    writeRollout('rollout-one.jsonl', rollout({ id: 'one', minute: 1, skill: 'alpha', total: 100 }));
    writeRollout('rollout-two.jsonl', rollout({ id: 'two', minute: 2, skill: 'beta', total: 200 }));
    const collect = createCodexIncrementalCollector();

    const complete = await runCached(collect({ complete: true }), storage);
    const full = await fullCollection();
    expect(complete).toEqual(full);
    expect(observationKeys(complete)).toEqual(['one:exposed:alpha', 'two:exposed:beta']);

    const unchanged = await runCached(collect({ complete: false }), storage);
    expect(unchanged.observationScope).toBe('changed');
    expect(unchanged.observations).toEqual([]);
    expect(comparable(unchanged)).toEqual(comparable(full));
  });

  test('re-reads one changed rollout and returns only its observations', async () => {
    writeRollout('rollout-one.jsonl', rollout({ id: 'one', minute: 1, skill: 'alpha', total: 100 }));
    writeRollout('rollout-two.jsonl', rollout({ id: 'two', minute: 2, skill: 'beta', total: 200 }));
    const collect = createCodexIncrementalCollector();
    await runCached(collect({ complete: true }), storage);

    writeRollout('rollout-two.jsonl', rollout({ id: 'two', minute: 2, skill: 'gamma', total: 500 }));
    const changed = await runCached(collect({ complete: false }), storage);
    const full = await fullCollection();

    expect(comparable(changed)).toEqual(comparable(full));
    expect(changed.rows.find((row) => row.source?.sourceSessionId === 'two')?.tokIn).toBe(490);
    expect(observationKeys(changed)).toEqual(['two:exposed:gamma']);
  });

  test('matches a full collection after rollouts are added, rewritten and deleted over several passes', async () => {
    writeRollout('rollout-one.jsonl', rollout({ id: 'one', minute: 1, skill: 'alpha', total: 100 }));
    writeRollout('rollout-two.jsonl', rollout({ id: 'two', minute: 2, skill: 'beta', total: 200 }));
    const collect = createCodexIncrementalCollector();
    await runCached(collect({ complete: true }), storage);

    const steps: (() => void)[] = [
      () => writeRollout('rollout-three.jsonl', rollout({ id: 'three', minute: 3, skill: 'alpha', total: 300 })),
      () => writeRollout('rollout-one.jsonl', rollout({ id: 'one', minute: 1, skill: 'alpha', total: 150 })),
      () => storage.remove(`${sessionsDirectory}/rollout-two.jsonl`),
      () => undefined,
      () => writeRollout('rollout-three.jsonl', rollout({ id: 'three', minute: 3, skill: 'delta', total: 900 })),
    ];
    for (const step of steps) {
      step();
      const incremental = await runCached(collect({ complete: false }), storage);
      expect(comparable(incremental)).toEqual(comparable(await fullCollection()));
    }

    const final = await runCached(collect({ complete: false }), storage);
    expect(final.rows.map((row) => row.source?.sourceSessionId).sort()).toEqual(['one', 'three']);
    // A complete pass still returns every observation, whatever earlier passes left out.
    const complete = await runCached(collect({ complete: true }), storage);
    expect(complete).toEqual(await fullCollection());
    expect(observationKeys(complete)).toEqual(['one:exposed:alpha', 'three:exposed:delta']);
  });

  test('re-reads a rollout whose stat changed, and drops the entry of a deleted one from the cache', async () => {
    const onePath = writeRollout('rollout-one.jsonl', rollout({ id: 'one', minute: 1, skill: 'alpha', total: 100 }));
    writeRollout('rollout-two.jsonl', rollout({ id: 'two', minute: 2, skill: 'beta', total: 200 }));
    const collect = createCodexIncrementalCollector();
    await runCached(collect({ complete: true }), storage);

    // Same bytes, new mtime: the stat key no longer matches, so the rollout is read again.
    touch(onePath);
    const touched = await runCached(collect({ complete: false }), storage);
    expect(observationKeys(touched)).toEqual(['one:exposed:alpha']);

    storage.remove(`${sessionsDirectory}/rollout-two.jsonl`);
    const afterDelete = await runCached(collect({ complete: false }), storage);
    expect(afterDelete.rows.map((row) => row.source?.sourceSessionId)).toEqual(['one']);
    const cached = (await store.open(storage.home))?.db.query('SELECT file_path FROM codex_session_cache').all() as {
      file_path: string;
    }[];
    expect(cached.map((row) => path.basename(row.file_path))).toEqual(['rollout-one.jsonl']);
  });

  test('returns the observations of every rollout sharing the id of a changed one', async () => {
    writeRollout('rollout-a-first.jsonl', rollout({ id: 'shared', minute: 1, skill: 'alpha', total: 900 }));
    writeRollout('rollout-b-resumed.jsonl', rollout({ id: 'shared', minute: 5, skill: 'beta', total: 100 }));
    const collect = createCodexIncrementalCollector();
    await runCached(collect({ complete: true }), storage);

    writeRollout('rollout-b-resumed.jsonl', rollout({ id: 'shared', minute: 5, skill: 'gamma', total: 120 }));
    const changed = await runCached(collect({ complete: false }), storage);
    const full = await fullCollection();

    expect(comparable(changed)).toEqual(comparable(full));
    // Both copies' observations, deduplicated in the same order as a full pass.
    expect(changed.observations).toEqual(full.observations);
  });

  test('emits the same copy of a shared session id on complete, incremental and repeated passes', async () => {
    writeRollout('rollout-a-first.jsonl', rollout({ id: 'shared', minute: 1, skill: 'alpha', total: 900 }));
    writeRollout('rollout-b-resumed.jsonl', rollout({ id: 'shared', minute: 5, skill: 'beta', total: 100 }));
    const collect = createCodexIncrementalCollector();
    const sharedTokIn = (result: CodexCollectionResult) =>
      result.rows.find((row) => row.source?.sourceSessionId === 'shared')?.tokIn;

    const complete = await runCached(collect({ complete: true }), storage);
    expect(sharedTokIn(complete)).toBe(890);
    expect(comparable(await runCached(collect({ complete: false }), storage))).toEqual(comparable(complete));

    // Each step changes one copy only, so the incremental pass reads that copy and takes the other
    // from its index; the kept copy follows the counters, never which rollout was read.
    const steps: { readonly expected: number; readonly write: () => void }[] = [
      {
        expected: 940,
        write: () =>
          writeRollout('rollout-b-resumed.jsonl', rollout({ id: 'shared', minute: 5, skill: 'beta', total: 950 })),
      },
      {
        expected: 890,
        write: () =>
          writeRollout('rollout-b-resumed.jsonl', rollout({ id: 'shared', minute: 5, skill: 'beta', total: 100 })),
      },
      // Equal counters: the later rollout name, whichever copy changed.
      {
        expected: 90,
        write: () =>
          writeRollout('rollout-a-first.jsonl', rollout({ id: 'shared', minute: 1, skill: 'gamma', total: 100 })),
      },
      { expected: 90, write: () => undefined },
    ];
    for (const step of steps) {
      step.write();
      const incremental = await runCached(collect({ complete: false }), storage);
      const repeated = await runCached(collect({ complete: false }), storage);
      const full = await fullCollection();
      expect(comparable(incremental)).toEqual(comparable(full));
      expect(comparable(repeated)).toEqual(comparable(full));
      expect(sharedTokIn(full)).toBe(step.expected);
    }
  });

  test('keeps a separate index per collector', async () => {
    writeRollout('rollout-one.jsonl', rollout({ id: 'one', minute: 1, skill: 'alpha', total: 100 }));
    const first = createCodexIncrementalCollector();
    await runCached(first({ complete: true }), storage);

    // A collector that never completed a pass has no index to answer from: it returns everything.
    const second = createCodexIncrementalCollector();
    const cold = await runCached(second({ complete: false }), storage);
    expect(cold.observationScope).toBeUndefined();
    expect(observationKeys(cold)).toEqual(['one:exposed:alpha']);
  });

  /** A storage whose reads of the named rollouts fail, as a truncated archive does. */
  const withUnreadable = (unreadable: Set<string>): LocalHistoryStorageService =>
    withOverrides(storage, {
      readLines: (filePath, visit, limits) =>
        unreadable.has(path.basename(filePath))
          ? Effect.fail(
              new LocalHistoryError({ cause: new Error('fixture'), operation: 'readLines.decompress', path: filePath }),
            )
          : storage.readLines(filePath, visit, limits),
    });

  test('returns the remaining copy of an observation when the rollout sharing its session id is deleted', async () => {
    // Both rollouts expose the same skill under one session id: one observation identity, two
    // dates. The earlier rollout wins it; once that rollout is gone, the other one's copy is the
    // observation, although its own file never changed.
    const earlier = writeRollout(
      'rollout-a-first.jsonl',
      rollout({ id: 'shared', minute: 1, skill: 'alpha', total: 900 }),
    );
    writeRollout('rollout-b-resumed.jsonl', rollout({ id: 'shared', minute: 5, skill: 'alpha', total: 100 }));
    const collect = createCodexIncrementalCollector();
    const before = await runCached(collect({ complete: true }), storage);
    expect(before.observations.map((observation) => observation.observedAt)).toEqual(['2026-01-01T00:01:01.000Z']);

    storage.remove(earlier);
    const afterDelete = await runCached(collect({ complete: false }), storage);
    const full = await fullCollection();

    expect(full.observations.map((observation) => observation.observedAt)).toEqual(['2026-01-01T00:05:01.000Z']);
    expect(afterDelete.observations).toEqual(full.observations);
    expect(comparable(afterDelete)).toEqual(comparable(full));
  });

  test('returns the remaining copy of an observation when the rollout sharing its session id becomes unreadable', async () => {
    const earlier = writeRollout(
      'rollout-a-first.jsonl',
      rollout({ id: 'shared', minute: 1, skill: 'alpha', total: 900 }),
    );
    writeRollout('rollout-b-resumed.jsonl', rollout({ id: 'shared', minute: 5, skill: 'alpha', total: 100 }));
    const collect = createCodexIncrementalCollector();
    await runCached(collect({ complete: true }), storage);

    touch(earlier);
    const broken = withUnreadable(new Set(['rollout-a-first.jsonl']));
    const incremental = await runCached(collect({ complete: false }), broken);
    const full = await runCached(collectCodexResult, broken);

    expect(full.observations.map((observation) => observation.observedAt)).toEqual(['2026-01-01T00:05:01.000Z']);
    expect(incremental.observations).toEqual(full.observations);
    expect(comparable(incremental)).toEqual(comparable(full));
  });

  test('keeps the index equal to a full collection while a rollout is unreadable and after it reads again', async () => {
    const onePath = writeRollout('rollout-one.jsonl', rollout({ id: 'one', minute: 1, skill: 'alpha', total: 100 }));
    writeRollout('rollout-two.jsonl', rollout({ id: 'two', minute: 2, skill: 'beta', total: 200 }));
    const collect = createCodexIncrementalCollector();
    await runCached(collect({ complete: true }), storage);

    touch(onePath);
    const broken = withUnreadable(new Set(['rollout-one.jsonl']));
    const whileBroken = await runCached(collect({ complete: false }), broken);
    const fullWhileBroken = await runCached(collectCodexResult, broken);
    expect(whileBroken.rows.map((row) => row.source?.sourceSessionId)).toEqual(['two']);
    expect(whileBroken.warnings.map((warning) => warning.operation)).toContain('unreadableHistoryFile');
    expect(comparable(whileBroken)).toEqual(comparable(fullWhileBroken));
    // Still unreadable on the next pass: it is tried again, not served from an older parse.
    expect(comparable(await runCached(collect({ complete: false }), broken))).toEqual(comparable(fullWhileBroken));

    const readable = await runCached(collect({ complete: false }), storage);
    expect(comparable(readable)).toEqual(comparable(await fullCollection()));
    expect(observationKeys(readable)).toEqual(['one:exposed:alpha']);
  });

  test('reads a rollout again after a pass found it unreadable, even once it is back at the key its index entry had', async () => {
    const onePath = writeRollout('rollout-one.jsonl', rollout({ id: 'one', minute: 1, skill: 'alpha', total: 100 }));
    const indexedMtime = stamp;
    writeRollout('rollout-two.jsonl', rollout({ id: 'two', minute: 2, skill: 'beta', total: 200 }));
    const collect = createCodexIncrementalCollector();
    await runCached(collect({ complete: true }), storage);

    touch(onePath);
    await runCached(collect({ complete: false }), withUnreadable(new Set(['rollout-one.jsonl'])));

    // The unreadable pass dropped the index entry: a key that matches it again is not a reason to trust it.
    storage.setMtime(onePath, indexedMtime);
    const reads: string[] = [];
    const recording = withOverrides(storage, {
      readLines: (filePath, visit, limits) => {
        reads.push(path.basename(filePath));
        return storage.readLines(filePath, visit, limits);
      },
    });
    const back = await runCached(collect({ complete: false }), recording);
    expect(reads).toEqual(['rollout-one.jsonl']);
    expect(comparable(back)).toEqual(comparable(await fullCollection()));
    expect(observationKeys(back)).toEqual(['one:exposed:alpha']);
  });

  test('matches a full collection while the archived directory cannot be walked and once it can again', async () => {
    // An archived rollout and an active one share a session id and expose one skill: one
    // observation identity, two copies. In session order the archived copy wins it.
    const archivedDirectory = path.join(storage.home, '.codex', 'archived_sessions');
    const archivedPath = '.codex/archived_sessions/rollout-a-archived.jsonl';
    storage.writeText(archivedPath, rollout({ id: 'shared', minute: 1, skill: 'alpha', total: 900 }));
    touch(archivedPath);
    writeRollout('rollout-b-resumed.jsonl', rollout({ id: 'shared', minute: 5, skill: 'alpha', total: 100 }));
    const collect = createCodexIncrementalCollector();
    const before = await runCached(collect({ complete: true }), storage);
    expect(before.observations.map((observation) => observation.observedAt)).toEqual(['2026-01-01T00:01:01.000Z']);

    const unwalkable = withOverrides(storage, {
      readDir: (dirPath) =>
        dirPath === archivedDirectory
          ? Effect.fail(new LocalHistoryError({ cause: new Error('fixture'), operation: 'readDir', path: dirPath }))
          : storage.readDir(dirPath),
    });
    const whileUnlisted = await runCached(collect({ complete: false }), unwalkable);
    const fullWhileUnlisted = await runCached(collectCodexResult, unwalkable);
    expect(whileUnlisted.warnings.map((warning) => warning.operation)).toEqual(['unlistedHistoryDirectory']);
    expect(whileUnlisted.observations).toEqual(fullWhileUnlisted.observations);
    expect(comparable(whileUnlisted)).toEqual(comparable(fullWhileUnlisted));

    // The resumed thread re-emits the observation later while the archive is still unlisted.
    writeRollout('rollout-b-resumed.jsonl', rollout({ id: 'shared', minute: 6, skill: 'alpha', total: 120 }));
    const changedWhileUnlisted = await runCached(collect({ complete: false }), unwalkable);
    const fullAfterChange = await runCached(collectCodexResult, unwalkable);
    expect(fullAfterChange.observations.map((observation) => observation.observedAt)).toEqual([
      '2026-01-01T00:06:01.000Z',
    ]);
    expect(changedWhileUnlisted.observations).toEqual(fullAfterChange.observations);
    expect(comparable(changedWhileUnlisted)).toEqual(comparable(fullAfterChange));

    // The archive lists again, unchanged: its copy wins the identity back, as in a full pass.
    const recovered = await runCached(collect({ complete: false }), storage);
    const full = await fullCollection();
    expect(full.observations.map((observation) => observation.observedAt)).toEqual(['2026-01-01T00:01:01.000Z']);
    expect(recovered.observations).toEqual(full.observations);
    expect(comparable(recovered)).toEqual(comparable(full));

    // With every directory walked again, the next pass answers from the index once more.
    const unchanged = await runCached(collect({ complete: false }), storage);
    expect(unchanged.observationScope).toBe('changed');
    expect(unchanged.observations).toEqual([]);
    expect(comparable(unchanged)).toEqual(comparable(full));
  });

  test('falls back to a complete pass when the cache no longer holds a sibling it needs', async () => {
    writeRollout('rollout-a-first.jsonl', rollout({ id: 'shared', minute: 1, skill: 'alpha', total: 900 }));
    writeRollout('rollout-b-resumed.jsonl', rollout({ id: 'shared', minute: 5, skill: 'beta', total: 100 }));
    writeRollout('rollout-c-other.jsonl', rollout({ id: 'other', minute: 3, skill: 'delta', total: 50 }));
    const collect = createCodexIncrementalCollector();
    await runCached(collect({ complete: true }), storage);
    (await store.open(storage.home))?.db
      .query("DELETE FROM codex_session_cache WHERE file_path LIKE '%rollout-a-first.jsonl'")
      .run();

    writeRollout('rollout-b-resumed.jsonl', rollout({ id: 'shared', minute: 5, skill: 'gamma', total: 120 }));
    const changed = await runCached(collect({ complete: false }), storage);

    // Every observation, as a complete pass returns them: nothing was guessed for the sibling.
    expect(changed.observationScope).toBeUndefined();
    expect(changed).toEqual(await fullCollection());
  });

  test('uses the index up to the observation bound of one import and not one observation above it', async () => {
    writeRollout('rollout-one.jsonl', rollout({ id: 'one', minute: 1, skill: 'alpha', total: 100 }));
    writeRollout('rollout-two.jsonl', rollout({ id: 'two', minute: 2, skill: 'beta', total: 200 }));

    // Two observations against a bound of two: the index answers.
    const atBound = createCodexIncrementalCollector({ maximumObservations: 2 });
    await runCached(atBound({ complete: true }), storage);
    const unchanged = await runCached(atBound({ complete: false }), storage);
    expect(unchanged.observationScope).toBe('changed');
    expect(unchanged.observations).toEqual([]);

    // Against a bound of one, every pass returns every observation, as a one-shot collection does.
    const aboveBound = createCodexIncrementalCollector({ maximumObservations: 1 });
    await runCached(aboveBound({ complete: true }), storage);
    const everyPass = await runCached(aboveBound({ complete: false }), storage);
    expect(everyPass.observationScope).toBeUndefined();
    expect(everyPass).toEqual(await fullCollection());

    // A new rollout takes the first collector one above its bound: that pass and the following
    // ones return everything.
    writeRollout('rollout-three.jsonl', rollout({ id: 'three', minute: 3, skill: 'gamma', total: 300 }));
    const crossing = await runCached(atBound({ complete: false }), storage);
    expect(crossing.observationScope).toBeUndefined();
    expect(crossing).toEqual(await fullCollection());
    const afterCrossing = await runCached(atBound({ complete: false }), storage);
    expect(afterCrossing.observationScope).toBeUndefined();
    expect(observationKeys(afterCrossing)).toEqual(['one:exposed:alpha', 'three:exposed:gamma', 'two:exposed:beta']);
  });
});

describe('Codex sessions read as values: rows, cache and detail through every pass (plan 146 C2)', () => {
  let home: string;
  let storage: LocalHistoryStorageService;
  let stamp = 1_800_000_000;
  const model = 'gpt-5.6-sol';

  /** One rollout: its session_meta, an optional skill catalogue, one native turn per cumulative total, then `after`. */
  const valueRollout = (input: {
    readonly after?: readonly unknown[];
    readonly id: string;
    readonly meta?: Record<string, unknown>;
    readonly minute: number;
    readonly model?: string;
    readonly skill?: string;
    readonly totals: readonly number[];
  }) => {
    const at = (second: number) =>
      `2026-01-01T00:${String(input.minute).padStart(2, '0')}:${String(second).padStart(2, '0')}.000Z`;
    const catalogue = input.skill
      ? [
          {
            timestamp: at(0),
            type: 'response_item',
            payload: {
              type: 'message',
              id: `msg-${input.id}-${input.skill}`,
              role: 'developer',
              content: [
                {
                  type: 'input_text',
                  text: `### Available skills\n- ${input.skill}: A skill. (file: /home/test/.agents/skills/${input.skill}/SKILL.md)`,
                },
              ],
            },
          },
        ]
      : [];
    const turns = input.totals.flatMap((total, index) => {
      const turnId = `${input.id}-turn-${index + 1}`;
      const second = 1 + index * 10;
      return [
        { timestamp: at(second), type: 'event_msg', payload: { type: 'task_started', turn_id: turnId } },
        { timestamp: at(second + 1), type: 'turn_context', payload: { model: input.model ?? model, turn_id: turnId } },
        {
          timestamp: at(second + 2),
          type: 'event_msg',
          payload: {
            type: 'token_count',
            info: {
              total_token_usage: {
                total_tokens: total,
                input_tokens: total * 0.8,
                cached_input_tokens: total * 0.4,
                output_tokens: total * 0.2,
              },
            },
          },
        },
        { timestamp: at(second + 3), type: 'event_msg', payload: { type: 'task_complete', turn_id: turnId } },
      ];
    });
    return jsonl(
      { timestamp: at(0), type: 'session_meta', payload: { id: input.id, cwd: '/work/values', ...input.meta } },
      ...catalogue,
      ...turns,
      ...(input.after ?? []),
    );
  };

  /** Writes under `.codex` with a distinct mtime, so a rewrite is never hidden by timestamp resolution. */
  const write = (relativePath: string, content: string | Uint8Array) => {
    const filePath = path.join(home, '.codex', relativePath);
    mkdirSync(path.dirname(filePath), { recursive: true });
    writeFileSync(filePath, content);
    stamp += 10;
    utimesSync(filePath, stamp, stamp);
  };

  const day = 'sessions/2026/01/01';
  const forkedChild = () => {
    const written = '2026-01-01T00:03:00.000Z';
    const usage = (total: number) => ({
      total_tokens: total,
      input_tokens: total * 0.8,
      cached_input_tokens: total * 0.4,
      output_tokens: total * 0.2,
    });
    const event = (type: string, payload: Record<string, unknown>, timestamp = written) => ({
      timestamp,
      type,
      payload,
    });
    return jsonl(
      event('session_meta', {
        id: 'fork-child',
        timestamp: '2026-01-01T00:02:59.000Z',
        cwd: '/work/values',
        forked_from_id: 'fork-parent',
        source: { subagent: { thread_spawn: { parent_thread_id: 'fork-parent', agent_nickname: 'Scout' } } },
        thread_source: 'subagent',
      }),
      event('event_msg', { type: 'task_started', turn_id: 'fork-parent-turn-1' }),
      event('turn_context', { model, turn_id: 'fork-parent-turn-1' }),
      event('event_msg', {
        type: 'token_count',
        info: { total_token_usage: usage(300), last_token_usage: usage(300) },
      }),
      event('event_msg', { type: 'task_complete', turn_id: 'fork-parent-turn-1' }),
      event('event_msg', { type: 'task_started', turn_id: 'fork-child-turn', started_at: 1_767_225_790 }, written),
      event('turn_context', { model, turn_id: 'fork-child-turn' }, '2026-01-01T00:03:11.000Z'),
      event(
        'event_msg',
        { type: 'token_count', info: { total_token_usage: usage(360), last_token_usage: usage(60) } },
        '2026-01-01T00:03:12.000Z',
      ),
      event(
        'event_msg',
        { type: 'task_complete', turn_id: 'fork-child-turn', started_at: 1_767_225_790, completed_at: 1_767_225_793 },
        '2026-01-01T00:03:13.000Z',
      ),
    );
  };

  /**
   * The state database: a child only it links to its root, with the model, first prompt, nickname and
   * parent its rollout does not carry (the rollout names the model `codex`).
   */
  const writeStateDatabase = () => {
    const state = new Database(path.join(home, '.codex', 'state_5.sqlite'));
    try {
      state.exec(`
        CREATE TABLE threads (
          id TEXT PRIMARY KEY, cwd TEXT, title TEXT, first_user_message TEXT, source TEXT,
          thread_source TEXT, model TEXT, created_at INTEGER, updated_at INTEGER
        );
        CREATE TABLE thread_spawn_edges (parent_thread_id TEXT, child_thread_id TEXT);
      `);
      const insertThread = state.query(`
        INSERT INTO threads (id, cwd, title, first_user_message, source, thread_source, model, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      insertThread.run(
        'state-root',
        '/work/values',
        'State root',
        'Run the campaign',
        'vscode',
        null,
        model,
        null,
        null,
      );
      insertThread.run(
        'state-child',
        '/work/values',
        'State child',
        'Handle the child task',
        JSON.stringify({ subagent: { thread_spawn: { agent_nickname: 'state-agent' } } }),
        'subagent',
        'gpt-5.9-state',
        null,
        null,
      );
      state
        .query('INSERT INTO thread_spawn_edges (parent_thread_id, child_thread_id) VALUES (?, ?)')
        .run('state-root', 'state-child');
    } finally {
      state.close();
    }
  };

  const removeStateChild = () => {
    const state = new Database(path.join(home, '.codex', 'state_5.sqlite'));
    try {
      state.exec("DELETE FROM threads WHERE id = 'state-child'; DELETE FROM thread_spawn_edges;");
    } finally {
      state.close();
    }
  };

  const writeChildWithCompaction = () => {
    const at = (second: number) => new Date(Date.UTC(2026, 0, 1, 0, 2, second)).toISOString();
    const usage = (input: number) => ({
      total_tokens: input,
      input_tokens: input,
      cached_input_tokens: 0,
      output_tokens: 0,
    });
    write(
      `${day}/rollout-state-child.jsonl`,
      jsonl(
        { timestamp: at(0), type: 'session_meta', payload: { id: 'state-child' } },
        {
          timestamp: at(1),
          type: 'event_msg',
          payload: { type: 'token_count', info: { total_token_usage: usage(100), last_token_usage: usage(10) } },
        },
        { timestamp: at(2), type: 'event_msg', payload: { type: 'task_started', turn_id: 'local' } },
        { timestamp: at(3), type: 'turn_context', payload: { model: 'codex', turn_id: 'local' } },
        {
          timestamp: at(4),
          type: 'token_usage_record',
          payload: { thread_id: 'state-child', turn_id: 'local', response_id: 'summary', usage: usage(5) },
        },
        { timestamp: at(5), type: 'compacted', payload: { compaction_response_id: 'summary' } },
        { timestamp: at(6), type: 'event_msg', payload: { type: 'task_complete', turn_id: 'local' } },
      ),
    );
    writeStateDatabase();
  };

  const compactionChild = (result: CodexCollectionResult) =>
    result.rows.find((row) => row.source?.sourceSessionId === 'state-child');

  test('a state-only child keeps its own compaction without the inherited counter, even on cache hits', async () => {
    write(`${day}/rollout-state-root.jsonl`, valueRollout({ id: 'state-root', minute: 1, totals: [100] }));
    writeChildWithCompaction();
    const collect = createCodexIncrementalCollector();
    const cold = compactionChild(await run(collect({ complete: true }), storage));
    expect(cold).toMatchObject({
      tokIn: 5,
      tokCr: 0,
      tokOut: 0,
      turns: 1,
      source: { parentSourceSessionId: 'state-root' },
    });
    expect(compactionChild(await run(collect({ complete: false }), storage))).toEqual(cold);
    expect(compactionChild(await run(collectCodexResult, storage))).toEqual(cold);
    const analysis = await run(readCodexSessionAnalysis('state-child'), storage);
    expect(analysis?.projection.tokens?.total).toBe(5);
    expect(analysis?.projection.tokens).toEqual(analysis?.detail.turns[0]?.tokens);
    expect(analysis?.projection.tokens).toEqual(analysis?.detail.phases[0]?.tokens);
    removeStateChild();
    expect(compactionChild(await run(collect({ complete: false }), storage))?.tokIn).toBe(105);
  });

  test.each([40, null])(
    'a compaction keeps an uncovered legacy counter with its child (root total %j)',
    async (total) => {
      writeChildWithCompaction();
      if (total !== null) {
        write(`${day}/rollout-state-root.jsonl`, valueRollout({ id: 'state-root', minute: 1, totals: [total] }));
      }
      const collect = createCodexIncrementalCollector();
      const cold = await run(collect({ complete: true }), storage);
      expect(compactionChild(cold)).toMatchObject({ tokIn: 105, tokCr: 0, tokOut: 0, turns: 1 });
      expect(cold.rows.reduce((sum, row) => sum + row.tokIn + row.tokCr + row.tokOut, 0)).toBe((total ?? 0) + 105);
      const analysis = await run(readCodexSessionAnalysis('state-child'), storage);
      expect(analysis?.projection.tokens?.total).toBe(105);
      expect(analysis?.detail.turns[0]?.tokens.total).toBe(5);

      // The cached child is unchanged. A later root now covers the whole cumulative snapshot.
      write(`${day}/rollout-state-root.jsonl`, valueRollout({ id: 'state-root', minute: 1, totals: [150] }));
      expect(compactionChild(await run(collect({ complete: false }), storage))?.tokIn).toBe(5);
      expect((await run(readCodexSessionAnalysis('state-child'), storage))?.projection.tokens?.total).toBe(5);
    },
  );

  test('a child with a local compaction still defers its cumulative counter while the root is unreadable', async () => {
    writeChildWithCompaction();
    write(`${day}/rollout-state-root.jsonl.zst`, Buffer.alloc(48, 0xff));
    const result = await run(collectCodexResult, storage);
    expect(compactionChild(result)).toBeUndefined();
    expect(result.warnings.map((warning) => warning.operation)).toContain('deferredUsageOwnership');
    const analysis = await run(readCodexSessionAnalysis('state-child'), storage);
    expect(analysis?.projection.tokens).toBeNull();
    expect(analysis?.projection.modelSegments).toBeNull();
    expect(analysis?.detail.turns[0]?.tokens.total).toBe(5);
  });

  /** Packet C1's fixtures, on a home on disk so the cache and the resident index take part. */
  const writeFixtures = () => {
    write(
      `${day}/rollout-2026-01-01T00-01-00-plain-thread.jsonl`,
      valueRollout({
        // A question the operator answered, so the session carries a work observation with a request.
        after: [
          {
            timestamp: '2026-01-01T00:01:30.000Z',
            type: 'response_item',
            payload: {
              type: 'function_call',
              name: 'request_user_input',
              call_id: 'plain-question',
              arguments: JSON.stringify({ questions: [{ id: 'q', question: 'Continue ?' }] }),
            },
          },
          {
            timestamp: '2026-01-01T00:01:31.000Z',
            type: 'response_item',
            payload: {
              type: 'function_call_output',
              call_id: 'plain-question',
              output: JSON.stringify({ answers: { q: { answers: ['yes'] } } }),
            },
          },
        ],
        id: 'plain-thread',
        meta: {
          git: {
            branch: 'recorded/main',
            commit_hash: '0123456789abcdef0123456789abcdef01234567',
            repository_url: 'git@github.com:fixture/project.git',
          },
          originator: 'Codex Desktop',
        },
        minute: 1,
        skill: 'alpha',
        totals: [100, 250],
      }),
    );
    write(
      `${day}/rollout-2026-01-01T00-02-00-zst-thread.jsonl.zst`,
      Bun.zstdCompressSync(valueRollout({ id: 'zst-thread', minute: 2, skill: 'beta', totals: [120] })),
    );
    write(
      `${day}/a-resumed-thread.jsonl`,
      valueRollout({ id: 'resumed-thread', minute: 1, skill: 'alpha', totals: [400, 900] }),
    );
    write(
      `${day}/b-resumed-thread.jsonl`,
      valueRollout({ id: 'resumed-thread', minute: 9, skill: 'beta', totals: [300] }),
    );
    write(`${day}/a-equal-thread.jsonl`, valueRollout({ id: 'equal-thread', minute: 7, totals: [400] }));
    write(`${day}/b-equal-thread.jsonl`, valueRollout({ id: 'equal-thread', minute: 6, totals: [150, 400] }));
    write(`${day}/rollout-fork-parent.jsonl`, valueRollout({ id: 'fork-parent', minute: 1, totals: [300] }));
    write(`${day}/rollout-fork-child.jsonl`, forkedChild());
    write(`${day}/rollout-state-root.jsonl`, valueRollout({ id: 'state-root', minute: 4, totals: [500] }));
    write(
      `${day}/rollout-state-child.jsonl`,
      valueRollout({ id: 'state-child', minute: 5, model: 'codex', skill: 'gamma', totals: [80] }),
    );
    write(
      'archived_sessions/rollout-2026-01-01T00-05-00-archived-thread.jsonl',
      valueRollout({ id: 'archived-thread', minute: 5, totals: [70] }),
    );
    writeStateDatabase();
  };

  const sessionIds = [
    'archived-thread',
    'equal-thread',
    'fork-child',
    'fork-parent',
    'plain-thread',
    'resumed-thread',
    'state-child',
    'state-root',
    'zst-thread',
  ];

  const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 16);

  /** The facts a reader checks first, beside the digest of every field. */
  const rowSummary = (result: CodexCollectionResult) =>
    result.rows
      .map((row) => ({
        id: row.source?.sourceSessionId,
        model: row.model,
        models: row.models,
        name: row.name,
        parent: row.source?.parentSourceSessionId ?? null,
        provider: row.provider,
        tokens: [row.tokIn, row.tokCr, row.tokOut],
        turns: row.turns,
        vcs: row.source?.vcs?.headCommit?.hash ?? null,
      }))
      .sort((left, right) => String(left.id).localeCompare(String(right.id)));

  /** Every cache entry, by path under the home, as the collector wrote it. */
  const cacheEntries = () => {
    const cache = new Database(path.join(home, '.config', 'ai-usage', 'codex-session-cache.sqlite'), {
      readonly: true,
    });
    try {
      return (
        cache
          .query(
            'SELECT file_path, size, mtime_ms, session_json, updated_at FROM codex_session_cache ORDER BY file_path',
          )
          .all() as { file_path: string; mtime_ms: number; session_json: string; size: number; updated_at: string }[]
      ).map((row) => ({ ...row, file_path: path.relative(home, row.file_path) }));
    } finally {
      cache.close();
    }
  };

  /** Each session's detail, without the instant it was observed at. */
  const details = async () => {
    const byId: Record<string, unknown> = {};
    for (const id of sessionIds) {
      const analysis = await run(readCodexSessionAnalysis(id), storage);
      byId[id] = analysis ? { ...analysis, detail: { ...analysis.detail, observedAt: null } } : null;
    }
    return byId;
  };

  beforeEach(() => {
    home = mkdtempSync(path.join(tmpdir(), 'ai-usage-codex-values-'));
    storage = createLocalHistoryStorage(home);
  });

  afterEach(() => {
    rmSync(home, { recursive: true, force: true });
  });

  test('a cold, a warm and an incremental pass emit the same rows, and the cache keeps what the first read', async () => {
    writeFixtures();

    const cold = await run(collectCodexResult, storage);
    const coldCache = cacheEntries();
    const coldDetails = await details();
    const warm = await run(collectCodexResult, storage);
    const collect = createCodexIncrementalCollector();
    const complete = await run(collect({ complete: true }), storage);
    const unchanged = await run(collect({ complete: false }), storage);

    expect(rowSummary(cold)).toMatchInlineSnapshot(`
      [
        {
          "id": "archived-thread",
          "model": "gpt-5.6-sol",
          "models": [
            "gpt-5.6-sol",
          ],
          "name": "codex archived-thread",
          "parent": null,
          "provider": "Codex API",
          "tokens": [
            28,
            28,
            14,
          ],
          "turns": 1,
          "vcs": null,
        },
        {
          "id": "equal-thread",
          "model": "gpt-5.6-sol",
          "models": [
            "gpt-5.6-sol",
          ],
          "name": "codex equal-thread",
          "parent": null,
          "provider": "Codex API",
          "tokens": [
            160,
            160,
            80,
          ],
          "turns": 2,
          "vcs": null,
        },
        {
          "id": "fork-child",
          "model": "gpt-5.6-sol",
          "models": [
            "gpt-5.6-sol",
          ],
          "name": "Scout",
          "parent": "fork-parent",
          "provider": "Codex API",
          "tokens": [
            24,
            24,
            12,
          ],
          "turns": 1,
          "vcs": null,
        },
        {
          "id": "fork-parent",
          "model": "gpt-5.6-sol",
          "models": [
            "gpt-5.6-sol",
          ],
          "name": "codex fork-parent",
          "parent": null,
          "provider": "Codex API",
          "tokens": [
            120,
            120,
            60,
          ],
          "turns": 1,
          "vcs": null,
        },
        {
          "id": "plain-thread",
          "model": "gpt-5.6-sol",
          "models": [
            "gpt-5.6-sol",
          ],
          "name": "codex plain-thread",
          "parent": null,
          "provider": "Codex API",
          "tokens": [
            100,
            100,
            50,
          ],
          "turns": 2,
          "vcs": "0123456789abcdef0123456789abcdef01234567",
        },
        {
          "id": "resumed-thread",
          "model": "gpt-5.6-sol",
          "models": [
            "gpt-5.6-sol",
          ],
          "name": "codex resumed-thread",
          "parent": null,
          "provider": "Codex API",
          "tokens": [
            360,
            360,
            180,
          ],
          "turns": 2,
          "vcs": null,
        },
        {
          "id": "state-child",
          "model": "gpt-5.9-state",
          "models": [
            "gpt-5.9-state",
          ],
          "name": "state-agent",
          "parent": "state-root",
          "provider": "Codex API",
          "tokens": [
            32,
            32,
            16,
          ],
          "turns": 1,
          "vcs": null,
        },
        {
          "id": "state-root",
          "model": "gpt-5.6-sol",
          "models": [
            "gpt-5.6-sol",
          ],
          "name": "Run the campaign",
          "parent": null,
          "provider": "Codex API",
          "tokens": [
            200,
            200,
            100,
          ],
          "turns": 1,
          "vcs": null,
        },
        {
          "id": "zst-thread",
          "model": "gpt-5.6-sol",
          "models": [
            "gpt-5.6-sol",
          ],
          "name": "codex zst-thread",
          "parent": null,
          "provider": "Codex API",
          "tokens": [
            48,
            48,
            24,
          ],
          "turns": 1,
          "vcs": null,
        },
      ]
    `);
    expect({
      cache: Object.fromEntries(coldCache.map((entry) => [entry.file_path, digest(entry.session_json)])),
      details: digest(coldDetails),
      observations: observationKeys(cold),
      rows: digest(cold.rows),
      workObservations: digest(cold.workObservations),
      workRequests: cold.workObservations.flatMap((observation) =>
        observation.requests.map((request) => `${observation.sourceSessionId}:${request.callId}`),
      ),
    }).toMatchInlineSnapshot(`
      {
        "cache": {
          ".codex/archived_sessions/rollout-2026-01-01T00-05-00-archived-thread.jsonl": "ed6e5decb45267d1",
          ".codex/sessions/2026/01/01/a-equal-thread.jsonl": "6f7aabceb04b74e1",
          ".codex/sessions/2026/01/01/a-resumed-thread.jsonl": "33a1b51809ca2992",
          ".codex/sessions/2026/01/01/b-equal-thread.jsonl": "609ba6d48543924b",
          ".codex/sessions/2026/01/01/b-resumed-thread.jsonl": "14ec277663a9e23d",
          ".codex/sessions/2026/01/01/rollout-2026-01-01T00-01-00-plain-thread.jsonl": "a92a021710e511f0",
          ".codex/sessions/2026/01/01/rollout-2026-01-01T00-02-00-zst-thread.jsonl.zst": "ce93bac496846899",
          ".codex/sessions/2026/01/01/rollout-fork-child.jsonl": "1047bcecff8af6aa",
          ".codex/sessions/2026/01/01/rollout-fork-parent.jsonl": "1576b01db3ff1598",
          ".codex/sessions/2026/01/01/rollout-state-child.jsonl": "cd25553592229850",
          ".codex/sessions/2026/01/01/rollout-state-root.jsonl": "95e344f6527b3e31",
        },
        "details": "0519a056cb8d4527",
        "observations": [
          "plain-thread:exposed:alpha",
          "resumed-thread:exposed:alpha",
          "resumed-thread:exposed:beta",
          "state-child:exposed:gamma",
          "zst-thread:exposed:beta",
        ],
        "rows": "a03d0767854d0cf1",
        "workObservations": "446435f966d8fb8c",
        "workRequests": [
          "plain-thread:plain-question",
        ],
      }
    `);
    // A warm pass reads every rollout from the cache and rewrites nothing in it.
    expect(warm).toEqual(cold);
    expect(cacheEntries()).toEqual(coldCache);
    expect(complete).toEqual(cold);
    expect(comparable(unchanged)).toEqual(comparable(cold));
    // No pass changed what the session detail shows.
    expect(await details()).toEqual(coldDetails);

    // One copy of the resumed thread changes: the index answers for the other copy and its observations.
    write(
      `${day}/b-resumed-thread.jsonl`,
      valueRollout({ id: 'resumed-thread', minute: 9, skill: 'delta', totals: [300, 1200] }),
    );
    const changed = await run(collect({ complete: false }), storage);
    const full = await run(collectCodexResult, storage);
    expect(comparable(changed)).toEqual(comparable(full));
    expect({
      changedObservations: observationKeys(changed),
      fullRows: digest(full.rows),
    }).toMatchInlineSnapshot(`
      {
        "changedObservations": [
          "resumed-thread:exposed:alpha",
          "resumed-thread:exposed:delta",
        ],
        "fullRows": "5fe63cbc9acf610f",
      }
    `);
    expect(await run(collect({ complete: false }), storage)).toMatchObject({ observations: [], rows: full.rows });
  });

  test('metadata removed from the state database between passes is gone from the next pass, full or incremental', async () => {
    writeFixtures();
    const stateChild = (result: CodexCollectionResult) => rowSummary(result).find((row) => row.id === 'state-child');

    // The first pass parses every rollout and caches it; the incremental collector's complete pass reads
    // that cache and fills its index. Both merge the state database's metadata into the child.
    const first = await run(collectCodexResult, storage);
    const collect = createCodexIncrementalCollector();
    await run(collect({ complete: true }), storage);
    expect(stateChild(first)).toMatchObject({ model: 'gpt-5.9-state', name: 'state-agent', parent: 'state-root' });
    // An incremental pass while the metadata is present merges it into every resident hit; the index
    // entries it hits must stay as read, or the removal below would not reach the next incremental pass.
    const residentWithMetadata = await run(collect({ complete: false }), storage);
    expect(stateChild(residentWithMetadata)).toMatchObject({
      model: 'gpt-5.9-state',
      name: 'state-agent',
      parent: 'state-root',
    });

    removeStateChild();
    const incremental = await run(collect({ complete: false }), storage);
    const full = await run(collectCodexResult, storage);
    // What a collector that never saw the metadata reads from the same files.
    rmSync(path.join(home, '.config', 'ai-usage', 'codex-session-cache.sqlite'));
    const uncached = await run(collectCodexResult, storage);

    expect(stateChild(uncached)).toMatchObject({ model: 'codex', parent: null });
    expect(stateChild(uncached)?.name).not.toBe('state-agent');
    expect(full.rows).toEqual(uncached.rows);
    expect(comparable(incremental)).toEqual(comparable(uncached));
  });
});

describe('the Codex cache on the collection cache contract, on the memory storage (plan 146 packet F)', () => {
  const day = '.codex/sessions/2026/01/01';
  const archive = (content: string) => Bun.zstdCompressSync(content);

  /**
   * A memory home that records which rollouts were read, and can act during a read: `moveOnRead` removes or
   * compresses the listed file after its lines were visited, so the read fails as gone and follows the rollout to
   * its next form; `changeOnRead` changes the file after a successful read, as a live session appends to it.
   */
  class RecordingCodexHome extends TestMemoryStorage {
    private readonly reads: string[] = [];
    private readonly moves = new Map<string, () => void>();
    private readonly changes = new Map<string, () => void>();

    moveOnRead(relativePath: string, move: () => void): void {
      this.moves.set(path.join(this.home, relativePath), move);
    }

    changeOnRead(relativePath: string, change: () => void): void {
      this.changes.set(path.join(this.home, relativePath), change);
    }

    /** The file names read since the last call, sorted. */
    takeReads(): string[] {
      return this.reads.splice(0).sort();
    }

    override readLines(
      filePath: string,
      visit: (line: string) => void,
      limits: { maxBytes?: number; maxLineBytes?: number } = {},
    ) {
      this.reads.push(path.basename(filePath));
      const move = this.moves.get(filePath);
      const change = this.changes.get(filePath);
      this.moves.delete(filePath);
      this.changes.delete(filePath);
      const read = super.readLines(filePath, visit, limits);
      if (move) {
        return read.pipe(
          Effect.flatMap(() => {
            move();
            return super.readLines(filePath, visit, limits);
          }),
        );
      }
      return change ? read.pipe(Effect.tap(() => Effect.sync(change))) : read;
    }
  }

  /** The file names of the entries the store holds for a home, with their version. */
  const cachedEntries = async (store: CodexSessionCacheStoreService, home: string) => {
    const connection = await store.open(home);
    const rows = connection?.db.query('SELECT version, file_path FROM codex_session_cache ORDER BY file_path').all() as
      | { file_path: string; version: number }[]
      | undefined;
    return (rows ?? []).map((row) => `${row.version}:${path.basename(row.file_path)}`);
  };

  const usage = (total: number) => ({
    type: 'token_count',
    info: {
      last_token_usage: { total_tokens: 10, input_tokens: 8, cached_input_tokens: 6, output_tokens: 2 },
      total_token_usage: {
        total_tokens: total,
        input_tokens: (total * 8) / 10,
        cached_input_tokens: (total * 6) / 10,
        output_tokens: (total * 2) / 10,
      },
    },
  });

  /**
   * Every fact a Codex pass returns beside its rows: plain, compressed and archived rollouts; a session two
   * rollouts carry; a malformed line and a rejected metric record; an imported transcript (a retirement); a
   * root-owned child whose root archive no longer decompresses (deferred) and a session whose other copy is that
   * kind of archive (withheld). The two broken archives are read again on every pass, by design.
   */
  const seed = () => {
    const storage = new RecordingCodexHome();
    let mtime = 1_800_000_000_000;
    const write = (relativePath: string, content: string | Uint8Array) => {
      if (typeof content === 'string') {
        storage.writeText(relativePath, content);
      } else {
        storage.writeBytes(relativePath, content);
      }
      mtime += 10_000;
      storage.setMtime(relativePath, mtime);
    };
    write(
      `${day}/rollout-2026-01-01T00-01-00-plain.jsonl`,
      rollout({ id: 'plain', minute: 1, skill: 'alpha', total: 100 }),
    );
    write(
      `${day}/rollout-2026-01-01T00-02-00-packed.jsonl.zst`,
      archive(rollout({ id: 'packed', minute: 2, skill: 'beta', total: 200 })),
    );
    write(
      '.codex/archived_sessions/rollout-2026-01-01T00-03-00-stored.jsonl',
      rollout({ id: 'stored', minute: 3, skill: 'gamma', total: 300 }),
    );
    write(
      `${day}/rollout-2026-01-01T00-04-00-shared.jsonl`,
      rollout({ id: 'shared', minute: 4, skill: 'alpha', total: 900 }),
    );
    write(
      `${day}/rollout-2026-01-01T00-05-00-shared.jsonl`,
      rollout({ id: 'shared', minute: 5, skill: 'delta', total: 100 }),
    );
    write(
      `${day}/rollout-2026-01-01T00-06-00-lossy.jsonl`,
      `${rollout({ id: 'lossy', minute: 6, skill: 'alpha', total: 60 })}${jsonl({
        timestamp: '2026-01-01T00:06:30.000Z',
        type: 'event_msg',
        payload: {
          type: 'token_count',
          info: {
            total_token_usage: { total_tokens: 70, input_tokens: 'invalid', cached_input_tokens: 0, output_tokens: 10 },
          },
        },
      })}${jsonl(
        { timestamp: '2026-01-01T00:06:35.000Z', ordinal: 9, type: 'future_kind', payload: {} },
        { type: 'response_item', timestamp: '2026-01-01T00:06:36.000Z', payload: { type: 'reasoning' } },
      )}{"timestamp":"2026-01-01T00:06:40.000Z","type":"event_msg","payload":{"type":"token_count"\n`,
    );
    write(
      `${day}/rollout-2026-01-01T00-07-00-imported.jsonl`,
      jsonl(
        {
          timestamp: '2026-01-01T00:07:00.000Z',
          type: 'session_meta',
          payload: { id: 'imported', cwd: '/work/imported' },
        },
        {
          timestamp: '2026-01-01T00:07:01.000Z',
          type: 'event_msg',
          payload: { type: 'task_started', turn_id: 'external-import-turn-1' },
        },
        {
          timestamp: '2026-01-01T00:07:02.000Z',
          type: 'event_msg',
          payload: { type: 'user_message', message: 'Imported' },
        },
        {
          timestamp: '2026-01-01T00:07:03.000Z',
          type: 'event_msg',
          payload: { type: 'task_complete', turn_id: 'external-import-turn-1' },
        },
      ),
    );
    write(`${day}/rollout-2026-01-01T00-08-00-own-root.jsonl.zst`, new Uint8Array(48).fill(0xff));
    write(
      `${day}/rollout-2026-01-01T00-09-00-own-child.jsonl`,
      jsonl(
        {
          timestamp: '2026-01-01T00:09:00.000Z',
          type: 'session_meta',
          payload: {
            id: 'own-child',
            cwd: '/work/own',
            source: { subagent: { thread_spawn: { parent_thread_id: 'own-root' } } },
          },
        },
        {
          timestamp: '2026-01-01T00:09:00.000Z',
          type: 'session_meta',
          payload: { id: 'own-root', cwd: '/work/own', source: 'vscode' },
        },
        { timestamp: '2026-01-01T00:09:30.000Z', payload: usage(50) },
      ),
    );
    write(`${day}/rollout-2026-01-01T00-10-00-held.jsonl.zst`, new Uint8Array(48).fill(0xff));
    write(
      `${day}/rollout-2026-01-01T00-11-00-held.jsonl`,
      rollout({ id: 'held', minute: 11, skill: 'beta', total: 40 }),
    );
    return { storage, write };
  };

  const brokenArchives = [
    'rollout-2026-01-01T00-08-00-own-root.jsonl.zst',
    'rollout-2026-01-01T00-10-00-held.jsonl.zst',
  ];

  test('a warm full pass returns everything the cold pass returned and reads only what cannot be cached', async () => {
    const { storage } = seed();
    const store = createMemoryCodexSessionCacheStore();

    const cold = await runOn(HARNESS_ADAPTERS.codex.collectResult, storage, store);
    expect(storage.takeReads()).toHaveLength(11);
    const warm = await runOn(HARNESS_ADAPTERS.codex.collectResult, storage, store);
    // Fails on the base: under the memory storage nothing was cached, so every rollout was read again.
    expect(storage.takeReads()).toEqual(brokenArchives);
    expect(warm).toEqual(cold);

    const coldSessions = await runOn(readCodexUsageSessionsResult, storage, createMemoryCodexSessionCacheStore());
    storage.takeReads();
    const warmSessions = await runOn(readCodexUsageSessionsResult, storage, store);
    expect(storage.takeReads()).toEqual(brokenArchives);
    expect(warmSessions).toEqual(coldSessions);
    // The fixture carries every count a warm pass must repeat.
    expect(coldSessions).toMatchObject({
      malformedLines: 1,
      ownershipDeferredSessions: 1,
      rejectedMetricRecords: 1,
      retiredSourceSessionIds: ['imported'],
      unrecognizedRecords: 2,
      unrecognizedTypes: ['future_kind'],
      withheldSessions: { omitted: 0, unreadable: 1 },
    });
    expect(coldSessions.readFailures).toHaveLength(2);
    expect(cold.warnings.map((warning) => warning.operation).sort()).toEqual([
      'deferredUsageOwnership',
      'malformedHistoryLine',
      'metricValidation',
      'unreadableHistoryFile',
      'unrecognizedRecordType',
    ]);
    expect(await cachedEntries(store, storage.home)).toHaveLength(9);
  });

  test('an incremental pass with a resident index returns the cold result and reads only what cannot be cached', async () => {
    const { storage } = seed();
    const store = createMemoryCodexSessionCacheStore();
    const cold = await runOn(collectCodexResult, storage, createMemoryCodexSessionCacheStore());
    storage.takeReads();
    const collect = createCodexIncrementalCollector();

    const complete = await runOn(collect({ complete: true }), storage, store);
    expect(complete).toEqual(cold);
    storage.takeReads();
    const incremental = await runOn(collect({ complete: false }), storage, store);
    // Fails on the base: the index never answered under the memory storage, so every rollout was read again.
    expect(storage.takeReads()).toEqual(brokenArchives);
    expect(incremental.observationScope).toBe('changed');
    expect(incremental.observations).toEqual([]);
    expect(comparable(incremental)).toEqual(comparable(cold));
  });

  test('a changed rollout is read again, by a full pass and by an incremental one', async () => {
    const { storage, write } = seed();
    const store = createMemoryCodexSessionCacheStore();
    const collect = createCodexIncrementalCollector();
    await runOn(collect({ complete: true }), storage, store);
    storage.takeReads();

    write(
      `${day}/rollout-2026-01-01T00-01-00-plain.jsonl`,
      rollout({ id: 'plain', minute: 1, skill: 'zeta', total: 150 }),
    );
    const incremental = await runOn(collect({ complete: false }), storage, store);
    expect(storage.takeReads()).toEqual([...brokenArchives, 'rollout-2026-01-01T00-01-00-plain.jsonl'].sort());
    const fresh = await runOn(collectCodexResult, storage, createMemoryCodexSessionCacheStore());
    storage.takeReads();
    expect(comparable(incremental)).toEqual(comparable(fresh));
    expect(observationKeys(incremental)).toEqual(['plain:exposed:zeta']);

    write(
      `${day}/rollout-2026-01-01T00-02-00-packed.jsonl.zst`,
      archive(rollout({ id: 'packed', minute: 2, skill: 'beta', total: 250 })),
    );
    const full = await runOn(collectCodexResult, storage, store);
    expect(storage.takeReads()).toEqual([...brokenArchives, 'rollout-2026-01-01T00-02-00-packed.jsonl.zst'].sort());
    expect(full).toEqual(await runOn(collectCodexResult, storage, createMemoryCodexSessionCacheStore()));
    expect(full.rows.find((row) => row.source?.sourceSessionId === 'packed')?.tokIn).toBe(240);
  });

  test('a rollout that changes form between passes is parsed once under its new path', async () => {
    const { storage, write } = seed();
    const store = createMemoryCodexSessionCacheStore();
    const plainName = 'rollout-2026-01-01T00-01-00-plain.jsonl';
    const before = await runOn(collectCodexResult, storage, store);
    storage.takeReads();

    // Codex compressed the finished rollout: the archive keeps the original mtime, the plain file is gone.
    write(`${day}/${plainName}.zst`, archive(rollout({ id: 'plain', minute: 1, skill: 'alpha', total: 100 })));
    storage.remove(`${day}/${plainName}`);
    const compressed = await runOn(collectCodexResult, storage, store);
    expect(storage.takeReads()).toEqual([...brokenArchives, `${plainName}.zst`].sort());
    expect(compressed).toEqual(before);
    expect(await cachedEntries(store, storage.home)).toContain(`34:${plainName}.zst`);
    expect(await cachedEntries(store, storage.home)).not.toContain(`34:${plainName}`);

    await runOn(collectCodexResult, storage, store);
    expect(storage.takeReads()).toEqual(brokenArchives);
  });

  test('a rollout read under another path is served, cached under that path by the next pass, then hit', async () => {
    const { storage, write } = seed();
    const store = createMemoryCodexSessionCacheStore();
    const plainName = 'rollout-2026-01-01T00-01-00-plain.jsonl';
    await runOn(collectCodexResult, storage, store);
    storage.takeReads();
    // The session went on (the cached entry no longer matches), then Codex wrote the archive and removed the
    // plain file once the scan had listed it.
    const content = rollout({ id: 'plain', minute: 1, skill: 'alpha', total: 120 });
    write(`${day}/${plainName}`, content);
    write(`${day}/${plainName}.zst`, archive(content));
    storage.moveOnRead(`${day}/${plainName}`, () => storage.remove(`${day}/${plainName}`));

    const racing = await runOn(collectCodexResult, storage, store);
    expect(storage.takeReads()).toEqual([...brokenArchives, plainName, `${plainName}.zst`].sort());
    expect(racing.rows.find((row) => row.source?.sourceSessionId === 'plain')?.tokIn).toBe(110);
    // The reading is stored under neither path: not under the listed one, which still holds only the earlier
    // parse's entry (keyed on a file that is gone), and not under the read one, which this pass did not list.
    expect((await cachedEntries(store, storage.home)).filter((entry) => entry.includes(plainName))).toEqual([
      `34:${plainName}`,
    ]);

    const next = await runOn(collectCodexResult, storage, store);
    expect(storage.takeReads()).toEqual([...brokenArchives, `${plainName}.zst`].sort());
    expect(next).toEqual(racing);
    expect(next).toEqual(await runOn(collectCodexResult, storage, createMemoryCodexSessionCacheStore()));
    storage.takeReads();
    expect((await cachedEntries(store, storage.home)).filter((entry) => entry.includes(plainName))).toEqual([
      `34:${plainName}.zst`,
    ]);

    await runOn(collectCodexResult, storage, store);
    expect(storage.takeReads()).toEqual(brokenArchives);
  });

  test('a reading made under another path is not cached under the listed path, even when that file is back unchanged', async () => {
    const { storage, write } = seed();
    const store = createMemoryCodexSessionCacheStore();
    const plainName = 'rollout-2026-01-01T00-01-00-plain.jsonl';
    const plainPath = `${day}/${plainName}`;
    await runOn(collectCodexResult, storage, store);
    storage.takeReads();
    // The session went on, the archive was written, and the plain file disappeared during the read, then came back
    // with the size and mtime the listing saw once the read had followed the rollout to the archive.
    const content = rollout({ id: 'plain', minute: 1, skill: 'alpha', total: 120 });
    const listedMtime = 1_900_000_000_000;
    write(plainPath, content);
    storage.setMtime(plainPath, listedMtime);
    write(`${plainPath}.zst`, archive(content));
    storage.moveOnRead(plainPath, () => storage.remove(plainPath));
    storage.changeOnRead(`${plainPath}.zst`, () => {
      storage.writeText(plainPath, content);
      storage.setMtime(plainPath, listedMtime);
    });

    const racing = await runOn(collectCodexResult, storage, store);
    expect(storage.takeReads()).toEqual([...brokenArchives, plainName, `${plainName}.zst`].sort());
    expect(racing.rows.find((row) => row.source?.sourceSessionId === 'plain')?.tokIn).toBe(110);

    // The listed path holds no entry for the archive's reading, so the next pass reads the plain file itself.
    const next = await runOn(collectCodexResult, storage, store);
    expect(storage.takeReads()).toEqual([...brokenArchives, plainName].sort());
    expect(next).toEqual(await runOn(collectCodexResult, storage, createMemoryCodexSessionCacheStore()));
  });

  test('a rollout that changed during its read is served but not cached, and read again by the next pass', async () => {
    const { storage, write } = seed();
    const store = createMemoryCodexSessionCacheStore();
    const plainName = 'rollout-2026-01-01T00-01-00-plain.jsonl';
    storage.changeOnRead(`${day}/${plainName}`, () =>
      write(`${day}/${plainName}`, rollout({ id: 'plain', minute: 1, skill: 'alpha', total: 180 })),
    );

    const first = await runOn(collectCodexResult, storage, store);
    storage.takeReads();
    expect(first.rows.find((row) => row.source?.sourceSessionId === 'plain')?.tokIn).toBe(90);
    expect(await cachedEntries(store, storage.home)).not.toContain(`34:${plainName}`);

    const second = await runOn(collectCodexResult, storage, store);
    expect(storage.takeReads()).toEqual([...brokenArchives, plainName].sort());
    expect(second.rows.find((row) => row.source?.sourceSessionId === 'plain')?.tokIn).toBe(170);
    expect(await cachedEntries(store, storage.home)).toContain(`34:${plainName}`);
  });

  test('entries of another cache version are ignored', async () => {
    const { storage } = seed();
    const store = createMemoryCodexSessionCacheStore();
    await runOn(collectCodexResult, storage, store);
    storage.takeReads();
    const connection = await store.open(storage.home);
    connection?.db.exec('UPDATE codex_session_cache SET version = 31');

    const reread = await runOn(collectCodexResult, storage, store);
    expect(storage.takeReads()).toHaveLength(11);
    expect(reread).toEqual(await runOn(collectCodexResult, storage, createMemoryCodexSessionCacheStore()));
    const versions = (await cachedEntries(store, storage.home)).map((entry) => entry.split(':')[0]);
    expect(new Set(versions)).toEqual(new Set(['34']));
    expect(versions).toHaveLength(9);
  });

  test('the file adapter keeps no cache for a home that is not on disk', async () => {
    const { storage } = seed();
    await runOn(collectCodexResult, storage, fileCodexSessionCacheStore);
    storage.takeReads();
    await runOn(collectCodexResult, storage, fileCodexSessionCacheStore);
    expect(storage.takeReads()).toHaveLength(11);
    expect(await fileCodexSessionCacheStore.open(storage.home)).toBeNull();
  });

  /** Marks the entries whose file name contains one of `names` as written by cache version 29. */
  const plantVersion29 = async (store: CodexSessionCacheStoreService, home: string, names: string[]) => {
    const connection = await store.open(home);
    const update = connection?.db.query('UPDATE codex_session_cache SET version = 29 WHERE file_path LIKE ?');
    for (const name of names) {
      update?.run(`%${name}`);
    }
  };

  test('a pass that lists every rollout it may delete deletes the entries of another version it does not write again', async () => {
    const { storage, write } = seed();
    const store = createMemoryCodexSessionCacheStore();
    const plainName = 'rollout-2026-01-01T00-01-00-plain.jsonl';
    const storedName = 'rollout-2026-01-01T00-03-00-stored.jsonl';
    const keptName = 'rollout-2026-01-01T00-12-00-kept.jsonl';
    write(`.codex/archived_sessions/${keptName}`, rollout({ id: 'kept', minute: 12, skill: 'beta', total: 30 }));
    await runOn(collectCodexResult, storage, store);
    storage.takeReads();
    const before = await cachedEntries(store, storage.home);
    expect(before).toEqual(expect.arrayContaining([`34:${plainName}`, `34:${storedName}`, `34:${keptName}`]));
    // Neither entry is written again: the archived rollout is not listed, the plain one changes during its read.
    await plantVersion29(store, storage.home, [storedName, plainName]);
    storage.changeOnRead(`${day}/${plainName}`, () =>
      write(`${day}/${plainName}`, rollout({ id: 'plain', minute: 1, skill: 'alpha', total: 180 })),
    );
    const archivedDirectory = path.join(storage.home, '.codex', 'archived_sessions');
    const unwalkable = withOverrides(storage, {
      readDir: (dirPath) =>
        dirPath === archivedDirectory
          ? Effect.fail(new LocalHistoryError({ cause: new Error('fixture'), operation: 'readDir', path: dirPath }))
          : storage.readDir(dirPath),
    });

    const pass = await runOn(collectCodexResult, unwalkable, store);
    expect(pass.warnings.map((warning) => warning.operation)).toContain('unlistedHistoryDirectory');
    expect(storage.takeReads()).toEqual([...brokenArchives, plainName].sort());
    // Fails when `version != ?` is dropped from the deletion: both version-29 entries would stay. The
    // version-34 entry of the unlisted archived rollout and those of the listed rollouts this pass hit stay.
    expect(await cachedEntries(store, storage.home)).toEqual(
      before.filter((entry) => entry !== `34:${plainName}` && entry !== `34:${storedName}`),
    );
  });

  test('a pass past the file budget deletes the entries of another version and keeps those of its unlisted rollouts', async () => {
    const { storage } = seed();
    const store = createMemoryCodexSessionCacheStore();
    // The two oldest active rollouts fall past a budget of eight files per directory.
    const plainName = 'rollout-2026-01-01T00-01-00-plain.jsonl';
    const packedName = 'rollout-2026-01-01T00-02-00-packed.jsonl.zst';
    await runOn(collectCodexResult, storage, store);
    storage.takeReads();
    const before = await cachedEntries(store, storage.home);
    expect(before).toEqual(expect.arrayContaining([`34:${plainName}`, `34:${packedName}`]));
    await plantVersion29(store, storage.home, [plainName]);

    const pass = await runOn(readCodexUsageSessionsResultWith(undefined, { maxFiles: 8 }), storage, store);
    expect(pass.omittedFiles).toBe(2);
    expect(storage.takeReads()).toEqual(brokenArchives);
    // Fails when the version deletion of this path does nothing: the version-29 entry of the left-out plain
    // rollout would stay. The version-34 entry of the left-out packed rollout stays: it may be unseen, not gone.
    expect(await cachedEntries(store, storage.home)).toEqual(before.filter((entry) => entry !== `34:${plainName}`));
  });
});
