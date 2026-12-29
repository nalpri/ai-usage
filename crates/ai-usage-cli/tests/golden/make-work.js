/** Run the real CLI against synthetic stores and the control server. Run with Bun from the repository root. */
import { Database } from 'bun:sqlite';
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Effect } from 'effect';
import {
  initializeUsageStore,
  requestDelegationJob,
  transitionDelegationJob,
} from '../../../../packages/usage-store/src/testing.ts';
import { OTHER_UUID, REQUEST, SCOPE, UUID } from '../../../ai-usage-work/tests/golden/route-cases.js';
import { DATABASE, environmentOf, REFERENCE } from './report-stores.js';
import { STATUS } from './stand-in-engine.js';

const reference = REFERENCE.map((name) =>
  name.endsWith('/clock.ts') ? path.join(import.meta.dir, 'frozen.js') : name,
);
const vectors = (name) => Bun.file(path.join(import.meta.dir, '../../../ai-usage-work/tests/golden', name)).json();
const { sql, now } = (await vectors('attention.json')).find(({ name }) => name === 'linked');
const [[, qualification]] = await vectors('delegation-views.json');
const request = JSON.stringify(REQUEST);
const job = {
  accountScope: 'work',
  action: REQUEST.action,
  checkoutPath: REQUEST.checkout.path,
  context: 'professional',
  effort: 'high',
  executorHarness: 'claude-code',
  idempotencyKey: 'synthetic-key',
  jobId: OTHER_UUID,
  launchMarker: UUID,
  machineId: 'desk',
  modelRequested: 'Middle',
  poolId: 'pool',
  qualification,
  qualificationId: UUID,
  request: REQUEST,
  requestDigest: 'd'.repeat(64),
  requestedAt: now,
  retryOf: null,
  routeId: 'r',
  scope: SCOPE,
  selection: { kind: 'choice', qualificationId: UUID, routeId: 'r', selectorVersion: 'operator/ai-usage-cli' },
  selectionDigest: 'a'.repeat(64),
  state: 'requested',
  taskCategory: REQUEST.taskCategory,
};
const start = `delegation start --request request --qualification ${UUID} --key synthetic-key`;
const qualify = 'delegation qualify --request request';
const cancel = `delegation cancel ${OTHER_UUID}`;
const status = `delegation status ${OTHER_UUID}`;
const work = 'work context --checkout /fixture/repo';
const files = {
  request,
  broken: '{',
  invalid: '{"extra":"private"}',
  reserved: '{"action":"commit"}',
  tree: '{"scope":{"kind":"working-tree"}}',
};
const answers = [];
const home = await realpath(await mkdtemp(path.join(tmpdir(), 'cli-work-')));
const dbPath = path.join(home, DATABASE);
const env = {
  DYLD_LIBRARY_PATH: process.env.DYLD_LIBRARY_PATH,
  ...environmentOf(home, 'UTC'),
  AI_USAGE_VERIFICATION_CLOCK: `frozen:${Date.parse(now)}`,
};
const stores = { missing: null };
let store = 'missing';
const run = async (args, reply, source) => {
  const input = { ...env };
  if (reply) {
    input.CLI_ENGINE_FIXTURE = 'yes';
  }
  if (source === 'worker') {
    input.AI_USAGE_DELEGATION_DEPTH = '1';
  }
  let stdin = 'ignore';
  if (source === 'oversized') {
    stdin = new Uint8Array(65_537);
  }
  if (source === 'stdin') {
    stdin = new TextEncoder().encode(request);
  }
  const child = Bun.spawn([...reference, ...args], {
    cwd: home,
    env: input,
    stdin,
    stderr: 'pipe',
    stdout: 'pipe',
    timeout: 90_000,
  });
  const [code, stderr, stdout] = await Promise.all([child.exited, child.stderr.text(), child.stdout.text()]);
  if ((code !== 0 && code !== 1) || (store === 'linked' && code !== 0)) {
    throw new Error(`CLI exited ${code}: ${stderr}`);
  }
  return { code, stderr, stdout };
};
const compare = async (line, reply, source) => {
  for (const options of [[], ['--json']]) {
    if (reply) {
      await Bun.write(path.join(home, 'reply.json'), JSON.stringify(reply));
    }
    const args = [...line.split(' '), ...options];
    const { code, stderr, stdout } = await run(args, reply, source);
    const command = reply ? await Bun.file(path.join(home, 'asked.json')).json() : undefined;
    if (reply) {
      await rm(path.join(home, 'asked.json'));
    }
    const completion = reply === 'engine' ? await Bun.file(path.join(home, 'actual.json')).json() : reply;
    // The store allocates a fresh job id even when the engine refuses a start.
    const id = reply === 'engine' && completion.output.job?.jobId;
    const shown = id ? stdout.replaceAll(id, OTHER_UUID) : stdout;
    if (id) {
      completion.output.job.jobId = OTHER_UUID;
    }
    answers.push({
      args,
      code,
      stderr: stderr.replaceAll(home, '<home>'),
      stdout: shown.replaceAll(home, '<home>'),
      store,
      command,
      reply: completion,
      source,
    });
  }
};
const lines = async (...cases) => {
  for (const line of cases) {
    await compare(line);
  }
};
const success = (output) => ({ state: 'succeeded', output });
const version = STATUS.storeSchemaVersion;
try {
  for (const [file, body] of Object.entries(files)) {
    await Bun.write(path.join(home, file), body);
  }
  await lines(
    'delegation',
    'delegation evaluate',
    'delegation qualify',
    'delegation qualify --live',
    'delegation start',
    'delegation start --qualification bad',
    'delegation start --key short',
    start,
    `${start} --route r --abstain task-unsuitable`,
    `${start} --abstain task-unsuitable --confidence 0`,
    'delegation start --confidence 2',
    'delegation start --abstain tired',
    'delegation start --live',
    'delegation qualify --request',
    'delegation status',
    'delegation status one',
    `delegation cancel ${OTHER_UUID.toUpperCase()}`,
    `${status} --live`,
    'delegation cancel --json',
    ...['0', '01', '51', '1.2', ''].map((n) => `delegation list --limit ${n}`),
    'delegation list --all',
    'work',
    'work context',
    'work context --checkout',
    'work context --project-label x --project-label x',
    'work context --project-label x --since-days 1.5',
    'work context --project-label x --branch one',
    `${work} --project-label x`,
    `${work} --branch a --branch b`,
    `${work} --live`,
    `${work} --since-days 0`,
    `${work} --since-days 3651`,
    `${work} --branch HEAD`,
    'work context --project-label a/b',
    `${work} --branch a --checkout /fixture/repo --branch b`,
    `work context${' --checkout .'.repeat(11)}`,
    'delegation start -h',
    ...['missing', 'broken', 'invalid', 'reserved', 'tree', '.'].map((name) => `delegation qualify --request ${name}`),
    'delegation list --limit 50',
    'delegation list --limit 1 --limit 0',
    'delegation start --key invalid!',
    'delegation start --confidence NaN',
    qualify,
    cancel,
    `${start} --route r`,
    status,
    'delegation list',
    work,
  );
  for (const source of ['stdin', 'oversized', 'worker']) {
    await compare('delegation qualify --request -', undefined, source);
    await compare(`${start.replace('request request', 'request -')} --abstain keep-with-caller`, undefined, source);
  }
  await Bun.write(path.join(home, 'large'), new Uint8Array(65_537));
  await compare('delegation qualify --request large', undefined, 'file');
  await mkdir(path.dirname(dbPath), { recursive: true, mode: 0o700 });
  await Effect.runPromise(initializeUsageStore({ dbPath }));
  const change = (statements) => {
    const db = new Database(dbPath);
    try {
      for (const statement of statements) {
        db.run(statement);
      }
    } finally {
      db.close();
    }
  };
  for (const v of [version - 1, version + 1, version]) {
    store = String(v);
    stores[store] = { version: v, statements: [] };
    change([`PRAGMA user_version=${v}`]);
    await lines(status, 'delegation list', work);
  }
  await lines('delegation list --live', 'work context --checkout . --since-days 0x10');
  change(sql);
  const write = (row) =>
    Effect.runPromise(requestDelegationJob({ dbPath, job: row, limits: { maxAttempts: 2, maxConcurrent: 2 } }));
  await write(job);
  await Effect.runPromise(
    transitionDelegationJob({
      dbPath,
      jobId: OTHER_UUID,
      at: now,
      patch: {
        state: 'finished',
        endedAt: now,
        exitCode: 0,
        nativeSessionId: 'worker',
        startedAt: now,
        result: {
          kind: 'review',
          excerpt: null,
          review: {
            checks: [],
            coverage: { notReviewed: [], reviewed: 'Everything.' },
            findings: [{ detail: 'Lock released twice.', evidence: [], severity: 'major', title: 'Double release' }],
            limits: [],
            summary: 'One major finding.',
          },
        },
      },
    }),
  );
  await write({ ...job, idempotencyKey: 'second-key', jobId: UUID, launchMarker: OTHER_UUID });
  const db = new Database(dbPath);
  const columns = db.query("SELECT name FROM pragma_table_info('delegation_jobs') ORDER BY cid").all();
  const values = columns.map(({ name }) => `quote("${name}")`).join(" || ',' || ");
  const jobs = db
    .query(`SELECT ${values} AS row FROM delegation_jobs`)
    .all()
    .map(({ row }) => `INSERT INTO delegation_jobs VALUES (${row})`);
  db.close();
  store = 'linked';
  stores[store] = { statements: [...sql, ...jobs], version };
  await lines(
    work,
    `${work} --branch feature/XYZ-42/detail`,
    `${work} --checkout /fixture/other --branch main --branch missing`,
    'work context --project-label repo --since-days 3650',
    status,
    `delegation status ${UUID}`,
    'delegation list',
    'delegation list --live',
    'delegation list --limit 1',
  );
  const damage = "UPDATE delegation_jobs SET request_json='{}'";
  change([damage]);
  store = 'damaged';
  stores[store] = { statements: [...sql, ...jobs, damage], version };
  await lines('delegation list', status);

  await compare(qualify, success({ kind: 'delegation-qualification', qualification }));
  await compare(
    `${qualify} --simulation`,
    success({ kind: 'delegation-qualification', qualification: { ...qualification, extra: true } }),
  );
  for (const [choice, reused] of [
    ['--route r', false],
    ['--route r --selector-version v2 --confidence 0.6', true],
    ['--abstain task-unsuitable', false],
  ]) {
    await compare(
      `${start} ${choice}`,
      success({
        kind: 'delegation-start',
        job: { jobId: OTHER_UUID, reused, state: choice.startsWith('--route') ? 'requested' : 'abstained' },
        refusal: null,
      }),
    );
  }
  await compare(
    `${start} --route r`,
    success({ kind: 'delegation-start', job: null, refusal: { reason: 'pool-busy', message: 'Busy.' } }),
  );
  await compare(
    cancel,
    success({ kind: 'delegation-cancel', jobId: OTHER_UUID, result: 'already-ended', state: 'finished' }),
  );
  await compare(cancel, 'engine');
  await compare(qualify, 'engine');
  await compare(`${start} --route r`, 'engine');
  for (const code of ['engine-busy', 'command-rejected', 'command-failed', 'aborted', 'transport-failed']) {
    await compare(cancel, { state: 'failed', error: { code, message: 'Private engine detail.' } });
  }
  await Bun.write(path.join(import.meta.dir, 'work.json'), `${JSON.stringify({ now, files, stores, answers })}\n`);
  console.log(answers.length, 'answers');
} finally {
  await rm(home, { recursive: true, force: true });
}
