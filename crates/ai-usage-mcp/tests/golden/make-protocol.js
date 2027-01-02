/**
 * Writes what the MCP server of the TypeScript application answers, for the Rust one to answer the same:
 * `bun crates/ai-usage-mcp/tests/golden/make-protocol.js`.
 *
 * `../../src/tools.json` is what it says of its tools. `protocol.json` holds conversations without an engine and without a
 * store: what was sent, and the lines that came back. A `session` says how one ended: the `last` that was sent right before
 * the end of the input, and the `lines` that still came. Synthetic data only, in homes made for the run and removed after
 * it.
 *
 * Three answers are left out, which only JavaScript gives. A tool that is called like a member of every object, such as
 * `toString`, is said to be disabled. Half a character in an identifier comes back as it was. The issue of a `ttl` that is
 * out of the range of numbers has one member more than any other.
 */
import path from 'node:path';
import { call, connect, INITIALIZE, request, textOf, withHome } from './typescript-server.js';

const JOB = '11111111-2222-4333-8444-555555555555';
const META = 'io.modelcontextprotocol';
const times = (count, value) => Array.from({ length: count }, () => value);
const without = (object, ...names) =>
  Object.fromEntries(Object.entries(object).filter(([name]) => !names.includes(name)));

/** Deeper than a JSON library reads that guards its stack. */
const DEEP = JSON.parse(`${'['.repeat(130)}${']'.repeat(130)}`);

const ping = (more) => ({ ...request(1, 'ping'), ...more });
const notification = (method, params) => ({ jsonrpc: '2.0', method, params });
const cancelled = (requestId, more) => notification('notifications/cancelled', { requestId, ...more });
const initialize = (more) => request(1, 'initialize', { ...INITIALIZE, ...more });
const client = (more) => initialize({ clientInfo: { ...INITIALIZE.clientInfo, ...more } });
const able = (capabilities) => initialize({ capabilities });

const LINES = [
  // Nothing has to come before a call.
  call(1, 'delegation.cancel', { jobId: JOB }),
  request(1, 'tools/list'),
  // Identifiers
  ping(),
  ping({ id: 'a' }),
  ping({ id: '' }),
  ping({ id: 'é😀\u2028\u0001"\\/' }),
  ping({ id: 0 }),
  ping({ id: -1 }),
  ping({ id: 1.5 }),
  ping({ id: Number.MAX_SAFE_INTEGER }),
  ping({ id: null }),
  ping({ id: true }),
  ping({ id: [1] }),
  ping({ id: undefined }),
  '{"jsonrpc":"2.0","id":9007199254740993,"method":"ping"}',
  '{"jsonrpc":"2.0","id":1.0,"method":"ping"}',
  '{"jsonrpc":"2.0","id":1e2,"method":"ping"}',
  '{"jsonrpc":"2.0","id":-0,"method":"ping"}',
  '{"jsonrpc":"2.0","id":1e999,"method":"ping"}',
  '{"jsonrpc":"2.0","id":1,"id":2,"method":"ping"}',
  // What is no request
  ping({ jsonrpc: undefined }),
  ping({ jsonrpc: '1.0' }),
  ping({ jsonrpc: 2 }),
  ping({ extra: 1 }),
  ping({ method: undefined }),
  ping({ method: 7 }),
  ping({ method: undefined, result: {} }),
  ping({ error: { code: 1, message: 'x' }, method: undefined }),
  '[]',
  textOf([ping()]),
  '',
  '   ',
  'no JSON',
  '{"jsonrpc":"2.0","id":1,"method":"ping"',
  '{"jsonrpc":"2.0","id":1,"method":"ping"} {}',
  '\ufeff{"jsonrpc":"2.0","id":1,"method":"ping"}',
  ' \t{"jsonrpc":"2.0","id":1,"method":"ping"} \r',
  '3',
  'null',
  '"text"',
  '{}',
  '1e999',
  // The parameters of any method
  ping({ params: {} }),
  ping({ params: { requestState: 3, x: 1 } }),
  ping({ params: [] }),
  ping({ params: null }),
  '{"jsonrpc":"2.0","id":1,"method":"ping","params":1e999}',
  ping({ extra: DEEP }),
  ping({ id: DEEP }),
  ping({ params: { x: DEEP } }),
  ...[
    {},
    3,
    null,
    [],
    { progressToken: 1 },
    { progressToken: 'a' },
    { progressToken: 1.5 },
    { progressToken: null },
    { [`${META}/related-task`]: { taskId: 'a' } },
    { [`${META}/related-task`]: { taskId: 1 } },
    { [`${META}/related-task`]: 3 },
    { [`${META}/protocolVersion`]: 3, [`${META}/clientInfo`]: 3 },
    { x: DEEP },
  ].map((meta) => ping({ params: { _meta: meta } })),
  // Other methods
  ...[
    '',
    'completion/complete',
    'initialized',
    'logging/setLevel',
    'notifications/initialized',
    'prompts/list',
    'resources/list',
    'resources/read',
    'server/discover',
    'tasks/get',
    'toString',
    'tools/List',
  ].map((method) => request(1, method)),
  request(1, 'resources/list', { cursor: 1 }),
  ...['notifications/initialized', 'notifications/progress', 'notifications/unknown', 'ping', 'tools/list'].map(
    (method) => notification(method),
  ),
  // Nobody waits for these.
  notification('notifications/cancelled'),
  cancelled(),
  cancelled(1),
  cancelled('nobody', { reason: 'x' }),
  cancelled(null),
  // Initialization
  ...[
    '2025-11-25',
    '2025-06-18',
    '2025-03-26',
    '2024-11-05',
    '2024-10-07',
    '2026-07-28',
    '',
    7,
    null,
    true,
    undefined,
  ].map((protocolVersion) => initialize({ protocolVersion })),
  request(1, 'initialize'),
  request(1, 'initialize', {}),
  initialize({ _meta: { x: 1 }, extra: 1 }),
  initialize({ capabilities: 3, clientInfo: 4, protocolVersion: null }),
  ...[null, 'x', [], {}].map((clientInfo) => initialize({ clientInfo })),
  client({ name: undefined }),
  client({ version: undefined }),
  client({ more: 1, name: '', version: '' }),
  client({ description: 5, icons: 6, name: 1, title: 3, version: 2, websiteUrl: 4 }),
  client({ description: 'd', icons: [], title: 't', websiteUrl: 'no address' }),
  client({ icons: [{ mimeType: 4, sizes: 5, src: 3, theme: 6 }, {}, 3] }),
  client({
    icons: [
      { mimeType: 'm', sizes: ['a', 1], src: 's', theme: 'light' },
      { src: 's', theme: 'x' },
    ],
  }),
  ...[null, [], 'x', true, { other: 1 }].map(able),
  able({ elicitation: {}, experimental: {}, extensions: {}, roots: {}, sampling: {}, tasks: {} }),
  able({ elicitation: 1, experimental: 1, extensions: 1, roots: 1, sampling: 1, tasks: 1 }),
  able({
    elicitation: { form: 1, url: 1 },
    experimental: { a: 1, b: {}, 7: 2 },
    extensions: { a: 1 },
    roots: { listChanged: 1 },
    sampling: { context: 1, tools: 1 },
    tasks: { cancel: 1, list: 1, requests: 1 },
  }),
  able({ experimental: { a: DEEP, b: { c: DEEP } } }),
  able({ elicitation: { form: { applyDefaults: 1 } }, tasks: { requests: { elicitation: 1, sampling: 1 } } }),
  able({
    elicitation: { form: { applyDefaults: true }, url: {} },
    experimental: { a: {} },
    roots: { listChanged: true },
    tasks: { requests: { elicitation: { create: 1 }, sampling: { createMessage: 1 } } },
  }),
  '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":1e999,"capabilities":1e999}}',
  // The list
  request(1, 'tools/list', { cursor: 1 }),
  request(1, 'tools/list', { cursor: null }),
  request(1, 'tools/list', { cursor: DEEP }),
  // The envelope of a call
  request(1, 'tools/call'),
  ...[
    {},
    { name: 3 },
    { name: '' },
    { name: 'nothing' },
    { arguments: 3, name: 'nothing' },
    { name: 'a\nb"é' },
    { name: 'delegation.Cancel' },
    ...['x', [], null].map((args) => ({ arguments: args, name: 'delegation.cancel' })),
    ...[{}, { ttl: 4 }, { ttl: 'x' }, 4, null].map((task) => ({ name: 'delegation.cancel', task })),
    { arguments: 3, name: 3, requestState: 3, task: 4 },
    { name: 'delegation.cancel', other: 4 },
    { name: 'delegation.cancel', requestState: 'x' },
    { name: 'delegation.cancel', requestState: 3 },
    { name: 'nothing', requestState: null },
    { inputResponses: 3, name: 'delegation.cancel' },
  ].map((params) => request(1, 'tools/call', params)),
  '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"delegation.cancel","arguments":1e999}}',
];

const CANCELS = [
  undefined,
  {},
  { jobId: JOB },
  { jobId: 'x' },
  { jobId: '' },
  { jobId: JOB.replace('1', 'A') },
  { jobId: 3 },
  { jobId: null },
  { jobId: JOB, other: 1 },
  { jobId: 3, more: { a: 'not read' }, other: 1 },
  // Any name that a client makes up is told, in the order of JavaScript.
  { '': 1, ' ': 1, '-1': 1, '01': 1, 10: 1, 7: 1, 'a.b': 1, 'x"y': 1 },
  ...[
    ['k', 64],
    ['k', 65],
    ['é', 64],
    ['é', 65],
    ['😀', 32],
    ['😀', 33],
  ].map(([letter, count]) => ({
    [letter.repeat(count)]: 1,
  })),
  { [`${'m'.repeat(63)}😀tail`]: 1, [`${'n'.repeat(62)}😀tail`]: 1 },
  // Not more than 64 elements in all
  { jobId: JOB, list: times(62, 1) },
  { jobId: JOB, list: times(63, 1) },
  { jobId: 'x', list: { a: { b: { c: [1, [2, times(57, 3)]] } } } },
  { jobId: 'x', list: { a: { b: { c: [1, [2, times(56, 3)]] } } } },
  { jobId: JOB, list: DEEP },
  { jobId: DEEP },
].map((args) => call(1, 'delegation.cancel', args));

const REQUEST = {
  action: 'read-only-review',
  checkout: { path: '/synthetic/repo' },
  constraints: [],
  criteria: ['one'],
  objective: 'Review',
  schemaVersion: 1,
  scope: { commit: 'HEAD', kind: 'commit' },
  taskCategory: 'general-review',
};
const qualify = (requested) => call(1, 'delegation.qualify', { request: requested });
const REQUESTS = [
  null,
  [],
  'x',
  {},
  REQUEST,
  without(REQUEST, 'action', 'objective', 'taskCategory'),
  ...[
    { extra: 1 },
    { action: 'x' },
    { action: 3 },
    { action: 'code-change' },
    { action: 'publish', scope: { kind: 'working-tree' } },
    ...[{}, { path: '' }, { path: 'x'.repeat(4097) }, { path: 'x' }, { more: 1, path: '/a' }, { path: '/a/../b' }].map(
      (checkout) => ({ checkout }),
    ),
    { checkout: { path: '/a\u0000b' } },
    { checkout: '/a' },
    ...[{}, null, { name: 'a\nb' }, { correlationId: 3, more: 1, name: '', sessionRef: 'x'.repeat(257) }].map(
      (about) => ({ client: about }),
    ),
    ...['x', times(13, 'x'), times(13, ''), ['', 3, 'x'.repeat(501), null], ['a\nb']].map((constraints) => ({
      constraints,
    })),
    { criteria: [] },
    { criteria: [' '] },
    ...['', ' ', 'x'.repeat(2001), '😀'.repeat(1000), '😀'.repeat(1001), 'a\u0000', 'a\ud800', 'a\u0085'].map(
      (objective) => ({ objective }),
    ),
    { retryOf: 'x' },
    { retryOf: JOB },
    { retryOf: null },
    ...[2, '1', null, true, 1.5].map((schemaVersion) => ({ schemaVersion })),
    { taskCategory: 'x' },
    ...[
      null,
      3,
      [],
      {},
      { kind: 'x' },
      { kind: 3 },
      { kind: 'commit' },
      { commit: 'HEAD' },
      { commit: '', kind: 'commit' },
      { commit: 'a b', kind: 'commit' },
      { commit: 'x'.repeat(256), kind: 'commit' },
      { commit: 'x'.repeat(257), kind: 'commit' },
      { commit: 3, kind: 'commit', more: 1 },
      { commit: '-x', kind: 'commit' },
      { base: 'x', commit: 'HEAD', kind: 'commit' },
      { kind: 'range' },
      { base: '-a', head: '-b', kind: 'range' },
      { base: '', head: 3, kind: 'range', x: 1 },
      { base: 'a', head: 'b~2^{commit}', kind: 'range' },
      { kind: 'working-tree' },
      { commit: 3, kind: 'working-tree', more: { a: [1] } },
    ].map((scope) => ({ scope })),
  ].map((changes) => ({ ...REQUEST, ...changes })),
].map(qualify);
const WRITTEN_REQUESTS = ['1.0', '1e0', '1e999', '-1e999'].map((version) =>
  textOf(qualify(REQUEST)).replace('"schemaVersion":1', `"schemaVersion":${version}`),
);

const CHOICE = { kind: 'choice', qualificationId: JOB, routeId: 'r', selectorVersion: 'v' };
const ABSTENTION = { kind: 'abstain', qualificationId: JOB, reason: 'task-unsuitable', selectorVersion: 'v' };
const start = (changes) =>
  call(1, 'delegation.start', { idempotencyKey: 'key-00000001', request: REQUEST, selection: CHOICE, ...changes });
const STARTS = [
  call(1, 'delegation.start', {}),
  ...['short', '', 'abc', 'x'.repeat(128), 'x'.repeat(129), 'has space 1', 3, '😀😀😀😀'].map((idempotencyKey) =>
    start({ idempotencyKey }),
  ),
  start({ more: 1 }),
  ...[
    null,
    'x',
    [],
    {},
    { kind: 'x' },
    { kind: null },
    { kind: 'choice' },
    { kind: 'abstain' },
    { qualificationId: JOB },
    ABSTENTION,
    { ...ABSTENTION, note: '' },
    { ...ABSTENTION, note: 'n'.repeat(501) },
    { ...ABSTENTION, note: 'a\nb' },
    { ...ABSTENTION, reason: 'x' },
    { ...ABSTENTION, routeId: 'x', selectorVersion: '' },
    ...[0, 1, 0.5, 1.1, -0.1, '1', null].map((confidence) => ({ ...CHOICE, confidence })),
    { ...CHOICE, rationale: [] },
    { ...CHOICE, rationale: ['', 'x'.repeat(301), 3, 'a', 'b', 'c', 'd', 'e', 'f'] },
    { ...CHOICE, rationale: times(9, 'x') },
    { ...CHOICE, rationale: ['a\nb'] },
    { ...CHOICE, routeId: '' },
    { ...CHOICE, routeId: 'x'.repeat(257) },
    { ...CHOICE, routeId: 'a\nb' },
    { ...CHOICE, selectorVersion: 'x'.repeat(129) },
    { ...CHOICE, note: 'x', qualificationId: 'x' },
  ].map((selection) => start({ selection })),
  textOf(start({ selection: { ...CHOICE, confidence: 7 } })).replace('"confidence":7', '"confidence":1e999'),
  start({ request: { ...REQUEST, checkout: { path: 'x' }, objective: ' ' } }),
  start({
    request: { ...REQUEST, checkout: { path: 'x' }, objective: ' ' },
    selection: { ...CHOICE, rationale: ['a\nb'], routeId: 'a\nb' },
  }),
  start({ request: { ...REQUEST, action: 'commit' } }),
  start({ request: { ...REQUEST, scope: { kind: 'working-tree' } } }),
  start({ request: { ...REQUEST, action: 'commit' }, selection: { ...CHOICE, routeId: 'a\nb' } }),
];

const VERIFICATION = { kind: 'verification', verdict: 'confirmed' };
const evaluate = (evaluation) => call(1, 'delegation.evaluate', { evaluation, jobId: JOB });
const EVALUATIONS = [
  call(1, 'delegation.evaluate', {}),
  ...[
    null,
    {},
    VERIFICATION,
    { kind: 'acceptance', verdict: 'accepted' },
    { author: 'operator', authorLabel: 'x', kind: 'x', verdict: 'x' },
    ...['', ' ', 'x'.repeat(2000), 'x'.repeat(2001), 'a\n\r\tb', 'a\u0000b', 'a\u0085b', 'a\ud800b', null].map(
      (note) => ({ ...VERIFICATION, note }),
    ),
    ...[[], [''], [' '], ['a\nb'], ['a\u0000'], ['x'.repeat(301), 3], times(12, 'x'), times(13, 'x')].map((checks) => ({
      ...VERIFICATION,
      checks,
    })),
    { ...VERIFICATION, checks: ['a\u0000'], note: 'a\u0000' },
  ].map(evaluate),
];

/** The store is missed last, so whatever is wrong with the arguments is told before. */
const CONTEXTS = [
  undefined,
  {},
  { checkoutPath: '/a' },
  { projectLabel: 'a' },
  { checkoutPaths: ['/a'] },
  { checkoutPaths: times(10, '/a') },
  // One scope, and a branch for each checkout
  { checkoutPath: '/a', projectLabel: 'a' },
  { checkoutPath: '/a', checkoutPaths: ['/a'] },
  { checkoutPaths: ['/a'], projectLabel: 'a' },
  { checkoutPath: '/a', checkoutPaths: ['/a'], projectLabel: 'a' },
  { branches: ['main'] },
  { branches: ['main'], projectLabel: 'a' },
  ...[['main'], ['main', 'main'], ['HEAD'], ['a b'], [' ']].map((branches) => ({ branches, checkoutPath: '/a' })),
  ...[['main'], ['main', 'other'], ['main', 'HEAD'], ['main', 'other', 'main']].map((branches) => ({
    branches,
    checkoutPaths: ['/a', '/b'],
  })),
  { branches: ['main', 'other'], checkoutPaths: ['/a', '/a/'] },
  { branches: ['main', 'main'], checkoutPaths: ['/a', '/a/'] },
  // Texts and lists
  ...['a', '', '/a\u0000b', '/', '/a\n', 3, null, ['/a'], 'x'.repeat(4096), `/${'x'.repeat(4096)}`].map(
    (checkoutPath) => ({
      checkoutPath,
    }),
  ),
  ...[[], [''], ['a'], [3, '', '/a'], '/a', times(11, '/a'), times(11, ''), times(10, `/${'文'.repeat(4095)}`)].map(
    (checkoutPaths) => ({ checkoutPaths }),
  ),
  ...[[], [''], [null], 'main', times(11, 'main'), ['x'.repeat(255)], ['x'.repeat(256)]].map((branches) => ({
    branches,
    checkoutPath: '/a',
  })),
  ...['', ' ', 'a/b', 'a\nb', 'a\u0000', 'x'.repeat(256), 'x'.repeat(257), '😀'.repeat(128), '😀'.repeat(129), 3].map(
    (projectLabel) => ({ projectLabel }),
  ),
  // Days
  ...[1, 3650, 0, 3651, 1.5, 0.5, -1, 4000.5, 2 ** 53, 1e300, '30', '', null, true, [30]].map((sinceDays) => ({
    projectLabel: 'a',
    sinceDays,
  })),
  // Names, and everything at once
  { checkout: '/a', checkoutPath: '/a' },
  { projectLabel: 'x'.repeat(257), sinceDays: 0, unknown: 1, checkoutPath: '', checkoutPaths: [], branches: [''] },
  { checkoutPath: '/a', list: times(63, 1) },
  { checkoutPath: '/a', list: times(62, 1) },
].map((args) => call(1, 'work.context', args));
const JOBS = [
  undefined,
  {},
  ...[1, 50, 0, 51, 1.5, 50.5, -1, '1', null, true, []].map((limit) => ({ limit })),
  ...[true, false, 1, 0, 'true', null, {}].map((liveOnly) => ({ liveOnly })),
  { limit: 1, liveOnly: true },
  { liveOnly: 1, limit: 0, states: ['lost'] },
].map((args) => call(1, 'delegation.list', args));
/** `1.0` is 1. What is no number has issues of its own. */
const NUMBERS = ['1.0', '1e1', '1e999', '-1e999', '-0'].flatMap((number) =>
  [call(1, 'work.context', { projectLabel: 'a', sinceDays: 7 }), call(1, 'delegation.list', { limit: 7 })].map(
    (asked) => textOf(asked).replace(':7}', `:${number}}`),
  ),
);
const STATUSES = [undefined, {}, { jobId: JOB }, { jobId: JOB.replace('2', 'B') }, { jobId: 3, more: 1 }].map((args) =>
  call(1, 'delegation.status', args),
);

const cancel = (id) => call(id, 'delegation.cancel', { jobId: JOB });
/** Refused without the engine. */
const incomplete = (id) => call(id, 'delegation.cancel', {});
const pinged = (id) => request(id, 'ping');
/** Each of these arrives at once. */
const TOGETHER = [
  [pinged(1), pinged(2), pinged(3)],
  [cancel(1), incomplete(2), call(3, 'nothing'), request(4, 'unknown'), request(5, 'initialize'), pinged(6)],
  [cancel(1), cancelled(1), pinged(2)],
  [cancel(1), cancelled('1'), pinged(2)],
  [cancel(1), cancelled(1, { reason: 4 }), pinged(2)],
  [cancel(1), cancelled(1, { reason: 'x' }), pinged(2)],
  [pinged(1), cancelled(1), pinged(2)],
  [request(1, 'tools/list'), cancelled(1), pinged(2)],
  [request(1, 'initialize', INITIALIZE), cancelled(1), pinged(2)],
  [incomplete(1), cancelled(1), pinged(2)],
  [call(1, 'delegation.list', {}), cancelled(1), pinged(2)],
  // It was answered before.
  [request(1, 'unknown'), cancelled(1), pinged(2)],
  [cancelled(1), pinged(1)],
  // Two with one identifier
  [cancel(1), cancel(1), pinged(1)],
  [cancel(1), cancel(1), cancelled(1), pinged(2)],
  ['no JSON', '', pinged(1), '{'],
];

/** A worker that somebody delegated to. */
const WORKER = [
  qualify(REQUEST),
  qualify({}),
  qualify({ ...REQUEST, action: 'commit', objective: ' ' }),
  start(),
  start({ selection: ABSTENTION }),
  start({ selection: { ...CHOICE, routeId: 'a\nb' } }),
  cancel(1),
  evaluate(VERIFICATION),
  call(1, 'delegation.status', { jobId: JOB }),
  call(1, 'delegation.list', { limit: 1, liveOnly: true }),
  call(1, 'work.context', { projectLabel: 'a' }),
];

/** What a client still asks for right before it leaves. */
const LAST = [
  request(0, 'initialize', INITIALIZE),
  call(1, 'delegation.list', {}),
  call(2, 'delegation.status', { jobId: JOB }),
  call(3, 'work.context', { projectLabel: 'a' }),
];

/** Each step is sent at once with a ping behind it, whose answer is left out. At the end the client leaves with `last`. */
const conversation = (steps, environment = {}, last = '') =>
  withHome(async (home) => {
    const server = connect(home, environment);
    const played = [];
    for (const [index, step] of steps.entries()) {
      const sent = [step].flat().map(textOf).join('\n');
      const id = `ping behind step ${index}`;
      const isPong = (answer) => JSON.parse(answer).id === id;
      const answers = await server.ask(`${sent}\n${textOf(request(id, 'ping'))}`, isPong);
      played.push([sent, answers.filter((answer) => !isPong(answer))]);
    }
    return { session: { environment, last, ...(await server.end(last)) }, steps: played };
  });

const alone = await conversation([
  ...LINES,
  ...CANCELS,
  ...REQUESTS,
  ...WRITTEN_REQUESTS,
  ...STARTS,
  ...EVALUATIONS,
  ...CONTEXTS,
  ...STATUSES,
  ...JOBS,
  ...NUMBERS,
]);
const [, listed] = alone.steps[1];
const { tools } = JSON.parse(listed[0]).result;
await Bun.write(path.join(import.meta.dir, '../../src/tools.json'), `${JSON.stringify(tools, null, 2)}\n`);
const sessions = [
  alone,
  await conversation(TOGETHER),
  await conversation(WORKER, { AI_USAGE_DELEGATION_DEPTH: '1' }),
  await conversation(WORKER, { AI_USAGE_DELEGATION_DEPTH: '' }),
  await conversation([], {}, `${LAST.map(textOf).join('\n')}\n`),
  await conversation([], { AI_USAGE_ROOT_DIR: 'relative' }),
  await conversation([], { AI_USAGE_ENGINE_STATE_DIR: 'relative' }),
  await conversation([], { HOME: '' }),
];
// One step on a line, so that a change shows where it is.
const texts = sessions.map(({ session, steps }) => {
  const lines = steps.map((step) => JSON.stringify(step)).join(',\n');
  return `{\n"session": ${JSON.stringify(session)},\n"steps": [\n${lines}\n]\n}`;
});
await Bun.write(path.join(import.meta.dir, 'protocol.json'), `[\n${texts.join(',\n')}\n]\n`);
