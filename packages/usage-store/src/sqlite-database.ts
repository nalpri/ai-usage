export interface SqliteStatement {
  all: (...params: unknown[]) => unknown[];
  finalize: () => void;
  get: (...params: unknown[]) => unknown;
  iterate: (...params: unknown[]) => IterableIterator<unknown>;
  run: (...params: unknown[]) => unknown;
}

export interface SqliteDatabase {
  clearStatements: () => void;
  close: (throwOnError?: boolean) => void;
  exec: (sql: string) => unknown;
  readonly inTransaction: boolean;
  query: (sql: string) => SqliteStatement;
}

export interface RawSqliteDatabase {
  clearQueryCache: () => void;
  close: (throwOnError?: boolean) => void;
  exec: (sql: string) => unknown;
  readonly inTransaction: boolean;
  query: (sql: string) => SqliteStatement;
}

export const createTrackedSqliteDatabase = (database: RawSqliteDatabase): SqliteDatabase => {
  const statements = new Set<SqliteStatement>();
  const clearStatements = (): void => {
    let firstError: unknown;
    for (const statement of statements) {
      try {
        statement.finalize();
      } catch (cause) {
        firstError ??= cause;
      }
    }
    statements.clear();
    database.clearQueryCache();
    if (firstError !== undefined) {
      throw firstError;
    }
  };
  return {
    clearStatements,
    close: (throwOnError) => {
      clearStatements();
      database.close(throwOnError);
    },
    exec: (sql) => database.exec(sql),
    get inTransaction() {
      return database.inTransaction;
    },
    query: (sql) => {
      const statement = database.query(sql);
      statements.add(statement);
      return statement;
    },
  };
};

/**
 * One `BEGIN IMMEDIATE` write transaction: every check the work runs comes before `COMMIT`, so a failure that leaves
 * the work (or a failing `COMMIT`) rolls back the work's writes and leaves unchanged, with its own identity: the
 * original failure always wins over an error of the cleanup. The `ROLLBACK` runs only while the connection still
 * holds the transaction: SQLite rolls back by itself on some errors (a full disk, an I/O error, out of memory, an
 * interrupt, a trigger's `RAISE(ROLLBACK)`), and a `ROLLBACK` then would throw "no transaction is active" in place
 * of the real cause. A `ROLLBACK` that itself fails is dropped for the same reason. The transaction it leaves open
 * is contained at the connection seams: a per-call writer connection closes after its write, which discards it, and
 * a write unit refuses its next write on a connection still inside a transaction (`withUsageStoreWriteTarget`), so
 * no later write joins it. Write transactions never nest: a call inside another transaction fails on its `BEGIN`,
 * before the work runs. A work body must not catch a SQLite error and go on: after such a rollback its later
 * statements run in autocommit and stay written, and `COMMIT` then fails with "cannot commit - no transaction is
 * active". No caller does this today.
 */
export const inTransaction = <Value>(db: SqliteDatabase, work: () => Value): Value => {
  db.exec('BEGIN IMMEDIATE');
  try {
    const value = work();
    db.exec('COMMIT');
    return value;
  } catch (error) {
    if (db.inTransaction) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // The original failure remains authoritative.
      }
    }
    throw error;
  }
};

/** Encodes a nullable boolean for an INTEGER column: `1`, `0` or `NULL`. */
export const booleanColumn = (value: boolean | null): number | null => {
  if (value === null) {
    return null;
  }
  return value ? 1 : 0;
};

/** Decodes a nullable INTEGER column written by `booleanColumn`: only `1` reads as true. */
export const booleanFromColumn = (value: number | null): boolean | null => {
  if (value === null) {
    return null;
  }
  return value === 1;
};

/**
 * The narrowest database shape a schema probe needs (only the statement method it calls): the store's own
 * connections and the migration-local database interfaces all fit.
 */
interface SchemaProbeDatabase<Method extends 'all' | 'get'> {
  query: (sql: string) => Pick<SqliteStatement, Method>;
}

/**
 * Whether the store holds a table of that name (a view of the same name does not count). Each caller states its own
 * answer to absence next to the call (ADR 0075 rule 2: an additive table keeps `user_version`).
 */
export const tableExists = (db: SchemaProbeDatabase<'get'>, table: string): boolean =>
  db.query("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?").get(table) !== null;

/** The names among `tables` the store does not hold as tables, in the order given. */
export const missingTables = (db: SchemaProbeDatabase<'get'>, tables: readonly string[]): string[] =>
  tables.filter((table) => !tableExists(db, table));

/** The column names of `table` in declaration order; an empty list when the table is absent. */
export const tableColumns = (db: SchemaProbeDatabase<'all'>, table: string): readonly string[] =>
  (db.query('SELECT name FROM pragma_table_info(?) ORDER BY cid').all(table) as { name?: unknown }[]).flatMap(
    ({ name }) => (typeof name === 'string' ? [name] : []),
  );
