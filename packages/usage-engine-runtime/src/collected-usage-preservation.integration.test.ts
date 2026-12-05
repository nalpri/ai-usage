import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createLocalHistoryStorage, LocalHistoryStorage } from '@ai-usage/local-machine/local-history';
import { queryReportRows } from '@ai-usage/usage-store/testing';
import { usageStorePath } from '@ai-usage/usage-store/writer';
import { Effect } from 'effect';
import { createScheduledSourceRegistry } from './source-adapters';
import { isolatedSourceOptions } from './source-test-fixtures';

const NOW = new Date('2026-07-30T12:00:00.000Z');
const machine = { id: 'preservation-machine', label: 'Synthetic preservation fixture' };
const SESSION_ID = '5f0c2a8e-7d41-4b6a-9c3e-1a2b3c4d5e6f';
const HISTORY_ONLY_SESSION_ID = '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d';
const CWD = '/work/fixture';

const runSource = async (home: string, dbPath: string, id: 'claude.sessions' | 'cursor.sessions') => {
  const registry = await Effect.runPromise(
    createScheduledSourceRegistry({ ...isolatedSourceOptions, machine, dbPath, now: () => NOW }).pipe(
      Effect.provideService(LocalHistoryStorage, createLocalHistoryStorage(home)),
    ),
  );
  const source = registry.get(id);
  if (source === undefined) {
    throw new Error(`expected scheduled source ${id}`);
  }
  return {
    run: () => Effect.runPromise(source.run({ reportProgress: () => Effect.void })),
  };
};

/** One user and one assistant record: 1,200 + 800 + 5,000 + 300 = 7,300 tokens. */
const writeTranscript = (home: string): string => {
  const directory = path.join(home, '.claude', 'projects', '-work-fixture');
  mkdirSync(directory, { recursive: true });
  const transcript = path.join(directory, `${SESSION_ID}.jsonl`);
  const records = [
    {
      cwd: CWD,
      message: { content: [{ text: 'Build the usage report', type: 'text' }], role: 'user' },
      sessionId: SESSION_ID,
      timestamp: '2026-07-30T10:00:00.000Z',
      type: 'user',
      uuid: 'user-1',
    },
    {
      cwd: CWD,
      message: {
        content: [{ text: 'Done.', type: 'text' }],
        id: 'message-1',
        model: 'claude-sonnet-4-6',
        role: 'assistant',
        usage: {
          cache_creation_input_tokens: 300,
          cache_read_input_tokens: 5000,
          input_tokens: 1200,
          output_tokens: 800,
        },
      },
      parentUuid: 'user-1',
      requestId: 'request-1',
      sessionId: SESSION_ID,
      timestamp: '2026-07-30T10:00:05.000Z',
      type: 'assistant',
      uuid: 'assistant-1',
    },
  ];
  writeFileSync(transcript, `${records.map((record) => JSON.stringify(record)).join('\n')}\n`);
  return transcript;
};

const writeHistory = (home: string, sessionIds: readonly string[]): void => {
  mkdirSync(path.join(home, '.claude'), { recursive: true });
  const lines = sessionIds.map((sessionId, index) =>
    JSON.stringify({
      display: 'Build the usage report',
      pastedContents: {},
      project: CWD,
      sessionId,
      timestamp: Date.parse('2026-07-30T10:00:00.000Z') + index * 1000,
    }),
  );
  writeFileSync(path.join(home, '.claude', 'history.jsonl'), `${lines.join('\n')}\n`);
};

const storedClaudeRow = async (dbPath: string, sourceSessionId: string) => {
  const stored = await Effect.runPromise(queryReportRows({ dbPath, harnessKeys: ['claude'] }));
  if (stored.skipped !== 0) {
    throw new Error(`expected every stored row to validate, ${stored.skipped} skipped`);
  }
  return stored.rows.find((row) => row.source.sourceSessionId === sourceSessionId);
};

const tokenTotal = (row: { tokIn: number; tokOut: number; tokCr: number; tokCw: number } | undefined) =>
  row === undefined ? undefined : row.tokIn + row.tokOut + row.tokCr + row.tokCw;

const withHome = async (run: (home: string, dbPath: string) => Promise<void>) => {
  const home = mkdtempSync(path.join(tmpdir(), 'ai-usage-preservation-'));
  try {
    await run(home, usageStorePath(home));
  } finally {
    rmSync(home, { force: true, recursive: true });
  }
};

describe('collected usage is never overwritten by a degraded observation', () => {
  test('a pruned Claude transcript keeps its stored usage on the same source', async () => {
    await withHome(async (home, dbPath) => {
      const transcript = writeTranscript(home);
      writeHistory(home, [SESSION_ID]);
      const source = await runSource(home, dbPath, 'claude.sessions');

      const first = await source.run();
      expect(first).toMatchObject({ changed: true });
      expect(tokenTotal(await storedClaudeRow(dbPath, SESSION_ID))).toBe(7300);

      rmSync(transcript);
      const second = await source.run();
      const row = await storedClaudeRow(dbPath, SESSION_ID);

      expect(second).toMatchObject({ changed: false });
      expect(tokenTotal(row)).toBe(7300);
      expect(row?.model).toBe('claude-sonnet-4-6');
      expect(row?.usageUnavailable).toBeUndefined();
    });
  });

  test('a pruned Claude transcript keeps its stored usage after an engine restart', async () => {
    await withHome(async (home, dbPath) => {
      const transcript = writeTranscript(home);
      writeHistory(home, [SESSION_ID]);
      await (await runSource(home, dbPath, 'claude.sessions')).run();
      expect(tokenTotal(await storedClaudeRow(dbPath, SESSION_ID))).toBe(7300);

      rmSync(transcript);
      const restarted = await (await runSource(home, dbPath, 'claude.sessions')).run();
      const row = await storedClaudeRow(dbPath, SESSION_ID);

      expect(restarted).toMatchObject({ changed: false });
      expect(tokenTotal(row)).toBe(7300);
      expect(row?.model).toBe('claude-sonnet-4-6');
      expect(row?.usageUnavailable).toBeUndefined();
    });
  });

  test('a session only the prompt history names is still recorded as usage unavailable', async () => {
    await withHome(async (home, dbPath) => {
      writeHistory(home, [HISTORY_ONLY_SESSION_ID]);

      const first = await (await runSource(home, dbPath, 'claude.sessions')).run();
      const row = await storedClaudeRow(dbPath, HISTORY_ONLY_SESSION_ID);

      expect(first).toMatchObject({ changed: true });
      expect(row?.usageUnavailable).toBe(true);
      expect(tokenTotal(row)).toBe(0);
    });
  });
});
