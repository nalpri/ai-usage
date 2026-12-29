/** Run the real CLI against synthetic stores and the control server. Run with Bun from the repository root. */
import { Database } from 'bun:sqlite';
import { mkdir, mkdtemp, open, realpath, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Effect } from 'effect';
import { OTHER_UUID, REQUEST, SCOPE, UUID } from '../../../ai-usage-work/tests/golden/route-cases.js';
import { DATABASE, environmentOf, REFERENCE } from './report-stores.js';
import { STATUS } from './stand-in-engine.js';

const { initializeUsageStore, requestDelegationJob, transitionDelegationJob } = await import(
  path.resolve(import.meta.dir, '../../../..', 'packages/usage-store/src/testing.ts')
);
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
  const directory = source === 'directory' ? await open(home, 'r') : undefined;
  let stdin = directory?.fd ?? 'ignore';
  if (source === 'oversized') {
    stdin = new Uint8Array(65_537);
  }
  if (source === 'stdin') {
    stdin = new TextEncoder().encode(request);
  }
  const writer =
    source === 'pipe'
      ? Bun.spawn(['/bin/sh', '-c', 'exec /bin/cat request >pipe'], {
          cwd: home,
          env: input,
          timeout: 90_000,
        })
      : undefined;
  const child = Bun.spawn([...reference, ...args], {
    cwd: home,
    env: input,
    stdin,
    stderr: 'pipe',
    stdout: 'pipe',
    timeout: 90_000,
  });
  const [code, stderr, stdout] = await Promise.all([child.exited, child.stderr.text(), child.stdout.text()]);
  await directory?.close();
  if (writer && (await writer.exited) !== 0) {
    throw new Error('The request pipe was not read.');
  }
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
    const args = [...(Array.isArray(line) ? line : line.split(' ')), ...options];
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
  // Bun reports its own fstat operation for this input. Record the observation outside the portable cases.
  console.log('Directory on stdin', await run(['delegation', 'qualify', '--request', '-'], undefined, 'directory'));
  for (const number of ['1e2', ' 5 ', '+3', 'Infinity', '-0']) {
    await lines(
      ['delegation', 'list', '--limit', number],
      [...work.split(' '), '--since-days', number],
      [...start.split(' '), '--route', 'r', '--confidence', number],
    );
  }
  await symlink('request', path.join(home, 'link'));
  await symlink('absent', path.join(home, 'broken-link'));
  if (!Bun.spawnSync(['mkfifo', path.join(home, 'pipe')]).success) {
    throw new Error('Cannot create request pipe.');
  }
  for (const source of ['link', 'broken-link', 'pipe']) {
    await compare(`delegation qualify --request ${source}`, undefined, source);
  }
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
  const sessionColumns = db.query("SELECT name FROM pragma_table_info('claude_desktop_sessions') ORDER BY cid").all();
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
    ...['1e2', ' 5 ', '+3'].map((days) => [...work.split(' '), '--since-days', days]),
  );
  const history = { work: [...sql], delegation: [...jobs] };
  const variant = async (name, statements, ...cases) => {
    store = name;
    const applied = name.startsWith('work-') ? history.work : history.delegation;
    applied.push(...statements);
    stores[name] = { version, statements: [...applied] };
    change(statements);
    await lines(...cases);
  };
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
  const alternate = structuredClone(qualification);
  alternate.appliedRules[0].applies = 'assumed';
  alternate.checkout.admittedBy = null;
  alternate.purpose = 'simulation';
  alternate.routes[0].context = null;
  alternate.routes[0].model = null;
  await compare(`${qualify} --simulation`, success({ kind: 'delegation-qualification', qualification: alternate }));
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

  change(['DELETE FROM delegation_jobs', ...jobs]);

  const failed = `UPDATE delegation_jobs SET state='failed', failure_reason='No result.', cancel_requested_at=ended_at,
    executor_harness=NULL, model_requested=NULL, context=NULL, scope_json=json_set(scope_json,'$.base','empty-tree'),
    result_json=json_set(result_json,'$.review.findings',json('[]')) WHERE job_id='${OTHER_UUID}'`;
  await variant('failed', [failed], status);
  const range = `UPDATE delegation_jobs SET scope_json=json_set(scope_json,'$.kind','range','$.base','range-base',
    '$.baseRef','main','$.commitCount',3), request_json=json_set(request_json,'$.scope',
    json_object('kind','range','base','main','head','HEAD')) WHERE job_id='${UUID}'`;
  await variant('range', [range], `delegation status ${UUID}`);
  const abstained = `UPDATE delegation_jobs SET state='abstained',route_id=NULL,scope_json=NULL,
    selection_json=NULL WHERE job_id='${UUID}'`;
  const bad = `UPDATE delegation_jobs SET request_json='{}' WHERE job_id='${OTHER_UUID}'`;
  await variant('abstained', [abstained, bad], `delegation status ${UUID}`, 'delegation list');
  const observations = [
    'UPDATE checkout_status_observations SET staged_count=0,modified_count=0,untracked_count=0,ahead=0,dirty=0,branch=NULL WHERE id=1',
    "UPDATE checkout_status_observations SET outcome='missing' WHERE id=2",
    'UPDATE work_threads SET objective=NULL',
    'UPDATE claude_desktop_sessions SET declared_pull_requests_json=(SELECT declared_pull_requests_json FROM claude_desktop_sessions WHERE id=2) WHERE id=3',
    'DELETE FROM jira_issue_observations',
    `INSERT INTO work_threads SELECT '${UUID}',machine_id,'Second',NULL,project_label,intent,origin,NULL,follow_state,1,
       NULL,NULL,NULL,NULL,NULL,created_at,updated_at,last_activity_at FROM work_threads`,
    `INSERT INTO work_thread_links SELECT '${OTHER_UUID}','${UUID}',kind,link_key,provenance,created_at,NULL FROM work_thread_links`,
    `WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<21)
      INSERT INTO work_thread_links SELECT printf('30000000-0000-4000-8000-%012d',i),'${UUID}','jira-issue',
      'jira:default/SHOP-'||i,'user','${now}',NULL FROM n`,
  ];
  await variant('work-clean', observations, work, `${work} --branch feature/XYZ-42/detail`);
  for (const [outcome, counts] of [
    ['not-a-repository', 'untracked_count=3,behind=1,dirty=1'],
    ['denied', 'untracked_count=NULL,behind=NULL,dirty=1'],
    ['invalid', 'untracked_count=NULL,behind=NULL,dirty=NULL'],
  ]) {
    const edits = [
      `UPDATE checkout_status_observations SET ${counts} WHERE id=1`,
      `UPDATE checkout_status_observations SET outcome='${outcome}' WHERE id=2`,
    ];

    await variant(`work-${outcome}`, edits, work);
  }

  await variant(
    'work-relative',
    [
      "UPDATE served_report_rows SET active_time=NULL, source_row_json=json_set(source_row_json,'$.source.sourcePath','relative') WHERE ordinal=1",
    ],
    'work context --checkout /fixture/other',
  );

  // Desktop roots fill the attention page before the Codex campaign.
  const overrides = new Map([
    ['id', '100+i'],
    ['desktop_session_id', "'local_page'||i"],
    ['cli_session_id', "'page'||i"],
    ['file_path', "'fixture/page'||i"],
    ['cwd', "'/fixture/repo'"],
    ['title', "'Page '||i"],
  ]);
  const projection = sessionColumns.map(({ name }) => overrides.get(name) ?? name).join(',');
  await variant(
    'work-page',
    [
      "UPDATE served_report_rows SET active_time=(SELECT active_time FROM served_report_rows WHERE ordinal=2), source_row_json=json_set(source_row_json,'$.source.sourcePath','/fixture/repo') WHERE ordinal=1",
      `WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<201)
    INSERT INTO claude_desktop_sessions SELECT ${projection} FROM claude_desktop_sessions,n WHERE id=1`,
      'UPDATE claude_desktop_sessions SET latest_user_frame_at=NULL WHERE id>100',
      `INSERT INTO claude_desktop_turn_declarations SELECT d.machine_id,s.desktop_session_id,d.declaration_key,d.status_category,
       d.status_detail,d.needs_action,d.declared_at,d.first_observed_at,NULL,NULL,NULL
       FROM claude_desktop_turn_declarations d,claude_desktop_sessions s
       WHERE d.desktop_session_id='local_root' AND s.id>100`,
    ],
    work,
  );
  await Bun.write(path.join(import.meta.dir, 'work.json'), `${JSON.stringify({ now, files, stores, answers })}\n`);
  console.log(answers.length, 'answers');
} finally {
  await rm(home, { recursive: true, force: true });
}
