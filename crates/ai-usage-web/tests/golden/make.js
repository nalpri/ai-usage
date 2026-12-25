/**
 * Writes `quota-history.json`, one item per line, from the TypeScript application:
 * `bun crates/ai-usage-web/tests/golden/make.js`.
 *
 * Its store takes synthetic readings, and its handler of `/rpc` answers questions about them. The answers are written as
 * the Rust server sends them: without the envelope of oRPC. Each store is in a directory made for the run and removed
 * after it.
 */
import { Database } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { telling } from './orpc.js';

// A time without an offset is one of the machine. The tests of the Rust server are in this zone too.
process.env.TZ = 'America/New_York';

const root = path.resolve(import.meta.dir, '../../../..');
const load = (file) => import(path.join(root, file));
const [
  { importProviderQuotaBatch },
  { queryProviderQuotaHistory },
  { createWebRpcHttpHandler },
  { canonicalJson },
  { runPromise },
] = await Promise.all([
  load('packages/usage-store/src/testing.ts'),
  load('packages/report-data/src/provider-quota-history.ts'),
  load('apps/web/src/lib/server/rpc/handler.server.ts'),
  load('packages/report-core/src/delegation-request.ts'),
  load('node_modules/effect/dist/Effect.js'),
]);

const NOW = '2026-07-15T12:00:00.000Z';
const ORIGIN = 'http://127.0.0.1:3000';
const at = (time) => `2026-07-15T${time}:00.000Z`;

const window = (usedPercent, change = {}) => ({
  blocked: usedPercent === 100,
  group: '5h',
  id: 'primary',
  label: '5 hours',
  limitSeconds: 18_000,
  remainingPercent: usedPercent === null ? null : 100 - usedPercent,
  resetsAt: at('13:00'),
  scope: 'global',
  usedPercent,
  ...change,
});
const reading = (observedAt, windows, change = {}) => ({
  observation: {
    accountScope: 'account-a',
    machineId: 'machine-one',
    machineLabel: 'Machine one',
    observedAt,
    plan: 'pro',
    providerGeneratedAt: null,
    providerKey: 'codex',
    providerLabel: 'Codex',
    source: { confidence: 'authoritative', key: 'codex-app-server', mode: 'poll' },
    state: 'ok',
    windows,
    ...change,
  },
});
const rollout = { accountScope: null, source: { confidence: 'historical', key: 'codex-rollout', mode: 'backfill' } };
const claude = {
  accountScope: null,
  plan: null,
  providerKey: 'claude',
  providerLabel: 'Claude',
  source: { confidence: 'derived', key: 'claude-statusline', mode: 'push' },
};
const weekly = (usedPercent, change = {}) =>
  window(usedPercent, { group: 'weekly', id: 'secondary', label: 'Weekly', limitSeconds: 604_800, ...change });

/** Accounts, machines and sources that differ, with what breaks a line in between. */
const ACCOUNTS = [
  // Before the period, one of them until into it, and one without a measurement.
  reading(at('07:00'), [window(5), weekly(1)]),
  reading(at('08:50'), [window(10), weekly(2)]),
  reading(at('09:05'), [window(10), weekly(2)]),
  reading(at('08:55'), [], { accountScope: 'account-b', state: 'partial' }),
  reading(at('09:10'), [window(12.5), weekly(2)]),
  reading(at('09:12'), [window(33.333_333_333_333_336)], { accountScope: 'account-b' }),
  reading(at('09:15'), [window(100), weekly(3)]),
  reading(at('09:20'), [window(0), weekly(3, { remainingPercent: 97, usedPercent: null })]),
  reading(at('09:21'), [window(null, { group: null, limitSeconds: null, resetsAt: null })], { plan: 'team' }),
  reading(at('10:40'), [window(41)], { plan: 'team' }),
  // The rollouts name no account. The first is replaced by a later reading that does, the second is not.
  reading(at('09:30'), [window(20)], rollout),
  reading(at('09:40'), [window(25)], { ...rollout, machineId: 'machine-two', machineLabel: null }),
  reading(at('09:50'), [window(60, { scope: 'model' })], claude),
  reading(at('09:55'), [], { ...claude, state: 'auth-required' }),
  reading(at('10:10'), [window(61)], claude),
  reading(at('10:41'), [window(41)], {
    plan: 'team',
    resetCreditSummary: {
      availableCount: 2,
      credits: [
        { expiresAt: '2026-08-15T00:00:00.000Z', grantedAt: null, status: 'available' },
        { expiresAt: null, grantedAt: at('01:00'), status: 'redeemed' },
      ],
    },
  }),
  reading(at('10:42'), [window(7)], {
    accountScope: 'account-c',
    machineLabel: null,
    resetCreditSummary: { availableCount: 0, credits: null },
    state: 'stale',
  }),
  reading(at('11:30'), [window(50), weekly(9)]),
];

/** Three lines of unequal lengths that rise, fall, stop, block and lose their measure. */
const dense = () => {
  let seed = 20_261_224;
  const random = (limit) => {
    seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
    return Math.floor((seed / 2_147_483_648) * limit);
  };
  const line = (length, change, others = []) => {
    let minute = 0;
    let used = 0;
    return Array.from({ length }, () => {
      minute += random(12) === 0 ? 25 : 1 + random(2);
      used = random(15) === 0 ? 0 : Math.min(100, used + random(9));
      const measured = random(20) === 0 ? null : used;
      const observedAt = new Date(Date.parse(at('00:00')) + minute * 60_000).toISOString();
      return reading(observedAt, [window(measured), ...others], { plan: random(40) === 0 ? 'team' : 'pro', ...change });
    });
  };
  return [...line(110, {}), ...line(36, { accountScope: 'account-b' }), ...line(5, claude, [weekly(3)])];
};

/** Readings of which two points leave out the middle one, and what it says of the others stays. */
const THREE = ['09:00', '09:05', '09:10'].map((time, index) => reading(at(time), [window(10 + index)]));

const BATCHES = { accounts: ACCOUNTS, dense: dense(), three: THREE };

/** What a store is changed into after its readings were taken: what no version writes. */
const DAMAGES = {
  'a blank label': "UPDATE provider_quota_windows SET label = ' ' WHERE observation_id = 3",
  'reset credits that are null':
    "UPDATE provider_quota_observations SET reset_credits_json = 'null' WHERE reset_credits_json IS NOT NULL",
  'reset credits that are no JSON':
    "UPDATE provider_quota_observations SET reset_credits_json = '{' WHERE reset_credits_json IS NOT NULL",
  'a share past a hundred': 'UPDATE provider_quota_windows SET used_percent = 100.5 WHERE observation_id = 4',
  'an instant in another spelling':
    "UPDATE provider_quota_windows SET reset_at = '2026-07-15T13:00:00Z' WHERE reset_at IS NOT NULL",
  'a confirmation that is no instant':
    "UPDATE provider_quota_observations SET last_observed_at = 'yesterday' WHERE id = 5",
  'a confirmation in another spelling':
    "UPDATE provider_quota_observations SET last_observed_at = '2026-07-15T13:00:00Z' WHERE first_observed_at = '2026-07-15T11:30:00.000Z'",
  'a confirmation without an offset':
    "UPDATE provider_quota_observations SET last_observed_at = '2026-07-15T07:50:00' WHERE first_observed_at = '2026-07-15T11:30:00.000Z'",
  'texts cut inside a character':
    "UPDATE provider_quota_observations SET plan = CAST(X'43E28241F09F98' AS TEXT), machine_label = CAST(X'436166E9' AS TEXT)",
  'a head of a machine that is cut inside a character':
    "UPDATE provider_quota_observations SET machine_id = CAST(X'6DE9' AS TEXT) WHERE machine_id = 'machine-two'; UPDATE provider_quota_latest_heads SET machine_id = CAST(X'6DE9' AS TEXT) WHERE machine_id = 'machine-two'",
  'a number of reset credits that is given twice':
    'UPDATE provider_quota_observations SET reset_credits_json = \'{"availableCount":1e999,"availableCount":3,"credits":null}\' WHERE reset_credits_json IS NOT NULL',
  'an account that is bytes':
    "UPDATE provider_quota_observations SET account_scope = X'00' WHERE account_scope IS NULL AND machine_id = 'machine-two'",
  'reset credits without an end':
    'UPDATE provider_quota_observations SET reset_credits_json = \'{"availableCount":1,"credits":[{"expiresAt":1e999,"grantedAt":null,"status":"available"}]}\' WHERE reset_credits_json IS NOT NULL',
  'a machine without a name':
    "UPDATE provider_quota_observations SET machine_label = '' WHERE machine_label IS NOT NULL",
  'a head that names another reading': 'UPDATE provider_quota_latest_heads SET observation_id = 1',
  'no head': 'DELETE FROM provider_quota_latest_heads',
  'reset credits that are bytes':
    "UPDATE provider_quota_observations SET reset_credits_json = X'7B7D' WHERE reset_credits_json IS NOT NULL",
  'a machine that is bytes':
    "UPDATE provider_quota_observations SET machine_id = CAST(machine_id AS BLOB) WHERE provider_key = 'claude' AND id < 14",
  'a share without an end': 'UPDATE provider_quota_windows SET used_percent = 9e999 WHERE observation_id = 4',
};

const DAMAGES_OF_THREE = {
  'a confirmation in the middle that is no instant':
    "UPDATE provider_quota_observations SET last_observed_at = 'yesterday' WHERE first_observed_at = '2026-07-15T09:05:00.000Z'",
};

const DAMAGES_OF = { accounts: DAMAGES, dense: {}, three: DAMAGES_OF_THREE };

const range = (from, to) => `"from":"${from}","to":"${to}"`;
const DAY = range(at('00:00'), at('23:00'));
const MORNING = range(at('09:00'), at('11:00'));

const QUESTIONS = {
  accounts: [
    `{${MORNING}}`,
    `{${DAY}}`,
    `{${MORNING},"machineId":" machine-two "}`,
    `{${MORNING},"providerKey":"claude"}`,
    `{${MORNING},"providerKey":"codex","machineId":"machine-one"}`,
    `{${MORNING},"providerKey":"unknown"}`,
    ...[2, 3, 5, 8, 12, 20].map((maximum) => `{${MORNING},"maximumPoints":${maximum}}`),
    `{${range(at('10:40'), at('10:40'))}}`,
    `{${range('2027-01-01T00:00:00.000Z', '+010000-01-01T00:00:00.000Z')}}`,
    `{${range('-000001-01-01T00:00:00.000Z', at('08:00'))}}`,
    `{${MORNING},"maximumPoints":null}`,
    `{"from":"9",${MORNING},"maximumPoints":1,"maximumPoints":3e1}`,
    `{${MORNING},"maximumPoints":2.0}`,
    `{${MORNING},"maximumPoints":1e999,"maximumPoints":20}`,
    `{${MORNING},"maximumPoints":1e999}`,
    `{${MORNING},"machineId":"\\ud800"}`,
    ...['1', '5001', '2.5', '"30"', 'true', '-0', '[]'].map((value) => `{${MORNING},"maximumPoints":${value}}`),
    ...['null', '""', '" "', '3', '{}'].map((value) => `{${MORNING},"machineId":${value}}`),
    `{${MORNING},"accountScope":"account-a"}`,
    `{${range(at('11:00'), at('09:00'))}}`,
    `{${range('2026-07-15', at('09:00'))}}`,
    `{${range('2026-02-30T00:00:00.000Z', at('09:00'))}}`,
    `{"from":"${at('09:00')}"}`,
    `["${at('09:00')}","machine-one",null,"codex","${at('11:00')}"]`,
    ...['{}', '[]', 'null', '"text"', '3', '1e999', '{', "{'a':1}", '{"a":1,}', 'NaN'],
  ],
  three: [`{${MORNING},"maximumPoints":2}`],
  dense: [2, 3, 4, 5, 6, 7, 9, 14, 25, 40, 77, 120, 153, 1000].flatMap((maximum) => [
    `{${DAY},"maximumPoints":${maximum}}`,
    `{${range(at('01:30'), at('23:00'))},"maximumPoints":${maximum}}`,
  ]),
};

const TABLES = [
  'provider_quota_observations',
  'provider_quota_windows',
  'provider_quota_streams',
  'provider_quota_latest_heads',
];

/** An answer this large is told by its digest. */
const MAXIMUM_WRITTEN_BYTES = 6000;

const answered = telling(async (dbPath, question) => {
  const handler = createWebRpcHttpHandler({
    createDependencies: async () => ({
      // The router takes these two apart when it is made. No question here reaches them.
      skills: {},
      report: {
        getProviderQuotaHistory: (input) =>
          runPromise(queryProviderQuotaHistory({ ...input, dbPath, now: () => new Date(NOW) })),
      },
    }),
  });
  const response = await handler(
    new Request(`${ORIGIN}/rpc/quota/history`, {
      body: `{"json":${question}}`,
      headers: { 'content-type': 'application/json', host: new URL(ORIGIN).host },
      method: 'POST',
    }),
  );
  const { json } = await response.json();
  const answer = response.ok ? json : { error: { code: json.code, message: json.message, data: json.data ?? null } };
  const text = canonicalJson(answer);
  return {
    question,
    status: response.status,
    contentType: response.headers.get('content-type'),
    ...(text.length > MAXIMUM_WRITTEN_BYTES
      ? { digest: createHash('sha256').update(text).digest('hex'), points: answer.points.length }
      : { answer }),
  };
});

const lines = (items) => `[\n${items.map((item) => JSON.stringify(item)).join(',\n')}\n]`;

// The causes of the refusals go to the output of a server.
console.error = () => undefined;
const directory = await mkdtemp(path.join(tmpdir(), 'ai-usage-web-golden-'));
try {
  const stores = [];
  const exchanges = [];
  for (const [name, items] of Object.entries(BATCHES)) {
    const dbPath = path.join(directory, name, 'usage-store.sqlite');
    // One after the other, as a source makes them.
    for (const item of items) {
      await runPromise(
        importProviderQuotaBatch({ checkpointUpdates: [], dbPath, importedAt: new Date(NOW), items: [item] }),
      );
    }
    const database = new Database(dbPath);
    for (const table of TABLES) {
      const statement = database.query(`SELECT * FROM ${table} ORDER BY 1, 2, 3`);
      const rows = statement.values();
      stores.push(...rows.map((row) => ({ store: name, table, columns: statement.columnNames, row })));
    }
    for (const question of QUESTIONS[name]) {
      exchanges.push({ store: name, damage: null, ...(await answered(dbPath, question)) });
    }
    for (const [index, [damage, statement]] of Object.entries(DAMAGES_OF[name]).entries()) {
      const damagedPath = path.join(directory, `${name}-damage-${index}`, 'usage-store.sqlite');
      await mkdir(path.dirname(damagedPath), { mode: 0o700 });
      await writeFile(damagedPath, database.serialize(), { mode: 0o600 });
      const damaged = new Database(damagedPath);
      damaged.run(statement);
      damaged.close(true);
      for (const question of [`{${MORNING}}`, `{${MORNING},"maximumPoints":2}`]) {
        exchanges.push({ store: name, damage, ...(await answered(damagedPath, question)) });
      }
    }
    database.close(true);
  }
  const damages = lines(
    Object.values(DAMAGES_OF)
      .flatMap(Object.entries)
      .map(([name, statement]) => ({ name, statement })),
  );
  await Bun.write(
    path.join(import.meta.dir, 'quota-history.json'),
    `{\n"now": ${JSON.stringify(NOW)},\n"rows": ${lines(stores)},\n"damages": ${damages},\n"exchanges": ${lines(exchanges)}\n}\n`,
  );
} finally {
  await rm(directory, { force: true, recursive: true });
}
