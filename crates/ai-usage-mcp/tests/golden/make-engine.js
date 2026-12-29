/**
 * Writes what the MCP server of the TypeScript application asks of the engine, and what it makes of the answers, for the
 * Rust one to do the same: `bun crates/ai-usage-mcp/tests/golden/make-engine.js`.
 *
 * `engine.json` holds one conversation with a server, and the engine that it finds. Each case says what the engine is like:
 * the members of its `rendezvous` file and of its `status` that are not the usual ones, the `result` it gives for a command
 * and the `completion` it tells later. Then come the call, the `command` that the engine was given, if any, and the answer.
 * `<command>` stands for the identifier of the command. A `client` introduced itself by that name before the call.
 *
 * The engine only stands in for one. It reads no history and writes no store. Synthetic data only, in a home made for the
 * run and removed after it.
 */
import { randomBytes } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { call, connect, INITIALIZE, request, root, textOf, withHome } from './typescript-server.js';

const load = (file) => import(path.join(root, file));
const [server, { publishUsageEngineRendezvous }, contracts, { createUsageEngineBearerToken, usageEngineTargetIdFor }] =
  await Promise.all([
    load('apps/usage-engine/src/control-server.ts'),
    load('apps/usage-engine/src/rendezvous-file.ts'),
    load('packages/usage-engine-control/src/contracts.ts'),
    load('packages/usage-engine-control/src/rendezvous.ts'),
  ]);
const { fixtureInstanceId: instanceId, fixtureStatus } = await load(
  'packages/usage-engine-control/src/test-fixtures.ts',
);
const { USAGE_STORE_SCHEMA_VERSION } = await load('packages/usage-store/src/reader.ts');
const protocolVersion = contracts.USAGE_ENGINE_PROTOCOL_VERSION;

const NOW = '2026-10-25T10:00:00.000Z';
const JOB = '11111111-2222-4333-8444-555555555555';
const STATUS = { ...fixtureStatus(), storeSchemaVersion: USAGE_STORE_SCHEMA_VERSION };
/** Nothing of it may reach a client. */
const MESSAGE = 'It broke at /synthetic/home/.config.';

const taken = { admission: 'accepted', commandId: '<command>', instanceId, ok: true, protocolVersion };
const refused = (code) => ({
  commandId: '<command>',
  error: { code, message: MESSAGE },
  instanceId,
  ok: false,
  protocolVersion,
});
const succeeded = (command, output) => ({
  command,
  commandId: '<command>',
  completedAt: NOW,
  output,
  state: 'succeeded',
});
const failed = (command, code) => ({
  command,
  commandId: '<command>',
  completedAt: NOW,
  error: { code, message: MESSAGE },
  state: 'failed',
});

const ROUTE = {
  accountScope: 'personal',
  admissible: true,
  advantages: ['Declared recommended for correctness.'],
  blockers: [],
  context: 'personal',
  effort: 'high',
  exclusions: [],
  harness: 'claude-code',
  identity: null,
  label: 'Claude personal é😀',
  limits: [],
  liveJobsInPool: 0,
  missing: [],
  model: 'claude-opus-4-1',
  orderHint: 0,
  poolId: 'machine/claude-code/personal',
  provider: 'anthropic',
  quota: [],
  requirements: { identityEvidence: 'declared', maxAttempts: 2, maxConcurrent: 1, reservePercent: 20 },
  routeId: 'route-a',
};
/** The engine tells what it checks itself first, and the rest behind it. */
const QUALIFICATION = {
  outcome: 'routes-available',
  qualificationId: JOB,
  schemaVersion: 1,
  admissibleRouteIds: ['route-a'],
  appliedRules: [],
  assumptions: [],
  checkout: { admittedBy: '/synthetic', path: '/synthetic/repo', projectLabel: 'repo' },
  checkoutFacts: null,
  omittedRoutes: 0,
  purpose: 'delegation',
  qualifiedAt: NOW,
  refusal: null,
  request: { action: 'read-only-review', digest: 'd'.repeat(64), taskCategory: 'correctness' },
  routes: [ROUTE],
  scope: {
    base: 'first-parent',
    baseRef: null,
    baseSha: 'b'.repeat(40),
    commitCount: 1,
    headRef: 'HEAD',
    headSha: 'a'.repeat(40),
    kind: 'commit',
  },
  validUntil: '2026-10-25T10:10:00.000Z',
  versions: {
    catalogRevision: '0123456789abcdef',
    policyRevision: 'fedcba9876543210',
    qualifier: 'delegation-qualifier/1',
    selectorContract: 'delegation-selection/1',
  },
};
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
const FULL_REQUEST = {
  ...REQUEST,
  client: { correlationId: 'c', name: 'n', sessionRef: 's' },
  constraints: [' first ', 'second line é😀'],
  retryOf: JOB,
  scope: { base: 'main', head: 'topic', kind: 'range' },
};
const CHOICE = { kind: 'choice', qualificationId: JOB, routeId: 'route-a', selectorVersion: 'v' };
const ABSTENTION = { kind: 'abstain', qualificationId: JOB, reason: 'task-unsuitable', selectorVersion: 'v' };

const qualify = (asked = REQUEST) => call(1, 'delegation.qualify', { request: asked });
const start = (changes) =>
  call(1, 'delegation.start', { idempotencyKey: 'key-00000001', request: REQUEST, selection: CHOICE, ...changes });
const cancel = call(1, 'delegation.cancel', { jobId: JOB });
const evaluate = (evaluation, more) => call(1, 'delegation.evaluate', { evaluation, jobId: JOB }, more);

const qualified = (changes) =>
  succeeded('qualify-delegation', {
    kind: 'delegation-qualification',
    qualification: { ...QUALIFICATION, ...changes },
  });
const started = (answer) =>
  succeeded('start-delegation', { job: null, kind: 'delegation-start', refusal: null, ...answer });
const stopped = (result, state) =>
  succeeded('cancel-delegation', { jobId: JOB, kind: 'delegation-cancel', result, state });
const recorded = (answer) =>
  succeeded('record-delegation-evaluation', {
    evaluationId: null,
    kind: 'delegation-evaluation',
    refusal: null,
    ...answer,
  });

const CONFIRMED = { kind: 'verification', verdict: 'confirmed' };
const IS_RECORDED = recorded({ evaluationId: JOB });
const IS_STOPPING = stopped('cancelling', 'running');
const named = (name) => ({ _meta: { 'io.modelcontextprotocol/clientInfo': { name, version: '1' } } });

const CASES = [
  // What an engine answers
  ['routes for a request', { completion: qualified() }, qualify()],
  [
    'no route for a request that says everything',
    {
      completion: qualified({
        admissibleRouteIds: [],
        outcome: 'no-admissible-route',
        routes: [{ ...ROUTE, admissible: false, blockers: ['authorization'], orderHint: null }],
      }),
    },
    qualify(FULL_REQUEST),
  ],
  [
    'a request that is refused',
    {
      completion: qualified({
        admissibleRouteIds: [],
        outcome: 'refused',
        refusal: { message: 'It is not here.', reason: 'checkout-unavailable' },
        routes: [],
      }),
    },
    qualify(),
  ],
  // The rest of it is for the server to check.
  ...[
    ['a qualification without its routes', { admissibleRouteIds: undefined, routes: undefined }],
    ['a qualification of a route that nobody described', { admissibleRouteIds: ['route-b'] }],
    ['a qualification that has routes and none', { admissibleRouteIds: [], routes: [] }],
    ['a qualification that is refused without a reason', { admissibleRouteIds: [], outcome: 'refused', routes: [] }],
    ['a qualification with a member of a later version', { later: true }],
    ['a qualification with a date that is none', { validUntil: 'soon' }],
    ['a qualification for something else', { purpose: 'simulation' }],
  ].map(([about, changes]) => [about, { completion: qualified(changes) }, qualify()]),
  ['a new job', { completion: started({ job: { jobId: JOB, reused: false, state: 'starting' } }) }, start()],
  [
    'the job of an earlier call',
    { completion: started({ job: { jobId: JOB, reused: true, state: 'finished' } }) },
    start({
      request: FULL_REQUEST,
      selection: { ...CHOICE, confidence: 0.5, rationale: ['It is quick.', 'It is free.'] },
    }),
  ],
  [
    'no job',
    { completion: started({ refusal: { message: 'Another one runs.', reason: 'pool-busy' } }) },
    start({ selection: { ...ABSTENTION, note: 'I do it.' } }),
  ],
  ['a job that is stopped', { completion: IS_STOPPING }, cancel],
  ['a job that ended', { completion: stopped('already-ended', 'finished') }, cancel],
  ['a job that nobody knows', { completion: stopped('not-found', null) }, cancel],
  ['an evaluation', { completion: IS_RECORDED }, evaluate(CONFIRMED)],
  [
    'an evaluation that is refused',
    { completion: recorded({ refusal: { message: 'It still runs.', reason: 'not-ended' } }) },
    evaluate({ checks: ['read it', 'ran it'], kind: 'verification', note: 'a\n b\t', verdict: 'refuted' }),
  ],
  // Who evaluates
  ['a client that says its name', { client: 'first', completion: IS_RECORDED }, evaluate(CONFIRMED)],
  ['a client that says it with the call', { completion: IS_RECORDED }, evaluate(CONFIRMED, named('second'))],
  ['a client that says none with the call', { completion: IS_RECORDED }, evaluate(CONFIRMED, named(3))],
  ['a client without a name', { client: '', completion: IS_RECORDED }, evaluate(CONFIRMED)],
  ['a client with a long name', { client: 'é'.repeat(120), completion: IS_RECORDED }, evaluate(CONFIRMED)],
  ['a client with a name that is too long', { client: 'x'.repeat(241), completion: IS_RECORDED }, evaluate(CONFIRMED)],
  [
    'a longer one, in longer letters',
    { client: `${'x'.repeat(239)}${'😀'.repeat(9)}`, completion: IS_RECORDED },
    evaluate(CONFIRMED),
  ],
  ['a short name with the call', { completion: IS_RECORDED }, evaluate(CONFIRMED, named('second'))],
  ['a name with the call that is too long', { completion: IS_RECORDED }, evaluate(CONFIRMED, named('é'.repeat(121)))],
  // What goes wrong
  ...[
    'aborted',
    'authentication-failed',
    'command-failed',
    'command-rejected',
    'engine-busy',
    'engine-unavailable',
    'invalid-response',
    'merge-invalid-input',
    'merge-invalid-json',
    'merge-self-merge',
    'merge-store-failed',
    'preview-stale',
    'project-groups-stale',
    'protocol-mismatch',
    'request-too-large',
    'response-too-large',
    'timeout',
    'transport-failed',
  ].flatMap((code) => [
    [`a command that is refused: ${code}`, { result: refused(code) }, cancel],
    [`a command that fails: ${code}`, { completion: failed('cancel-delegation', code) }, cancel],
  ]),
  ['the answer to another command', { completion: IS_RECORDED }, cancel],
  ['a request that fails', { completion: failed('qualify-delegation', 'command-failed') }, qualify()],
  ['a job that fails', { completion: failed('start-delegation', 'command-failed') }, start()],
  [
    'an evaluation that fails',
    { client: 'last', completion: failed('record-delegation-evaluation', 'command-failed') },
    evaluate(CONFIRMED),
  ],
  ['an engine that starts', { completion: IS_STOPPING, status: { readiness: 'starting' } }, cancel],
  [
    'an engine that is degraded',
    { completion: IS_STOPPING, status: { degradedReason: { code: 'x' }, readiness: 'degraded' } },
    cancel,
  ],
  ['an engine with another store', { completion: IS_STOPPING, status: { storeSchemaVersion: 4 } }, cancel],
  // What its file says
  ['the engine of another store', { rendezvous: { targetId: 'a'.repeat(64) } }, cancel],
  ['an engine that is gone', { rendezvous: { port: 1 } }, cancel],
  ['an engine of another version', { rendezvous: { protocolVersion: 4 } }, cancel],
  ['a file that says nothing', { rendezvous: { port: 'here' } }, cancel],
];

/** The engine that the server finds in this home. It answers as the case says that is `current`. */
const startEngine = async (home) => {
  const events = [];
  let hasEnded = false;
  let sequence = 0;
  let wake = () => undefined;
  const engine = { command: null, current: {} };
  const known = (answer, commandId) => JSON.parse(JSON.stringify(answer).replaceAll('<command>', commandId));
  const runtime = {
    cancelCommand: (commandId) =>
      Promise.resolve({ commandId, disposition: 'already-completed', instanceId, protocolVersion }),
    async *changes() {
      while (!hasEnded) {
        while (events.length > 0) {
          yield events.shift();
        }
        await new Promise((resolve) => {
          wake = resolve;
        });
      }
    },
    executeCommand: (command, commandId) => {
      engine.command = command;
      const { completion, result } = engine.current;
      if (completion !== null) {
        sequence += 1;
        const eventId = `completion:${sequence}`;
        events.push({
          completion: known(completion, commandId),
          event: 'command-completed',
          eventId,
          instanceId,
          sequence,
        });
        setTimeout(() => wake(), 0);
      }
      return Promise.resolve(known(result, commandId));
    },
    status: () => Promise.resolve({ ...STATUS, ...engine.current.status }),
  };
  const token = createUsageEngineBearerToken(randomBytes(32).toString('hex'));
  const control = await server.startUsageEngineControlServer({ runtime, token });
  const stateDirectory = path.join(home, '.config/ai-usage/engine');
  const targetId = usageEngineTargetIdFor({
    configCwd: path.join(home, 'installation'),
    databasePath: path.join(home, '.config/ai-usage/usage-store.sqlite'),
  });
  await publishUsageEngineRendezvous({ instanceId, port: control.port, stateDirectory, targetId, token });
  const file = path.join(stateDirectory, 'rendezvous.json');
  const document = await Bun.file(file).json();
  engine.publish = (changes) => writeFile(file, JSON.stringify({ ...document, ...changes }));
  engine.stop = async () => {
    // The server waits for the last event before it stops.
    hasEnded = true;
    wake();
    await control.dispose();
  };
  return engine;
};

const record = async (home) => {
  const engine = await startEngine(home);
  const client = connect(home, { AI_USAGE_ROOT_DIR: path.join(home, 'installation') });
  const cases = [];
  for (const [about, given, asked] of CASES) {
    const current = { completion: null, rendezvous: {}, result: taken, status: {}, ...given };
    Object.assign(engine, { command: null, current });
    await engine.publish(current.rendezvous);
    if (given.client !== undefined) {
      const clientInfo = { name: given.client, version: '1' };
      await client.ask(textOf(request(0, 'initialize', { ...INITIALIZE, clientInfo })), () => true);
    }
    const [answer, ...others] = await client.ask(textOf(asked), () => true);
    if (others.length > 0) {
      throw new Error(`${about}: the server went on with ${others}`);
    }
    cases.push({ about, ...current, call: textOf(asked), command: engine.command, answer });
  }
  const { code, errors } = await client.end();
  if (code !== 0 || errors !== '') {
    throw new Error(`The server ended with ${code}: ${errors}`);
  }
  await engine.stop();
  return cases;
};

const cases = (await withHome(record)).map((given) => JSON.stringify(given));
await Bun.write(
  path.join(import.meta.dir, 'engine.json'),
  `{\n"status": ${JSON.stringify(STATUS)},\n"cases": [\n${cases.join(',\n')}\n]\n}\n`,
);
