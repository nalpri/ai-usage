/**
 * The answers of the TypeScript application about one revision, for the scripts that write one file for each operation.
 *
 * The stores are those of `sessions.js`, whose rows are in `sessions.json`. Some are changed before they are asked. An
 * answer is written as the Rust server sends it: without the envelope of oRPC.
 */
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { inOrpc, telling, withoutOrpc } from './orpc.js';
import { CLOCK, DAMAGES, damaged, makeSessions, publish } from './sessions.js';
import { throwUnlessInNewYork } from './zone.js';

throwUnlessInNewYork();
const root = path.resolve(import.meta.dir, '../../../..');
const load = (file) => import(path.join(root, file));
const ORIGIN = 'http://127.0.0.1:3000';
const MINUTE = 60_000;
/** An answer this large is told by its digest. */
const MAXIMUM_WRITTEN_BYTES = 9000;
/** The Session that is changed. */
const ROW = 3;

/** Begins a statement of SQLite that names a table with the numbers from 1. */
export const numbers = (last) =>
  `WITH RECURSIVE numbers(number) AS (SELECT 1 UNION ALL SELECT number + 1 FROM numbers WHERE number < ${last})`;
export const row = (change) => `UPDATE served_report_rows SET row_json = ${change} WHERE ordinal = ${ROW}`;
export const member = (name, value) => row(`json_set(row_json, '$.${name}', ${value})`);
export const everyTime = (time) =>
  `UPDATE served_report_rows SET active_time = ${time}, row_json = json_set(row_json, '$.activeTime', ${time}) WHERE active_time IS NOT NULL`;
export const DAMAGES_OF_ROW = Object.fromEntries(
  Object.entries(DAMAGES).map(([name, statement]) => [name, statement.replaceAll(':row', String(ROW))]),
);

const lines = (items) => `[\n${items.map((item) => JSON.stringify(item)).join(',\n')}\n]`;

const [{ handleWebRpcRequest }, { canonicalJson }] = await Promise.all([
  load('apps/web/src/lib/server/rpc/handler.server.ts'),
  load('packages/report-core/src/delegation-request.ts'),
]);
// The clock of the questions. Publication takes its instants as arguments.
const RealDate = Date;
globalThis.Date = new Proxy(RealDate, {
  construct: (target, inputs, newTarget) =>
    Reflect.construct(target, inputs.length === 0 ? [CLOCK] : inputs, newTarget),
  get: (target, property, receiver) => (property === 'now' ? () => CLOCK : Reflect.get(target, property, receiver)),
});
// The causes of the refusals go to the output of a server.
console.error = () => undefined;

const answered = telling(async (operation, dbPath, asked) => {
  process.env.AI_USAGE_DATABASE_PATH = dbPath;
  const body = JSON.stringify(asked);
  const response = await handleWebRpcRequest(inOrpc(ORIGIN, operation, body));
  const answer = await withoutOrpc(response);
  const canonical = canonicalJson(answer);
  return {
    question: body,
    status: response.status,
    ...(Buffer.byteLength(canonical) > MAXIMUM_WRITTEN_BYTES
      ? { digest: createHash('sha256').update(canonical).digest('hex') }
      : { answer }),
  };
});

/**
 * Writes `file`, one item per line. `changes` are statements of SQLite, each for a store of its own, which `ofChanged`
 * is asked about, and `ofSome` has more for some of these by their names. The others are the questions about the store as it was published, and about one without a Session.
 */
export const answersOf = async ({ changes, file, ofChanged, ofEmpty, ofSome = {}, ofVaried, operation }) => {
  const directory = await mkdtemp(path.join(tmpdir(), 'ai-usage-web-golden-'));
  process.env.HOME = directory;
  try {
    const [varied, empty] = ['varied', 'empty'].map((name) => path.join(directory, name, 'usage-store.sqlite'));
    const current = { expiresAt: CLOCK + 4 * MINUTE, publishedAt: CLOCK - MINUTE, revision: 'revision-current' };
    await publish({ dbPath: varied, sessions: makeSessions({ count: 60 }), ...current });
    await publish({ dbPath: empty, sessions: [], ...current });
    const exchanges = [];
    const ask = async (store, change, dbPath, questions) => {
      for (const asked of questions) {
        exchanges.push({ store, change, ...(await answered(operation, dbPath, asked)) });
      }
    };
    await ask('varied', null, varied, ofVaried);
    await ask('empty', null, empty, ofEmpty);
    for (const [index, [change, statement]] of Object.entries(changes).entries()) {
      const to = path.join(directory, `change-${index}`, 'usage-store.sqlite');
      // The application keeps the lists that it read last, by the name and the digest of their revision.
      const digest = createHash('sha256').update(change).digest('hex');
      const ofItsOwn = `UPDATE served_report_revisions SET capture_fingerprint = '${digest}'`;
      await damaged({ from: varied, row: ROW, statement: `${ofItsOwn}; ${statement}`, to });
      await ask('varied', change, to, [...ofChanged, ...(ofSome[change] ?? [])]);
    }
    const written = lines(Object.entries(changes).map(([name, statement]) => ({ name, statement })));
    await Bun.write(
      path.join(import.meta.dir, file),
      `{\n"changes": ${written},\n"exchanges": ${lines(exchanges)}\n}\n`,
    );
    const failed = exchanges.filter(({ answer }) => answer?.ok === false).length;
    const refused = exchanges.filter(({ status }) => status !== 200).length;
    console.log(`${file}: ${exchanges.length} exchanges, ${failed} without data, ${refused} refused`);
  } finally {
    await rm(directory, { force: true, recursive: true });
  }
};
