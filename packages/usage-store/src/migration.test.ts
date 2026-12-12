import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, test } from 'bun:test';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { ProviderQuotaObservation } from '@ai-usage/report-core/provider-quota';
import { completeSkillObservationCollection } from '@ai-usage/report-core/skill-observation';
import { actualCost, normalizeUsageRow } from '@ai-usage/report-core/usage-row';
import { Effect } from 'effect';
import { queryExecutorAccountChanges } from './executor-observation-store';
import { MAX_PROVIDER_QUOTA_STREAMS } from './provider-quota-store';
import {
  queryClaudeDesktopSessions,
  queryLatestExecutorObservations,
  queryLatestProviderQuotaObservations,
  queryProviderQuotaObservations,
  querySkillObservations,
  queryUsageLocalMachine,
  USAGE_STORE_SCHEMA_VERSION,
  type UsageStoreError,
} from './reader';
import { queryUsageStoreGeneration } from './report-rows';
import { SERVED_REPORT_PROJECTION_SCHEMA_VERSION } from './served-revision';
import {
  importClaudeDesktopSessions,
  importExecutorObservations,
  importLocalRows,
  importProviderQuotaBatch,
  importSkillObservations,
  initializeUsageStore,
  updateUsageMachineLabel,
} from './writer';

const temporaryRoots: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryRoots.splice(0).map((root) => rm(root, { force: true, recursive: true })));
});

interface SchemaObject {
  readonly name: string;
  readonly sql: string | null;
  readonly tbl_name: string;
  readonly type: string;
}

const durableTables = [
  'checkout_status_observations',
  'executor_observations',
  'claude_desktop_collection_state',
  'claude_desktop_sessions',
  'claude_desktop_turn_declarations',
  'jira_issue_observations',
  'provider_quota_observations',
  'pull_request_observations',
  'served_report_revisions',
  'skill_observation_collection_state',
  'skill_observations',
  'usage_local_machine',
  'usage_rows',
  'work_fact_run_state',
] as const;

const readUserVersion = (db: Database): number =>
  (db.query('PRAGMA user_version').get() as { user_version: number }).user_version;

const readSchema = (db: Database): SchemaObject[] =>
  db
    .query("SELECT type, name, tbl_name, sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name")
    .all() as SchemaObject[];

const readMetadata = (db: Database): Array<{ key: string; value: number }> =>
  db.query('SELECT key, value FROM usage_store_metadata ORDER BY key').all() as Array<{ key: string; value: number }>;

const readCounts = (db: Database): Record<string, number> =>
  Object.fromEntries(
    durableTables.map((table) => [
      table,
      (db.query(`SELECT COUNT(*) AS count FROM ${table}`).get() as { count: number }).count,
    ]),
  );

// Every row of every table as sorted JSON lines; WITHOUT ROWID tables have no rowid to order by.
const readTableRows = (db: Database): Record<string, string[]> =>
  Object.fromEntries(
    (
      db
        .query("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
        .all() as Array<{ name: string }>
    ).map(({ name }) => [
      name,
      db
        .query(`SELECT * FROM "${name}"`)
        .all()
        .map((row) => JSON.stringify(row))
        .sort(),
    ]),
  );

const SCHEMA_FOUR_OUTBOX_OBJECTS = [
  'idx_replication_outbox_fact_history',
  'idx_replication_outbox_ready',
  'replication_outbox_events',
  'replication_outbox_state',
] as const;

const schemaFourOutboxNames = new Set<string>(SCHEMA_FOUR_OUTBOX_OBJECTS);

const isSchemaFourOutboxObject = ({ name }: SchemaObject): boolean => schemaFourOutboxNames.has(name);

const withoutSchemaFourOutboxRows = (rows: Record<string, string[]>): Record<string, string[]> =>
  Object.fromEntries(Object.entries(rows).filter(([table]) => !schemaFourOutboxNames.has(table)));

// Verbatim `replicationOutboxSchemaSql` as usage schema 4 executed it inside `migrate()` (main
// 88b45743, packages/replication-outbox/src/index.ts). Schema 5 deleted that package, so this
// fixture is the remaining record of the objects the 4 -> 5 migration drops.
const SCHEMA_FOUR_OUTBOX_SQL = `
  CREATE TABLE IF NOT EXISTS replication_outbox_state (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    device_id TEXT NOT NULL,
    stream_id TEXT NOT NULL CHECK (stream_id IN ('usage-v1', 'memory-v1')),
    next_generation INTEGER NOT NULL CHECK (next_generation > 0),
    acknowledged_through_generation INTEGER NOT NULL DEFAULT 0
      CHECK (acknowledged_through_generation >= 0),
    previous_ack_proof TEXT CHECK (previous_ack_proof IS NULL OR length(previous_ack_proof) = 64),
    last_acknowledged_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  ) STRICT;

  CREATE TABLE IF NOT EXISTS replication_outbox_events (
    event_id             TEXT PRIMARY KEY,
    generation           INTEGER NOT NULL CHECK (generation > 0),
    fact_key             TEXT NOT NULL CHECK (length(fact_key) BETWEEN 1 AND 512),
    content_hash         TEXT NOT NULL CHECK (length(content_hash) = 64),
    change_kind          TEXT NOT NULL,
    payload              TEXT NOT NULL CHECK (json_valid(payload)),
    state                TEXT NOT NULL CHECK (
      state IN ('pending', 'in-flight', 'acknowledged', 'blocked')
    ),
    enqueued_at          TEXT NOT NULL,
    attempt_count        INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
    next_attempt_at      TEXT,
    last_error_code      TEXT CHECK (last_error_code IS NULL OR length(last_error_code) BETWEEN 1 AND 128),
    acknowledged_at      TEXT,
    UNIQUE (generation, fact_key, content_hash),
    CHECK (
      (state = 'acknowledged' AND acknowledged_at IS NOT NULL)
      OR (state <> 'acknowledged' AND acknowledged_at IS NULL)
    )
  ) STRICT;

  CREATE INDEX IF NOT EXISTS idx_replication_outbox_ready
    ON replication_outbox_events(state, next_attempt_at, generation);
  CREATE INDEX IF NOT EXISTS idx_replication_outbox_fact_history
    ON replication_outbox_events(fact_key, generation);
`;

const SCHEMA_FOUR_MACHINE = { id: 'schema-four-machine', label: 'Schema four machine' };

// A store populated through the public writer: usage rows, skill observations, a quota
// observation, the local machine and a current served revision.
const createPopulatedStore = async (prefix: string): Promise<string> => {
  const root = await mkdtemp(path.join(tmpdir(), prefix));
  temporaryRoots.push(root);
  const dbPath = path.join(root, 'usage-store.sqlite');
  const machine = SCHEMA_FOUR_MACHINE;
  await Effect.runPromise(initializeUsageStore({ dbPath }));
  await Effect.runPromise(updateUsageMachineLabel({ dbPath, machine }));
  await Effect.runPromise(
    importLocalRows({
      dbPath,
      machine,
      rows: [
        {
          ...normalizeUsageRow({
            calls: 1,
            cost: actualCost(null),
            date: new Date('2026-10-20T08:00:00.000Z'),
            durationMs: 1000,
            endDate: new Date('2026-10-20T08:01:00.000Z'),
            harness: 'Claude Code',
            model: 'claude-sonnet-4-6',
            name: 'Schema four session',
            project: 'ai-usage',
            provider: 'Claude sub',
            tokens: { cr: 0, cw: 0, in: 10, out: 20 },
          }),
          source: {
            harnessKey: 'claude',
            sourcePath: '/home/alex/Projects/ai-usage',
            sourceSessionId: 'schema-four-session',
          },
        },
      ],
    }),
  );
  await Effect.runPromise(
    importSkillObservations({
      collection: { completeness: completeSkillObservationCollection(), harnessKey: 'claude' },
      dbPath,
      machineId: machine.id,
      observations: [
        {
          argsPresent: null,
          harnessKey: 'claude',
          observationKey: 'call_schema_four',
          observedAt: '2026-10-20T09:00:00.000Z',
          projectPath: null,
          resolvedPath: null,
          sessionId: 'schema-four-session',
          skillName: 'write-a-skill',
          success: true,
          tier: 'declared',
        },
      ],
    }),
  );
  const observation: ProviderQuotaObservation = {
    accountScope: null,
    machineId: machine.id,
    machineLabel: machine.label,
    observedAt: '2026-10-20T09:30:00.000Z',
    plan: 'plus',
    providerGeneratedAt: null,
    providerKey: 'codex',
    providerLabel: 'Codex',
    source: { confidence: 'authoritative', key: 'poll', mode: 'poll' },
    state: 'ok',
    windows: [],
  };
  await Effect.runPromise(
    importProviderQuotaBatch({
      checkpointUpdates: [],
      dbPath,
      items: [{ observation, sourceEventKey: 'event-schema-four' }],
    }),
  );
  const db = new Database(dbPath, { create: false, readwrite: true });
  try {
    db.exec(`
      INSERT INTO served_report_revisions (
        revision, capture_fingerprint, private_capture_fingerprint, config_fingerprint,
        usage_store_generation, machine_fleet_generation, projection_schema_version,
        generated_at, published_at, expires_at, complete, row_count, segment_count,
        filter_key_count, rows_bytes, support_bytes, projection_bytes
      ) VALUES (
        'schema-four-revision', '${'a'.repeat(64)}', '${'b'.repeat(64)}', '${'c'.repeat(64)}',
        1, 1, ${SERVED_REPORT_PROJECTION_SCHEMA_VERSION}, '2026-10-20T10:00:00.000Z', 1000, 2000, 1, 0, 0, 0, 0, 0, 0
      );
      INSERT INTO served_report_current (singleton, revision, required_complete)
      VALUES (1, 'schema-four-revision', 1);
    `);
  } finally {
    db.close(true);
  }
  return dbPath;
};

// Shape a store exactly as usage schema 4 left it: today's layout plus the outbox family (the only
// difference between the schema-4 and schema-5 `migrate()` bodies), holding a bound Device and
// pending and acknowledged events.
const shapeSchemaFourStore = (dbPath: string): void => {
  const db = new Database(dbPath, { create: false, readwrite: true });
  try {
    db.exec(SCHEMA_FOUR_OUTBOX_SQL);
    db.exec(`
      INSERT INTO replication_outbox_state (
        singleton, device_id, stream_id, next_generation, acknowledged_through_generation,
        previous_ack_proof, last_acknowledged_at, created_at, updated_at
      ) VALUES (
        1, 'schema-four-device', 'usage-v1', 3, 1, '${'d'.repeat(64)}',
        '2026-10-20T10:05:00.000Z', '2026-10-20T10:00:00.000Z', '2026-10-20T10:05:00.000Z'
      );
      INSERT INTO replication_outbox_events (
        event_id, generation, fact_key, content_hash, change_kind, payload, state,
        enqueued_at, attempt_count, next_attempt_at, last_error_code, acknowledged_at
      ) VALUES
        ('schema-four-acknowledged', 1, 'usage-session:acknowledged', '${'e'.repeat(64)}', 'upsert',
          '{"kind":"usage-session"}', 'acknowledged', '2026-10-20T10:01:00.000Z', 1, NULL, NULL,
          '2026-10-20T10:05:00.000Z'),
        ('schema-four-pending', 2, 'usage-session:pending', '${'f'.repeat(64)}', 'upsert',
          '{"kind":"usage-session"}', 'pending', '2026-10-20T10:02:00.000Z', 2,
          '2026-10-20T10:10:00.000Z', 'server-unavailable', NULL);
      PRAGMA user_version = 4;
    `);
  } finally {
    db.close(true);
  }
};

const readGeneration = (db: Database): number => {
  const generation = readMetadata(db).find(({ key }) => key === 'generation')?.value;
  if (generation === undefined) {
    throw new Error('The usage store fixture lost its generation counter.');
  }
  return generation;
};

describe('usage-store forward migration', () => {
  test('initialization adds nullable work fact evidence columns to a current-version store', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'usage-store-work-fact-columns-'));
    temporaryRoots.push(root);
    const dbPath = path.join(root, 'usage-store.sqlite');
    await Effect.runPromise(initializeUsageStore({ dbPath }));
    const legacy = new Database(dbPath);
    legacy.exec('ALTER TABLE checkout_status_observations DROP COLUMN counts_changed_at');
    legacy.exec('ALTER TABLE work_fact_run_state DROP COLUMN outcome_code');
    const metadata = readMetadata(legacy);
    const counts = readCounts(legacy);
    const version = readUserVersion(legacy);
    legacy.close();
    await Effect.runPromise(initializeUsageStore({ dbPath }));
    const migrated = new Database(dbPath, { readonly: true });
    try {
      expect(migrated.query('PRAGMA table_info(checkout_status_observations)').all()).toContainEqual(
        expect.objectContaining({ name: 'counts_changed_at', type: 'TEXT', notnull: 0 }),
      );
      expect(migrated.query('PRAGMA table_info(work_fact_run_state)').all()).toContainEqual(
        expect.objectContaining({ name: 'outcome_code', type: 'TEXT', notnull: 0 }),
      );
      expect(readMetadata(migrated)).toEqual(metadata);
      expect(readCounts(migrated)).toEqual(counts);
      expect(readUserVersion(migrated)).toBe(version);
    } finally {
      migrated.close();
    }
  });

  test('adds Work thread tables under the current version without changing durable rows or generations', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'usage-store-work-thread-migration-'));
    temporaryRoots.push(root);
    const dbPath = path.join(root, 'usage-store.sqlite');
    await Effect.runPromise(initializeUsageStore({ dbPath }));
    const machine = { id: 'work-thread-migration', label: 'Work thread migration' };
    await Effect.runPromise(
      importLocalRows({
        dbPath,
        machine,
        rows: [
          normalizeUsageRow({
            calls: 1,
            cost: actualCost(null),
            date: new Date('2026-10-24T10:00:00.000Z'),
            durationMs: 1000,
            endDate: new Date('2026-10-24T10:01:00.000Z'),
            harness: 'Codex',
            model: 'fixture-model',
            name: 'Preserved usage',
            project: 'fixture',
            provider: 'OpenAI',
            tokens: { cr: 0, cw: 0, in: 10, out: 20 },
          }),
        ],
      }),
    );
    const legacy = new Database(dbPath);
    legacy.exec(
      'DROP TABLE work_thread_combinations; DROP TABLE work_jira_intake; DROP TABLE work_thread_commands; DROP TABLE work_thread_events; DROP TABLE work_thread_links; DROP TABLE work_threads',
    );
    const version = readUserVersion(legacy);
    const metadata = readMetadata(legacy);
    const counts = readCounts(legacy);
    const rows = legacy.query('SELECT * FROM usage_rows ORDER BY row_key').all();
    legacy.close();

    expect(await Effect.runPromise(initializeUsageStore({ dbPath }))).toBe(version);
    const migrated = new Database(dbPath, { readonly: true });
    expect(readUserVersion(migrated)).toBe(version);
    expect(readMetadata(migrated)).toEqual(metadata);
    expect(readCounts(migrated)).toEqual(counts);
    expect(migrated.query('SELECT * FROM usage_rows ORDER BY row_key').all()).toEqual(rows);
    expect(
      migrated
        .query(
          "SELECT name FROM sqlite_schema WHERE type = 'table' AND (name = 'work_threads' OR name LIKE 'work_thread_%' OR name = 'work_jira_intake') ORDER BY name",
        )
        .all(),
    ).toEqual([
      { name: 'work_jira_intake' },
      { name: 'work_thread_combinations' },
      { name: 'work_thread_commands' },
      { name: 'work_thread_events' },
      { name: 'work_thread_links' },
      { name: 'work_threads' },
    ]);
    const schema = readSchema(migrated);
    migrated.close();
    await Effect.runPromise(initializeUsageStore({ dbPath }));
    const reopened = new Database(dbPath, { readonly: true });
    expect(readSchema(reopened)).toEqual(schema);
    expect(readMetadata(reopened)).toEqual(metadata);
    reopened.close();
  });

  test('preserves an incompatible served projection instead of deleting its current revision', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'usage-store-served-schema-preservation-'));
    temporaryRoots.push(root);
    const dbPath = path.join(root, 'usage-store.sqlite');
    await Effect.runPromise(initializeUsageStore({ dbPath }));

    const legacy = new Database(dbPath, { create: false, readwrite: true });
    legacy.exec(`
      INSERT INTO served_report_revisions (
        revision, capture_fingerprint, private_capture_fingerprint, config_fingerprint,
        usage_store_generation, machine_fleet_generation, projection_schema_version,
        generated_at, published_at, expires_at, complete, row_count, segment_count,
        filter_key_count, rows_bytes, support_bytes, projection_bytes
      ) VALUES (
        'legacy-revision', '${'a'.repeat(64)}', '${'b'.repeat(64)}', '${'c'.repeat(64)}',
        1, 1, 15, '2026-07-30T10:00:00.000Z', 1000, 2000, 1, 0, 0, 0, 0, 0, 0
      );
      INSERT INTO served_report_current (singleton, revision, required_complete)
      VALUES (1, 'legacy-revision', 1);
      DROP INDEX idx_served_report_rows_local_time_cell;
      ALTER TABLE served_report_rows DROP COLUMN local_time_weekday;
      ALTER TABLE served_report_rows DROP COLUMN local_time_hour;
      ALTER TABLE served_report_rows DROP COLUMN harness_provider_key;
      ALTER TABLE served_report_rows DROP COLUMN lines_measured;
      PRAGMA user_version = 2;
    `);
    legacy.close(true);

    const outcome = await Effect.runPromise(Effect.result(initializeUsageStore({ dbPath })));
    expect(outcome._tag).toBe('Failure');

    const preserved = new Database(dbPath, { create: false, readonly: true });
    const currentRevision = preserved.query('SELECT revision FROM served_report_current WHERE singleton = 1').get() as {
      revision: string;
    } | null;
    const servedRevision = preserved
      .query('SELECT revision FROM served_report_revisions WHERE revision = ?')
      .get('legacy-revision') as { revision: string } | null;
    expect(currentRevision?.revision).toBe('legacy-revision');
    expect(servedRevision?.revision).toBe('legacy-revision');
    preserved.close(true);
  });

  test('rolls back all projection DDL on failure, preserves populated state, and retries idempotently', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'usage-store-migration-'));
    temporaryRoots.push(root);
    const dbPath = path.join(root, 'usage-store.sqlite');
    const legacy = new Database(dbPath);
    legacy.exec(`
      CREATE TABLE legacy_marker (value TEXT NOT NULL);
      INSERT INTO legacy_marker (value) VALUES ('preserved');
      CREATE VIEW served_report_rows AS SELECT 1 AS incompatible;
      PRAGMA user_version = 0;
    `);
    legacy.close(true);
    await chmod(dbPath, 0o600);

    const failed = await Effect.runPromise(Effect.result(initializeUsageStore({ dbPath })));
    expect(failed._tag).toBe('Failure');

    const afterFailure = new Database(dbPath, { create: false, readwrite: true });
    const failedVersion = afterFailure.query('PRAGMA user_version').get() as { user_version: number };
    const partialProjectionTables = afterFailure
      .query("SELECT name FROM sqlite_schema WHERE type = 'table' AND name LIKE 'served_%'")
      .all();
    const marker = afterFailure.query('SELECT value FROM legacy_marker').get() as { value: string };
    expect(failedVersion.user_version).toBe(0);
    expect(partialProjectionTables).toEqual([]);
    expect(marker.value).toBe('preserved');
    afterFailure.exec('DROP VIEW served_report_rows');
    afterFailure.close(true);

    expect(await Effect.runPromise(initializeUsageStore({ dbPath }))).toBe(USAGE_STORE_SCHEMA_VERSION);
    expect(await Effect.runPromise(initializeUsageStore({ dbPath }))).toBe(USAGE_STORE_SCHEMA_VERSION);

    const migrated = new Database(dbPath, { create: false, readonly: true });
    const migratedVersion = migrated.query('PRAGMA user_version').get() as { user_version: number };
    const servedTables = migrated
      .query("SELECT name FROM sqlite_schema WHERE type = 'table' AND name LIKE 'served_%' ORDER BY name")
      .all() as Array<{ name: string }>;
    expect(migratedVersion.user_version).toBe(USAGE_STORE_SCHEMA_VERSION);
    expect(servedTables.map(({ name }) => name)).toEqual([
      'served_report_current',
      'served_report_local_context',
      'served_report_revisions',
      'served_report_rows',
      'served_report_support',
      'served_session_model_filter_keys',
      'served_session_model_segments',
    ]);
    expect((migrated.query('SELECT value FROM legacy_marker').get() as { value: string }).value).toBe('preserved');
    migrated.close(true);
  });

  test('migrates a populated v1 store to the empty machine projection without changing durable data', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'usage-store-machine-v2-migration-'));
    temporaryRoots.push(root);
    const dbPath = path.join(root, 'usage-store.sqlite');
    const machine = { id: 'migration-machine', label: 'Migration machine' };
    const row = normalizeUsageRow({
      calls: 1,
      cost: actualCost(null),
      date: new Date('2026-07-30T10:00:00.000Z'),
      durationMs: 1000,
      endDate: new Date('2026-07-30T10:01:00.000Z'),
      harness: 'Codex',
      model: 'gpt-5',
      name: 'Migrated session',
      project: 'ai-usage',
      provider: 'OpenAI',
      tokens: { cr: 0, cw: 0, in: 10, out: 20 },
    });
    await Effect.runPromise(updateUsageMachineLabel({ dbPath, machine }));
    await Effect.runPromise(importLocalRows({ dbPath, machine, rows: [row] }));

    const legacy = new Database(dbPath, { create: false, readwrite: true });
    const generationsBefore = legacy
      .query(
        "SELECT key, value FROM usage_store_metadata WHERE key IN ('generation', 'machine_fleet_generation') ORDER BY key",
      )
      .all();
    legacy.exec(`
      INSERT INTO served_report_revisions (
        revision, capture_fingerprint, private_capture_fingerprint, config_fingerprint,
        usage_store_generation, machine_fleet_generation, projection_schema_version,
        generated_at, published_at, expires_at, complete, row_count, segment_count,
        filter_key_count, rows_bytes, support_bytes, projection_bytes
      ) VALUES (
        'migration-revision', '${'a'.repeat(64)}', '${'b'.repeat(64)}', '${'c'.repeat(64)}',
        1, 1, 14, '2026-07-30T10:00:00.000Z', 1000, 2000, 1, 0, 0, 0, 0, 0, 0
      );
      INSERT INTO served_report_current (singleton, revision, required_complete)
      VALUES (1, 'migration-revision', 1);
      DROP TABLE usage_local_machine;
      PRAGMA user_version = 1;
    `);
    legacy.close(true);

    expect(await Effect.runPromise(initializeUsageStore({ dbPath }))).toBe(USAGE_STORE_SCHEMA_VERSION);
    expect(await Effect.runPromise(initializeUsageStore({ dbPath }))).toBe(USAGE_STORE_SCHEMA_VERSION);

    const migrated = new Database(dbPath, { create: false, readonly: true });
    expect((migrated.query('PRAGMA user_version').get() as { user_version: number }).user_version).toBe(
      USAGE_STORE_SCHEMA_VERSION,
    );
    expect((migrated.query('SELECT COUNT(*) AS count FROM usage_rows').get() as { count: number }).count).toBe(1);
    expect(
      migrated
        .query(
          "SELECT key, value FROM usage_store_metadata WHERE key IN ('generation', 'machine_fleet_generation') ORDER BY key",
        )
        .all(),
    ).toEqual(generationsBefore);
    expect(migrated.query('SELECT revision FROM served_report_current WHERE singleton = 1').get()).toEqual({
      revision: 'migration-revision',
    });
    expect((migrated.query('SELECT COUNT(*) AS count FROM usage_local_machine').get() as { count: number }).count).toBe(
      0,
    );
    migrated.close();

    await Effect.runPromise(updateUsageMachineLabel({ dbPath, machine }));
    expect(await Effect.runPromise(queryUsageLocalMachine({ dbPath }))).toEqual(machine);
  });

  test('rolls back v2 migration when a same-name machine table omits required constraints', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'usage-store-machine-v2-conflict-'));
    temporaryRoots.push(root);
    const dbPath = path.join(root, 'usage-store.sqlite');
    await Effect.runPromise(initializeUsageStore({ dbPath }));
    const conflict = new Database(dbPath, { create: false, readwrite: true });
    conflict.exec(`
      DROP TABLE usage_local_machine;
      CREATE TABLE usage_local_machine (
        singleton INTEGER PRIMARY KEY,
        machine_id TEXT NOT NULL,
        machine_label TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      PRAGMA user_version = 1;
    `);
    conflict.close(true);

    const failed = await Effect.runPromise(Effect.result(initializeUsageStore({ dbPath })));
    expect(failed._tag).toBe('Failure');
    const afterFailure = new Database(dbPath, { create: false, readwrite: true });
    expect((afterFailure.query('PRAGMA user_version').get() as { user_version: number }).user_version).toBe(1);
    const sql = afterFailure
      .query("SELECT sql FROM sqlite_schema WHERE type = 'table' AND name = 'usage_local_machine'")
      .get() as { sql: string };
    expect(sql.sql).not.toContain('CHECK (singleton = 1)');
    afterFailure.exec('DROP TABLE usage_local_machine');
    afterFailure.close(true);

    expect(await Effect.runPromise(initializeUsageStore({ dbPath }))).toBe(USAGE_STORE_SCHEMA_VERSION);
  });

  test('backfills bounded quota read projections once for populated same-version stores', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'usage-store-quota-migration-'));
    temporaryRoots.push(root);
    const dbPath = path.join(root, 'usage-store.sqlite');
    const observation: ProviderQuotaObservation = {
      accountScope: null,
      machineId: 'machine-a',
      machineLabel: 'Machine A',
      observedAt: '2026-07-15T01:00:00.000Z',
      plan: 'plus',
      providerGeneratedAt: null,
      providerKey: 'codex',
      providerLabel: 'Codex',
      source: { confidence: 'authoritative', key: 'poll', mode: 'poll' },
      state: 'ok',
      windows: [],
    };
    await Effect.runPromise(
      importProviderQuotaBatch({
        checkpointUpdates: [],
        dbPath,
        items: [{ observation, sourceEventKey: 'event-a' }],
      }),
    );
    const beforeMigration = new Database(dbPath, { create: false, readwrite: true });
    beforeMigration.exec(`
      DROP TABLE provider_quota_latest_heads;
      DROP TABLE provider_quota_streams;
    `);
    beforeMigration.close(true);

    expect(await Effect.runPromise(initializeUsageStore({ dbPath }))).toBe(USAGE_STORE_SCHEMA_VERSION);
    expect(await Effect.runPromise(initializeUsageStore({ dbPath }))).toBe(USAGE_STORE_SCHEMA_VERSION);
    const history = await Effect.runPromise(
      queryProviderQuotaObservations({
        dbPath,
        from: '2026-07-15T02:00:00.000Z',
        to: '2026-07-15T03:00:00.000Z',
      }),
    );
    const latest = await Effect.runPromise(queryLatestProviderQuotaObservations({ dbPath }));
    const migrated = new Database(dbPath, { create: false, readonly: true });
    const streamCount = migrated.query('SELECT COUNT(*) AS count FROM provider_quota_streams').get() as {
      count: number;
    };
    const headCount = migrated.query('SELECT COUNT(*) AS count FROM provider_quota_latest_heads').get() as {
      count: number;
    };
    migrated.close(true);

    expect(history.observations.map(({ firstObservedAt }) => firstObservedAt)).toEqual(['2026-07-15T01:00:00.000Z']);
    expect(latest.observations.map(({ firstObservedAt }) => firstObservedAt)).toEqual(['2026-07-15T01:00:00.000Z']);
    expect(streamCount.count).toBe(1);
    expect(headCount.count).toBe(1);
  });

  test('adds the skill observation family to a populated store already on the current version', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'usage-store-skill-observation-migration-'));
    temporaryRoots.push(root);
    const dbPath = path.join(root, 'usage-store.sqlite');
    await Effect.runPromise(initializeUsageStore({ dbPath }));
    const machine = { id: 'legacy-machine', label: 'Legacy machine' };
    await Effect.runPromise(updateUsageMachineLabel({ dbPath, machine }));
    await Effect.runPromise(
      importLocalRows({
        dbPath,
        machine,
        rows: [
          {
            ...normalizeUsageRow({
              calls: 1,
              cost: actualCost(null),
              date: new Date('2026-08-01T08:00:00.000Z'),
              durationMs: 1000,
              endDate: new Date('2026-08-01T08:01:00.000Z'),
              harness: 'Claude Code',
              model: 'claude-sonnet-4-6',
              name: 'Legacy session',
              project: 'ai-usage',
              provider: 'Claude sub',
              tokens: { cr: 0, cw: 0, in: 10, out: 20 },
            }),
            source: {
              harnessKey: 'claude',
              sourcePath: '/home/alex/Projects/ai-usage',
              sourceSessionId: 'legacy-session',
            },
          },
        ],
      }),
    );

    // A store written before this family existed carries the current
    // user_version, so absence of the table is the only available signal.
    const beforeMigration = new Database(dbPath, { create: false, readwrite: true });
    expect(
      beforeMigration.query('SELECT origin_machine_id, harness_key, source_authority FROM usage_rows').all(),
    ).toEqual([{ harness_key: 'claude', origin_machine_id: machine.id, source_authority: 'local-observed' }]);
    beforeMigration.exec('DROP TABLE skill_observations;');
    beforeMigration.exec('DROP TABLE skill_observation_collection_state;');
    const droppedVersion = beforeMigration.query('PRAGMA user_version').get() as { user_version: number };
    beforeMigration.close(true);
    expect(droppedVersion.user_version).toBe(USAGE_STORE_SCHEMA_VERSION);

    expect(await Effect.runPromise(initializeUsageStore({ dbPath }))).toBe(USAGE_STORE_SCHEMA_VERSION);
    expect(await Effect.runPromise(initializeUsageStore({ dbPath }))).toBe(USAGE_STORE_SCHEMA_VERSION);
    const legacyCompleteness = await Effect.runPromise(querySkillObservations({ dbPath }));
    expect(legacyCompleteness.collectionInvocationIncomplete).toBe(true);

    await Effect.runPromise(
      importSkillObservations({
        collection: {
          completeness: completeSkillObservationCollection(),
          harnessKey: 'opencode',
        },
        dbPath,
        machineId: 'machine-a',
        observations: [
          {
            argsPresent: null,
            harnessKey: 'opencode',
            observationKey: 'call_abc',
            observedAt: '2026-08-01T09:00:00.000Z',
            projectPath: null,
            resolvedPath: null,
            sessionId: 'session-1',
            skillName: 'write-a-skill',
            success: true,
            tier: 'declared',
          },
        ],
      }),
    );

    const migrated = new Database(dbPath, { create: false, readonly: true });
    const indexes = migrated
      .query("SELECT name FROM sqlite_schema WHERE type = 'index' AND tbl_name = 'skill_observations' ORDER BY name")
      .all() as { name: string }[];
    const rowCount = migrated.query('SELECT COUNT(*) AS count FROM skill_observations').get() as { count: number };
    const stateCount = migrated.query('SELECT COUNT(*) AS count FROM skill_observation_collection_state').get() as {
      count: number;
    };
    migrated.close(true);

    expect(rowCount.count).toBe(1);
    expect(stateCount.count).toBe(2);
    expect(indexes.map(({ name }) => name)).toEqual([
      'idx_skill_observations_identity',
      'idx_skill_observations_machine',
      'idx_skill_observations_range',
      'idx_skill_observations_skill',
      // The tier-group read's covering index, added additively: `CREATE INDEX IF NOT EXISTS` in the
      // same schema statement as the other four, with no schema-version bump, so an existing store
      // gains it on the next open rather than through a migration step of its own.
      'idx_skill_observations_tier',
    ]);

    const read = await Effect.runPromise(querySkillObservations({ dbPath }));
    expect(read.skipped).toBe(0);
    expect(read.observations.map(({ observation }) => observation.skillName)).toEqual(['write-a-skill']);
  });

  test('adds the executor observation table to a current-version store without bumping user_version', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'usage-store-executor-observation-migration-'));
    temporaryRoots.push(root);
    const dbPath = path.join(root, 'usage-store.sqlite');
    await Effect.runPromise(initializeUsageStore({ dbPath }));
    const generationBefore = await Effect.runPromise(queryUsageStoreGeneration({ dbPath }));

    const beforeMigration = new Database(dbPath, { create: false, readwrite: true });
    beforeMigration.exec('DROP TABLE executor_observations;');
    expect(readUserVersion(beforeMigration)).toBe(USAGE_STORE_SCHEMA_VERSION);
    beforeMigration.close(true);

    expect(await Effect.runPromise(initializeUsageStore({ dbPath }))).toBe(USAGE_STORE_SCHEMA_VERSION);
    const observation = {
      authEvidence: 'codex login status exit 0 (output mentions "Logged in")',
      authState: 'logged-in',
      binaryPath: '/usr/bin/codex',
      harness: 'codex',
      machineId: 'machine-a',
      observedAt: '2026-10-21T21:00:00.000Z',
      outcome: 'observed',
      version: 'codex-cli 0.163.0',
    };
    const imported = await Effect.runPromise(
      importExecutorObservations({
        dbPath,
        observations: [
          ...Array.from({ length: 12 }, (_, index) => ({
            ...observation,
            observedAt: new Date(Date.parse(observation.observedAt) + index * 60_000).toISOString(),
          })),
          { ...observation, harness: 'claude-code', binaryPath: '/usr/bin/claude', version: '2.1.303 (Claude Code)' },
          { ...observation, harness: 'cursor' },
        ],
      }),
    );
    expect(imported).toEqual({ inserted: 13, pruned: 2, rejected: 1 });

    const migrated = new Database(dbPath, { create: false, readonly: true });
    expect(readUserVersion(migrated)).toBe(USAGE_STORE_SCHEMA_VERSION);
    const retained = migrated
      .query('SELECT harness, COUNT(*) AS count FROM executor_observations GROUP BY harness ORDER BY harness')
      .all();
    expect(retained).toEqual([
      { count: 1, harness: 'claude-code' },
      { count: 10, harness: 'codex' },
    ]);
    // A row that fails re-validation is counted, not served.
    migrated.close(true);
    const corrupting = new Database(dbPath, { create: false, readwrite: true });
    corrupting.exec(`
      INSERT INTO executor_observations (machine_id, harness, observed_at, binary_path, version, auth_state, auth_evidence, outcome)
      VALUES ('machine-b', 'codex', 'not-a-time', NULL, NULL, 'unknown', 'manual row', 'invalid');
    `);
    corrupting.close(true);

    const latest = await Effect.runPromise(queryLatestExecutorObservations({ dbPath }));
    expect(latest.truncated).toBe(false);
    expect(latest.skipped).toBe(1);
    expect(latest.observations.map(({ harness, observedAt }) => [harness, observedAt])).toEqual([
      ['claude-code', '2026-10-21T21:00:00.000Z'],
      ['codex', '2026-10-21T21:11:00.000Z'],
    ]);
    expect(await Effect.runPromise(queryLatestExecutorObservations({ dbPath, machineId: 'machine-b' }))).toEqual({
      observations: [],
      skipped: 1,
      truncated: false,
    });
    // Observations qualify routing; they are not report data and never request a publication.
    expect(await Effect.runPromise(queryUsageStoreGeneration({ dbPath }))).toEqual(generationBefore);
  });

  test('adds the delegation tables to a current-version store without bumping user_version, idempotently', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'usage-store-delegation-migration-'));
    temporaryRoots.push(root);
    const dbPath = path.join(root, 'usage-store.sqlite');
    await Effect.runPromise(initializeUsageStore({ dbPath }));
    const generationBefore = await Effect.runPromise(queryUsageStoreGeneration({ dbPath }));

    const beforeMigration = new Database(dbPath, { create: false, readwrite: true });
    beforeMigration.exec(
      'DROP TABLE delegation_evaluations; DROP TABLE delegation_jobs; DROP TABLE delegation_qualifications;',
    );
    const schemaWithout = readSchema(beforeMigration);
    expect(readUserVersion(beforeMigration)).toBe(USAGE_STORE_SCHEMA_VERSION);
    beforeMigration.close(true);

    expect(await Effect.runPromise(initializeUsageStore({ dbPath }))).toBe(USAGE_STORE_SCHEMA_VERSION);
    const migrated = new Database(dbPath, { create: false, readonly: true });
    expect(readUserVersion(migrated)).toBe(USAGE_STORE_SCHEMA_VERSION);
    const schemaAfter = readSchema(migrated);
    const added = schemaAfter.filter((object) => !schemaWithout.some((previous) => previous.name === object.name));
    expect(added.filter((object) => object.type === 'table').map((object) => object.name)).toEqual([
      'delegation_evaluations',
      'delegation_jobs',
      'delegation_qualifications',
    ]);
    expect(added.filter((object) => object.type === 'index').map((object) => object.name)).toEqual([
      'idx_delegation_evaluations_job',
      'idx_delegation_jobs_machine_state',
      'idx_delegation_jobs_pool',
      'idx_delegation_jobs_reserved_target',
      'idx_delegation_jobs_retry_of',
      'idx_delegation_jobs_target',
      'idx_delegation_qualifications_machine',
    ]);
    // Everything that was there before is unchanged.
    expect(schemaAfter.filter((object) => !added.includes(object))).toEqual(schemaWithout);
    migrated.close(true);

    // A second open changes nothing.
    expect(await Effect.runPromise(initializeUsageStore({ dbPath }))).toBe(USAGE_STORE_SCHEMA_VERSION);
    const reopened = new Database(dbPath, { create: false, readonly: true });
    expect(readSchema(reopened)).toEqual(schemaAfter);
    reopened.close(true);
    // Jobs are not report data: the generation that drives publication did not move.
    expect(await Effect.runPromise(queryUsageStoreGeneration({ dbPath }))).toEqual(generationBefore);
  });

  test('adds the executor account-change barrier table under the same user_version, backfilled from the retained history', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'usage-store-account-change-migration-'));
    temporaryRoots.push(root);
    const dbPath = path.join(root, 'usage-store.sqlite');
    await Effect.runPromise(initializeUsageStore({ dbPath }));
    const generationBefore = await Effect.runPromise(queryUsageStoreGeneration({ dbPath }));
    const observation = (machineId: string, harness: string, observedAt: string, accountFingerprint?: string) => ({
      ...(accountFingerprint === undefined ? {} : { accountFingerprint }),
      authEvidence: `${harness} status exit 0`,
      authMethod: null,
      authState: 'logged-in',
      binaryPath: `/usr/bin/${harness}`,
      harness,
      machineId,
      observedAt,
      outcome: 'observed',
      version: '1.0.0',
    });
    await Effect.runPromise(
      importExecutorObservations({
        dbPath,
        observations: [
          observation('machine-a', 'claude-code', '2026-10-25T08:00:00.000Z', '0123456789abcdef'),
          observation('machine-a', 'claude-code', '2026-10-25T09:00:00.000Z', 'fedcba9876543210'),
          observation('machine-a', 'claude-code', '2026-10-25T10:00:00.000Z', 'fedcba9876543210'),
          observation('machine-a', 'codex', '2026-10-25T08:30:00.000Z'),
          observation('machine-b', 'claude-code', '2026-10-25T07:00:00.000Z', '0123456789abcdef'),
        ],
      }),
    );

    // A store written before the table: the observations stay, the barrier does not exist yet.
    const beforeMigration = new Database(dbPath, { create: false, readwrite: true });
    beforeMigration.exec('DROP TABLE executor_account_changes;');
    const schemaWithout = readSchema(beforeMigration);
    expect(readUserVersion(beforeMigration)).toBe(USAGE_STORE_SCHEMA_VERSION);
    beforeMigration.close(true);
    expect(await Effect.runPromise(queryExecutorAccountChanges({ dbPath, machineId: 'machine-a' }))).toEqual({
      changes: [],
      persisted: false,
      skipped: 0,
      truncated: false,
    });

    expect(await Effect.runPromise(initializeUsageStore({ dbPath }))).toBe(USAGE_STORE_SCHEMA_VERSION);
    const migrated = new Database(dbPath, { create: false, readonly: true });
    expect(readUserVersion(migrated)).toBe(USAGE_STORE_SCHEMA_VERSION);
    const schemaAfter = readSchema(migrated);
    const added = schemaAfter.filter((object) => !schemaWithout.some((previous) => previous.name === object.name));
    expect(added.map((object) => [object.type, object.name])).toEqual([['table', 'executor_account_changes']]);
    expect(schemaAfter.filter((object) => !added.includes(object))).toEqual(schemaWithout);
    migrated.close(true);
    // The backfill applies the import rule to the retained history: a change still visible is kept.
    expect(await Effect.runPromise(queryExecutorAccountChanges({ dbPath, machineId: 'machine-a' }))).toEqual({
      changes: [
        {
          accountFingerprint: 'fedcba9876543210',
          changedAt: '2026-10-25T09:00:00.000Z',
          harness: 'claude-code',
          machineId: 'machine-a',
          observedAt: '2026-10-25T10:00:00.000Z',
        },
      ],
      persisted: true,
      skipped: 0,
      truncated: false,
    });
    expect((await Effect.runPromise(queryExecutorAccountChanges({ dbPath, machineId: 'machine-b' }))).changes).toEqual([
      {
        accountFingerprint: '0123456789abcdef',
        changedAt: null,
        harness: 'claude-code',
        machineId: 'machine-b',
        observedAt: '2026-10-25T07:00:00.000Z',
      },
    ]);

    // A second open changes nothing: the barrier is not backfilled again.
    expect(await Effect.runPromise(initializeUsageStore({ dbPath }))).toBe(USAGE_STORE_SCHEMA_VERSION);
    const reopened = new Database(dbPath, { create: false, readonly: true });
    expect(readSchema(reopened)).toEqual(schemaAfter);
    reopened.close(true);
    expect(
      (await Effect.runPromise(queryExecutorAccountChanges({ dbPath, machineId: 'machine-a' }))).changes[0]?.changedAt,
    ).toBe('2026-10-25T09:00:00.000Z');
    // Barriers are not report data: the generation that drives publication did not move.
    expect(await Effect.runPromise(queryUsageStoreGeneration({ dbPath }))).toEqual(generationBefore);
  });

  test('adds the auth_method column to an executor_observations table written before it, without bumping user_version', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'usage-store-executor-auth-method-migration-'));
    temporaryRoots.push(root);
    const dbPath = path.join(root, 'usage-store.sqlite');
    await Effect.runPromise(initializeUsageStore({ dbPath }));
    const generationBefore = await Effect.runPromise(queryUsageStoreGeneration({ dbPath }));

    // The table as the first implementation created it, with one row from that time.
    const before = new Database(dbPath, { create: false, readwrite: true });
    before.exec(`
      DROP TABLE executor_observations;
      CREATE TABLE executor_observations (
        id INTEGER PRIMARY KEY,
        machine_id TEXT NOT NULL,
        harness TEXT NOT NULL CHECK (harness IN ('claude-code', 'codex')),
        observed_at TEXT NOT NULL,
        binary_path TEXT,
        version TEXT,
        auth_state TEXT NOT NULL CHECK (auth_state IN ('logged-in', 'logged-out', 'unknown')),
        auth_evidence TEXT NOT NULL,
        outcome TEXT NOT NULL CHECK (outcome IN ('observed', 'unavailable', 'timeout', 'invalid'))
      );
      INSERT INTO executor_observations (machine_id, harness, observed_at, binary_path, version, auth_state, auth_evidence, outcome)
      VALUES ('machine-a', 'codex', '2026-10-21T20:00:00.000Z', '/usr/bin/codex', 'codex-cli 0.163.0', 'logged-in', 'codex login status exit 0', 'observed');
    `);
    const columnsBefore = before.query('PRAGMA table_info(executor_observations)').all() as { name: string }[];
    expect(columnsBefore.map(({ name }) => name)).not.toContain('auth_method');
    before.close(true);

    expect(await Effect.runPromise(initializeUsageStore({ dbPath }))).toBe(USAGE_STORE_SCHEMA_VERSION);
    const migrated = new Database(dbPath, { create: false, readonly: true });
    expect(readUserVersion(migrated)).toBe(USAGE_STORE_SCHEMA_VERSION);
    const columns = migrated.query('PRAGMA table_info(executor_observations)').all() as { name: string }[];
    expect(columns.map(({ name }) => name)).toContain('auth_method');
    migrated.close(true);

    // The pre-column row reads as "no method"; a new row carries the method it observed.
    const imported = await Effect.runPromise(
      importExecutorObservations({
        dbPath,
        observations: [
          {
            authEvidence: 'claude auth status exit 0 loggedIn=true authMethod=api-key',
            authMethod: 'api-key',
            authState: 'logged-in',
            binaryPath: '/usr/bin/claude',
            harness: 'claude-code',
            machineId: 'machine-a',
            observedAt: '2026-10-21T21:00:00.000Z',
            outcome: 'observed',
            version: '2.1.303 (Claude Code)',
          },
        ],
      }),
    );
    expect(imported).toEqual({ inserted: 1, pruned: 0, rejected: 0 });
    const latest = await Effect.runPromise(queryLatestExecutorObservations({ dbPath }));
    expect(latest.skipped).toBe(0);
    expect(latest.observations.map(({ harness, authMethod }) => [harness, authMethod])).toEqual([
      ['claude-code', 'api-key'],
      ['codex', null],
    ]);
    // Re-opening is idempotent and the store generation never moved.
    expect(await Effect.runPromise(initializeUsageStore({ dbPath }))).toBe(USAGE_STORE_SCHEMA_VERSION);
    expect(await Effect.runPromise(queryUsageStoreGeneration({ dbPath }))).toEqual(generationBefore);
  });

  test('adds the account_fingerprint column (ADR 0057) under the same user_version; older rows read as none', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'usage-store-executor-fingerprint-migration-'));
    temporaryRoots.push(root);
    const dbPath = path.join(root, 'usage-store.sqlite');
    await Effect.runPromise(initializeUsageStore({ dbPath }));
    const generationBefore = await Effect.runPromise(queryUsageStoreGeneration({ dbPath }));
    const observed = {
      authEvidence: 'claude auth status exit 0 loggedIn=true authMethod=claude.ai',
      authMethod: 'claude.ai',
      authState: 'logged-in',
      binaryPath: '/usr/bin/claude',
      harness: 'claude-code',
      machineId: 'machine-a',
      observedAt: '2026-10-22T08:00:00.000Z',
      outcome: 'observed',
      version: '2.1.306 (Claude Code)',
    } as const;

    // The table as lot R created it (with auth_method, without account_fingerprint), with one row.
    const before = new Database(dbPath, { create: false, readwrite: true });
    before.exec(`
      DROP TABLE executor_observations;
      CREATE TABLE executor_observations (
        id INTEGER PRIMARY KEY,
        machine_id TEXT NOT NULL,
        harness TEXT NOT NULL CHECK (harness IN ('claude-code', 'codex')),
        observed_at TEXT NOT NULL,
        binary_path TEXT,
        version TEXT,
        auth_state TEXT NOT NULL CHECK (auth_state IN ('logged-in', 'logged-out', 'unknown')),
        auth_evidence TEXT NOT NULL,
        auth_method TEXT,
        outcome TEXT NOT NULL CHECK (outcome IN ('observed', 'unavailable', 'timeout', 'invalid'))
      );
      INSERT INTO executor_observations (machine_id, harness, observed_at, binary_path, version, auth_state, auth_evidence, auth_method, outcome)
      VALUES ('machine-a', 'claude-code', '2026-10-22T07:00:00.000Z', '/usr/bin/claude', '2.1.306 (Claude Code)', 'logged-in', 'claude auth status exit 0 loggedIn=true', 'claude.ai', 'observed');
    `);
    before.close(true);

    // A query-only reader that meets the older table reads "no fingerprint" instead of failing.
    const unmigrated = await Effect.runPromise(queryLatestExecutorObservations({ dbPath }));
    expect(unmigrated.observations).toHaveLength(1);
    expect(unmigrated.observations[0] && 'accountFingerprint' in unmigrated.observations[0]).toBe(false);

    expect(await Effect.runPromise(initializeUsageStore({ dbPath }))).toBe(USAGE_STORE_SCHEMA_VERSION);
    const migrated = new Database(dbPath, { create: false, readonly: true });
    expect(readUserVersion(migrated)).toBe(USAGE_STORE_SCHEMA_VERSION);
    const columns = migrated.query('PRAGMA table_info(executor_observations)').all() as { name: string }[];
    expect(columns.map(({ name }) => name)).toContain('account_fingerprint');
    migrated.close(true);

    expect(
      await Effect.runPromise(
        importExecutorObservations({
          dbPath,
          observations: [
            { ...observed, accountFingerprint: '0123456789abcdef' },
            { ...observed, accountFingerprint: 'NOT-A-FINGERPRINT', machineId: 'machine-b' },
          ],
        }),
      ),
    ).toEqual({ inserted: 1, pruned: 0, rejected: 1 });
    const latest = await Effect.runPromise(queryLatestExecutorObservations({ dbPath }));
    expect(latest.skipped).toBe(0);
    expect(latest.observations).toEqual([{ ...observed, accountFingerprint: '0123456789abcdef' }]);
    expect(await Effect.runPromise(queryUsageStoreGeneration({ dbPath }))).toEqual(generationBefore);
  });

  test('adds the Claude Desktop session family to a populated store already on the current version', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'usage-store-claude-desktop-migration-'));
    temporaryRoots.push(root);
    const dbPath = path.join(root, 'usage-store.sqlite');
    await Effect.runPromise(initializeUsageStore({ dbPath }));
    const machine = { id: 'desktop-legacy-machine', label: 'Desktop legacy machine' };
    await Effect.runPromise(updateUsageMachineLabel({ dbPath, machine }));
    await Effect.runPromise(
      importLocalRows({
        dbPath,
        machine,
        rows: [
          {
            ...normalizeUsageRow({
              calls: 1,
              cost: actualCost(null),
              date: new Date('2026-10-01T08:00:00.000Z'),
              durationMs: 1000,
              endDate: new Date('2026-10-01T08:01:00.000Z'),
              harness: 'Claude Code',
              model: 'claude-sonnet-4-6',
              name: 'Desktop legacy session',
              project: 'ai-usage',
              provider: 'Claude sub',
              tokens: { cr: 0, cw: 0, in: 10, out: 20 },
            }),
            source: {
              harnessKey: 'claude',
              sourcePath: '/home/alex/Projects/ai-usage',
              sourceSessionId: 'desktop-legacy-session',
            },
          },
        ],
      }),
    );

    // A store written before this family existed carries the current user_version, so
    // absence of the tables is the only available signal, exactly as for skill observations.
    const beforeMigration = new Database(dbPath, { create: false, readwrite: true });
    const countsBefore = readCounts(beforeMigration);
    const metadataBefore = readMetadata(beforeMigration);
    beforeMigration.exec('DROP TABLE claude_desktop_sessions;');
    beforeMigration.exec('DROP TABLE claude_desktop_collection_state;');
    beforeMigration.exec('DROP TABLE claude_desktop_turn_declarations;');
    expect(readUserVersion(beforeMigration)).toBe(USAGE_STORE_SCHEMA_VERSION);
    beforeMigration.close(true);

    expect(await Effect.runPromise(initializeUsageStore({ dbPath }))).toBe(USAGE_STORE_SCHEMA_VERSION);
    expect(await Effect.runPromise(initializeUsageStore({ dbPath }))).toBe(USAGE_STORE_SCHEMA_VERSION);

    const migrated = new Database(dbPath, { create: false, readonly: true });
    expect(readUserVersion(migrated)).toBe(USAGE_STORE_SCHEMA_VERSION);
    expect(readCounts(migrated)).toEqual(countsBefore);
    // Adding the family moves no durable data and advances no generation.
    expect(readMetadata(migrated)).toEqual(metadataBefore);
    const indexes = migrated
      .query(
        "SELECT name FROM sqlite_schema WHERE type = 'index' AND tbl_name = 'claude_desktop_sessions' ORDER BY name",
      )
      .all() as { name: string }[];
    migrated.close(true);
    expect(indexes.map(({ name }) => name)).toEqual([
      'idx_claude_desktop_sessions_activity',
      'idx_claude_desktop_sessions_cli',
      'idx_claude_desktop_sessions_identity',
    ]);

    const imported = await Effect.runPromise(
      importClaudeDesktopSessions({
        completeness: { filesParsed: 1, filesSeen: 1, rejected: 0, truncated: false, unsupported: 0 },
        dbPath,
        machineId: machine.id,
        observations: [
          {
            accountDirectory: 'account',
            archived: false,
            branch: null,
            cliSessionId: 'desktop-legacy-session',
            completedTurns: null,
            createdAt: '2026-10-01T08:00:00.000Z',
            cwd: '/home/alex/Projects/ai-usage',
            declaredPullRequests: [],
            desktopSessionId: 'local_legacy',
            effort: null,
            fileModifiedAt: '2026-10-01T08:01:00.000Z',
            filePath: '.config/Claude/claude-code-sessions/account/org/local_legacy.json',
            format: 'claude-desktop-session-v1',
            lastActivityAt: '2026-10-01T08:01:00.000Z',
            lastTurnReport: null,
            machineId: machine.id,
            model: null,
            observedAt: '2026-10-01T08:02:00.000Z',
            openSuggestions: [],
            organizationDirectory: 'org',
            originCwd: null,
            priorCliSessionIds: [],
            resolvedSuggestions: {},
            sideSessionNotes: [],
            sourceBranch: null,
            spawnedFrom: null,
            title: 'Fixture: legacy',
            titleSource: 'auto',
            turnSummary: null,
            unsupportedReason: null,
            worktreePath: null,
            wrapUpDescription: null,
            writtenBranches: [],
          },
        ],
      }),
    );
    expect(imported).toEqual({ inserted: 1, skipped: 0, titleIdentityChanged: true, unchanged: 0, updated: 0 });
    const read = await Effect.runPromise(queryClaudeDesktopSessions({ dbPath, machineId: machine.id }));
    expect(read.skipped).toBe(0);
    expect(read.observations.map(({ desktopSessionId }) => desktopSessionId)).toEqual(['local_legacy']);
  });

  test('adds the declaration history and the message time to a Desktop family written before them, without bumping user_version', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'usage-store-desktop-history-migration-'));
    temporaryRoots.push(root);
    const dbPath = path.join(root, 'usage-store.sqlite');
    await Effect.runPromise(initializeUsageStore({ dbPath }));
    await Effect.runPromise(
      importClaudeDesktopSessions({
        completeness: { filesParsed: 1, filesSeen: 1, rejected: 0, truncated: false, unsupported: 0 },
        dbPath,
        machineId: 'machine-a',
        observations: [
          {
            accountDirectory: 'account',
            archived: false,
            cliSessionId: 'cli-before-history',
            createdAt: '2026-10-01T08:00:00.000Z',
            cwd: '/home/fixture/work/project',
            desktopSessionId: 'local_before_history',
            fileModifiedAt: '2026-10-01T09:00:00.000Z',
            filePath: '.config/Claude/claude-code-sessions/account/org/local_before_history.json',
            format: 'claude-desktop-session-v1',
            lastActivityAt: '2026-10-01T09:00:00.000Z',
            machineId: 'machine-a',
            observedAt: '2026-10-01T09:01:00.000Z',
            organizationDirectory: 'org',
            title: 'Before the history',
            titleSource: 'auto',
            turnSummary: {
              detail: 'Stopped.',
              needsAction: 'Which?',
              status: 'blocked',
              summarizesUuid: 'uuid-before',
            },
          },
        ],
      }),
    );

    // The import named a CLI session with a title and advanced the generation; the migration must not.
    const generationBefore = await Effect.runPromise(queryUsageStoreGeneration({ dbPath }));
    // The family as ADR 0050 created it: no history table, no message-time column.
    const before = new Database(dbPath, { create: false, readwrite: true });
    before.exec('DROP TABLE claude_desktop_turn_declarations;');
    before.exec('ALTER TABLE claude_desktop_sessions DROP COLUMN latest_user_frame_at;');
    const countsBefore = before.query('SELECT COUNT(*) AS count FROM claude_desktop_sessions').get() as {
      count: number;
    };
    before.close(true);

    expect(await Effect.runPromise(initializeUsageStore({ dbPath }))).toBe(USAGE_STORE_SCHEMA_VERSION);
    const migrated = new Database(dbPath, { create: false, readonly: true });
    expect(readUserVersion(migrated)).toBe(USAGE_STORE_SCHEMA_VERSION);
    const columns = migrated.query('PRAGMA table_info(claude_desktop_sessions)').all() as { name: string }[];
    expect(columns.map(({ name }) => name)).toContain('latest_user_frame_at');
    const history = migrated
      .query("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'claude_desktop_turn_declarations'")
      .get();
    expect(history).not.toBeNull();
    expect(migrated.query('SELECT COUNT(*) AS count FROM claude_desktop_sessions').get()).toEqual(countsBefore);
    migrated.close(true);
    // The older row reads as "no message recorded"; the migration advances no generation.
    const read = await Effect.runPromise(queryClaudeDesktopSessions({ dbPath }));
    expect(read.observations.map((observation) => observation.latestUserFrameAt)).toEqual([null]);
    expect(await Effect.runPromise(queryUsageStoreGeneration({ dbPath }))).toEqual(generationBefore);
  });
});

describe('usage schema 5 drops the replication outbox', () => {
  test('migrates a populated schema-4 store by dropping only the four outbox objects and their rows', async () => {
    const dbPath = await createPopulatedStore('usage-store-schema-4-to-5-');
    shapeSchemaFourStore(dbPath);
    const legacy = new Database(dbPath, { create: false, readonly: true });
    expect(readUserVersion(legacy)).toBe(4);
    const schemaBefore = readSchema(legacy);
    const rowsBefore = readTableRows(legacy);
    const generationBefore = readGeneration(legacy);
    legacy.close(true);
    expect(schemaBefore.filter(isSchemaFourOutboxObject).map(({ name }) => name)).toEqual([
      ...SCHEMA_FOUR_OUTBOX_OBJECTS,
    ]);
    expect(rowsBefore.replication_outbox_state).toHaveLength(1);
    expect(rowsBefore.replication_outbox_events).toHaveLength(2);

    expect(await Effect.runPromise(initializeUsageStore({ dbPath }))).toBe(USAGE_STORE_SCHEMA_VERSION);

    const migrated = new Database(dbPath, { create: false, readonly: true });
    try {
      expect(readUserVersion(migrated)).toBe(USAGE_STORE_SCHEMA_VERSION);
      expect(readSchema(migrated)).toEqual(schemaBefore.filter((object) => !isSchemaFourOutboxObject(object)));
      expect(readSchema(migrated).filter(({ name }) => name.includes('replication_outbox'))).toEqual([]);
      expect(readTableRows(migrated)).toEqual(withoutSchemaFourOutboxRows(rowsBefore));
      expect(migrated.query('SELECT revision FROM served_report_current WHERE singleton = 1').get()).toEqual({
        revision: 'schema-four-revision',
      });
    } finally {
      migrated.close(true);
    }
    expect(await Effect.runPromise(queryUsageStoreGeneration({ dbPath }))).toBe(generationBefore);
    expect(await Effect.runPromise(queryUsageLocalMachine({ dbPath }))).toEqual(SCHEMA_FOUR_MACHINE);
  });

  test('a failed schema-4 migration rolls back the outbox drop with the rest of the transaction', async () => {
    const dbPath = await createPopulatedStore('usage-store-schema-4-to-5-rollback-');
    shapeSchemaFourStore(dbPath);
    // A same-name machine table without its CHECK fails the migration after the outbox step.
    const conflict = new Database(dbPath, { create: false, readwrite: true });
    conflict.exec(`
      DROP TABLE usage_local_machine;
      CREATE TABLE usage_local_machine (
        singleton INTEGER PRIMARY KEY,
        machine_id TEXT NOT NULL,
        machine_label TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);
    const schemaBefore = readSchema(conflict);
    const rowsBefore = readTableRows(conflict);
    conflict.close(true);

    const failed = await Effect.runPromise(Effect.flip(initializeUsageStore({ dbPath })));
    expect(failed).toMatchObject({ _tag: 'UsageStoreError', operation: 'openUsageStoreWriter' });
    expect(failed.message).toContain('The local machine projection schema is incompatible.');

    const afterFailure = new Database(dbPath, { create: false, readwrite: true });
    expect(readUserVersion(afterFailure)).toBe(4);
    expect(readSchema(afterFailure)).toEqual(schemaBefore);
    expect(readTableRows(afterFailure)).toEqual(rowsBefore);
    afterFailure.exec('DROP TABLE usage_local_machine');
    afterFailure.close(true);

    expect(await Effect.runPromise(initializeUsageStore({ dbPath }))).toBe(USAGE_STORE_SCHEMA_VERSION);
    const migrated = new Database(dbPath, { create: false, readonly: true });
    expect(readSchema(migrated).filter(({ name }) => name.includes('replication_outbox'))).toEqual([]);
    migrated.close(true);
  });

  test('migrates a populated schema-3 store straight to schema 5 without ever creating the outbox', async () => {
    const dbPath = await createPopulatedStore('usage-store-schema-3-to-5-');
    // Schema 3 is today's layout: schema 4 only added the outbox, which schema 5 removes.
    const legacy = new Database(dbPath, { create: false, readwrite: true });
    legacy.exec('PRAGMA user_version = 3');
    const schemaBefore = readSchema(legacy);
    const rowsBefore = readTableRows(legacy);
    const generationBefore = readGeneration(legacy);
    legacy.close(true);
    expect(schemaBefore.some(isSchemaFourOutboxObject)).toBe(false);

    expect(await Effect.runPromise(initializeUsageStore({ dbPath }))).toBe(USAGE_STORE_SCHEMA_VERSION);

    const migrated = new Database(dbPath, { create: false, readonly: true });
    try {
      expect(readUserVersion(migrated)).toBe(USAGE_STORE_SCHEMA_VERSION);
      expect(readSchema(migrated)).toEqual(schemaBefore);
      expect(readTableRows(migrated)).toEqual(rowsBefore);
    } finally {
      migrated.close(true);
    }
    expect(await Effect.runPromise(queryUsageStoreGeneration({ dbPath }))).toBe(generationBefore);
  });

  test('a fresh store has the schema-4 layout minus exactly the four outbox objects', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'usage-store-schema-5-fresh-'));
    temporaryRoots.push(root);
    const freshPath = path.join(root, 'usage-store.sqlite');
    expect(await Effect.runPromise(initializeUsageStore({ dbPath: freshPath }))).toBe(USAGE_STORE_SCHEMA_VERSION);
    const fresh = new Database(freshPath, { create: false, readonly: true });
    const freshSchema = readSchema(fresh);
    expect(readUserVersion(fresh)).toBe(USAGE_STORE_SCHEMA_VERSION);
    fresh.close(true);
    expect(freshSchema.filter(({ name }) => name.includes('replication_outbox'))).toEqual([]);

    const schemaFourPath = path.join(root, 'schema-four.sqlite');
    await Effect.runPromise(initializeUsageStore({ dbPath: schemaFourPath }));
    shapeSchemaFourStore(schemaFourPath);
    const schemaFourDb = new Database(schemaFourPath, { create: false, readonly: true });
    const schemaFour = readSchema(schemaFourDb);
    schemaFourDb.close(true);
    expect(schemaFour.filter(isSchemaFourOutboxObject).map(({ name }) => name)).toEqual([
      ...SCHEMA_FOUR_OUTBOX_OBJECTS,
    ]);
    expect(schemaFour.filter((object) => !isSchemaFourOutboxObject(object))).toEqual(freshSchema);

    // Upgrading converges on the fresh layout.
    await Effect.runPromise(initializeUsageStore({ dbPath: schemaFourPath }));
    const upgraded = new Database(schemaFourPath, { create: false, readonly: true });
    expect(readSchema(upgraded)).toEqual(freshSchema);
    upgraded.close(true);
  });

  test('reopening a schema-5 store changes nothing', async () => {
    const dbPath = await createPopulatedStore('usage-store-schema-5-reopen-');
    const before = new Database(dbPath, { create: false, readonly: true });
    const versionBefore = readUserVersion(before);
    const schemaBefore = readSchema(before);
    const rowsBefore = readTableRows(before);
    before.close(true);
    expect(versionBefore).toBe(USAGE_STORE_SCHEMA_VERSION);

    expect(await Effect.runPromise(initializeUsageStore({ dbPath }))).toBe(USAGE_STORE_SCHEMA_VERSION);
    expect(await Effect.runPromise(initializeUsageStore({ dbPath }))).toBe(USAGE_STORE_SCHEMA_VERSION);

    const reopened = new Database(dbPath, { create: false, readonly: true });
    try {
      expect(readUserVersion(reopened)).toBe(versionBefore);
      expect(readSchema(reopened)).toEqual(schemaBefore);
      expect(readTableRows(reopened)).toEqual(rowsBefore);
    } finally {
      reopened.close(true);
    }
  });

  test('refuses a store newer than schema 5 from the writer and the reader without touching it', async () => {
    const dbPath = await createPopulatedStore('usage-store-schema-6-refusal-');
    const newer = new Database(dbPath, { create: false, readwrite: true });
    newer.exec(`PRAGMA user_version = ${USAGE_STORE_SCHEMA_VERSION + 1}`);
    const schemaBefore = readSchema(newer);
    const rowsBefore = readTableRows(newer);
    newer.close(true);

    const writerRefusal = await Effect.runPromise(Effect.flip(initializeUsageStore({ dbPath })));
    expect(writerRefusal).toMatchObject({
      _tag: 'UsageStoreError',
      operation: 'openUsageStoreWriter',
      reason: 'schema-too-new',
    });
    expect(writerRefusal.message).toContain(
      `Usage store schema ${USAGE_STORE_SCHEMA_VERSION + 1} is newer than supported schema ${USAGE_STORE_SCHEMA_VERSION}`,
    );
    const readerRefusal = await Effect.runPromise(Effect.flip(queryUsageStoreGeneration({ dbPath })));
    expect(readerRefusal).toMatchObject({ _tag: 'UsageStoreError', reason: 'schema-too-new' });

    const untouched = new Database(dbPath, { create: false, readonly: true });
    try {
      expect(readUserVersion(untouched)).toBe(USAGE_STORE_SCHEMA_VERSION + 1);
      expect(readSchema(untouched)).toEqual(schemaBefore);
      expect(readTableRows(untouched)).toEqual(rowsBefore);
    } finally {
      untouched.close(true);
    }
  });

  test('query-only readers answer a typed schema-too-old for a schema-4 store the engine has not upgraded', async () => {
    const dbPath = await createPopulatedStore('usage-store-schema-4-reader-');
    shapeSchemaFourStore(dbPath);
    const legacy = new Database(dbPath, { create: false, readonly: true });
    const schemaBefore = readSchema(legacy);
    const rowsBefore = readTableRows(legacy);
    const generationBefore = readGeneration(legacy);
    legacy.close(true);

    const reads: readonly Effect.Effect<unknown, UsageStoreError>[] = [
      queryUsageStoreGeneration({ dbPath }),
      queryUsageLocalMachine({ dbPath }),
      queryLatestProviderQuotaObservations({ dbPath }),
    ];
    for (const read of reads) {
      const refusal = await Effect.runPromise(Effect.flip(read));
      expect(refusal).toMatchObject({ _tag: 'UsageStoreError', reason: 'schema-too-old' });
      expect(refusal.message).toContain(
        `Usage store schema 4 is older than required schema ${USAGE_STORE_SCHEMA_VERSION}`,
      );
    }

    // The reader never migrates: the store keeps schema 4 and its outbox until the engine opens it.
    const untouched = new Database(dbPath, { create: false, readonly: true });
    try {
      expect(readUserVersion(untouched)).toBe(4);
      expect(readSchema(untouched)).toEqual(schemaBefore);
      expect(readTableRows(untouched)).toEqual(rowsBefore);
    } finally {
      untouched.close(true);
    }

    expect(await Effect.runPromise(initializeUsageStore({ dbPath }))).toBe(USAGE_STORE_SCHEMA_VERSION);
    expect(await Effect.runPromise(queryUsageStoreGeneration({ dbPath }))).toBe(generationBefore);
  });
});

describe('a failed writer open carries a typed reason', () => {
  const createFreshStore = async (prefix: string): Promise<string> => {
    const root = await mkdtemp(path.join(tmpdir(), prefix));
    temporaryRoots.push(root);
    const dbPath = path.join(root, 'usage-store.sqlite');
    await Effect.runPromise(initializeUsageStore({ dbPath }));
    return dbPath;
  };

  test('a store newer than supported fails the writer open with schema-too-new and the quoted message', async () => {
    const dbPath = await createFreshStore('usage-store-writer-schema-too-new-');
    const newer = new Database(dbPath, { create: false, readwrite: true });
    newer.exec(`PRAGMA user_version = ${USAGE_STORE_SCHEMA_VERSION + 1}`);
    newer.close(true);

    const refusal = await Effect.runPromise(Effect.flip(initializeUsageStore({ dbPath })));
    expect(refusal).toMatchObject({
      _tag: 'UsageStoreError',
      operation: 'openUsageStoreWriter',
      reason: 'schema-too-new',
    });
    expect(refusal.message).toBe(
      `openUsageStoreWriter ${dbPath}: Usage store schema ${USAGE_STORE_SCHEMA_VERSION + 1} is newer than supported schema ${USAGE_STORE_SCHEMA_VERSION}`,
    );
  });

  test('an incompatible local machine projection fails the writer open with migration-failure', async () => {
    const dbPath = await createFreshStore('usage-store-writer-machine-projection-');
    const conflict = new Database(dbPath, { create: false, readwrite: true });
    conflict.exec(`
      DROP TABLE usage_local_machine;
      CREATE TABLE usage_local_machine (
        singleton INTEGER PRIMARY KEY,
        machine_id TEXT NOT NULL,
        machine_label TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);
    conflict.close(true);

    const failed = await Effect.runPromise(Effect.flip(initializeUsageStore({ dbPath })));
    expect(failed).toMatchObject({
      _tag: 'UsageStoreError',
      operation: 'openUsageStoreWriter',
      reason: 'migration-failure',
    });
    expect(failed.message).toContain('The local machine projection schema is incompatible.');
  });

  test('provider quota history over its stream read budget fails the writer open with migration-failure', async () => {
    const dbPath = await createFreshStore('usage-store-writer-quota-budget-');
    const overBudget = new Database(dbPath, { create: false, readwrite: true });
    // One observation per machine gives one stream each; dropping the read projections makes the
    // migration backfill them and then enforce the budget.
    overBudget.exec(`
      WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${MAX_PROVIDER_QUOTA_STREAMS + 1})
      INSERT INTO provider_quota_observations (
        provider_key, provider_label, account_scope, machine_id, machine_label, source_key, source_mode,
        source_confidence, source_event_key, state, plan, provider_generated_at, first_observed_at,
        last_observed_at, content_hash
      )
      SELECT
        'codex', 'Codex', NULL, 'machine-' || i, NULL, 'poll', 'poll', 'authoritative', NULL, 'ok', NULL, NULL,
        '2026-07-15T01:00:00.000Z', '2026-07-15T01:00:00.000Z', 'hash-' || i
      FROM n;
      DROP TABLE provider_quota_latest_heads;
      DROP TABLE provider_quota_streams;
    `);
    overBudget.close(true);

    const failed = await Effect.runPromise(Effect.flip(initializeUsageStore({ dbPath })));
    expect(failed).toMatchObject({
      _tag: 'UsageStoreError',
      operation: 'openUsageStoreWriter',
      reason: 'migration-failure',
    });
    expect(failed.message).toContain(`exceeds its ${MAX_PROVIDER_QUOTA_STREAMS}-stream read budget`);
  });

  test('an SQL error raised while migrating fails the writer open with migration-failure', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'usage-store-writer-migration-sql-'));
    temporaryRoots.push(root);
    const dbPath = path.join(root, 'usage-store.sqlite');
    const legacy = new Database(dbPath);
    legacy.exec(`
      CREATE VIEW served_report_rows AS SELECT 1 AS incompatible;
      PRAGMA user_version = 0;
    `);
    legacy.close(true);
    await chmod(dbPath, 0o600);

    const failed = await Effect.runPromise(Effect.flip(initializeUsageStore({ dbPath })));
    expect(failed).toMatchObject({
      _tag: 'UsageStoreError',
      operation: 'openUsageStoreWriter',
      reason: 'migration-failure',
    });
  });

  test('an open failure outside the migration keeps storage-failure', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'usage-store-writer-not-a-database-'));
    temporaryRoots.push(root);
    const dbPath = path.join(root, 'usage-store.sqlite');
    // SQLite rejects the file on its first statement, before the writer reaches the migration.
    await writeFile(dbPath, 'this is not a SQLite database, only text long enough to fill a header.\n'.repeat(8), {
      mode: 0o600,
    });

    const failed = await Effect.runPromise(Effect.flip(initializeUsageStore({ dbPath })));
    expect(failed).toMatchObject({
      _tag: 'UsageStoreError',
      operation: 'openUsageStoreWriter',
      reason: 'storage-failure',
    });
  });
});

describe('a store upgrade SQLite already rolled back', () => {
  test('fails the writer open with migration-failure naming that failure, and leaves both markers unset', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'usage-store-writer-migration-rolled-back-'));
    temporaryRoots.push(root);
    const dbPath = path.join(root, 'usage-store.sqlite');
    await Effect.runPromise(initializeUsageStore({ dbPath }));
    const marker = 'migration.rtk-contributions-v1';
    // An earlier marker-guarded step runs first and writes its own marker inside the same transaction.
    const earlierMarker = 'migration.merge-row-v3-vcs';
    const store = new Database(dbPath, { create: false, readwrite: true });
    store.query('UPDATE usage_store_metadata SET value = 0 WHERE key IN (?, ?)').run(marker, earlierMarker);
    store.exec(`CREATE TRIGGER refuse_marker BEFORE UPDATE ON usage_store_metadata WHEN NEW.key = '${marker}' BEGIN
        SELECT RAISE(ROLLBACK, 'the store refused the migration marker');
      END`);
    store.close(true);

    const failed = await Effect.runPromise(Effect.flip(initializeUsageStore({ dbPath })));
    expect(failed).toMatchObject({
      _tag: 'UsageStoreError',
      operation: 'openUsageStoreWriter',
      reason: 'migration-failure',
    });
    expect(failed.message).toContain('the store refused the migration marker');
    expect(failed.message).not.toContain('no transaction is active');
    const after = new Database(dbPath, { readonly: true });
    try {
      expect(readMetadata(after).find(({ key }) => key === marker)?.value).toBe(0);
      expect(readMetadata(after).find(({ key }) => key === earlierMarker)?.value).toBe(0);
      expect(readUserVersion(after)).toBe(USAGE_STORE_SCHEMA_VERSION);
    } finally {
      after.close();
    }
  });
});
