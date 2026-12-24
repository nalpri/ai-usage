/**
 * Writes the golden files of this directory from the TypeScript store: `bun crates/ai-usage-store-writer/tests/golden/make.js`.
 * Synthetic data only, in a directory made for the run and removed after it.
 */
import { Database } from 'bun:sqlite';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const root = path.resolve(import.meta.dir, '../../../..');
const load = (file) => import(path.join(root, file));
const [
  { initializeUsageStore },
  {
    clearProviderQuotaCursors,
    importProviderQuotaBatch,
    recordProviderQuotaSourceAttempt,
    retainProviderQuotaObservations,
  },
  { runPromise, sync },
] = await Promise.all([
  load('packages/usage-store/src/testing.ts'),
  load('packages/usage-store/src/provider-quota-store.ts'),
  load('node_modules/effect/dist/Effect.js'),
]);

const write = (name, value) => Bun.write(path.join(import.meta.dir, name), `${JSON.stringify(value, null, 2)}\n`);

/** What a new store holds: every object in the order it was created, and the rows made with it. */
const freshStore = async (home) => {
  const dbPath = path.join(home, 'fresh', 'usage-store.sqlite');
  await runPromise(initializeUsageStore({ dbPath }));
  const database = new Database(dbPath, { readonly: true });
  try {
    return {
      userVersion: database.query('PRAGMA user_version').get().user_version,
      schema: database.query('SELECT type, name, tbl_name AS "table", sql FROM sqlite_schema ORDER BY rowid').all(),
      metadata: database.query('SELECT key, value FROM usage_store_metadata ORDER BY rowid').all(),
    };
  } finally {
    database.close(true);
  }
};

const MACHINE = 'machine-one';
const cursorOwner = { machineId: MACHINE, providerKey: 'codex', sourceKey: 'codex-rollout' };
const at = (time) => `2026-07-${time}:00.000Z`;

/** One reading of one window. The key is what its source would recognise it by. */
const reading = (time, usedPercent, { key, ...change } = {}) => ({
  observation: {
    accountScope: 'account-a',
    machineId: MACHINE,
    machineLabel: 'Machine one',
    observedAt: at(time),
    plan: 'pro',
    providerGeneratedAt: null,
    providerKey: 'codex',
    providerLabel: 'Codex',
    source: { confidence: 'authoritative', key: 'codex-app-server', mode: 'poll' },
    state: 'ok',
    windows: [
      {
        blocked: usedPercent === 100,
        group: null,
        id: 'codex:primary',
        label: '5h',
        limitSeconds: 18_000,
        remainingPercent: 100 - usedPercent,
        resetsAt: at('15T13:00'),
        scope: 'global',
        usedPercent,
      },
    ],
    ...change,
  },
  ...(key === undefined ? {} : { sourceEventKey: key }),
});
const rollout = { source: { confidence: 'historical', key: 'codex-rollout', mode: 'backfill' } };
const derived = { source: { confidence: 'derived', key: 'codex-derived', mode: 'push' } };
const cursor = (cursorKey, value) => ({ ...cursorOwner, cursor: value, cursorKey });
const importing = (items, checkpointUpdates = []) => ({
  input: { checkpointUpdates, importedAt: at('15T12:00'), items },
  operation: 'import',
});

/** Changes one instant of the latest observation of an account behind the back of the store. */
const respelled = (column, text) => ({
  input: {
    sql: `UPDATE provider_quota_observations SET ${column} = '${text}'
      WHERE id = (SELECT MAX(id) FROM provider_quota_observations WHERE account_scope = 'account-d')`,
  },
  operation: 'change',
});

const QUOTA_STEPS = [
  importing([]),
  importing([reading('15T10:00', 20, { key: 'one' })]),
  // The same again, then one that comes late, and one that is known.
  importing([reading('15T10:10', 20, { key: 'two' })]),
  importing([reading('15T10:05', 20, { key: 'three' }), reading('15T10:20', 90, { key: 'one' })]),
  importing([reading('15T10:20', 90, { key: 'one' })]),
  // An interval lasts less than 30 minutes, however often it is confirmed.
  importing([reading('15T10:29', 20), reading('15T10:30', 20)]),
  importing([reading('15T10:31', 100), reading('15T10:32', 20)]),
  // Other accounts, and none.
  importing([
    reading('15T10:33', 20, { accountScope: 'account-b' }),
    reading('15T10:33', 20, { accountScope: null }),
    reading('15T10:33', 21, { accountScope: '' }),
    reading('15T10:34', 20, { accountScope: null }),
  ]),
  // A better source is preferred to a later one.
  importing([
    reading('15T11:00', 30, { accountScope: 'account-c', ...rollout }),
    reading('15T10:59', 31, { accountScope: 'account-c', ...derived }),
    reading('15T11:01', 32, { accountScope: 'account-c', ...rollout }),
    reading('15T10:00', 33, { accountScope: 'account-c' }),
    reading('15T09:00', 34, { accountScope: 'account-c' }),
    reading('15T10:00', 35, { accountScope: 'account-c' }),
  ]),
  // The label of the machine and the time of the provider are not part of what was read.
  importing([
    reading('15T10:35', 20, { machineLabel: 'Renamed', providerGeneratedAt: at('15T10:34') }),
    reading('15T10:36', 20, { plan: null }),
  ]),
  // No word of reset credits, none left, and some.
  importing([
    reading('15T10:40', 20, { resetCreditSummary: { availableCount: 0, credits: null } }),
    reading('15T10:41', 20, { resetCreditSummary: { availableCount: 0, credits: [] } }),
    reading('15T10:42', 20, {
      resetCreditSummary: {
        credits: [{ status: 'available', grantedAt: null, expiresAt: at('31T00:00') }],
        availableCount: 1,
      },
    }),
    reading('15T10:43', 20),
  ]),
  importing([reading('15T10:44', 20, { state: 'unsupported', windows: [] })]),
  importing([reading('15T10:45', 20, { key: '' }), reading('15T10:46', 20, { key: '' })]),
  // The cursors move with what they stand for, or not at all.
  importing(
    [reading('15T08:10', 10, { key: 'rollout-1', ...rollout })],
    [cursor('b.jsonl', { offset: 120, 10: 'ten', a: [1.5, null], 9: 'nine' }), cursor('a.jsonl', null)],
  ),
  importing(
    [reading('15T08:20', 11, { key: 'rollout-2', ...rollout }), reading('15T08:30', 101, rollout)],
    [cursor('b.jsonl', { offset: 240 })],
  ),
  importing([], [cursor('b.jsonl', { offset: 360 })]),
  { input: { ...cursorOwner, attemptedAt: at('15T12:01'), cursorKey: 'poll', succeeded: false }, operation: 'attempt' },
  { input: { ...cursorOwner, attemptedAt: at('15T12:02'), cursorKey: 'poll', succeeded: true }, operation: 'attempt' },
  { input: { ...cursorOwner, attemptedAt: at('15T12:03'), cursorKey: 'poll', succeeded: false }, operation: 'attempt' },
  {
    input: { ...cursorOwner, attemptedAt: at('15T12:04'), cursorKey: 'b.jsonl', succeeded: true },
    operation: 'attempt',
  },
  { input: { ...cursorOwner, clearedAt: at('15T12:05'), cursorKeys: ['b.jsonl', 'unknown'] }, operation: 'clear' },
  { input: { ...cursorOwner, clearedAt: at('15T12:06'), cursorKeys: [] }, operation: 'clear' },
  { input: { ...cursorOwner, clearedAt: at('15T12:06'), cursorKeys: ['a.jsonl', ''] }, operation: 'clear' },
  // Readings of one hour, of which the first stays, and the only one of an account.
  importing([
    reading('01T10:59', 1),
    reading('01T11:05', 2, { key: 'thinned' }),
    reading('01T11:00', 3),
    reading('01T11:59', 4),
    reading('01T11:30', 5, { accountScope: 'account-old' }),
    reading('01T11:31', 6, { accountScope: 'account-old' }),
    reading('01T11:32', 7, { accountScope: 'account-old' }),
  ]),
  { input: { now: '2026-08-01T00:00:00.000Z' }, operation: 'retain' },
  { input: { now: '2026-08-01T00:00:00.000Z' }, operation: 'retain' },
  { input: { now: '2026-08-14T10:32:00.000Z' }, operation: 'retain' },
  { input: { now: '1969-12-31T23:59:59.999Z' }, operation: 'retain' },
  // Instants in a spelling no version writes are read as `Date.parse` reads them, and one that is none stays.
  importing([reading('16T10:00', 40, { accountScope: 'account-d' })]),
  respelled('last_observed_at', '2026-07-16T10:26:00Z'),
  importing([reading('16T10:05', 40, { accountScope: 'account-d' })]),
  respelled('last_observed_at', '2026-07-16T12:26:00.5+02:00'),
  importing([
    reading('16T10:26', 40, { accountScope: 'account-d' }),
    reading('16T10:27', 40, { accountScope: 'account-d' }),
  ]),
  respelled('last_observed_at', 'never'),
  importing([reading('16T10:28', 40, { accountScope: 'account-d' })]),
  respelled('first_observed_at', '2026-07-16T10:00:00Z'),
  importing([
    reading('16T10:29', 40, { accountScope: 'account-d' }),
    reading('16T10:30', 40, { accountScope: 'account-d' }),
  ]),
  respelled('first_observed_at', 'never'),
  importing([reading('16T10:31', 40, { accountScope: 'account-d' })]),
  // The last day that has a spelling of four digits.
  importing([
    reading('16T10:31', 40, { accountScope: 'account-e', observedAt: '9999-12-31T10:00:00.000Z' }),
    reading('16T10:31', 40, { accountScope: 'account-e', observedAt: '9999-12-31T10:01:00.000Z' }),
  ]),
];

const QUOTA_TABLES = {
  provider_quota_latest_heads: 'provider_key, machine_id, account_scope_key',
  provider_quota_observations: 'id',
  provider_quota_source_events: 'provider_key, machine_id, source_key, source_event_key',
  provider_quota_source_state: 'provider_key, machine_id, source_key, cursor_key',
  provider_quota_streams: 'provider_key, machine_id, account_scope_key, source_key',
  provider_quota_windows: 'observation_id, provider_window_id',
  usage_store_metadata: 'key',
};

/** Each step with what it answered, or how it failed, and the tables it changed. */
const quotaSteps = async (home) => {
  const dbPath = path.join(home, 'quota', 'usage-store.sqlite');
  const operations = {
    attempt: (input) =>
      recordProviderQuotaSourceAttempt({ ...input, attemptedAt: new Date(input.attemptedAt), dbPath }),
    change: ({ sql }) =>
      sync(() => {
        const database = new Database(dbPath);
        database.exec(sql);
        database.close(true);
      }),
    clear: (input) => clearProviderQuotaCursors({ ...input, clearedAt: new Date(input.clearedAt), dbPath }),
    import: (input) => importProviderQuotaBatch({ ...input, dbPath, importedAt: new Date(input.importedAt) }),
    retain: (input) => retainProviderQuotaObservations({ dbPath, now: Date.parse(input.now) }),
  };
  await runPromise(initializeUsageStore({ dbPath }));
  const steps = [];
  const known = {};
  for (const { input, operation } of QUOTA_STEPS) {
    const outcome = await runPromise(operations[operation](input)).then(
      (result) => ({ result: result ?? null }),
      (error) => ({ failure: String(error).replace(dbPath, '<store>') }),
    );
    const database = new Database(dbPath, { readonly: true });
    const tables = {};
    for (const [table, order] of Object.entries(QUOTA_TABLES)) {
      const rows = database.query(`SELECT * FROM ${table} ORDER BY ${order}`).values();
      if (JSON.stringify(rows) !== JSON.stringify(known[table])) {
        known[table] = rows;
        tables[table] = rows;
      }
    }
    database.close(true);
    steps.push({ input, operation, ...outcome, tables });
  }
  return steps;
};

const directory = await mkdtemp(path.join(tmpdir(), 'ai-usage-store-golden-'));
try {
  await write('fresh-store.json', await freshStore(directory));
  const steps = await quotaSteps(directory);
  await Bun.write(
    path.join(import.meta.dir, 'quota-steps.json'),
    `[\n${steps.map((step) => JSON.stringify(step)).join(',\n')}\n]\n`,
  );
} finally {
  await rm(directory, { force: true, recursive: true });
}
