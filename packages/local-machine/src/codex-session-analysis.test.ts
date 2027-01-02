import { describe, expect, test } from 'bun:test';
import path from 'node:path';
import { parseSessionDetail, type SessionDetail } from '@ai-usage/report-core/session-detail';
import { Effect } from 'effect';
import { readCodexSessionAnalysis } from './codex-session-analysis';
import {
  type CodexSession,
  type CodexThreadMetadata,
  createCodexSessionParser,
  mergeCodexThreadMetadata,
  resolveCodexRolloutFiles,
} from './codex-session-reading';
import { LocalHistoryError } from './errors';
import { HISTORY_SCAN_MAX_FILES } from './history-budgets';
import { LocalHistoryStorage } from './local-history';
import { TestMemoryStorage } from './testing/memory-storage';

// The Codex session detail read alone, without collection (moved from local-collectors in plan 146 C2),
// and the metadata merge it shares with collection.

const jsonl = (...events: unknown[]) => `${events.map((event) => JSON.stringify(event)).join('\n')}\n`;
const runWithStorage = <A, E>(effect: Effect.Effect<A, E, LocalHistoryStorage>, storage: TestMemoryStorage) =>
  Effect.runPromise(effect.pipe(Effect.provideService(LocalHistoryStorage, storage)));
const readCodexDetailForTest = (sourceSessionId: string) =>
  readCodexSessionAnalysis(sourceSessionId).pipe(Effect.map((analysis) => analysis?.detail ?? null));
const requireSessionDetail = (detail: SessionDetail | null): SessionDetail => {
  if (!detail) {
    throw new Error('Expected a Codex session detail');
  }
  return detail;
};

class CountingCodexDatabaseStorage extends TestMemoryStorage {
  databaseOpens = 0;

  override openDatabase(dbPath: string) {
    this.databaseOpens++;
    return super.openDatabase(dbPath);
  }
}

const rolloutEvents = (id: string, turns: number): unknown[] => {
  const events: unknown[] = [
    { timestamp: '2026-09-01T08:00:00.000Z', type: 'session_meta', payload: { id, cwd: '/work/archive' } },
  ];
  for (let turn = 1; turn <= turns; turn++) {
    const minute = String(turn * 2).padStart(2, '0');
    events.push(
      { timestamp: `2026-09-01T08:${minute}:00.000Z`, payload: { type: 'task_started', turn_id: `turn-${turn}` } },
      {
        timestamp: `2026-09-01T08:${minute}:00.100Z`,
        type: 'turn_context',
        payload: { effort: 'high', model: 'gpt-5.6-sol', turn_id: `turn-${turn}` },
      },
      {
        timestamp: `2026-09-01T08:${minute}:30.000Z`,
        type: 'event_msg',
        payload: {
          type: 'token_count',
          info: {
            total_token_usage: {
              total_tokens: 42 * turn,
              input_tokens: 30 * turn,
              cached_input_tokens: 10 * turn,
              output_tokens: 12 * turn,
            },
          },
        },
      },
      {
        timestamp: `2026-09-01T08:${minute}:59.000Z`,
        payload: { type: 'task_complete', turn_id: `turn-${turn}`, duration_ms: 59_000 },
      },
    );
  }
  return events;
};
const archive = (...events: unknown[]) => Bun.zstdCompressSync(jsonl(...events));

const parityModel = 'gpt-5.6-sol';
/** One rollout: its session_meta, then one native turn per cumulative total. */
const parityRollout = (input: {
  readonly id: string;
  readonly meta?: Record<string, unknown>;
  readonly minute: number;
  readonly totals: readonly number[];
}) => {
  const at = (second: number) =>
    `2026-01-01T00:${String(input.minute).padStart(2, '0')}:${String(second).padStart(2, '0')}.000Z`;
  const turns = input.totals.flatMap((total, index) => {
    const turnId = `${input.id}-turn-${index + 1}`;
    const second = 1 + index * 10;
    return [
      { timestamp: at(second), type: 'event_msg', payload: { type: 'task_started', turn_id: turnId } },
      { timestamp: at(second + 1), type: 'turn_context', payload: { model: parityModel, turn_id: turnId } },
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
    { timestamp: at(0), type: 'session_meta', payload: { id: input.id, cwd: '/work/parity', ...input.meta } },
    ...turns,
  );
};

describe('the Codex session detail', () => {
  test('reads state metadata for a detail lineage through one database lease', async () => {
    const storage = new CountingCodexDatabaseStorage();
    const sessionIds = ['single-lease-root', 'single-lease-parent', 'single-lease-child'];
    for (const [index, sessionId] of sessionIds.entries()) {
      const parentSessionId = index === 0 ? null : sessionIds[index - 1]!;
      storage.writeText(
        `.codex/sessions/2026/${sessionId}.jsonl`,
        jsonl({
          timestamp: `2026-01-01T00:00:0${index}.000Z`,
          type: 'session_meta',
          payload: {
            id: sessionId,
            cwd: '/work/single-lease',
            ...(parentSessionId === null
              ? {}
              : { source: { subagent: { thread_spawn: { parent_thread_id: parentSessionId } } } }),
          },
        }),
      );
      storage.writeDatabaseRows(
        '.codex/state_5.sqlite',
        { includes: ['from threads', 'where id = ?'] },
        [
          {
            createdAt: null,
            cwd: '/work/single-lease',
            firstUser: null,
            id: sessionId,
            model: null,
            source: null,
            threadSource: index === 0 ? null : 'subagent',
            title: null,
            updatedAt: null,
          },
        ],
        [sessionId],
      );
      storage.writeDatabaseRows(
        '.codex/state_5.sqlite',
        { includes: ['from thread_spawn_edges', 'where child_thread_id = ?'] },
        parentSessionId === null ? [] : [{ child: sessionId, parent: parentSessionId }],
        [sessionId],
      );
    }

    const analysis = await runWithStorage(readCodexSessionAnalysis('single-lease-child'), storage);

    expect(analysis).not.toBeNull();
    expect(storage.databaseOpens).toBe(1);
  });

  test('prefers exact rollout names and continues through suffix collisions', async () => {
    const rollout = (sourceSessionId: string) =>
      jsonl(
        {
          timestamp: '2026-01-01T00:00:00.000Z',
          type: 'session_meta',
          payload: { cwd: '/work/suffix-collision', id: sourceSessionId },
        },
        {
          timestamp: '2026-01-01T00:00:01.000Z',
          payload: { type: 'task_started', turn_id: `${sourceSessionId}-turn` },
        },
        {
          timestamp: '2026-01-01T00:00:02.000Z',
          type: 'turn_context',
          payload: { model: 'gpt-5.6-codex', turn_id: `${sourceSessionId}-turn` },
        },
        {
          timestamp: '2026-01-01T00:00:03.000Z',
          payload: { type: 'task_complete', turn_id: `${sourceSessionId}-turn` },
        },
      );
    const exactStorage = new TestMemoryStorage();
    exactStorage.writeText('.codex/sessions/2026/z-target.jsonl', rollout('z-target'));
    exactStorage.writeText('.codex/sessions/2026/target.jsonl', rollout('target'));

    const exactAnalysis = await runWithStorage(readCodexSessionAnalysis('target'), exactStorage);

    expect(exactAnalysis?.detail.sourceSessionId).toBe('target');

    const fallbackStorage = new TestMemoryStorage();
    fallbackStorage.writeText('.codex/sessions/2026/z-target.jsonl', rollout('z-target'));
    fallbackStorage.writeText('.codex/sessions/2026/a-target.jsonl', rollout('target'));

    const fallbackAnalysis = await runWithStorage(readCodexSessionAnalysis('target'), fallbackStorage);

    expect(fallbackAnalysis?.detail.sourceSessionId).toBe('target');
  });

  test('prices a task that switched models like its phases and reports turns past the budget', async () => {
    const storage = new TestMemoryStorage();
    const tokenCount = (timestamp: string, total: number, input: number, output: number) => ({
      timestamp,
      type: 'event_msg',
      payload: {
        type: 'token_count',
        info: {
          total_token_usage: {
            total_tokens: total,
            input_tokens: input,
            cached_input_tokens: 0,
            output_tokens: output,
          },
        },
      },
    });
    storage.writeText(
      '.codex/sessions/2026/rollout-2026-01-01T00-00-00-switch-thread.jsonl',
      jsonl(
        { timestamp: '2026-01-01T00:00:00.000Z', type: 'session_meta', payload: { id: 'switch-thread', cwd: '/work' } },
        { timestamp: '2026-01-01T00:01:00.000Z', payload: { type: 'task_started', turn_id: 'turn-1' } },
        {
          timestamp: '2026-01-01T00:01:00.010Z',
          type: 'turn_context',
          payload: { model: 'gpt-5.6-sol', turn_id: 'turn-1' },
        },
        {
          timestamp: '2026-01-01T00:01:00.040Z',
          type: 'event_msg',
          payload: { type: 'user_message', message: 'Switch' },
        },
        tokenCount('2026-01-01T00:02:00.000Z', 1000, 1000, 0),
        {
          timestamp: '2026-01-01T00:02:30.000Z',
          type: 'turn_context',
          payload: { model: 'gpt-5.6-terra', turn_id: 'turn-1' },
        },
        tokenCount('2026-01-01T00:03:00.000Z', 2000, 2000, 0),
        { timestamp: '2026-01-01T00:04:00.000Z', payload: { type: 'task_complete', turn_id: 'turn-1' } },
      ),
    );
    const detail = await runWithStorage(readCodexDetailForTest('switch-thread'), storage);
    expect(detail?.turns).toHaveLength(1);
    const phaseCost = detail?.phases.reduce((total, phase) => total + (phase.cost ?? 0), 0) ?? Number.NaN;
    expect(detail?.turns[0]?.costKind).toBe('approximate');
    expect(detail?.turns[0]?.cost).toBeCloseTo(phaseCost, 10);
    expect(detail?.turns[0]?.calls).toBeNull();

    const busy = new TestMemoryStorage();
    const events: unknown[] = [
      { timestamp: '2026-01-01T00:00:00.000Z', type: 'session_meta', payload: { id: 'busy-thread', cwd: '/work' } },
    ];
    const base = Date.parse('2026-01-01T00:01:00.000Z');
    for (let index = 0; index < 1025; index += 1) {
      const start = new Date(base + index * 10_000);
      events.push(
        { timestamp: start.toISOString(), payload: { type: 'task_started', turn_id: `turn-${index}` } },
        {
          timestamp: new Date(start.getTime() + 10).toISOString(),
          type: 'turn_context',
          payload: { model: 'gpt-5.6-sol', turn_id: `turn-${index}` },
        },
        {
          timestamp: new Date(start.getTime() + 20).toISOString(),
          type: 'event_msg',
          payload: { type: 'user_message', message: `Prompt ${index}` },
        },
        {
          timestamp: new Date(start.getTime() + 5000).toISOString(),
          payload: { type: 'task_complete', turn_id: `turn-${index}` },
        },
      );
    }
    busy.writeText('.codex/sessions/2026/rollout-2026-01-01T00-00-00-busy-thread.jsonl', jsonl(...events));
    const busyDetail = await runWithStorage(readCodexDetailForTest('busy-thread'), busy);
    expect(busyDetail?.turns).toHaveLength(1024);
    expect(busyDetail?.coverage.grouping).toEqual({ omittedCount: 1, reasons: ['turn-budget'], status: 'partial' });
    expect(busyDetail?.coverage.promptBodies).toEqual({
      omittedCount: 1,
      reasons: ['prompt-body-budget', 'prompt-budget'],
      status: 'partial',
    });
    expect(busyDetail).not.toBeNull();
    expect(parseSessionDetail(busyDetail)).toEqual(busyDetail as SessionDetail);
  });

  test('reads the session detail of a rollout that exists only as an archive', async () => {
    const events = rolloutEvents('detail-thread', 2);
    const compressedStorage = new TestMemoryStorage();
    compressedStorage.writeBytes(
      '.codex/sessions/2026/09/01/rollout-2026-09-01T08-00-00-detail-thread.jsonl.zst',
      archive(...events),
    );
    const plainStorage = new TestMemoryStorage();
    plainStorage.writeText(
      '.codex/sessions/2026/09/01/rollout-2026-09-01T08-00-00-detail-thread.jsonl',
      jsonl(...events),
    );

    const compressedDetail = requireSessionDetail(
      await runWithStorage(readCodexDetailForTest('detail-thread'), compressedStorage),
    );
    const plainDetail = requireSessionDetail(
      await runWithStorage(readCodexDetailForTest('detail-thread'), plainStorage),
    );
    expect(compressedDetail.turns).toHaveLength(2);
    // `observedAt` is the generation time of each read, not a fact about the rollout.
    const { observedAt: _compressedObservedAt, ...compressedFacts } = compressedDetail;
    const { observedAt: _plainObservedAt, ...plainFacts } = plainDetail;
    expect(compressedFacts).toEqual(plainFacts);
  });
});

describe('the Codex rollout list', () => {
  test('keeps one file per rollout stem, plain over archive and active over archived', () => {
    const sessionsDir = '/home/test/.codex/sessions';
    const resolved = resolveCodexRolloutFiles(
      [
        '/home/test/.codex/archived_sessions/rollout-a.jsonl.zst',
        '/home/test/.codex/sessions/2026/09/01/rollout-a.jsonl.zst',
        '/home/test/.codex/sessions/2026/09/01/rollout-b.jsonl.zst',
        '/home/test/.codex/sessions/2026/09/01/rollout-b.jsonl',
        '/home/test/.codex/archived_sessions/rollout-c.jsonl',
        '/home/test/.codex/sessions/2026/09/01/rollout-c.jsonl.zst',
        '/home/test/.codex/archived_sessions/rollout-d.jsonl.zst',
        '/home/test/.codex/sessions/2026/09/02/rollout-e.jsonl',
        '/home/test/.codex/sessions/2026/09/01/rollout-e.jsonl',
      ],
      sessionsDir,
    );
    expect(resolved).toEqual([
      '/home/test/.codex/archived_sessions/rollout-c.jsonl',
      '/home/test/.codex/archived_sessions/rollout-d.jsonl.zst',
      '/home/test/.codex/sessions/2026/09/01/rollout-a.jsonl.zst',
      '/home/test/.codex/sessions/2026/09/01/rollout-b.jsonl',
      '/home/test/.codex/sessions/2026/09/01/rollout-e.jsonl',
    ]);
  });
});

describe('the Codex session detail past the file budget', () => {
  const day = '.codex/sessions/2026/09/01';
  const rollout = (name: string) => `${day}/rollout-2026-09-01T08-00-00-${name}.jsonl`;

  test('fails the detail of a session left out past the file budget instead of answering not found', async () => {
    const storage = new TestMemoryStorage();
    for (let index = 0; index < HISTORY_SCAN_MAX_FILES; index++) {
      storage.writeText(rollout(`kept-${index}`), '');
      storage.setMtime(rollout(`kept-${index}`), 2000);
    }
    storage.writeText(rollout('omitted-thread'), jsonl(...rolloutEvents('omitted-thread', 1)));
    storage.setMtime(rollout('omitted-thread'), 1000);
    const omitted = await runWithStorage(Effect.result(readCodexDetailForTest('omitted-thread')), storage);
    expect(omitted._tag).toBe('Failure');
    if (omitted._tag === 'Failure') {
      expect(omitted.failure).toMatchObject({ operation: 'walkFiles.completenessLimit' });
    }
    storage.setMtime(rollout('omitted-thread'), 3000);
    const kept = requireSessionDetail(await runWithStorage(readCodexDetailForTest('omitted-thread'), storage));
    expect(kept.sourceSessionId).toBe('omitted-thread');
  });

  test('fails the detail of a session whose other copy was left out, as collection holds its row back', async () => {
    const storage = new TestMemoryStorage();
    for (let index = 0; index < HISTORY_SCAN_MAX_FILES - 1; index++) {
      storage.writeText(rollout(`kept-${index}`), '');
      storage.setMtime(rollout(`kept-${index}`), 2000);
    }
    const fuller = `${day}/rollout-2026-09-01T07-00-00-resumed-thread.jsonl`;
    const shorter = `${day}/rollout-2026-09-01T09-00-00-resumed-thread.jsonl`;
    storage.writeText(fuller, jsonl(...rolloutEvents('resumed-thread', 3)));
    storage.writeText(shorter, jsonl(...rolloutEvents('resumed-thread', 1)));
    storage.setMtime(fuller, 1000);
    storage.setMtime(shorter, 3000);

    const omitted = await runWithStorage(Effect.result(readCodexDetailForTest('resumed-thread')), storage);
    expect(omitted._tag).toBe('Failure');
    if (omitted._tag === 'Failure') {
      expect(omitted.failure).toMatchObject({ operation: 'walkFiles.completenessLimit' });
    }
  });
});

describe('the Codex session detail of a session with copies', () => {
  test('the detail parses one copy of a session with every line at a time', async () => {
    class RecordingStorage extends TestMemoryStorage {
      readonly reads: string[] = [];

      override readLines(
        filePath: string,
        visit: (line: string) => void,
        limits: { maxBytes?: number; maxLineBytes?: number } = {},
      ) {
        this.reads.push(path.basename(filePath));
        return super.readLines(filePath, visit, limits);
      }
    }
    const storage = new RecordingStorage();
    storage.writeText(
      '.codex/sessions/2026/01/01/a-resumed-thread.jsonl',
      parityRollout({ id: 'resumed-thread', minute: 1, totals: [400, 900] }),
    );
    storage.writeText(
      '.codex/sessions/2026/01/01/b-resumed-thread.jsonl',
      parityRollout({ id: 'resumed-thread', minute: 9, totals: [300] }),
    );
    storage.writeText(
      '.codex/sessions/2026/01/01/rollout-single-thread.jsonl',
      parityRollout({ id: 'single-thread', minute: 2, totals: [100] }),
    );

    // Every copy is read for its counter alone, then only the kept copy is read again for its detail,
    // so the drawer never holds the detail of two large copies at once.
    const resumed = await runWithStorage(readCodexSessionAnalysis('resumed-thread'), storage);
    expect(storage.reads).toEqual(['a-resumed-thread.jsonl', 'b-resumed-thread.jsonl', 'a-resumed-thread.jsonl']);
    expect(resumed?.projection.tokens?.total).toBe(900);

    storage.reads.length = 0;
    await runWithStorage(readCodexSessionAnalysis('single-thread'), storage);
    expect(storage.reads).toEqual(['rollout-single-thread.jsonl']);
  });
});

describe('the Codex session detail and the state database', () => {
  const thread = (id: string) => ({
    createdAt: null,
    cwd: '/work/from-state',
    firstUser: null,
    id,
    model: null,
    source: null,
    threadSource: 'user',
    updatedAt: null,
  });
  const stateDb = '.codex/state_5.sqlite';
  /** A storage holding one session whose state rows every reader query finds. */
  const withStateRows = <S extends TestMemoryStorage>(storage: S): S => {
    storage.writeText(
      '.codex/sessions/2026/01/01/rollout-state-thread.jsonl',
      parityRollout({ id: 'state-thread', minute: 1, totals: [100] }),
    );
    storage.writeDatabaseRows(stateDb, { includes: ['from threads'] }, [thread('state-thread')]);
    storage.writeDatabaseRows(stateDb, { includes: ['from thread_spawn_edges'] }, []);
    storage.writeDatabaseRows(
      stateDb,
      { includes: ['from threads', 'where id = ?'] },
      [thread('state-thread')],
      ['state-thread'],
    );
    storage.writeDatabaseRows(stateDb, { includes: ['where child_thread_id = ?'] }, [], ['state-thread']);
    storage.writeDatabaseRows(stateDb, { includes: ['where parent_thread_id = ?'] }, [], ['state-thread']);
    return storage;
  };

  class FailingOpenStorage extends TestMemoryStorage {
    failuresLeft: number;
    opens = 0;
    readonly operation: string;

    constructor(failures: number, operation: string) {
      super();
      this.failuresLeft = failures;
      this.operation = operation;
    }

    override openDatabase(dbPath: string) {
      this.opens++;
      if (this.failuresLeft > 0) {
        this.failuresLeft--;
        return Effect.fail(
          new LocalHistoryError({ cause: new Error('fixture'), operation: this.operation, path: dbPath }),
        );
      }
      return super.openDatabase(dbPath);
    }
  }

  test('is retried for the detail while its identity moves, as collection retries it', async () => {
    const storage = withStateRows(new FailingOpenStorage(2, 'sqlite.identityChanged'));

    const analysis = await runWithStorage(readCodexSessionAnalysis('state-thread'), storage);

    expect(storage.opens).toBe(3);
    expect(analysis?.detail.coverage.childDiscovery).toEqual({ omittedCount: 0, reasons: [], status: 'complete' });
  });

  test('that cannot be opened is said in the detail, not shown as no child evidence', async () => {
    const storage = withStateRows(new FailingOpenStorage(1, 'openDatabase'));

    const analysis = await runWithStorage(readCodexSessionAnalysis('state-thread'), storage);

    // Any failure other than a moving identity is not retried.
    expect(storage.opens).toBe(1);
    expect(analysis?.detail.coverage.childDiscovery).toEqual({
      omittedCount: null,
      reasons: ['thread-metadata-unreadable'],
      status: 'unavailable',
    });
  });
});

describe('the Codex thread metadata merge', () => {
  /** Freezes a value and everything it holds, so a write anywhere in it throws (modules are strict). */
  const deepFreeze = <T>(value: T): T => {
    if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
      Object.freeze(value);
      for (const nested of Object.values(value)) {
        deepFreeze(nested);
      }
    }
    return value;
  };
  /** A session whose rollout names its model `codex` in one phase and a real model in another. */
  const parsedSession = (meta: Record<string, unknown> = {}): CodexSession => {
    const parser = createCodexSessionParser();
    for (const event of [
      { timestamp: '2026-01-01T00:00:00.000Z', type: 'session_meta', payload: { id: 'merged-thread', ...meta } },
      { timestamp: '2026-01-01T00:00:01.000Z', type: 'event_msg', payload: { type: 'task_started', turn_id: 't1' } },
      { timestamp: '2026-01-01T00:00:02.000Z', type: 'turn_context', payload: { model: 'codex', turn_id: 't1' } },
      { timestamp: '2026-01-01T00:00:03.000Z', type: 'event_msg', payload: { type: 'task_complete', turn_id: 't1' } },
      { timestamp: '2026-01-01T00:00:04.000Z', type: 'event_msg', payload: { type: 'task_started', turn_id: 't2' } },
      { timestamp: '2026-01-01T00:00:05.000Z', type: 'turn_context', payload: { model: 'gpt-5.6-sol', turn_id: 't2' } },
      { timestamp: '2026-01-01T00:00:06.000Z', type: 'event_msg', payload: { type: 'task_complete', turn_id: 't2' } },
    ]) {
      parser.visit(JSON.stringify(event));
    }
    return parser.finish().session;
  };
  const metadata: CodexThreadMetadata = {
    agentNickname: 'state-agent',
    agentPath: null,
    cwd: '/work/from-state',
    end: null,
    firstUser: 'Handle the child task',
    id: 'merged-thread',
    model: 'gpt-5.9-state',
    parent: 'state-root',
    start: null,
    subagentKind: 'thread-spawn',
    threadSource: 'subagent',
  };

  test('returns a new session and never writes the one it merges into, phases included', () => {
    const session = deepFreeze(parsedSession());
    const before = JSON.stringify(session);

    const merged = mergeCodexThreadMetadata(session, metadata);

    expect(JSON.stringify(session)).toBe(before);
    expect(merged).not.toBe(session);
    expect(merged).toMatchObject({
      agentNickname: 'state-agent',
      cwd: '/work/from-state',
      firstUser: 'Handle the child task',
      parent: 'state-root',
      subagentKind: 'thread-spawn',
      threadSource: 'subagent',
    });
    expect(session.phases.map((phase) => phase.model)).toEqual(['codex', 'gpt-5.6-sol']);
    expect(merged.phases.map((phase) => phase.model)).toEqual(['gpt-5.9-state', 'gpt-5.6-sol']);
    // A phase the merge does not change stays the same value.
    expect(merged.phases[1]).toBe(session.phases[1]);
  });

  test('drops a parent that names the session itself without writing the session', () => {
    const session = deepFreeze(
      parsedSession({ source: { subagent: { thread_spawn: { parent_thread_id: 'merged-thread' } } } }),
    );

    expect(session.parent).toBe('merged-thread');
    expect(mergeCodexThreadMetadata(session, undefined).parent).toBeNull();
    expect(mergeCodexThreadMetadata(session, { ...metadata, parent: 'merged-thread' }).parent).toBeNull();
    expect(session.parent).toBe('merged-thread');
  });

  test('returns the session itself when there is nothing to merge', () => {
    const session = deepFreeze(parsedSession());

    expect(mergeCodexThreadMetadata(session, undefined)).toBe(session);
  });
});
