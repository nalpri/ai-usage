import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, rename, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Cause, Effect, Exit } from 'effect';
import {
  initializeUsageStore,
  migrateWriterDatabase,
  setUsageStoreConnectionsForTesting,
  usageStoreWriteTargetOf,
  withinReadTransaction,
  withUsageStoreReader,
  withUsageStoreReadSnapshot,
  withUsageStoreUnit,
  withUsageStoreWriter,
  withUsageStoreWriteTarget,
} from './connections';
import { UsageStoreError } from './errors';
import { USAGE_STORE_SCHEMA_VERSION } from './migration';
import { createTrackedSqliteDatabase, type RawSqliteDatabase, type SqliteDatabase } from './sqlite-database';
import { write } from './work-thread-rows';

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

describe('a write unit', () => {
  const disposers: (() => void)[] = [];
  afterEach(() => {
    for (const dispose of disposers.splice(0)) {
      dispose();
    }
  });

  // Every writer the store asks for opens a real connection to the store, counted on open and on close.
  const countingWriter = async () => {
    const dbPath = await createStore();
    const seed = new Database(dbPath, { create: false, readwrite: true });
    seed.exec('CREATE TABLE unit_probe (step TEXT NOT NULL)');
    seed.close(true);
    const counts = { closes: 0, opens: 0 };
    disposers.push(
      setUsageStoreConnectionsForTesting(dbPath, {
        withUsageStoreWriter: (openedPath, use) =>
          Effect.acquireUseRelease(
            Effect.sync(() => {
              counts.opens += 1;
              return createTrackedSqliteDatabase(
                new Database(openedPath, { create: false, readwrite: true }) as unknown as RawSqliteDatabase,
              );
            }),
            use,
            (db) =>
              Effect.sync(() => {
                counts.closes += 1;
                db.close(true);
              }),
          ),
      }),
    );
    const steps = (): string[] => {
      const db = new Database(dbPath, { readonly: true });
      try {
        return (db.query('SELECT step FROM unit_probe ORDER BY rowid').all() as Array<{ step: string }>).map(
          ({ step }) => step,
        );
      } finally {
        db.close(true);
      }
    };
    return { counts, dbPath, steps };
  };

  const insertStep = (step: string) => (db: { query: (sql: string) => { run: (...params: unknown[]) => unknown } }) =>
    db.query('INSERT INTO unit_probe (step) VALUES (?)').run(step);

  test('two writes through one unit open the store once, each in its own transaction', async () => {
    const { counts, dbPath, steps } = await countingWriter();
    await Effect.runPromise(
      withUsageStoreUnit(dbPath, (unit) =>
        Effect.gen(function* () {
          yield* write(unit, 'firstStep', insertStep('first'));
          yield* write(unit, 'secondStep', insertStep('second'));
        }),
      ),
    );
    expect(counts).toEqual({ closes: 1, opens: 1 });
    expect(steps()).toEqual(['first', 'second']);
  });

  test('a failed second write keeps the first committed and fails with the store error', async () => {
    const { counts, dbPath, steps } = await countingWriter();
    const exit = await Effect.runPromiseExit(
      withUsageStoreUnit(dbPath, (unit) =>
        Effect.gen(function* () {
          yield* write(unit, 'firstStep', insertStep('first'));
          yield* write(unit, 'secondStep', (db) => {
            insertStep('second')(db);
            throw new Error('second step fails after its insert');
          });
        }),
      ),
    );
    expect(Exit.isFailure(exit)).toBe(true);
    const failure = Exit.isFailure(exit) ? Cause.squash(exit.cause) : null;
    expect(failure).toBeInstanceOf(UsageStoreError);
    expect(failure).toMatchObject({ operation: 'secondStep', reason: 'storage-failure' });
    expect(steps()).toEqual(['first']);
    expect(counts).toEqual({ closes: 1, opens: 1 });
  });

  test('a unit passes its own failure through and closes its connection', async () => {
    const { counts, dbPath } = await countingWriter();
    const exit = await Effect.runPromiseExit(withUsageStoreUnit(dbPath, () => Effect.fail('caller failure' as const)));
    expect(exit).toEqual(Exit.fail('caller failure'));
    expect(counts).toEqual({ closes: 1, opens: 1 });
  });

  test('an interrupted unit ends interrupted and closes its connection', async () => {
    const { counts, dbPath, steps } = await countingWriter();
    const exit = await Effect.runPromiseExit(
      withUsageStoreUnit(dbPath, (unit) =>
        Effect.gen(function* () {
          yield* write(unit, 'firstStep', insertStep('first'));
          return yield* Effect.interrupt;
        }),
      ),
    );
    expect(Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)).toBe(true);
    expect(counts).toEqual({ closes: 1, opens: 1 });
    expect(steps()).toEqual(['first']);
  });

  test('a unit interrupted from outside closes its connection', async () => {
    const { counts, dbPath } = await countingWriter();
    const exit = await Effect.runPromiseExit(
      withUsageStoreUnit(dbPath, () => Effect.never).pipe(Effect.timeout('10 millis')),
    );
    expect(Exit.isFailure(exit)).toBe(true);
    expect(counts).toEqual({ closes: 1, opens: 1 });
  });

  test('a unit used after it closed fails without opening the store', async () => {
    const { counts, dbPath } = await countingWriter();
    const escaped = await Effect.runPromise(withUsageStoreUnit(dbPath, (unit) => Effect.succeed(unit)));
    const result = await Effect.runPromise(Effect.result(write(escaped, 'lateStep', insertStep('late'))));
    expect(result._tag === 'Failure' ? result.failure : result).toMatchObject({
      operation: 'lateStep',
      reason: 'invalid-input',
    });
    expect(counts).toEqual({ closes: 1, opens: 1 });
  });

  test('a write after one that left its transaction open fails instead of joining it', async () => {
    const { counts, dbPath, steps } = await countingWriter();
    const exit = await Effect.runPromiseExit(
      withUsageStoreUnit(dbPath, (unit) =>
        Effect.gen(function* () {
          yield* withUsageStoreWriteTarget(unit, 'firstStep', (db) => Effect.sync(() => db.exec('BEGIN IMMEDIATE')));
          yield* write(unit, 'secondStep', insertStep('second'));
        }),
      ),
    );
    const failure = Exit.isFailure(exit) ? Cause.squash(exit.cause) : null;
    expect(failure).toMatchObject({ operation: 'secondStep', reason: 'storage-failure' });
    expect(steps()).toEqual([]);
    expect(counts).toEqual({ closes: 1, opens: 1 });
  });

  test('a path target still opens one connection per write', async () => {
    const { counts, dbPath, steps } = await countingWriter();
    await Effect.runPromise(write(dbPath, 'firstStep', insertStep('first')));
    await Effect.runPromise(write(usageStoreWriteTargetOf({ dbPath }), 'secondStep', insertStep('second')));
    expect(counts).toEqual({ closes: 2, opens: 2 });
    expect(steps()).toEqual(['first', 'second']);
  });
});

describe('a read snapshot', () => {
  const disposers: (() => void)[] = [];
  afterEach(() => {
    for (const dispose of disposers.splice(0)) {
      dispose();
    }
  });

  const metadataCount = (dbPath: string) =>
    withUsageStoreReader(dbPath, (db) =>
      Effect.sync(() => (db.query('SELECT count(*) AS n FROM usage_store_metadata').get() as { n: number }).n),
    );
  const insertMetadata = (dbPath: string, key: string) =>
    withUsageStoreWriter(dbPath, (db) =>
      Effect.sync(() => {
        db.exec(`INSERT INTO usage_store_metadata (key, value) VALUES ('${key}', 1)`);
      }),
    );

  // A reader per call, as the real open does: a read-only `query_only` connection, closed after use. It
  // records every connection it opened and whether a transaction was still open when it closed it.
  const countingReaders = (dbPath: string) => {
    const opened: { closedInTransaction: boolean | null }[] = [];
    disposers.push(
      setUsageStoreConnectionsForTesting(dbPath, {
        withUsageStoreReader: (storePath, use) =>
          Effect.acquireUseRelease(
            Effect.sync(() => {
              const raw = new Database(storePath, { readonly: true });
              raw.exec('PRAGMA query_only = ON');
              const record = { closedInTransaction: null as boolean | null };
              opened.push(record);
              return { db: createTrackedSqliteDatabase(raw as unknown as RawSqliteDatabase), record };
            }),
            ({ db }) => use(db),
            ({ db, record }) =>
              Effect.sync(() => {
                record.closedInTransaction = db.inTransaction;
                db.close(true);
              }),
          ),
      }),
    );
    return opened;
  };

  // One connection held for the whole test, so its transaction state stays observable after a read.
  const heldReader = (dbPath: string) => {
    const raw = new Database(dbPath, { readonly: true });
    raw.exec('PRAGMA query_only = ON');
    const db = createTrackedSqliteDatabase(raw as unknown as RawSqliteDatabase);
    disposers.push(() => db.close(true));
    disposers.push(setUsageStoreConnectionsForTesting(dbPath, { withUsageStoreReader: (_path, use) => use(db) }));
    return db;
  };

  test('repeated reads inside it see one snapshot while a writer commits; a read after it sees the write', async () => {
    const dbPath = await createStore();
    const [first, second, after] = await Effect.runPromise(
      Effect.gen(function* () {
        const counts = yield* withUsageStoreReadSnapshot(
          dbPath,
          Effect.gen(function* () {
            const before = yield* metadataCount(dbPath);
            yield* insertMetadata(dbPath, 'test.snapshot');
            return [before, yield* metadataCount(dbPath)] as const;
          }),
        );
        return [...counts, yield* metadataCount(dbPath)] as const;
      }),
    );
    expect(second).toBe(first);
    expect(after).toBe(first + 1);
  });

  test('nested readers and a nested snapshot of the same store reuse its one connection', async () => {
    const dbPath = await createStore();
    const opened = countingReaders(dbPath);
    const counts = await Effect.runPromise(
      withUsageStoreReadSnapshot(
        dbPath,
        Effect.all([
          metadataCount(dbPath),
          metadataCount(dbPath),
          withUsageStoreReadSnapshot(dbPath, metadataCount(dbPath)),
        ]),
      ),
    );
    expect(new Set(counts).size).toBe(1);
    expect(opened).toEqual([{ closedInTransaction: false }]);
    // Outside the snapshot every read opens its own connection again.
    await Effect.runPromise(Effect.all([metadataCount(dbPath), metadataCount(dbPath)]));
    expect(opened).toHaveLength(3);
  });

  test('a snapshot of another store does not lend its connection', async () => {
    const dbPath = await createStore();
    const otherPath = await createStore();
    const opened = countingReaders(otherPath);
    await Effect.runPromise(
      withUsageStoreReadSnapshot(dbPath, Effect.all([metadataCount(otherPath), metadataCount(otherPath)])),
    );
    expect(opened).toHaveLength(2);
  });

  test('a failure inside it rolls back and closes its connection; the next reader opens normally', async () => {
    const dbPath = await createStore();
    const opened = countingReaders(dbPath);
    const failure = await Effect.runPromise(
      Effect.result(
        withUsageStoreReadSnapshot(
          dbPath,
          metadataCount(dbPath).pipe(
            Effect.andThen(
              Effect.fail(new UsageStoreError({ message: 'fixture', operation: 'fixture', reason: 'storage-failure' })),
            ),
          ),
        ),
      ),
    );
    expect(failure._tag === 'Failure' ? failure.failure.message : failure).toBe('fixture');
    expect(opened).toEqual([{ closedInTransaction: false }]);
    expect(await Effect.runPromise(metadataCount(dbPath))).toBeGreaterThan(0);
    expect(opened).toHaveLength(2);
  });

  test('a failure or an interruption inside it ends its transaction on a connection that stays open', async () => {
    const dbPath = await createStore();
    const db = heldReader(dbPath);
    const failed = await Effect.runPromise(
      Effect.exit(
        withUsageStoreReadSnapshot(
          dbPath,
          metadataCount(dbPath).pipe(
            Effect.andThen(
              Effect.fail(new UsageStoreError({ message: 'fixture', operation: 'fixture', reason: 'storage-failure' })),
            ),
          ),
        ),
      ),
    );
    expect(failed._tag).toBe('Failure');
    expect(db.inTransaction).toBe(false);
    const interrupted = await Effect.runPromise(
      Effect.exit(withUsageStoreReadSnapshot(dbPath, metadataCount(dbPath).pipe(Effect.andThen(Effect.interrupt)))),
    );
    expect(interrupted._tag).toBe('Failure');
    expect(db.inTransaction).toBe(false);
    expect(await Effect.runPromise(withUsageStoreReadSnapshot(dbPath, metadataCount(dbPath)))).toBeGreaterThan(0);
    expect(db.inTransaction).toBe(false);
  });

  test('withinReadTransaction reads standalone and nested, and its failure leaves the snapshot usable', async () => {
    const dbPath = await createStore();
    const db = heldReader(dbPath);
    const countIn = (database: SqliteDatabase) =>
      (database.query('SELECT count(*) AS n FROM usage_store_metadata').get() as { n: number }).n;

    const standalone = await Effect.runPromise(
      withUsageStoreReader(dbPath, (reader) =>
        Effect.sync(() => withinReadTransaction(reader, () => [reader.inTransaction, countIn(reader)] as const)),
      ),
    );
    expect(standalone[0]).toBe(true);
    expect(db.inTransaction).toBe(false);

    const nested = await Effect.runPromise(
      withUsageStoreReadSnapshot(
        dbPath,
        Effect.gen(function* () {
          const before = yield* metadataCount(dbPath);
          const refused = yield* withUsageStoreReader(dbPath, (reader) =>
            Effect.sync(() => {
              try {
                return withinReadTransaction(reader, (): string => {
                  throw new Error('fixture read failure');
                });
              } catch (cause) {
                return cause instanceof Error ? cause.message : String(cause);
              }
            }),
          );
          yield* insertMetadata(dbPath, 'test.nested');
          const inside = yield* withUsageStoreReader(dbPath, (reader) =>
            Effect.sync(() => withinReadTransaction(reader, () => [reader.inTransaction, countIn(reader)] as const)),
          );
          return { before, inside, refused, stillInSnapshot: db.inTransaction };
        }),
      ),
    );
    expect(nested.refused).toBe('fixture read failure');
    // The nested savepoint read the snapshot's data, not the row committed after it began.
    expect(nested.inside).toEqual([true, nested.before]);
    expect(nested.stillInSnapshot).toBe(true);
    expect(db.inTransaction).toBe(false);
    expect(await Effect.runPromise(metadataCount(dbPath))).toBe(nested.before + 1);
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

// The writer fixture skips the open's migration, so the version check after it is reached directly.
describe('store initialization version check', () => {
  const initializeWithUserVersion = async (userVersion: number) => {
    const dbPath = `/fixture/initialize-user-version-${userVersion}.sqlite`;
    const db = new Database(':memory:');
    db.exec(`PRAGMA user_version = ${userVersion}`);
    const dispose = setUsageStoreConnectionsForTesting(dbPath, {
      withUsageStoreWriter: (_path, use) => use(db as unknown as Parameters<typeof use>[0]),
    });
    try {
      return await Effect.runPromiseExit(initializeUsageStore({ dbPath }));
    } finally {
      dispose();
      db.close();
    }
  };

  test('a store left at another schema version fails as a typed migration failure, not a defect', async () => {
    const exit = await initializeWithUserVersion(0);
    if (!Exit.isFailure(exit)) {
      throw new Error('Expected the initialization to fail.');
    }
    expect(exit.cause.reasons.some(Cause.isDieReason)).toBe(false);
    const error = exit.cause.reasons.find(Cause.isFailReason)?.error;
    expect(error).toBeInstanceOf(UsageStoreError);
    expect(error).toMatchObject({ operation: 'initializeUsageStore', reason: 'migration-failure' });
  });

  test('a store at the expected schema version resolves to that version', async () => {
    const exit = await initializeWithUserVersion(USAGE_STORE_SCHEMA_VERSION);
    expect(exit).toEqual(Exit.succeed(USAGE_STORE_SCHEMA_VERSION));
  });

  test('lock contention while reading the schema version keeps the storage-failure reason', async () => {
    const dbPath = '/fixture/initialize-user-version-busy.sqlite';
    const busyDatabase = {
      query: () => {
        throw Object.assign(new Error('database is locked'), { code: 'SQLITE_BUSY' });
      },
    };
    const dispose = setUsageStoreConnectionsForTesting(dbPath, {
      withUsageStoreWriter: (_path, use) => use(busyDatabase as unknown as Parameters<typeof use>[0]),
    });
    try {
      const exit = await Effect.runPromiseExit(initializeUsageStore({ dbPath }));
      if (!Exit.isFailure(exit)) {
        throw new Error('Expected the initialization to fail.');
      }
      expect(exit.cause.reasons.some(Cause.isDieReason)).toBe(false);
      const error = exit.cause.reasons.find(Cause.isFailReason)?.error;
      expect(error).toBeInstanceOf(UsageStoreError);
      expect(error).toMatchObject({ operation: 'initializeUsageStore', reason: 'storage-failure' });
    } finally {
      dispose();
    }
  });
});
