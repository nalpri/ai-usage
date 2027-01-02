import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createLocalHistoryStorage, LocalHistoryStorage } from '@ai-usage/local-machine/local-history';
import { openCodeLaunchQueries } from '@ai-usage/local-machine/opencode-launches';
import { OPENCODE_SCHEMA_SQL } from '@ai-usage/local-machine/opencode-schema';
import {
  OPENCODE_DETAIL_CHILDREN_SQL,
  OPENCODE_DETAIL_MESSAGE_SQL,
  OPENCODE_DETAIL_PARENT_SQL,
  OPENCODE_DETAIL_PROMPT_SQL,
  OPENCODE_DETAIL_SESSION_SQL,
  OPENCODE_DETAIL_TOOL_SQL,
  readOpenCodeSessionAnalysis,
} from '@ai-usage/local-machine/opencode-session-analysis';
import { TestMemoryStorage } from '@ai-usage/local-machine/testing/memory-storage';
import {
  createOpenCodeUnknownSchemaDatabase,
  createOpenCodeV2Database,
  insertV2Message,
  insertV2Session,
  seedOpenCodeV2Scenario,
  v2AssistantData,
} from '@ai-usage/local-machine/testing/opencode-v2-database';
import { parseSessionDetail } from '@ai-usage/report-core/session-detail';
import { Effect } from 'effect';

const OPENCODE_DB = '.local/share/opencode/opencode.db';
const SESSION_ID = 'session-detail';
const SESSION_PARAMETERS = [SESSION_ID, 2] as const;
const CHILDREN_PARAMETERS = [SESSION_ID, 513] as const;
const MESSAGE_PARAMETERS = [SESSION_ID, 2049] as const;
const PARENT_PARAMETERS = [SESSION_ID, SESSION_ID, 1025] as const;
const PROMPT_PARAMETERS = [SESSION_ID, SESSION_ID, 1025] as const;
const TOOL_PARAMETERS = [SESSION_ID, 1025] as const;
const LEGACY_LAUNCH_SQL = openCodeLaunchQueries('legacy', new Set(), 'one-session').join('');
const LEGACY_SCHEMA_ROWS = [{ name: 'message' }, { name: 'part' }, { name: 'session' }];

const temporaryHomes: string[] = [];
afterEach(async () => {
  for (const home of temporaryHomes.splice(0)) {
    await rm(home, { force: true, recursive: true });
  }
});
const makeHome = async (): Promise<string> => {
  const home = await mkdtemp(join(tmpdir(), 'opencode-analysis-'));
  temporaryHomes.push(home);
  return home;
};
const runAtHome = <A, E>(home: string, effect: Effect.Effect<A, E, LocalHistoryStorage>): Promise<A> =>
  Effect.runPromise(effect.pipe(Effect.provideService(LocalHistoryStorage, createLocalHistoryStorage(home))));

const readOpenCodeDetailForTest = (sourceSessionId: string) =>
  readOpenCodeSessionAnalysis(sourceSessionId).pipe(Effect.map((analysis) => analysis?.detail ?? null));

const runWithStorage = <A, E>(effect: Effect.Effect<A, E, LocalHistoryStorage>, storage: TestMemoryStorage) =>
  Effect.runSync(effect.pipe(Effect.provideService(LocalHistoryStorage, storage)));

const writeDetailFixture = (storage: TestMemoryStorage): void => {
  storage.writeDatabaseRows(OPENCODE_DB, OPENCODE_SCHEMA_SQL, LEGACY_SCHEMA_ROWS);
  storage.writeDatabaseRows(
    OPENCODE_DB,
    OPENCODE_DETAIL_SESSION_SQL,
    [{ id: SESSION_ID, time_created: Date.parse('2026-07-19T10:00:00.000Z'), time_updated: null }],
    SESSION_PARAMETERS,
  );
  storage.writeDatabaseRows(OPENCODE_DB, OPENCODE_DETAIL_CHILDREN_SQL, [], CHILDREN_PARAMETERS);
  storage.writeDatabaseRows(OPENCODE_DB, LEGACY_LAUNCH_SQL, [], MESSAGE_PARAMETERS);
  storage.writeDatabaseRows(
    OPENCODE_DB,
    OPENCODE_DETAIL_MESSAGE_SQL,
    [
      {
        id: 'user-1',
        role: 'user',
        parent_id: null,
        created: Date.parse('2026-07-19T10:00:00.000Z'),
        completed: null,
      },
      {
        id: 'assistant-1',
        role: 'assistant',
        parent_id: 'user-1',
        created: Date.parse('2026-07-19T10:00:05.000Z'),
        completed: Date.parse('2026-07-19T10:01:00.000Z'),
        provider_id: 'anthropic',
        model_id: 'claude-sonnet-4-6',
        variant: 'high',
        token_input: 10,
        token_output: 5,
        token_reasoning: 2,
        token_cache_read: 1,
        token_cache_write: 0,
        cost: 1.25,
      },
      {
        id: 'user-2',
        role: 'user',
        parent_id: null,
        created: Date.parse('2026-07-19T11:00:00.000Z'),
        completed: null,
      },
      {
        id: 'assistant-2',
        role: 'assistant',
        parent_id: 'user-2',
        created: Date.parse('2026-07-19T11:00:00.000Z'),
        completed: null,
        provider_id: 'openai',
        model_id: 'gpt-5.4',
        variant: null,
        token_input: 3,
        token_output: 2,
        token_reasoning: 0,
        token_cache_read: 0,
        token_cache_write: 1,
        cost: 0,
      },
    ],
    MESSAGE_PARAMETERS,
  );
  storage.writeDatabaseRows(
    OPENCODE_DB,
    OPENCODE_DETAIL_PROMPT_SQL,
    [
      {
        id: 'prompt-1',
        message_id: 'user-1',
        created: Date.parse('2026-07-19T10:00:00.000Z'),
        text: 'private prompt sentinel',
        text_length: 23,
      },
      {
        id: 'prompt-2',
        message_id: 'user-2',
        created: Date.parse('2026-07-19T11:00:00.000Z'),
        text: 'continue',
        text_length: 8,
      },
    ],
    PROMPT_PARAMETERS,
  );
  storage.writeDatabaseRows(
    OPENCODE_DB,
    OPENCODE_DETAIL_PARENT_SQL,
    [{ message_id: 'user-1' }, { message_id: 'user-2' }],
    PARENT_PARAMETERS,
  );
  storage.writeDatabaseRows(
    OPENCODE_DB,
    OPENCODE_DETAIL_TOOL_SQL,
    [{ message_id: 'assistant-1', tool_count: 2 }],
    TOOL_PARAMETERS,
  );
};

const writeGroupedTurnFixture = (storage: TestMemoryStorage): void => {
  storage.writeDatabaseRows(OPENCODE_DB, OPENCODE_SCHEMA_SQL, LEGACY_SCHEMA_ROWS);
  storage.writeDatabaseRows(
    OPENCODE_DB,
    OPENCODE_DETAIL_SESSION_SQL,
    [{ id: SESSION_ID, time_created: Date.parse('2026-07-19T10:00:00.000Z'), time_updated: null }],
    SESSION_PARAMETERS,
  );
  storage.writeDatabaseRows(OPENCODE_DB, OPENCODE_DETAIL_CHILDREN_SQL, [], CHILDREN_PARAMETERS);
  storage.writeDatabaseRows(OPENCODE_DB, LEGACY_LAUNCH_SQL, [], MESSAGE_PARAMETERS);
  storage.writeDatabaseRows(
    OPENCODE_DB,
    OPENCODE_DETAIL_MESSAGE_SQL,
    [
      {
        id: 'user-1',
        role: 'user',
        parent_id: null,
        created: Date.parse('2026-07-19T10:00:00.000Z'),
        completed: null,
      },
      {
        id: 'assistant-1',
        role: 'assistant',
        parent_id: 'user-1',
        created: Date.parse('2026-07-19T10:00:05.000Z'),
        completed: Date.parse('2026-07-19T10:00:10.000Z'),
        provider_id: 'provider-a',
        model_id: 'small',
        variant: 'low',
        token_input: 2,
        token_output: 3,
        token_reasoning: 0,
        token_cache_read: 0,
        token_cache_write: 0,
        cost: 0.1,
      },
      {
        id: 'assistant-2',
        role: 'assistant',
        parent_id: 'user-1',
        created: Date.parse('2026-07-19T10:00:20.000Z'),
        completed: Date.parse('2026-07-19T10:00:30.000Z'),
        provider_id: 'provider-b',
        model_id: 'large',
        variant: 'high',
        token_input: 10,
        token_output: 10,
        token_reasoning: 0,
        token_cache_read: 0,
        token_cache_write: 0,
        cost: 0.2,
      },
      {
        id: 'assistant-legacy',
        role: 'assistant',
        parent_id: null,
        created: Date.parse('2026-07-19T10:00:40.000Z'),
        completed: Date.parse('2026-07-19T10:00:45.000Z'),
        provider_id: 'provider-a',
        model_id: 'legacy',
        variant: null,
        token_input: 1,
        token_output: 1,
        token_reasoning: 0,
        token_cache_read: 0,
        token_cache_write: 0,
        cost: 0.05,
      },
      {
        id: 'user-internal',
        role: 'user',
        parent_id: null,
        created: Date.parse('2026-07-19T10:00:50.000Z'),
        completed: null,
      },
      {
        id: 'assistant-internal',
        role: 'assistant',
        parent_id: 'user-internal',
        created: Date.parse('2026-07-19T10:00:50.000Z'),
        completed: Date.parse('2026-07-19T10:00:55.000Z'),
        provider_id: 'provider-internal',
        model_id: 'compaction',
        variant: null,
        token_input: 2,
        token_output: 1,
        token_reasoning: 0,
        token_cache_read: 0,
        token_cache_write: 0,
        cost: 0,
      },
    ],
    MESSAGE_PARAMETERS,
  );
  storage.writeDatabaseRows(
    OPENCODE_DB,
    OPENCODE_DETAIL_PROMPT_SQL,
    [
      {
        id: 'prompt-1',
        message_id: 'user-1',
        created: Date.parse('2026-07-19T10:00:00.000Z'),
        text: 'grouped turn prompt',
        text_length: 19,
      },
    ],
    PROMPT_PARAMETERS,
  );
  storage.writeDatabaseRows(OPENCODE_DB, OPENCODE_DETAIL_PARENT_SQL, [{ message_id: 'user-1' }], PARENT_PARAMETERS);
  storage.writeDatabaseRows(
    OPENCODE_DB,
    OPENCODE_DETAIL_TOOL_SQL,
    [
      { message_id: 'assistant-1', tool_count: 1 },
      { message_id: 'assistant-2', tool_count: 2 },
      { message_id: 'assistant-legacy', tool_count: 3 },
      { message_id: 'assistant-internal', tool_count: 1 },
    ],
    TOOL_PARAMETERS,
  );
};

describe('OpenCode session detail', () => {
  test('reads bounded prompts, model phases, reported costs, tools, and partial duration from one session', () => {
    const storage = new TestMemoryStorage();
    writeDetailFixture(storage);

    const detail = runWithStorage(readOpenCodeDetailForTest(SESSION_ID), storage);

    if (!detail) {
      throw new Error('Expected OpenCode session detail');
    }
    expect(parseSessionDetail(detail)).toEqual(detail);
    expect(detail.sourceSessionId).toBe(SESSION_ID);
    expect(detail.startedAt).toBe('2026-07-19T10:00:00.000Z');
    expect(detail.endedAt).toBe('2026-07-19T11:00:00.000Z');
    expect(detail.elapsedDurationMs).toBe(60 * 60_000);
    expect(detail.activeDurationMs).toBe(55_000);
    expect(detail.idleDurationMs).toBe(60 * 60_000 - 55_000);
    expect(detail.durationStatus).toBe('partial');
    expect(detail.models).toEqual(['anthropic/claude-sonnet-4-6', 'openai/gpt-5.4']);
    expect(detail.efforts).toEqual(['high']);
    expect(detail.prompts.map(({ text }) => text)).toEqual(['private prompt sentinel', 'continue']);
    expect(detail.promptsTruncated).toBe(false);
    expect(detail.turnsStatus).toBe('recorded');
    expect(detail.turns).toHaveLength(2);
    expect(detail.turns[0]).toMatchObject({
      durationMs: 55_000,
      effort: 'high',
      effortKind: 'recorded',
      model: 'anthropic/claude-sonnet-4-6',
      intervals: [{ endAt: '2026-07-19T10:01:00.000Z', startAt: '2026-07-19T10:00:05.000Z' }],
      promptIds: ['prompt-1'],
      tokens: { cacheRead: 1, cacheWrite: 0, input: 10, output: 7, total: 18 },
      tools: 2,
    });
    expect(detail.turns[1]).toMatchObject({
      durationMs: null,
      effort: null,
      effortKind: 'unavailable',
      intervals: [],
      model: 'openai/gpt-5.4',
      promptIds: ['prompt-2'],
      timingStatus: 'unavailable',
    });
    expect(detail.phases).toEqual([
      {
        cost: 1.25,
        costKind: 'reported',
        effort: 'high',
        effortKind: 'recorded',
        endAt: '2026-07-19T10:01:00.000Z',
        model: 'anthropic/claude-sonnet-4-6',
        startAt: '2026-07-19T10:00:05.000Z',
        tokens: { cacheRead: 1, cacheWrite: 0, input: 10, output: 7, total: 18 },
      },
      {
        cost: 0,
        costKind: 'reported',
        effort: null,
        effortKind: 'unavailable',
        endAt: '2026-07-19T11:00:00.000Z',
        model: 'openai/gpt-5.4',
        startAt: '2026-07-19T11:00:00.000Z',
        tokens: { cacheRead: 0, cacheWrite: 1, input: 3, output: 2, total: 6 },
      },
    ]);
  });

  test('preserves direct, unresolved, and internal assistant activity in reconcilable turns', () => {
    const storage = new TestMemoryStorage();
    writeGroupedTurnFixture(storage);

    const detail = runWithStorage(readOpenCodeDetailForTest(SESSION_ID), storage);

    if (!detail) {
      throw new Error('Expected grouped OpenCode session detail');
    }
    expect(parseSessionDetail(detail)).toEqual(detail);
    expect(detail.turnsStatus).toBe('partial');
    expect(detail.turns).toHaveLength(3);
    expect(detail.turns[0]).toEqual({
      calls: 2,
      cost: 0.1 + 0.2,
      costKind: 'reported',
      durationMs: 15_000,
      effort: 'high',
      effortKind: 'recorded',
      endAt: '2026-07-19T10:00:30.000Z',
      index: 0,
      intervals: [
        { endAt: '2026-07-19T10:00:10.000Z', startAt: '2026-07-19T10:00:05.000Z' },
        { endAt: '2026-07-19T10:00:30.000Z', startAt: '2026-07-19T10:00:20.000Z' },
      ],
      model: 'provider-b/large',
      promptIds: ['prompt-1'],
      startAt: '2026-07-19T10:00:05.000Z',
      timingStatus: 'recorded',
      tokens: { cacheRead: 0, cacheWrite: 0, input: 12, output: 13, total: 25 },
      tools: 3,
    });
    expect(detail.turns[1]).toMatchObject({
      durationMs: 5000,
      effort: null,
      effortKind: 'unavailable',
      model: 'provider-a/legacy',
      promptIds: [],
      tools: 3,
    });
    expect(detail.turns[2]).toMatchObject({
      durationMs: 5000,
      effort: null,
      effortKind: 'unavailable',
      model: 'provider-internal/compaction',
      promptIds: [],
      tokens: { cacheRead: 0, cacheWrite: 0, input: 2, output: 1, total: 3 },
      tools: 1,
    });
    expect(detail.turns.reduce((total, turn) => total + turn.tokens.total, 0)).toBe(30);
    expect(detail.phases.reduce((total, phase) => total + phase.tokens.total, 0)).toBe(30);
    expect(detail.turns.reduce((total, turn) => total + (turn.durationMs ?? 0), 0)).toBe(detail.activeDurationMs ?? -1);
    expect(detail.activeDurationMs).toBe(25_000);
    expect(detail.elapsedDurationMs).toBe(55_000);
  });

  test('filters synthetic prompt parts in the bounded SQL query', () => {
    const database = new Database(':memory:');
    try {
      database.exec(`
        CREATE TABLE message (
          id TEXT PRIMARY KEY,
          session_id TEXT NOT NULL,
          time_created INTEGER,
          data TEXT NOT NULL
        );
        CREATE TABLE part (
          id TEXT PRIMARY KEY,
          message_id TEXT NOT NULL,
          session_id TEXT NOT NULL,
          time_created INTEGER,
          data TEXT NOT NULL
        );
      `);
      const created = Date.parse('2026-07-19T10:00:00.000Z');
      database
        .query('INSERT INTO message (id, session_id, time_created, data) VALUES (?, ?, ?, ?)')
        .run('user-1', SESSION_ID, created, JSON.stringify({ role: 'user', time: { created } }));
      database
        .query('INSERT INTO message (id, session_id, time_created, data) VALUES (?, ?, ?, ?)')
        .run(
          'user-synthetic',
          SESSION_ID,
          created + 1,
          JSON.stringify({ role: 'user', time: { created: created + 1 } }),
        );
      const insertPart = database.query(
        'INSERT INTO part (id, message_id, session_id, time_created, data) VALUES (?, ?, ?, ?, ?)',
      );
      insertPart.run(
        'prompt-visible',
        'user-1',
        SESSION_ID,
        created,
        JSON.stringify({ text: 'visible', type: 'text' }),
      );
      insertPart.run(
        'prompt-synthetic',
        'user-synthetic',
        SESSION_ID,
        created,
        JSON.stringify({ synthetic: true, text: 'hidden', type: 'text' }),
      );

      const rows = database
        .query<{ id: string }, [string, string, number]>(OPENCODE_DETAIL_PROMPT_SQL)
        .all(SESSION_ID, SESSION_ID, 257);

      expect(rows.map(({ id }) => id)).toEqual(['prompt-visible']);
      const parentRows = database
        .query<{ message_id: string }, [string, string, number]>(OPENCODE_DETAIL_PARENT_SQL)
        .all(SESSION_ID, SESSION_ID, 1025);
      expect(parentRows.map(({ message_id }) => message_id)).toEqual(['user-1']);
    } finally {
      database.close();
    }
  });

  test('binds the requested session id instead of interpolating it into SQL', () => {
    const storage = new TestMemoryStorage();
    const sourceSessionId = "session' OR 1=1";
    storage.writeDatabaseRows(OPENCODE_DB, OPENCODE_SCHEMA_SQL, LEGACY_SCHEMA_ROWS);
    storage.writeDatabaseRows(OPENCODE_DB, OPENCODE_DETAIL_SESSION_SQL, [], [sourceSessionId, 2]);

    expect(runWithStorage(readOpenCodeDetailForTest(sourceSessionId), storage)).toBeNull();
  });

  test('marks internal turn attribution and open duration partial without dropping recorded metrics', () => {
    const storage = new TestMemoryStorage();
    writeDetailFixture(storage);
    storage.writeDatabaseRows(OPENCODE_DB, OPENCODE_DETAIL_PROMPT_SQL, [], PROMPT_PARAMETERS);
    storage.writeDatabaseRows(OPENCODE_DB, OPENCODE_DETAIL_PARENT_SQL, [], PARENT_PARAMETERS);

    const detail = runWithStorage(readOpenCodeDetailForTest(SESSION_ID), storage);

    if (!detail) {
      throw new Error('Expected partial OpenCode session detail');
    }
    expect(parseSessionDetail(detail)).toEqual(detail);
    expect(detail.turnsStatus).toBe('partial');
    expect(detail.durationStatus).toBe('partial');
    expect(detail.prompts).toEqual([]);
    expect(detail.turns).toHaveLength(2);
    expect(detail.turns.every(({ promptIds }) => promptIds.length === 0)).toBe(true);
    expect(detail.turns.reduce((total, turn) => total + turn.tokens.total, 0)).toBe(24);
    expect(detail.phases.reduce((total, phase) => total + phase.tokens.total, 0)).toBe(24);
    expect(detail.turns.reduce((total, turn) => total + (turn.durationMs ?? 0), 0)).toBe(detail.activeDurationMs ?? -1);
  });

  test('reads a session_v2 session: rounds by sequence, prompts from message text, tools from content', async () => {
    const home = await makeHome();
    const scenario = await seedOpenCodeV2Scenario(home);
    const t0 = scenario.times.v2ContentStartMs;

    const analysis = await runAtHome(home, readOpenCodeSessionAnalysis(scenario.ids.v2Content));

    if (!analysis) {
      throw new Error('Expected session_v2 analysis');
    }
    const { detail } = analysis;
    expect(parseSessionDetail(detail)).toEqual(detail);
    expect(detail.prompts).toEqual([
      { id: 'v2-user-1', text: 'Run the v2 fixture', timestamp: new Date(t0).toISOString(), truncated: false },
    ]);
    expect(detail.turns).toHaveLength(1);
    expect(detail.turns[0]).toMatchObject({
      calls: 3,
      durationMs: 71_000,
      effort: 'high',
      model: 'openai/gpt-6.1-sol',
      promptIds: ['v2-user-1'],
      timingStatus: 'recorded',
      tokens: { cacheRead: 20, cacheWrite: 4, input: 56, output: 17, total: 97 },
      tools: 3,
    });
    expect(detail.turnsStatus).toBe('recorded');
    expect(detail.durationStatus).toBe('recorded');
    expect(detail.efforts).toEqual(['high']);
    expect(detail.models).toEqual(['openai/gpt-6.1-sol']);
    expect(detail.startedAt).toBe(new Date(t0).toISOString());
    expect(detail.endedAt).toBe(new Date(t0 + 111_000).toISOString());
    expect(detail.activeDurationMs).toBe(71_000);
    expect(detail.coverage.grouping).toEqual({ omittedCount: 0, reasons: [], status: 'complete' });
    expect(analysis.projection).toEqual({
      calls: 3,
      durationMs: 71_000,
      modelSegments: [
        { model: 'openai/gpt-6.1-sol', tokens: { cacheRead: 20, cacheWrite: 4, input: 56, output: 17, total: 97 } },
      ],
      partial: false,
      tokens: { cacheRead: 20, cacheWrite: 4, input: 56, output: 17, total: 97 },
      tools: 3,
      turns: 1,
    });
  });

  test('keeps Claude Agent SDK turns in the transcript but out of the usage projection', async () => {
    const home = await makeHome();
    const scenario = await seedOpenCodeV2Scenario(home);

    const mixed = await runAtHome(home, readOpenCodeSessionAnalysis(scenario.ids.mixed));
    const claudeAgentOnly = await runAtHome(home, readOpenCodeSessionAnalysis(scenario.ids.claudeAgentOnly));

    if (!mixed) {
      throw new Error('Expected the mixed-provider analysis');
    }
    // The detail is a transcript: both turns, both models, the Claude turn's tools.
    expect(mixed.detail.turns.map(({ model, tools, tokens }) => ({ model, tools, total: tokens.total }))).toEqual([
      { model: 'claude-agent/opus', tools: 2, total: 59 },
      { model: 'openai/gpt-5.5', tools: 1, total: 15 },
    ]);
    expect(mixed.detail.models).toEqual(['claude-agent/opus', 'openai/gpt-5.5']);
    // The projection mirrors the report row: owned usage only, marked as a lower bound.
    expect(mixed.projection).toEqual({
      calls: 1,
      durationMs: 3000,
      modelSegments: [
        { model: 'openai/gpt-5.5', tokens: { cacheRead: 0, cacheWrite: 0, input: 12, output: 3, total: 15 } },
      ],
      partial: true,
      tokens: { cacheRead: 0, cacheWrite: 0, input: 12, output: 3, total: 15 },
      tools: 1,
      turns: 2,
    });
    // No OpenCode usage at all: no row, so no detail to reconcile.
    expect(claudeAgentOnly).toBeNull();
  });

  test('reads a partially migrated session once per message across both schemas', async () => {
    const home = await makeHome();
    const scenario = await seedOpenCodeV2Scenario(home);
    const a = scenario.times.sharedStartMs;

    const analysis = await runAtHome(home, readOpenCodeSessionAnalysis(scenario.ids.shared));

    if (!analysis) {
      throw new Error('Expected mixed-schema analysis');
    }
    const { detail } = analysis;
    expect(parseSessionDetail(detail)).toEqual(detail);
    // A migrated prompt is read from its legacy part record, so it keeps the
    // part's identity; the migration copy of the same message is skipped.
    expect(detail.prompts.map(({ id, text }) => ({ id, text }))).toEqual([
      { id: 'shared-user-part', text: 'go' },
      { id: 'shared-legacy-user-part', text: 'more' },
    ]);
    expect(detail.turns.map(({ calls, promptIds, tokens, tools }) => ({ calls, promptIds, tokens, tools }))).toEqual([
      {
        calls: 1,
        promptIds: ['shared-user-part'],
        tokens: { cacheRead: 0, cacheWrite: 0, input: 100, output: 10, total: 110 },
        tools: 2,
      },
      {
        calls: 1,
        promptIds: ['shared-legacy-user-part'],
        tokens: { cacheRead: 0, cacheWrite: 0, input: 50, output: 5, total: 55 },
        tools: 1,
      },
    ]);
    expect(detail.turnsStatus).toBe('recorded');
    expect(detail.startedAt).toBe(new Date(a).toISOString());
    expect(detail.endedAt).toBe(new Date(a + 16_000).toISOString());
    expect(analysis.projection).toMatchObject({ calls: 2, durationMs: 10_000, partial: false, tools: 3, turns: 2 });
    expect(analysis.projection.tokens).toEqual({ cacheRead: 0, cacheWrite: 0, input: 150, output: 15, total: 165 });

    const legacyOnly = await runAtHome(home, readOpenCodeSessionAnalysis(scenario.ids.legacyOnly));
    expect(legacyOnly?.projection).toMatchObject({ calls: 1, tools: 0, turns: 0 });
    const v2Only = await runAtHome(home, readOpenCodeSessionAnalysis(scenario.ids.v2Only));
    expect(v2Only?.projection).toMatchObject({ calls: 1, tools: 0, turns: 0 });
    expect(v2Only?.detail.models).toEqual(['opencode-go/minimax-m3']);
  });

  test('fails on a database without a known session schema instead of answering null', async () => {
    const home = await makeHome();
    const databasePath = await createOpenCodeUnknownSchemaDatabase(home);

    const result = await runAtHome(home, readOpenCodeSessionAnalysis('any-session').pipe(Effect.result));

    expect(result._tag).toBe('Failure');
    if (result._tag === 'Failure') {
      expect(result.failure).toMatchObject({ operation: 'opencode.schema', path: databasePath });
    }
  });

  test('lists child sessions by parent id without inventing a spawning turn', () => {
    const storage = new TestMemoryStorage();
    writeDetailFixture(storage);
    storage.writeDatabaseRows(
      OPENCODE_DB,
      OPENCODE_DETAIL_CHILDREN_SQL,
      [
        { id: 'child-a', title: 'Explore the schema' },
        { id: 'child-b', title: null },
        { id: SESSION_ID, title: 'self-reference is ignored' },
      ],
      CHILDREN_PARAMETERS,
    );

    const detail = runWithStorage(readOpenCodeDetailForTest(SESSION_ID), storage);

    if (!detail) {
      throw new Error('Expected OpenCode session detail with children');
    }
    expect(parseSessionDetail(detail)).toEqual(detail);
    expect(detail.children).toEqual([
      {
        agentType: null,
        evidence: 'opencode-session-parent',
        label: 'Explore the schema',
        sourceSessionId: 'child-a',
        spawnTurnIndex: null,
      },
      {
        agentType: null,
        evidence: 'opencode-session-parent',
        label: null,
        sourceSessionId: 'child-b',
        spawnTurnIndex: null,
      },
    ]);
    expect(detail.coverage.childDiscovery.status).toBe('complete');
    expect(detail.coverage.interactionAttribution).toEqual({
      omittedCount: 2,
      reasons: ['launch-not-recorded'],
      status: 'partial',
    });
    expect(detail.interactions).toEqual([]);
  });

  test('caps the deduplicated children of both schemas at the detail contract bound', async () => {
    const home = await makeHome();
    const database = await createOpenCodeV2Database(home, { legacy: true });
    const parent = 'many-children';
    const at = Date.parse('2026-09-01T09:00:00.000Z');
    try {
      const insertLegacySession = database.prepare('INSERT INTO session VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
      const insertCurrentSession = database.prepare(
        'INSERT INTO session_v2 (id, project_id, parent_id, slug, directory, title, version, time_created, time_updated) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      );
      database.transaction(() => {
        // A migrated parent: present in both session tables, so both child lists are read.
        insertLegacySession.run(parent, null, 'Parent', '/work/parent', 0, 0, at, at);
        insertCurrentSession.run(parent, 'project', null, 'slug-parent', '/work/parent', 'Parent', '1', at, at);
        database.prepare('INSERT INTO message VALUES (?, ?, ?, ?)').run(
          'parent-assistant',
          parent,
          at,
          JSON.stringify({
            cost: 0,
            modelID: 'gpt-5.5',
            parentID: null,
            providerID: 'openai',
            role: 'assistant',
            time: { completed: at + 1000, created: at },
            tokens: { input: 4, output: 2 },
          }),
        );
        // Each schema stays under its own bound of 512; only their union exceeds it.
        for (let index = 0; index < 300; index++) {
          insertLegacySession.run(`legacy-child-${index}`, parent, null, '/work/parent', 0, 0, at + index, at + index);
          insertCurrentSession.run(
            `v2-child-${index}`,
            'project',
            parent,
            `slug-${index}`,
            '/work/parent',
            null,
            '1',
            at,
            at,
          );
        }
      })();
    } finally {
      database.close();
    }

    const analysis = await runAtHome(home, readOpenCodeSessionAnalysis(parent));

    if (!analysis) {
      throw new Error('Expected analysis for the parent session');
    }
    const { detail } = analysis;
    expect(detail.children).toHaveLength(512);
    expect(new Set(detail.children.map((child) => child.sourceSessionId)).size).toBe(512);
    expect(detail.coverage.childDiscovery).toEqual({
      omittedCount: null,
      reasons: ['child-budget'],
      status: 'partial',
    });
    // The capped list satisfies the detail contract instead of failing its parse.
    expect(parseSessionDetail(detail)).toEqual(detail);
  });

  test('links each recorded launch to its child and round, and keeps a call without a child', async () => {
    const home = await makeHome();
    const database = await createOpenCodeV2Database(home, { legacy: true });
    const parent = 'launching-parent';
    const at = Date.parse('2026-11-05T09:00:00.000Z');
    const model = { id: 'gpt-6.1-sol', providerID: 'openai' };
    const launch = (id: string, offset: number, state: object) => ({
      id,
      name: 'subagent',
      state: { input: { agent: 'explore', description: `Do ${id}` }, ...state },
      time: { created: at + offset },
      type: 'tool',
    });
    try {
      insertV2Session(database, { directory: '/work/fixture', id: parent, title: 'Parent' }, at);
      for (const id of ['child-done', 'child-running', 'child-part', 'child-silent']) {
        insertV2Session(database, { directory: '/work/fixture', id, parentId: parent, title: id }, at + 1000);
      }
      const message = (id: string, seq: number, type: string, offset: number, data: string) =>
        insertV2Message(database, { data, id, seq, sessionId: parent, type }, at + offset);
      message('user-1', 1, 'user', 0, JSON.stringify({ text: 'split the work', time: { created: at } }));
      message(
        'assistant-1',
        2,
        'assistant',
        1000,
        v2AssistantData(model, { input: 5, output: 5 }, { completed: at + 9000, created: at + 1000 }, [
          launch('call-done', 2000, { metadata: { sessionID: 'child-done' }, status: 'completed' }),
          launch('call-failed', 3000, { error: 'refused', status: 'error' }),
        ]),
      );
      message('user-2', 3, 'user', 10_000, JSON.stringify({ text: 'go on', time: { created: at + 10_000 } }));
      message(
        'assistant-2',
        4,
        'assistant',
        11_000,
        v2AssistantData(model, { input: 5, output: 5 }, { created: at + 11_000 }, [
          launch('call-again', 12_000, {
            input: { agent: 'explore', description: 'Again', sessionID: 'child-done' },
            metadata: { sessionID: 'child-done' },
            status: 'completed',
          }),
          launch('call-running', 13_000, { metadata: { sessionID: 'child-running' }, status: 'running' }),
        ]),
      );
      // OpenCode's later storage: the tool item in its own row, its message content left empty.
      database
        .prepare('INSERT INTO session_part VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .run(
          'assistant-2',
          parent,
          1,
          'tool',
          'call-part',
          at + 14_000,
          at + 14_000,
          JSON.stringify(launch('call-part', 14_000, { metadata: { sessionID: 'child-part' }, status: 'completed' })),
        );
    } finally {
      database.close();
    }

    const detail = (await runAtHome(home, readOpenCodeSessionAnalysis(parent)))?.detail;

    if (!detail) {
      throw new Error('Expected analysis for the launching session');
    }
    expect(parseSessionDetail(detail)).toEqual(detail);
    const offsetOf = (iso: string) => Date.parse(iso) - at;
    expect(
      detail.interactions.map((entry) => [
        entry.toolUseId,
        entry.kind,
        entry.childSourceSessionId,
        entry.turnIndex,
        offsetOf(entry.at),
      ]),
    ).toEqual([
      ['call-done', 'spawn', 'child-done', 0, 2000],
      ['call-failed', 'spawn', null, 0, 3000],
      ['call-again', 'message', 'child-done', 1, 12_000],
      ['call-running', 'spawn', 'child-running', 1, 13_000],
      ['call-part', 'spawn', 'child-part', 1, 14_000],
    ]);
    const links = new Map(detail.children.map((child) => [child.sourceSessionId, child]));
    expect(links.get('child-done')).toMatchObject({
      agentType: 'explore',
      evidence: 'opencode-task-part',
      spawnTurnIndex: 0,
    });
    expect(links.get('child-part')).toMatchObject({ evidence: 'opencode-task-part', spawnTurnIndex: 1 });
    expect(links.get('child-silent')).toMatchObject({ evidence: 'opencode-session-parent', spawnTurnIndex: null });
    expect(detail.coverage.childDiscovery).toEqual({
      omittedCount: 1,
      reasons: ['child-result-missing'],
      status: 'partial',
    });
    expect(detail.coverage.interactionAttribution).toEqual({
      omittedCount: 1,
      reasons: ['launch-not-recorded'],
      status: 'partial',
    });
  });

  test('reads a legacy task call once when the migrated copy repeats it', async () => {
    const home = await makeHome();
    const database = await createOpenCodeV2Database(home, { legacy: true });
    const parent = 'legacy-parent';
    const at = Date.parse('2026-09-02T09:00:00.000Z');
    const tool = {
      callID: 'call-task',
      state: {
        input: { description: 'Review it', subagent_type: 'review' },
        metadata: { sessionId: 'legacy-child' },
        status: 'completed',
        time: { end: at + 5000, start: at + 2000 },
      },
      tool: 'task',
      type: 'tool',
    };
    try {
      const session = database.prepare('INSERT INTO session VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
      session.run(parent, null, 'Parent', '/work/fixture', 0, 0, at, at);
      session.run('legacy-child', parent, 'Child', '/work/fixture', 0, 0, at + 2000, at + 5000);
      insertV2Session(database, { directory: '/work/fixture', id: parent, title: 'Parent' }, at);
      const time = { completed: at + 6000, created: at + 1000 };
      database.prepare('INSERT INTO message VALUES (?, ?, ?, ?)').run(
        'assistant',
        parent,
        at + 1000,
        JSON.stringify({
          modelID: 'gpt-5.5',
          providerID: 'openai',
          role: 'assistant',
          time,
          tokens: { input: 4, output: 2 },
        }),
      );
      database
        .prepare('INSERT INTO part VALUES (?, ?, ?, ?, ?)')
        .run('part', 'assistant', parent, at + 2000, JSON.stringify(tool));
      insertV2Message(
        database,
        {
          data: v2AssistantData({ id: 'gpt-5.5', providerID: 'openai' }, { input: 4, output: 2 }, time, [
            { ...tool, id: 'migrated-id', name: 'task' },
          ]),
          id: 'assistant',
          seq: 1,
          sessionId: parent,
          type: 'assistant',
        },
        at + 1000,
      );
    } finally {
      database.close();
    }

    const detail = (await runAtHome(home, readOpenCodeSessionAnalysis(parent)))?.detail;

    expect(
      detail?.interactions.map(({ at: launchedAt, toolUseId }) => [Date.parse(launchedAt) - at, toolUseId]),
    ).toEqual([[2000, 'call-task']]);
    expect(detail?.children).toEqual([
      {
        agentType: 'review',
        evidence: 'opencode-task-part',
        label: 'Child',
        sourceSessionId: 'legacy-child',
        spawnTurnIndex: 0,
      },
    ]);
    expect(detail?.coverage.childDiscovery.status).toBe('complete');
    expect(detail?.coverage.interactionAttribution.status).toBe('complete');
  });
});
