/**
 * Writes `merge-file.json`, one item per line, from the TypeScript application:
 * `bun crates/ai-usage-web/tests/golden/merge-file.js`.
 *
 * Its stores take synthetic Sessions, some of which are then written as other versions of the application or a damage would
 * have left them. Its handler of `/api/manual-merge/download` gives the file for another machine. Each store is in a
 * directory made for the run and removed after it.
 */
import { Database } from 'bun:sqlite';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { CLOCK, damaged, makeSessions } from './sessions.js';

const root = path.resolve(import.meta.dir, '../../../..');
const load = (file) => import(path.join(root, file));
const [
  { handleManualMergeDownloadEndpoint },
  { createUsageMergeBundle, usageContentHash },
  { importLocalRows, importPeerMergeBundle, updateUsageMachineLabel },
  { enrichmentContentHash },
  { runPromise },
] = await Promise.all([
  load('apps/web/src/lib/features/sync/server/manual-merge-endpoints.server.ts'),
  load('packages/report-core/src/merge-bundle.ts'),
  load('packages/usage-store/src/testing.ts'),
  load('packages/usage-store/src/rtk-savings.ts'),
  load('node_modules/effect/dist/Effect.js'),
]);

const ORIGIN = 'http://127.0.0.1:3000';
const HERE = { id: 'machine-here', label: 'Machine here' };
const TABLES = ['usage_rows', 'usage_row_enrichments', 'usage_local_machine'];
const at = (minute) => new Date(CLOCK - 3_600_000 + minute * 60_000);

/** Where a harness keeps a Session. Each one says it in a member of its own, or not at all. */
const PLACES = [
  { sourcePath: '/fixture/sessions/a Session.jsonl' },
  { artifactPath: '/fixture/artifacts/"é"' },
  {},
  { sourcePath: null, artifactPath: null },
  { artifactPath: '/fixture/artifacts/b', sourcePath: '/fixture/sessions/b.jsonl' },
];
const SESSIONS = makeSessions({ count: 40 }).map((session, index) => ({
  ...session,
  source: {
    ...session.source,
    ...PLACES[index % PLACES.length],
    sourceSessionId: `session-${index}`,
    ...(index % 9 === 5 ? { delegatedSessions: [{ harness: 'codex', sourceSessionId: `delegated-${index}` }] } : {}),
  },
}));
const SAVINGS = { rtkCommandCount: 3, rtkInputTokens: 900, rtkOutputTokens: 100, rtkSavedTokens: 800 };

/** Writes the stored row of a Session as `change` gives it, with the digest of what is in it then. */
const rewritten = (database, index, change) => {
  const id = `session-${index}`;
  const [[text]] = database.query('SELECT row_json FROM usage_rows WHERE source_session_id = ?').values(id);
  const { contentHash: _, ...content } = change(JSON.parse(text));
  const json = JSON.stringify({ ...content, contentHash: usageContentHash(content) });
  const status = ['superseded', 'deleted'].find((known) => known === content.status) ?? 'active';
  database.run('UPDATE usage_rows SET row_json = ?, status = ? WHERE source_session_id = ?', [json, status, id]);
};
const resaved = (database, index, { payload, hash = enrichmentContentHash(payload), version = 1 }) => {
  const id = `session-${index}`;
  const [[rowKey]] = database.query('SELECT row_key FROM usage_rows WHERE source_session_id = ?').values(id);
  database.run('INSERT OR REPLACE INTO usage_row_enrichments VALUES (?, ?, ?, ?, ?, ?, ?, ?)', [
    ...[rowKey, 'rtk.savings', version, hash, JSON.stringify(payload)],
    ...Array.from({ length: 3 }, () => at(0).toISOString()),
  ]);
};

/** What versions of before, a cut text or a damage leave in the row of one Session, which is the place in this list. */
const ROWS = [
  (row) => ({ ...row, status: 'superseded' }),
  (row) => ({ ...row, status: 'deleted' }),
  (row) => ({
    ...row,
    partial: true,
    sessionLabel: `${row.name} ~${row.subagent ? ' ↳' : ''}${row.ambiguous ? ' ?' : ''}`,
  }),
  (row) => ({ ...row, projectGroupId: 'group:mine', projectSourceId: 'source:mine', rawProject: 'as it was read' }),
  (row) => ({ ...row, ...SAVINGS }),
  (row) => ({ ...row, source: { ...row.source, machineLabel: 'A name of before' } }),
  (row) => ({ ...row, status: 'none of the three' }),
  (row) => Object.fromEntries(Object.entries(row).reverse()),
  (row) => ({ ...row, source: Object.fromEntries(Object.entries(row.source).reverse()) }),
  (row) => ({ ...row, launched: 'by nobody' }),
];

const STORES = {
  'no Session': async ({ named }) => {
    await named(HERE.label);
  },
  'one Session': async ({ here, named }) => {
    await here([SESSIONS[0]]);
    await named(HERE.label);
  },
  'Sessions of every kind': async ({ changed, from, here, named }) => {
    const saving = SESSIONS.map((session, index) => (index % 7 === 3 ? { ...session, ...SAVINGS } : session));
    const untitled = { ...SESSIONS[1], source: { harnessKey: 'cursor', sourceSessionId: null } };
    const cut = { ...SESSIONS[2], name: 'Ship it \ud83d', source: { ...SESSIONS[2].source, sourceSessionId: 'cut' } };
    const marked = { ...cut, name: '\ufdd0 \ud83d', source: { ...cut.source, sourceSessionId: 'marked' } };
    const never = { ...SESSIONS[3], date: null, endDate: null, source: { ...cut.source, sourceSessionId: 'never' } };
    await here([...saving, untitled, cut, marked, never]);
    await from({ id: 'machine-0', label: 'Another' }, [{ ...cut, name: 'of another machine' }]);
    // The last character tells half of another one apart while a row is read, so a name that has it is told apart too.
    await named('Study desk ✎ "2" \ufdd0');
    changed((database) => {
      for (const [index, change] of ROWS.entries()) {
        rewritten(database, index, change);
      }
      const { rtkSavedTokens, ...rest } = SAVINGS;
      // Beside the row and in it, which is the older one.
      resaved(database, 4, { payload: { ...SAVINGS, rtkSavedTokens: 5 } });
      resaved(database, 20, { payload: { rtkSavedTokens, ...rest } });
      resaved(database, 21, { payload: SAVINGS, version: 2 });
      resaved(database, 22, { hash: 'of something else', payload: SAVINGS });
      resaved(database, 23, { payload: { ...SAVINGS, rtkSavedTokens: 0 } });
      resaved(database, 25, { payload: { ...SAVINGS, more: 1 } });
      resaved(database, 26, { payload: [1, 2, 3, 4] });
      resaved(database, 27, { payload: { ...SAVINGS, rtkCommandCount: 0.5 } });
      const statement = (assignment, index) =>
        database.run(`UPDATE usage_rows SET ${assignment} WHERE source_session_id = 'session-${index}'`);
      statement('row_json = replace(row_json, \'"tools":\', \'"tools":1\')', 28);
      statement('row_json = substr(row_json, 1, 90)', 29);
      statement('row_json = CAST(row_json AS BLOB)', 30);
      statement('row_json = replace(row_json, \'"turns":\', \'"turns": \n\')', 31);
      statement("origin_machine_id = 'machine-0'", 32);
      statement("source_authority = 'portable-opaque'", 33);
      statement("status = 'deleted'", 34);
      statement("active_date = '2030-01-01T00:00:00.000Z'", 35);
      statement('active_date = NULL', 36);
      // The day of another Session, so that the key decides.
      statement("active_date = (SELECT active_date FROM usage_rows WHERE source_session_id = 'session-0')", 37);
      database.run(
        "UPDATE usage_rows SET origin_machine_id = 'machine-here', source_authority = 'local-observed' WHERE machine_label = 'Another'",
      );
    });
  },
};

const ofHere = (change) => `UPDATE usage_local_machine SET ${change}`;
const calledHere = (name) => ofHere(`machine_label = ${name}`);
const NAMES = [
  '',
  'Ünï Côde',
  '工作站',
  'İstanbul',
  '\u212Aelvin',
  '--- a',
  'A  B__C.d',
  'quote" \\ and \n line',
  '🚀',
  '7',
];
/** Statements of SQLite, each for a copy of its own of the store with one Session. */
const CHANGES = {
  ...Object.fromEntries(
    NAMES.map((name) => [
      `the name ${JSON.stringify(name)}`,
      calledHere(`CAST(X'${Buffer.from(name).toString('hex')}' AS TEXT)`),
    ]),
  ),
  'a name of 216 letters': calledHere("replace(hex(zeroblob(108)), '0', 'A')"),
  'a name of 217 letters': calledHere("replace(hex(zeroblob(108)), '0', 'A') || 'A'"),
  'no machine was named yet': 'DELETE FROM usage_local_machine',
  'another machine': ofHere("machine_id = 'another'"),
  'a time of this machine that is no instant': ofHere("updated_at = '2026-07-15'"),
  'a store of an older version': 'PRAGMA user_version = 4',
  'a store of a newer version': 'PRAGMA user_version = 6',
};

const lines = (items) => `[\n${items.map((item) => JSON.stringify(item)).join(',\n')}\n]`;

// The causes of the refusals go to the output of a server.
console.error = () => undefined;
const directory = await mkdtemp(path.join(tmpdir(), 'ai-usage-web-golden-'));
process.env.HOME = directory;
globalThis.Date = new Proxy(Date, {
  construct: (target, inputs, newTarget) =>
    Reflect.construct(target, inputs.length === 0 ? [CLOCK] : inputs, newTarget),
  get: (target, property, receiver) => (property === 'now' ? () => CLOCK : Reflect.get(target, property, receiver)),
});
try {
  const answered = async (dbPath) => {
    process.env.AI_USAGE_DATABASE_PATH = dbPath;
    const request = new Request(`${ORIGIN}/api/manual-merge/download`, {
      headers: { 'content-type': 'application/json', host: '127.0.0.1:3000', 'sec-fetch-site': 'same-origin' },
      method: 'POST',
    });
    const response = await handleManualMergeDownloadEndpoint(request, 'live');
    return { status: response.status, headers: Object.fromEntries(response.headers), text: await response.text() };
  };
  const rows = [];
  const exchanges = [];
  for (const [index, [store, take]] of Object.entries(STORES).entries()) {
    const dbPath = path.join(directory, `store-${index}`, 'usage-store.sqlite');
    await take({
      changed: (change) => {
        const database = new Database(dbPath);
        change(database);
        database.close(true);
      },
      from: (machine, taken) =>
        runPromise(
          importPeerMergeBundle({
            bundle: createUsageMergeBundle({ generatedAt: at(1), machine, rows: taken }),
            dbPath,
            importedAt: at(1),
            localMachineId: HERE.id,
          }),
        ),
      here: (read) => runPromise(importLocalRows({ dbPath, importedAt: at(0), machine: HERE, rows: read })),
      named: (label) => runPromise(updateUsageMachineLabel({ dbPath, machine: { ...HERE, label }, updatedAt: at(2) })),
    });
    const database = new Database(dbPath);
    for (const table of TABLES) {
      const statement = database.query(`SELECT * FROM ${table} ORDER BY 1, 2, 3`);
      const { columnNames: columns } = statement;
      const cells = statement
        .values()
        .map((row) => row.map((cell) => (cell instanceof Uint8Array ? { text: Buffer.from(cell).toString() } : cell)));
      rows.push(...cells.map((row) => ({ store, table, columns, row })));
    }
    database.close(true);
    exchanges.push({ store, change: null, ...(await answered(dbPath)) });
  }
  const store = 'one Session';
  for (const [index, statement] of Object.values(CHANGES).entries()) {
    const to = path.join(directory, `change-${index}`, 'usage-store.sqlite');
    await damaged({ from: path.join(directory, 'store-1', 'usage-store.sqlite'), row: 0, statement, to });
    exchanges.push({ store, change: Object.keys(CHANGES)[index], ...(await answered(to)) });
  }
  exchanges.push({ store: null, change: null, ...(await answered(path.join(directory, 'nothing', 'store.sqlite'))) });
  const changes = lines(Object.entries(CHANGES).map(([name, statement]) => ({ name, statement })));
  await Bun.write(
    path.join(import.meta.dir, 'merge-file.json'),
    `{\n"rows": ${lines(rows)},\n"changes": ${changes},\n"exchanges": ${lines(exchanges)}\n}\n`,
  );
  const refused = exchanges.filter(({ status }) => status !== 200).length;
  const given = JSON.parse(exchanges[2].text).rows.length;
  console.log(`${exchanges.length} exchanges, ${refused} refused, ${given} Sessions in the largest file`);
} finally {
  await rm(directory, { force: true, recursive: true });
}
