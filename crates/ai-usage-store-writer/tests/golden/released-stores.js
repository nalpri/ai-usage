/**
 * Writes `released-stores.json`: one store for each schema that a released version made, filled by the code of that
 * version. Synthetic data only.
 *
 *     HOME=<empty directory> bun crates/ai-usage-store-writer/tests/golden/released-stores.js <effect 3 package>
 *
 * The commits are read from the history of this repository. The older ones need the package `effect` 3, which is no longer
 * installed here. This file changes only when a version with another schema is released.
 */
import { Database } from 'bun:sqlite';
import { mkdir, mkdtemp, readdir, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { definitionsOf, rowsOf } from './stores.js';

/** The first commit of each schema, the oldest first. */
const COMMITS = [
  '7bb9304b',
  '85b7c2a7',
  '2010473b',
  'c60a6dd8',
  '4e2cc48d',
  'f4f96503',
  '72c648ea',
  '2be3c4f0',
  '8e637c51',
  '6ea7c5c4',
  '4088634a',
  'fbb8c50b',
  '2e1a3660',
  'f2215a21',
  '88b45743',
  'e759be2b',
  '768a377a',
  'a97ac18e',
  '9929579e',
  '422c15c5',
];
const root = path.resolve(import.meta.dir, '../../../..');

const EFFECT_3 = /^[~^]?3\./;

const exists = (file) => Bun.file(file).exists();

const importFrom = async (directory, names) => {
  const modules = {};
  for (const name of names) {
    const file = path.join(directory, `${name}.ts`);
    if (await exists(file)) {
      Object.assign(modules, { ...(await import(file)), ...modules });
    }
  }
  return modules;
};

/** Makes and fills a store with the code of a checkout. It runs in a process of its own. */
const fill = async (checkout, dbPath) => {
  const store = await importFrom(path.join(checkout, 'packages/usage-store/src'), [
    'testing',
    'index',
    'connections',
    'writer',
    'reader',
  ]);
  const { actualCost, normalizeUsageRow } = await importFrom(path.join(checkout, 'packages/report-core/src'), [
    'usage-row',
    'index',
  ]);
  const effect = path.join(checkout, 'node_modules/effect/dist');
  const { runPromise } = await import(
    (await exists(`${effect}/Effect.js`)) ? `${effect}/Effect.js` : `${effect}/esm/Effect.js`
  );
  const row = (name, source, change = {}) => ({
    ...normalizeUsageRow({
      calls: 1,
      cost: actualCost(null),
      date: new Date('2026-06-01T10:00:00.000Z'),
      durationMs: 1000,
      endDate: new Date('2026-06-01T10:01:00.000Z'),
      harness: 'Codex',
      model: 'gpt-5',
      name,
      project: 'ai-usage',
      provider: 'OpenAI',
      tokens: { cr: 7, cw: 5, in: 10, out: 20 },
      ...change,
    }),
    source: { harnessKey: 'codex', ...source },
  });
  const imports = [
    [
      { id: 'machine-b', label: 'zulu' },
      '2026-06-02T12:00:00.000Z',
      [
        row('A plain Session', { sourcePath: '/home/fixture/work', sourceSessionId: 'session-plain' }),
        row('A day of a harness that knows no Session', { harnessKey: 'cursor' }),
        row(`Cut inside a character ${'😀'.slice(0, 1)}`, { sourceSessionId: 'session-cut' }),
        row(
          'With savings',
          { sourceSessionId: 'session-saved' },
          { rtkCommandCount: 3, rtkInputTokens: 100, rtkOutputTokens: 40, rtkSavedTokens: 60 },
        ),
      ],
    ],
    [
      { id: 'machine-a', label: 'Élan' },
      '2026-06-03T12:00:00.000Z',
      [row('Names é, 😀 and "quotes"', { sourceSessionId: 'session-a' }, { linesAdded: 4, linesDeleted: 1, turns: 2 })],
    ],
    [
      { id: 'machine-c', label: 'eclair' },
      '2026-06-04T12:00:00.000Z',
      [row('A third machine', { sourceSessionId: 'session-c' })],
    ],
    [
      { id: 'machine-c', label: 'Eclair' },
      '2026-06-05T12:00:00.000Z',
      [row('Seen last', { sourceSessionId: 'session-d' }, { endDate: null })],
    ],
  ];
  // The first import makes the store. Its first versions knew no other way.
  for (const [machine, importedAt, rows] of imports) {
    await runPromise(store.importLocalRows({ dbPath, importedAt: new Date(importedAt), machine, rows }));
  }
};

/** A checkout whose packages see each other, and the other packages of this one. */
const checkOut = async (commit, checkout, effect3) => {
  await mkdir(path.join(checkout, 'node_modules/@ai-usage'), { recursive: true });
  await Bun.$`git -C ${root} archive ${commit} packages apps package.json | tar -x -C ${checkout}`.quiet();
  const installed = path.join(root, 'node_modules');
  for (const name of await readdir(installed)) {
    if (name !== '@ai-usage' && name !== 'effect') {
      await symlink(path.join(installed, name), path.join(checkout, 'node_modules', name));
    }
  }
  const manifests = [...new Bun.Glob('{packages,apps}/*/package.json').scanSync(checkout)];
  let effect = path.join(installed, 'effect');
  for (const manifest of [...manifests, 'package.json']) {
    const { catalog, dependencies, name, workspaces } = await Bun.file(path.join(checkout, manifest)).json();
    if (name.startsWith('@ai-usage/')) {
      await symlink(path.join(checkout, path.dirname(manifest)), path.join(checkout, 'node_modules', name));
    }
    if ([catalog, dependencies, workspaces?.catalog].some((of) => EFFECT_3.test(of?.effect ?? ''))) {
      effect = effect3;
    }
  }
  await symlink(effect, path.join(checkout, 'node_modules/effect'));
};

const DIGEST = 'a'.repeat(64);
const DIGEST_COLUMN = /hash|digest|fingerprint|_sha/;
const JSON_COLUMN = /json|payload/;

const quota = (id, change) => ({
  account_scope: 'account-a',
  content_hash: DIGEST,
  first_observed_at: '2026-06-01T10:00:00.000Z',
  id,
  last_observed_at: '2026-06-01T10:05:00.000Z',
  machine_id: 'machine-b',
  provider_key: 'codex',
  provider_label: 'Codex',
  source_confidence: 'authoritative',
  source_key: 'codex-app-server',
  source_mode: 'poll',
  state: 'ok',
  ...change,
});

const executor = (id, observedAt, fingerprint, change) => ({
  account_fingerprint: fingerprint,
  auth_evidence: 'exit 0',
  auth_state: 'logged-in',
  harness: 'codex',
  id,
  machine_id: 'machine-b',
  observed_at: observedAt,
  outcome: 'observed',
  ...change,
});

const review = (id, state, change) => ({
  action: 'read-only-review',
  attempt_id: id,
  candidate_id: 'candidate',
  executor_harness: 'codex',
  idempotency_key: id,
  machine_id: 'machine-b',
  requested_at: '2026-06-01T10:00:00.000Z',
  source_session_id: 'session-plain',
  state,
  target_harness: 'claude',
  updated_at: '2026-06-01T10:09:00.000Z',
  ...change,
});

const skill = (id, harness, machine) => ({
  first_observed_at: '2026-06-01T10:00:00.000Z',
  harness_key: harness,
  id,
  last_observed_at: '2026-06-01T10:00:00.000Z',
  machine_id: machine,
  observation_key: `call-${id}`,
  observed_at: '2026-06-01T10:00:00.000Z',
  session_id: 'session-plain',
  skill_name: 'a-skill',
  tier: 'declared',
});

/** What the migration reads apart from the usage rows. A table that the store does not have is left out. */
const ROWS = {
  executor_observations: [
    executor(1, '2026-06-01T10:00:00.000Z', 'a'.repeat(16)),
    executor(2, '2026-06-02T10:00:00.000Z', 'b'.repeat(16)),
    executor(3, '2026-06-03T10:00:00.000Z', 'b'.repeat(16)),
    executor(4, '2026-06-04T10:00:00.000Z', null, { auth_state: 'logged-out' }),
    executor(5, '2026-06-05T10:00:00.000Z', 'not a fingerprint'),
    executor(6, 'no instant', 'c'.repeat(16)),
    executor(7, '2026-06-06T10:00:00.000Z', 'd'.repeat(16), { auth_evidence: ' ' }),
    executor(8, '2026-06-01T10:00:00.000Z', 'e'.repeat(16), { harness: 'claude-code' }),
  ],
  provider_quota_observations: [
    quota(1),
    quota(2, { first_observed_at: '2026-06-02T10:00:00.000Z' }),
    quota(3, { first_observed_at: '2026-06-02T10:00:00.000Z' }),
    quota(4, { first_observed_at: '2026-06-03T10:00:00.000Z', source_confidence: 'historical' }),
    quota(5, { account_scope: null, source_confidence: 'historical', source_key: 'codex-rollout' }),
    quota(6, { account_scope: null, source_confidence: 'derived', source_key: 'codex-rollout' }),
    quota(7, { machine_id: 'machine-a', provider_key: 'claude' }),
  ],
  provider_quota_latest_heads: [
    ['codex', 'machine-b', 'account-a', 3, 0],
    ['codex', 'machine-b', '', 6, 1],
    ['claude', 'machine-a', 'account-a', 7, 0],
  ].map(([provider_key, machine_id, account_scope_key, observation_id, confidence_rank]) => ({
    account_scope_key,
    confidence_rank,
    first_observed_at: observation_id === 3 ? '2026-06-02T10:00:00.000Z' : '2026-06-01T10:00:00.000Z',
    machine_id,
    observation_id,
    provider_key,
  })),
  provider_quota_streams: [
    ['codex', 'machine-b', 'account-a', 'codex-app-server'],
    ['codex', 'machine-b', null, 'codex-rollout'],
    ['claude', 'machine-a', 'account-a', 'codex-app-server'],
  ].map(([provider_key, machine_id, account_scope, source_key]) => ({
    account_scope,
    account_scope_key: account_scope === null ? 'n:' : `s:${account_scope}`,
    machine_id,
    provider_key,
    source_key,
  })),
  review_attempts: [
    review('done', 'finished', { ended_at: '2026-06-01T10:05:00.000Z' }),
    review('lost-ended', 'lost', { ended_at: '2026-06-01T10:06:00.000Z' }),
    review('lost-open', 'lost'),
    review('running', 'running'),
  ],
  skill_observations: [
    skill(1, 'claude', 'machine-a'),
    skill(2, 'codex', 'machine-b'),
    skill(3, 'cursor', 'machine-b'),
  ],
};

const textFor = (column) => {
  if (DIGEST_COLUMN.test(column)) {
    return DIGEST;
  }
  if (JSON_COLUMN.test(column)) {
    return '{}';
  }
  return column.endsWith('_at') ? '2026-06-01T10:00:00.000Z' : `a ${column}`;
};

/** One row that keeps the checks of a table, so that no table is empty. */
const rowFor = (database, table, sql) => {
  const required = database
    .query(`PRAGMA table_info(${table})`)
    .all()
    .filter(({ dflt_value, notnull, pk }) => (notnull === 1 || pk > 0) && dflt_value === null);
  return Object.fromEntries(
    required.map(({ name, type }) => {
      const [, words] = new RegExp(`\\b${name} IN\\s*\\(\\s*([^)]+?)\\s*\\)`).exec(sql) ?? [];
      if (words) {
        return [name, database.query(`SELECT ${words.split(',')[0]} AS value`).get().value];
      }
      return [name, type === 'INTEGER' || type === 'REAL' ? 1 : textFor(name)];
    }),
  );
};

const insert = (database, table, row) => {
  const columns = new Set(
    database
      .query(`PRAGMA table_info(${table})`)
      .all()
      .map(({ name }) => name),
  );
  const names = Object.keys(row).filter((name) => columns.has(name));
  database
    .query(`INSERT INTO ${table} (${names.join(', ')}) VALUES (${names.map(() => '?').join(', ')})`)
    .run(...names.map((name) => row[name]));
};

const [first, ...others] = process.argv.slice(2);
if (first === 'fill') {
  await fill(...others);
} else {
  const effect3 = path.resolve(first);
  const home = await mkdtemp(path.join(tmpdir(), 'released-stores-'));
  try {
    const definitions = [];
    const stores = [];
    for (const commit of COMMITS) {
      const checkout = path.join(home, commit);
      const dbPath = path.join(home, `${commit}-store`, 'usage-store.sqlite');
      await checkOut(commit, checkout, effect3);
      await mkdir(path.dirname(dbPath), { mode: 0o700 });
      await Bun.$`cd ${checkout} && bun --no-env-file ${import.meta.path} fill ${checkout} ${dbPath}`;
      const database = new Database(dbPath);
      database.exec('PRAGMA foreign_keys = OFF');
      for (const { name, sql } of database.query("SELECT name, sql FROM sqlite_schema WHERE type = 'table'").all()) {
        if (database.query(`SELECT 1 FROM ${name}`).get() === null) {
          for (const row of ROWS[name] ?? [rowFor(database, name, sql)]) {
            insert(database, name, row);
          }
        }
      }
      stores.push({
        commit,
        userVersion: database.query('PRAGMA user_version').get().user_version,
        schema: definitionsOf(database, definitions),
        rows: rowsOf(database),
      });
      database.close(true);
    }
    await Bun.write(
      path.join(import.meta.dir, 'released-stores.json'),
      `${JSON.stringify({ definitions, stores }, null, 1)}\n`,
    );
  } finally {
    await rm(home, { force: true, recursive: true });
  }
}
