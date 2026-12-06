import { Database } from 'bun:sqlite';
import { describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createLocalHistoryStorage, LocalHistoryStorage } from '@ai-usage/local-machine/local-history';
import { queryReportRows } from '@ai-usage/usage-store/testing';
import { usageStorePath } from '@ai-usage/usage-store/writer';
import { Effect } from 'effect';
import { stageCursorUsageExport } from './input-file';
import { createScheduledSourceRegistry } from './source-adapters';
import { isolatedSourceOptions } from './source-test-fixtures';

const NOW = new Date('2026-07-30T12:00:00.000Z');
const machine = { id: 'preservation-machine', label: 'Synthetic preservation fixture' };
const SESSION_ID = '5f0c2a8e-7d41-4b6a-9c3e-1a2b3c4d5e6f';
const HISTORY_ONLY_SESSION_ID = '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d';
const CWD = '/work/fixture';

const runSource = async (
  home: string,
  dbPath: string,
  id: 'claude.sessions' | 'cursor.sessions',
  configCwd?: string,
) => {
  const registry = await Effect.runPromise(
    createScheduledSourceRegistry({
      ...isolatedSourceOptions,
      machine,
      dbPath,
      now: () => NOW,
      ...(configCwd === undefined ? {} : { configCwd }),
    }).pipe(Effect.provideService(LocalHistoryStorage, createLocalHistoryStorage(home))),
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

describe('overlapping Cursor exports count each turn once', () => {
  const HEADER = 'Date,User,Kind,Model,Input (w/ Cache Write),Input (w/o Cache Write),Cache Read,Output Tokens,Cost';
  /** One 15-token turn (10 input, 5 output) at 10:MM, or another token count. */
  const turn = (minute: string, input = 10) => `2026-07-30T${minute}:00.000Z,user,On-Demand,gpt-5,0,${input},0,5,0.01`;
  const exportText = (lines: readonly string[]) => `${[HEADER, ...lines].join('\n')}\n`;
  const digestPrefix = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 12);

  interface CursorFixture {
    readonly dbPath: string;
    readonly root: string;
    readonly run: () => Promise<{ changed: boolean }>;
    readonly stage: (name: string, text: string, mtime: Date) => Promise<void>;
  }

  const withCursorFixture = async (run: (fixture: CursorFixture) => Promise<void>, configText?: string) => {
    const root = mkdtempSync(path.join(tmpdir(), 'ai-usage-cursor-exports-'));
    try {
      const home = path.join(root, 'home');
      const inboxDirectory = path.join(root, 'state', 'inbox');
      mkdirSync(home, { mode: 0o700 });
      mkdirSync(inboxDirectory, { mode: 0o700, recursive: true });
      if (configText !== undefined) {
        writeFileSync(path.join(root, 'ai-usage.config.ts'), configText);
      }
      const dbPath = usageStorePath(home);
      const source = await runSource(home, dbPath, 'cursor.sessions', root);
      await run({
        dbPath,
        root,
        run: source.run,
        stage: async (name, text, mtime) => {
          const filePath = path.join(root, name);
          writeFileSync(filePath, text);
          const staged = await stageCursorUsageExport(
            { filePath, kind: 'operator-file' },
            { configCwd: root, inboxDirectory, operatorCwd: root },
          );
          // A managed export's modification time is its staging time; pin it so the order is exact.
          utimesSync(staged.path, mtime, mtime);
        },
      });
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  };

  const cursorRows = async (dbPath: string, statuses: ('active' | 'superseded')[]) => {
    const stored = await Effect.runPromise(queryReportRows({ dbPath, harnessKeys: ['cursor'], statuses }));
    if (stored.skipped !== 0) {
      throw new Error(`expected every stored row to validate, ${stored.skipped} skipped`);
    }
    return stored.rows;
  };
  const activeTotal = async (dbPath: string) =>
    (await cursorRows(dbPath, ['active'])).reduce((total, row) => total + (tokenTotal(row) ?? 0), 0);

  const exportA = exportText([turn('10:00'), turn('10:02')]);
  const stagedAt = (minute: number) => new Date(Date.UTC(2026, 6, 30, 10, minute));

  test('a newer export that extends a cluster supersedes the older row', async () => {
    await withCursorFixture(async ({ dbPath, run, stage }) => {
      await stage('a.csv', exportA, stagedAt(10));
      const first = await run();
      expect(await activeTotal(dbPath)).toBe(30);

      await stage('b.csv', exportText([turn('10:00'), turn('10:02'), turn('10:04')]), stagedAt(20));
      const second = await run();
      const third = await run();

      expect(first).toMatchObject({ changed: true });
      expect(second).toMatchObject({ changed: true });
      expect(third).toMatchObject({ changed: false });
      expect(await activeTotal(dbPath)).toBe(45);
      expect(await cursorRows(dbPath, ['superseded'])).toHaveLength(1);
    });
  });

  test('a newer export read first with a separate cluster supersedes the older row', async () => {
    let exportB = exportText([turn('10:00'), turn('10:02'), turn('11:00')]);
    // Zero-token lines are skipped by the parser and only move the digest: make B's managed name
    // sort first so it is read first and lends its path to the 10:00 cluster.
    for (let cost = 1; digestPrefix(exportB).localeCompare(digestPrefix(exportA)) >= 0; cost++) {
      exportB = `${exportB}2026-07-30T09:00:00.000Z,user,Included,gpt-5,0,0,0,0,0.${cost}\n`;
    }
    await withCursorFixture(async ({ dbPath, run, stage }) => {
      await stage('a.csv', exportA, stagedAt(10));
      await run();
      await stage('b.csv', exportB, stagedAt(20));
      await run();
      const third = await run();

      expect(third).toMatchObject({ changed: false });
      expect(await activeTotal(dbPath)).toBe(45);
      expect(await cursorRows(dbPath, ['superseded'])).toHaveLength(1);
    });
  });

  test('a row whose configured export was replaced stays active', async () => {
    await withCursorFixture(async ({ dbPath, root, run }) => {
      const configured = path.join(root, 'export.csv');
      writeFileSync(configured, exportA);
      await run();
      const [before, ...others] = await cursorRows(dbPath, ['active']);
      if (before === undefined) {
        throw new Error('expected the first pass to store one Cursor row');
      }
      writeFileSync(configured, exportText([turn('10:00', 30), turn('10:03', 30)]));
      await run();
      await run();
      const after = await cursorRows(dbPath, ['active']);

      expect(others).toEqual([]);
      expect(after).toHaveLength(2);
      expect(after).toContainEqual(before);
      expect(await cursorRows(dbPath, ['superseded'])).toEqual([]);
    }, "export default { cursor: { usageExportPaths: ['export.csv'] } };\n");
  });

  // Pins a known residual (ADR 0098, consequences, 2026-12-05): supersession proves the stored row has
  // the rebuilt row's key and content (interval, call count, totals, model segments, first file), not
  // the same member turns. A configured export replaced by one whose cluster collides on all of those
  // supersedes the stored row although one of its turns is in no input any more. Turn digests in usage
  // schema 6 would refuse this; until then the behaviour below is the accepted one.
  test('a row whose configured export was replaced by an exactly colliding cluster is superseded', async () => {
    await withCursorFixture(async ({ dbPath, root, run, stage }) => {
      const configured = path.join(root, 'export.csv');
      writeFileSync(configured, exportText([turn('10:00'), turn('10:01'), turn('10:02')]));
      await run();
      const [before, ...others] = await cursorRows(dbPath, ['active']);
      if (before === undefined) {
        throw new Error('expected the first pass to store one Cursor row');
      }
      // The same first and last turn and the same totals, but the 10:01 turn is now one at 10:01:30.
      const movedTurn = '2026-07-30T10:01:30.000Z,user,On-Demand,gpt-5,0,10,0,5,0.01';
      writeFileSync(configured, exportText([turn('10:00'), movedTurn, turn('10:02')]));
      utimesSync(configured, stagedAt(10), stagedAt(10));
      // A newer export extends the cluster, so this pass no longer emits the stored row's key.
      await stage('b.csv', exportText([turn('10:04')]), stagedAt(20));
      await run();
      const [superseded, ...otherSuperseded] = await cursorRows(dbPath, ['superseded']);

      expect(others).toEqual([]);
      expect(otherSuperseded).toEqual([]);
      // The stored row, with its 10:01 turn, is now among the superseded rows.
      expect(superseded).toEqual(before);
      // 60 = the four turns of the current inputs; the replaced 10:01 turn's 15 tokens count nowhere.
      expect(await activeTotal(dbPath)).toBe(60);
    }, "export default { cursor: { usageExportPaths: ['export.csv'] } };\n");
  });
});

describe('a replayed Claude call counts once', () => {
  const ORIGIN_ID = '1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f';
  const FORK_ID = '7e8f9a0b-1c2d-4e3f-9a4b-5c6d7e8f9a0b';
  const call = (index: number, sessionId: string, inputTokens: number) => ({
    cwd: CWD,
    message: {
      content: [{ text: 'Done.', type: 'text' }],
      id: `message-${index}`,
      model: 'claude-sonnet-4-6',
      role: 'assistant',
      usage: { input_tokens: inputTokens, output_tokens: 100 },
    },
    parentUuid: `record-${index - 1}`,
    requestId: `request-${index}`,
    sessionId,
    timestamp: `2026-07-30T10:0${index}:00.000Z`,
    type: 'assistant',
    uuid: `record-${index}`,
  });
  const prompt = (index: number, sessionId: string, text: string) => ({
    cwd: CWD,
    message: { content: [{ text, type: 'text' }], role: 'user' },
    parentUuid: index === 0 ? null : `record-${index - 1}`,
    sessionId,
    timestamp: `2026-07-30T10:0${index}:00.000Z`,
    type: 'user',
    uuid: `record-${index}`,
  });
  /** The origin: one prompt and two calls, (1,000 + 100) + (2,000 + 100) = 3,200 tokens. */
  const originRecords = () => [
    prompt(0, ORIGIN_ID, 'Build the usage report'),
    call(1, ORIGIN_ID, 1000),
    call(2, ORIGIN_ID, 2000),
  ];
  /** The fork: the origin copied with the fork's ids, then its own prompt and one 400-token call. */
  const forkRecords = (marked: boolean) => [
    ...originRecords().map((record, index) => ({
      ...record,
      sessionId: FORK_ID,
      uuid: `fork-copy-${index}`,
      ...(marked ? { forkedFrom: { messageUuid: record.uuid, sessionId: ORIGIN_ID } } : {}),
    })),
    { sessionId: FORK_ID, type: 'atis-latch' },
    { ...prompt(5, FORK_ID, 'Now add the summary'), parentUuid: 'fork-copy-2', uuid: 'fork-user-5' },
    { ...call(6, FORK_ID, 300), parentUuid: 'fork-user-5', uuid: 'fork-assistant-6' },
  ];
  const writeSession = (home: string, sessionId: string, records: readonly unknown[]): string => {
    const directory = path.join(home, '.claude', 'projects', '-work-fixture');
    mkdirSync(directory, { recursive: true });
    const transcript = path.join(directory, `${sessionId}.jsonl`);
    writeFileSync(transcript, `${records.map((record) => JSON.stringify(record)).join('\n')}\n`);
    return transcript;
  };
  const storedForkKeys = (dbPath: string) => {
    const db = new Database(dbPath, { readonly: true });
    try {
      return db
        .query<{ row_key: string; status: string }, [string]>(
          'SELECT row_key, status FROM usage_rows WHERE source_session_id = ?',
        )
        .all(FORK_ID);
    } finally {
      db.close();
    }
  };

  test('stores each call once: the fork row holds only its own call', async () => {
    await withHome(async (home, dbPath) => {
      writeSession(home, ORIGIN_ID, originRecords());
      writeSession(home, FORK_ID, forkRecords(true));
      const first = await (await runSource(home, dbPath, 'claude.sessions')).run();

      expect(first).toMatchObject({ changed: true });
      expect(tokenTotal(await storedClaudeRow(dbPath, ORIGIN_ID))).toBe(3200);
      expect(tokenTotal(await storedClaudeRow(dbPath, FORK_ID))).toBe(400);
      expect((await storedClaudeRow(dbPath, FORK_ID))?.calls).toBe(1);
    });
  });

  test('a pruned origin keeps its stored usage and the fork row does not grow back', async () => {
    await withHome(async (home, dbPath) => {
      const origin = writeSession(home, ORIGIN_ID, originRecords());
      const fork = writeSession(home, FORK_ID, forkRecords(true));
      const source = await runSource(home, dbPath, 'claude.sessions');
      await source.run();
      const forkBefore = await storedClaudeRow(dbPath, FORK_ID);

      rmSync(origin);
      // A new mtime misses the collector cache, so the fork is parsed again without its origin.
      const later = new Date('2026-07-30T11:00:00.000Z');
      utimesSync(fork, later, later);
      const second = await source.run();

      expect(second).toMatchObject({ changed: false });
      expect(tokenTotal(await storedClaudeRow(dbPath, ORIGIN_ID))).toBe(3200);
      expect(await storedClaudeRow(dbPath, FORK_ID)).toEqual(forkBefore);
    });
  });

  test('an inflated stored fork row is updated in place to its own call', async () => {
    await withHome(async (home, dbPath) => {
      writeSession(home, ORIGIN_ID, originRecords());
      const fork = writeSession(home, FORK_ID, forkRecords(false));
      await (await runSource(home, dbPath, 'claude.sessions')).run();
      // Unmarked copies are indistinguishable from own records: the fork counts the replayed calls.
      expect(tokenTotal(await storedClaudeRow(dbPath, FORK_ID))).toBe(3600);
      const [keyBefore, ...otherKeys] = storedForkKeys(dbPath);

      writeFileSync(
        fork,
        `${forkRecords(true)
          .map((record) => JSON.stringify(record))
          .join('\n')}\n`,
      );
      const upgraded = await (await runSource(home, dbPath, 'claude.sessions')).run();

      expect(otherKeys).toEqual([]);
      expect(upgraded).toMatchObject({ changed: true });
      expect(tokenTotal(await storedClaudeRow(dbPath, FORK_ID))).toBe(400);
      expect(tokenTotal(await storedClaudeRow(dbPath, ORIGIN_ID))).toBe(3200);
      expect(storedForkKeys(dbPath)).toEqual([{ row_key: keyBefore?.row_key ?? '', status: 'active' }]);
    });
  });
});
