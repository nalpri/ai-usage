/**
 * Writes `machine-fleet.json`, one item per line, from the TypeScript application:
 * `bun crates/ai-usage-web/tests/golden/machine-fleet.js`.
 *
 * Its store takes synthetic Sessions of several machines, and its handler of `/rpc` answers which machines there are. An
 * answer is written as the Rust server sends it: without the envelope of oRPC. Of the Sessions, `machine-fleet.json` has
 * what the answer comes from: their content is replaced by `{}`. Each store is in a directory made for the run and
 * removed after it.
 */
import { Database } from 'bun:sqlite';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { inOrpc, telling, withoutOrpc } from './orpc.js';
import { damaged, makeSessions } from './sessions.js';

const root = path.resolve(import.meta.dir, '../../../..');
const load = (file) => import(path.join(root, file));
const [
  { handleWebRpcRequest },
  { createUsageMergeBundle },
  { importLocalRows, importPeerMergeBundle, updateUsageMachineLabel },
  { runPromise },
] = await Promise.all([
  load('apps/web/src/lib/server/rpc/handler.server.ts'),
  load('packages/report-core/src/merge-bundle.ts'),
  load('packages/usage-store/src/testing.ts'),
  load('node_modules/effect/dist/Effect.js'),
]);

const ORIGIN = 'http://127.0.0.1:3000';
const HERE = { id: 'machine-here', label: 'Machine here' };
const TABLES = ['usage_rows', 'usage_machine_fleet_order', 'usage_local_machine'];
const at = (minute) => new Date(Date.UTC(2026, 6, 15, 10, minute));

const [session] = makeSessions({ count: 1 });
/** A Session that was active on this day of July. */
const sessionOf = (id, day) => {
  const date = new Date(Date.UTC(2026, 6, day, 9, 30));
  return {
    ...session,
    date,
    endDate: new Date(date.getTime() + 60_000),
    source: { ...session.source, sourceSessionId: id },
  };
};

/** What each store takes: `here` reads its own Sessions, `from` reads a file of another machine. */
const takingFor = (dbPath) => ({
  here: (minute, rows, machine = HERE) =>
    runPromise(importLocalRows({ dbPath, importedAt: at(minute), machine, rows })),
  from: (minute, machine, rows) =>
    runPromise(
      importPeerMergeBundle({
        bundle: createUsageMergeBundle({ generatedAt: at(minute), machine, rows }),
        dbPath,
        importedAt: at(minute),
        localMachineId: HERE.id,
      }),
    ),
  named: (minute, label) =>
    runPromise(updateUsageMachineLabel({ dbPath, machine: { ...HERE, label }, updatedAt: at(minute) })),
});

const NAMES = ['Zebra', 'apple', 'éclair', 'Apple', 'apple', '', 'Machine 10', 'machine 9', '工作站', 'Ångström'];

const STORES = {
  'no Session': async ({ named }) => {
    await named(0, HERE.label);
  },
  'one machine': async ({ here, named }) => {
    await here(0, [sessionOf('a', 3), sessionOf('b', 9)]);
    await named(1, 'Study desk');
  },
  'several machines': async ({ from, here, named }) => {
    await here(0, [sessionOf('a', 3)]);
    // The same day for all of them, so that the names decide.
    for (const [index, label] of NAMES.entries()) {
      await from(index, { id: `machine-${index}`, label }, [sessionOf(`peer-${index}`, 5)]);
    }
    await from(20, { id: 'machine-latest', label: 'The latest' }, [sessionOf('late', 14), sessionOf('early', 1)]);
    await from(30, { id: 'machine-0', label: 'Zebra, renamed' }, [sessionOf('peer-0-more', 2)]);
    await named(40, HERE.label);
  },
  'a machine more than an answer holds': async ({ from, here, named }) => {
    await here(0, [sessionOf('a', 3)]);
    for (let index = 1; index <= 100; index += 1) {
      await from(index, { id: `machine-${index}`, label: `Peer ${index}` }, [
        sessionOf(`peer-${index}`, 1 + (index % 9)),
      ]);
    }
    await named(200, HERE.label);
  },
};

/** The store forgets the machine of a Session that is changed, until a writer names it again. */
const withMachine = (statement, label = 'apple', id = 'machine-1') =>
  `${statement}; UPDATE usage_rows SET machine_label = '${label}', fleet_metadata_valid = 1
    WHERE origin_machine_id = ${id.startsWith('replace(') ? id : `'${id}'`}`;
const repeated = (length) => `replace(hex(zeroblob(${length})), '00', 'é')`;
const ofOne = (change) => `UPDATE usage_rows SET ${change} WHERE origin_machine_id = 'machine-1'`;
const ofOrder = (change) => `UPDATE usage_machine_fleet_order SET ${change} WHERE origin_machine_id = 'machine-1'`;
const ofHere = (change) => `UPDATE usage_local_machine SET ${change}`;
/** Statements of SQLite, each for a copy of its own of the store with several machines. */
const CHANGES = {
  'no machine was named yet': 'DELETE FROM usage_local_machine',
  'this machine has no name': ofHere("machine_label = ''"),
  'a time of this machine that is no instant': ofHere("updated_at = '2026-07-15'"),
  'a name of 512 characters': ofHere(`machine_label = ${repeated(512)}`),
  'a name of 513 characters': ofHere(`machine_label = ${repeated(513)}`),
  'a machine whose Sessions are gone': withMachine(ofOne("status = 'deleted'")),
  'a machine whose latest Session was replaced': withMachine(
    "UPDATE usage_rows SET status = 'superseded' WHERE source_session_id = 'late'",
    'The latest',
    'machine-latest',
  ),
  'a changed Session that no writer named again': ofOne("status = 'active'"),
  'no Session with a readable machine': "UPDATE usage_rows SET status = 'active'",
  'a Session that was never active': withMachine(ofOne('active_date = NULL')),
  'a machine whose Sessions were read here and in a file': withMachine(
    ofOne("origin_machine_id = 'machine-here'"),
    'Machine here',
    'machine-here',
  ),
  'a name that has no place in the order': ofOne("machine_label = 'Another'"),
  'no order': 'DELETE FROM usage_machine_fleet_order',
  'a time that is no instant': withMachine(ofOne("last_seen_at = 'yesterday'")),
  'a time without milliseconds': withMachine(ofOne("active_date = '2026-07-05T09:30:00Z'")),
  'an identity of 512 characters': `${ofOrder(`origin_machine_id = ${repeated(512)}`)}; ${withMachine(ofOne(`origin_machine_id = ${repeated(512)}`), 'apple', repeated(512))}`,
  'an identity of 513 characters': `${ofOrder(`origin_machine_id = ${repeated(513)}`)}; ${withMachine(ofOne(`origin_machine_id = ${repeated(513)}`), 'apple', repeated(513))}`,
  'an identity that is empty': `${ofOrder("origin_machine_id = ''")}; ${withMachine(ofOne("origin_machine_id = ''"), 'apple', '')}`,
  'a name that is bytes': `${ofOne("machine_label = X'41'")}; ${ofOrder("machine_label = X'41'")}`,
  'a name cut inside a character': `${ofOne("machine_label = CAST(X'436166E9' AS TEXT)")}; ${ofOrder("machine_label = CAST(X'436166E9' AS TEXT)")}`,
  'a store of an older version': 'PRAGMA user_version = 4',
  'a store of a newer version': 'PRAGMA user_version = 6',
};

const lines = (items) => `[\n${items.map((item) => JSON.stringify(item)).join(',\n')}\n]`;

// The causes of the refusals go to the output of a server.
console.error = () => undefined;
const directory = await mkdtemp(path.join(tmpdir(), 'ai-usage-web-golden-'));
process.env.HOME = directory;
try {
  const answered = telling(async (dbPath) => {
    process.env.AI_USAGE_DATABASE_PATH = dbPath;
    const response = await handleWebRpcRequest(inOrpc(ORIGIN, '/sync/fleet', '{}'));
    return { status: response.status, answer: await withoutOrpc(response) };
  });
  const rows = [];
  const exchanges = [];
  for (const [index, [store, take]] of Object.entries(STORES).entries()) {
    const dbPath = path.join(directory, `store-${index}`, 'usage-store.sqlite');
    await take(takingFor(dbPath));
    const database = new Database(dbPath);
    for (const table of TABLES) {
      const statement = database.query(`SELECT * FROM ${table} ORDER BY 1, 2, 3`);
      const content = statement.columnNames.indexOf('row_json');
      const stored = statement.values().map((row) => row.map((value, column) => (column === content ? '{}' : value)));
      rows.push(...stored.map((row) => ({ store, table, columns: statement.columnNames, row })));
    }
    database.close(true);
    exchanges.push({ store, change: null, ...(await answered(dbPath)) });
  }
  const [store] = Object.keys(STORES).slice(2);
  for (const [index, statement] of Object.values(CHANGES).entries()) {
    const to = path.join(directory, `change-${index}`, 'usage-store.sqlite');
    await damaged({ from: path.join(directory, 'store-2', 'usage-store.sqlite'), row: 0, statement, to });
    exchanges.push({ store, change: Object.keys(CHANGES)[index], ...(await answered(to)) });
  }
  exchanges.push({ store: null, change: null, ...(await answered(path.join(directory, 'nothing', 'store.sqlite'))) });
  const changes = lines(Object.entries(CHANGES).map(([name, statement]) => ({ name, statement })));
  await Bun.write(
    path.join(import.meta.dir, 'machine-fleet.json'),
    `{\n"rows": ${lines(rows)},\n"changes": ${changes},\n"exchanges": ${lines(exchanges)}\n}\n`,
  );
  const refused = exchanges.filter(({ status }) => status !== 200).length;
  console.log(`${exchanges.length} exchanges, ${refused} refused`);
} finally {
  await rm(directory, { force: true, recursive: true });
}
