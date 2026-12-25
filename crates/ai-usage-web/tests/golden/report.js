/**
 * Writes `report.json`, one item per line, from the TypeScript application:
 * `bun crates/ai-usage-web/tests/golden/report.js`.
 *
 * It publishes the stores of `sessions.js` again, whose rows are in `sessions.json`, changes what they hold and asks for
 * the current revision. The answers are written as the Rust server sends them: without the envelope of oRPC.
 */
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { telling } from './orpc.js';
import { CLOCK, damaged, makeSessions, publish } from './sessions.js';

const root = path.resolve(import.meta.dir, '../../../..');
const load = (file) => import(path.join(root, file));
const ORIGIN = 'http://127.0.0.1:3000';
const MINUTE = 60_000;
const GENERATED_AT = new Date(CLOCK - MINUTE).toISOString();

const support = (expression) => `UPDATE served_report_support SET support_json = ${expression}`;
const set = (member, value) => support(`json_set(support_json, '$.${member}', ${value})`);
const json = (value) => `json('${JSON.stringify(value)}')`;
/** So many letters, without having to write them. */
const long = (length) => `replace(hex(zeroblob(${length})), '00', 'a')`;
/** A list of so many items, each made from its number `n`. */
const list = (length, item) =>
  `(WITH RECURSIVE numbers(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM numbers WHERE n < ${length}) SELECT json_group_array(${item}) FROM numbers)`;
const seen = (length, label) =>
  `json_object('kind', 'available', 'machines', json(${list(length, `json_object('id', 'machine-' || n, 'label', ${label}, 'lastSeenAt', '2026-07-01T00:00:00.000Z')`)}), 'observedAt', '${GENERATED_AT}', 'omittedMachines', 3, 'skippedRows', 5)`;
const PROVIDER = {
  accountLabel: null,
  generatedAt: '2026-07-15T11:00:00+02:00',
  key: 'codex:account-a',
  label: 'Codex',
  machineId: 'machine-a',
  machineLabel: 'Machine A',
  plan: 'pro',
  resetCredits: [
    { daysLeft: 1.5, expiresAt: null, grantedAt: '2026-07-01T00:00:00Z', status: 'available', title: 'One' },
  ],
  resetCreditsAvailable: 1,
  source: 'live-api',
  state: 'ok',
  warnings: ['late'],
  windows: [
    {
      blocked: false,
      group: null,
      id: 'primary',
      label: '5 hours',
      limitSeconds: 18_000,
      remainingPercent: 66.666_666_666_666_66,
      resetsAt: '2026-07-15T13:00:00Z',
      scope: 'global',
      usedPercent: 33.333_333_333_333_336,
    },
  ],
};
const status = (providers) => ({ generatedAt: GENERATED_AT, providers, schemaVersion: 1 });

const GROUP = {
  ambiguous: 0,
  cache: 0,
  cacheHitPct: 0,
  costPer100Lines: null,
  costPercent: 100,
  costPerSession: 1.5,
  costSum: 1.5,
  fresh: 3,
  harness: 'Codex',
  inp: 2,
  key: 'gpt-5.4',
  lineCount: 0,
  linesA: 0,
  linesD: 0,
  medianCost: 1.5,
  priced: 1,
  provider: 'Codex API',
  sessions: 1,
  tools: 0,
  turns: 1,
  unpriced: 0,
  unpricedFreshTokens: 0,
  usageUnavailable: 0,
};

/** What a store is changed into before it is asked, each a statement of SQLite. */
const CHANGES = {
  'states of providers': set('datasets', json({ providerStatus: status([PROVIDER, { ...PROVIDER, key: 'b' }]) })),
  'states where older revisions have them': set('facets', json({ providerStatus: status([PROVIDER]) })),
  'states that are invalid': set('datasets', json({ providerStatus: status([{ ...PROVIDER, label: ' ' }]) })),
  'many states': set(
    'datasets',
    `json_object('providerStatus', json_object('generatedAt', '${GENERATED_AT}', 'providers', json(${list(130, `json_object('generatedAt', '${GENERATED_AT}', 'key', 'provider-' || n, 'label', ${long(7000)}, 'source', 'manual', 'state', 'ok', 'windows', json('[]'))`)}), 'schemaVersion', 1))`,
  ),
  'machines that were seen': set('machineFreshness', seen(4, "'Machine ' || n")),
  'machines that fit in part': set('machineFreshness', seen(100, long(9000))),
  'no machine that fits': set('machineFreshness', seen(2, long(600_000))),
  'machines of another time': set(
    'machineFreshness',
    `json_set(${seen(1, "'A'")}, '$.observedAt', '2026-07-01T00:00:00.000Z')`,
  ),
  'machines that were not looked for': set(
    'machineFreshness',
    json({ kind: 'unavailable', observedAt: GENERATED_AT, omittedMachines: 7, reason: 'not-captured', skippedRows: 2 }),
  ),
  'a warning of everything': set(
    'warnings',
    json([
      {
        groupId: 'g',
        groupName: 'Group',
        harness: 'codex',
        message: '',
        operation: 'projectGrouping',
        path: '/work/a',
        reason: 'partial-group',
        selectors: [{ gitRemote: 'r', machineId: 'm', project: 'p', sourcePath: '/work' }],
        sql: 'SELECT 1',
      },
    ]),
  ),
  'many warnings': set('warnings', `json(${list(130, "json_object('message', 'warning ' || n)")})`),
  'long warnings': set('warnings', `json(${list(100, `json_object('message', ${long(9000)} || n)`)})`),
  'a short warning after a long one': set(
    'warnings',
    `json_array(json_object('message', ${long(600_000)}), json_object('message', 'short'))`,
  ),
  'no warnings': support("json_remove(support_json, '$.warnings')"),
  'a long project': set('filters.project', long(4096)),
  'a project that is too long': set('filters.project', long(4097)),
  'groups in the analytics': set('analytics.byModel', json([GROUP])),
  'a group without its members': set('analytics.byHarness', json([{ key: 'half' }])),
  'a cost below zero': set('analytics.totalCost', '-1'),
  'a count that is none': set('omittedRows', '1.5'),
  'a zone in another spelling': set('timeZone', "'america/new_york'"),
  'a member that nobody knows': set('surprise', '1'),
  'a number without an end': support(`replace(support_json, '"omittedRows":0', '"omittedRows":1e400')`),
  'no JSON': support("'{'"),
  'no support': 'DELETE FROM served_report_support',
  'no publication': 'DELETE FROM served_report_current',
  'a newer version': 'PRAGMA user_version = 6',
  'an older version': 'PRAGMA user_version = 4',
};
/** The same for the store that has Sessions. */
const ofTimes = (time, where) => `UPDATE served_report_rows SET active_time = ${time} WHERE ${where}`;
const CHANGES_OF_SESSIONS = {
  'a time that is a text': ofTimes("'bad'", 'ordinal = 3'),
  'times that are texts': ofTimes("active_time || ' or so'", 'active_time IS NOT NULL'),
  'a time without an end': ofTimes('9e999', 'ordinal = 3'),
};
const SUPPORT = 'focusedSupport';
const SUPPORT_QUESTION = '{"revision":"revision-current"}';
const MAXIMUM_SUPPORT_BYTES = 512 * 1024;
const REQUESTS = ['{}', 'null', '[]', '"text"', '{"a":1,"b":null}'];
/** An answer this large is told by its digest. */
const MAXIMUM_WRITTEN_BYTES = 6000;

const lines = (items) => `[\n${items.map((item) => JSON.stringify(item)).join(',\n')}\n]`;

const [{ handleWebRpcRequest }, { canonicalJson }] = await Promise.all([
  load('apps/web/src/lib/server/rpc/handler.server.ts'),
  load('packages/report-core/src/delegation-request.ts'),
]);
// The clock of the questions. Publication takes its instants as arguments.
const RealDate = Date;
globalThis.Date = new Proxy(RealDate, {
  construct: (target, inputs, newTarget) =>
    Reflect.construct(target, inputs.length === 0 ? [CLOCK] : inputs, newTarget),
  get: (target, property, receiver) => (property === 'now' ? () => CLOCK : Reflect.get(target, property, receiver)),
});
// The causes of the refusals go to the output of a server.
console.error = () => undefined;

const requestOf = (operation, question) => {
  const asked = `{"json":${question}}`;
  const headers = { host: new URL(ORIGIN).host };
  return operation === SUPPORT
    ? new Request(`${ORIGIN}/rpc/report/${operation}`, {
        body: asked,
        headers: { ...headers, 'content-type': 'application/json' },
        method: 'POST',
      })
    : new Request(`${ORIGIN}/rpc/report/${operation}?data=${encodeURIComponent(asked)}`, { headers });
};
const answered = telling(async (dbPath, operation, question) => {
  process.env.AI_USAGE_DATABASE_PATH = dbPath;
  const response = await handleWebRpcRequest(requestOf(operation, question));
  const { json: value } = await response.json();
  const answer = response.ok
    ? value
    : { error: { code: value.code, message: value.message, data: value.data ?? null } };
  const canonical = canonicalJson(answer);
  const bytes = Buffer.byteLength(canonical);
  return {
    operation,
    question,
    status: response.status,
    ...(bytes > MAXIMUM_WRITTEN_BYTES
      ? { bytes, digest: createHash('sha256').update(canonical).digest('hex'), truncation: answer.bootstrap.truncation }
      : { answer }),
  };
});

const directory = await mkdtemp(path.join(tmpdir(), 'ai-usage-web-golden-'));
process.env.HOME = directory;
try {
  const paths = Object.fromEntries(
    ['varied', 'empty'].map((name) => [name, path.join(directory, name, 'usage-store.sqlite')]),
  );
  const current = { expiresAt: CLOCK + 4 * MINUTE, publishedAt: CLOCK - MINUTE, revision: 'revision-current' };
  await publish({ dbPath: paths.varied, sessions: makeSessions({ count: 60 }), ...current });
  await publish({ dbPath: paths.empty, sessions: [], ...current });
  const exchanges = [];
  for (const question of REQUESTS) {
    exchanges.push({ store: 'varied', change: null, ...(await answered(paths.varied, 'revisionManifest', question)) });
  }
  for (const [store, dbPath] of Object.entries(paths)) {
    exchanges.push({ store, change: null, ...(await answered(dbPath, 'revisionBootstrap', '{}')) });
  }
  const changesOf = (store, statements) =>
    Object.entries(statements).map(([name, statement]) => ({ name, statement, store }));
  const changed = [...changesOf('empty', CHANGES), ...changesOf('varied', CHANGES_OF_SESSIONS)];
  for (const [index, { name, statement, store }] of changed.entries()) {
    const to = path.join(directory, `change-${index}`, 'usage-store.sqlite');
    await damaged({ from: paths[store], row: 0, statement, to });
    exchanges.push({ store, change: name, ...(await answered(to, 'revisionBootstrap', '{}')) });
  }
  // The data of this one fits in an answer, and what stands around it does not.
  const filled = (length) =>
    support(
      `json_set(support_json, '$.warnings', json(${list(100, `json_object('message', ${long(5180)} || n)`)}), '$.filters.project', ${long(length)})`,
    );
  const askedOf = async (length) => {
    const to = path.join(directory, `filled-${length}`, 'usage-store.sqlite');
    await damaged({ from: paths.empty, row: 0, statement: filled(length), to });
    process.env.AI_USAGE_DATABASE_PATH = to;
    return to;
  };
  await askedOf(1);
  const response = await handleWebRpcRequest(requestOf(SUPPORT, SUPPORT_QUESTION));
  const { json: read } = await response.json();
  const length = MAXIMUM_SUPPORT_BYTES - Buffer.byteLength(JSON.stringify(read.data)) + 1;
  const tooLarge = 'a support that is too large with what stands around it';
  changed.push({ name: tooLarge, statement: filled(length) });
  exchanges.push({
    store: 'empty',
    change: tooLarge,
    ...(await answered(await askedOf(length), SUPPORT, SUPPORT_QUESTION)),
  });
  const changes = lines(changed.map(({ name, statement }) => ({ name, statement })));
  await Bun.write(
    path.join(import.meta.dir, 'report.json'),
    `{\n"changes": ${changes},\n"exchanges": ${lines(exchanges)}\n}\n`,
  );
  console.log(`${exchanges.length} exchanges`);
} finally {
  await rm(directory, { force: true, recursive: true });
}
