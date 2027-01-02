/**
 * Writes what the MCP server of the TypeScript application answers from a store, for the Rust one to answer the same:
 * `bun crates/ai-usage-mcp/tests/golden/make-reads.js`.
 *
 * `reads.json` holds one conversation, during which something else is put in the place of the store again and again. Each
 * time come the calls and their answers. An answer that is longer than `LONGEST` is only its length and its hash. The clock
 * of the server stands at `now`, and its time zone is `zone`.
 *
 * In the place of the store is `nothing`, a `directory`, a `text` that is no store, or a `store` that the TypeScript
 * writers made: a new one, and the `sql` that makes it that one, after the common `jobs` where it `hasJobs`. Of some there
 * is only the beginning, of a `length`. One that `isOpen` has a writer at the same time. After the calls, `left` has the
 * names in the directory of the store.
 *
 * `tooLong` is what comes of a payload beyond the bound, for each kind of them. The reads have bounds of their own, so no
 * store leads there.
 *
 * Synthetic data only, in homes made for the run and removed after it.
 */
import { Database } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import { chmod, mkdir, readdir, rm, truncate, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { NOW } from './frozen.js';
import { call, connect, root, textOf, withHome } from './typescript-server.js';

const load = (file) => import(path.join(root, file));
const [
  writer,
  { runPromise },
  { listDelegationJobViews },
  { summarizeDelegationJobView },
  { mcpToolOutputBounds, retrievedDataNotice, safeToolResult },
  { REQUEST, SCOPE },
] = await Promise.all([
  load('packages/usage-store/src/writer.ts'),
  load('node_modules/effect/dist/Effect.js'),
  load('packages/report-data/src/delegation-read.ts'),
  load('packages/report-core/src/delegation-job.ts'),
  load('packages/mcp-adapter/src/tool-result.ts'),
  load('crates/ai-usage-work/tests/golden/route-cases.js'),
]);
const ofWork = (name) => Bun.file(path.join(root, 'crates/ai-usage-work/tests/golden', name)).json();
const { sql: WORK } = (await ofWork('attention.json')).find(({ name }) => name === 'linked');
const [[, QUALIFICATION]] = await ofWork('delegation-views.json');

const ZONE = 'Asia/Kathmandu';
const LONGEST = 64 * 1024;
const STORE = '.config/ai-usage/usage-store.sqlite';

const at = (seconds) => new Date(Date.parse(NOW) + seconds * 1000).toISOString();
const jobId = (number) => `10000000-0000-4000-8000-${String(number).padStart(12, '0')}`;
const CHOICE = {
  kind: 'choice',
  qualificationId: QUALIFICATION.qualificationId,
  rationale: ['It is quick.'],
  routeId: 'route',
  selectorVersion: 'v1',
};
const ABSTENTION = {
  kind: 'abstain',
  qualificationId: QUALIFICATION.qualificationId,
  reason: 'task-unsuitable',
  selectorVersion: 'v1',
};
/** One job after another, each in a checkout of its own. */
const newJob = (number) => ({
  accountScope: 'work',
  action: REQUEST.action,
  checkoutPath: `/work/checkout-${number}`,
  context: 'professional',
  effort: 'high',
  executorHarness: 'claude-code',
  idempotencyKey: `fixture-key-${number}`,
  jobId: jobId(number),
  launchMarker: jobId(500 + number),
  machineId: 'desk',
  modelRequested: 'Middle',
  poolId: 'pool',
  qualification: QUALIFICATION,
  qualificationId: QUALIFICATION.qualificationId,
  request: { ...REQUEST, checkout: { path: `/work/checkout-${number}` } },
  requestDigest: 'd'.repeat(64),
  requestedAt: at(number - 3600),
  retryOf: null,
  routeId: 'route',
  scope: SCOPE,
  selection: CHOICE,
  selectionDigest: 'a'.repeat(64),
  state: 'requested',
  taskCategory: REQUEST.taskCategory,
});
/** What a decision that starts nothing leaves out. */
const NOT_STARTED = {
  accountScope: null,
  context: null,
  effort: null,
  executorHarness: null,
  launchMarker: null,
  modelRequested: null,
  poolId: null,
  routeId: null,
};
const REVIEW = {
  excerpt: null,
  kind: 'review',
  review: {
    checks: ['It was read.'],
    coverage: { notReviewed: ['The tests.'], reviewed: 'The rest é😀.' },
    findings: [
      {
        detail: 'The lock is released twice.',
        evidence: [{ line: 7, path: 'src/lock.ts' }],
        severity: 'major',
        title: 'Twice',
      },
    ],
    limits: [],
    summary: 'One finding é😀.',
  },
};
const EVALUATIONS = [
  { author: 'automated-check', checks: ['It is JSON.'], kind: 'verification', verdict: 'confirmed' },
  { author: 'calling-model', authorLabel: 'A model', kind: 'verification', note: 'So it is.', verdict: 'refuted' },
  { author: 'operator', kind: 'acceptance', verdict: 'accepted' },
];

/** One job in each state, in the order of [`JOBS`]. */
const writeJobs = async (dbPath) => {
  const run = (write, input) => runPromise(writer[write]({ dbPath, ...input }));
  const add = (number, more) =>
    run('requestDelegationJob', {
      job: { ...newJob(number), ...more },
      limits: { maxAttempts: 2, maxConcurrent: 9 },
    });
  const go = (number, seconds, patch) =>
    run('transitionDelegationJob', { at: at(seconds), jobId: jobId(number), patch });
  const start = async (number) => {
    await add(number);
    await go(number, -1800, { pid: 4242, startedAt: at(-1800), state: 'running' });
  };
  // Whatever lives at that time is lost.
  await start(1);
  await run('markDelegationJobsLost', { at: at(-1700), machineId: 'desk', reason: 'It is gone.' });
  await add(2);
  await add(3);
  await go(3, -600, { state: 'starting' });
  await start(4);
  // It said something half a minute ago.
  await go(4, -30, { harnessVersion: '2.1.0', modelResolved: 'middle-1', nativeSessionId: 'worker' });
  await start(5);
  await go(5, -900, { endedAt: at(-900), exitCode: 0, result: REVIEW, state: 'finished' });
  for (const [index, evaluation] of EVALUATIONS.entries()) {
    const usual = { authorLabel: null, checks: [], note: null, recordedAt: at(index - 800) };
    const identified = { evaluationId: jobId(100 + index), jobId: jobId(5) };
    await run('recordDelegationEvaluation', { evaluation: { ...usual, ...identified, ...evaluation } });
  }
  await start(6);
  // A summary of it ends with half a character.
  const failureReason = `${'x'.repeat(298)}😀 and more`;
  await go(6, -900, { endedAt: at(-900), exitCode: 1, failureReason, state: 'failed' });
  await start(7);
  await run('requestDelegationCancel', { at: at(-1000), jobId: jobId(7) });
  await go(7, -900, { endedAt: at(-900), state: 'cancelled' });
  await add(8, {
    ...NOT_STARTED,
    failureReason: 'It is somewhere else.',
    refusalReason: 'checkout-not-admitted',
    state: 'refused',
  });
  await add(9, { ...NOT_STARTED, selection: ABSTENTION, state: 'abstained' });
};
const STATES = ['lost', 'requested', 'starting', 'running', 'finished', 'failed', 'cancelled', 'refused', 'abstained'];

let jobs = [];
/** Puts it in the place of the store, and gives what ends its writer. */
const put = async (dbPath, there) => {
  const directory = path.dirname(dbPath);
  await rm(directory, { force: true, recursive: true });
  await mkdir(directory, { mode: 0o700, recursive: true });
  const { file, store } = there;
  if (there === 'directory') {
    await mkdir(dbPath);
  }
  if (file !== undefined) {
    await writeFile(dbPath, file.text);
    await chmod(dbPath, Number.parseInt(file.mode, 8));
  }
  if (store === undefined) {
    return () => undefined;
  }
  await runPromise(writer.initializeUsageStore({ dbPath }));
  const db = new Database(dbPath);
  for (const statement of [...(store.hasJobs ? jobs : []), ...store.sql]) {
    db.run(statement);
  }
  if (store.isOpen) {
    return () => db.close();
  }
  db.close();
  if (store.length !== undefined) {
    await truncate(dbPath, store.length);
  }
  return () => undefined;
};

const withStore = (store, use) =>
  withHome(async (home) => {
    const dbPath = path.join(home, STORE);
    await put(dbPath, { store });
    return await use(dbPath);
  });
const query = (dbPath, sql) => {
  const db = new Database(dbPath, { readonly: true });
  try {
    return db.query(sql).values().flat();
  } finally {
    db.close();
  }
};
const columnsOf = (dbPath, table) => query(dbPath, `SELECT name FROM pragma_table_info('${table}')`);

let columns = [];
await withStore({ sql: [] }, async (dbPath) => {
  await writeJobs(dbPath);
  const states = query(dbPath, 'SELECT state FROM delegation_jobs ORDER BY job_id');
  const evaluations = query(dbPath, 'SELECT 1 FROM delegation_evaluations');
  if (!(Bun.deepEquals(states, STATES) && evaluations.length === EVALUATIONS.length)) {
    throw new Error(`There is something else: ${states}`);
  }
  jobs = ['delegation_jobs', 'delegation_evaluations'].flatMap((table) => {
    const row = columnsOf(dbPath, table).map((column) => `quote(${column})`);
    const values = query(dbPath, `SELECT ${row.join(" || ',' || ")} FROM ${table} ORDER BY rowid`);
    return values.map((value) => `INSERT INTO ${table} VALUES(${value})`);
  });
  columns = columnsOf(dbPath, 'delegation_jobs');
});

/** With the nine of them, as many as one answer has at most. Each is like the one that finished, and newer than the last. */
const MORE = 41;
const news = {
  idempotency_key: "'another-key-' || i",
  job_id: "printf('30000000-0000-4000-8000-%012d', i)",
  requested_at: `strftime('%Y-%m-%dT%H:%M:%fZ', '${NOW}', '-1000 seconds', i || ' seconds')`,
};
const FIFTY = [
  `WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i + 1 FROM n WHERE i < ${MORE})
    INSERT INTO delegation_jobs SELECT ${columns.map((name) => news[name] ?? name).join(', ')}
    FROM n, delegation_jobs WHERE job_id = '${jobId(5)}'`,
];
/** The same with long names of directories. One job stands before the last one, whose name is short. */
const named = (length, lastButOne) => [
  ...FIFTY,
  `UPDATE delegation_jobs SET request_json = json_set(request_json, '$.checkout.path',
    '/é😀' || substr(replace(hex(zeroblob(2048)), '0', 'x'), 1, CASE job_id
      WHEN '${jobId(1)}' THEN 1 WHEN '${jobId(2)}' THEN ${lastButOne} ELSE ${length} END))`,
];
const lengthOf = (value) => Buffer.byteLength(JSON.stringify(value));
/** How long an answer with every job is, as the bound counts it, and how much of it is the last one. */
const measured = (sql) =>
  withStore({ hasJobs: true, sql }, async (dbPath) => {
    const { value } = await listDelegationJobViews({ dbPath, limit: 50, now: NOW });
    const summaries = value.jobs.map(summarizeDelegationJobView);
    const { skipped, truncated } = value;
    const envelope = { contentRole: 'retrieved-data', notice: retrievedDataNotice, skipped, truncated };
    return [lengthOf({ ...envelope, jobs: summaries, omitted: summaries.length }), lengthOf(summaries.at(-1))];
  });
const USUAL = 3290;
const [shortest, last] = await measured(named(USUAL, 1));
/** The longest one that leaves room for the last job. */
const FITTING = 1 + mcpToolOutputBounds.maxOutputBytes - shortest;
const [fitting] = await measured(named(USUAL, FITTING));
if (fitting !== mcpToolOutputBounds.maxOutputBytes) {
  throw new Error(`It is not as long as an answer may be: ${fitting}`);
}
/** One byte too long, even without the last job and the comma before it. */
const TOO_LONG = FITTING + last + 2;

const context = (args) => call(1, 'work.context', args);
const status = (number) => call(1, 'delegation.status', { jobId: jobId(number) });
const list = (args) => call(1, 'delegation.list', args);
const EACH = [context({ checkoutPath: '/fixture/repo' }), status(999), list({})];
const EVERY_JOB = list({ limit: 50 });
const BRANCH = 'feature/XYZ-42/detail';

const PLACES = [
  ['no store', 'nothing', EACH],
  // Whether others may read it is looked at first.
  ['an empty file', { file: { mode: '600', text: '' } }, EACH],
  ['an empty file that others may read', { file: { mode: '644', text: '' } }, EACH],
  ['a file that is no store', { file: { mode: '600', text: 'It is no store.\n'.repeat(512) } }, EACH],
  ['a directory', 'directory', EACH],
  ['a new store', { store: { sql: [] } }, EACH],
  ['a store of an earlier version', { store: { sql: ['PRAGMA user_version = 1'] } }, EACH],
  ['a store of a later version', { store: { sql: ['PRAGMA user_version = 9999'] } }, EACH],
  ['the beginning of a store', { store: { length: 4096, sql: [] } }, EACH],
  [
    'work',
    {
      store: {
        // A date without an offset is one of the zone of the server.
        sql: [
          ...WORK,
          "UPDATE work_fact_run_state SET ran_at = '2026-10-20T10:00:00' WHERE source_id = 'checkouts.status'",
        ],
      },
    },
    [
      context({ branches: [BRANCH], checkoutPath: '/fixture/repo' }),
      context({ branches: [BRANCH, 'missing'], checkoutPaths: ['/fixture/other', '/fixture/repo/../repo'] }),
      context({ projectLabel: 'repo' }),
      textOf(context({ checkoutPath: '/fixture/other', sinceDays: 2 })).replace('2}', '2.0}'),
      context({ checkoutPath: '/nowhere' }),
    ],
  ],
  [
    'a job in each state, and a writer',
    { store: { hasJobs: true, isOpen: true, sql: [] } },
    [
      ...STATES.map((_, index) => status(index + 1)),
      list({}),
      list({ liveOnly: true }),
      list({ limit: 1, liveOnly: true }),
      textOf(list({ limit: 2, liveOnly: false })).replace('2,', '2.0,'),
    ],
  ],
  [
    'rows that are not what they were',
    {
      store: {
        hasJobs: true,
        sql: [
          `UPDATE delegation_jobs SET request_json = '{}' WHERE job_id = '${jobId(4)}'`,
          `UPDATE delegation_evaluations SET checks_json = '{}' WHERE evaluation_id = '${jobId(100)}'`,
        ],
      },
    },
    [status(4), status(5), list({ limit: 6 })],
  ],
  [
    'a row that is no JSON',
    { store: { hasJobs: true, sql: [`UPDATE delegation_jobs SET request_json = '{' WHERE job_id = '${jobId(4)}'`] } },
    [status(4), status(5), list({ limit: 6 })],
  ],
  ['more jobs than usual', { store: { hasJobs: true, sql: FIFTY } }, [list({})]],
  ['as much as an answer may hold', { store: { hasJobs: true, sql: named(USUAL, FITTING) } }, [EVERY_JOB]],
  ['one byte more', { store: { hasJobs: true, sql: named(USUAL, FITTING + 1) } }, [EVERY_JOB]],
  [
    'a job that does not fit before one that would',
    { store: { hasJobs: true, sql: named(USUAL, TOO_LONG) } },
    [EVERY_JOB],
  ],
];

const record = async (home) => {
  const dbPath = path.join(home, STORE);
  const { DYLD_LIBRARY_PATH } = process.env;
  const environment = { TZ: ZONE, ...(DYLD_LIBRARY_PATH === undefined ? {} : { DYLD_LIBRARY_PATH }) };
  const client = connect(home, environment, ['--preload', path.join(import.meta.dir, 'frozen.js')]);
  const places = [];
  for (const [about, there, calls] of PLACES) {
    const leave = await put(dbPath, there);
    const asked = [];
    for (const text of calls.map(textOf)) {
      const [answer, ...others] = await client.ask(text, () => true);
      if (others.length > 0) {
        throw new Error(`${about}: the server went on with ${others}`);
      }
      const length = Buffer.byteLength(answer);
      const hash = createHash('sha256').update(answer).digest('hex');
      asked.push([text, length > LONGEST ? { hash, length } : { text: answer }]);
    }
    const left = await readdir(path.dirname(dbPath));
    leave();
    places.push({ about, asked, left: left.toSorted(), there });
  }
  const { code, errors } = await client.end();
  if (code !== 0 || errors !== '') {
    throw new Error(`The server ended with ${code}: ${errors}`);
  }
  return places;
};

const places = (await withHome(record)).map((place) => JSON.stringify(place));
const payload = { text: 'x'.repeat(mcpToolOutputBounds.maxOutputBytes) };
const tooLong = ['Work context', 'Delegation'].map((retrieval) => safeToolResult(payload, retrieval));
await Bun.write(
  path.join(import.meta.dir, 'reads.json'),
  `{\n"now": "${NOW}",\n"zone": "${ZONE}",\n"tooLong": ${JSON.stringify(tooLong)},\n"jobs": ${JSON.stringify(jobs)},\n"places": [\n${places.join(',\n')}\n]\n}\n`,
);
