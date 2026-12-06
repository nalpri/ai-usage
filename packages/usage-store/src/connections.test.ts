import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, rename, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Effect } from 'effect';
import {
  initializeUsageStore,
  migrateWriterDatabase,
  setUsageStoreConnectionsForTesting,
  withUsageStoreReader,
  withUsageStoreWriter,
} from './connections';
import { UsageStoreError } from './errors';
import { USAGE_STORE_SCHEMA_VERSION } from './migration';
import { createTrackedSqliteDatabase, type RawSqliteDatabase } from './sqlite-database';

const temporaryRoots: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryRoots.splice(0).map((root) => rm(root, { force: true, recursive: true })));
});

const createStore = async (): Promise<string> => {
  const root = await mkdtemp(path.join(tmpdir(), 'usage-store-writer-busy-'));
  temporaryRoots.push(root);
  const dbPath = path.join(root, 'usage-store.sqlite');
  await Effect.runPromise(initializeUsageStore({ dbPath }));
  return dbPath;
};

const failureOf = (run: () => unknown): unknown => {
  try {
    run();
  } catch (cause) {
    return cause;
  }
  throw new Error('Expected the migration to fail.');
};

// The seam is the writer's migration boundary itself, not a full writer open: the open sets a 5 s busy
// timeout, so meeting real contention there would cost 5 s per run. A connection with no busy timeout
// meets the same SQLITE_BUSY on `migrate()`'s `BEGIN IMMEDIATE` at once.
describe('the writer migration boundary', () => {
  test('lock contention on BEGIN IMMEDIATE keeps storage-failure, not migration-failure', async () => {
    const dbPath = await createStore();
    const holder = new Database(dbPath, { create: false, readwrite: true });
    const contender = createTrackedSqliteDatabase(
      new Database(dbPath, { create: false, readwrite: true }) as unknown as RawSqliteDatabase,
    );
    try {
      contender.exec('PRAGMA busy_timeout = 0');
      holder.exec('BEGIN IMMEDIATE');
      const failure = failureOf(() => migrateWriterDatabase(contender, dbPath));
      expect(failure).toBeInstanceOf(UsageStoreError);
      expect(failure).toMatchObject({
        operation: 'openUsageStoreWriter',
        reason: 'storage-failure',
        cause: expect.objectContaining({ code: 'SQLITE_BUSY' }),
      });
      holder.exec('ROLLBACK');
    } finally {
      contender.close(true);
      holder.close(true);
    }
  });

  test('a failure raised by the migration itself stays migration-failure', async () => {
    const dbPath = await createStore();
    const db = createTrackedSqliteDatabase(
      new Database(dbPath, { create: false, readwrite: true }) as unknown as RawSqliteDatabase,
    );
    try {
      db.exec('DROP TABLE usage_local_machine');
      db.exec('CREATE TABLE usage_local_machine (singleton INTEGER PRIMARY KEY)');
      const failure = failureOf(() => migrateWriterDatabase(db, dbPath));
      expect(failure).toMatchObject({ operation: 'openUsageStoreWriter', reason: 'migration-failure' });
    } finally {
      db.close(true);
    }
  });
});

describe('the connection test seam', () => {
  const fixtureConnection =
    (label: string) =>
    <A>(_dbPath: string, _use: unknown): Effect.Effect<A, UsageStoreError> =>
      Effect.succeed(label as A);

  test('refuses a second registration for a path that already has one', () => {
    const dispose = setUsageStoreConnectionsForTesting('/fixture/seam-double.sqlite', {
      withUsageStoreReader: fixtureConnection('first'),
    });
    try {
      expect(() =>
        setUsageStoreConnectionsForTesting('/fixture/seam-double.sqlite', {
          withUsageStoreReader: fixtureConnection('second'),
        }),
      ).toThrow('Usage store test connections are already registered for /fixture/seam-double.sqlite');
    } finally {
      dispose();
    }
  });

  test('the disposer removes exactly its own registration', async () => {
    const disposeFirst = setUsageStoreConnectionsForTesting('/fixture/seam-first.sqlite', {
      withUsageStoreReader: fixtureConnection('first'),
    });
    const disposeSecond = setUsageStoreConnectionsForTesting('/fixture/seam-second.sqlite', {
      withUsageStoreWriter: fixtureConnection('second'),
    });
    try {
      disposeFirst();
      const reopened = await Effect.runPromise(
        Effect.result(withUsageStoreReader('/fixture/seam-first.sqlite', () => Effect.succeed('fixture'))),
      );
      expect(reopened._tag === 'Failure' ? reopened.failure.reason : reopened).toBe('store-missing');
      expect(
        await Effect.runPromise(withUsageStoreWriter('/fixture/seam-second.sqlite', () => Effect.succeed('real'))),
      ).toBe('second');
      // A disposer run again does not remove a later registration of the same path.
      const disposeAgain = setUsageStoreConnectionsForTesting('/fixture/seam-first.sqlite', {
        withUsageStoreReader: fixtureConnection('again'),
      });
      disposeFirst();
      expect(
        await Effect.runPromise(withUsageStoreReader('/fixture/seam-first.sqlite', () => Effect.succeed('real'))),
      ).toBe('again');
      disposeAgain();
    } finally {
      disposeSecond();
    }
  });

  test('a stale disposer does not remove a later registration of the same connections object', async () => {
    const connections = { withUsageStoreReader: fixtureConnection('shared') };
    const disposeStale = setUsageStoreConnectionsForTesting('/fixture/seam-shared.sqlite', connections);
    disposeStale();
    const disposeCurrent = setUsageStoreConnectionsForTesting('/fixture/seam-shared.sqlite', connections);
    try {
      disposeStale();
      expect(
        await Effect.runPromise(withUsageStoreReader('/fixture/seam-shared.sqlite', () => Effect.succeed('real'))),
      ).toBe('shared');
    } finally {
      disposeCurrent();
    }
    const reopened = await Effect.runPromise(
      Effect.result(withUsageStoreReader('/fixture/seam-shared.sqlite', () => Effect.succeed('fixture'))),
    );
    expect(reopened._tag === 'Failure' ? reopened.failure.reason : reopened).toBe('store-missing');
  });
});

// A store open validates (reader) or migrates (writer) once per schema state: the result is reused only for
// the same file and the same `user_version` and `schema_version` cookie. Each test below changes one of them
// through another connection and expects the next open to notice.
describe('store opens validate or migrate once per schema state', () => {
  const editStore = (dbPath: string, sql: string): void => {
    const db = new Database(dbPath, { create: false, readwrite: true });
    try {
      db.exec(sql);
    } finally {
      db.close();
    }
  };

  const readerOutcome = async (dbPath: string): Promise<string> => {
    const outcome = await Effect.runPromise(
      Effect.result(withUsageStoreReader(dbPath, () => Effect.succeed('opened'))),
    );
    return outcome._tag === 'Failure' ? outcome.failure.reason : outcome.success;
  };

  const indexExists = (dbPath: string, name: string): boolean => {
    const db = new Database(dbPath, { readonly: true });
    try {
      return db.query("SELECT 1 FROM sqlite_schema WHERE type = 'index' AND name = ?").get(name) !== null;
    } finally {
      db.close();
    }
  };

  test('two reader opens of an unchanged valid store both succeed', async () => {
    const dbPath = await createStore();
    expect(await readerOutcome(dbPath)).toBe('opened');
    expect(await readerOutcome(dbPath)).toBe('opened');
  });

  test('a schema change after a valid reader open is validated again and reported corrupt', async () => {
    const dbPath = await createStore();
    expect(await readerOutcome(dbPath)).toBe('opened');
    editStore(dbPath, 'DROP INDEX idx_served_report_rows_facets');
    expect(await readerOutcome(dbPath)).toBe('corrupt');
  });

  test('a schema change after a writer open is migrated again', async () => {
    const dbPath = await createStore();
    await Effect.runPromise(withUsageStoreWriter(dbPath, () => Effect.void));
    editStore(dbPath, 'DROP INDEX idx_usage_rows_fleet');
    expect(indexExists(dbPath, 'idx_usage_rows_fleet')).toBe(false);
    await Effect.runPromise(withUsageStoreWriter(dbPath, () => Effect.void));
    expect(indexExists(dbPath, 'idx_usage_rows_fleet')).toBe(true);
  });

  test('a store replaced at the same path by a schema-4 store is refused by readers and migrated by the writer', async () => {
    const dbPath = await createStore();
    expect(await readerOutcome(dbPath)).toBe('opened');
    await Effect.runPromise(withUsageStoreWriter(dbPath, () => Effect.void));
    const replacementPath = await createStore();
    editStore(replacementPath, 'PRAGMA user_version = 4');
    await rename(replacementPath, dbPath);

    expect(await readerOutcome(dbPath)).toBe('schema-too-old');
    await Effect.runPromise(withUsageStoreWriter(dbPath, () => Effect.void));
    const db = new Database(dbPath, { readonly: true });
    try {
      expect(db.query('PRAGMA user_version').get()).toEqual({ user_version: USAGE_STORE_SCHEMA_VERSION });
    } finally {
      db.close();
    }
    expect(await readerOutcome(dbPath)).toBe('opened');
  });

  test('a migration marker reset after a writer open is migrated again', async () => {
    const dbPath = await createStore();
    await Effect.runPromise(withUsageStoreWriter(dbPath, () => Effect.void));
    // A data-only change the schema cookie does not show: the marker step must run again and set it back.
    editStore(dbPath, "UPDATE usage_store_metadata SET value = 0 WHERE key = 'migration.rtk-contributions-v1'");
    await Effect.runPromise(withUsageStoreWriter(dbPath, () => Effect.void));
    const db = new Database(dbPath, { readonly: true });
    try {
      expect(
        db.query("SELECT value FROM usage_store_metadata WHERE key = 'migration.rtk-contributions-v1'").get(),
      ).toEqual({ value: 1 });
    } finally {
      db.close();
    }
  });

  test('a writer open of an already migrated store does not take the write lock', async () => {
    const dbPath = await createStore();
    await Effect.runPromise(withUsageStoreWriter(dbPath, () => Effect.void));
    // Another connection holds the write lock. A migration would wait for it on BEGIN IMMEDIATE (5 s busy
    // timeout) and then fail; an open that reuses the recorded migration never asks for it.
    const holder = new Database(dbPath, { create: false, readwrite: true });
    try {
      holder.exec('BEGIN IMMEDIATE');
      const startedAt = performance.now();
      expect(await Effect.runPromise(withUsageStoreWriter(dbPath, () => Effect.succeed('opened')))).toBe('opened');
      expect(performance.now() - startedAt).toBeLessThan(4000);
      holder.exec('ROLLBACK');
    } finally {
      holder.close();
    }
  });

  // A store written before the session launch edge tables (ADR 0111) has the same user_version as a current
  // one; only its tables, and so its schema cookie, differ.
  const DROP_LAUNCH_EDGE_TABLES = 'DROP TABLE session_launch_edges; DROP TABLE session_launch_edge_sessions;';

  const launchEdgeTablesState = (dbPath: string): { schemaVersion: number; tables: number; userVersion: number } => {
    const db = new Database(dbPath, { readonly: true });
    try {
      const { tables } = db
        .query(
          "SELECT count(*) AS tables FROM sqlite_schema WHERE type = 'table' AND name IN ('session_launch_edge_sessions', 'session_launch_edges')",
        )
        .get() as { tables: number };
      const { schema_version: schemaVersion } = db.query('PRAGMA schema_version').get() as { schema_version: number };
      const { user_version: userVersion } = db.query('PRAGMA user_version').get() as { user_version: number };
      return { schemaVersion, tables, userVersion };
    } finally {
      db.close();
    }
  };

  test('a store without the launch edge tables replaces a validated current store and is still migrated', async () => {
    const dbPath = await createStore();
    expect(await readerOutcome(dbPath)).toBe('opened');
    await Effect.runPromise(withUsageStoreWriter(dbPath, () => Effect.void));
    const replacementPath = await createStore();
    editStore(replacementPath, DROP_LAUNCH_EDGE_TABLES);
    expect(launchEdgeTablesState(replacementPath)).toMatchObject({
      tables: 0,
      userVersion: USAGE_STORE_SCHEMA_VERSION,
    });
    await rename(replacementPath, dbPath);

    // Readers validate the machine and served report tables only, never the additive families.
    expect(await readerOutcome(dbPath)).toBe('opened');
    await Effect.runPromise(withUsageStoreWriter(dbPath, () => Effect.void));
    expect(launchEdgeTablesState(dbPath)).toMatchObject({ tables: 2, userVersion: USAGE_STORE_SCHEMA_VERSION });
    expect(await readerOutcome(dbPath)).toBe('opened');
  });

  test('a current store that loses its launch edge tables in place is migrated again', async () => {
    const dbPath = await createStore();
    expect(await readerOutcome(dbPath)).toBe('opened');
    await Effect.runPromise(withUsageStoreWriter(dbPath, () => Effect.void));
    const current = launchEdgeTablesState(dbPath);
    editStore(dbPath, DROP_LAUNCH_EDGE_TABLES);
    // Same file and user_version: the schema cookie is what tells the two states apart.
    const preLaunch = launchEdgeTablesState(dbPath);
    expect(preLaunch).toMatchObject({ tables: 0, userVersion: current.userVersion });
    expect(preLaunch.schemaVersion).not.toBe(current.schemaVersion);

    expect(await readerOutcome(dbPath)).toBe('opened');
    await Effect.runPromise(withUsageStoreWriter(dbPath, () => Effect.void));
    expect(launchEdgeTablesState(dbPath)).toMatchObject({ tables: 2, userVersion: USAGE_STORE_SCHEMA_VERSION });
    expect(await readerOutcome(dbPath)).toBe('opened');
  });

  const writerFailureReason = async (dbPath: string): Promise<string> => {
    const outcome = await Effect.runPromise(Effect.result(withUsageStoreWriter(dbPath, () => Effect.void)));
    return outcome._tag === 'Failure' ? outcome.failure.reason : 'opened';
  };

  test('a newer store whose metadata table has another shape is refused as schema-too-new', async () => {
    const dbPath = await createStore();
    editStore(
      dbPath,
      `DROP TABLE usage_store_metadata;
       CREATE TABLE usage_store_metadata (name TEXT PRIMARY KEY);
       PRAGMA user_version = ${USAGE_STORE_SCHEMA_VERSION + 1};`,
    );
    expect(await writerFailureReason(dbPath)).toBe('schema-too-new');
  });

  test('a current store whose metadata table has another shape fails as a migration failure', async () => {
    const dbPath = await createStore();
    editStore(dbPath, 'DROP TABLE usage_store_metadata; CREATE TABLE usage_store_metadata (name TEXT PRIMARY KEY);');
    expect(await writerFailureReason(dbPath)).toBe('migration-failure');
  });
});
