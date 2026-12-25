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

import { inOrpc, telling, withoutOrpc } from './orpc.js';
import { BOUNDS, CASES, ENDED, LARGE, SOURCES } from './work-cases.js';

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
/** A longer list is written as its digest, and so is a longer task: there are many of them. */
const MAXIMUM_WRITTEN_BYTES = { detail: 4000, list: 7200 };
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

const detail = (threadId) => JSON.stringify({ threadId });
const task = (number) => detail(`70000000-0000-4000-8000-${String(number).padStart(12, '0')}`);
/** The first one asks for a task that nobody knows, and the others are no question. */
const NO_TASK_OF_THESE = [
  task(9999),
  detail('70000000-0000-4000-8000-0000000000AB'),
  detail('70000000000040008000000000000001'),
  detail(''),
  detail(5),
  detail(null),
  '{}',
  '[]',
  'null',
  '',
  JSON.stringify({ limit: 1 }),
  JSON.stringify({ limit: 1, threadId: '70000000-0000-4000-8000-000000000001' }),
];
const storedTasks = (store, damage = '') => rowsOf(storeAfter(damage, store)).work_threads.map((row) => row.thread_id);
/** The tasks of a store, by their identities. */
const tasksOf = (store) => storedTasks(store).map(detail);
/** Those that these statements add to a store. */
const addedBy = (damage, store) => {
  const before = new Set(storedTasks(store));
  return storedTasks(store, damage).filter((id) => !before.has(id));
};
/** More links than are kept were taken away from this task, one after the other. */
const manyTakenAway = (number, count) => `
  WITH RECURSIVE numbers(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM numbers WHERE n < ${count})
  INSERT INTO work_thread_links SELECT printf('80000000-0000-4000-9000-%012d', n),
    '70000000-0000-4000-8000-${String(number).padStart(12, '0')}', iif(n % 2, 'jira-issue', 'pull-request'),
    iif(n % 2, 'jira:default/GONE-' || n, 'github.com/example/gone#' || n), 'user', '2026-07-01T09:00:00.000Z',
    strftime('%Y-%m-%dT%H:%M:%fZ', '2026-07-02T09:00:00.000Z', '+' || (n / 3) || ' minutes') FROM numbers;`;
/** What only the task by itself tells, by the numbers of the tasks that show it. */
const OF_ONE_TASK = [
  [manyTakenAway(201, 70), 201],
  [manyTakenAway(201, 520), 201],
  [OTHERWISE['one Session is served twice'], 247, 248],
  [OTHERWISE['the last look at Claude Desktop saw every Session'], 204, 205],
  [OTHERWISE['two Sessions of Codex worked for one of Claude Code'], 241],
  [OTHERWISE['the identity of a Session is too long'], 201, 202],
  // A shell takes the quote of an identity for the end of it.
  [
    `${changeSource(2010, 'sourceSessionId', "'it''s'")}
     UPDATE work_thread_links SET link_key = replace(link_key, '${session(2010)}', 'it''s');`,
    201,
  ],
  ["UPDATE served_report_rows SET project_label = '';", 201],
  [`${changeSource(2010, 'sourcePath', "''")} ${changeSource(2010, 'checkoutPath', "''")}`, 201],
  [
    `${changeSource(2010, 'harnessKey', "'cursor'")}
    UPDATE work_thread_links SET link_key = replace(link_key, '/codex/', '/cursor/');`,
    201,
    202,
  ],
  [
    "UPDATE served_report_rows SET duration_ms = -1, source_row_json = json_set(source_row_json, '$.durationMs', -1);",
    201,
  ],
  [
    "UPDATE served_report_rows SET origin = NULL, source_row_json = json_remove(source_row_json, '$.origin');",
    240,
    242,
  ],
];

/** The lists that are asked of each store at which minute, once these statements changed what no writer would. */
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
  {
    damage: CASES,
    minute: 8,
    questions: [list({ limit: 100 }), list({ limit: 100, tab: 'done' })],
    store: 'work-more',
  },
  { damage: ENDED, minute: 8, questions: [list({ search: 'Case 1001', tab: 'done' })], store: 'work-tasks' },
  ...Object.values(BOUNDS).map((damage) => ({
    damage,
    minute: 9,
    questions: [list({ limit: 100 })],
    store: 'work-more',
  })),
];

/** The tasks that are asked for by themselves. */
const SEEN = [
  { minute: 0, questions: [...tasksOf('work-tasks'), ...NO_TASK_OF_THESE], store: 'work-tasks' },
  { damage: UNREADABLE_WAIT, minute: 1, questions: tasksOf('work-tasks').slice(0, 2), store: 'work-tasks' },
  { damage: 'PRAGMA user_version = 4;', minute: 1, questions: [task(1)], store: 'work-tasks' },
  { damage: 'DROP TABLE work_threads;', minute: 1, questions: [task(1)], store: 'work-tasks' },
  { damage: unreadableRequest(89), minute: 2, questions: tasksOf('work-rules'), store: 'work-rules' },
  { minute: 3, questions: tasksOf('work-old'), store: 'work-old' },
  {
    damage: `${UNREADABLE_RUN} ${unreadableRequest(1)}`,
    minute: 4,
    questions: tasksOf('work-old'),
    store: 'work-old',
  },
  { damage: NO_REPORT, minute: 5, questions: tasksOf('work-few'), store: 'work-few' },
  { damage: UNREADABLE_EVENT, minute: 6, questions: tasksOf('work-more'), store: 'work-more' },
  { damage: `${NO_REPORT} ${PARTIAL_LOOK}`, minute: 7, questions: [204, 205, 243].map(task), store: 'work-more' },
  ...OF_ONE_TASK.map(([damage, ...numbers]) => ({
    damage,
    minute: 7,
    questions: numbers.map(task),
    store: 'work-more',
  })),
  { damage: CASES, minute: 8, questions: addedBy(CASES, 'work-more').map(detail), store: 'work-more' },
  { damage: LARGE, minute: 8, questions: addedBy(LARGE, 'work-more').map(detail), store: 'work-more' },
  ...Object.values(SOURCES).map((damage) => ({
    damage,
    minute: 8,
    questions: [1034, 1035].map(task),
    store: 'work-more',
  })),
  ...Object.values(BOUNDS).map((damage) => ({
    damage,
    minute: 9,
    questions: [201, 1100].map(task),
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

const answerTo = telling(async (question, operation = 'list') => {
  const response = await handleWebRpcRequest(inOrpc(ORIGIN, `/workThreads/${operation}`, question));
  return { answer: await withoutOrpc(response), operation, status: response.status };
});
const written = ({ answer, operation, ...others }) => {
  const canonical = canonicalJson(answer);
  const bytes = Buffer.byteLength(canonical);
  return bytes > MAXIMUM_WRITTEN_BYTES[operation]
    ? { bytes, digest: createHash('sha256').update(canonical).digest('hex'), ...others }
    : { answer, ...others };
};

const directory = await mkdtemp(path.join(tmpdir(), 'ai-usage-web-golden-'));
process.env.HOME = directory;
const exchanges = [];
const seen = [];
/** Makes the store with these changes the one that is asked. */
const serve = async (name, damage, store) => {
  const dbPath = path.join(directory, name, 'usage-store.sqlite');
  await mkdir(path.dirname(dbPath), { mode: 0o700 });
  await writeFile(dbPath, storeAfter(damage, store), { mode: 0o600 });
  process.env.AI_USAGE_DATABASE_PATH = dbPath;
};
try {
  for (const [index, { damage = '', minute, questions, store }] of ASKED.entries()) {
    now = at(minute);
    await serve(`list-${index}`, damage, store);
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
  for (const [index, { damage = '', minute, questions, store }] of SEEN.entries()) {
    now = at(minute);
    await serve(`detail-${index}`, damage, store);
    const answers = [];
    for (const question of questions) {
      answers.push({ question, ...written(await answerTo(question, 'detail')) });
    }
    seen.push({ answers, damage, now: new RealDate(now).toISOString(), store });
  }
} finally {
  await rm(directory, { force: true, recursive: true });
}

const lines = (items) => `[\n${items.map((item) => JSON.stringify(item)).join(',\n')}\n]`;
await Bun.write(
  path.join(import.meta.dir, 'work-threads.json'),
  `{\n"rows": ${lines(rows)},\n"exchanges": ${lines(exchanges)},\n"seen": ${lines(seen)}\n}\n`,
);
console.log(`${rows.length} rows, ${exchanges.length} exchanges, ${seen.length} stores`);
