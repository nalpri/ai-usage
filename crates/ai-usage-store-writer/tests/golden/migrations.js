/**
 * Writes `migrations.json`: what the TypeScript store makes of each store in `released-stores.json`, and of stores in
 * states that only a change can bring about.
 *
 *     HOME=<empty directory> bun crates/ai-usage-store-writer/tests/golden/migrations.js
 */
import { Database } from 'bun:sqlite';
import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { build, definitionsOf, rowsOf } from './stores.js';

const NOW = '2026-12-05T10:00:00.000Z';
const RealDate = Date;
globalThis.Date = class extends RealDate {
  constructor(...given) {
    super(...(given.length === 0 ? [NOW] : given));
  }
  static now() {
    return RealDate.parse(NOW);
  }
};

const root = path.resolve(import.meta.dir, '../../../..');
const [{ initializeUsageStore }, { usageContentHash }, { result, runPromise }] = await Promise.all([
  import(path.join(root, 'packages/usage-store/src/testing.ts')),
  import(path.join(root, 'packages/report-core/src/merge-bundle.ts')),
  import(path.join(root, 'node_modules/effect/dist/Effect.js')),
]);
const released = await Bun.file(path.join(import.meta.dir, 'released-stores.json')).json();
const { definitions } = released;
const storeOf = (commit) => released.stores.findIndex((store) => store.commit === commit);
const latest = released.stores.length - 1;

/** The table without a check that came later, as a version in between made it. */
const without = (table, check, instead = '') => {
  const { sql } = released.stores[latest].schema
    .map((place) => definitions[place])
    .find(({ name, type }) => type === 'table' && name === table);
  if (!sql.includes(check)) {
    throw new Error(`No such check: ${check}`);
  }
  return `
    ALTER TABLE ${table} RENAME TO kept;
    ${sql.replace(check, instead)};
    INSERT INTO ${table} SELECT * FROM kept;
    DROP TABLE kept;`;
};
const WAITING_MARKERS = "UPDATE usage_store_metadata SET value = 0 WHERE key LIKE 'migration.%';";

const CASES = [
  ...released.stores.map(({ commit, userVersion }, store) => ({
    name: `version ${userVersion} of ${commit}`,
    store,
  })),
  { name: 'version 1', store: storeOf('f4f96503'), change: 'PRAGMA user_version = 1' },
  {
    name: 'version 2 without the table of the local machine',
    store: storeOf('72c648ea'),
    change: 'DROP TABLE usage_local_machine; PRAGMA user_version = 2',
  },
  { name: 'version 3 with the tables of today', store: latest, change: 'PRAGMA user_version = 3' },
  {
    name: 'a table of somebody else beside version 4',
    store: storeOf('88b45743'),
    change: "CREATE TABLE foreign_notes (note TEXT); INSERT INTO foreign_notes VALUES ('kept')",
  },
  {
    name: 'no quota projections',
    store: latest,
    change: 'DROP TABLE provider_quota_streams; DROP TABLE provider_quota_latest_heads',
  },
  { name: 'no state of the Skill collection', store: latest, change: 'DROP TABLE skill_observation_collection_state' },
  { name: 'an index less', store: latest, change: 'DROP INDEX idx_provider_quota_range_all' },
  {
    name: 'a counter less',
    store: latest,
    change: "DELETE FROM usage_store_metadata WHERE key = 'machine_fleet_generation'",
  },
  { name: 'no account changes', store: latest, change: 'DROP TABLE executor_account_changes' },
  {
    name: 'run states without their check',
    store: latest,
    change: `
      ${without('work_fact_run_state', " CHECK (outcome_code IS NULL OR outcome_code = 'unauthenticated')")}
      INSERT INTO work_fact_run_state (source_id, machine_id, ran_at, observed, failed, disabled, outcome_code) VALUES
        ('known', 'machine-b', '2026-06-01T10:00:00.000Z', 0, 1, 0, 'unauthenticated'),
        ('unknown', 'machine-b', '2026-06-01T10:00:00.000Z', 0, 1, 0, 'elsewhere')`,
  },
  {
    name: 'review attempts with an earlier check and an earlier index',
    store: latest,
    change: `
      ${without('review_attempts', ", 'operator-declared-ended')", ')')}
      CREATE UNIQUE INDEX idx_review_attempts_live_identity ON review_attempts(idempotency_key)
        WHERE state IN ('requested', 'starting', 'running')`,
  },
  {
    name: 'no time of the last message of a Claude Desktop Session',
    store: latest,
    change: 'ALTER TABLE claude_desktop_sessions DROP COLUMN latest_user_frame_at',
  },
  {
    name: 'rows of today that wait for every migration',
    store: latest,
    change: `${WAITING_MARKERS} UPDATE usage_rows SET machine_label = '', fleet_metadata_valid = 0;`,
  },
  ...['c60a6dd8', '422c15c5'].map((commit) => ({
    name: `rows of ${commit} that break a rule`,
    store: storeOf(commit),
    change: `
      ${commit === '422c15c5' ? WAITING_MARKERS : ''}
      UPDATE usage_rows SET row_json = '{' WHERE row_key LIKE '%session-plain';
      UPDATE usage_rows SET row_json = replace(row_json, 'With savings', 'With changes') WHERE row_key LIKE '%session-saved';
      UPDATE usage_rows SET content_hash = 'another' WHERE row_key LIKE 'v1:machine-b:cursor:%';
      UPDATE usage_rows SET source_fingerprint = 'another' WHERE row_key LIKE '%session-cut';
      UPDATE usage_rows SET status = 'deleted' WHERE row_key LIKE '%session-c';
      UPDATE usage_rows SET last_seen_at = 'never' WHERE row_key LIKE '%session-a';
      UPDATE usage_rows SET active_date = NULL WHERE row_key LIKE '%session-d'`,
  })),
  {
    name: 'a damaged row without a key and one with bytes for it',
    store: storeOf('7bb9304b'),
    change: `
      UPDATE usage_rows SET row_key = NULL, row_json = '{' WHERE row_key LIKE '%session-plain';
      UPDATE usage_rows SET row_key = CAST(row_key AS BLOB), row_json = '{' WHERE row_key LIKE '%session-cut'`,
  },
  ...Object.entries({ 'bytes for a key': 'CAST(row_key AS BLOB)', 'no key': 'NULL' }).map(([what, key]) => ({
    name: `rows of today with ${what}`,
    store: latest,
    change: `
      ${WAITING_MARKERS}
      UPDATE usage_rows SET row_json = '{' WHERE row_key LIKE '%session-plain';
      UPDATE usage_rows SET machine_label = '', fleet_metadata_valid = 0 WHERE row_key LIKE '%session-a';
      UPDATE usage_rows SET row_key = ${key}`,
  })),
  {
    name: 'markers that are no whole numbers',
    store: storeOf('88b45743'),
    change: `
      UPDATE usage_store_metadata SET value = 1.5 WHERE key = 'migration.merge-row-v3-vcs';
      UPDATE usage_store_metadata SET value = 'done' WHERE key = 'migration.rtk-contributions-v1';
      UPDATE usage_store_metadata SET value = x'01ff' WHERE key = 'migration.machine-fleet-order-v1'`,
  },
  {
    name: 'metadata without a name',
    store: storeOf('88b45743'),
    change: "INSERT INTO usage_store_metadata VALUES (NULL, 1), (x'6d696772', 0), (x'ff', 0)",
  },
  {
    name: 'accounts seen at instants in other spellings, and on a machine without a visible name',
    store: latest,
    change: `
      DROP TABLE executor_account_changes;
      INSERT INTO executor_observations (
        machine_id, harness, observed_at, auth_state, auth_evidence, account_fingerprint, outcome
      ) VALUES
        ('machine-b', 'codex', '2026-07-01', 'logged-in', 'exit 0', 'ffffffffffffffff', 'observed'),
        ('machine-c', 'codex', '2026-07-01T10:00:00.5+02:00', 'logged-in', 'exit 0', 'ffffffffffffffff', 'observed'),
        ('machine-c', 'codex', '+012026-07-01T10:00:00Z', 'logged-in', 'exit 0', 'eeeeeeeeeeeeeeee', 'observed'),
        (char(65279), 'codex', '2026-07-01T10:00:00.000Z', 'logged-in', 'exit 0', 'ffffffffffffffff', 'observed')`,
  },
  // These cannot be migrated.
  { name: 'a negative version', store: storeOf('88b45743'), change: 'PRAGMA user_version = -1' },
  { name: 'version 6', store: latest, change: 'PRAGMA user_version = 6' },
  {
    name: 'a view with the name of a table',
    store: 0,
    change: 'CREATE VIEW served_report_rows AS SELECT 1 AS incompatible',
  },
  {
    name: 'version 2 with an older served projection',
    store: latest,
    change: `
      DROP INDEX idx_served_report_rows_local_time_cell;
      ALTER TABLE served_report_rows DROP COLUMN local_time_weekday;
      ALTER TABLE served_report_rows DROP COLUMN local_time_hour;
      PRAGMA user_version = 2`,
  },
  {
    name: 'a table of the local machine that is not the one of the store',
    store: storeOf('6ea7c5c4'),
    change: 'DROP TABLE usage_local_machine; CREATE TABLE usage_local_machine (machine_id TEXT, machine_label TEXT)',
  },
  {
    name: 'more quota streams than can be read',
    store: storeOf('6ea7c5c4'),
    change: `
      DROP TABLE provider_quota_streams;
      WITH RECURSIVE numbers(number) AS (SELECT 100 UNION ALL SELECT number + 1 FROM numbers WHERE number < 10100)
      INSERT INTO provider_quota_observations (
        id, provider_key, provider_label, account_scope, machine_id, source_key, source_mode, source_confidence, state,
        first_observed_at, last_observed_at, content_hash
      )
      SELECT number, 'codex', 'Codex', 'account-' || number, 'machine-b', 'codex-app-server', 'poll', 'authoritative', 'ok',
        '2026-06-01T10:00:00.000Z', '2026-06-01T10:00:00.000Z', 'a' FROM numbers`,
  },
];

const read = (dbPath, of) => {
  const database = new Database(dbPath, { readonly: true });
  try {
    return of(database);
  } finally {
    database.close(true);
  }
};

const databaseOf = (parent, { name }) => path.join(parent, name.replaceAll(' ', '-'), 'usage-store.sqlite');

const migrated = async (parent, one) => {
  const { change, name, store } = one;
  const dbPath = databaseOf(parent, one);
  const directory = path.dirname(dbPath);
  await mkdir(directory, { mode: 0o700 });
  build(dbPath, released.stores[store], definitions, change);
  const before = read(dbPath, rowsOf);
  const opened = await runPromise(result(initializeUsageStore({ dbPath })));
  if (opened._tag === 'Failure') {
    const { message, reason } = opened.failure;
    return {
      name,
      store,
      change,
      failure: { reason, message: message.replace(`openUsageStoreWriter ${dbPath}: `, '') },
    };
  }
  const snapshots = path.join(directory, 'backups/pre-migration');
  const [manifest] = (await readdir(snapshots).catch(() => [])).filter((file) => file.endsWith('.json'));
  const {
    bytes: _bytes,
    sha256: _sha256,
    ...snapshot
  } = manifest ? { file: manifest, ...(await Bun.file(path.join(snapshots, manifest)).json()) } : {};
  return read(dbPath, (database) => {
    const rows = rowsOf(database);
    const isChanged = (table) => JSON.stringify(before[table]) !== JSON.stringify(rows[table]);
    const changed = [...new Set([...Object.keys(before), ...Object.keys(rows)])].filter(isChanged);
    return {
      name,
      store,
      change,
      snapshot: manifest ? snapshot : null,
      schema: definitionsOf(database, definitions),
      changedRows: Object.fromEntries(changed.map((table) => [table, rows[table] ?? []])),
    };
  });
};

/** Rows that still say what RTK saved, as no released version left them. One has a key, one has bytes and one nothing. */
const rowsWithSavings = (dbPath) => {
  const rows = read(dbPath, (database) => database.query('SELECT row_key, row_json FROM usage_rows').all());
  const keys = { 'session-saved': 'row_key', 'session-c': 'CAST(row_key AS BLOB)', 'session-d': 'NULL' };
  const changes = Object.entries(keys).map(([session, key], place) => {
    const { row_json, row_key } = rows.find((one) => one.row_key.endsWith(session));
    const { contentHash: _contentHash, ...row } = JSON.parse(row_json);
    const saving = { ...row, rtkCommandCount: 3, rtkInputTokens: 100, rtkOutputTokens: 40, rtkSavedTokens: 60 + place };
    const json = JSON.stringify({ ...saving, contentHash: usageContentHash(saving) });
    return `UPDATE usage_rows SET row_json = '${json.replaceAll("'", "''")}', row_key = ${key} WHERE row_key = '${row_key}';`;
  });
  return { name: 'rows that say what RTK saved', store: latest, change: [WAITING_MARKERS, ...changes].join('\n') };
};

const home = await mkdtemp(path.join(tmpdir(), 'migrations-'));
try {
  const known = definitions.length;
  const cases = [];
  for (const one of CASES) {
    cases.push(await migrated(home, one));
  }
  cases.push(await migrated(home, rowsWithSavings(databaseOf(home, CASES[latest]))));
  // What the store does when one table is gone: whether it keeps a copy, or why it fails.
  const withoutTable = {};
  const tables = released.stores[latest].schema
    .map((place) => definitions[place])
    .filter(({ type }) => type === 'table');
  for (const { name } of tables) {
    const { failure, snapshot } = await migrated(home, {
      name: `without ${name}`,
      store: latest,
      change: `DROP TABLE ${name}`,
    });
    withoutTable[name] = failure ? failure.message : snapshot !== null;
  }
  await Bun.write(
    path.join(import.meta.dir, 'migrations.json'),
    `${JSON.stringify({ now: NOW, addedDefinitions: definitions.slice(known), withoutTable, cases }, null, 1)}\n`,
  );
} finally {
  await rm(home, { force: true, recursive: true });
}
