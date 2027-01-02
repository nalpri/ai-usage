import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { MAX_CLAUDE_RECORDS } from '@ai-usage/local-machine/claude-session-facts';
import { LocalHistoryError, type LocalHistoryWarning } from '@ai-usage/local-machine/errors';
import { createLocalHistoryStorage, LocalHistoryStorage } from '@ai-usage/local-machine/local-history';
import { openCodeLaunchQueries } from '@ai-usage/local-machine/opencode-launches';
import { OPENCODE_SCHEMA_SQL, type OpenCodeSchemaKind } from '@ai-usage/local-machine/opencode-schema';
import { seedHarnessHome } from '@ai-usage/local-machine/testing/harness-home';
import { TestMemoryStorage } from '@ai-usage/local-machine/testing/memory-storage';
import { MAX_SKILL_OBSERVATIONS_PER_SESSION } from '@ai-usage/report-core/skill-observation';
import { Effect } from 'effect';
import {
  CollectionCacheStore,
  createMemoryCollectionCacheStore,
  type MemoryCollectionCacheStore,
} from './collector-cache';
import { HARNESS_ADAPTERS, type HarnessSelection, selectedHarnessAdapters } from './collectors';
import { collectClaudeResult, collectClaudeResultWith } from './collectors/claude';
import { collectCodexResult } from './collectors/codex';
import { collectCursorResult } from './collectors/cursor';
import { collectCursorCsvTurnsResult, cursorCsvTurnKey, declareCursorSourceTurns } from './collectors/cursor-csv';
import {
  classifyOpenCodeTitle,
  collectOpenCodeResult,
  MAX_OPENCODE_SKILL_PARTS,
  OPENCODE_LEGACY_MALFORMED_MESSAGE_SQL,
  OPENCODE_LEGACY_MESSAGE_SQL,
  OPENCODE_LEGACY_SESSION_SQL,
  OPENCODE_LEGACY_TOOL_COUNT_SQL,
  OPENCODE_LEGACY_TURN_SQL,
  OPENCODE_LEGACY_UNRECOGNIZED_ROLE_SQL,
  OPENCODE_V2_MALFORMED_MESSAGE_SQL,
  OPENCODE_V2_MESSAGE_SQL,
  OPENCODE_V2_SESSION_SQL,
  OPENCODE_V2_TOOL_COUNT_SQL,
  OPENCODE_V2_TURN_SQL,
  OPENCODE_V2_UNRECOGNIZED_TYPE_SQL,
  openCodeLegacySkillPartSql,
  openCodeV2SkillPartSql,
  setOpenCodeSkillPartLimitForTesting,
} from './collectors/opencode';

const runWithStorage = <A, E>(effect: Effect.Effect<A, E, LocalHistoryStorage>, storage: TestMemoryStorage) =>
  Effect.runSync(effect.pipe(Effect.provideService(LocalHistoryStorage, storage)));
const runAsyncWithStorage = <A, E>(effect: Effect.Effect<A, E, LocalHistoryStorage>, storage: TestMemoryStorage) =>
  Effect.runPromise(effect.pipe(Effect.provideService(LocalHistoryStorage, storage)));

/** The rows of one collection pass of each harness. */
const collectClaudeRows = collectClaudeResult.pipe(Effect.map((result) => result.rows));
const collectCursorRows = collectCursorResult().pipe(Effect.map((result) => result.rows));
const collectOpenCodeRows = collectOpenCodeResult.pipe(Effect.map((result) => result.rows));
/** The retention notice a Claude collection pass appends to its warnings. */
const claudeRetentionWarnings = collectClaudeResult.pipe(
  Effect.map((result) => result.warnings.filter((warning) => warning.operation === 'claude.settings')),
);
/** The one pass of the single harness a selection names, as the engine's session source runs it. */
const collectSelected = (selection: HarnessSelection & { harness: NonNullable<HarnessSelection['harness']> }) => {
  const [adapter] = selectedHarnessAdapters(selection);
  if (!adapter) {
    throw new Error(`No adapter for ${selection.harness}`);
  }
  return adapter.collectResult;
};

const OPENCODE_DB = '.local/share/opencode/opencode.db';
const OPENCODE_STABLE_DB = '.local/share/opencode/opencode-stable.db';
const OPENCODE_LEGACY_TABLES = ['session', 'message', 'part'] as const;
const OPENCODE_V2_TABLES = ['session_v2', 'session_message'] as const;
/** The `time.completed` OpenCode's migration wrote on every copied message. */
const MIGRATION_STAMP_MS = 1_785_000_000_000;

interface OpenCodeSessionFixture {
  directory: string;
  id: string;
  parent_id?: string | null;
  summary_additions: number;
  summary_deletions: number;
  title: string;
  [column: string]: unknown;
}
/** The metric columns the collector projects out of a message payload in SQL. */
interface OpenCodeMessageFixture {
  completed?: number | string | null;
  cost?: number | null;
  created?: number | string;
  id: string;
  model_id?: string;
  provider_id?: string;
  role?: string;
  session_id: string;
  token_cache_read?: unknown;
  token_cache_write?: unknown;
  token_input?: unknown;
  token_output?: unknown;
  token_reasoning?: unknown;
  tokens_type?: string | null;
  variant?: string | null;
  [column: string]: unknown;
}
interface OpenCodeTableFixture {
  /**
   * Per-session counts of malformed message payloads. The legacy role is inside the payload,
   * so invalid JSON in that table counts for every role.
   */
  malformedMessageRows?: Array<{ n: number; session_id: string }>;
  messages: OpenCodeMessageFixture[];
  sessions: OpenCodeSessionFixture[];
  skillParts?: Array<{ data: string; id?: string; message_id: string; session_id: string; time_created?: number }>;
  tools?: Array<{ message_id: string; n: number; session_id: string }>;
  turns?: Array<{ message_id: string; session_id: string }>;
  /** Grouped counts of message rows of a type (legacy: role) the collector does not know. */
  unrecognizedTypes?: Array<{ n: unknown; type: unknown }>;
}

/** Which of the known OpenCode tables the fixture database declares. */
const writeOpenCodeSchema = (storage: TestMemoryStorage, dbPath: string, tables: readonly string[]) => {
  storage.writeDatabaseRows(
    dbPath,
    OPENCODE_SCHEMA_SQL,
    tables.map((name) => ({ name })),
  );
};

/** No recorded launch: only a parent session's database is asked, and the launch reads have their own tests. */
const writeOpenCodeLaunches = (storage: TestMemoryStorage, dbPath: string, kind: OpenCodeSchemaKind) => {
  for (const sql of openCodeLaunchQueries(kind, new Set(), 'every-parent')) {
    storage.writeDatabaseRows(dbPath, sql, [], [100_000]);
  }
};

const writeOpenCodeLegacyTables = (storage: TestMemoryStorage, dbPath: string, fixture: OpenCodeTableFixture) => {
  storage.writeDatabaseRows(dbPath, OPENCODE_LEGACY_SESSION_SQL, fixture.sessions);
  storage.writeDatabaseRows(dbPath, OPENCODE_LEGACY_TOOL_COUNT_SQL, fixture.tools ?? []);
  storage.writeDatabaseRows(dbPath, OPENCODE_LEGACY_TURN_SQL, fixture.turns ?? []);
  storage.writeDatabaseRows(dbPath, OPENCODE_LEGACY_MESSAGE_SQL, fixture.messages);
  storage.writeDatabaseRows(dbPath, OPENCODE_LEGACY_MALFORMED_MESSAGE_SQL, fixture.malformedMessageRows ?? []);
  storage.writeDatabaseRows(dbPath, OPENCODE_LEGACY_UNRECOGNIZED_ROLE_SQL, fixture.unrecognizedTypes ?? []);
  storage.writeDatabaseRows(dbPath, openCodeLegacySkillPartSql(MAX_OPENCODE_SKILL_PARTS), fixture.skillParts ?? []);
  writeOpenCodeLaunches(storage, dbPath, 'legacy');
};

const writeOpenCodeV2Tables = (storage: TestMemoryStorage, dbPath: string, fixture: OpenCodeTableFixture) => {
  storage.writeDatabaseRows(dbPath, OPENCODE_V2_SESSION_SQL, fixture.sessions);
  storage.writeDatabaseRows(dbPath, OPENCODE_V2_TOOL_COUNT_SQL, fixture.tools ?? []);
  storage.writeDatabaseRows(dbPath, OPENCODE_V2_TURN_SQL, fixture.turns ?? []);
  storage.writeDatabaseRows(dbPath, OPENCODE_V2_MESSAGE_SQL, fixture.messages);
  storage.writeDatabaseRows(dbPath, OPENCODE_V2_MALFORMED_MESSAGE_SQL, fixture.malformedMessageRows ?? []);
  storage.writeDatabaseRows(dbPath, OPENCODE_V2_UNRECOGNIZED_TYPE_SQL, fixture.unrecognizedTypes ?? []);
  storage.writeDatabaseRows(dbPath, openCodeV2SkillPartSql(MAX_OPENCODE_SKILL_PARTS), fixture.skillParts ?? []);
  writeOpenCodeLaunches(storage, dbPath, 'v2');
};

const writeOpenCodeLegacyDatabase = (storage: TestMemoryStorage, dbPath: string, fixture: OpenCodeTableFixture) => {
  writeOpenCodeSchema(storage, dbPath, OPENCODE_LEGACY_TABLES);
  writeOpenCodeLegacyTables(storage, dbPath, fixture);
};

const writeOpenCodeV2Database = (storage: TestMemoryStorage, dbPath: string, fixture: OpenCodeTableFixture) => {
  writeOpenCodeSchema(storage, dbPath, OPENCODE_V2_TABLES);
  writeOpenCodeV2Tables(storage, dbPath, fixture);
};

/** One assistant message as the collector's SQL projects it; both schemas yield the same columns. */
const assistantRow = (
  id: string,
  sessionId: string,
  columns: Omit<OpenCodeMessageFixture, 'id' | 'session_id'>,
): OpenCodeMessageFixture => ({ id, role: 'assistant', session_id: sessionId, tokens_type: 'object', ...columns });

const SOURCE_TURN_KEY = /^[0-9a-f]{32}$/;
const CURSOR_DB = '.config/Cursor/User/globalStorage/state.vscdb';
const CURSOR_COMPOSER_SQL = "SELECT key, value FROM cursorDiskKV WHERE key LIKE 'composerData:%'";
const CURSOR_TOKEN_SQL =
  "SELECT key, value FROM cursorDiskKV WHERE key LIKE 'bubbleId:%' AND value LIKE '%\"inputTokens\"%'";
const CURSOR_USER_SQL = "SELECT key, value FROM cursorDiskKV WHERE key LIKE 'bubbleId:%' AND value LIKE '%\"type\":1%'";
const CURSOR_WORKSPACES = '.config/Cursor/User/workspaceStorage';
const CURSOR_WORKSPACE_SQL = "SELECT value FROM ItemTable WHERE key = 'composer.composerData'";

const writeCursorWorkspace = (storage: TestMemoryStorage, hash: string, folder: string, composerIds: string[]) => {
  storage.writeText(`${CURSOR_WORKSPACES}/${hash}/workspace.json`, JSON.stringify({ folder }));
  storage.writeDatabaseRows(`${CURSOR_WORKSPACES}/${hash}/state.vscdb`, CURSOR_WORKSPACE_SQL, [
    { value: JSON.stringify({ allComposers: composerIds.map((composerId) => ({ type: 'head', composerId })) }) },
  ]);
};

const jsonl = (...events: unknown[]) => `${events.map((event) => JSON.stringify(event)).join('\n')}\n`;

const cursorCsv = (rows: string[]) =>
  [
    'Date,User,Cloud Agent ID,Automation ID,Kind,Model,Max Mode,Input (w/ Cache Write),Input (w/o Cache Write),Cache Read,Output Tokens,Total Tokens,Cost',
    ...rows,
  ].join('\n');

describe('DB-backed Harness collectors', () => {
  test('aggregates redacted metric warnings per harness while preserving valid neighboring records', () => {
    const claudeStorage = new TestMemoryStorage();
    claudeStorage.writeText(
      '.claude/projects/-work-ai-usage/metrics.jsonl',
      jsonl(
        {
          type: 'assistant',
          timestamp: '2026-04-25T08:00:00.000Z',
          requestId: 'invalid',
          message: { id: 'invalid', usage: { input_tokens: 'private-invalid-value' } },
        },
        {
          type: 'assistant',
          timestamp: '2026-04-25T08:01:00.000Z',
          requestId: 'valid',
          message: { id: 'valid', usage: { input_tokens: 10, output_tokens: 5 } },
        },
      ),
    );
    const claude = runWithStorage(HARNESS_ADAPTERS.claude.collectResult, claudeStorage);

    const cursorStorage = new TestMemoryStorage();
    cursorStorage.writeDatabaseRows(CURSOR_DB, CURSOR_COMPOSER_SQL, [
      { key: 'composerData:cursor-session', value: JSON.stringify({ name: 'Cursor session', createdAt: 1 }) },
    ]);
    cursorStorage.writeDatabaseRows(CURSOR_DB, CURSOR_TOKEN_SQL, [
      {
        key: 'bubbleId:cursor-session:invalid',
        value: JSON.stringify({ tokenCount: { inputTokens: -1 } }),
      },
      {
        key: 'bubbleId:cursor-session:valid',
        value: JSON.stringify({ tokenCount: { inputTokens: 10, outputTokens: 5 } }),
      },
    ]);
    cursorStorage.writeDatabaseRows(CURSOR_DB, CURSOR_USER_SQL, []);
    const cursor = runWithStorage(HARNESS_ADAPTERS.cursor.collectResult, cursorStorage);

    const openCodeStorage = new TestMemoryStorage();
    writeOpenCodeLegacyDatabase(openCodeStorage, OPENCODE_DB, {
      sessions: [
        { id: 'open-session', title: 'Open session', directory: '/work', summary_additions: 0, summary_deletions: 0 },
      ],
      messages: [
        assistantRow('invalid-message', 'open-session', { token_input: 'private-invalid-value' }),
        assistantRow('valid-message', 'open-session', { token_input: 10, token_output: 5 }),
      ],
    });
    const opencode = runWithStorage(HARNESS_ADAPTERS.opencode.collectResult, openCodeStorage);

    for (const result of [claude, cursor, opencode]) {
      const warnings = result.warnings.filter((warning) => warning.operation === 'metricValidation');
      expect(warnings).toHaveLength(1);
      expect(warnings[0]?.message).toContain('Rejected 1 malformed');
      expect(JSON.stringify(warnings)).not.toContain('private-invalid-value');
      expect(result.rows).toHaveLength(1);
    }
  });

  test('reports one failing harness while keeping successful harness rows', async () => {
    const storage = new TestMemoryStorage();
    storage.writeText('.codex/session_index.jsonl', jsonl({ id: 'codex-thread', thread_name: 'Fixture thread' }));
    storage.writeText(
      '.codex/sessions/2026/codex-thread.jsonl',
      jsonl(
        {
          timestamp: '2026-01-01T00:00:00.000Z',
          type: 'session_meta',
          payload: { id: 'codex-thread', cwd: '/work/fixture-project' },
        },
        {
          timestamp: '2026-01-01T00:01:00.000Z',
          payload: { type: 'message', role: 'user', content: [{ input_text: 'Build the report' }] },
        },
        {
          timestamp: '2026-01-01T00:02:00.000Z',
          payload: {
            type: 'token_count',
            info: {
              total_token_usage: {
                total_tokens: 30,
                input_tokens: 12,
                cached_input_tokens: 2,
                output_tokens: 18,
              },
            },
          },
        },
      ),
    );
    // Only the legacy session query has fixture rows: the schema probe fails, so the database read fails.
    storage.writeDatabaseRows(OPENCODE_DB, OPENCODE_LEGACY_SESSION_SQL, [
      {
        id: 'broken-opencode',
        title: 'Broken OpenCode DB',
        directory: '/work/opencode',
        summary_additions: 0,
        summary_deletions: 0,
      },
    ]);

    // The Codex scan can sleep between slices of work, which `runSync` cannot run.
    const [claude, codex, opencode] = await runAsyncWithStorage(
      Effect.forEach(['claude', 'codex', 'opencode'] as const, (harness) => HARNESS_ADAPTERS[harness].collectResult),
      storage,
    );

    // A failed database read is a warning of its own harness, never a failure of the pass.
    expect(codex?.rows.map((row) => row.harness)).toEqual(['Codex']);
    expect(claude?.rows).toEqual([]);
    expect(opencode?.rows).toEqual([]);
    expect(opencode?.warnings[0]?.harness).toBe('opencode');
    expect(opencode?.warnings[0]?.message).toContain('Failed to read OpenCode live database');
    expect(codex?.warnings.some((warning) => warning.harness === 'opencode')).toBe(false);
    // None of these passes retires a session: each carries an empty list, never an absent field (ADR 0089).
    expect([claude, codex, opencode].map((result) => result?.retiredSourceSessionIds)).toEqual([[], [], []]);
  });

  test('collects Claude prompt-history fallbacks when detailed usage files are missing', () => {
    const storage = new TestMemoryStorage();
    storage.writeText(
      '.claude/projects/-work-ai-usage/existing-session.jsonl',
      jsonl({
        type: 'assistant',
        timestamp: '2026-04-25T08:00:00.000Z',
        cwd: '/work/ai-usage',
        requestId: 'request-1',
        message: {
          id: 'message-1',
          model: 'claude-sonnet-4-6',
          usage: {
            input_tokens: 10,
            output_tokens: 5,
            cache_read_input_tokens: 2,
            cache_creation_input_tokens: 1,
          },
        },
      }),
    );
    storage.writeText(
      '.claude/history.jsonl',
      jsonl(
        {
          timestamp: Date.parse('2026-04-24T07:17:43.816Z'),
          project: '/work/ai-usage',
          sessionId: 'missing-session',
          display: 'fait moi un plan pour traiter tous ces findings',
        },
        {
          timestamp: Date.parse('2026-04-24T08:33:07.361Z'),
          project: '/work/ai-usage',
          sessionId: 'missing-session',
          display: 'On a une regression',
        },
        {
          timestamp: Date.parse('2026-04-24T09:00:00.000Z'),
          project: '/work/ai-usage',
          sessionId: 'clear-only',
          display: '/clear',
        },
        {
          timestamp: Date.parse('2026-04-25T08:01:00.000Z'),
          project: '/work/ai-usage',
          sessionId: 'existing-session',
          display: 'existing detailed session',
        },
      ),
    );

    const rows = runWithStorage(collectClaudeRows, storage);
    const unavailable = rows.find((row) => row.usageUnavailable);

    expect(rows).toHaveLength(2);
    expect(rows.some((row) => row.name === 'existing detailed session')).toBe(false);
    expect(rows.some((row) => row.name === '/clear')).toBe(false);
    expect(unavailable?.harness).toBe('Claude Code');
    expect(unavailable?.origin).toBeUndefined();
    expect(unavailable?.originProvenance).toBe('origin-degraded');
    expect(unavailable?.name).toBe('claude missing-');
    expect(unavailable?.titleSource).toBe('id');
    expect(unavailable?.project).toBe('ai-usage');
    expect(unavailable?.tokIn).toBe(0);
    expect(unavailable?.costActual).toBeNull();
    expect(unavailable?.costKnown).toBe(false);
    expect(unavailable?.turns).toBe(2);
    expect(unavailable?.date?.toISOString()).toBe('2026-04-24T07:17:43.816Z');
    expect(unavailable?.endDate?.toISOString()).toBe('2026-04-24T08:33:07.361Z');
  });

  test('collects Claude title provenance and agent parent lineage from transcript files', async () => {
    const storage = new TestMemoryStorage();
    storage.writeText(
      '.claude/projects/-work-ai-usage/parent-session.jsonl',
      jsonl(
        {
          type: 'ai-title',
          timestamp: '2026-04-25T07:59:00.000Z',
          aiTitle: 'Refresh dashboard UX',
        },
        {
          type: 'assistant',
          timestamp: '2026-04-25T08:00:00.000Z',
          cwd: '/work/ai-usage',
          requestId: 'request-1',
          sessionId: 'parent-session',
          message: {
            id: 'message-1',
            model: 'claude-sonnet-4-6',
            usage: {
              input_tokens: 10,
              output_tokens: 5,
              cache_read_input_tokens: 2,
              cache_creation_input_tokens: 1,
            },
          },
        },
      ),
    );
    storage.writeText(
      '.claude/projects/-work-ai-usage/agent-child.jsonl',
      jsonl({
        type: 'assistant',
        timestamp: '2026-04-25T08:01:00.000Z',
        cwd: '/work/ai-usage',
        requestId: 'request-2',
        sessionId: 'parent-session',
        isSidechain: true,
        message: {
          id: 'message-2',
          model: 'claude-sonnet-4-6',
          usage: {
            input_tokens: 6,
            output_tokens: 3,
            cache_read_input_tokens: 0,
            cache_creation_input_tokens: 0,
          },
        },
      }),
    );

    const rows = await Effect.runPromise(collectClaudeRows.pipe(Effect.provideService(LocalHistoryStorage, storage)));
    const parent = rows.find((row) => row.source?.sourceSessionId === 'parent-session');
    const child = rows.find((row) => row.source?.sourceSessionId === 'agent-child');

    expect(parent?.name).toBe('Refresh dashboard UX');
    expect(parent?.origin).toBe('human');
    expect(parent?.titleSource).toBe('ai');
    expect(child?.origin).toBe('subagent');
    expect(child?.source?.parentSourceSessionId).toBe('parent-session');
    expect(child?.titleSource).toBe('agent-role');
    expect(child?.subagent).toBe(true);
  });

  test('collects the launch mode a root Claude transcript declares, and none for its sidechain', async () => {
    const storage = new TestMemoryStorage();
    const assistant = (requestId: string, extra: Record<string, unknown>) => ({
      type: 'assistant',
      timestamp: '2026-04-25T08:00:00.000Z',
      cwd: '/work/ai-usage',
      entrypoint: 'sdk-cli',
      requestId,
      message: {
        id: `message-${requestId}`,
        model: 'claude-sonnet-4-6',
        usage: { input_tokens: 10, output_tokens: 5 },
      },
      ...extra,
    });
    storage.writeText(
      '.claude/projects/-work-ai-usage/print-session.jsonl',
      jsonl(assistant('request-1', { sessionId: 'print-session' })),
    );
    storage.writeText(
      '.claude/projects/-work-ai-usage/agent-print-child.jsonl',
      jsonl(assistant('request-2', { isSidechain: true, sessionId: 'print-session' })),
    );
    storage.writeText(
      '.claude/projects/-work-ai-usage/sdk-session.jsonl',
      jsonl(assistant('request-3', { entrypoint: 'sdk-ts', sessionId: 'sdk-session' })),
    );
    const collect = () =>
      Effect.runPromise(collectClaudeRows.pipe(Effect.provideService(LocalHistoryStorage, storage)));

    for (const rows of [await collect(), await collect()]) {
      const root = rows.find((row) => row.source?.sourceSessionId === 'print-session');
      const child = rows.find((row) => row.source?.sourceSessionId === 'agent-print-child');
      const sdk = rows.find((row) => row.source?.sourceSessionId === 'sdk-session');
      expect(root?.origin).toBe('human');
      expect(root?.source?.launchMode).toBe('exec');
      expect(child?.origin).toBe('subagent');
      expect(child?.source && 'launchMode' in child.source).toBe(false);
      expect(sdk?.origin).toBe('human');
      expect(sdk?.source && 'launchMode' in sdk.source).toBe(false);
    }
  });

  test('keeps an untimed Claude report duration unavailable', () => {
    const storage = new TestMemoryStorage();
    storage.writeText(
      '.claude/projects/-work-ai-usage/untimed-session.jsonl',
      jsonl(
        {
          type: 'user',
          timestamp: '2026-04-25T08:00:00.000Z',
          uuid: 'untimed-user',
          cwd: '/work/ai-usage',
          message: { content: 'Investigate the unavailable timing case' },
        },
        {
          type: 'assistant',
          timestamp: '2026-04-25T08:01:00.000Z',
          uuid: 'untimed-assistant',
          parentUuid: 'untimed-user',
          requestId: 'untimed-request',
          message: {
            id: 'untimed-message',
            model: 'claude-sonnet-4-6',
            usage: { input_tokens: 10, output_tokens: 5 },
          },
        },
      ),
    );

    const [row] = runWithStorage(collectClaudeRows, storage);

    expect(row?.durationMs).toBeNull();
  });

  test('attributes Claude tokens and API value to each message model', () => {
    const storage = new TestMemoryStorage();
    storage.writeText(
      '.claude/projects/-work-ai-usage/multi-model-session.jsonl',
      jsonl(
        {
          type: 'assistant',
          timestamp: '2026-04-25T08:00:00.000Z',
          requestId: 'sonnet-request',
          message: {
            id: 'sonnet-message',
            model: 'claude-sonnet-4-6',
            usage: { input_tokens: 1_000_000 },
          },
        },
        {
          type: 'assistant',
          timestamp: '2026-04-25T08:01:00.000Z',
          requestId: 'opus-request',
          message: {
            id: 'opus-message',
            model: 'claude-opus-4-6',
            usage: { output_tokens: 1_000_000 },
          },
        },
        {
          type: 'assistant',
          timestamp: '2026-04-25T08:02:00.000Z',
          requestId: 'unpriced-request',
          message: {
            id: 'unpriced-message',
            model: 'private-unpriced-model',
            usage: { input_tokens: 500_000 },
          },
        },
      ),
    );

    const [row] = runWithStorage(collectClaudeRows, storage);

    expect(row?.models).toEqual(['claude-sonnet-4-6', 'claude-opus-4-6', 'private-unpriced-model']);
    expect(row?.modelSegments).toEqual([
      {
        model: 'claude-sonnet-4-6',
        tokIn: 1_000_000,
        tokOut: 0,
        tokCr: 0,
        tokCw: 0,
        costApprox: 3,
        costKnown: true,
      },
      {
        model: 'claude-opus-4-6',
        tokIn: 0,
        tokOut: 1_000_000,
        tokCr: 0,
        tokCw: 0,
        costApprox: 25,
        costKnown: true,
      },
      {
        model: 'private-unpriced-model',
        tokIn: 500_000,
        tokOut: 0,
        tokCr: 0,
        tokCw: 0,
        costApprox: 0,
        costKnown: false,
      },
    ]);
    expect(row?.costApprox).toBe(28);
    expect(row?.costKnown).toBe(false);
  });

  test('warns when Claude Code is set to delete transcripts at the lossy default', () => {
    const storage = new TestMemoryStorage();

    // No settings.json at all -> the 30-day default applies, so we warn.
    const missing = runWithStorage(claudeRetentionWarnings, storage);
    expect(missing).toHaveLength(1);
    expect(missing[0]?.harness).toBe('claude');
    expect(missing[0]?.operation).toBe('claude.settings');
    expect(missing[0]?.message).toContain('30 days');
    expect(missing[0]?.message).toContain('unset');

    // Explicit value at or below the default still prunes history -> warn with the value.
    storage.writeText('.claude/settings.json', JSON.stringify({ cleanupPeriodDays: 7 }));
    const low = runWithStorage(claudeRetentionWarnings, storage);
    expect(low).toHaveLength(1);
    expect(low[0]?.message).toContain('7 days');
    expect(low[0]?.message).toContain('set to 7');

    // Raising the value beyond the default keeps history -> stay quiet.
    storage.writeText('.claude/settings.json', JSON.stringify({ cleanupPeriodDays: 3650 }));
    expect(runWithStorage(claudeRetentionWarnings, storage)).toHaveLength(0);
  });

  test('puts the retention notice after every warning of the Claude pass itself', () => {
    const storage = new TestMemoryStorage();
    storage.writeText(
      '.claude/projects/-work-ai-usage/metrics.jsonl',
      jsonl({
        type: 'assistant',
        timestamp: '2026-04-25T08:00:00.000Z',
        requestId: 'invalid',
        message: { id: 'invalid', usage: { input_tokens: 'not-a-count' } },
      }),
    );

    const result = runWithStorage(collectClaudeResult, storage);

    expect(result.warnings.map(({ operation }) => operation)).toEqual(['metricValidation', 'claude.settings']);
  });

  test('reports unverifiable retention instead of claiming the default when settings cannot be read', () => {
    // Settings that exist but do not parse leave retention unknown; claiming
    // "unset -> 30-day default" here would be a false positive.
    const unparsable = new TestMemoryStorage();
    unparsable.writeText('.claude/settings.json', 'not-json');
    const parseFailure = runWithStorage(claudeRetentionWarnings, unparsable);
    expect(parseFailure).toHaveLength(1);
    expect(parseFailure[0]?.message).toContain('could not be verified');
    expect(parseFailure[0]?.message).not.toContain('is unset, so');

    // Same when the read itself fails (permissions, size budget, …).
    const unreadable = new TestMemoryStorage();
    unreadable.writeText(
      '.claude/settings.json',
      JSON.stringify({ cleanupPeriodDays: 3650, padding: 'x'.repeat(2 * 1024 * 1024) }),
    );
    const readFailure = runWithStorage(claudeRetentionWarnings, unreadable);
    expect(readFailure).toHaveLength(1);
    expect(readFailure[0]?.message).toContain('could not be verified');
  });

  test('collects OpenCode Usage rows through SQLite fixture storage', () => {
    const storage = new TestMemoryStorage();
    writeOpenCodeLegacyDatabase(storage, OPENCODE_DB, {
      sessions: [
        {
          id: 'session-1',
          parent_id: 'parent-session',
          title: 'Build usage report',
          directory: '/work/ai-usage',
          summary_additions: 12,
          summary_deletions: 3,
        },
      ],
      tools: [{ session_id: 'session-1', message_id: 'assistant-1', n: 2 }],
      turns: [{ session_id: 'session-1', message_id: 'user-1' }],
      messages: [
        assistantRow('assistant-1', 'session-1', {
          completed: '2026-01-01T00:01:00.000Z',
          cost: 0.12,
          created: '2026-01-01T00:00:00.000Z',
          model_id: 'gpt-5.3',
          provider_id: 'openai',
          token_cache_read: 30,
          token_cache_write: 4,
          token_input: 100,
          token_output: 20,
          token_reasoning: 5,
        }),
      ],
    });

    const rows = runWithStorage(collectOpenCodeRows, storage);

    expect(rows).toHaveLength(1);
    expect(rows[0]?.harness).toBe('OpenCode');
    expect(rows[0]?.provider).toBe('OpenAI API');
    expect(rows[0]?.project).toBe('ai-usage');
    expect(rows[0]?.titleSource).toBe('ai');
    expect(rows[0]?.origin).toBe('subagent');
    expect(rows[0]?.source?.parentSourceSessionId).toBe('parent-session');
    expect(rows[0]?.tokOut).toBe(25);
    expect(rows[0]?.costActual).toBe(0.12);
    expect(rows[0]?.durationMs).toBe(60_000);
    expect(rows[0]?.models).toEqual(['openai/gpt-5.3']);
    expect(rows[0]?.turns).toBe(1);
    expect(rows[0]?.tools).toBe(2);
    expect(rows[0]?.linesAdded).toBe(12);
  });

  test('preserves OpenCode provider/model chronology and separates active time from pauses', () => {
    const storage = new TestMemoryStorage();
    const assistant = (id: string, columns: Omit<OpenCodeMessageFixture, 'id' | 'session_id'>) =>
      assistantRow(id, 'mixed-session', columns);
    writeOpenCodeLegacyDatabase(storage, OPENCODE_DB, {
      sessions: [
        {
          id: 'mixed-session',
          parent_id: null,
          title: 'Mixed providers',
          directory: '/work/ai-usage',
          summary_additions: 0,
          summary_deletions: 0,
        },
      ],
      turns: [
        { session_id: 'mixed-session', message_id: 'user-1' },
        { session_id: 'mixed-session', message_id: 'user-2' },
      ],
      messages: [
        assistant('assistant-1', {
          completed: '2026-02-01T00:01:00.000Z',
          cost: 0,
          created: '2026-02-01T00:00:00.000Z',
          model_id: 'gpt-5',
          provider_id: 'openai',
          token_input: 1_100_000,
          token_output: 0,
        }),
        assistant('assistant-2', {
          completed: '2026-02-01T01:01:00.000Z',
          cost: 1,
          created: '2026-02-01T01:00:00.000Z',
          model_id: 'claude-sonnet-4-5',
          provider_id: 'anthropic',
          token_input: 1_000_000,
          token_output: 0,
        }),
        assistant('assistant-3', {
          cost: 0,
          created: '2026-02-01T02:00:00.000Z',
          model_id: 'gpt-5',
          provider_id: 'openai',
          token_input: 200_000,
          token_output: 0,
        }),
        assistant('assistant-4', {
          cost: 0,
          created: '2026-02-01T03:00:00.000Z',
          model_id: 'unpriced-zero-token-model',
          provider_id: 'local',
          token_input: 0,
          token_output: 0,
        }),
        assistant('assistant-5', {
          cost: 0,
          created: '2026-02-01T04:00:00.000Z',
          model_id: 'unpriced-token-model',
          provider_id: 'local',
          token_cache_read: 4,
          token_cache_write: 5,
          token_input: 7,
          token_output: 2,
          token_reasoning: 1,
        }),
      ],
    });

    const [row] = runWithStorage(collectOpenCodeRows, storage);

    expect(row?.origin).toBeUndefined();
    expect(row?.originProvenance).toBe('origin-absent');
    expect(row?.model).toBe('openai/gpt-5');
    expect(row?.models).toEqual([
      'openai/gpt-5',
      'anthropic/claude-sonnet-4-5',
      'local/unpriced-zero-token-model',
      'local/unpriced-token-model',
    ]);
    expect(row?.modelSegments).toEqual([
      {
        costApprox: 1.625,
        costKnown: true,
        model: 'openai/gpt-5',
        tokCr: 0,
        tokCw: 0,
        tokIn: 1_300_000,
        tokOut: 0,
      },
      {
        costApprox: 3,
        costKnown: true,
        model: 'anthropic/claude-sonnet-4-5',
        tokCr: 0,
        tokCw: 0,
        tokIn: 1_000_000,
        tokOut: 0,
      },
      {
        costApprox: 0,
        costKnown: true,
        model: 'local/unpriced-zero-token-model',
        tokCr: 0,
        tokCw: 0,
        tokIn: 0,
        tokOut: 0,
      },
      {
        costApprox: 0,
        costKnown: false,
        model: 'local/unpriced-token-model',
        tokCr: 4,
        tokCw: 5,
        tokIn: 7,
        tokOut: 3,
      },
    ]);
    expect(row?.provider).toBe('Codex sub (OC)');
    expect(row?.costActual).toBe(1);
    expect(row?.costApprox).toBeCloseTo(4.625, 8);
    expect(row?.costKnown).toBe(false);
    expect(row).toMatchObject({ tokCr: 4, tokCw: 5, tokIn: 2_300_007, tokOut: 3 });
    expect(row?.durationMs).toBe(120_000);
    expect(row?.partial).toBe(true);
    expect(row?.turns).toBe(2);
  });

  test('classifies OpenCode generic titles as technical id fallbacks', () => {
    expect(classifyOpenCodeTitle(null, 'session-abcdef').source).toBe('id');
    expect(classifyOpenCodeTitle('  New   session... ', 'session-abcdef')).toEqual({
      name: 'session-ab',
      source: 'id',
    });
    expect(classifyOpenCodeTitle('New session …', 'session-abcdef')).toEqual({
      name: 'session-ab',
      source: 'id',
    });
    expect(classifyOpenCodeTitle('ACP', 'session-abcdef')).toEqual({ name: 'ACP session', source: 'id' });
    expect(classifyOpenCodeTitle('ACP session', 'session-abcdef')).toEqual({ name: 'ACP session', source: 'id' });
    expect(classifyOpenCodeTitle('Build usage report', 'session-abcdef')).toEqual({
      name: 'Build usage report',
      source: 'ai',
    });
  });

  test('collects OpenCode sessions from stable.db without duplicating live.db sessions', () => {
    const storage = new TestMemoryStorage();

    const liveSession = {
      id: 'live-1',
      title: 'Live session',
      directory: '/work/ai-usage',
      summary_additions: 5,
      summary_deletions: 1,
    };
    const stableSession = {
      id: 'stable-1',
      title: 'Stable session',
      directory: '/work/other',
      summary_additions: 3,
      summary_deletions: 0,
    };

    writeOpenCodeLegacyDatabase(storage, OPENCODE_DB, {
      sessions: [liveSession],
      tools: [{ session_id: 'live-1', message_id: 'live-assistant', n: 1 }],
      turns: [{ session_id: 'live-1', message_id: 'live-user' }],
      messages: [
        assistantRow('live-assistant', 'live-1', {
          completed: '2026-02-01T00:01:00.000Z',
          cost: 0.05,
          created: '2026-02-01T00:00:00.000Z',
          model_id: 'claude-4',
          provider_id: 'anthropic',
          token_cache_read: 5,
          token_cache_write: 1,
          token_input: 50,
          token_output: 10,
        }),
      ],
    });

    writeOpenCodeLegacyDatabase(storage, OPENCODE_STABLE_DB, {
      sessions: [stableSession],
      tools: [{ session_id: 'stable-1', message_id: 'stable-assistant', n: 3 }],
      turns: [{ session_id: 'stable-1', message_id: 'stable-user' }],
      messages: [
        assistantRow('stable-assistant', 'stable-1', {
          completed: '2026-01-01T00:02:00.000Z',
          cost: 0,
          created: '2026-01-01T00:00:00.000Z',
          model_id: 'gpt-5',
          provider_id: 'openai',
          token_input: 200,
          token_output: 40,
          token_reasoning: 10,
        }),
      ],
    });

    const rows = runWithStorage(collectOpenCodeRows, storage);

    expect(rows).toHaveLength(2);
    const liveRow = rows.find((r) => r.name === 'Live session');
    const stableRow = rows.find((r) => r.name === 'Stable session');
    expect(liveRow).toBeDefined();
    expect(stableRow).toBeDefined();
    expect(liveRow?.provider).toBe('Anthropic API');
    expect(stableRow?.provider).toBe('Codex sub (OC)');
  });

  test('collects session_v2 usage OpenCode owns and retires sessions the Claude collector counts', () => {
    const storage = new TestMemoryStorage();
    const claudeAgentTurn = {
      cost: 0,
      model_id: 'opus',
      provider_id: 'claude-agent',
      token_cache_read: 30,
      token_cache_write: 4,
      token_input: 100,
      token_output: 20,
      token_reasoning: 5,
      variant: 'implementation',
    };
    writeOpenCodeV2Database(storage, OPENCODE_DB, {
      sessions: [
        {
          id: 'v2-session',
          parent_id: 'v2-parent',
          title: 'Migrate the collector',
          directory: '/work/ai-usage',
          summary_additions: 8,
          summary_deletions: 2,
        },
        {
          id: 'claude-agent-session',
          title: 'Claude Agent SDK through OpenCode',
          directory: '/work/ai-usage',
          summary_additions: 3,
          summary_deletions: 0,
        },
      ],
      // The Claude Agent SDK turn's tool calls are in the Claude transcript too.
      tools: [
        { session_id: 'v2-session', message_id: 'v2-assistant-1', n: 3 },
        { session_id: 'v2-session', message_id: 'v2-assistant-2', n: 1 },
        { session_id: 'claude-agent-session', message_id: 'ca-assistant-1', n: 2 },
      ],
      turns: [
        { session_id: 'v2-session', message_id: 'v2-user-1' },
        { session_id: 'v2-session', message_id: 'v2-user-2' },
        { session_id: 'claude-agent-session', message_id: 'ca-user-1' },
      ],
      messages: [
        assistantRow('v2-assistant-1', 'v2-session', {
          ...claudeAgentTurn,
          completed: 1_793_000_060_000,
          created: 1_793_000_000_000,
        }),
        assistantRow('v2-assistant-2', 'v2-session', {
          completed: 1_793_000_130_000,
          cost: 0,
          created: 1_793_000_120_000,
          model_id: 'gpt-6.1-sol',
          provider_id: 'openai',
          token_cache_read: 0,
          token_cache_write: 0,
          token_input: 10,
          token_output: 2,
          token_reasoning: 0,
          variant: 'high',
        }),
        assistantRow('ca-assistant-1', 'claude-agent-session', {
          ...claudeAgentTurn,
          completed: 1_793_100_060_000,
          created: 1_793_100_000_000,
        }),
      ],
    });

    const result = runWithStorage(collectOpenCodeResult, storage);
    const rows = result.rows;

    // The mixed session keeps the usage OpenCode owns and says it is a lower bound.
    expect(rows).toHaveLength(1);
    expect(rows[0]?.harness).toBe('OpenCode');
    expect(rows[0]?.name).toBe('Migrate the collector');
    expect(rows[0]?.origin).toBe('subagent');
    expect(rows[0]?.source?.parentSourceSessionId).toBe('v2-parent');
    expect(rows[0]?.model).toBe('openai/gpt-6.1-sol');
    expect(rows[0]?.models).toEqual(['openai/gpt-6.1-sol']);
    expect(rows[0]?.provider).toBe('Codex sub (OC)');
    expect(rows[0]).toMatchObject({
      calls: 1,
      partial: true,
      tokCr: 0,
      tokCw: 0,
      tokIn: 10,
      tokOut: 2,
      tools: 1,
      turns: 2,
    });
    expect(rows[0]?.durationMs).toBe(10_000);
    expect(rows[0]?.linesAdded).toBe(8);
    expect(rows[0]?.date?.getTime()).toBe(1_793_000_120_000);
    // The session with only Claude Agent SDK turns is observed and retired, not emitted.
    expect(result.retiredSourceSessionIds).toEqual(['claude-agent-session']);
    expect(result.warnings).toEqual([]);
  });

  test('never retires an OpenCode session that another OpenCode database emits as a row', () => {
    const storage = new TestMemoryStorage();
    writeOpenCodeV2Database(storage, OPENCODE_DB, {
      sessions: [{ id: 'both', title: 'Live copy', directory: '/work', summary_additions: 0, summary_deletions: 0 }],
      messages: [
        assistantRow('live-claude', 'both', {
          cost: 0,
          created: 1_793_000_000_000,
          model_id: 'opus',
          provider_id: 'claude-agent',
          token_input: 5,
          token_output: 1,
        }),
      ],
    });
    writeOpenCodeLegacyDatabase(storage, OPENCODE_STABLE_DB, {
      sessions: [{ id: 'both', title: 'Stable copy', directory: '/work', summary_additions: 0, summary_deletions: 0 }],
      messages: [
        assistantRow('stable-openai', 'both', {
          cost: 0,
          created: 1_780_000_000_000,
          model_id: 'gpt-5.5',
          provider_id: 'openai',
          token_input: 9,
          token_output: 2,
        }),
      ],
    });

    const result = runWithStorage(collectOpenCodeResult, storage);

    expect(result.rows.map((row) => row.source?.sourceSessionId)).toEqual(['both']);
    expect(result.rows[0]).toMatchObject({ calls: 1, provider: 'Codex sub (OC)', tokIn: 9 });
    expect(result.retiredSourceSessionIds).toEqual([]);
  });

  test('never retires an OpenCode session touched by a rejected message (legacy schema)', () => {
    const storage = new TestMemoryStorage();
    const claudeAgentTurn = {
      cost: 0,
      created: 1_793_000_000_000,
      model_id: 'opus',
      provider_id: 'claude-agent',
      token_input: 5,
      token_output: 1,
    };
    writeOpenCodeLegacyDatabase(storage, OPENCODE_DB, {
      sessions: [
        { id: 'damaged', title: 'Damaged', directory: '/work', summary_additions: 0, summary_deletions: 0 },
        { id: 'claude-only', title: 'Claude only', directory: '/work', summary_additions: 0, summary_deletions: 0 },
      ],
      messages: [
        // The native message that would make this an OpenCode row does not decode.
        assistantRow('damaged-openai', 'damaged', {
          cost: 0,
          created: 1_792_000_000_000,
          model_id: 'gpt-5.5',
          provider_id: 'openai',
          token_input: -1,
          token_output: 2,
        }),
        assistantRow('damaged-claude', 'damaged', claudeAgentTurn),
        assistantRow('claude-only-1', 'claude-only', claudeAgentTurn),
      ],
    });

    const result = runWithStorage(collectOpenCodeResult, storage);

    expect(result.rows).toEqual([]);
    // A parse failure is not a positive observation: the damaged session keeps its stored row.
    expect(result.retiredSourceSessionIds).toEqual(['claude-only']);
    expect(result.warnings.map((warning) => [warning.operation, warning.rejectedRecords])).toEqual([
      ['metricValidation', 1],
    ]);
  });

  test('never retires an OpenCode session touched by a malformed assistant row (session_v2)', () => {
    const storage = new TestMemoryStorage();
    const claudeAgentTurn = {
      cost: 0,
      created: 1_793_000_000_000,
      model_id: 'opus',
      provider_id: 'claude-agent',
      token_input: 5,
      token_output: 1,
    };
    writeOpenCodeV2Database(storage, OPENCODE_DB, {
      sessions: [
        { id: 'damaged', title: 'Damaged', directory: '/work', summary_additions: 0, summary_deletions: 0 },
        { id: 'claude-only', title: 'Claude only', directory: '/work', summary_additions: 0, summary_deletions: 0 },
      ],
      // The row the metric read excludes by `json_valid(data)` is counted per session.
      malformedMessageRows: [{ n: 1, session_id: 'damaged' }],
      messages: [
        assistantRow('damaged-claude', 'damaged', claudeAgentTurn),
        assistantRow('claude-only-1', 'claude-only', claudeAgentTurn),
      ],
    });

    const result = runWithStorage(collectOpenCodeResult, storage);

    expect(result.rows).toEqual([]);
    expect(result.retiredSourceSessionIds).toEqual(['claude-only']);
    expect(result.warnings.map((warning) => [warning.operation, warning.rejectedRecords])).toEqual([
      ['metricValidation', 1],
    ]);
  });

  test('never retires a legacy OpenCode session touched by an invalid-JSON message row', () => {
    const storage = new TestMemoryStorage();
    const claudeAgentTurn = {
      cost: 0,
      created: 1_793_000_000_000,
      model_id: 'opus',
      provider_id: 'claude-agent',
      token_input: 5,
      token_output: 1,
    };
    writeOpenCodeLegacyDatabase(storage, OPENCODE_DB, {
      sessions: [
        { id: 'damaged', title: 'Damaged', directory: '/work', summary_additions: 0, summary_deletions: 0 },
        { id: 'claude-only', title: 'Claude only', directory: '/work', summary_additions: 0, summary_deletions: 0 },
      ],
      // The legacy `message` row carries its role inside `data`, so a row the
      // metric read excludes by `json_valid(data)` may have been the native
      // assistant usage. It is counted per session, like the session_v2 one.
      malformedMessageRows: [{ n: 1, session_id: 'damaged' }],
      messages: [
        assistantRow('damaged-claude', 'damaged', claudeAgentTurn),
        assistantRow('claude-only-1', 'claude-only', claudeAgentTurn),
      ],
    });

    const result = runWithStorage(collectOpenCodeResult, storage);

    expect(result.rows).toEqual([]);
    expect(result.retiredSourceSessionIds).toEqual(['claude-only']);
    expect(result.warnings.map((warning) => [warning.operation, warning.rejectedRecords])).toEqual([
      ['metricValidation', 1],
    ]);
  });

  test('counts unknown OpenCode message types under bounded names, an unreadable count as one record', () => {
    const storage = new TestMemoryStorage();
    writeOpenCodeLegacyDatabase(storage, OPENCODE_DB, {
      sessions: [{ id: 'kept', title: 'Kept', directory: '/work', summary_additions: 0, summary_deletions: 0 }],
      messages: [
        assistantRow('kept-1', 'kept', {
          created: 1_793_000_000_000,
          model_id: 'gpt-5.5',
          provider_id: 'openai',
          token_input: 5,
          token_output: 1,
        }),
      ],
      unrecognizedTypes: [
        { n: 2, type: 'odd role/v2' },
        { n: 'not a count', type: 'x'.repeat(80) },
        { n: 1, type: null },
        { n: 1, type: 7 },
      ],
    });

    const result = runWithStorage(collectOpenCodeResult, storage);

    expect(result.rows).toHaveLength(1);
    expect(result.warnings).toEqual([
      {
        harness: 'opencode',
        operation: 'unrecognizedRecordType',
        message: `Ignored 5 opencode history record(s) of a type or layout this reader does not recognize (types: odd-role-v2, ${'x'.repeat(64)}); nothing collected depends on them.`,
        rejectedRecords: 5,
      },
    ]);
  });

  test('reads session_v2 and the legacy session table once per session and once per message', () => {
    const storage = new TestMemoryStorage();
    writeOpenCodeSchema(storage, OPENCODE_DB, [...OPENCODE_LEGACY_TABLES, ...OPENCODE_V2_TABLES]);
    const migrated = {
      completed: 1_780_000_010_000,
      cost: 0,
      created: 1_780_000_000_000,
      model_id: 'gpt-5.3-codex',
      provider_id: 'openai',
      token_input: 100,
      token_output: 10,
    };
    writeOpenCodeV2Tables(storage, OPENCODE_DB, {
      sessions: [
        {
          id: 'shared',
          title: 'Shared (v2 title)',
          directory: '/work/shared',
          summary_additions: 5,
          summary_deletions: 5,
        },
        { id: 'v2-only', title: 'Only in v2', directory: '/work/v2', summary_additions: 1, summary_deletions: 0 },
      ],
      tools: [{ session_id: 'shared', message_id: 'shared-migrated', n: 2 }],
      turns: [{ session_id: 'shared', message_id: 'shared-user' }],
      messages: [
        // The migration copied the message with its tokens but stamped its
        // completion with the migration instant; the legacy record is the truth.
        assistantRow('shared-migrated', 'shared', { ...migrated, completed: MIGRATION_STAMP_MS }),
        assistantRow('v2-only-assistant', 'v2-only', {
          cost: 0,
          created: 1_790_000_000_000,
          model_id: 'minimax-m3',
          provider_id: 'opencode-go',
          token_input: 7,
          token_output: 3,
        }),
      ],
    });
    writeOpenCodeLegacyTables(storage, OPENCODE_DB, {
      sessions: [
        {
          id: 'shared',
          title: 'Shared (legacy title)',
          directory: '/work/shared',
          summary_additions: 0,
          summary_deletions: 0,
        },
        {
          id: 'legacy-only',
          title: 'Only in legacy',
          directory: '/work/legacy',
          summary_additions: 2,
          summary_deletions: 1,
        },
      ],
      // The migrated message keeps its legacy tool parts and user turn; only the
      // legacy-only message and turn add to the session.
      tools: [
        { session_id: 'shared', message_id: 'shared-migrated', n: 2 },
        { session_id: 'shared', message_id: 'shared-legacy-only', n: 1 },
        { session_id: 'legacy-only', message_id: 'legacy-assistant', n: 4 },
      ],
      turns: [
        { session_id: 'shared', message_id: 'shared-user' },
        { session_id: 'shared', message_id: 'shared-legacy-user' },
        { session_id: 'legacy-only', message_id: 'legacy-user' },
      ],
      messages: [
        assistantRow('shared-migrated', 'shared', migrated),
        assistantRow('shared-legacy-only', 'shared', {
          ...migrated,
          completed: 1_779_000_005_000,
          created: 1_779_000_000_000,
          token_input: 50,
          token_output: 5,
        }),
        assistantRow('legacy-assistant', 'legacy-only', {
          completed: 1_770_000_001_000,
          cost: 0.5,
          created: 1_770_000_000_000,
          model_id: 'claude-sonnet-4-5',
          provider_id: 'anthropic',
          token_input: 20,
          token_output: 4,
        }),
      ],
    });

    const rows = runWithStorage(collectOpenCodeRows, storage);
    const byId = new Map(rows.map((row) => [row.source?.sourceSessionId, row]));

    expect([...byId.keys()].sort()).toEqual(['legacy-only', 'shared', 'v2-only']);
    const shared = byId.get('shared');
    expect(shared?.name).toBe('Shared (v2 title)');
    expect(shared?.linesAdded).toBe(5);
    // The migrated message is counted once; the legacy-only message is added.
    expect(shared).toMatchObject({ calls: 2, tokIn: 150, tokOut: 15, tools: 3, turns: 2 });
    expect(shared?.date?.getTime()).toBe(1_779_000_000_000);
    // Dates and duration come from the legacy record, not the migration stamp.
    expect(shared?.endDate?.getTime()).toBe(1_780_000_010_000);
    expect(shared?.durationMs).toBe(15_000);
    expect(shared?.partial).toBe(false);
    expect(byId.get('legacy-only')).toMatchObject({
      calls: 1,
      provider: 'Anthropic API',
      tokIn: 20,
      tools: 4,
      turns: 1,
    });
    expect(byId.get('v2-only')).toMatchObject({ calls: 1, provider: 'OpenCode Go', tokIn: 7 });
  });

  test('warns instead of returning no OpenCode sessions when neither known schema is present', () => {
    const storage = new TestMemoryStorage();
    writeOpenCodeSchema(storage, OPENCODE_DB, ['kv', 'project']);

    const result = runWithStorage(collectOpenCodeResult, storage);

    expect(result.rows).toEqual([]);
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]?.harness).toBe('opencode');
    expect(result.warnings[0]?.operation).toBe('opencode.schema');
    expect(result.warnings[0]?.message).toContain('Failed to read OpenCode live database');
    expect(result.warnings[0]?.message).toContain('session_v2');
    expect(result.observationCompleteness.invocation.truncated).toBe(true);
  });

  test('collects Cursor partial Usage rows through SQLite fixture storage', () => {
    const storage = new TestMemoryStorage();
    storage.writeDatabaseRows(CURSOR_DB, CURSOR_COMPOSER_SQL, [
      {
        key: 'composerData:composer-1',
        value: JSON.stringify({
          name: 'Fix UI',
          isAgentic: true,
          modelConfig: { modelName: 'gpt-5.3' },
          createdAt: Date.parse('2026-01-01T00:00:00.000Z'),
          totalLinesAdded: 7,
          totalLinesRemoved: 2,
        }),
      },
    ]);
    storage.writeDatabaseRows(CURSOR_DB, CURSOR_TOKEN_SQL, [
      {
        key: 'bubbleId:composer-1:assistant-1',
        value: JSON.stringify({ tokenCount: { inputTokens: 10, outputTokens: 5, cacheReadTokens: 2 } }),
      },
    ]);
    storage.writeDatabaseRows(CURSOR_DB, CURSOR_USER_SQL, [
      { key: 'bubbleId:composer-1:user-1', value: JSON.stringify({ type: 1, text: 'Fix the UI' }) },
    ]);

    const rows = runWithStorage(collectCursorRows, storage);

    expect(rows).toHaveLength(1);
    expect(rows[0]?.harness).toBe('Cursor');
    expect(rows[0]?.provider).toBe('Cursor sub');
    expect(rows[0]?.name).toBe('Fix UI');
    expect(rows[0]?.titleSource).toBe('ai');
    expect(rows[0]?.origin).toBeUndefined();
    expect(rows[0]?.originProvenance).toBe('origin-unsupported');
    expect(rows[0]?.partial).toBe(true);
    expect(rows[0]?.tokIn).toBe(10);
    expect(rows[0]?.tokCr).toBe(2);
    expect(rows[0]?.turns).toBe(1);
    expect(rows[0]?.linesDeleted).toBe(2);
  });

  test('surfaces token-less Cursor composers as usage-unavailable rows', () => {
    const storage = new TestMemoryStorage();
    storage.writeDatabaseRows(CURSOR_DB, CURSOR_COMPOSER_SQL, [
      {
        key: 'composerData:tokenless',
        value: JSON.stringify({
          name: 'Refactor agent loop',
          modelConfig: { modelName: 'gpt-5.3' },
          createdAt: Date.parse('2026-03-10T00:00:00.000Z'),
          totalLinesAdded: 9,
          totalLinesRemoved: 4,
        }),
      },
    ]);
    // Recent Cursor bubbles keep the inputTokens field but always at 0.
    storage.writeDatabaseRows(CURSOR_DB, CURSOR_TOKEN_SQL, [
      {
        key: 'bubbleId:tokenless:assistant-1',
        value: JSON.stringify({ tokenCount: { inputTokens: 0, outputTokens: 0 } }),
      },
    ]);
    storage.writeDatabaseRows(CURSOR_DB, CURSOR_USER_SQL, [
      { key: 'bubbleId:tokenless:user-1', value: JSON.stringify({ type: 1, text: 'Refactor the agent loop' }) },
      { key: 'bubbleId:tokenless:user-2', value: JSON.stringify({ type: 1, text: 'And add a test' }) },
    ]);

    const rows = runWithStorage(collectCursorRows, storage);

    expect(rows).toHaveLength(1);
    expect(rows[0]?.harness).toBe('Cursor');
    expect(rows[0]?.name).toBe('Refactor agent loop');
    expect(rows[0]?.titleSource).toBe('ai');
    expect(rows[0]?.usageUnavailable).toBe(true);
    // The composer still names its model; only the token counters are missing.
    expect(rows[0]?.model).toBe('gpt-5.3');
    expect(rows[0]?.tokIn).toBe(0);
    expect(rows[0]?.costActual).toBeNull();
    expect(rows[0]?.costKnown).toBe(false);
    expect(rows[0]?.turns).toBe(2);
    expect(rows[0]?.linesAdded).toBe(9);
    expect(rows[0]?.date?.toISOString()).toBe('2026-03-10T00:00:00.000Z');
  });

  test('attributes Cursor rows to the billed models and the workspace folder', () => {
    const storage = new TestMemoryStorage();
    storage.writeDatabaseRows(CURSOR_DB, CURSOR_COMPOSER_SQL, [
      {
        key: 'composerData:billed',
        value: JSON.stringify({
          name: 'Multi-model composer',
          // The picker said one thing; Cursor's own accounting says the requests went elsewhere.
          modelConfig: { modelName: 'cursor' },
          usageData: {
            'gpt-5': { amount: 2, costInCents: 8 },
            'claude-4-sonnet': { amount: 3, costInCents: 12 },
            'gpt-5-high': { amount: 2, costInCents: 8 },
          },
          createdAt: Date.parse('2026-01-02T00:00:00.000Z'),
          totalLinesAdded: 1,
          totalLinesRemoved: 0,
        }),
      },
      {
        key: 'composerData:selected-only',
        value: JSON.stringify({
          name: 'No accounting yet',
          modelConfig: { modelName: 'gpt-5.3' },
          createdAt: Date.parse('2026-01-03T00:00:00.000Z'),
          totalLinesAdded: 0,
          totalLinesRemoved: 0,
        }),
      },
    ]);
    storage.writeDatabaseRows(CURSOR_DB, CURSOR_TOKEN_SQL, [
      { key: 'bubbleId:billed:a1', value: JSON.stringify({ tokenCount: { inputTokens: 10, outputTokens: 5 } }) },
      { key: 'bubbleId:selected-only:a1', value: JSON.stringify({ tokenCount: { inputTokens: 4, outputTokens: 1 } }) },
    ]);
    storage.writeDatabaseRows(CURSOR_DB, CURSOR_USER_SQL, []);
    writeCursorWorkspace(storage, 'hash-a', 'file:///work/stock', ['billed']);
    // An empty-window workspace has no description and maps nothing.
    storage.writeDatabaseRows(`${CURSOR_WORKSPACES}/hash-empty/state.vscdb`, CURSOR_WORKSPACE_SQL, []);

    const rows = runWithStorage(collectCursorRows, storage);
    const billed = rows.find((row) => row.source?.sourceSessionId === 'billed');
    const selectedOnly = rows.find((row) => row.source?.sourceSessionId === 'selected-only');

    expect(rows).toHaveLength(2);
    expect(billed?.model).toBe('claude-4-sonnet');
    expect(billed?.models).toEqual(['claude-4-sonnet', 'gpt-5', 'gpt-5-high']);
    // No per-model token split exists in the source, so none is invented.
    expect(billed?.modelSegments).toBeUndefined();
    expect(billed?.tokIn).toBe(10);
    expect(billed?.costActual).toBe(0);
    expect(billed?.costQuota).toBe(0.28);
    expect(billed?.project).toBe('stock');
    expect(billed?.projectPath).toBe('/work/stock');
    expect(billed?.source?.sourcePath).toBe('/work/stock');
    expect(selectedOnly?.model).toBe('gpt-5.3');
    expect(selectedOnly?.models).toBeUndefined();
    expect(selectedOnly?.costQuota).toBeUndefined();
    expect(selectedOnly?.project).toBe('');
    expect(selectedOnly?.projectPath).toBeUndefined();
  });

  test('keeps a Cursor composer on its selected model when its usage accounting is malformed', () => {
    const storage = new TestMemoryStorage();
    storage.writeDatabaseRows(CURSOR_DB, CURSOR_COMPOSER_SQL, [
      {
        key: 'composerData:broken',
        value: JSON.stringify({
          name: 'Broken accounting',
          modelConfig: { modelName: 'gpt-5.3' },
          usageData: { 'gpt-5.3': { amount: -1, costInCents: 'twelve' } },
          createdAt: Date.parse('2026-01-02T00:00:00.000Z'),
          totalLinesAdded: 0,
          totalLinesRemoved: 0,
        }),
      },
    ]);
    storage.writeDatabaseRows(CURSOR_DB, CURSOR_TOKEN_SQL, [
      { key: 'bubbleId:broken:a1', value: JSON.stringify({ tokenCount: { inputTokens: 10, outputTokens: 5 } }) },
    ]);
    storage.writeDatabaseRows(CURSOR_DB, CURSOR_USER_SQL, []);

    const result = runWithStorage(HARNESS_ADAPTERS.cursor.collectResult, storage);

    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]?.model).toBe('gpt-5.3');
    expect(result.rows[0]?.costQuota).toBeUndefined();
    expect(result.warnings).toEqual([expect.objectContaining({ operation: 'metricValidation', rejectedRecords: 1 })]);
    expect(JSON.stringify(result.warnings)).not.toContain('twelve');
  });

  test('warns when a Cursor workspace database cannot be read and keeps the other projects', () => {
    const storage = new TestMemoryStorage();
    storage.writeDatabaseRows(CURSOR_DB, CURSOR_COMPOSER_SQL, [
      {
        key: 'composerData:mapped',
        value: JSON.stringify({ name: 'Mapped', createdAt: 1, totalLinesAdded: 0, totalLinesRemoved: 0 }),
      },
      {
        key: 'composerData:unmapped',
        value: JSON.stringify({ name: 'Unmapped', createdAt: 2, totalLinesAdded: 0, totalLinesRemoved: 0 }),
      },
    ]);
    storage.writeDatabaseRows(CURSOR_DB, CURSOR_TOKEN_SQL, [
      { key: 'bubbleId:mapped:a1', value: JSON.stringify({ tokenCount: { inputTokens: 1, outputTokens: 1 } }) },
      { key: 'bubbleId:unmapped:a1', value: JSON.stringify({ tokenCount: { inputTokens: 1, outputTokens: 1 } }) },
    ]);
    storage.writeDatabaseRows(CURSOR_DB, CURSOR_USER_SQL, []);
    writeCursorWorkspace(storage, 'hash-ok', 'file:///work/alpha', ['mapped']);
    storage.writeText(
      `${CURSOR_WORKSPACES}/hash-broken/workspace.json`,
      JSON.stringify({ folder: 'file:///work/beta' }),
    );
    storage.writeText(`${CURSOR_WORKSPACES}/hash-broken/state.vscdb`, '');

    const result = runWithStorage(collectCursorResult(), storage);

    expect(result.rows.find((row) => row.source?.sourceSessionId === 'mapped')?.project).toBe('alpha');
    expect(result.rows.find((row) => row.source?.sourceSessionId === 'unmapped')?.project).toBe('');
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]?.message).toContain('Failed to read a Cursor workspace database');
    expect(result.warnings[0]?.path).toBe(`${storage.home}/${CURSOR_WORKSPACES}/hash-broken/state.vscdb`);
  });

  test('warns about a configured Cursor export path that does not exist and keeps the database rows', () => {
    const storage = new TestMemoryStorage();
    storage.writeDatabaseRows(CURSOR_DB, CURSOR_COMPOSER_SQL, [
      {
        key: 'composerData:local',
        value: JSON.stringify({
          name: 'Local only',
          modelConfig: { modelName: 'gpt-5.3' },
          createdAt: Date.parse('2026-06-03T09:00:00.000Z'),
          totalLinesAdded: 0,
          totalLinesRemoved: 0,
        }),
      },
    ]);
    storage.writeDatabaseRows(CURSOR_DB, CURSOR_TOKEN_SQL, [
      { key: 'bubbleId:local:a1', value: JSON.stringify({ tokenCount: { inputTokens: 10, outputTokens: 5 } }) },
    ]);
    storage.writeDatabaseRows(CURSOR_DB, CURSOR_USER_SQL, []);
    const missingDir = `${storage.home}/.ai-usage/cursor-exports`;
    const emptyDir = `${storage.home}/exports`;
    storage.writeText('exports/README.txt', 'drop Cursor usage exports here');

    const missing = runWithStorage(
      collectSelected({
        harness: 'cursor',
        includeCursor: true,
        cursorCsv: { usageExportDir: missingDir, usageExportPaths: [`${storage.home}/gone.csv`] },
      }),
      storage,
    );
    const empty = runWithStorage(
      collectSelected({
        harness: 'cursor',
        includeCursor: true,
        cursorCsv: { usageExportDir: emptyDir },
      }),
      storage,
    );

    expect(missing.rows).toHaveLength(1);
    expect(missing.rows[0]?.model).toBe('gpt-5.3');
    expect(missing.rows[0]?.tokIn).toBe(10);
    expect(missing.warnings).toEqual([
      expect.objectContaining({ harness: 'cursor', operation: 'cursorCsv.input', path: missingDir }),
      expect.objectContaining({ harness: 'cursor', operation: 'cursorCsv.input', path: `${storage.home}/gone.csv` }),
    ]);
    expect(empty.rows).toEqual(missing.rows);
    expect(empty.warnings).toEqual([]);
  });

  test('ingests Cursor CSV through the Cursor harness before publishing rows', () => {
    const storage = new TestMemoryStorage();
    const exportPath = `${storage.home}/cursor.csv`;
    storage.writeDatabaseRows(CURSOR_DB, CURSOR_COMPOSER_SQL, [
      {
        key: 'composerData:tokenless',
        value: JSON.stringify({
          name: 'Refactor agent loop',
          modelConfig: { modelName: 'gpt-5.3' },
          createdAt: Date.parse('2026-06-03T09:00:00.000Z'),
          totalLinesAdded: 9,
          totalLinesRemoved: 4,
        }),
      },
    ]);
    storage.writeDatabaseRows(CURSOR_DB, CURSOR_TOKEN_SQL, [
      {
        key: 'bubbleId:tokenless:assistant-1',
        value: JSON.stringify({ tokenCount: { inputTokens: 0, outputTokens: 0 } }),
      },
    ]);
    storage.writeDatabaseRows(CURSOR_DB, CURSOR_USER_SQL, [
      { key: 'bubbleId:tokenless:user-1', value: JSON.stringify({ type: 1, text: 'Refactor the agent loop' }) },
    ]);
    storage.writeText(
      'cursor.csv',
      cursorCsv([
        '"2026-06-03T09:00:57.773Z","alex@example.com","","","Included","claude-opus-4-8-thinking-high","No","20","10","100","5","135","1.50"',
        '"2026-06-03T12:00:00.000Z","alex@example.com","","","On-Demand","claude-4.5-sonnet","No","0","7","50","3","60","0.40"',
      ]),
    );

    const result = runWithStorage(
      collectSelected({
        harness: 'cursor',
        includeCursor: true,
        cursorCsv: { usageExportPaths: [exportPath], clusterGapMs: 5 * 60_000, user: 'alex@example.com' },
      }),
      storage,
    );
    const rows = result.rows as Array<
      (typeof result.rows)[number] & {
        source?: { artifactPath?: string | null; sourcePath?: string | null; sourceSessionId: string | null };
      }
    >;

    expect(rows).toHaveLength(2);
    const matched = rows.find((row) => row.source?.sourceSessionId === 'tokenless');
    const orphan = rows.find((row) => row.name.startsWith('Cursor export'));

    expect(matched?.usageUnavailable).toBeUndefined();
    expect(matched?.model).toBe('claude-opus-4-8-thinking-high');
    expect(matched?.tokIn).toBe(10);
    expect(matched?.tokCw).toBe(20);
    expect(matched?.tokCr).toBe(100);
    expect(matched?.tokOut).toBe(5);
    expect(matched?.modelSegments).toEqual([
      {
        model: 'claude-opus-4-8-thinking-high',
        tokIn: 10,
        tokOut: 5,
        tokCr: 100,
        tokCw: 20,
        costApprox: 0.000_35,
        costKnown: true,
      },
    ]);
    expect(matched?.costApprox).toBe(0.000_35);
    expect(matched?.costKnown).toBe(true);
    expect(matched?.costQuota).toBe(1.5);
    expect(matched?.linesAdded).toBe(9);
    expect(orphan?.source?.artifactPath).toBe(exportPath);
    expect(orphan?.source?.sourcePath).toBeUndefined();
    expect(orphan?.costActual).toBe(0.4);
    expect(result.warnings).toEqual([]);
  });

  test('defers Cursor CSV import while the Cursor database cannot be read', () => {
    const storage = new TestMemoryStorage();
    const exportPath = `${storage.home}/cursor.csv`;
    storage.writeText(CURSOR_DB, '');
    storage.writeText(
      'cursor.csv',
      cursorCsv([
        '"2026-06-03T12:00:00.000Z","alex@example.com","","","On-Demand","claude-4.5-sonnet","No","0","7","50","3","60","0.40"',
      ]),
    );

    const result = runWithStorage(
      collectSelected({
        harness: 'cursor',
        includeCursor: true,
        cursorCsv: { usageExportPaths: [exportPath], clusterGapMs: 5 * 60_000, user: 'alex@example.com' },
      }),
      storage,
    );

    // Every turn would become an orphan row beside the stored session row holding it: nothing is
    // emitted, and the export waits on disk for a pass with a readable database.
    expect(result.rows).toEqual([]);
    expect(result.warnings).toEqual([
      expect.objectContaining({
        harness: 'cursor',
        message: expect.stringContaining('Failed to read Cursor database'),
      }),
      {
        harness: 'cursor',
        message: 'Cursor CSV export not reconciled: the Cursor database could not be read',
        operation: 'cursorCsv.deferred',
      },
    ]);
  });
});

describe('Cursor export supersession', () => {
  const EXPORTS = 'exports';
  const turn = (minute: string, tokens = 15) =>
    `"2026-07-30T${minute}:00.000Z","alex@example.com","","","On-Demand","gpt-5","No","0","${tokens - 5}","0","5","${tokens}","0.01"`;
  const writeExport = (storage: TestMemoryStorage, name: string, minutes: readonly string[], mtimeMs: number) => {
    storage.writeText(`${EXPORTS}/${name}`, cursorCsv(minutes.map((minute) => turn(minute))));
    storage.setMtime(`${EXPORTS}/${name}`, mtimeMs);
  };
  const collect = (storage: TestMemoryStorage, csv: Parameters<typeof collectCursorResult>[0] = {}) =>
    runWithStorage(
      collectCursorResult({ usageExportDir: `${storage.home}/${EXPORTS}`, clusterGapMs: 5 * 60_000, ...csv }),
      storage,
    );
  const window = (row: { date: Date | null; endDate: Date | null } | undefined) => [
    row?.date?.toISOString().slice(11, 16),
    row?.endDate?.toISOString().slice(11, 16),
  ];

  test('pairs the row an older export alone produced with the newer row that extends its cluster', () => {
    const storage = new TestMemoryStorage();
    writeExport(storage, 'a-older.csv', ['10:00', '10:02'], 1000);
    const olderOnly = collect(storage);
    writeExport(storage, 'b-newer.csv', ['10:00', '10:02', '10:04'], 2000);

    const result = collect(storage);

    expect(result.rows.map(window)).toEqual([['10:00', '10:04']]);
    expect(result.supersededSessionlessRows).toHaveLength(1);
    expect(result.supersededSessionlessRows?.[0]?.row).toEqual(olderOnly.rows[0]);
    expect(result.supersededSessionlessRows?.[0]?.supersededBy).toBe(result.rows[0]);
  });

  test('pairs an older row with a separate newer cluster only when the emitted row changed key', () => {
    const newerReadFirst = new TestMemoryStorage();
    writeExport(newerReadFirst, 'b-older.csv', ['10:00', '10:02'], 1000);
    const olderOnly = collect(newerReadFirst);
    writeExport(newerReadFirst, 'a-newer.csv', ['10:00', '10:02', '11:00'], 2000);
    const olderReadFirst = new TestMemoryStorage();
    writeExport(olderReadFirst, 'a-older.csv', ['10:00', '10:02'], 1000);
    writeExport(olderReadFirst, 'b-newer.csv', ['10:00', '10:02', '11:00'], 2000);

    const changedKey = collect(newerReadFirst);
    const sameKey = collect(olderReadFirst);

    // Read first, the newer export lends its path to the 10:00 cluster: the older row's key is gone.
    expect(changedKey.rows.map(window)).toEqual([
      ['10:00', '10:02'],
      ['11:00', '11:00'],
    ]);
    expect(changedKey.supersededSessionlessRows).toHaveLength(1);
    expect(changedKey.supersededSessionlessRows?.[0]?.row).toEqual(olderOnly.rows[0]);
    expect(window(changedKey.supersededSessionlessRows?.[0]?.supersededBy)).toEqual(['10:00', '10:02']);
    // Read first, the older export keeps the 10:00 row's key: the import updates it in place.
    expect(sameKey.rows.map(window)).toEqual([
      ['10:00', '10:02'],
      ['11:00', '11:00'],
    ]);
    expect(sameKey.supersededSessionlessRows).toEqual([]);
  });

  test('never names a row whose turns are no longer read after a configured export is replaced', () => {
    const storage = new TestMemoryStorage();
    const configured = `${storage.home}/export.csv`;
    storage.writeText('export.csv', cursorCsv([turn('10:00'), turn('10:02')]));
    storage.setMtime('export.csv', 1000);
    const first = collect(storage, { usageExportPaths: [configured] });
    storage.writeText('export.csv', cursorCsv([turn('10:00', 40), turn('10:03', 40)]));
    storage.setMtime('export.csv', 2000);
    writeExport(storage, 'later.csv', ['10:05'], 3000);

    const second = collect(storage, { usageExportPaths: [configured] });

    expect(first.rows.map(window)).toEqual([['10:00', '10:02']]);
    expect(second.supersededSessionlessRows?.map(({ row }) => window(row))).toEqual([['10:00', '10:03']]);
    expect(second.supersededSessionlessRows?.some(({ row }) => Bun.deepEquals(row, first.rows[0]))).toBe(false);
  });

  test('pairs nothing while the Cursor database cannot be read', () => {
    const storage = new TestMemoryStorage();
    storage.writeText(CURSOR_DB, '');
    writeExport(storage, 'a-older.csv', ['10:00', '10:02'], 1000);
    writeExport(storage, 'b-newer.csv', ['10:00', '10:02', '10:04'], 2000);

    const result = collect(storage);

    expect(result.rows).toEqual([]);
    expect(result.supersededSessionlessRows).toBeUndefined();
    expect(result.warnings.map((warning) => warning.operation).at(-1)).toBe('cursorCsv.deferred');
  });

  test('pairs nothing and warns above 64 export files', () => {
    const storage = new TestMemoryStorage();
    for (let index = 0; index < 65; index++) {
      writeExport(
        storage,
        `export-${String(index).padStart(2, '0')}.csv`,
        ['10:00', `10:${String(index % 4).padStart(2, '0')}`],
        index,
      );
    }

    const result = collect(storage);

    expect(result.rows.length).toBeGreaterThan(0);
    expect(result.supersededSessionlessRows).toBeUndefined();
    expect(result.warnings).toEqual([
      expect.objectContaining({ harness: 'cursor', operation: 'cursorCsv.supersessionSkipped' }),
    ]);
  });
});

describe('Cursor declares held source turns', () => {
  const EXPORTS = 'exports';
  const turn = (time: string, tokens = 15) =>
    `"2026-07-30T${time}:00.000Z","alex@example.com","","","On-Demand","gpt-5","No","0","${tokens - 5}","0","5","${tokens}","0.01"`;
  const writeExport = (storage: TestMemoryStorage, name: string, times: readonly string[]) =>
    storage.writeText(`${EXPORTS}/${name}`, cursorCsv(times.map((time) => turn(time))));
  /** Composers with a user bubble each, so the collector maps every one to a session row. */
  const writeComposers = (storage: TestMemoryStorage, composers: readonly { id: string; createdAt: string }[]) => {
    storage.writeDatabaseRows(
      CURSOR_DB,
      CURSOR_COMPOSER_SQL,
      composers.map(({ id, createdAt }) => ({
        key: `composerData:${id}`,
        value: JSON.stringify({
          name: `Composer ${id}`,
          createdAt: Date.parse(createdAt),
          totalLinesAdded: 0,
          totalLinesRemoved: 0,
        }),
      })),
    );
    storage.writeDatabaseRows(CURSOR_DB, CURSOR_TOKEN_SQL, []);
    storage.writeDatabaseRows(
      CURSOR_DB,
      CURSOR_USER_SQL,
      composers.map(({ id }) => ({ key: `bubbleId:${id}:user-1`, value: JSON.stringify({ type: 1, text: 'Hello' }) })),
    );
  };
  const csvOptions = (storage: TestMemoryStorage) => ({
    clusterGapMs: 5 * 60_000,
    usageExportDir: `${storage.home}/${EXPORTS}`,
  });
  const collect = (storage: TestMemoryStorage) => runWithStorage(collectCursorResult(csvOptions(storage)), storage);
  const minutesOf = (turns: readonly { atMs: number }[]) =>
    turns.map((held) => new Date(held.atMs).toISOString().slice(11, 16));

  test('names the session row and the export row holding each turn, every turn once', () => {
    const storage = new TestMemoryStorage();
    writeComposers(storage, [{ id: 'composer-1', createdAt: '2026-07-30T10:00:00.000Z' }]);
    writeExport(storage, 'a.csv', ['10:01', '10:30', '12:00']);

    const result = collect(storage);
    const holders = result.sourceTurns?.holders ?? [];

    expect(result.sourceTurns).toMatchObject({ keyVersion: 1, sessionLeadMs: 180_000 });
    expect(holders.map((holder) => [holder.row.source?.sourceSessionId ?? null, minutesOf(holder.turns)])).toEqual([
      ['composer-1', ['10:01', '10:30']],
      [null, ['12:00']],
    ]);
    for (const holder of holders) {
      expect(result.rows).toContain(holder.row);
    }
    const keys = holders.flatMap((holder) => holder.turns.map((held) => held.key));
    expect(new Set(keys).size).toBe(3);
  });

  test('keys each turn by the first 128 bits of the SHA-256 of its export key, stable across files and passes', () => {
    const storage = new TestMemoryStorage();
    writeExport(storage, 'a.csv', ['10:00', '10:02']);
    writeExport(storage, 'b.csv', ['10:02', '10:04']);
    const turns = runWithStorage(collectCursorCsvTurnsResult(csvOptions(storage)), storage).turns;
    const expected = turns
      .map((parsed) => createHash('sha256').update(cursorCsvTurnKey(parsed)).digest('hex').slice(0, 32))
      .sort();

    const first = collect(storage);
    const second = collect(storage);
    const keysOf = (result: typeof first) =>
      (result.sourceTurns?.holders ?? []).flatMap((holder) => holder.turns.map((held) => held.key)).sort();

    expect(expected).toHaveLength(3);
    expect(keysOf(first)).toEqual(expected);
    expect(keysOf(second)).toEqual(expected);
    expect(first.sourceTurns?.holders[0]?.turns[0]).toEqual({
      atMs: Date.parse('2026-07-30T10:00:00.000Z'),
      costActual: 0.01,
      costQuota: 0,
      key: expect.stringMatching(SOURCE_TURN_KEY),
      model: 'gpt-5',
      tokCr: 0,
      tokCw: 0,
      tokIn: 10,
      tokOut: 5,
    });
  });

  test('without a Cursor database every turn is held by an export row', () => {
    const storage = new TestMemoryStorage();
    writeExport(storage, 'a.csv', ['10:00', '10:02', '12:00']);

    const result = collect(storage);

    expect(result.sourceTurns?.holders.map((holder) => holder.row.source?.sourceSessionId ?? null)).toEqual([
      null,
      null,
    ]);
    expect(result.sourceTurns?.holders.flatMap((holder) => minutesOf(holder.turns))).toEqual([
      '10:00',
      '10:02',
      '12:00',
    ]);
  });

  test('declares nothing while the Cursor database cannot be read', () => {
    const storage = new TestMemoryStorage();
    storage.writeText(CURSOR_DB, '');
    writeExport(storage, 'a.csv', ['10:00']);

    const result = collect(storage);

    expect(result.sourceTurns).toBeUndefined();
    expect(result.warnings.map((warning) => warning.operation)).toContain('cursorCsv.deferred');
  });

  test('declares nothing when the export cannot be read', () => {
    const storage = new TestMemoryStorage();
    storage.writeText(`${EXPORTS}/broken.csv`, 'Not,A,Cursor,Export\n1,2,3,4');

    const result = collect(storage);

    expect(result.sourceTurns).toBeUndefined();
    expect(result.warnings).toEqual([
      expect.objectContaining({ message: expect.stringContaining('Failed to import Cursor CSV usage export') }),
    ]);
  });

  test('a composer no turn reached is not a holder', () => {
    const storage = new TestMemoryStorage();
    writeComposers(storage, [
      { id: 'composer-1', createdAt: '2026-07-30T10:00:00.000Z' },
      { id: 'composer-2', createdAt: '2026-07-30T15:00:00.000Z' },
    ]);
    writeExport(storage, 'a.csv', ['10:01']);

    const result = collect(storage);

    expect(result.rows.map((row) => row.source?.sourceSessionId).sort()).toEqual(['composer-1', 'composer-2']);
    expect(result.sourceTurns?.holders.map((holder) => holder.row.source?.sourceSessionId)).toEqual(['composer-1']);
  });

  test('leaves out a holder above the bound with a warning and declares the others', () => {
    const storage = new TestMemoryStorage();
    writeExport(storage, 'a.csv', ['10:00', '10:02', '12:00']);
    const turns = runWithStorage(collectCursorCsvTurnsResult(csvOptions(storage)), storage).turns;
    const rows = collect(storage).rows;
    const heldTurns = [turns.slice(0, 2), turns.slice(2)];

    const declaration = declareCursorSourceTurns(rows, heldTurns, 180_000, 1);

    expect(rows).toHaveLength(2);
    expect(declaration.sourceTurns.holders.map((holder) => holder.row)).toEqual(rows.slice(1));
    expect(declaration.warnings).toEqual([
      expect.objectContaining({ harness: 'cursor', operation: 'cursorCsv.sourceTurnsSkipped', rejectedRecords: 1 }),
    ]);
  });
});

/** A memory storage that records every history file read and database open, so a test can tell a hit from a read. */
class CountingStorage extends TestMemoryStorage {
  readonly reads: string[] = [];

  override openDatabase(dbPath: string) {
    this.reads.push(dbPath);
    return super.openDatabase(dbPath);
  }

  override readLines(
    filePath: string,
    visit: (line: string) => void,
    limits?: { maxBytes?: number; maxLineBytes?: number },
  ) {
    this.reads.push(filePath);
    return super.readLines(filePath, visit, limits);
  }

  /** The reads since the last call. */
  takeReads(): string[] {
    return this.reads.splice(0);
  }
}

/** One pass of an adapter over `storage`, its collection cache kept in `store` (the memory adapter). */
const passWithCache = <A, E>(
  adapter: Effect.Effect<A, E, LocalHistoryStorage>,
  storage: TestMemoryStorage,
  store: MemoryCollectionCacheStore,
) =>
  Effect.runPromise(
    adapter.pipe(
      Effect.provideService(LocalHistoryStorage, storage),
      Effect.provideService(CollectionCacheStore, store),
    ),
  );

/** A Claude history whose read yields a row, an observation, a retirement and loss counts. */
const writeClaudeCacheFixture = (storage: TestMemoryStorage) => {
  const project = '.claude/projects/-work-ai-usage';
  storage.writeText(
    `${project}/alpha.jsonl`,
    `${jsonl(
      {
        type: 'assistant',
        timestamp: '2026-04-25T08:00:00.000Z',
        requestId: 'alpha-1',
        message: {
          id: 'alpha-1',
          model: 'claude-sonnet-4-6',
          content: [{ type: 'tool_use', id: 'skill-1', name: 'Skill', input: { skill: 'review' } }],
          usage: { input_tokens: 10, output_tokens: 5 },
        },
      },
      {
        type: 'assistant',
        timestamp: '2026-04-25T08:01:00.000Z',
        requestId: 'invalid',
        message: { id: 'invalid', usage: { input_tokens: 'not a count' } },
      },
    )}{"torn line\n`,
  );
  storage.setMtime(`${project}/alpha.jsonl`, 1000);
  storage.writeText(
    `${project}/housekeeping.jsonl`,
    jsonl(
      { type: 'mode', mode: 'normal', sessionId: 'housekeeping' },
      { type: 'permission-mode', permissionMode: 'default', sessionId: 'housekeeping' },
      {
        type: 'system',
        subtype: 'local_command',
        timestamp: '2026-04-25T08:00:00.000Z',
        uuid: 'system-housekeeping',
        parentUuid: null,
        isSidechain: false,
        content: '<command-name>/resume</command-name>',
      },
      { type: 'last-prompt', leafUuid: 'system-housekeeping', sessionId: 'housekeeping' },
    ),
  );
  storage.setMtime(`${project}/housekeeping.jsonl`, 1000);
  return { alpha: `${storage.home}/${project}/alpha.jsonl`, project };
};

/** A legacy OpenCode database whose read yields a row, a retirement, a rejected record and a rejected skill part. */
const writeOpenCodeCacheFixture = (storage: TestMemoryStorage, inputTokens = 10) =>
  writeOpenCodeLegacyDatabase(storage, OPENCODE_DB, {
    sessions: [
      { id: 'open-session', title: 'Open session', directory: '/work', summary_additions: 0, summary_deletions: 0 },
      { id: 'claude-only', title: 'Claude only', directory: '/work', summary_additions: 0, summary_deletions: 0 },
    ],
    messages: [
      assistantRow('invalid-message', 'open-session', { token_input: 'not a count' }),
      assistantRow('valid-message', 'open-session', {
        created: 1_793_000_000_000,
        model_id: 'gpt-5.5',
        provider_id: 'openai',
        token_input: inputTokens,
        token_output: 5,
      }),
      assistantRow('claude-message', 'claude-only', {
        created: 1_793_000_000_000,
        model_id: 'opus',
        provider_id: 'claude-agent',
        token_input: 5,
        token_output: 1,
      }),
    ],
    skillParts: [{ data: 'not json', message_id: 'valid-message', session_id: 'open-session' }],
  });

/** A Cursor state database and more workspaces than attribution reads, so a read warns. */
const writeCursorCacheFixture = (storage: TestMemoryStorage, inputTokens = 10) => {
  storage.writeDatabaseRows(CURSOR_DB, CURSOR_COMPOSER_SQL, [
    { key: 'composerData:composer-1', value: JSON.stringify({ name: 'Fix UI', createdAt: 1 }) },
  ]);
  storage.writeDatabaseRows(CURSOR_DB, CURSOR_TOKEN_SQL, [
    {
      key: 'bubbleId:composer-1:assistant-1',
      value: JSON.stringify({ tokenCount: { inputTokens, outputTokens: 5 } }),
    },
  ]);
  storage.writeDatabaseRows(CURSOR_DB, CURSOR_USER_SQL, []);
  for (let index = 0; index < 513; index += 1) {
    storage.writeText(`${CURSOR_WORKSPACES}/hash-${String(index).padStart(3, '0')}/marker`, '');
  }
};

describe('one collection cache entry contract: a warm pass returns what the cold pass returned (plan 146 packet F)', () => {
  test('Claude: a warm pass returns the cold pass whole and reads no transcript; a changed transcript is read again', async () => {
    const storage = new CountingStorage();
    const store = createMemoryCollectionCacheStore();
    const { alpha, project } = writeClaudeCacheFixture(storage);

    const cold = await passWithCache(collectClaudeResult, storage, store);
    expect(cold.rows).toHaveLength(1);
    expect(cold.observations).toHaveLength(1);
    expect(cold.retiredSourceSessionIds).toEqual(['housekeeping']);
    expect(cold.warnings.map((warning) => warning.operation)).toEqual(
      expect.arrayContaining(['metricValidation', 'skillObservationValidation']),
    );
    expect(storage.takeReads()).toHaveLength(2);

    const warm = await passWithCache(collectClaudeResult, storage, store);
    expect(warm).toEqual(cold);
    expect(storage.takeReads()).toEqual([]);

    storage.writeText(
      `${project}/alpha.jsonl`,
      jsonl({
        type: 'assistant',
        timestamp: '2026-04-25T08:00:00.000Z',
        requestId: 'alpha-1',
        message: { id: 'alpha-1', model: 'claude-sonnet-4-6', usage: { input_tokens: 40, output_tokens: 5 } },
      }),
    );
    storage.setMtime(`${project}/alpha.jsonl`, 2000);
    const changed = await passWithCache(collectClaudeResult, storage, store);
    expect(storage.takeReads()).toEqual([alpha]);
    expect(changed.rows[0]?.tokIn).toBe(40);
    expect(changed).toEqual(await passWithCache(collectClaudeResult, storage, createMemoryCollectionCacheStore()));
  });

  test('OpenCode: a warm pass returns the cold pass whole and opens no database; a changed database is read again', async () => {
    const storage = new CountingStorage();
    const store = createMemoryCollectionCacheStore();
    writeOpenCodeCacheFixture(storage);

    const cold = await passWithCache(collectOpenCodeResult, storage, store);
    expect(cold.rows).toHaveLength(1);
    expect(cold.retiredSourceSessionIds).toEqual(['claude-only']);
    expect(cold.warnings.map((warning) => warning.operation)).toEqual([
      'metricValidation',
      'skillObservationValidation',
    ]);
    expect(storage.takeReads()).toEqual([`${storage.home}/${OPENCODE_DB}`]);

    const warm = await passWithCache(collectOpenCodeResult, storage, store);
    expect(warm).toEqual(cold);
    expect(storage.takeReads()).toEqual([]);

    writeOpenCodeCacheFixture(storage, 70);
    storage.setMtime(OPENCODE_DB, 2000);
    const changed = await passWithCache(collectOpenCodeResult, storage, store);
    expect(storage.takeReads()).toEqual([`${storage.home}/${OPENCODE_DB}`]);
    expect(changed.rows[0]?.tokIn).toBe(70);
  });

  test("OpenCode: the database's -wal file is part of its fingerprint, its -shm file is not", async () => {
    const storage = new CountingStorage();
    const store = createMemoryCollectionCacheStore();
    writeOpenCodeCacheFixture(storage);
    storage.writeText(`${OPENCODE_DB}-wal`, 'wal-one');
    await passWithCache(collectOpenCodeResult, storage, store);
    storage.takeReads();

    storage.writeText(`${OPENCODE_DB}-shm`, 'coordination');
    await passWithCache(collectOpenCodeResult, storage, store);
    expect(storage.takeReads()).toEqual([]);

    storage.writeText(`${OPENCODE_DB}-wal`, 'wal-one-changed');
    await passWithCache(collectOpenCodeResult, storage, store);
    expect(storage.takeReads()).toEqual([`${storage.home}/${OPENCODE_DB}`]);
  });

  test('Cursor: a warm pass returns the cold pass whole, warnings included, and opens no state database', async () => {
    const storage = new CountingStorage();
    const store = createMemoryCollectionCacheStore();
    writeCursorCacheFixture(storage);

    const cold = await passWithCache(collectCursorResult(), storage, store);
    expect(cold.rows).toHaveLength(1);
    expect(cold.warnings).toEqual([expect.objectContaining({ operation: 'cursor.workspaceStorage' })]);
    expect(storage.takeReads()).toEqual([`${storage.home}/${CURSOR_DB}`]);

    const warm = await passWithCache(collectCursorResult(), storage, store);
    // A Cursor hit returned no warning before plan 146 packet F; it now returns the read's.
    expect(warm).toEqual(cold);
    expect(storage.takeReads()).toEqual([]);

    writeCursorCacheFixture(storage, 70);
    storage.setMtime(CURSOR_DB, 2000);
    const changed = await passWithCache(collectCursorResult(), storage, store);
    expect(storage.takeReads()).toEqual([`${storage.home}/${CURSOR_DB}`]);
    expect(changed.rows[0]?.tokIn).toBe(70);
  });

  test('OpenCode: a warm pass writes nothing; an entry that does not revive is read again and replaced', async () => {
    const storage = new CountingStorage();
    const memory = createMemoryCollectionCacheStore();
    let saves = 0;
    const store: MemoryCollectionCacheStore = {
      ...memory,
      save: (home, fileName, document) => {
        saves += 1;
        memory.save(home, fileName, document);
      },
    };
    writeOpenCodeCacheFixture(storage);
    const cold = await passWithCache(collectOpenCodeResult, storage, store);
    expect(await passWithCache(collectOpenCodeResult, storage, store)).toEqual(cold);
    expect(saves).toBe(1);
    storage.takeReads();
    const stored = structuredClone(memory.document(storage.home, 'opencode-db-cache.json'));
    const plant = (edit: (reading: Record<string, unknown>) => void) => {
      const document = structuredClone(stored) as { entries: Record<string, { reading: Record<string, unknown> }> };
      const entry = document.entries[`${storage.home}/${OPENCODE_DB}`];
      if (!entry) {
        throw new Error('Expected the database entry');
      }
      edit(entry.reading);
      memory.put(storage.home, 'opencode-db-cache.json', document);
    };

    for (const edit of [
      (reading: Record<string, unknown>) => {
        reading.retiredSourceSessionIds = 'claude-only';
      },
      (reading: Record<string, unknown>) => {
        reading.retiredSourceSessionIds = [1];
      },
      (reading: Record<string, unknown>) => {
        reading.retiredSourceSessionIds = undefined;
      },
      (reading: Record<string, unknown>) => {
        (reading.rows as Record<string, unknown>[])[0] = { ...(reading.rows as object[])[0], tokIn: -1 };
      },
      (reading: Record<string, unknown>) => {
        reading.warnings = [{ message: 'unexpected', operation: 'fixture', extra: true }];
      },
    ]) {
      plant(edit);
      expect(await passWithCache(collectOpenCodeResult, storage, store)).toEqual(cold);
      expect(storage.takeReads()).toEqual([`${storage.home}/${OPENCODE_DB}`]);
      expect(memory.document(storage.home, 'opencode-db-cache.json')).toEqual(stored);
    }
  });

  test.each([
    { collect: collectOpenCodeResult, fileName: 'opencode-db-cache.json', input: OPENCODE_DB, version: 23 },
    { collect: collectCursorResult(), fileName: 'cursor-db-cache.json', input: CURSOR_DB, version: 12 },
  ])(
    'ignores a $fileName written at the version before $version and replaces it',
    async ({ collect, fileName, input, version }) => {
      const storage = new CountingStorage();
      const store = createMemoryCollectionCacheStore();
      writeOpenCodeCacheFixture(storage);
      writeCursorCacheFixture(storage);
      const cold = await passWithCache(collect, storage, store);
      const current = store.document(storage.home, fileName) as { version: number };
      expect(current.version).toBe(version);
      store.put(storage.home, fileName, { ...current, version: version - 1 });
      storage.takeReads();

      expect(await passWithCache(collect, storage, store)).toEqual(cold);
      expect(storage.takeReads()).toEqual([`${storage.home}/${input}`]);
      expect(store.document(storage.home, fileName)).toEqual(current);
    },
  );

  test('Cursor: a reading made while a workspace read failed is served once and never stored', async () => {
    const storage = new CountingStorage();
    const store = createMemoryCollectionCacheStore();
    writeCursorCacheFixture(storage);
    storage.writeText(`${CURSOR_WORKSPACES}/hash-000/workspace.json`, JSON.stringify({ folder: 'file:///work/beta' }));
    storage.writeText(`${CURSOR_WORKSPACES}/hash-000/state.vscdb`, '');

    const failed = await passWithCache(collectCursorResult(), storage, store);
    expect(failed.warnings.map((warning) => warning.message)).toEqual(
      expect.arrayContaining([expect.stringContaining('Failed to read a Cursor workspace database')]),
    );
    const again = await passWithCache(collectCursorResult(), storage, store);
    expect(again).toEqual(failed);
    // The state database was read on both passes: the first reading was not stored.
    expect(storage.takeReads().filter((read) => read.endsWith(CURSOR_DB))).toHaveLength(2);
  });
});

describe('a collection cache that cannot be read or saved', () => {
  const homes: string[] = [];
  afterEach(() => {
    for (const home of homes.splice(0)) {
      rmSync(home, { force: true, recursive: true });
    }
  });
  /** History in memory, the collection cache on disk under a real temporary home (the default file store). */
  const storageAtDiskHome = (): CountingStorage => {
    const home = mkdtempSync(path.join(tmpdir(), 'collection-cache-warning-'));
    homes.push(home);
    return new CountingStorage(home);
  };
  const runWithFileCache = <A, E>(collect: Effect.Effect<A, E, LocalHistoryStorage>, storage: TestMemoryStorage) =>
    Effect.runPromise(collect.pipe(Effect.provideService(LocalHistoryStorage, storage)));
  const cacheWarnings = (warnings: readonly LocalHistoryWarning[]) =>
    warnings.filter((warning) => warning.operation.startsWith('collectionCache.'));
  const cacheDirectory = (storage: TestMemoryStorage) => path.join(storage.home, '.config', 'ai-usage');

  const harnesses: readonly {
    readonly collect: Effect.Effect<
      { readonly rows: readonly unknown[]; readonly warnings: readonly LocalHistoryWarning[] },
      unknown,
      LocalHistoryStorage
    >;
    readonly fileName: string;
    readonly harness: string;
    readonly write: (storage: TestMemoryStorage) => void;
  }[] = [
    {
      collect: collectClaudeResult,
      fileName: 'claude-cache.json',
      harness: 'claude',
      // Two transcripts: one cache warning per pass, never one per file.
      write: (storage: TestMemoryStorage) => {
        writeClaudeCacheFixture(storage);
      },
    },
    {
      collect: collectOpenCodeResult,
      fileName: 'opencode-db-cache.json',
      harness: 'opencode',
      // A live and a stable database share one cache: one cache warning per pass.
      write: (storage: TestMemoryStorage) => {
        writeOpenCodeCacheFixture(storage);
        writeOpenCodeLegacyDatabase(storage, OPENCODE_STABLE_DB, {
          sessions: [
            { id: 'stable-session', title: 'Stable', directory: '/work', summary_additions: 0, summary_deletions: 0 },
          ],
          messages: [
            assistantRow('stable-message', 'stable-session', {
              created: 1_793_000_000_000,
              model_id: 'gpt-5.5',
              provider_id: 'openai',
              token_input: 3,
              token_output: 1,
            }),
          ],
        });
      },
    },
    {
      collect: collectCursorResult(),
      fileName: 'cursor-db-cache.json',
      harness: 'cursor',
      write: (storage: TestMemoryStorage) => {
        writeCursorCacheFixture(storage);
      },
    },
  ];

  test.each(harnesses)(
    '$harness: a refused cache file warns once, the pass keeps its rows, and the next healthy passes are silent',
    async ({ collect, fileName, harness, write }) => {
      const storage = storageAtDiskHome();
      write(storage);
      const healthy = await passWithCache(collect, storage, createMemoryCollectionCacheStore());
      const cachePath = path.join(cacheDirectory(storage), fileName);
      mkdirSync(cacheDirectory(storage), { recursive: true });
      symlinkSync(path.join(storage.home, 'elsewhere.json'), cachePath);
      storage.takeReads();

      const refused = await runWithFileCache(collect, storage);
      expect(refused.rows).toEqual(healthy.rows);
      expect(cacheWarnings(refused.warnings)).toEqual([
        expect.objectContaining({ harness, operation: 'collectionCache.unreadable' }),
      ]);
      expect(existsSync(path.join(storage.home, 'elsewhere.json'))).toBe(false);

      // Recovery: the link removed, the next pass writes the file and says nothing about the cache.
      rmSync(cachePath);
      const recovered = await runWithFileCache(collect, storage);
      expect(cacheWarnings(recovered.warnings)).toEqual([]);
      expect(lstatSync(cachePath).isFile()).toBe(true);
      expect(recovered.rows).toEqual(healthy.rows);
      storage.takeReads();

      // The pass after it is a hit, and silent. (This does not prove where the warning is placed: a pass that
      // warns never writes an entry here; the warning comes from `persist`, after the reading was kept.)
      const warm = await runWithFileCache(collect, storage);
      expect(storage.takeReads()).toEqual([]);
      expect(warm).toEqual(recovered);
    },
  );

  test.each(harnesses)(
    '$harness: a cache folder that cannot be written warns once and the pass keeps its rows',
    async ({ collect, harness, write }) => {
      const storage = storageAtDiskHome();
      write(storage);
      const healthy = await passWithCache(collect, storage, createMemoryCollectionCacheStore());
      const target = path.join(storage.home, 'real-directory');
      mkdirSync(target);
      mkdirSync(path.join(storage.home, '.config'));
      symlinkSync(target, cacheDirectory(storage));

      const unwritable = await runWithFileCache(collect, storage);
      expect(unwritable.rows).toEqual(healthy.rows);
      expect(cacheWarnings(unwritable.warnings)).toEqual([
        expect.objectContaining({ harness, operation: 'collectionCache.unwritable' }),
      ]);
      expect(readdirSync(target)).toEqual([]);
    },
  );

  test('Claude lists the cache warning after every warning that reports lost usage, skill evidence or lineage, before unrecognized records', async () => {
    const storage = storageAtDiskHome();
    // alpha: a rejected usage record and a rejected skill observation (`metricValidation`, `skillObservationValidation`).
    const { project } = writeClaudeCacheFixture(storage);
    const transcript = (name: string, content: string, mtime = 1000) => {
      storage.writeText(`${project}/${name}.jsonl`, content);
      storage.setMtime(`${project}/${name}.jsonl`, mtime);
      return `${storage.home}/${project}/${name}.jsonl`;
    };
    const usage = (id: string) => ({
      type: 'assistant',
      timestamp: '2026-04-25T08:00:00.000Z',
      requestId: id,
      message: { id, model: 'claude-sonnet-4-6', usage: { input_tokens: 10, output_tokens: 5 } },
    });
    // The oldest file, left out by a budget one file short (`historyFileBudget`).
    transcript('omitted', jsonl(usage('omitted')), 1);
    // A file whose read fails (`unreadableHistoryFile`).
    const unreadable = transcript('unreadable', jsonl(usage('unreadable')));
    // A file past the record budget (`historyRecordBudget`).
    const filler = `${JSON.stringify({ type: 'system', timestamp: '2026-04-25T08:00:01.000Z' })}\n`;
    transcript('long', `${jsonl(usage('long'))}${filler.repeat(MAX_CLAUDE_RECORDS)}`);
    // A line over a 1 KiB line bound this storage gives the file (`oversizedHistoryLine`).
    const oversized = transcript('oversized', jsonl(usage('oversized'), { type: 'system', padding: 'x'.repeat(2048) }));
    // More skill calls than one session keeps (`skillObservationTruncated`).
    transcript(
      'skills',
      jsonl({
        ...usage('skills'),
        message: {
          ...usage('skills').message,
          content: Array.from({ length: MAX_SKILL_OBSERVATIONS_PER_SESSION + 1 }, (_, index) => ({
            type: 'tool_use',
            id: `skill-many-${index}`,
            name: 'Skill',
            input: { skill: 'review' },
          })),
        },
      }),
    );
    // A launch whose result was not recorded (`claude.lineage-partial`).
    transcript(
      'launcher',
      jsonl({
        ...usage('launcher'),
        message: {
          ...usage('launcher').message,
          content: [{ type: 'tool_use', id: 'launch-lost', name: 'Agent', input: { description: 'Review fixture' } }],
        },
      }),
    );
    // Records of a type the reader does not know (`unrecognizedRecordType`).
    const unknown = { type: 'future-kind', sessionId: 'future' };
    transcript('future', jsonl(unknown, unknown));
    const readLines = storage.readLines.bind(storage);
    storage.readLines = (filePath, visit, limits) => {
      if (filePath === unreadable) {
        return Effect.fail(
          new LocalHistoryError({ operation: 'readLines', path: filePath, cause: new Error('fixture') }),
        );
      }
      return readLines(filePath, visit, filePath === oversized ? { ...limits, maxLineBytes: 1024 } : limits);
    };
    mkdirSync(path.join(storage.home, 'real-directory'));
    mkdirSync(path.join(storage.home, '.config'));
    symlinkSync(path.join(storage.home, 'real-directory'), cacheDirectory(storage));

    const pass = await runWithFileCache(collectClaudeResultWith({ maxFiles: 8 }), storage);
    const operations = pass.warnings.map((warning) => warning.operation);
    // `claude.settings` (this home has no settings file) is the collector's last warning, a retention notice the
    // engine's per-source cap moves ahead of the others (`source-warnings.ts`); it is removed here, not hidden.
    expect(operations.at(-1)).toBe('claude.settings');
    expect(operations.filter((operation) => operation !== 'claude.settings')).toEqual([
      'unreadableHistoryFile',
      'historyFileBudget',
      'historyRecordBudget',
      'metricValidation',
      'skillObservationValidation',
      'oversizedHistoryLine',
      'skillObservationTruncated',
      'claude.lineage-partial',
      'collectionCache.unwritable',
      'unrecognizedRecordType',
    ]);
  });

  test('OpenCode lists the cache warning after its metric and skill evidence warnings, before unrecognized records', async () => {
    const storage = storageAtDiskHome();
    writeOpenCodeLegacyDatabase(storage, OPENCODE_DB, {
      sessions: [
        { id: 'open-session', title: 'Open session', directory: '/work', summary_additions: 0, summary_deletions: 0 },
      ],
      messages: [
        assistantRow('invalid-message', 'open-session', { token_input: 'not a count' }),
        assistantRow('valid-message', 'open-session', {
          created: 1_793_000_000_000,
          model_id: 'gpt-5.5',
          provider_id: 'openai',
          token_input: 10,
          token_output: 5,
        }),
      ],
      unrecognizedTypes: [{ n: 2, type: 'future-kind' }],
    });
    // A skill-part budget of one with two parts in the window: the first is rejected
    // (`skillObservationValidation`) and the second shows the read hit its bound (`skillObservationTruncated`).
    const parts = ['first', 'second'].map((id) => ({
      data: 'not json',
      id,
      message_id: 'valid-message',
      session_id: 'open-session',
    }));
    storage.writeDatabaseRows(OPENCODE_DB, openCodeLegacySkillPartSql(1), parts);
    mkdirSync(path.join(storage.home, 'real-directory'));
    mkdirSync(path.join(storage.home, '.config'));
    symlinkSync(path.join(storage.home, 'real-directory'), cacheDirectory(storage));

    setOpenCodeSkillPartLimitForTesting(1);
    try {
      const pass = await runWithFileCache(collectOpenCodeResult, storage);
      expect(pass.rows).toHaveLength(1);
      expect(pass.warnings.map((warning) => warning.operation)).toEqual([
        'metricValidation',
        'skillObservationValidation',
        'skillObservationTruncated',
        'collectionCache.unwritable',
        'unrecognizedRecordType',
      ]);
    } finally {
      setOpenCodeSkillPartLimitForTesting(null);
    }
  });

  test('Cursor lists the cache warning after its export and metric warnings, so the cap drops it first', async () => {
    const storage = storageAtDiskHome();
    writeCursorCacheFixture(storage, -3);
    mkdirSync(path.join(storage.home, 'real-directory'));
    mkdirSync(path.join(storage.home, '.config'));
    symlinkSync(path.join(storage.home, 'real-directory'), cacheDirectory(storage));

    const pass = await runWithFileCache(
      collectCursorResult({ usageExportPaths: [`${storage.home}/gone.csv`] }),
      storage,
    );
    expect(pass.warnings.map((warning) => warning.operation)).toEqual([
      'cursor.workspaceStorage',
      'cursorCsv.input',
      'metricValidation',
      'collectionCache.unwritable',
    ]);
  });

  // A home that never used the harness has no history to read again, so a refused cache costs nothing there
  // and is not worth a degraded source. Cursor (no database path, no persistence) and Codex (its history
  // guards) were already silent in that state. Codex is also silent with an empty sessions directory: it
  // warns about its cache only when a rollout was listed.
  const withoutInput = [
    { collect: collectClaudeResult, directories: [], expected: ['claude.settings'], harness: 'claude' },
    { collect: collectOpenCodeResult, directories: [], expected: [], harness: 'opencode' },
    { collect: collectCodexResult, directories: [], expected: [], harness: 'codex' },
    {
      collect: collectCodexResult,
      directories: ['.codex/sessions'],
      expected: [],
      harness: 'codex (empty sessions directory)',
    },
  ] as const;

  test.each(withoutInput)(
    '$harness: a refused cache on a home with no history of the harness says nothing about the cache',
    async ({ collect, directories, expected }) => {
      // The reviewer's probe: the home's only content is `.config/ai-usage` as a regular file.
      const home = mkdtempSync(path.join(tmpdir(), 'collection-cache-no-input-'));
      homes.push(home);
      mkdirSync(path.join(home, '.config'));
      writeFileSync(path.join(home, '.config', 'ai-usage'), '');
      for (const directory of directories) {
        mkdirSync(path.join(home, directory), { recursive: true });
      }

      const pass = await Effect.runPromise(
        collect.pipe(Effect.provideService(LocalHistoryStorage, createLocalHistoryStorage(home))),
      );

      expect(pass.rows).toEqual([]);
      expect(pass.warnings.map((warning) => warning.operation)).toEqual([...expected]);
    },
  );

  const withOneInput = [
    {
      collect: collectClaudeResult,
      harness: 'claude',
      write: (storage: TestMemoryStorage) =>
        storage.writeText(
          '.claude/projects/-work-ai-usage/only.jsonl',
          jsonl({
            type: 'assistant',
            timestamp: '2026-04-25T08:00:00.000Z',
            requestId: 'only-1',
            message: { id: 'only-1', model: 'claude-sonnet-4-6', usage: { input_tokens: 10, output_tokens: 5 } },
          }),
        ),
    },
    { collect: collectOpenCodeResult, harness: 'opencode', write: writeOpenCodeCacheFixture },
  ] as const;

  test.each(withOneInput)(
    '$harness: the same refused cache still warns once when one input is there to read',
    async ({ collect, harness, write }) => {
      const storage = storageAtDiskHome();
      write(storage);
      mkdirSync(path.join(storage.home, '.config'));
      writeFileSync(cacheDirectory(storage), '');

      const pass = await runWithFileCache(collect, storage);

      expect(pass.rows).not.toEqual([]);
      expect(cacheWarnings(pass.warnings)).toEqual([
        expect.objectContaining({ harness, operation: 'collectionCache.unreadable' }),
      ]);
    },
  );
});

describe('an OpenCode database that is not there', () => {
  const homes: string[] = [];
  afterEach(() => {
    for (const home of homes.splice(0)) {
      rmSync(home, { force: true, recursive: true });
    }
  });

  // The OpenCode directory exists, and `.config/ai-usage` is a regular file, so the cache can be neither read nor
  // saved: with no database to read again, the pass says nothing (the no-history probe has no OpenCode directory).
  test.each([
    ['a missing database', (_home: string): void => undefined],
    [
      'a dangling symbolic link',
      (home: string): void => symlinkSync(path.join(home, 'gone.db'), path.join(home, OPENCODE_DB)),
    ],
  ] as const)('%s stays silent, even with a refused cache', async (_, place) => {
    const home = mkdtempSync(path.join(tmpdir(), 'opencode-absent-'));
    homes.push(home);
    mkdirSync(path.dirname(path.join(home, OPENCODE_DB)), { recursive: true });
    place(home);
    mkdirSync(path.join(home, '.config'));
    writeFileSync(path.join(home, '.config', 'ai-usage'), '');

    const pass = await Effect.runPromise(
      collectOpenCodeResult.pipe(Effect.provideService(LocalHistoryStorage, createLocalHistoryStorage(home))),
    );

    expect(pass.rows).toEqual([]);
    expect(pass.warnings).toEqual([]);
  });
});

describe('a newly priced model reaches the rows a database cache already holds', () => {
  const PRICED_MODEL = 'gpt-6.3-astra';
  const homes: string[] = [];
  afterEach(() => {
    for (const home of homes.splice(0)) {
      rmSync(home, { force: true, recursive: true });
    }
  });
  const runAtHome = <A, E>(home: string, effect: Effect.Effect<A, E, LocalHistoryStorage>) =>
    Effect.runPromise(effect.pipe(Effect.provideService(LocalHistoryStorage, createLocalHistoryStorage(home))));

  interface CachedRow {
    costApprox: number;
    costKnown: boolean;
    model: string;
    modelSegments?: { costApprox: number; costKnown: boolean; model: string }[];
  }
  /**
   * Rewrites the cache the collector just wrote as a version one behind it would hold it, whatever the
   * current version is: under the written version minus one, with the model's rows and segments unpriced,
   * as an entry written before GPT-6.3 Astra had a price holds them. A pass that served this entry would keep
   * the model unpriced until the database changes. Returns the number of rows it unpriced. The entry keeps
   * the current layout (`{ fingerprint, reading }`, plan 146 packet F), so only its version stands between
   * the pass and the unpriced rows.
   */
  const rewriteAsUnpricedEntryOf = (cachePath: string): number => {
    const cache = JSON.parse(readFileSync(cachePath, 'utf8')) as {
      entries: Record<string, { reading: { rows: CachedRow[] } }>;
      version: number;
    };
    let unpriced = 0;
    for (const entry of Object.values(cache.entries)) {
      for (const row of entry.reading.rows) {
        if (!row.model.endsWith(PRICED_MODEL)) {
          continue;
        }
        row.costApprox = 0;
        row.costKnown = false;
        for (const segment of row.modelSegments ?? []) {
          segment.costApprox = 0;
          segment.costKnown = false;
        }
        unpriced++;
      }
    }
    cache.version -= 1;
    writeFileSync(cachePath, JSON.stringify(cache));
    return unpriced;
  };

  test('re-costs an OpenCode session cached before GPT-6.3 Astra had a price', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'ai-usage-opencode-priced-'));
    homes.push(home);
    const fixture = await seedHarnessHome(home, { harnesses: ['opencode'] });
    const database = new Database(fixture.paths.opencodeDatabase);
    try {
      database
        .prepare(
          'INSERT INTO session (id, parent_id, title, directory, summary_additions, summary_deletions, time_created, time_updated) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        )
        .run(
          'opencode-priced-session',
          null,
          'Priced session',
          fixture.paths.repository,
          0,
          0,
          Date.parse('2026-12-01T10:00:00.000Z'),
          Date.parse('2026-12-01T10:01:00.000Z'),
        );
      const insertMessage = database.prepare('INSERT INTO message VALUES (?, ?, ?, ?)');
      insertMessage.run(
        'opencode-priced-user',
        'opencode-priced-session',
        Date.parse('2026-12-01T10:00:00.000Z'),
        JSON.stringify({ role: 'user', time: { created: '2026-12-01T10:00:00.000Z' } }),
      );
      insertMessage.run(
        'opencode-priced-assistant',
        'opencode-priced-session',
        Date.parse('2026-12-01T10:00:10.000Z'),
        JSON.stringify({
          role: 'assistant',
          parentID: 'opencode-priced-user',
          providerID: 'openai',
          modelID: PRICED_MODEL,
          tokens: { input: 1000, output: 100, reasoning: 0, cache: { read: 200, write: 40 } },
          time: { created: '2026-12-01T10:00:10.000Z', completed: '2026-12-01T10:01:00.000Z' },
        }),
      );
    } finally {
      database.close();
    }
    await runAtHome(home, collectOpenCodeResult);
    // An OpenCode cache entry one version behind, holding the row priced before GPT-6.3 Astra had a rate.
    expect(rewriteAsUnpricedEntryOf(path.join(home, '.config', 'ai-usage', 'opencode-db-cache.json'))).toBe(1);

    const warm = await runAtHome(home, collectOpenCodeResult);

    // 1000 input x $8 + 200 cache reads x $0.40 + 40 cache writes x $10 + 100 output x $40, per million.
    expect(warm.rows.find((row) => row.source?.sourceSessionId === 'opencode-priced-session')).toMatchObject({
      costApprox: 0.012_48,
      costKnown: true,
      modelSegments: [
        {
          costApprox: 0.012_48,
          costKnown: true,
          model: `openai/${PRICED_MODEL}`,
          tokCr: 200,
          tokCw: 40,
          tokIn: 1000,
          tokOut: 100,
        },
      ],
    });
  });

  test('re-costs a Cursor composer cached before GPT-6.3 Astra had a price', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'ai-usage-cursor-priced-'));
    homes.push(home);
    const fixture = await seedHarnessHome(home, { harnesses: ['cursor'] });
    const database = new Database(fixture.paths.cursorDatabase);
    try {
      const key = `composerData:${fixture.ids.cursor}`;
      const composer = JSON.parse(
        (database.query('SELECT value FROM cursorDiskKV WHERE key = ?').get(key) as { value: string }).value,
      ) as { modelConfig: { modelName: string }; usageData: unknown };
      composer.modelConfig.modelName = PRICED_MODEL;
      composer.usageData = { [PRICED_MODEL]: { amount: 1, costInCents: 20 } };
      database.query('UPDATE cursorDiskKV SET value = ? WHERE key = ?').run(JSON.stringify(composer), key);
    } finally {
      database.close();
    }
    await runAtHome(home, collectCursorResult());
    // A Cursor cache entry one version behind, holding the row priced before GPT-6.3 Astra had a rate.
    expect(rewriteAsUnpricedEntryOf(path.join(home, '.config', 'ai-usage', 'cursor-db-cache.json'))).toBe(1);

    const warm = await runAtHome(home, collectCursorResult());

    // 25 input x $8 + 5 cache reads x $0.40 + 7 output x $40, per million tokens.
    expect(warm.rows).toHaveLength(1);
    expect(warm.rows[0]).toMatchObject({
      costApprox: 0.000_482,
      costKnown: true,
      model: PRICED_MODEL,
      tokCr: 5,
      tokIn: 25,
      tokOut: 7,
    });
  });
});
