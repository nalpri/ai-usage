/**
 * Writes `work-threads.json`, one item per line, from the TypeScript application:
 * `bun crates/ai-usage-web/tests/golden/work-threads.js`.
 *
 * It holds what the handler of `/rpc` answers about the stores of the scenario `web.work`, which the application in use
 * wrote. An answer is written as the Rust server sends it: without the envelope of oRPC. Each store is in a directory made
 * for the run and removed after it.
 */
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { inOrpc, withoutOrpc } from './orpc.js';
import { BOUNDS, CASES, ENDED } from './work-cases.js';

const root = path.resolve(import.meta.dir, '../../../..');
const load = (file) => import(path.join(root, file));
const [
  { handleWebRpcRequest },
  { canonicalJson },
  { rowsOf, storeAfter },
  { NO_REPORT, NO_TASK, UNREADABLE_RUN, UNREADABLE_WAIT, unreadableRequest },
  { insert },
] = await Promise.all([
  load('apps/web/src/lib/server/rpc/handler.server.ts'),
  load('packages/report-core/src/delegation-request.ts'),
  load('tools/verification/scenarios/recorded-store.ts'),
  load('tools/verification/scenarios/work-tasks.ts'),
  load('tools/verification/scenarios/synthetic-database.ts'),
]);

const ORIGIN = 'http://127.0.0.1:3000';
/** A longer answer is written as its digest. */
const MAXIMUM_WRITTEN_BYTES = 7200;
/** What no list reads: the commands that were sent, and the quotas. */
const NOT_READ = ['provider_quota_', 'work_thread_commands'];
/** Texts of JSON that are written as what they hold. */
const JSON_COLUMNS = ['row_json', 'source_row_json'];

const at = (minute) => Date.UTC(2026, 6, 15, 10, minute);
const EVERYTHING = { cursor: null, limit: 50, project: null, search: null, tab: 'open' };
const list = (input = {}) => JSON.stringify({ ...EVERYTHING, ...input });
const IN_PAGES = { limit: 6, project: 'example/shop' };
const cursorOf = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');

const TASKS = [
  list(),
  list({ tab: 'done' }),
  list({ project: 'Example/Shop' }),
  list({ project: 'example/shop' }),
  list({ project: 'SHOP' }),
  list({ search: 'shop-14' }),
  list({ search: 'shop#22' }),
  list({ search: 'PAINT' }),
  list({ search: 'with questions' }),
  list({ limit: 2, project: 'example/shop', search: 'checkout' }),
  list({ search: 'é'.repeat(200) }),
  list({ search: '' }),
];
/** The first ones are read and lead nowhere, and the others are no question. */
const REFUSED = [
  list({ cursor: '' }),
  list({ cursor: '{}' }),
  list({ cursor: cursorOf({ at: '2026-07-15T10:00:00.000Z' }) }),
  list({ cursor: 'x'.repeat(5000) }),
  list({ limit: 0 }),
  list({ limit: 1.5 }),
  list({ limit: 0.5 }),
  list({ limit: -1 }),
  list({ limit: 101 }),
  list({ limit: '50' }),
  list({ limit: null }),
  list().replace('50', '1e999'),
  list({ search: 'x'.repeat(201) }),
  list({ search: '😀'.repeat(101) }),
  list({ search: 5 }),
  list({ project: 5 }),
  list({ cursor: 5 }),
  list({ tab: 'waiting' }),
  list({ tab: null }),
  list({ sort: 'title' }),
  list({ limit: 0, sort: 'title', tab: 'waiting' }),
  list({ project: undefined }),
  '{}',
  '[]',
  'null',
  '',
];

/** Belongs to a task that was combined into another one. */
const UNREADABLE_EVENT = insert('work_thread_events', {
  at: '2026-07-12T11:00:00.000Z',
  event_id: '90000000-0000-4000-8000-000000009101',
  event_json: 'no JSON',
  thread_id: '70000000-0000-4000-8000-000000000261',
});
/** The last look at Claude Desktop did not read all of it. */
const PARTIAL_LOOK = 'UPDATE claude_desktop_collection_state SET files_seen = files_seen + 1, rejected = 1;';

/** The identity of a Session of the third store. */
const session = (number) => `50000000-0000-4000-8000-${String(number).padStart(12, '0')}`;
const inSource = (member) => `json_extract(source_row_json, '$.source.${member}')`;
const changeSource = (number, member, value) =>
  `UPDATE served_report_rows SET source_row_json = json_set(source_row_json, '$.source.${member}', ${value})
   WHERE ${inSource('sourceSessionId')} = '${session(number)}';`;
const issuesToTakeIn = (count) => `DELETE FROM work_jira_intake;
  WITH RECURSIVE numbers(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM numbers WHERE n < ${count})
  INSERT INTO work_jira_intake SELECT (SELECT machine_id FROM work_threads LIMIT 1), 'jira:default/MANY-' || n,
    '2026-07-12T09:00:00.000Z', 1, '2026-07-12T09:00:00.000Z', NULL FROM numbers;`;
const lookAtEachPullRequest = (seenAt, outcome, state, head) => `
  INSERT INTO pull_request_observations (machine_id, host, repository, number, observed_at, outcome, state, head_ref)
  SELECT DISTINCT machine_id, host, repository, number, '${seenAt}', '${outcome}', ${state}, ${head}
  FROM pull_request_observations;`;
/** What the third store does not have by itself. Each of these changes makes one part of the reading decide. */
const OTHERWISE = {
  'a change of a ticket that only a branch names is the last activity': `UPDATE jira_issue_observations
    SET updated_at = '2026-07-14T23:00:00.000Z' WHERE updated_at IS NOT NULL;`,
  'a hundred issues to take in': issuesToTakeIn(100),
  'a hundred and one issues to take in': issuesToTakeIn(101),
  'an earlier look found another branch': lookAtEachPullRequest(
    '2026-07-01T09:00:00.000Z',
    'observed',
    "'OPEN'",
    "'work/SHOP-999'",
  ),
  'one Session is served twice': changeSource(2207, 'sourceSessionId', `'${session(2206)}'`),
  'the last look at a pull request failed': lookAtEachPullRequest(
    '2026-07-15T09:50:00.000Z',
    'timeout',
    'NULL',
    'NULL',
  ),
  'the last thing in each file is a message of the operator': `UPDATE codex_work_observations SET observation_json =
    json_set(observation_json, '$.latestUserMessageAt', json_extract(observation_json, '$.lastEventAt'));`,
  'the last look at Codex did not read all of it': `UPDATE codex_work_collection_coverage SET complete = 0
    WHERE source_session_id = '';`,
  'the last look at Claude Desktop saw every Session': `UPDATE claude_desktop_sessions
    SET observed_at = '2026-07-15T09:00:00.000Z';`,
  'the pull requests were closed at different times': `UPDATE pull_request_observations
    SET state = 'CLOSED', merged_at = NULL, closed_at = '2026-07-13T0' || (number % 10) || ':00:00.000Z'
    WHERE state IS NOT NULL;`,
  'two Sessions of Codex worked for one of Claude Code': changeSource(
    2203,
    'delegatedSessions',
    `json('${JSON.stringify([2206, 2207, 2206].map((number) => ({ harness: 'codex', sourceSessionId: session(number) })))}')`,
  ),
  'what is below a Session is not read': `UPDATE served_report_rows SET campaign_root = 0, campaign_key =
    (SELECT campaign_key FROM served_report_rows WHERE ${inSource('sourceSessionId')} = '${session(2010)}')
    WHERE ${inSource('sourceSessionId')} = '${session(2206)}';`,
  'the identity of a Session is too long': `${changeSource(2010, 'sourceSessionId', `'${session(2010)}${'0'.repeat(300)}'`)}
    UPDATE work_thread_links SET link_key = link_key || '${'0'.repeat(300)}' WHERE link_key LIKE '%${session(2010)}';`,
};

/** What is asked of each store at which minute, once these statements changed what no writer would. */
const ASKED = [
  { minute: 0, questions: [...TASKS, ...REFUSED], store: 'work-tasks' },
  { minute: 1, questions: [list({ search: 'seven days' })], store: 'work-tasks' },
  { damage: UNREADABLE_WAIT, minute: 1, questions: [list(), list({ tab: 'done' })], store: 'work-tasks' },
  { damage: 'PRAGMA user_version = 4;', minute: 1, questions: [list()], store: 'work-tasks' },
  { damage: 'DROP TABLE work_threads;', minute: 1, questions: [list()], store: 'work-tasks' },
  {
    damage: unreadableRequest(89),
    minute: 2,
    questions: [
      list({ limit: 100 }),
      list({ tab: 'done' }),
      list({ limit: 1, project: 'exact' }),
      ...['%', '_', 'a_b', 'renamed in', 'shop#4141', 'ÉTÉ', 'été'].map((search) => list({ search })),
    ],
    store: 'work-rules',
  },
  { minute: 3, questions: [list()], store: 'work-old' },
  { damage: `${UNREADABLE_RUN} ${unreadableRequest(1)}`, minute: 4, questions: [list()], store: 'work-old' },
  { damage: NO_REPORT, minute: 5, questions: [list()], store: 'work-few' },
  { damage: `${NO_REPORT} ${NO_TASK}`, minute: 5, questions: [list()], store: 'work-few' },
  { damage: UNREADABLE_EVENT, minute: 6, questions: [list({ limit: 100 }), list({ tab: 'done' })], store: 'work-more' },
  { damage: `${NO_REPORT} ${PARTIAL_LOOK}`, minute: 7, questions: [list({ limit: 100 })], store: 'work-more' },
  {
    damage: `${NO_REPORT} UPDATE claude_desktop_sessions SET observed_at = '2026-07-15T08:00:00.000Z'
      WHERE cli_session_id = '${session(2040)}';`,
    minute: 7,
    questions: [list({ limit: 100 })],
    store: 'work-more',
  },
  ...['work-rules', 'work-more'].map((store) => ({
    damage: "UPDATE work_threads SET intent = 'analysis';",
    minute: 7,
    questions: [list({ limit: 100 })],
    store,
  })),
  ...Object.values(OTHERWISE).map((damage) => ({
    damage,
    minute: 7,
    questions: [list({ limit: 100 })],
    store: 'work-more',
  })),
  { damage: CASES, minute: 8, questions: [list({ limit: 100 })], store: 'work-more' },
  { damage: ENDED, minute: 8, questions: [list({ search: 'Case 1001', tab: 'done' })], store: 'work-tasks' },
  ...Object.values(BOUNDS).map((damage) => ({
    damage,
    minute: 9,
    questions: [list({ limit: 100 })],
    store: 'work-more',
  })),
];

const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);
/** Stands for what a value does not have and the other one has. */
const NONE = '<none>';
const told = (value) => (value === undefined ? NONE : value);
/** What a value has otherwise than another one. */
const otherThan = (first, value) =>
  Object.fromEntries(
    [...new Set([...Object.keys(first), ...Object.keys(value)])]
      .filter((name) => canonicalJson(told(value[name])) !== canonicalJson(told(first[name])))
      .map((name) => [
        name,
        isObject(first[name]) && isObject(value[name]) ? otherThan(first[name], value[name]) : told(value[name]),
      ]),
  );
/** The first row of a table, and of each other one what it has otherwise. */
const writtenRows = (store, [table, held]) => {
  const [first, ...others] = held.map((row) =>
    Object.fromEntries(
      Object.entries(row).map(([name, value]) => [name, JSON_COLUMNS.includes(name) ? JSON.parse(value) : value]),
    ),
  );
  if (first === undefined) {
    return [];
  }
  return [first, ...others.map((row) => otherThan(first, row))].map((row) => ({ row, store, table }));
};

const rows = [...new Set(ASKED.map((asked) => asked.store))].flatMap((store) =>
  Object.entries(rowsOf(storeAfter('', store)))
    .filter(([table]) => !NOT_READ.some((name) => table.startsWith(name)))
    .flatMap((table) => writtenRows(store, table)),
);

// The clock of the questions.
let now = at(0);
const RealDate = Date;
globalThis.Date = new Proxy(RealDate, {
  construct: (target, inputs, newTarget) => Reflect.construct(target, inputs.length === 0 ? [now] : inputs, newTarget),
  get: (target, property, receiver) => (property === 'now' ? () => now : Reflect.get(target, property, receiver)),
});
// The causes of the refusals go to the output of a server.
console.error = () => undefined;

const answerTo = async (question) => {
  const response = await handleWebRpcRequest(inOrpc(ORIGIN, '/workThreads/list', question));
  return { answer: await withoutOrpc(response), status: response.status };
};
const written = ({ answer, status }) => {
  const canonical = canonicalJson(answer);
  const bytes = Buffer.byteLength(canonical);
  return bytes > MAXIMUM_WRITTEN_BYTES
    ? { bytes, digest: createHash('sha256').update(canonical).digest('hex'), status }
    : { answer, status };
};

const directory = await mkdtemp(path.join(tmpdir(), 'ai-usage-web-golden-'));
process.env.HOME = directory;
const exchanges = [];
try {
  for (const [index, { damage = '', minute, questions, store }] of ASKED.entries()) {
    now = at(minute);
    const dbPath = path.join(directory, String(index), 'usage-store.sqlite');
    await mkdir(path.dirname(dbPath), { mode: 0o700 });
    await writeFile(dbPath, storeAfter(damage, store), { mode: 0o600 });
    process.env.AI_USAGE_DATABASE_PATH = dbPath;
    const about = { damage, now: new RealDate(now).toISOString(), store };
    for (const question of questions) {
      exchanges.push({ ...about, question, ...written(await answerTo(question)) });
    }
    if (index > 0) {
      continue;
    }
    // From one page to the next, and with what leads to the next page of another list.
    let cursor = null;
    do {
      const page = list({ ...IN_PAGES, cursor });
      const answered = await answerTo(page);
      exchanges.push({ ...about, question: page, ...written(answered) });
      if (cursor === null) {
        const next = answered.answer.nextCursor;
        for (const other of [{ project: 'Example/Shop' }, { search: 'x' }, { tab: 'done' }]) {
          const question = list({ ...IN_PAGES, cursor: next, ...other });
          exchanges.push({ ...about, question, ...written(await answerTo(question)) });
        }
      }
      if (answered.status !== 200) {
        throw new Error(JSON.stringify(answered));
      }
      cursor = answered.answer.nextCursor;
    } while (cursor !== null);
  }
} finally {
  await rm(directory, { force: true, recursive: true });
}

const lines = (items) => `[\n${items.map((item) => JSON.stringify(item)).join(',\n')}\n]`;
await Bun.write(
  path.join(import.meta.dir, 'work-threads.json'),
  `{\n"rows": ${lines(rows)},\n"exchanges": ${lines(exchanges)}\n}\n`,
);
console.log(`${rows.length} rows, ${exchanges.length} exchanges`);
