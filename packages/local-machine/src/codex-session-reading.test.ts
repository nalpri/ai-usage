import { describe, expect, test } from 'bun:test';
import { Effect } from 'effect';
import {
  pickCodexReading,
  pickCodexReadingsById,
  readCodexRollout,
  readCodexThreadMetadata,
  withCodexStateDatabase,
} from './codex-session-reading';
import { LocalHistoryError } from './errors';
import { HISTORY_JSONL_MAX_BYTES, HISTORY_LINE_MAX_BYTES } from './history-budgets';
import { type CodexSession, createCodexSessionParser } from './internal/codex-history';
import { LocalHistoryStorage } from './local-history';
import { TestMemoryStorage } from './testing/memory-storage';

const jsonl = (...events: unknown[]) => `${events.map((event) => JSON.stringify(event)).join('\n')}\n`;

const run = <A, E>(effect: Effect.Effect<A, E, LocalHistoryStorage>, storage: TestMemoryStorage) =>
  Effect.runPromise(effect.pipe(Effect.provideService(LocalHistoryStorage, storage)));

/** A finished session with the given counter, as a parser leaves it. */
const sessionWith = (input: { readonly id: string; readonly imported?: boolean; readonly maxTotal: number }) => {
  const session: CodexSession = createCodexSessionParser().finish().session;
  return { ...session, id: input.id, importedTasks: input.imported ? 1 : 0, maxTotal: input.maxTotal };
};

const copy = (filePath: string, maxTotal: number, imported = false) => ({
  filePath,
  session: sessionWith({ id: 'thread', imported, maxTotal }),
});

describe('pickCodexReading', () => {
  test('keeps the larger counter, then the later rollout name, whatever the input order', () => {
    const larger = copy('/h/.codex/sessions/2026/01/01/rollout-a-thread.jsonl', 900);
    const later = copy('/h/.codex/sessions/2026/01/02/rollout-b-thread.jsonl', 300);
    const tie = copy('/h/.codex/sessions/2026/01/03/rollout-c-thread.jsonl', 900);

    expect(pickCodexReading([larger, later])).toBe(larger);
    expect(pickCodexReading([later, larger])).toBe(larger);
    expect(pickCodexReading([larger, tie, later])).toBe(tie);
    expect(pickCodexReading([tie, later, larger])).toBe(tie);
    expect(pickCodexReading([])).toBeUndefined();
  });

  test('breaks a tie on the rollout name, so archiving or compressing a copy never moves the choice', () => {
    const archived = copy('/h/.codex/archived_sessions/rollout-b-thread.jsonl.zst', 400);
    const active = copy('/h/.codex/sessions/2026/01/01/rollout-a-thread.jsonl', 400);

    expect(pickCodexReading([active, archived])).toBe(archived);
    expect(pickCodexReading([archived, active])).toBe(archived);
  });

  test('never keeps a transcript Codex imported from another harness', () => {
    const native = copy('/h/.codex/sessions/rollout-a-thread.jsonl', 0);
    const imported = copy('/h/.codex/sessions/rollout-b-thread.jsonl', 0, true);

    expect(pickCodexReading([native, imported])).toBe(native);
    expect(pickCodexReading([imported])).toBeUndefined();
    expect(pickCodexReadingsById([imported, native]).get('thread')).toBe(native);
  });

  test('keeps one copy per session id and none for a session without one', () => {
    const first = { filePath: '/h/one.jsonl', session: sessionWith({ id: 'one', maxTotal: 1 }) };
    const second = { filePath: '/h/two.jsonl', session: sessionWith({ id: 'two', maxTotal: 1 }) };
    const anonymous = { filePath: '/h/none.jsonl', session: { ...sessionWith({ id: 'x', maxTotal: 5 }), id: null } };

    expect([...pickCodexReadingsById([first, anonymous, second])]).toEqual([
      ['one', first],
      ['two', second],
    ]);
  });
});

describe('readCodexRollout', () => {
  class RecordingStorage extends TestMemoryStorage {
    readonly limits: { maxBytes?: number; maxLineBytes?: number }[] = [];

    override readLines(
      filePath: string,
      visit: (line: string) => void,
      limits: { maxBytes?: number; maxLineBytes?: number } = {},
    ) {
      this.limits.push(limits);
      return super.readLines(filePath, visit, limits);
    }
  }

  const rollout = jsonl(
    { timestamp: '2026-01-01T00:00:00.000Z', type: 'session_meta', payload: { id: 'thread', cwd: '/work/x' } },
    '{"timestamp":"2026-01-01T00:00:01.000Z","type":"event_msg","payload":{"type":"user_message","message":"tor',
  );

  test('reads with the collection budgets unless a smaller total is asked for', async () => {
    const storage = new RecordingStorage();
    storage.writeText('.codex/sessions/rollout-thread.jsonl', rollout);

    const reading = await run(
      readCodexRollout('/home/test/.codex/sessions/rollout-thread.jsonl', { captureDetail: false }),
      storage,
    );
    await run(
      readCodexRollout('/home/test/.codex/sessions/rollout-thread.jsonl', { captureDetail: false, maxBytes: 10_000 }),
      storage,
    );
    // The session detail reads the session it shows with the same bounds as collection.
    await run(readCodexRollout('/home/test/.codex/sessions/rollout-thread.jsonl', { captureDetail: true }), storage);

    expect(storage.limits).toEqual([
      { maxBytes: HISTORY_JSONL_MAX_BYTES, maxLineBytes: HISTORY_LINE_MAX_BYTES },
      { maxBytes: 10_000, maxLineBytes: HISTORY_LINE_MAX_BYTES },
      { maxBytes: HISTORY_JSONL_MAX_BYTES, maxLineBytes: HISTORY_LINE_MAX_BYTES },
    ]);
    expect(reading.session.id).toBe('thread');
    expect(reading.malformedLines).toBe(1);
    expect(reading.analysis).toBeNull();
  });

  test('follows a rollout compressed after it was listed and says where it was read', async () => {
    const storage = new TestMemoryStorage();
    storage.writeBytes('.codex/sessions/rollout-thread.jsonl.zst', Bun.zstdCompressSync(rollout));

    const reading = await run(
      readCodexRollout('/home/test/.codex/sessions/rollout-thread.jsonl', { captureDetail: true }),
      storage,
    );

    expect(reading.filePath).toBe('/home/test/.codex/sessions/rollout-thread.jsonl');
    expect(reading.path).toBe('/home/test/.codex/sessions/rollout-thread.jsonl.zst');
    expect(reading.analysis).not.toBeNull();
  });
});

describe('the Codex state database', () => {
  const stateDb = '.codex/state_5.sqlite';
  const thread = {
    createdAt: null,
    cwd: '/work/state',
    firstUser: null,
    id: 'thread',
    model: 'gpt-fixture',
    source: null,
    threadSource: 'user',
    updatedAt: null,
  };

  class FlakyStorage extends TestMemoryStorage {
    closes = 0;
    opens = 0;
    failures: string[];

    constructor(failures: string[]) {
      super();
      this.failures = failures;
    }

    override openDatabase(dbPath: string) {
      this.opens++;
      const operation = this.failures.shift();
      if (operation) {
        return Effect.fail(new LocalHistoryError({ cause: new Error('fixture'), operation, path: dbPath }));
      }
      return super.openDatabase(dbPath).pipe(
        Effect.map((database) => ({
          ...database,
          close: database.close.pipe(Effect.tap(() => Effect.sync(() => this.closes++))),
        })),
      );
    }
  }

  const withRows = (storage: FlakyStorage) => {
    storage.writeDatabaseRows(stateDb, { includes: ['from threads'] }, [thread]);
    storage.writeDatabaseRows(stateDb, { includes: ['from thread_spawn_edges'] }, []);
    return storage;
  };

  test('is absent without a candidate file, and no read is attempted', async () => {
    const storage = new FlakyStorage([]);

    expect(
      await run(
        withCodexStateDatabase((state) => Effect.succeed(state.kind)),
        storage,
      ),
    ).toBe('absent');
    expect(await run(readCodexThreadMetadata, storage)).toEqual({ failure: null, metadata: new Map() });
    expect(storage.opens).toBe(0);
  });

  test('retries an open whose identity moved, three attempts at most, and closes what it opened', async () => {
    const recovered = withRows(new FlakyStorage(['sqlite.identityChanged', 'sqlite.identityChanged']));
    const read = await run(readCodexThreadMetadata, recovered);

    expect(recovered.opens).toBe(3);
    expect(recovered.closes).toBe(1);
    expect(read.failure).toBeNull();
    expect(read.metadata.get('thread')?.cwd).toBe('/work/state');

    const givenUp = withRows(
      new FlakyStorage(['sqlite.identityChanged', 'sqlite.identityChanged', 'sqlite.identityChanged']),
    );
    const failed = await run(readCodexThreadMetadata, givenUp);

    expect(givenUp.opens).toBe(3);
    expect(failed.failure?.operation).toBe('sqlite.identityChanged');
    expect(failed.metadata.size).toBe(0);
  });

  test('does not retry any other failure, and reports a query failure instead of empty metadata', async () => {
    const unopenable = withRows(new FlakyStorage(['openDatabase']));
    expect((await run(readCodexThreadMetadata, unopenable)).failure?.operation).toBe('openDatabase');
    expect(unopenable.opens).toBe(1);

    const unqueryable = new FlakyStorage([]);
    unqueryable.writeDatabaseRows(stateDb, 'select 1', []);
    const read = await run(readCodexThreadMetadata, unqueryable);
    expect(read.failure?.operation).toBe('sqlite.all');
    expect(unqueryable.closes).toBe(1);
  });
});
