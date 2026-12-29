/**
 * Writes `work-attention.json`, one item per line, from the TypeScript application:
 * `bun crates/ai-usage-web/tests/golden/work-attention.js`.
 *
 * It holds what the handler of `/rpc` answers about what waits for somebody in the stores of the scenario `web.work`, whose
 * rows are in `work-threads.json`. An answer is written as the Rust server sends it: without the envelope of oRPC. Each
 * store is in a directory made for the run and removed after it.
 */
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { inOrpc, telling, withoutOrpc } from './orpc.js';

// The tests of the Rust server are in this zone too.
process.env.TZ = 'UTC';

const root = path.resolve(import.meta.dir, '../../../..');
const load = (file) => import(path.join(root, file));
const [{ handleWebRpcRequest }, { canonicalJson }, { storeAfter }] = await Promise.all([
  load('apps/web/src/lib/server/rpc/handler.server.ts'),
  load('packages/report-core/src/delegation-request.ts'),
  load('tools/verification/scenarios/recorded-store.ts'),
]);

const ORIGIN = 'http://127.0.0.1:3000';
/** A longer answer is written as its digest. */
const MAXIMUM_WRITTEN_BYTES = 9000;
const MACHINE = '10000000-0000-4000-8000-000000000001';
const at = (minute) => new Date(Date.UTC(2026, 6, 15, 10, minute)).toISOString();

const ask = (...inputs) => inputs.map((input) => (typeof input === 'string' ? input : JSON.stringify(input)));
const inCheckouts = (...checkoutPaths) => ({ scope: { checkoutPaths, kind: 'checkouts' } });
const ofProject = (projectLabel) => ({ scope: { kind: 'project-label', projectLabel } });
const scoped = (...scopes) => scopes.map((scope) => ({ scope }));
const EVERYTHING = { limit: 200, sinceDays: 3650 };
const long = (units) => 'é'.repeat(units);
const times = (count, make) => Array.from({ length: count }, (_, index) => make(index));

const QUESTIONS = ask(
  {},
  EVERYTHING,
  { limit: 1 },
  { limit: 4 },
  { sinceDays: 1 },
  { limit: 2, sinceDays: 1 },
  { machineId: null },
  { machineId: MACHINE },
  { machineId: 'another' },
  { machineId: long(512) },
  inCheckouts('/work/repository'),
  inCheckouts('/work/left', '/work/lost', '/work/left'),
  { ...EVERYTHING, ...inCheckouts(...times(10, (index) => `/work/${index}`)) },
  inCheckouts('/work/repository/', '/work//repository'),
  { ...inCheckouts('/work/repository'), limit: 1, machineId: MACHINE, sinceDays: 2 },
  ofProject('repository'),
  ofProject('Repository'),
  ofProject('left'),
  ofProject(' '),
  ofProject('...'),
  ofProject(long(4096)),
);
const REFUSED = ask(
  '',
  'null',
  '[]',
  '7',
  '1e999',
  { more: 1 },
  ...[0, 201, 1.5, 0.5, -1, '1', null, [], {}].map((limit) => ({ limit })),
  ...[0, 3651, 1.5, '1', null].map((sinceDays) => ({ sinceDays })),
  '{"limit":1e999,"sinceDays":-1e999}',
  ...['', long(513), 7, [], {}].map((machineId) => ({ machineId })),
  ...scoped(null, 'checkouts', [], 7, {}, { kind: 'all' }, { kind: 7 }, { checkoutPaths: ['/work'] }),
  '{"scope":1e999}',
  ...scoped(
    { kind: 'checkouts' },
    { checkoutPaths: null, kind: 'checkouts' },
    { checkoutPaths: '/work', kind: 'checkouts' },
    { checkoutPaths: [], kind: 'checkouts' },
    { checkoutPaths: times(11, (index) => `/work/${index}`), kind: 'checkouts' },
    { checkoutPaths: ['/work', 'relative', '', 7, null, `/${long(4096)}`], kind: 'checkouts' },
    { checkoutPaths: ['/work'], kind: 'checkouts', projectLabel: 'shop' },
    { kind: 'project-label' },
    { checkoutPaths: ['/work'], kind: 'project-label', projectLabel: 'shop' },
  ),
  ...['', '.', '..', 'a/b', '/', long(4097), 7, null].map(ofProject),
  { limit: 0, machineId: '', more: 1, scope: { kind: 'checkouts', more: 1 }, sinceDays: 0 },
);

const session = (number) => `50000000-0000-4000-8000-${String(number).padStart(12, '0')}`;
const text = (units) => `replace(hex(zeroblob(${units})), '00', 'é')`;
const inSource = (place, value, number) =>
  `UPDATE served_report_rows SET source_row_json = json_set(source_row_json, '$.${place}', ${value})
   WHERE json_extract(source_row_json, '$.source.sourceSessionId') = '${session(number)}';`;
/** Statements of SQLite, each for a copy of its own of the store, and what is asked then. */
const DAMAGES = [
  'PRAGMA user_version = 4;',
  'PRAGMA user_version = 6;',
  'DROP TABLE served_report_rows;',
  'DROP TABLE claude_desktop_turn_declarations; DROP TABLE claude_desktop_sessions;',
  'DROP TABLE claude_desktop_turn_declarations;',
  'DROP TABLE codex_work_observations;',
  'DROP TABLE checkout_status_observations;',
  'DROP TABLE work_fact_run_state;',
  'DELETE FROM served_report_current;',
  "UPDATE codex_work_observations SET observation_json = 'no JSON';",
  "UPDATE claude_desktop_sessions SET open_suggestions_json = '{';",
  "UPDATE claude_desktop_sessions SET title = ' ';",
  `UPDATE claude_desktop_sessions SET title = ${text(5000)}, last_turn_report = ${text(5000)};`,
  inSource('name', text(5000), 2010),
  inSource('name', "' '", 2010),
  inSource('source.sourceSessionId', text(600), 2010),
  inSource('source.sourcePath', `'/' || ${text(5000)}`, 2010),
  `UPDATE served_report_rows SET project_label = ${text(4096)};`,
  `UPDATE served_report_rows SET project_label = ${text(4097)};`,
  `UPDATE served_report_rows SET row_id = ${text(600)} WHERE ordinal = 1;`,
  "UPDATE claude_desktop_sessions SET last_activity_at = '2026-07-14T04:00:00-04:00';",
  "UPDATE checkout_status_observations SET observed_at = replace(observed_at, '.000Z', 'Z');",
];

const ASKED = [
  { minute: 7, questions: [...QUESTIONS, ...REFUSED], store: 'work-more' },
  ...['work-tasks', 'work-rules', 'work-old', 'work-few'].map((store) => ({
    minute: 0,
    questions: ask({}, EVERYTHING, inCheckouts('/work/repository'), ofProject('repository')),
    store,
  })),
  ...DAMAGES.map((damage) => ({ damage, minute: 7, questions: ask({}), store: 'work-more' })),
];

// The clock of the questions.
let now = 0;
const RealDate = Date;
globalThis.Date = new Proxy(RealDate, {
  construct: (target, inputs, newTarget) => Reflect.construct(target, inputs.length === 0 ? [now] : inputs, newTarget),
  get: (target, property, receiver) => (property === 'now' ? () => now : Reflect.get(target, property, receiver)),
});
// The causes of the refusals go to the output of a server.
console.error = () => undefined;

const answered = telling(async (question) => {
  const response = await handleWebRpcRequest(inOrpc(ORIGIN, '/work/attention', question));
  const written = canonicalJson(await withoutOrpc(response));
  const bytes = Buffer.byteLength(written);
  const answer =
    bytes > MAXIMUM_WRITTEN_BYTES
      ? { bytes, digest: createHash('sha256').update(written).digest('hex') }
      : { answer: JSON.parse(written) };
  return { ...answer, status: response.status };
});

const directory = await mkdtemp(path.join(tmpdir(), 'ai-usage-web-golden-'));
process.env.HOME = directory;
const exchanges = [];
try {
  for (const [index, { damage = '', minute, questions, store }] of ASKED.entries()) {
    const dbPath = path.join(directory, String(index), 'usage-store.sqlite');
    await mkdir(path.dirname(dbPath), { mode: 0o700 });
    await writeFile(dbPath, storeAfter(damage, store), { mode: 0o600 });
    process.env.AI_USAGE_DATABASE_PATH = dbPath;
    now = RealDate.parse(at(minute));
    for (const question of questions) {
      exchanges.push({ damage, now: at(minute), question, store, ...(await answered(question)) });
    }
  }
  const lines = (items) => `[\n${items.map((item) => JSON.stringify(item)).join(',\n')}\n]`;
  await Bun.write(path.join(import.meta.dir, 'work-attention.json'), `{\n"exchanges": ${lines(exchanges)}\n}\n`);
  const refused = exchanges.filter(({ status }) => status !== 200).length;
  console.log(`${exchanges.length} exchanges, ${refused} refused`);
} finally {
  await rm(directory, { force: true, recursive: true });
}
