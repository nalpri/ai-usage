import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { HARNESS_ADAPTERS, selectedHarnessAdapters } from '@ai-usage/local-collectors/collectors';
import type { CollectorRow } from '@ai-usage/local-collectors/rtk-enrichment';
import { createLocalHistoryStorage, LocalHistoryStorage } from '@ai-usage/local-machine/local-history';
import {
  insertV2Message,
  OPENCODE_DATABASE_RELATIVE_PATH,
  seedOpenCodeV2Scenario,
  v2AssistantData,
} from '@ai-usage/local-machine/testing/opencode-v2-database';
import { Effect } from 'effect';
import { scrubCursorUsageCsv, scrubHarnessDatabase } from './harness-database-shapes';

const toolPath = path.join(import.meta.dir, 'harness-database-shapes.ts');
const CURSOR_DATABASE_RELATIVE_PATH = path.join('.config', 'Cursor', 'User', 'globalStorage', 'state.vscdb');

const PRIVATE_HOME_PATH = '/home/private-person/projects/secret-repo';
const PRIVATE_PROMPT = 'Please refactor the payroll export for our biggest customer';
const PRIVATE_TITLE = 'Payroll export refactor for the biggest customer';
const PRIVATE_SKILL = 'my-private-skill';
const UNCATALOGUED_MODEL = 'acme-internal-model-7';
const OPERATOR_ADDRESS = 'operator@example.invalid';
const OTHER_ADDRESS = 'someone-else@example.invalid';

// Writing a fixture database commits row by row; on a loaded machine that alone takes seconds.
const DATABASE_TEST_TIMEOUT_MS = 30_000;

const temporaryRoots: string[] = [];

const makeRoot = async (): Promise<string> => {
  const root = await mkdtemp(path.join(tmpdir(), 'harness-database-shapes-'));
  temporaryRoots.push(root);
  return root;
};

afterEach(async () => {
  for (const root of temporaryRoots.splice(0)) {
    await rm(root, { force: true, recursive: true });
  }
});

const runAtHome = <A, E>(home: string, effect: Effect.Effect<A, E, LocalHistoryStorage>): Promise<A> =>
  Effect.runPromise(effect.pipe(Effect.provideService(LocalHistoryStorage, createLocalHistoryStorage(home))));

/** A fresh home whose database at `relativePath` is the given SQL script, run as is. */
const homeWithScript = async (relativePath: string, script: string): Promise<string> => {
  const home = await makeRoot();
  await mkdir(path.dirname(path.join(home, relativePath)), { recursive: true });
  const database = new Database(path.join(home, relativePath), { create: true });
  try {
    database.exec(script);
  } finally {
    database.close();
  }
  return home;
};

/** What a session row says about usage, without the ids, names, paths and dates the scrub replaces. */
const usageFacts = (row: CollectorRow) => ({
  calls: row.calls,
  costActual: row.costActual,
  costQuota: row.costQuota,
  durationMs: row.durationMs,
  linesAdded: row.linesAdded,
  linesDeleted: row.linesDeleted,
  tokCr: row.tokCr,
  tokCw: row.tokCw,
  tokIn: row.tokIn,
  tokOut: row.tokOut,
  tools: row.tools,
  turns: row.turns,
  usageUnavailable: row.usageUnavailable,
});

const rowOf = (rows: readonly CollectorRow[], sessionId: string): CollectorRow => {
  const row = rows.find((candidate) => candidate.source?.sourceSessionId === sessionId);
  if (!row) {
    throw new Error(`expected a row for ${sessionId}`);
  }
  return row;
};

/** The earliest `time_created` of a session (any session when no id is given) across both schemas' session tables. */
const earliestSessionInstant = (databasePath: string, sessionId?: string): number => {
  const database = new Database(databasePath, { readonly: true });
  try {
    const present = new Set(
      database
        .query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'table'")
        .all()
        .map((row) => row.name),
    );
    const instants = ['session', 'session_v2']
      .filter((table) => present.has(table))
      .flatMap((table) =>
        database
          .query<{ at: number }, [string, string]>(`SELECT time_created AS at FROM ${table} WHERE ? = '' OR id = ?`)
          .all(sessionId ?? '', sessionId ?? '')
          .map((row) => row.at),
      );
    return Math.min(...instants);
  } finally {
    database.close();
  }
};

/** Where the time shift puts an instant: the start of its month, keeping its milliseconds. */
const monthStartOf = (ms: number): number => {
  const at = new Date(ms);
  return Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), 1) + (ms % 1000);
};

const writeLegacyOpenCodeDatabase = (databasePath: string): void => {
  const database = new Database(databasePath, { create: true });
  const at = (seconds: number) => Date.parse('2026-07-14T16:20:07.250Z') + seconds * 1000;
  try {
    database.exec(`
      CREATE TABLE session (id TEXT PRIMARY KEY, project_id TEXT, parent_id TEXT, title TEXT, directory TEXT,
        summary_additions INTEGER, summary_deletions INTEGER, time_created INTEGER, time_updated INTEGER);
      CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, data TEXT);
      CREATE TABLE part (id TEXT PRIMARY KEY, message_id TEXT, session_id TEXT, time_created INTEGER, data TEXT);
    `);
    const session = database.prepare('INSERT INTO session VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
    session.run('ses_private', 'project-private', 'ses_parent', PRIVATE_TITLE, PRIVATE_HOME_PATH, 12, 3, at(0), at(90));
    session.run(
      'ses_other',
      'project-private',
      null,
      'Another private title',
      '/home/private-person/other',
      1,
      1,
      0,
      0,
    );
    const message = database.prepare('INSERT INTO message VALUES (?, ?, ?, ?)');
    const assistant = (id: string, seconds: number, extra: Record<string, unknown>) =>
      message.run(
        id,
        'ses_private',
        at(seconds),
        JSON.stringify({
          parentID: 'msg_user',
          role: 'assistant',
          time: { completed: at(seconds + 20), created: at(seconds) },
          ...extra,
        }),
      );
    message.run('msg_user', 'ses_private', at(0), JSON.stringify({ role: 'user', time: { created: at(0) } }));
    assistant('msg_a1', 5, {
      cost: 0.25,
      modelID: 'gpt-5',
      providerID: 'openai',
      tokens: { cache: { read: 20, write: 4 }, input: 50, output: 10, reasoning: 5 },
    });
    assistant('msg_a2', 40, {
      cost: 0.01,
      modelID: UNCATALOGUED_MODEL,
      path: PRIVATE_HOME_PATH,
      providerID: 'acme-private-provider',
      tokens: { cache: { read: 1, write: 0 }, input: 3, output: 1, reasoning: 0 },
    });
    message.run('msg_broken', 'ses_private', at(60), '{not json');
    message.run(
      'msg_other',
      'ses_other',
      0,
      JSON.stringify({ modelID: 'gpt-5', providerID: 'openai', role: 'assistant', tokens: { input: 7, output: 7 } }),
    );
    const part = database.prepare('INSERT INTO part VALUES (?, ?, ?, ?, ?)');
    part.run('prt_prompt', 'msg_user', 'ses_private', at(0), JSON.stringify({ text: PRIVATE_PROMPT, type: 'text' }));
    part.run('prt_ok', 'msg_user', 'ses_private', at(0), JSON.stringify({ text: 'ok', type: 'text' }));
    part.run('prt_tool', 'msg_a1', 'ses_private', at(6), JSON.stringify({ tool: 'bash', type: 'tool' }, null, 2));
    part.run(
      'prt_skill',
      'msg_a1',
      'ses_private',
      at(7),
      JSON.stringify({
        callID: 'call_skill',
        state: {
          input: { name: PRIVATE_SKILL },
          metadata: { dir: `${PRIVATE_HOME_PATH}/.agents/skills/${PRIVATE_SKILL}`, name: PRIVATE_SKILL },
          output: PRIVATE_PROMPT,
          status: 'completed',
          time: { end: at(8), start: at(7) },
        },
        tool: 'skill',
        type: 'tool',
      }),
    );
    part.run('prt_other', 'msg_other', 'ses_other', 0, JSON.stringify({ text: 'other private text', type: 'text' }));
  } finally {
    database.close();
  }
};

describe('OpenCode database shapes', () => {
  test(
    'a legacy session keeps its usage, turns and tools after scrubbing, with no private value left',
    async () => {
      const home = await makeRoot();
      const databasePath = path.join(home, OPENCODE_DATABASE_RELATIVE_PATH);
      await mkdir(path.dirname(databasePath), { recursive: true });
      writeLegacyOpenCodeDatabase(databasePath);

      const script = scrubHarnessDatabase('opencode', databasePath, 'ses_private');
      const original = await runAtHome(home, HARNESS_ADAPTERS.opencode.collectResult);
      const scrubbedHome = await homeWithScript(OPENCODE_DATABASE_RELATIVE_PATH, script);
      const scrubbed = await runAtHome(scrubbedHome, HARNESS_ADAPTERS.opencode.collectResult);

      // The session's first instant, 2026-07-14T16:20:07.250Z, moves to the start of its month.
      expect(earliestSessionInstant(path.join(scrubbedHome, OPENCODE_DATABASE_RELATIVE_PATH))).toBe(
        Date.parse('2026-07-01T00:00:00.250Z'),
      );
      const originalRow = rowOf(original.rows, 'ses_private');
      expect(originalRow).toMatchObject({ calls: 2, tokIn: 53, tools: 2, turns: 1 });
      expect(scrubbed.rows).toHaveLength(1);
      expect(scrubbed.rows.map(usageFacts)).toEqual([usageFacts(originalRow)]);
      expect(scrubbed.rows[0]?.model).toBe('openai/gpt-5');
      expect(scrubbed.observations).toHaveLength(1);
      for (const secret of [
        PRIVATE_HOME_PATH,
        '/home/',
        PRIVATE_PROMPT,
        PRIVATE_TITLE,
        PRIVATE_SKILL,
        UNCATALOGUED_MODEL,
        'acme-private-provider',
        'ses_private',
        'ses_other',
        'msg_',
        'prt_',
        'project-private',
        'project_id',
        'other private text',
        'call_skill',
        'bash',
        '2026-07-14',
      ]) {
        expect(script).not.toContain(secret);
      }
    },
    DATABASE_TEST_TIMEOUT_MS,
  );

  test.each([
    { name: 'a session_v2 session', pick: (ids: { v2Content: string }) => ids.v2Content },
    { name: 'a migrated session read from both schemas', pick: (ids: { shared: string }) => ids.shared },
  ])(
    '$name keeps its usage after scrubbing',
    async ({ pick }) => {
      const home = await makeRoot();
      const scenario = await seedOpenCodeV2Scenario(home);
      const sessionId = pick(scenario.ids);
      const database = new Database(scenario.databasePath);
      try {
        const at = scenario.times.v2ContentStartMs + 200_000;
        insertV2Message(
          database,
          {
            data: JSON.stringify({ text: PRIVATE_PROMPT, time: { created: at } }),
            id: 'v2-private',
            seq: 9,
            sessionId,
            type: 'user',
          },
          at,
        );
        insertV2Message(
          database,
          {
            data: v2AssistantData(
              { id: UNCATALOGUED_MODEL, providerID: 'openai' },
              { input: 2, output: 2 },
              { completed: at + 2000, created: at + 1000 },
              [{ id: 'call_private', name: 'skill', state: { input: { name: PRIVATE_SKILL } }, type: 'tool' }],
            ),
            id: 'v2-private-reply',
            seq: 10,
            sessionId,
            type: 'assistant',
          },
          at + 1000,
        );
      } finally {
        database.close();
      }

      const script = scrubHarnessDatabase('opencode', scenario.databasePath, sessionId);
      const original = await runAtHome(home, HARNESS_ADAPTERS.opencode.collectResult);
      const scrubbedHome = await homeWithScript(OPENCODE_DATABASE_RELATIVE_PATH, script);
      const scrubbed = await runAtHome(scrubbedHome, HARNESS_ADAPTERS.opencode.collectResult);

      const originalStart = earliestSessionInstant(scenario.databasePath, sessionId);
      expect(monthStartOf(originalStart)).toBeLessThan(originalStart);
      expect(earliestSessionInstant(path.join(scrubbedHome, OPENCODE_DATABASE_RELATIVE_PATH))).toBe(
        monthStartOf(originalStart),
      );
      const originalRow = rowOf(original.rows, sessionId);
      expect(originalRow.tokIn + originalRow.tokOut).toBeGreaterThan(0);
      expect(scrubbed.rows.map(usageFacts)).toEqual([usageFacts(originalRow)]);
      for (const secret of [PRIVATE_PROMPT, PRIVATE_SKILL, UNCATALOGUED_MODEL, sessionId, '/work/']) {
        expect(script).not.toContain(secret);
      }
    },
    DATABASE_TEST_TIMEOUT_MS,
  );

  test(
    'refuses a session the database does not hold, without naming it',
    async () => {
      const root = await makeRoot();
      const databasePath = path.join(root, 'opencode.db');
      writeLegacyOpenCodeDatabase(databasePath);

      expect(() => scrubHarnessDatabase('opencode', databasePath, 'ses_missing')).toThrow(
        'The selected session is in none of the session tables.',
      );
    },
    DATABASE_TEST_TIMEOUT_MS,
  );

  test(
    'refuses a database in WAL mode without writing a file beside it',
    async () => {
      const root = await makeRoot();
      const databasePath = path.join(root, 'opencode.db');
      writeLegacyOpenCodeDatabase(databasePath);
      const writer = new Database(databasePath);
      writer.exec('PRAGMA journal_mode = wal');
      writer.close();
      const before = await readdir(root);

      expect(() => scrubHarnessDatabase('opencode', databasePath, 'ses_private')).toThrow(
        'The database is in WAL mode',
      );
      expect(await readdir(root)).toEqual(before);
    },
    DATABASE_TEST_TIMEOUT_MS,
  );
});

const CURSOR_CREATED_AT = Date.parse('2026-02-11T09:30:00.000Z');

/** The composer's own `createdAt`, and the one its first reply bubble carries (none by default). */
interface CursorInstants {
  readonly composerCreatedAt: number;
  readonly replyCreatedAt?: number;
}

const writeCursorDatabase = (
  databasePath: string,
  { composerCreatedAt, replyCreatedAt }: CursorInstants = { composerCreatedAt: CURSOR_CREATED_AT },
): void => {
  const database = new Database(databasePath, { create: true });
  try {
    database.exec('CREATE TABLE ItemTable (key TEXT UNIQUE ON CONFLICT REPLACE, value BLOB)');
    database.exec('CREATE TABLE cursorDiskKV (key TEXT UNIQUE ON CONFLICT REPLACE, value BLOB)');
    database.prepare('INSERT INTO ItemTable VALUES (?, ?)').run('private.setting', PRIVATE_HOME_PATH);
    const insert = database.prepare('INSERT INTO cursorDiskKV VALUES (?, ?)');
    const composer = 'a1b2c3d4-0000-4000-8000-composer0001';
    insert.run(
      `composerData:${composer}`,
      JSON.stringify({
        composerId: composer,
        context: { fileSelections: [{ uri: `file://${PRIVATE_HOME_PATH}/notes.md` }] },
        createdAt: composerCreatedAt,
        modelConfig: { modelName: 'gpt-5' },
        name: PRIVATE_TITLE,
        totalLinesAdded: 9,
        totalLinesRemoved: 2,
        usageData: { 'gpt-5': { amount: 3, costInCents: 20 }, [UNCATALOGUED_MODEL]: { amount: 1, costInCents: 5 } },
      }),
    );
    insert.run(
      `bubbleId:${composer}:bubble-user-1`,
      new TextEncoder().encode(JSON.stringify({ bubbleId: 'bubble-user-1', text: PRIVATE_PROMPT, type: 1 })),
    );
    insert.run(`bubbleId:${composer}:bubble-user-2`, JSON.stringify({ text: 'ok', type: 1 }));
    insert.run(
      `bubbleId:${composer}:bubble-reply-1`,
      JSON.stringify({
        ...(replyCreatedAt === undefined ? {} : { createdAt: replyCreatedAt }),
        text: `Edited ${PRIVATE_HOME_PATH}`,
        tokenCount: { cacheReadTokens: 5, inputTokens: 25, outputTokens: 7 },
        type: 2,
      }),
    );
    insert.run(
      `bubbleId:${composer}:bubble-reply-2`,
      // A zero instant moves with the others but does not anchor the shift.
      JSON.stringify({ createdAt: 0, tokenCount: { cacheWriteTokens: 3, inputTokens: 4, outputTokens: 1 }, type: 2 }),
    );
    insert.run('composerData:other-composer', JSON.stringify({ createdAt: 0, name: 'Other private title' }));
    insert.run('bubbleId:other-composer:x', JSON.stringify({ text: 'other private text', type: 1 }));
    insert.run(`privateKey:${composer}`, JSON.stringify({ secret: PRIVATE_PROMPT }));
  } finally {
    database.close();
  }
};

describe('Cursor database shapes', () => {
  test(
    'one composer keeps its usage, turns and lines after scrubbing, under its kept key prefixes',
    async () => {
      const home = await makeRoot();
      const databasePath = path.join(home, CURSOR_DATABASE_RELATIVE_PATH);
      await mkdir(path.dirname(databasePath), { recursive: true });
      writeCursorDatabase(databasePath);

      const script = scrubHarnessDatabase('cursor', databasePath, 'a1b2c3d4-0000-4000-8000-composer0001');
      const original = await runAtHome(home, HARNESS_ADAPTERS.cursor.collectResult);
      const scrubbedHome = await homeWithScript(CURSOR_DATABASE_RELATIVE_PATH, script);
      const scrubbed = await runAtHome(scrubbedHome, HARNESS_ADAPTERS.cursor.collectResult);
      const scrubbedDatabase = new Database(path.join(scrubbedHome, CURSOR_DATABASE_RELATIVE_PATH), { readonly: true });
      const storageClasses = scrubbedDatabase
        .query<{ key: string; storage: string }, []>('SELECT key, typeof(value) AS storage FROM cursorDiskKV')
        .all();
      scrubbedDatabase.close();

      // The prompt bubble stored as a blob stays a blob, which the collector does not decode.
      expect(storageClasses.filter((row) => row.storage === 'blob').map((row) => row.key)).toEqual(['bubbleId:s1:s4']);
      const originalRow = rowOf(original.rows, 'a1b2c3d4-0000-4000-8000-composer0001');
      expect(originalRow).toMatchObject({ calls: 2, linesAdded: 9, tokIn: 29, turns: 1 });
      expect(scrubbed.rows.map(usageFacts)).toEqual([usageFacts(originalRow)]);
      expect(scrubbed.rows[0]?.model).toBe('gpt-5');
      expect(scrubbed.rows[0]?.models).toEqual(['gpt-5', 'model-1']);
      expect(scrubbed.rows[0]?.source?.sourceSessionId).toBe('s1');
      expect(scrubbed.rows[0]?.date?.toISOString()).toBe('2026-02-01T00:00:00.000Z');
      expect(script).toContain("'composerData:s1'");
      expect(script).toContain("'bubbleId:s1:s4'");
      for (const secret of [
        PRIVATE_HOME_PATH,
        '/home/',
        PRIVATE_PROMPT,
        PRIVATE_TITLE,
        UNCATALOGUED_MODEL,
        'composer0001',
        'bubble-',
        'other-composer',
        'privateKey',
        'ItemTable',
        'fileSelections',
        '2026-02-11',
      ]) {
        expect(script).not.toContain(secret);
      }
    },
    DATABASE_TEST_TIMEOUT_MS,
  );

  test(
    'a selected composer whose own instant is zero keeps that zero, so the collector still reads it',
    async () => {
      const home = await makeRoot();
      const databasePath = path.join(home, CURSOR_DATABASE_RELATIVE_PATH);
      await mkdir(path.dirname(databasePath), { recursive: true });
      writeCursorDatabase(databasePath, { composerCreatedAt: 0, replyCreatedAt: CURSOR_CREATED_AT });

      const script = scrubHarnessDatabase('cursor', databasePath, 'a1b2c3d4-0000-4000-8000-composer0001');
      const original = await runAtHome(home, HARNESS_ADAPTERS.cursor.collectResult);
      const scrubbed = await runAtHome(
        await homeWithScript(CURSOR_DATABASE_RELATIVE_PATH, script),
        HARNESS_ADAPTERS.cursor.collectResult,
      );

      const originalRow = rowOf(original.rows, 'a1b2c3d4-0000-4000-8000-composer0001');
      expect(originalRow.tokIn).toBeGreaterThan(0);
      expect(scrubbed.rows.map(usageFacts)).toEqual([usageFacts(originalRow)]);
      expect(script).not.toContain('2026-02-11');
    },
    DATABASE_TEST_TIMEOUT_MS,
  );

  test(
    'refuses a composer that holds no plausible instant to anchor the time shift',
    async () => {
      const root = await makeRoot();
      const databasePath = path.join(root, 'state.vscdb');
      writeCursorDatabase(databasePath, { composerCreatedAt: 0 });

      expect(() => scrubHarnessDatabase('cursor', databasePath, 'a1b2c3d4-0000-4000-8000-composer0001')).toThrow(
        'The selection holds no instant after 2000 to anchor the time shift.',
      );
    },
    DATABASE_TEST_TIMEOUT_MS,
  );

  test(
    'refuses a composer the database does not hold',
    async () => {
      const root = await makeRoot();
      const databasePath = path.join(root, 'state.vscdb');
      writeCursorDatabase(databasePath);

      expect(() => scrubHarnessDatabase('cursor', databasePath, 'missing-composer')).toThrow(
        'The selected composer is not in cursorDiskKV.',
      );
    },
    DATABASE_TEST_TIMEOUT_MS,
  );
});

const CSV_HEADER =
  'Date,User,Kind,Model,Max Mode,Input (w/ Cache Write),Input (w/o Cache Write),Cache Read,Output Tokens,Cost,Project';
const CSV_ROWS = [
  // A blank user stays blank, so it never takes the placeholder the operator's rows are read with.
  '2026-03-09T09:00:00.000Z,,Included,gpt-5,No,0,500,0,500,0.50,',
  `2026-03-09T10:00:00.000Z,${OPERATOR_ADDRESS},Included,gpt-5,No,"1,200",300,"4,000",250,$0.12,${PRIVATE_HOME_PATH}`,
  `2026-03-09T10:02:30.000Z,${OPERATOR_ADDRESS},On-Demand,${UNCATALOGUED_MODEL},Yes,0,80,100,40,0.03,${PRIVATE_HOME_PATH}`,
  `2026-03-09T14:00:00.000Z,${OPERATOR_ADDRESS},"Errored, No Charge",gpt-5,No,0,10,0,5,0,${PRIVATE_HOME_PATH}`,
  `2026-03-09T14:01:00.000Z,${OTHER_ADDRESS},Included,gpt-5,No,0,999,0,999,1.00,/Users/someone/else`,
  // An instant before any history moves too, without anchoring the shift.
  `1970-01-01T00:00:00.000Z,${OTHER_ADDRESS},Included,gpt-5,No,0,1,0,1,0,`,
];
const ORIGINAL_DATES = CSV_ROWS.map((row) => row.slice(0, 'yyyy-mm-ddThh:mm:ss'.length));

const csvRowsOf = async (root: string, name: string, text: string, user: string) => {
  const file = path.join(root, name);
  await writeFile(file, text);
  const [adapter] = selectedHarnessAdapters({
    cursorCsv: { usageExportPaths: [file], user },
    harness: 'cursor',
    includeCursor: true,
  });
  if (!adapter) {
    throw new Error('expected the Cursor adapter');
  }
  return (await runAtHome(await makeRoot(), adapter.collectResult)).rows;
};

const csvTotals = (rows: readonly CollectorRow[]) => ({
  calls: rows.reduce((total, row) => total + row.calls, 0),
  rows: rows.length,
  tokCr: rows.reduce((total, row) => total + row.tokCr, 0),
  tokCw: rows.reduce((total, row) => total + row.tokCw, 0),
  tokIn: rows.reduce((total, row) => total + row.tokIn, 0),
  tokOut: rows.reduce((total, row) => total + row.tokOut, 0),
});

describe('Cursor usage CSV shapes', () => {
  test('an export keeps its token totals for the placeholder user, with no address, path, unknown model or date left', async () => {
    const root = await makeRoot();
    const text = `${[CSV_HEADER, ...CSV_ROWS].join('\n')}\n`;

    const scrubbed = scrubCursorUsageCsv(text);
    const original = csvTotals(await csvRowsOf(root, 'original.csv', text, OPERATOR_ADDRESS));
    const shaped = csvTotals(await csvRowsOf(root, 'scrubbed.csv', scrubbed, 'user-1'));

    expect(original.tokIn + original.tokOut).toBeGreaterThan(0);
    expect(original.calls).toBe(3);
    expect(shaped).toEqual(original);
    for (const secret of [
      OPERATOR_ADDRESS,
      OTHER_ADDRESS,
      '@',
      PRIVATE_HOME_PATH,
      '/Users/',
      UNCATALOGUED_MODEL,
      'Errored',
      'Max Mode',
      'Project',
      ...ORIGINAL_DATES,
    ]) {
      expect(scrubbed).not.toContain(secret);
    }
    const [header, , first] = scrubbed.split('\n');
    expect(header).toBe(
      'Date,User,Kind,Model,k1,Input (w/ Cache Write),Input (w/o Cache Write),Cache Read,Output Tokens,Cost,k2',
    );
    expect(first).toBe('2026-03-01T01:00:00.000Z,user-1,Included,gpt-5,s1,"1,200",300,"4,000",250,$0.12,s2');
  });

  test('a cell that is not a number in a counted column prints as a placeholder', () => {
    const scrubbed = scrubCursorUsageCsv(
      `${CSV_HEADER}\n2026-03-09T10:00:00.000Z,${OPERATOR_ADDRESS},Included,gpt-5,No,12abc,,1.5,7,free,x\n`,
    );

    expect(scrubbed.split('\n')[1]).toBe('2026-03-01T00:00:00.000Z,user-1,Included,gpt-5,s1,s2,,s3,7,s4,s5');
  });

  test('refuses an export that holds no date after 2000 to anchor the time shift', () => {
    expect(() =>
      scrubCursorUsageCsv(`${CSV_HEADER}\n1970-01-01T00:00:00.000Z,${OPERATOR_ADDRESS},Included,gpt-5,No,0,1,0,1,0,\n`),
    ).toThrow('The export holds no date after 2000 to anchor the time shift.');
  });

  test('refuses an export that lacks a column the reader requires', () => {
    expect(() => scrubCursorUsageCsv('Date,User,Model\n2026-03-09T10:00:00.000Z,a,b\n')).toThrow(
      'The export lacks the columns Kind, Input (w/ Cache Write), Input (w/o Cache Write), Cache Read, Output Tokens, Cost.',
    );
  });
});

describe('the command line', () => {
  test(
    'prints the scrubbed script of the selected session, the scrubbed CSV, and refuses bad arguments',
    async () => {
      const root = await makeRoot();
      const databasePath = path.join(root, 'opencode.db');
      writeLegacyOpenCodeDatabase(databasePath);
      const csvPath = path.join(root, 'usage.csv');
      const csvText = `${[CSV_HEADER, ...CSV_ROWS].join('\n')}\n`;
      await writeFile(csvPath, csvText);
      const run = (...args: string[]) => Bun.spawnSync(['bun', toolPath, ...args], { stderr: 'pipe', stdout: 'pipe' });

      const database = run('--harness', 'opencode', '--session', 'ses_private', databasePath);
      expect(database.exitCode).toBe(0);
      expect(database.stdout.toString()).toBe(scrubHarnessDatabase('opencode', databasePath, 'ses_private'));

      const csv = run('--harness', 'cursor', '--csv', csvPath);
      expect(csv.exitCode).toBe(0);
      expect(csv.stdout.toString()).toBe(scrubCursorUsageCsv(csvText));

      for (const args of [
        ['--harness', 'opencode', '--composer', 'x', databasePath],
        ['--harness', 'claude', '--session', 'x', databasePath],
        ['--harness', 'opencode', databasePath],
      ]) {
        const refused = run(...args);
        expect(refused.exitCode).not.toBe(0);
        expect(refused.stderr.toString()).toContain('Usage: bun tools/harness-database-shapes.ts');
        expect(refused.stdout.toString()).toBe('');
      }
      const missing = run('--harness', 'opencode', '--session', 'ses_missing', databasePath);
      expect(missing.exitCode).not.toBe(0);
      expect(missing.stderr.toString()).not.toContain('ses_missing');
      expect(missing.stdout.toString()).toBe('');
    },
    DATABASE_TEST_TIMEOUT_MS,
  );
});
