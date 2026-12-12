import { Database } from 'bun:sqlite';
import { describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createLocalHistoryStorage, LocalHistoryStorage } from '@ai-usage/local-machine/local-history';
import { importPeerMergeBundle, queryReportRows } from '@ai-usage/usage-store/testing';
import { exportLocalMergeBundle, previewPeerMergeBundle, usageStorePath } from '@ai-usage/usage-store/writer';
import { Console, Effect } from 'effect';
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
    /** One pass with performance spans on; returns the span lines it printed. */
    runLogged: async () => {
      const lines: string[] = [];
      const capture: Console.Console = {
        ...globalThis.console,
        error: (...values: unknown[]) => {
          lines.push(values.map(String).join(' '));
        },
      };
      const previous = process.env.AI_USAGE_PERF;
      process.env.AI_USAGE_PERF = '1';
      try {
        await Effect.runPromise(
          source.run({ reportProgress: () => Effect.void }).pipe(Effect.provideService(Console.Console, capture)),
        );
      } finally {
        if (previous === undefined) {
          delete process.env.AI_USAGE_PERF;
        } else {
          process.env.AI_USAGE_PERF = previous;
        }
      }
      return lines;
    },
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
    readonly home: string;
    readonly root: string;
    readonly run: () => Promise<{ changed: boolean }>;
    readonly runLogged: () => Promise<readonly string[]>;
    /** Stages an export as the managed inbox does and returns the managed copy's path. */
    readonly stage: (name: string, text: string, mtime: Date) => Promise<string>;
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
        home,
        root,
        run: source.run,
        runLogged: source.runLogged,
        stage: async (name, text, mtime) => {
          const filePath = path.join(root, name);
          writeFileSync(filePath, text);
          const staged = await stageCursorUsageExport(
            { filePath, kind: 'operator-file' },
            { configCwd: root, inboxDirectory, operatorCwd: root },
          );
          // A managed export's modification time is its staging time; pin it so the order is exact.
          utimesSync(staged.path, mtime, mtime);
          return staged.path;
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

  /** Deletes every source turn record: the store as a binary from before ADR 0100 left it. */
  const withoutRecords = (dbPath: string) => {
    const db = new Database(dbPath);
    try {
      db.run('DELETE FROM usage_row_source_turns');
    } finally {
      db.close();
    }
  };

  /**
   * A configured export whose 10:01 turn is replaced by one at 10:01:30 (same first and last turn, same
   * totals), plus a newer staged export that extends the cluster, so the pass no longer emits the stored
   * row's key. Returns the stored row as the first pass left it.
   */
  const replaceByCollidingCluster = async ({ dbPath, root, run, stage }: CursorFixture, legacy: boolean) => {
    const configured = path.join(root, 'export.csv');
    writeFileSync(configured, exportText([turn('10:00'), turn('10:01'), turn('10:02')]));
    await run();
    const [before, ...others] = await cursorRows(dbPath, ['active']);
    if (before === undefined || others.length > 0) {
      throw new Error('expected the first pass to store one Cursor row');
    }
    if (legacy) {
      withoutRecords(dbPath);
    }
    const movedTurn = '2026-07-30T10:01:30.000Z,user,On-Demand,gpt-5,0,10,0,5,0.01';
    writeFileSync(configured, exportText([turn('10:00'), movedTurn, turn('10:02')]));
    utimesSync(configured, stagedAt(10), stagedAt(10));
    await stage('b.csv', exportText([turn('10:04')]), stagedAt(20));
    const second = await run();
    return { before, second };
  };

  // ADR 0098 proves that a stored row has the rebuilt row's key and content (interval, call count,
  // totals, model segments, first file), not the same member turns. Source turn records (ADR 0100)
  // remove that residual for a recorded row: its replaced 10:01 turn is held by no row, so it stays
  // active and the two kept turns count twice, an overcount that hides no usage. A row stored before
  // records keeps the ADR 0098 residual: it is superseded and the replaced turn counts nowhere.
  test('a row whose configured export was replaced by an exactly colliding cluster stays active once its turns are recorded', async () => {
    await withCursorFixture(async (fixture) => {
      const { before } = await replaceByCollidingCluster(fixture, false);

      expect(await cursorRows(fixture.dbPath, ['superseded'])).toEqual([]);
      expect(await cursorRows(fixture.dbPath, ['active'])).toContainEqual(before);
      // 105 = the stored row (45) and the four turns of the current inputs (60).
      expect(await activeTotal(fixture.dbPath)).toBe(105);
    }, "export default { cursor: { usageExportPaths: ['export.csv'] } };\n");
  });

  test('a row whose configured export was replaced by an exactly colliding cluster is superseded when it was stored before turn records', async () => {
    await withCursorFixture(async (fixture) => {
      const { before } = await replaceByCollidingCluster(fixture, true);
      const [superseded, ...otherSuperseded] = await cursorRows(fixture.dbPath, ['superseded']);

      expect(otherSuperseded).toEqual([]);
      expect(superseded).toEqual(before);
      // 60 = the four turns of the current inputs; the replaced 10:01 turn's 15 tokens count nowhere.
      expect(await activeTotal(fixture.dbPath)).toBe(60);
    }, "export default { cursor: { usageExportPaths: ['export.csv'] } };\n");
  });

  describe('a Cursor turn counts once whichever row holds it', () => {
    const COMPOSER_START = Date.parse('2026-07-30T10:00:00.000Z');
    let databaseMtime = Date.parse('2026-07-30T11:00:00.000Z');

    /**
     * A real Cursor database in the temporary home. Each composer has a user bubble and an assistant
     * bubble with a token count (0 unless given), the shapes the collector maps to a session row. A
     * fresh modification time makes the collector cache see a new database.
     */
    const writeCursorDb = (
      home: string,
      composers: readonly { readonly createdAtMs: number; readonly id: string; readonly tokens?: number }[],
    ) => {
      const databasePath = path.join(home, '.config', 'Cursor', 'User', 'globalStorage', 'state.vscdb');
      mkdirSync(path.dirname(databasePath), { recursive: true });
      rmSync(databasePath, { force: true });
      const db = new Database(databasePath, { create: true });
      try {
        db.run('CREATE TABLE cursorDiskKV (key TEXT PRIMARY KEY, value BLOB)');
        const insert = db.prepare('INSERT INTO cursorDiskKV VALUES (?, ?)');
        for (const { createdAtMs, id, tokens = 0 } of composers) {
          insert.run(
            `composerData:${id}`,
            JSON.stringify({
              name: `Composer ${id}`,
              createdAt: createdAtMs,
              totalLinesAdded: 0,
              totalLinesRemoved: 0,
            }),
          );
          insert.run(`bubbleId:${id}:user-1`, JSON.stringify({ type: 1, text: 'Run the fixture' }));
          insert.run(
            `bubbleId:${id}:assistant-1`,
            JSON.stringify({ tokenCount: { inputTokens: tokens, outputTokens: 0 } }),
          );
        }
      } finally {
        db.close();
      }
      databaseMtime += 60_000;
      utimesSync(databasePath, new Date(databaseMtime), new Date(databaseMtime));
    };
    const composer = { createdAtMs: COMPOSER_START, id: 'composer-1' };
    const otherComposer = { createdAtMs: Date.parse('2026-07-29T10:00:00.000Z'), id: 'composer-0' };
    const sessionRowCount = async (dbPath: string, status: 'active' | 'superseded') =>
      (await cursorRows(dbPath, [status])).filter((row) => row.source.sourceSessionId !== null).length;

    for (const legacy of [true, false]) {
      test(`a stale export row whose turns a session row now holds is superseded (${legacy ? 'stored before records' : 'recorded'})`, async () => {
        await withCursorFixture(async ({ dbPath, home, run, stage }) => {
          await stage('a.csv', exportA, stagedAt(10));
          await run();
          if (legacy) {
            withoutRecords(dbPath);
          }
          writeCursorDb(home, [composer]);
          const second = await run();
          const third = await run();

          expect(second).toMatchObject({ changed: true });
          expect(third).toMatchObject({ changed: false });
          expect(await activeTotal(dbPath)).toBe(30);
          expect(await cursorRows(dbPath, ['superseded'])).toHaveLength(1);
          expect(await sessionRowCount(dbPath, 'active')).toBe(1);
        });
      });

      test(`a stale session row whose turns an export row now holds is superseded (${legacy ? 'stored before records' : 'recorded'})`, async () => {
        await withCursorFixture(async ({ dbPath, home, run, stage }) => {
          writeCursorDb(home, [composer]);
          await stage('a.csv', exportA, stagedAt(10));
          await run();
          expect(await sessionRowCount(dbPath, 'active')).toBe(1);
          if (legacy) {
            withoutRecords(dbPath);
          }
          writeCursorDb(home, [otherComposer]);
          const second = await run();
          const third = await run();

          expect(second).toMatchObject({ changed: true });
          expect(third).toMatchObject({ changed: false });
          expect(await activeTotal(dbPath)).toBe(30);
          expect(await sessionRowCount(dbPath, 'superseded')).toBe(1);
        });
      });
    }

    test('a superseded session row becomes active again when its composer comes back unchanged', async () => {
      await withCursorFixture(async ({ dbPath, home, run, stage }) => {
        writeCursorDb(home, [composer]);
        await stage('a.csv', exportA, stagedAt(10));
        await run();
        writeCursorDb(home, [otherComposer]);
        await run();
        expect(await sessionRowCount(dbPath, 'superseded')).toBe(1);

        writeCursorDb(home, [composer]);
        const third = await run();
        const fourth = await run();

        expect(third).toMatchObject({ changed: true });
        expect(fourth).toMatchObject({ changed: false });
        // composer-1 holds both turns again; composer-0, which the database still holds, stays active.
        expect(await sessionRowCount(dbPath, 'active')).toBe(2);
        expect(await sessionRowCount(dbPath, 'superseded')).toBe(0);
        expect(await cursorRows(dbPath, ['superseded'])).toHaveLength(1);
        expect(await activeTotal(dbPath)).toBe(30);
      });
    });

    test('an export row whose turns are no longer read stays active', async () => {
      await withCursorFixture(async ({ dbPath, home, run, stage }) => {
        const staged = await stage('a.csv', exportA, stagedAt(10));
        await run();
        rmSync(staged);
        writeCursorDb(home, [composer]);
        const second = await run();
        const third = await run();

        expect(second).toMatchObject({ changed: true });
        expect(third).toMatchObject({ changed: false });
        expect(await cursorRows(dbPath, ['superseded'])).toEqual([]);
        expect(await activeTotal(dbPath)).toBe(30);
      });
    });

    test('a recorded row only partly held stays active: the kept turns count twice, none counts nowhere', async () => {
      await withCursorFixture(async ({ dbPath, root, run, stage }) => {
        const configured = path.join(root, 'export.csv');
        writeFileSync(configured, exportText([turn('10:00'), turn('10:01'), turn('10:02')]));
        await run();
        const movedTurn = '2026-07-30T10:01:30.000Z,user,On-Demand,gpt-5,0,10,0,5,0.01';
        writeFileSync(configured, exportText([turn('10:00'), movedTurn, turn('10:02')]));
        await stage('b.csv', exportText([turn('10:04')]), stagedAt(20));
        const second = await run();
        const third = await run();

        expect(second).toMatchObject({ changed: true });
        expect(third).toMatchObject({ changed: false });
        expect(await cursorRows(dbPath, ['superseded'])).toEqual([]);
        expect(await activeTotal(dbPath)).toBe(105);
      }, "export default { cursor: { usageExportPaths: ['export.csv'] } };\n");
    });

    /** Pass 1 without a database (one export row, 45), pass 2 with the composer (the session row holds all three turns). */
    const supersedeByComposer = async ({ dbPath, home, root, run }: CursorFixture, composerTokens = 0) => {
      writeFileSync(path.join(root, 'export.csv'), exportText([turn('10:00'), turn('10:01'), turn('10:02')]));
      await run();
      const afterFirst = await activeTotal(dbPath);
      writeCursorDb(home, [{ ...composer, tokens: composerTokens }]);
      await run();
      return {
        afterFirst,
        afterSecond: await activeTotal(dbPath),
        supersededAfterSecond: (await cursorRows(dbPath, ['superseded'])).length,
      };
    };

    test('a superseded export row becomes active again when a narrower input leaves a turn counted nowhere', async () => {
      await withCursorFixture(async (fixture) => {
        const passes = await supersedeByComposer(fixture);
        expect(passes).toEqual({ afterFirst: 45, afterSecond: 45, supersededAfterSecond: 1 });
        writeFileSync(path.join(fixture.root, 'export.csv'), exportText([turn('10:00'), turn('10:02')]));
        const third = await fixture.run();
        const fourth = await fixture.run();

        expect(third).toMatchObject({ changed: true });
        expect(fourth).toMatchObject({ changed: false });
        expect(await cursorRows(fixture.dbPath, ['superseded'])).toEqual([]);
        // 75 = the reactivated export row (45) and the session row re-merged with 10:00 and 10:02 (30).
        expect(await activeTotal(fixture.dbPath)).toBe(75);
      }, "export default { cursor: { usageExportPaths: ['export.csv'] } };\n");
    });

    /** Every Cursor row, status and source turn record the store holds, `recorded_at` left out. */
    const storeState = (dbPath: string) => {
      const db = new Database(dbPath, { readonly: true });
      try {
        return JSON.stringify([
          db.query('SELECT row_key, content_hash, status, row_json FROM usage_rows ORDER BY row_key').all(),
          db
            .query(
              'SELECT row_key, row_content_hash, turn_keys, coverage_only FROM usage_row_source_turns ORDER BY row_key',
            )
            .all(),
        ]);
      } finally {
        db.close();
      }
    };

    test('a pass whose store transaction fails leaves every row and record as it was', async () => {
      await withCursorFixture(async (fixture) => {
        const passes = await supersedeByComposer(fixture);
        expect(passes).toEqual({ afterFirst: 45, afterSecond: 45, supersededAfterSecond: 1 });
        const before = storeState(fixture.dbPath);
        const refuse = (sql: string) => {
          const db = new Database(fixture.dbPath);
          try {
            db.exec(sql);
          } finally {
            db.close();
          }
        };
        // The export narrows to two of the three turns; the store refuses the record of the rebuilt composer.
        writeFileSync(path.join(fixture.root, 'export.csv'), exportText([turn('10:00'), turn('10:02')]));
        refuse(`
          CREATE TRIGGER refuse_source_turn_records BEFORE INSERT ON usage_row_source_turns
          BEGIN
            SELECT RAISE(ABORT, 'source turn record refused');
          END;
        `);

        await expect(fixture.run()).rejects.toThrow();
        refuse('DROP TRIGGER refuse_source_turn_records');

        // Neither the narrowed composer nor anything else was written: the 10:01 turn still counts.
        expect(storeState(fixture.dbPath)).toBe(before);
        expect(await activeTotal(fixture.dbPath)).toBe(45);

        const next = await fixture.run();

        expect(next).toMatchObject({ changed: true });
        // 75 = the reactivated export row (45) and the composer re-merged with 10:00 and 10:02 (30).
        expect(await activeTotal(fixture.dbPath)).toBe(75);
      }, "export default { cursor: { usageExportPaths: ['export.csv'] } };\n");
    });

    test('a pass that leaves every row in the store still records the turns of its holders', async () => {
      await withCursorFixture(async (fixture) => {
        await supersedeByComposer(fixture);
        const rowsBefore = await cursorRows(fixture.dbPath, ['active', 'superseded']);
        // The store as a binary from before ADR 0100 left it: rows, no records.
        withoutRecords(fixture.dbPath);

        const lines = await fixture.runLogged();
        const span = lines.find((line) => line.includes('.supersedeHeldSourceTurnRows ')) ?? '';

        // No row reached the import, and the composer's record was written all the same.
        expect(span).toContain(' rows=0 ');
        expect(span).toContain(' recordsWritten=1 ');
        expect(await cursorRows(fixture.dbPath, ['active', 'superseded'])).toEqual(rowsBefore);
      }, "export default { cursor: { usageExportPaths: ['export.csv'] } };\n");
    });

    test('a superseded export row stays superseded when its composer falls back to its database tokens', async () => {
      await withCursorFixture(async (fixture) => {
        const passes = await supersedeByComposer(fixture, 7);
        expect(passes).toEqual({ afterFirst: 45, afterSecond: 45, supersededAfterSecond: 1 });
        writeFileSync(
          path.join(fixture.root, 'export.csv'),
          exportText(['2026-07-30T14:00:00.000Z,user,On-Demand,gpt-5,0,10,0,5,0.01']),
        );
        const third = await fixture.run();
        const fourth = await fixture.run();

        expect(third).toMatchObject({ changed: true });
        expect(fourth).toMatchObject({ changed: false });
        expect(await cursorRows(fixture.dbPath, ['superseded'])).toHaveLength(1);
        // 22 = the composer's database measure (7) and the 14:00 export row (15).
        expect(await activeTotal(fixture.dbPath)).toBe(22);

        // The composer leaves the database. Cursor never retires its row, so its measure still stands for
        // the export turns it held, and the superseded export row stays superseded.
        writeCursorDb(fixture.home, []);
        await fixture.run();
        const sixth = await fixture.run();

        expect(sixth).toMatchObject({ changed: false });
        expect(await cursorRows(fixture.dbPath, ['superseded'])).toHaveLength(1);
        expect(await activeTotal(fixture.dbPath)).toBe(22);
      }, "export default { cursor: { usageExportPaths: ['export.csv'] } };\n");
    });

    test('a superseded export row stays superseded after a failed export read rewrote its composer', async () => {
      await withCursorFixture(async ({ dbPath, home, root, run }) => {
        const configured = path.join(root, 'export.csv');
        writeFileSync(configured, exportText([turn('10:00')]));
        await run();
        writeCursorDb(home, [{ ...composer, tokens: 40 }]);
        await run();
        expect(await cursorRows(dbPath, ['superseded'])).toHaveLength(1);
        expect(await activeTotal(dbPath)).toBe(15);

        // The export cannot be read: the pass stores the composer's database measure and declares nothing.
        writeFileSync(configured, `Date,Model\n${turn('10:00')}\n`);
        await run();
        expect(await activeTotal(dbPath)).toBe(40);
        // The composer leaves the database and the export is readable again, without the turn.
        writeCursorDb(home, []);
        writeFileSync(configured, exportText([]));
        await run();
        const last = await run();

        expect(last).toMatchObject({ changed: false });
        expect(await cursorRows(dbPath, ['superseded'])).toHaveLength(1);
        // 40 = the composer's database measure, which counts the 10:00 turn: the export row stays superseded.
        expect(await activeTotal(dbPath)).toBe(40);
      }, "export default { cursor: { usageExportPaths: ['export.csv'] } };\n");
    });

    test('a composer fallen back to a database measure above its turns is not superseded when they return', async () => {
      await withCursorFixture(async ({ dbPath, home, root, run }) => {
        const configured = path.join(root, 'export.csv');
        writeCursorDb(home, [{ ...composer, tokens: 40 }]);
        writeFileSync(configured, exportText([turn('10:00')]));
        await run();
        expect(await activeTotal(dbPath)).toBe(15);
        writeFileSync(configured, exportText([]));
        await run();
        expect(await activeTotal(dbPath)).toBe(40);

        // The composer leaves the database and the export holding the 10:00 turn comes back.
        writeCursorDb(home, []);
        writeFileSync(configured, exportText([turn('10:00')]));
        await run();
        const last = await run();

        expect(last).toMatchObject({ changed: false });
        expect(await cursorRows(dbPath, ['superseded'])).toEqual([]);
        // 55 = the composer's database measure (40, the 10:00 turn and 25 tokens no export holds) and the
        // export row holding the 10:00 turn (15): the turn counts twice, and no token is lost (ADR 0100 residual).
        expect(await activeTotal(dbPath)).toBe(55);
      }, "export default { cursor: { usageExportPaths: ['export.csv'] } };\n");
    });
  });

  /**
   * ADR 0099 (a replayed Claude call counts in its origin) lowers a Claude row in the collector and writes
   * no status; ADRs 0098 and 0100 supersede Cursor rows in the store. In one store neither touches the other's
   * rows, and no reader (reports, the merge bundle, the `/sync` preview) can take one for the other.
   */
  test('the replayed Claude call rule and the Cursor supersession rules keep to their own rows', async () => {
    await withCursorFixture(async ({ dbPath, home, run, stage }) => {
      const ORIGIN = '2b3c4d5e-6f70-4a81-9b2c-3d4e5f607182';
      const FORK = '8a9b0c1d-2e3f-4a5b-8c6d-7e8f9a0b1c2d';
      const record = (index: number, sessionId: string, inputTokens?: number) => ({
        cwd: CWD,
        message:
          inputTokens === undefined
            ? { content: [{ text: 'Go on', type: 'text' }], role: 'user' }
            : {
                content: [{ text: 'Done.', type: 'text' }],
                id: `message-${index}`,
                model: 'claude-sonnet-4-6',
                role: 'assistant',
                usage: { input_tokens: inputTokens, output_tokens: 100 },
              },
        parentUuid: index === 0 ? null : `record-${index - 1}`,
        ...(inputTokens === undefined ? {} : { requestId: `request-${index}` }),
        sessionId,
        timestamp: `2026-07-30T09:0${index}:00.000Z`,
        type: inputTokens === undefined ? 'user' : 'assistant',
        uuid: `record-${index}`,
      });
      const origin = [record(0, ORIGIN), record(1, ORIGIN, 1000)];
      const fork = (marked: boolean) => [
        ...origin.map((copied) => ({
          ...copied,
          sessionId: FORK,
          ...(marked ? { forkedFrom: { messageUuid: copied.uuid, sessionId: ORIGIN } } : {}),
        })),
        record(2, FORK),
        record(3, FORK, 300),
      ];
      const directory = path.join(home, '.claude', 'projects', '-work-fixture');
      mkdirSync(directory, { recursive: true });
      const writeJsonl = (sessionId: string, records: readonly unknown[], mtime: Date) => {
        const file = path.join(directory, `${sessionId}.jsonl`);
        writeFileSync(file, `${records.map((line) => JSON.stringify(line)).join('\n')}\n`);
        utimesSync(file, mtime, mtime);
      };
      const claude = await runSource(home, dbPath, 'claude.sessions');
      const peerMachine = { id: 'peer-machine', label: 'Synthetic peer' };
      const peerPath = usageStorePath(path.join(home, 'peer'));
      const statuses = () => {
        const db = new Database(dbPath, { readonly: true });
        try {
          return {
            records: db
              .query(
                'SELECT row_key, harness_key, row_content_hash, turn_keys, coverage_only FROM usage_row_source_turns',
              )
              .all(),
            rows: db
              .query(
                'SELECT harness_key, row_key, content_hash, status, superseded_by FROM usage_rows ORDER BY harness_key, row_key',
              )
              .all() as {
              content_hash: string;
              harness_key: string;
              row_key: string;
              status: string;
              superseded_by: string | null;
            }[],
          };
        } finally {
          db.close();
        }
      };
      const ofHarness = (state: ReturnType<typeof statuses>, harness: string) =>
        state.rows.filter((row) => row.harness_key === harness);

      // Before either rule: the fork counts the copied call, one Cursor export is stored, a peer imports both.
      writeJsonl(ORIGIN, origin, stagedAt(1));
      writeJsonl(FORK, fork(false), stagedAt(1));
      await claude.run();
      await stage('a.csv', exportA, stagedAt(10));
      await run();
      await Effect.runPromise(
        importPeerMergeBundle({
          bundle: await Effect.runPromise(exportLocalMergeBundle({ dbPath, machine })),
          dbPath: peerPath,
          localMachineId: peerMachine.id,
        }),
      );
      expect(tokenTotal(await storedClaudeRow(dbPath, FORK))).toBe(1500);

      // ADR 0099 lowers the fork; a newer export makes a Cursor rule supersede the older export row.
      writeJsonl(FORK, fork(true), stagedAt(2));
      await claude.run();
      const afterClaude = statuses();
      await stage('b.csv', exportText([turn('10:00'), turn('10:02'), turn('10:04')]), stagedAt(20));
      await run();
      const afterCursor = statuses();

      expect(tokenTotal(await storedClaudeRow(dbPath, FORK))).toBe(400);
      // The Cursor pass changed no Claude row, and no Claude row has a source turn record.
      expect(ofHarness(afterCursor, 'claude')).toEqual(ofHarness(afterClaude, 'claude'));
      expect(ofHarness(afterCursor, 'claude').map(({ status, superseded_by }) => [status, superseded_by])).toEqual([
        ['active', null],
        ['active', null],
      ]);
      const recordKeys = afterCursor.records.map((stored) => (stored as { row_key: string }).row_key).sort();
      expect(recordKeys).toEqual(
        ofHarness(afterCursor, 'cursor')
          .map(({ row_key }) => row_key)
          .sort(),
      );
      expect(
        ofHarness(afterCursor, 'cursor')
          .map(({ status }) => status)
          .sort(),
      ).toEqual(['active', 'superseded']);

      // Another Claude pass that reads the fork again changes no Cursor row and no record.
      writeJsonl(FORK, fork(true), stagedAt(3));
      await claude.run();
      expect(ofHarness(statuses(), 'cursor')).toEqual(ofHarness(afterCursor, 'cursor'));
      expect(statuses().records).toEqual(afterCursor.records);

      // Readers: reports hide only the superseded Cursor row; the bundle carries each rule's own form; the
      // peer's preview counts the lowered fork as an update and the stale export row as a supersession.
      const reported = await Effect.runPromise(queryReportRows({ dbPath, harnessKeys: ['claude', 'cursor'] }));
      expect(reported.rows.map((row) => row.harness).sort()).toEqual(['Claude Code', 'Claude Code', 'Cursor']);
      const bundle = await Effect.runPromise(exportLocalMergeBundle({ dbPath, machine }));
      expect(bundle.rows.map((row) => [row.source.harnessKey, row.status]).sort()).toEqual([
        ['claude', 'active'],
        ['claude', 'active'],
        ['cursor', 'active'],
        ['cursor', 'superseded'],
      ]);
      expect(
        await Effect.runPromise(previewPeerMergeBundle({ bundle, dbPath: peerPath, localMachineId: peerMachine.id })),
      ).toMatchObject({ deleted: 0, inserted: 1, superseded: 1, updated: 1 });
    });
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
