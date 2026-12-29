/**
 * Writes `work-commands.json`, one item per line, from the TypeScript application:
 * `bun crates/ai-usage-web/tests/golden/work-commands.js`.
 *
 * It holds what the handler of `/rpc` makes of a command about a task: what it hands to the engine, or what it says is
 * wrong with the command. Then what it answers when the engine did it, when it did not, and when it told nothing. The
 * client of the engine is the one of the application and what it hears is played.
 */
import path from 'node:path';

import { clientOf } from './engine.js';
import { inOrpc, telling, withoutOrpc } from './orpc.js';

const root = path.resolve(import.meta.dir, '../../../..');
const load = (file) => import(path.join(root, file));
const [{ createWebRpcHttpHandler }, { bindLiveWorkThreadPorts, executeWorkThreadCommandForServer }] = await Promise.all(
  [load('apps/web/src/lib/server/rpc/handler.server.ts'), load('apps/web/src/server/work-threads.server.ts')],
);

const ORIGIN = 'http://127.0.0.1:3000';
const commandId = '10000000-0000-4000-8000-000000000001';
const threadId = '10000000-0000-4000-8000-000000000002';
const otherId = '10000000-0000-4000-8000-000000000003';
const JIRA = 'jira:default/SHOP-12';
const SESSION = 'session:desk/codex/one';
const BRANCH = 'branch:github.example/synthetic/shop@topic/one';
const PULL_REQUEST = 'github.example/synthetic/shop#14';
const DONE = { applied: true, followRevision: 2, ok: true, threadId };

/** One of each, with no more than it needs. */
const COMMANDS = {
  combine: {
    commandId,
    op: 'combine',
    participants: [
      { expectedRevision: 1, threadId },
      { expectedRevision: 7, threadId: otherId },
    ],
    threadId,
    ticketKey: JIRA,
  },
  create: { commandId, op: 'create', title: 'Prevent duplicate payments' },
  'detach-link': { commandId, linkId: otherId, op: 'detach-link', threadId },
  'detach-session': { commandId, key: SESSION, op: 'detach-session', threadId },
  'dismiss-intake': { commandId, dismissed: true, key: JIRA, op: 'dismiss-intake' },
  link: { commandId, key: PULL_REQUEST, kind: 'pull-request', op: 'link', threadId },
  rename: { commandId, op: 'rename', threadId, title: 'Another name' },
  separate: { commandId, expectedRevision: 3, op: 'separate', threadId },
  'set-follow-state': { commandId, expectedRevision: 1, op: 'set-follow-state', threadId, to: 'following' },
  'set-note': { commandId, op: 'set-note', threadId },
};
const WAITING = { to: 'waiting', waitingFor: 'The words of the team' };
const waitingOn = { kind: 'pull-request-review', linkKey: PULL_REQUEST, since: '2026-07-15T10:00:00.000Z' };
const participants = (count) =>
  Array.from({ length: count }, (_, index) => ({
    expectedRevision: 1,
    threadId: index === 0 ? threadId : `20000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
  }));
const links = (count) =>
  Array.from({ length: count }, (_, index) => ({ key: `${PULL_REQUEST}${index}`, kind: 'pull-request' }));
/** What is no text of a member that needs one. */
const NO_TEXTS = [null, 7, [], '', ' \n\u{a0}\u{feff}'];

/** The members of a command that are said otherwise. One that is undefined is left out. */
const CHANGES = {
  combine: [
    ...[0, 1, 2, 8, 9].map((count) => ({ participants: participants(count) })),
    { participants: null },
    { participants: {} },
    { participants: undefined },
    { participants: [7, { expectedRevision: 1, threadId }] },
    { participants: [{ expectedRevision: 1, threadId }, { expectedRevision: 0, more: 1, threadId: 'x' }, 7] },
    { participants: [...participants(1), ...participants(1)] },
    { participants: participants(3).slice(1) },
    { ticketKey: 'SHOP-12' },
    { ticketKey: BRANCH },
    { ticketKey: null },
    { participants: participants(1), ticketKey: ' ' },
    { participants: participants(3).slice(1), threadId: 'x' },
  ],
  create: [
    { intent: 'review', links: links(1), objective: 'An objective', projectLabel: 'shop' },
    { intent: null, links: null, objective: null, projectLabel: null },
    { intent: 'none' },
    { intent: 7 },
    { links: [] },
    { links: links(64) },
    { links: links(65) },
    { links: 'x' },
    {
      links: [
        { key: JIRA, kind: 'jira-issue' },
        { key: SESSION, kind: 'session' },
        { key: BRANCH, kind: 'branch' },
      ],
    },
    { links: [{ key: JIRA, kind: 'branch' }, 7] },
    { links: [...links(1), { key: ' ', kind: 'none', more: 1 }] },
    { links: [{ kind: 'branch' }] },
    { links: [null] },
    ...NO_TEXTS.map((title) => ({ title })),
    ...NO_TEXTS.map((objective) => ({ objective })),
    { title: undefined },
    { title: '😀'.repeat(100) },
    { title: `${'😀'.repeat(100)}.` },
    { title: ' '.repeat(201) },
    { objective: 'é'.repeat(512) },
    { objective: 'é'.repeat(513) },
    { projectLabel: 'é'.repeat(200) },
    { projectLabel: 'é'.repeat(201) },
    { intent: 'none', links: 7, more: null, objective: 7, projectLabel: 7, title: 7 },
  ],
  'detach-link': [{ linkId: 'x' }, { linkId: undefined, threadId: otherId.toUpperCase().replaceAll('0', 'A') }],
  'detach-session': [{ key: PULL_REQUEST }, { key: 7 }, { key: '' }, { key: `session:desk/codex/${'x'.repeat(640)}` }],
  'dismiss-intake': [
    { dismissed: false },
    { dismissed: 1 },
    { dismissed: null, key: undefined },
    { key: SESSION },
    { threadId },
  ],
  link: [
    { key: BRANCH, kind: 'branch' },
    { key: SESSION, kind: 'session' },
    { key: JIRA, kind: 'jira-issue' },
    { key: JIRA },
    { kind: 'none' },
    { kind: 7 },
    { key: `branch:github.example/synthetic/shop@${'x'.repeat(603)}`, kind: 'branch' },
    { key: `branch:github.example/synthetic/shop@${'x'.repeat(604)}`, kind: 'branch' },
    { key: `${PULL_REQUEST}\u{2028}` },
    { key: ' ' },
    { key: ' '.repeat(641) },
    { key: JIRA, more: 1 },
  ],
  rename: [
    { commandId: undefined, threadId: undefined, title: undefined },
    { commandId: 7, threadId: null },
    { commandId: commandId.replaceAll('0', 'A') },
    { commandId: `${commandId}\n` },
    { commandId: '' },
    { more: 1, other: {}, title: 7 },
    { title: undefined, zero: 0 },
    { title: '  Spaces around it  ' },
    { title: '\u{85}' },
    { title: 'a\u{0}b' },
  ],
  separate: [0, 1.5, 0.5, -3, '3', null, undefined, 2 ** 53 - 1, 2 ** 53, 1e300].map((expectedRevision) => ({
    expectedRevision,
  })),
  'set-follow-state': [
    WAITING,
    { to: 'waiting' },
    { to: 'waiting', waitingFor: null, waitingOn: null },
    { ...WAITING, waitingOn },
    { ...WAITING, waitingOn: { ...waitingOn, since: '2026-07-15T12:00:00+02:00' } },
    { ...WAITING, waitingOn: { ...waitingOn, since: '2026-07-15' } },
    { ...WAITING, waitingOn: { ...waitingOn, since: 'yesterday' } },
    { ...WAITING, waitingOn: { ...waitingOn, more: 1 } },
    { ...WAITING, waitingOn: { ...waitingOn, kind: 'none' } },
    { ...WAITING, waitingOn: { ...waitingOn, linkKey: 'any text' } },
    { ...WAITING, waitingOn: { ...waitingOn, linkKey: ' ' } },
    { ...WAITING, waitingOn: {} },
    { ...WAITING, waitingOn: 7 },
    { waitingFor: 'x' },
    { waitingOn },
    { reason: 'x', waitingFor: null, waitingOn: null },
    { to: 'done', waitingFor: 'x', waitingOn: 7 },
    { acknowledgedRemainders: ['The branch', 'The issue'], reason: 'Enough', to: 'done' },
    { acknowledgedRemainders: null, reason: null, to: 'done' },
    { acknowledgedRemainders: Array.from({ length: 16 }, () => 'x'), to: 'done' },
    { acknowledgedRemainders: Array.from({ length: 17 }, () => 7), to: 'done' },
    { acknowledgedRemainders: ['x', '', 7], to: 'done' },
    { acknowledgedRemainders: 'x', to: 'done' },
    { acknowledgedRemainders: ['x'.repeat(513)] },
    { expectedRevision: 0.5, reason: ' ', to: 'none', waitingFor: 'x'.repeat(257) },
    { expectedRevision: undefined, to: undefined },
    { ...WAITING, waitingFor: 'x'.repeat(256) },
    { reason: 'x'.repeat(513), to: null },
  ],
  'set-note': [
    { note: null },
    { note: 'Two\nlines' },
    { note: 'é'.repeat(2000) },
    { note: 'é'.repeat(2001) },
    ...NO_TEXTS.slice(1).map((note) => ({ note })),
  ],
};
/** Members that no command has, in a text: an object of JavaScript puts the names that are indexes first by itself. */
const UNKNOWN = '"extra":true,"12":true,"2":true';
const BODIES = [
  ...Object.entries(COMMANDS).flatMap(([op, command]) => [
    JSON.stringify(command),
    ...CHANGES[op].map((change) => JSON.stringify({ ...command, ...change })),
  ]),
  '',
  'null',
  '[]',
  '7',
  '"rename"',
  '{}',
  '{"op":"none"}',
  '{"op":7,"title":"x"}',
  '{"op":["rename"]}',
  '{"op":"Rename"}',
  JSON.stringify(COMMANDS.separate).replace(':3', ':1e999'),
  JSON.stringify(COMMANDS.separate).replace(':3', ':-1e999'),
  JSON.stringify(COMMANDS.combine).replace(':7', ':-1e999'),
  JSON.stringify(COMMANDS.create).replace('}', `,${UNKNOWN}}`),
  JSON.stringify(COMMANDS.combine).replace(':7', `:7,${UNKNOWN}`),
  JSON.stringify(COMMANDS.separate).replace(':3', ':3.0'),
];

const output = (result) => ({ output: { kind: 'work-thread', result } });
const refusal = (failure, message, currentRevision) => output({ currentRevision, failure, message, ok: false });
/** One that is not there is waited for, so it has no place here. */
const ENGINES = {
  'an engine that did it': output(DONE),
  'an engine that did it before': output({ ...DONE, applied: false }),
  'an engine that did it without a task': output({ ...DONE, threadId: null }),
  'an engine that refuses it': refusal('not-found', 'This task does not exist on this machine.', null),
  'an engine that knows a later revision': refusal('revision-conflict', '“'.repeat(80), 9),
  'an engine that says something else': output({ kind: 'other', ok: true }),
  'an engine that answers without a result': { output: { kind: 'none' } },
  'an engine of another store': { isOfAnotherStore: true },
  'an engine whose answer is none': { isUnreadable: true },
  'an engine that takes no command now': { refusal: 'engine-busy' },
  'an engine that fails at it': { code: 'command-failed' },
  'an engine that is about to stop': { status: { readiness: 'stopping' } },
  'an engine of another version of the store': { status: { storeSchemaVersion: 6 } },
};

const answered = telling(async (engine, body, commands) => {
  const ports = bindLiveWorkThreadPorts('/no-store.sqlite', () => Promise.resolve(clientOf(engine, commands)));
  const command = (input) => executeWorkThreadCommandForServer(input, { ports });
  const handler = createWebRpcHttpHandler({
    // The router takes the skills apart when it is made.
    createDependencies: () => Promise.resolve({ report: {}, session: {}, skills: {}, workThreads: { command } }),
  });
  const request = inOrpc(ORIGIN, '/workThreads/command', body);
  // As a page of this server sends it.
  request.headers.set('origin', ORIGIN);
  const response = await handler(request);
  return { answer: await withoutOrpc(response), status: response.status };
});

// The causes of the refusals go to the output of a server.
console.error = () => undefined;
/** With its members in one order. */
const sorted = (value) =>
  Object.fromEntries(Object.entries(value).toSorted(([one], [other]) => one.localeCompare(other)));
const questions = [];
for (const body of BODIES) {
  const commands = [];
  const { answer, ...told } = await answered(ENGINES['an engine that did it'], body, commands);
  const [command] = commands;
  if (command === undefined) {
    questions.push({ body, answer, ...told });
    continue;
  }
  // The answer to all that is a command is the same one, and many go to the engine as they are.
  if (told.status !== 200 || JSON.stringify(sorted(answer)) !== JSON.stringify(sorted(DONE))) {
    throw new Error(`${body} was answered with ${JSON.stringify(answer)}`);
  }
  const asked = JSON.parse(body);
  // A number can be written in another way.
  const isAsAsked =
    JSON.stringify(asked) === body && JSON.stringify(sorted(command.input)) === JSON.stringify(sorted(asked));
  questions.push({ body, ...(isAsAsked ? {} : { input: command.input }) });
}
const engines = [];
for (const [name, engine] of Object.entries(ENGINES)) {
  const commands = [];
  const told = await answered(engine, JSON.stringify(COMMANDS.rename), commands);
  engines.push({ name, engine, isAsked: commands.length === 1, ...told });
}
const lines = (items) => `[\n${items.map((item) => JSON.stringify(item)).join(',\n')}\n]`;
await Bun.write(
  path.join(import.meta.dir, 'work-commands.json'),
  `{\n"questions": ${lines(questions)},\n"engines": ${lines(engines)}\n}\n`,
);
console.log(`${questions.length} questions, ${engines.length} engines`);
