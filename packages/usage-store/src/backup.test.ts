import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, setSystemTime, spyOn, test } from 'bun:test';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { chmod, copyFile, lstat, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { actualCost, normalizeUsageRow } from '@ai-usage/report-core/usage-row';
import { Effect } from 'effect';
import { USAGE_STORE_SCHEMA_VERSION } from './reader';
import { queryUsageStoreGeneration } from './report-rows';
import {
  backupUsageStore,
  importLocalRows,
  initializeUsageStore,
  type UsageStoreBackupManifest,
  updateUsageMachineLabel,
} from './writer';

const temporaryRoots: string[] = [];
const MACHINE = { id: 'backup-machine', label: 'Backup machine' };
const FIXED_NOW = new Date('2026-12-05T10:00:00.000Z');
const FIXED_STEM = 'usage-store-20261205T100000000Z-schema5-manual';
const BACKUP_FILE_NAME = /^usage-store-\d{8}T\d{9}Z-schema\d+-(manual|pre-migration)\.sqlite$/;
const SQLITE_EXTENSION = /\.sqlite$/;
const SHA256_HEX = /^[0-9a-f]{64}$/;

afterEach(async () => {
  for (const root of temporaryRoots.splice(0)) {
    // A test may leave a read-only directory behind; give it back before removing the tree.
    await chmod(root, 0o700).catch(() => undefined);
    await rm(root, { force: true, recursive: true });
  }
});

const temporaryRoot = async (prefix: string): Promise<string> => {
  const root = await mkdtemp(path.join(tmpdir(), prefix));
  temporaryRoots.push(root);
  return root;
};

const usageRow = (session: string) => ({
  ...normalizeUsageRow({
    calls: 1,
    cost: actualCost(null),
    date: new Date('2026-11-20T08:00:00.000Z'),
    durationMs: 1000,
    endDate: new Date('2026-11-20T08:01:00.000Z'),
    harness: 'Claude Code',
    model: 'claude-sonnet-4-6',
    name: `Backup session ${session}`,
    project: 'example-project',
    provider: 'Claude sub',
    tokens: { cr: 0, cw: 0, in: 10, out: 20 },
  }),
  source: { harnessKey: 'claude', sourcePath: '/synthetic/project', sourceSessionId: `backup-session-${session}` },
});

/** A current store holding two usage rows, written through the public writer. */
const createStore = async (prefix: string): Promise<{ readonly dbPath: string; readonly root: string }> => {
  const root = await temporaryRoot(prefix);
  const dbPath = path.join(root, 'store', 'usage-store.sqlite');
  await Effect.runPromise(initializeUsageStore({ dbPath }));
  await Effect.runPromise(updateUsageMachineLabel({ dbPath, machine: MACHINE }));
  await Effect.runPromise(importLocalRows({ dbPath, machine: MACHINE, rows: [usageRow('a'), usageRow('b')] }));
  return { dbPath, root };
};

const withDatabase = <Value>(dbPath: string, use: (db: Database) => Value): Value => {
  const db = new Database(dbPath, { create: false, readwrite: true });
  try {
    return use(db);
  } finally {
    db.close(true);
  }
};

const readOnly = <Value>(dbPath: string, use: (db: Database) => Value): Value => {
  const db = new Database(dbPath, { readonly: true });
  try {
    return use(db);
  } finally {
    db.close(true);
  }
};

const userVersionOf = (dbPath: string): number =>
  readOnly(dbPath, (db) => (db.query('PRAGMA user_version').get() as { user_version: number }).user_version);

const usageRowCountOf = (dbPath: string): number =>
  readOnly(dbPath, (db) => (db.query('SELECT count(*) AS count FROM usage_rows').get() as { count: number }).count);

const tablesOf = (dbPath: string): readonly string[] =>
  readOnly(dbPath, (db) =>
    (db.query("SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name").all() as { name: string }[]).map(
      (row) => row.name,
    ),
  );

const sha256Of = async (filePath: string): Promise<string> =>
  createHash('sha256')
    .update(await readFile(filePath))
    .digest('hex');

const modeOf = async (filePath: string): Promise<number> => (await lstat(filePath)).mode % 0o1000;

const entriesOf = async (directory: string): Promise<readonly string[]> =>
  (await readdir(directory).catch(() => [] as string[])).sort();

const manifestOf = async (filePath: string): Promise<UsageStoreBackupManifest> =>
  JSON.parse(await readFile(filePath, 'utf8')) as UsageStoreBackupManifest;

const failureOf = async (effect: Effect.Effect<unknown, { readonly reason: string }>): Promise<string> =>
  (await Effect.runPromise(Effect.flip(effect))).reason;

/** Shapes the store as schema 4 left it: the version, and a replication outbox table schema 5 drops. */
const shapeSchemaFour = (dbPath: string): void =>
  withDatabase(dbPath, (db) => {
    db.exec('CREATE TABLE replication_outbox_state (singleton INTEGER PRIMARY KEY CHECK (singleton = 1))');
    db.exec('INSERT INTO replication_outbox_state (singleton) VALUES (1)');
    db.exec('PRAGMA user_version = 4');
  });

const outboxRowsOf = (dbPath: string) =>
  readOnly(dbPath, (db) => db.query('SELECT singleton FROM replication_outbox_state').all());

/** Runs `use` and returns the paths whose descriptors were fsynced meanwhile, in order. */
const syncedPathsDuring = async (use: () => Promise<unknown>): Promise<readonly string[]> => {
  const { fsyncSync, openSync } = fs;
  const opened = new Map<number, string>();
  const synced: string[] = [];
  const openSpy = spyOn(fs, 'openSync').mockImplementation(((...args: Parameters<typeof openSync>) => {
    const descriptor = openSync(...args);
    opened.set(descriptor, path.resolve(String(args[0])));
    return descriptor;
  }) as typeof openSync);
  const fsyncSpy = spyOn(fs, 'fsyncSync').mockImplementation((descriptor: number) => {
    synced.push(opened.get(descriptor) ?? `descriptor ${descriptor}`);
    fsyncSync(descriptor);
  });
  try {
    await use();
  } finally {
    openSpy.mockRestore();
    fsyncSpy.mockRestore();
  }
  return synced;
};

/**
 * Opens the writer in a child process that kills itself with SIGKILL at the rename that would publish its
 * verified snapshot copy, as a crash between the copy and its commit would. Returns the signal, or the exit
 * code and error output of a child that was not killed.
 */
const openKilledBeforeRename = async (dbPath: string): Promise<string> => {
  const script = `
    const fs = require('node:fs');
    const rename = fs.renameSync;
    fs.renameSync = (from, to) => {
      if (String(from).endsWith('.partial')) process.kill(process.pid, 'SIGKILL');
      return rename(from, to);
    };
    const { Effect } = await import('effect');
    const { initializeUsageStore } = await import(${JSON.stringify(path.join(import.meta.dir, 'writer.ts'))});
    await Effect.runPromise(initializeUsageStore({ dbPath: process.env.SNAPSHOT_TEST_DB_PATH }));
  `;
  const child = Bun.spawn([process.execPath, '-e', script], {
    cwd: import.meta.dir,
    env: { ...process.env, SNAPSHOT_TEST_DB_PATH: dbPath },
    stderr: 'pipe',
    stdout: 'ignore',
  });
  const [exitCode, stderr] = await Promise.all([child.exited, new Response(child.stderr).text()]);
  return child.signalCode === null ? `exit ${exitCode}: ${stderr}` : String(child.signalCode);
};

describe('backupUsageStore: the manual store backup', () => {
  test('copies a current store owner-only, verified, with a manifest that names no path', async () => {
    const { dbPath, root } = await createStore('usage-store-backup-current-');
    const directory = path.join(root, 'backups-out');

    const result = await Effect.runPromise(backupUsageStore({ dbPath, directory, kind: 'manual' }));

    expect(result.file).toMatch(BACKUP_FILE_NAME);
    expect(result.file).toContain(`-schema${USAGE_STORE_SCHEMA_VERSION}-manual.sqlite`);
    const copyPath = path.join(directory, result.file);
    const manifestPath = copyPath.replace(SQLITE_EXTENSION, '.json');
    expect(await entriesOf(directory)).toEqual([path.basename(manifestPath), result.file].sort());
    expect(await modeOf(directory)).toBe(0o700);
    expect(await modeOf(copyPath)).toBe(0o600);
    expect(await modeOf(manifestPath)).toBe(0o600);
    expect(userVersionOf(copyPath)).toBe(USAGE_STORE_SCHEMA_VERSION);
    expect(usageRowCountOf(copyPath)).toBe(2);
    expect(usageRowCountOf(copyPath)).toBe(usageRowCountOf(dbPath));
    expect(readOnly(copyPath, (db) => db.query('PRAGMA integrity_check').all())).toEqual([{ integrity_check: 'ok' }]);

    const manifest = await manifestOf(manifestPath);
    expect(manifest).toEqual(result.manifest);
    expect(manifest).toEqual({
      bytes: (await lstat(copyPath)).size,
      createdAt: expect.any(String),
      kind: 'manual',
      sha256: await sha256Of(copyPath),
      sourceSchemaVersion: USAGE_STORE_SCHEMA_VERSION,
    });
    expect(Object.values(manifest).some((value) => String(value).includes('/'))).toBe(false);
    // The copy is a usage store of its own: the reader opens it.
    await expect(Effect.runPromise(queryUsageStoreGeneration({ dbPath: copyPath }))).resolves.toBeNumber();
  });

  test('a destination it creates is durable: the parent of every directory it made is synced', async () => {
    const { dbPath, root } = await createStore('usage-store-backup-new-destination-');
    const directory = path.join(root, 'new', 'nested', 'backups-out');

    const synced = await syncedPathsDuring(() =>
      Effect.runPromise(backupUsageStore({ dbPath, directory, kind: 'manual' })),
    );

    expect(await modeOf(directory)).toBe(0o700);
    if (process.platform !== 'win32') {
      expect(synced).toEqual(
        expect.arrayContaining([root, path.join(root, 'new'), path.join(root, 'new', 'nested'), directory]),
      );
    }
  });

  test('copies one consistent state: uncommitted writes of a concurrent writer stay out, and a later commit changes nothing', async () => {
    const { dbPath, root } = await createStore('usage-store-backup-consistent-');
    const directory = path.join(root, 'backups-out');
    const writer = new Database(dbPath, { create: false, readwrite: true });
    let result: { readonly file: string; readonly manifest: UsageStoreBackupManifest };
    try {
      expect(writer.query('PRAGMA journal_mode').get()).toEqual({ journal_mode: 'wal' });
      writer.exec('BEGIN IMMEDIATE');
      writer.exec("INSERT INTO usage_store_metadata (key, value) VALUES ('uncommitted-marker', 1)");
      writer.exec('DELETE FROM usage_rows WHERE row_key = (SELECT min(row_key) FROM usage_rows)');

      result = await Effect.runPromise(backupUsageStore({ dbPath, directory, kind: 'manual' }));

      writer.exec('COMMIT');
    } finally {
      writer.close(true);
    }
    const copyPath = path.join(directory, result.file);
    expect(
      readOnly(copyPath, (db) =>
        db.query("SELECT key FROM usage_store_metadata WHERE key = 'uncommitted-marker'").all(),
      ),
    ).toEqual([]);
    expect(usageRowCountOf(copyPath)).toBe(2);
    expect(usageRowCountOf(dbPath)).toBe(1);
    expect(await sha256Of(copyPath)).toBe(result.manifest.sha256);
  });

  test('backs up a schema-4 store the reader refuses, and records its version', async () => {
    const { dbPath, root } = await createStore('usage-store-backup-schema-four-');
    shapeSchemaFour(dbPath);
    expect(await failureOf(queryUsageStoreGeneration({ dbPath }))).toBe('schema-too-old');
    const directory = path.join(root, 'backups-out');

    const result = await Effect.runPromise(backupUsageStore({ dbPath, directory, kind: 'manual' }));

    expect(result.file).toContain('-schema4-manual.sqlite');
    expect(result.manifest.sourceSchemaVersion).toBe(4);
    expect(userVersionOf(path.join(directory, result.file))).toBe(4);
    expect(tablesOf(path.join(directory, result.file))).toContain('replication_outbox_state');
    // The backup never migrates or writes its source.
    expect(userVersionOf(dbPath)).toBe(4);
  });

  test('a missing store is store-missing and creates no destination', async () => {
    const root = await temporaryRoot('usage-store-backup-missing-');
    const directory = path.join(root, 'backups-out');

    expect(
      await failureOf(backupUsageStore({ dbPath: path.join(root, 'absent.sqlite'), directory, kind: 'manual' })),
    ).toBe('store-missing');
    expect(await entriesOf(root)).toEqual([]);
  });

  test('a destination that is a symlink, a file, or a directory others can read is invalid-input and nothing is written', async () => {
    const { dbPath, root } = await createStore('usage-store-backup-destination-');
    const target = path.join(root, 'real-target');
    await mkdir(target, { mode: 0o700 });
    const linked = path.join(root, 'linked');
    await symlink(target, linked);
    const file = path.join(root, 'a-file');
    await writeFile(file, 'not a directory', { mode: 0o600 });
    const shared = path.join(root, 'shared');
    await mkdir(shared, { mode: 0o700 });
    await chmod(shared, 0o755);

    for (const directory of [linked, file, shared]) {
      expect(await failureOf(backupUsageStore({ dbPath, directory, kind: 'manual' }))).toBe('invalid-input');
    }
    expect(await entriesOf(target)).toEqual([]);
    expect(await entriesOf(shared)).toEqual([]);
    expect(await readFile(file, 'utf8')).toBe('not a directory');
    expect(await modeOf(shared)).toBe(0o755);
  });

  test('a destination made read-only after its creation fails typed and leaves nothing', async () => {
    const { dbPath, root } = await createStore('usage-store-backup-read-only-');
    const directory = path.join(root, 'backups-out');
    await mkdir(directory, { mode: 0o700 });
    await chmod(directory, 0o500);

    // 0500 is not the owner-only 0700 a destination must have, so it is refused before any write.
    expect(await failureOf(backupUsageStore({ dbPath, directory, kind: 'manual' }))).toBe('invalid-input');
    await chmod(directory, 0o700);
    expect(await entriesOf(directory)).toEqual([]);
  });

  test('an existing file of the same name is never overwritten', async () => {
    const { dbPath, root } = await createStore('usage-store-backup-existing-copy-');
    const directory = path.join(root, 'backups-out');
    await mkdir(directory, { mode: 0o700 });
    await writeFile(path.join(directory, `${FIXED_STEM}.sqlite`), 'an earlier file', { mode: 0o600 });

    expect(await failureOf(backupUsageStore({ dbPath, directory, kind: 'manual', now: FIXED_NOW }))).toBe(
      'invalid-input',
    );
    expect(await entriesOf(directory)).toEqual([`${FIXED_STEM}.sqlite`]);
    expect(await readFile(path.join(directory, `${FIXED_STEM}.sqlite`), 'utf8')).toBe('an earlier file');
  });

  test('a failure after the copy was written removes the copy and leaves no manifest of its own', async () => {
    const { dbPath, root } = await createStore('usage-store-backup-late-failure-');
    const directory = path.join(root, 'backups-out');
    await mkdir(directory, { mode: 0o700 });
    // The copy name is free, its manifest name is not: the attempt fails only when it commits.
    await writeFile(path.join(directory, `${FIXED_STEM}.json`), '{"earlier":true}\n', { mode: 0o600 });

    expect(await failureOf(backupUsageStore({ dbPath, directory, kind: 'manual', now: FIXED_NOW }))).toBe(
      'invalid-input',
    );
    expect(await entriesOf(directory)).toEqual([`${FIXED_STEM}.json`]);
    expect(await readFile(path.join(directory, `${FIXED_STEM}.json`), 'utf8')).toBe('{"earlier":true}\n');
  });
});

describe('the pre-migration snapshot of the writer open', () => {
  const snapshotDirectoryOf = (dbPath: string): string => path.join(path.dirname(dbPath), 'backups', 'pre-migration');
  const snapshotCopiesOf = async (dbPath: string): Promise<readonly string[]> =>
    (await entriesOf(snapshotDirectoryOf(dbPath))).filter((name) => name.endsWith('.sqlite'));
  const openWriter = (dbPath: string) => Effect.runPromise(initializeUsageStore({ dbPath }));
  const openFailure = (dbPath: string) => failureOf(initializeUsageStore({ dbPath }));

  // The literal `migration.*` markers a fresh store seeds. A new marker must be added here too: the
  // snapshot trigger relies on every marker step reporting its work (ADR 0094).
  const FRESH_STORE_MIGRATION_KEYS = [
    'migration.machine-fleet-metadata-v1',
    'migration.machine-fleet-order-v1',
    'migration.merge-row-v3-vcs',
    'migration.rtk-contributions-v1',
  ];

  test('a schema-4 store is snapshotted once before its migration, and the next open takes none', async () => {
    const { dbPath } = await createStore('usage-store-snapshot-schema-four-');
    shapeSchemaFour(dbPath);

    await openWriter(dbPath);

    const copies = await snapshotCopiesOf(dbPath);
    expect(copies).toHaveLength(1);
    expect(copies[0]).toMatch(BACKUP_FILE_NAME);
    expect(copies[0]).toContain('-schema4-pre-migration.sqlite');
    const copyPath = path.join(snapshotDirectoryOf(dbPath), copies[0] ?? '');
    expect(userVersionOf(copyPath)).toBe(4);
    expect(tablesOf(copyPath)).toContain('replication_outbox_state');
    expect(outboxRowsOf(copyPath)).toEqual([{ singleton: 1 }]);
    expect(usageRowCountOf(copyPath)).toBe(2);
    expect(await modeOf(copyPath)).toBe(0o600);
    expect(await modeOf(snapshotDirectoryOf(dbPath))).toBe(0o700);
    expect(await manifestOf(copyPath.replace(SQLITE_EXTENSION, '.json'))).toEqual({
      bytes: (await lstat(copyPath)).size,
      createdAt: expect.any(String),
      kind: 'pre-migration',
      migrationDigest: expect.stringMatching(SHA256_HEX),
      sha256: await sha256Of(copyPath),
      sourceSchemaVersion: 4,
      targetSchemaVersion: USAGE_STORE_SCHEMA_VERSION,
    });
    expect(userVersionOf(dbPath)).toBe(USAGE_STORE_SCHEMA_VERSION);
    expect(tablesOf(dbPath)).not.toContain('replication_outbox_state');

    // No step reports a change on every open: a migrated store is not snapshotted again.
    await openWriter(dbPath);
    expect(await snapshotCopiesOf(dbPath)).toHaveLength(1);
  });

  test('a fresh store takes no snapshot and seeds exactly the declared migration markers', async () => {
    const root = await temporaryRoot('usage-store-snapshot-fresh-');
    const dbPath = path.join(root, 'usage-store.sqlite');

    await openWriter(dbPath);
    await openWriter(dbPath);

    expect(await entriesOf(path.join(root, 'backups'))).toEqual([]);
    expect(
      readOnly(dbPath, (db) =>
        (
          db.query("SELECT key FROM usage_store_metadata WHERE key LIKE 'migration.%' ORDER BY key").all() as {
            key: string;
          }[]
        ).map((row) => row.key),
      ),
    ).toEqual(FRESH_STORE_MIGRATION_KEYS);
  });

  test('a current store with one migration marker reset is snapshotted once', async () => {
    const { dbPath } = await createStore('usage-store-snapshot-marker-');
    withDatabase(dbPath, (db) =>
      db.exec("UPDATE usage_store_metadata SET value = 0 WHERE key = 'migration.rtk-contributions-v1'"),
    );

    await openWriter(dbPath);
    await openWriter(dbPath);

    const copies = await snapshotCopiesOf(dbPath);
    expect(copies).toHaveLength(1);
    expect(copies[0]).toContain(`-schema${USAGE_STORE_SCHEMA_VERSION}-pre-migration.sqlite`);
  });

  test('a step that detects its own work under the current version is snapshotted before it drops a row', async () => {
    const { dbPath } = await createStore('usage-store-snapshot-self-detected-');
    // A run state table with the outcome code column but not its CHECK, holding a row the CHECK refuses:
    // the rebuild step finds this itself, under user_version 5, and drops the row.
    withDatabase(dbPath, (db) =>
      db.exec(`
        DROP TABLE work_fact_run_state;
        CREATE TABLE work_fact_run_state (
          source_id TEXT PRIMARY KEY,
          machine_id TEXT NOT NULL,
          ran_at TEXT NOT NULL,
          observed INTEGER NOT NULL CHECK (observed >= 0),
          failed INTEGER NOT NULL CHECK (failed >= 0),
          disabled INTEGER NOT NULL CHECK (disabled IN (0, 1)),
          message TEXT,
          outcome_code TEXT
        ) WITHOUT ROWID;
        INSERT INTO work_fact_run_state VALUES
          ('jira.issues', '${MACHINE.id}', '2026-11-20T08:00:00.000Z', 1, 0, 0, NULL, 'bogus');
      `),
    );
    const runSources = (path_: string) =>
      readOnly(path_, (db) => db.query('SELECT source_id FROM work_fact_run_state').all());

    await openWriter(dbPath);

    const copies = await snapshotCopiesOf(dbPath);
    expect(copies).toHaveLength(1);
    const copyPath = path.join(snapshotDirectoryOf(dbPath), copies[0] ?? '');
    expect(runSources(copyPath)).toEqual([{ source_id: 'jira.issues' }]);
    expect(runSources(dbPath)).toEqual([]);
  });

  test('two stores of one directory migrated in the same millisecond each keep their snapshot', async () => {
    const { dbPath } = await createStore('usage-store-snapshot-same-millisecond-');
    shapeSchemaFour(dbPath);
    const sibling = `${dbPath}.sibling`;
    await copyFile(dbPath, sibling);
    await chmod(sibling, 0o600);
    setSystemTime(FIXED_NOW);
    try {
      await openWriter(dbPath);
      await openWriter(sibling);
    } finally {
      setSystemTime();
    }

    expect(await snapshotCopiesOf(dbPath)).toEqual([
      'usage-store-20261205T100000000Z-schema4-pre-migration.sqlite',
      'usage-store-20261205T100000001Z-schema4-pre-migration.sqlite',
    ]);
    expect(userVersionOf(dbPath)).toBe(USAGE_STORE_SCHEMA_VERSION);
    expect(userVersionOf(sibling)).toBe(USAGE_STORE_SCHEMA_VERSION);
  });

  test('a start killed while it copied leaves only a partial copy, which the next snapshot of that store removes', async () => {
    const { dbPath } = await createStore('usage-store-snapshot-killed-');
    shapeSchemaFour(dbPath);
    const sibling = `${dbPath}.sibling`;
    await copyFile(dbPath, sibling);
    await chmod(sibling, 0o600);
    const directory = snapshotDirectoryOf(dbPath);
    const partialNames = async (): Promise<readonly string[]> =>
      (await entriesOf(directory)).filter((name) => name.endsWith('.partial'));

    // Each start is killed between its verified copy and the rename that would publish it.
    for (const store of [dbPath, sibling]) {
      expect(await openKilledBeforeRename(store)).toBe('SIGKILL');
    }
    expect(await partialNames()).toHaveLength(2);
    expect((await entriesOf(directory)).filter((name) => name.endsWith('.json'))).toEqual([]);
    expect(userVersionOf(dbPath)).toBe(4);

    // The next start of the store removes its own leftovers only, then takes its snapshot.
    await openWriter(dbPath);
    expect(await partialNames()).toHaveLength(1);
    await openWriter(sibling);
    expect(await partialNames()).toEqual([]);
    const entries = await entriesOf(directory);
    expect(entries.filter((name) => name.endsWith('.json'))).toHaveLength(2);
    expect(entries.filter((name) => name.endsWith('.sqlite'))).toHaveLength(2);
    // An empty file left to reserve a name would read as user_version 0.
    for (const name of entries.filter((entry) => entry.endsWith('.sqlite'))) {
      expect(userVersionOf(path.join(directory, name))).toBe(4);
    }
    expect(userVersionOf(dbPath)).toBe(USAGE_STORE_SCHEMA_VERSION);
  });

  test('a regular file where the backups directory belongs fails the open with migration-failure, store unchanged', async () => {
    const { dbPath } = await createStore('usage-store-snapshot-occupied-');
    shapeSchemaFour(dbPath);
    const occupied = path.join(path.dirname(dbPath), 'backups');
    await writeFile(occupied, 'not a directory', { mode: 0o600 });

    expect(await openFailure(dbPath)).toBe('migration-failure');
    expect(userVersionOf(dbPath)).toBe(4);
    expect(tablesOf(dbPath)).toContain('replication_outbox_state');
    expect(outboxRowsOf(dbPath)).toEqual([{ singleton: 1 }]);
    expect(await readFile(occupied, 'utf8')).toBe('not a directory');
  });

  test('the snapshot directories it creates are durable: the parent of each one is synced', async () => {
    const { dbPath } = await createStore('usage-store-snapshot-new-directories-');
    shapeSchemaFour(dbPath);
    const storeDirectory = path.dirname(dbPath);

    const synced = await syncedPathsDuring(() => openWriter(dbPath));

    expect(await snapshotCopiesOf(dbPath)).toHaveLength(1);
    if (process.platform !== 'win32') {
      expect(synced).toEqual(
        expect.arrayContaining([storeDirectory, path.join(storeDirectory, 'backups'), snapshotDirectoryOf(dbPath)]),
      );
    }
  });

  test("an operator's existing backups directory keeps its mode; the snapshot goes in an owner-only subdirectory", async () => {
    const { dbPath } = await createStore('usage-store-snapshot-operator-backups-');
    shapeSchemaFour(dbPath);
    const backups = path.join(path.dirname(dbPath), 'backups');
    await mkdir(backups, { mode: 0o700 });
    await chmod(backups, 0o755);
    await writeFile(path.join(backups, 'operator-copy.sqlite'), 'kept', { mode: 0o600 });

    await openWriter(dbPath);

    expect(await modeOf(backups)).toBe(0o755);
    expect(await modeOf(snapshotDirectoryOf(dbPath))).toBe(0o700);
    expect(await snapshotCopiesOf(dbPath)).toHaveLength(1);
    expect(await entriesOf(backups)).toEqual(['operator-copy.sqlite', 'pre-migration']);
  });

  test('three snapshots of the same migration in the last 24 hours stop the open without a fourth', async () => {
    const { dbPath } = await createStore('usage-store-snapshot-limit-');
    const directory = snapshotDirectoryOf(dbPath);
    // Each start below puts the store back at schema 4, as a restore of an older copy would, so every open
    // repeats the same migration from the same store state.
    shapeSchemaFour(dbPath);
    // A snapshot of this migration older than the window does not count.
    setSystemTime(new Date(Date.now() - 30 * 60 * 60 * 1000));
    try {
      await openWriter(dbPath);
    } finally {
      setSystemTime();
    }
    for (let start = 0; start < 3; start++) {
      shapeSchemaFour(dbPath);
      await openWriter(dbPath);
    }
    expect(await snapshotCopiesOf(dbPath)).toHaveLength(4);
    const manifestsBefore = (await entriesOf(directory)).filter((name) => name.endsWith('.json'));
    expect(manifestsBefore).toHaveLength(4);

    shapeSchemaFour(dbPath);
    expect(await openFailure(dbPath)).toBe('migration-failure');
    expect(await snapshotCopiesOf(dbPath)).toHaveLength(4);
    expect((await entriesOf(directory)).filter((name) => name.endsWith('.json'))).toEqual(manifestsBefore);
    expect(userVersionOf(dbPath)).toBe(4);

    // Another store of the same directory, in the same state, runs a migration of its own: it is not refused.
    const sibling = `${dbPath}.sibling`;
    await copyFile(dbPath, sibling);
    await chmod(sibling, 0o600);
    await openWriter(sibling);
    expect(userVersionOf(sibling)).toBe(USAGE_STORE_SCHEMA_VERSION);
    expect(await snapshotCopiesOf(dbPath)).toHaveLength(5);
  });

  test('successive migrations within one schema version each take a snapshot; they never count as repeats', async () => {
    const { dbPath } = await createStore('usage-store-snapshot-successive-');
    // Four code versions, each shipping one more migration under user_version 5: here, each marker step
    // finding its work again. Every migration commits, so no start is a repeat of another.
    for (const marker of FRESH_STORE_MIGRATION_KEYS) {
      withDatabase(dbPath, (db) => db.query('UPDATE usage_store_metadata SET value = 0 WHERE key = ?').run(marker));
      await openWriter(dbPath);
    }

    const copies = await snapshotCopiesOf(dbPath);
    expect(copies).toHaveLength(FRESH_STORE_MIGRATION_KEYS.length);
    expect(copies.every((name) => name.includes(`-schema${USAGE_STORE_SCHEMA_VERSION}-pre-migration`))).toBe(true);
    const digests = await Promise.all(
      copies.map(
        async (name) =>
          (await manifestOf(path.join(snapshotDirectoryOf(dbPath), name.replace(SQLITE_EXTENSION, '.json'))))
            .migrationDigest,
      ),
    );
    expect(new Set(digests).size).toBe(FRESH_STORE_MIGRATION_KEYS.length);
  });
});
