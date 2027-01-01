/**
 * Writes what the demo knows of tasks, one item per line, from the TypeScript application:
 * `bun crates/ai-usage-web/tests/golden/demo-tasks.js`.
 *
 * `src/work_threads/demo/tasks.json` holds the tasks that a demo starts with. `demo-tasks.json` holds what the handler of
 * `/rpc` answers in a demo, question after question to one server, as the Rust server sends it: without the envelope of
 * oRPC. The tasks that a question makes have the identities of `CREATED`, as random ones would change the order of a list.
 */
import { createHash } from 'node:crypto';
import path from 'node:path';

import { inOrpc, telling, withoutOrpc } from './orpc.js';

process.env.VITE_AI_USAGE_DEMO = '1';
delete process.env.VITE_AI_USAGE_E2E;

const root = path.resolve(import.meta.dir, '../../../..');
const load = (file) => import(path.join(root, file));
const [
  { handleWebRpcRequest },
  { canonicalJson },
  { createSyntheticWorkThreadStore, syntheticWorkThreadSeed, WORK_THREADS_FIXTURE_IDS: TASKS, ...synthetic },
] = await Promise.all([
  load('apps/web/src/lib/server/rpc/handler.server.ts'),
  load('packages/report-core/src/delegation-request.ts'),
  load('apps/web/src/server/work-threads-e2e-fixture.server.ts'),
]);

const ORIGIN = 'http://127.0.0.1:3000';
const UNKNOWN = '12000000-0000-4000-8000-0000000000ff';
/** A longer answer is written as its digest. */
const MAXIMUM_WRITTEN_BYTES = 1500;

const numbered = (prefix, first = 1) => {
  let next = first;
  return () => {
    const id = `${prefix}-0000-4000-8000-${next.toString(16).padStart(12, '0')}`;
    next += 1;
    return id;
  };
};
const commandId = numbered('20000000');
const CREATED = Array.from({ length: 8 }, (_, index) => numbered('f0000000', index + 1)());
/** Tasks that follow one ticket, which cannot become one. */
const REVIEWS = CREATED.slice(3);
const EACH_REVIEW = Object.fromEntries(REVIEWS.map((id) => [id, 1]));
/** Together 288 units for the tasks of `REVIEWS`, when the first one has 56. */
const titleOf = (at, unitsOfFirst) => `😀${'r'.repeat((at === 0 ? unitsOfFirst : 58) - 2)}`;

const EVERYTHING = { cursor: null, limit: 50, project: null, search: null, tab: 'open' };
const list = (input = {}) => ['list', { ...EVERYTHING, ...input }];
const detail = (threadId) => ['detail', { threadId }];
const command = (op, input = {}) => ['command', { commandId: commandId(), op, ...input }];
const on = (threadId, op, input = {}) => command(op, { threadId, ...input });
const follow = (threadId, expectedRevision, to, input = {}) =>
  on(threadId, 'set-follow-state', { expectedRevision, to, ...input });
const ticket = (key) => `jira:default/${key}`;
const session = (id, harness = 'claude', machine = synthetic.WORK_THREADS_SYNTHETIC_MACHINE) =>
  `session:${machine}/${harness}/${id}`;
const pullRequest = (number) => `github.example/synthetic/example-shop#${number}`;
const branch = (ref) => `branch:github.example/synthetic/example-shop@${ref}`;
const combine = (threadId, ticketKey, revisions) =>
  on(threadId, 'combine', {
    participants: Object.entries(revisions).map(([id, expectedRevision]) => ({ expectedRevision, threadId: id })),
    ticketKey: ticket(ticketKey),
  });
const create = (title, links, input = {}) => command('create', { links, title, ...input });
const again = ([operation, input]) => [operation, input];
const cursorOf = (at, { project, search, tab }) =>
  `${at}:${encodeURIComponent(JSON.stringify([project, search, tab]))}`;

const note = on(TASKS.uploads, 'set-note', { note: 'Ask about the “size” limit.' });
const conflict = follow(TASKS.review, 7, 'done');
const LIMITED = { limit: 5 };
const ODD = { search: " '50 %' \n(é)*~!/", tab: 'done' };
const SHARED = [{ key: ticket('SHOP-3001'), kind: 'jira-issue' }];
const { webhookPullRequest: REQUEST, webhookTicket: TICKET } = TASKS;
const COMBINED = { [REQUEST]: 1, [TICKET]: 1 };

const QUESTIONS = [
  list(),
  list({ tab: 'done' }),
  list({ project: 'ai-usage' }),
  list({ project: 'AI-usage' }),
  ...['RECEIPT', '  payment ', 'shop-1998', 'example-shop#15', 'retry invariant', 'review copy', 'null', ''].map(
    (search) => list({ search }),
  ),
  ...[0, 5, 10, 12, 13, 50].map((at) => list({ ...LIMITED, cursor: cursorOf(at, EVERYTHING) })),
  ...[
    '5',
    '5:',
    'x:y',
    '-1:y',
    '5:%5B%5D',
    cursorOf('1.5', EVERYTHING),
    cursorOf(5, { ...EVERYTHING, tab: 'done' }),
  ].map((cursor) => list({ ...LIMITED, cursor })),
  list({ ...ODD, cursor: cursorOf(0, { ...EVERYTHING, ...ODD }) }),
  ...[12, 13].map((limit) => list({ limit })),
  list({ limit: 1, search: 'e' }),
  list({ limit: 0 }),
  ...Object.values(TASKS).map(detail),
  detail(UNKNOWN),
  detail('none'),

  // What changes one task.
  note,
  again(note),
  on(TASKS.uploads, 'set-note', { note: 'Ask about the “size” limit.' }),
  on(TASKS.uploads, 'rename', { title: 'Fix large uploads' }),
  on(TASKS.uploads, 'rename', { title: 'Fix large uploads' }),
  on(TASKS.uploads, 'rename', { title: '' }),
  on(UNKNOWN, 'rename', { title: 'Nothing' }),
  detail(TASKS.uploads),
  on(TASKS.uploads, 'set-note', { note: null }),
  conflict,
  again(conflict),
  follow(TASKS.review, 1, 'following'),
  follow(TASKS.review, 1, 'waiting', { waitingFor: 'The author' }),
  follow(TASKS.review, 2, 'done', { acknowledgedRemainders: ['Checks are pending'], reason: 'Merged elsewhere.' }),
  detail(TASKS.review),
  follow(TASKS.review, 3, 'waiting'),
  list({ tab: 'done' }),
  follow(TASKS.review, 3, 'following'),
  follow(TASKS.review, 4, 'waiting', {
    waitingOn: { kind: 'pull-request-review', linkKey: pullRequest(1487), since: '2026-10-23T09:00:00.000Z' },
  }),
  follow(TASKS.review, 4, 'waiting', {
    waitingOn: { kind: 'jira-update', linkKey: pullRequest(1492), since: '2026-10-23T09:00:00.000Z' },
  }),
  follow(TASKS.review, 4, 'waiting', {
    waitingOn: { kind: 'pull-request-review', linkKey: pullRequest(1492), since: '2026-10-23T09:00:00.000Z' },
  }),
  detail(TASKS.review),

  // What it is linked to.
  on(TASKS.analysis, 'link', { key: session('campaign-root', 'codex'), kind: 'session' }),
  on(TASKS.analysis, 'link', { key: session('campaign-root', 'codex'), kind: 'session' }),
  on(TASKS.analysis, 'link', {
    key: session('cursor-fixture', 'cursor', 'fixture-machine-secondary'),
    kind: 'session',
  }),
  on(TASKS.analysis, 'link', { key: session('nobody-knows'), kind: 'session' }),
  on(TASKS.analysis, 'link', { key: pullRequest(1487), kind: 'pull-request' }),
  on(TASKS.analysis, 'link', { key: pullRequest(9999), kind: 'pull-request' }),
  on(TASKS.analysis, 'link', { key: 'github.example/Synthetic/Example-Shop#9999', kind: 'pull-request' }),
  on(TASKS.analysis, 'link', { key: branch('feat/work-threads'), kind: 'branch' }),
  on(TASKS.analysis, 'link', { key: branch('unknown'), kind: 'branch' }),
  on(TASKS.analysis, 'link', { key: 'jira:other.example/SHOP-2085', kind: 'jira-issue' }),
  on(TASKS.analysis, 'link', { key: 'SHOP-2085', kind: 'jira-issue' }),
  detail(TASKS.analysis),
  on(TASKS.longTitle, 'detach-session', { key: session('ownership-child-3') }),
  on(TASKS.longTitle, 'detach-session', { key: session('ownership-check') }),
  on(TASKS.longTitle, 'detach-session', { key: session('ownership-check') }),
  detail(TASKS.longTitle),
  on(TASKS.longTitle, 'link', { key: session('ownership-child-3'), kind: 'session' }),
  on(TASKS.longTitle, 'detach-session', { key: session('ownership-child-3') }),
  on(TASKS.longTitle, 'link', { key: session('ownership-check'), kind: 'session' }),
  detail(TASKS.longTitle),
  on(TASKS.payments, 'detach-link', { linkId: '14000000-0000-4000-8000-000000000002' }),
  on(TASKS.payments, 'detach-link', { linkId: '14000000-0000-4000-8000-000000000002' }),
  on(TASKS.payments, 'detach-link', { linkId: '14000000-0000-4000-8000-0000000000ff' }),
  on(TASKS.tests, 'detach-link', { linkId: '14000000-0000-4000-8000-000000000002' }),
  detail(TASKS.payments),
  list(),
  list({ search: 'build report' }),

  // The tickets that no task follows.
  command('dismiss-intake', { dismissed: true, key: ticket('SHOP-3002') }),
  command('dismiss-intake', { dismissed: true, key: ticket('SHOP-3002') }),
  list({ limit: 1 }),
  command('dismiss-intake', { dismissed: false, key: ticket('SHOP-3002') }),
  command('dismiss-intake', { dismissed: false, key: ticket('SHOP-3002') }),

  // New tasks. Two follow one ticket, and were made at the same moment.
  create('Show delivery dates', SHARED, { intent: 'change', objective: 'One date per cart.', projectLabel: 'Éxample' }),
  create('Delivery dates, once more', [...SHARED, ...SHARED, { key: session('badge-analysis'), kind: 'session' }]),
  create('', SHARED),
  create('Nothing yet', null),
  detail(CREATED[0]),
  detail(CREATED[1]),
  list(),
  list({ project: 'Éxample' }),

  // Two tasks that become one, and are two again.
  combine(TICKET, 'SHOP-3100', { [TICKET]: 1, [TASKS.tests]: 1 }),
  combine(TICKET, 'SHOP-3100', { ...COMBINED, [TASKS.tests]: 1 }),
  combine(UNKNOWN, 'SHOP-3100', { [TICKET]: 1, [UNKNOWN]: 1 }),
  combine(TICKET, 'SHOP-3100', { [REQUEST]: 2, [TICKET]: 1 }),
  on(REQUEST, 'set-note', { note: 'Mine.' }),
  follow(TICKET, 1, 'waiting', { waitingFor: 'An answer' }),
  combine(TICKET, 'SHOP-3100', { [REQUEST]: 1, [TICKET]: 2 }),
  list({ limit: 1 }),
  on(REQUEST, 'set-note', { note: null }),
  follow(TICKET, 2, 'following'),
  on(TICKET, 'separate', { expectedRevision: 3 }),
  combine(TICKET, 'SHOP-3100', { [REQUEST]: 1, [TICKET]: 3 }),
  detail(TICKET),
  detail(REQUEST),
  on(REQUEST, 'rename', { title: 'Not by itself' }),
  on(REQUEST, 'separate', { expectedRevision: 2 }),
  on(TICKET, 'link', { key: ticket('SHOP-3100'), kind: 'jira-issue' }),
  on(TICKET, 'link', { key: pullRequest(1510), kind: 'pull-request' }),
  combine(TICKET, 'SHOP-3100', { [REQUEST]: 2, [TICKET]: 4 }),
  list(),
  list({ search: '(shop-3100) retry' }),
  list({ search: 'example-shop#1510' }),
  on(TICKET, 'separate', { expectedRevision: 3 }),
  on(TICKET, 'separate', { expectedRevision: 4 }),
  on(UNKNOWN, 'separate', { expectedRevision: 4 }),
  detail(TICKET),
  detail(REQUEST),
  combine(CREATED[1], 'SHOP-3001', { [CREATED[0]]: 1, [CREATED[1]]: 1 }),
  detail(CREATED[1]),
  list(),

  // A third task follows a ticket. The oldest one is kept.
  on(TASKS.tests, 'link', { key: ticket('SHOP-3100'), kind: 'jira-issue' }),
  list(),

  // Each review says why it stays alone. Together that is as long as an answer may be, and then one unit longer.
  ...REVIEWS.map((_, at) =>
    create(titleOf(at, 56), [{ key: ticket('SHOP-3200'), kind: 'jira-issue' }], { intent: 'review' }),
  ),
  combine(REVIEWS[0], 'SHOP-3200', EACH_REVIEW),
  on(REVIEWS[0], 'rename', { title: titleOf(0, 57) }),
  combine(REVIEWS[0], 'SHOP-3200', EACH_REVIEW),
  detail(REVIEWS[0]),
];

const told = (value) => {
  const canonical = canonicalJson(value);
  const bytes = Buffer.byteLength(canonical);
  return bytes > MAXIMUM_WRITTEN_BYTES
    ? { bytes, digest: createHash('sha256').update(canonical).digest('hex') }
    : { answer: value };
};

// The causes of the refusals go to the output of a server.
console.error = () => undefined;
const randomId = crypto.randomUUID.bind(crypto);
let nextTask = null;
crypto.randomUUID = () => nextTask ?? randomId();

const ask = telling(async (operation, question) => {
  const request = inOrpc(ORIGIN, `/workThreads/${operation}`, question);
  request.headers.set('origin', ORIGIN);
  const response = await handleWebRpcRequest(request);
  return { ...told(await withoutOrpc(response)), status: response.status };
});
const exchanges = [];
let created = 0;
for (const [operation, input] of QUESTIONS) {
  nextTask = input.op === 'create' ? CREATED[created] : null;
  const question = JSON.stringify(input);
  const answered = await ask(operation, question);
  exchanges.push({ operation, question, ...answered });
  created += nextTask !== null && answered.status === 200 ? 1 : 0;
}
nextTask = null;

/** How many tasks a demo makes before it refuses, and how. */
const full = await (async () => {
  const store = createSyntheticWorkThreadStore();
  const next = numbered('30000000');
  for (let made = 0; ; made += 1) {
    const answer = await store.executeCommand({ commandId: next(), op: 'create', title: `Task ${made}` });
    if (!answer.ok) {
      return { answer, made };
    }
  }
})();

/** Whether a command is done again after so many others. */
const repeatedAfter = async (others) => {
  const store = createSyntheticWorkThreadStore();
  const next = numbered('40000000');
  const hide = (dismissed) => ({ commandId: next(), dismissed, key: ticket('SHOP-1'), op: 'dismiss-intake' });
  const first = hide(true);
  await store.executeCommand(first);
  for (let at = 0; at < others; at += 1) {
    await store.executeCommand(hide(false));
  }
  return { applied: (await store.executeCommand(first)).applied, others };
};
const repeated = [await repeatedAfter(1999), await repeatedAfter(2000)];

const lines = (items) => `[\n${items.map((item) => JSON.stringify(item)).join(',\n')}\n]`;
await Bun.write(
  path.join(import.meta.dir, 'demo-tasks.json'),
  `{\n"full": ${JSON.stringify(full)},\n"repeated": ${JSON.stringify(repeated)},\n"exchanges": ${lines(exchanges)}\n}\n`,
);

const { records, runStates, sources } = syntheticWorkThreadSeed();
// A ticket that a task follows is not among those that are assigned, until the task is done.
const store = createSyntheticWorkThreadStore();
await store.executeCommand({
  commandId: commandId(),
  expectedRevision: 1,
  op: 'set-follow-state',
  threadId: TASKS.payments,
  to: 'done',
});
const { jiraIntake, machineId } = await store.readList(EVERYTHING);
const jiraIssues = new Map(
  [...sources.jiraIssues.values(), ...jiraIntake.items.map(({ issue }) => issue)].map((issue) => [issue.key, issue]),
);
const tasks = {
  branchCheckouts: [...sources.branchCheckouts].map(([key, checkoutPath]) => ({ checkoutPath, key })),
  checkouts: [...sources.checkouts.values()].map(({ latest }) => latest),
  intake: jiraIntake.items.map(({ firstSeenAt, key }) => ({ firstSeenAt, key })),
  jiraIssues: [...jiraIssues.values()],
  pullRequests: [...sources.pullRequests.values()],
  runs: runStates.runs,
  sessions: [...sources.sessions.values()],
  tasks: records,
};
await Bun.write(
  path.join(import.meta.dir, '../../src/work_threads/demo/tasks.json'),
  `{\n"machineId": ${JSON.stringify(machineId)},\n"now": ${JSON.stringify(synthetic.WORK_THREADS_SYNTHETIC_NOW)},\n${Object.entries(
    tasks,
  )
    .map(([name, items]) => `${JSON.stringify(name)}: ${lines(items)}`)
    .join(',\n')}\n}\n`,
);
console.log(`${exchanges.length} exchanges, ${records.length} tasks`);
