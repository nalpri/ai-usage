import { Database } from 'bun:sqlite';
import { describe, expect, test } from 'bun:test';
import {
  booleanColumn,
  booleanFromColumn,
  createTrackedSqliteDatabase,
  inTransaction,
  missingTables,
  type RawSqliteDatabase,
  type SqliteDatabase,
  tableColumns,
  tableExists,
} from './sqlite-database';

describe('nullable boolean column codecs', () => {
  test('round-trip true, false and unknown through an INTEGER column', () => {
    const database = new Database(':memory:');
    try {
      database.exec('CREATE TABLE flags (id INTEGER PRIMARY KEY, value INTEGER)');
      const insert = database.query('INSERT INTO flags (id, value) VALUES (?, ?)');
      for (const [id, value] of [
        [1, true],
        [2, false],
        [3, null],
      ] as const) {
        insert.run(id, booleanColumn(value));
      }
      const stored = database.query('SELECT value FROM flags ORDER BY id').all() as Array<{ value: number | null }>;

      expect(stored.map(({ value }) => value)).toEqual([1, 0, null]);
      expect(stored.map(({ value }) => booleanFromColumn(value))).toEqual([true, false, null]);
    } finally {
      database.close();
    }
  });

  test('read only 1 as true', () => {
    expect(booleanFromColumn(2)).toBe(false);
    expect(booleanFromColumn(-1)).toBe(false);
  });
});

describe('table and column probes', () => {
  // The store reads through its tracked connection, never a bare handle: the probes take the same shape.
  const withDatabase = (run: (database: SqliteDatabase) => void): void => {
    const database = createTrackedSqliteDatabase(new Database(':memory:') as unknown as RawSqliteDatabase);
    try {
      run(database);
    } finally {
      database.close();
    }
  };

  test('tableExists answers true only for a table of that name', () => {
    withDatabase((database) => {
      database.exec('CREATE TABLE present (id INTEGER PRIMARY KEY)');
      database.exec('CREATE VIEW only_a_view AS SELECT id FROM present');

      expect(tableExists(database, 'present')).toBe(true);
      expect(tableExists(database, 'absent')).toBe(false);
      expect(tableExists(database, 'only_a_view')).toBe(false);
    });
  });

  test('missingTables returns the absent names in the order given', () => {
    withDatabase((database) => {
      database.exec('CREATE TABLE beta (id INTEGER PRIMARY KEY)');

      expect(missingTables(database, ['gamma', 'beta', 'alpha'])).toEqual(['gamma', 'alpha']);
      expect(missingTables(database, ['beta'])).toEqual([]);
      expect(missingTables(database, [])).toEqual([]);
    });
  });

  test('tableColumns returns the columns in declaration order', () => {
    withDatabase((database) => {
      database.exec('CREATE TABLE ordered (zeta TEXT, alpha INTEGER, mid REAL)');
      database.exec('ALTER TABLE ordered ADD COLUMN added TEXT');

      expect(tableColumns(database, 'ordered')).toEqual(['zeta', 'alpha', 'mid', 'added']);
    });
  });

  test('tableColumns returns an empty list for an absent table', () => {
    withDatabase((database) => {
      expect(tableColumns(database, 'absent')).toEqual([]);
    });
  });

  test('a table name that needs quoting is passed as a bound parameter', () => {
    withDatabase((database) => {
      database.exec(`CREATE TABLE "odd name); DROP TABLE kept; --" (first TEXT, "second col" INTEGER)`);
      database.exec('CREATE TABLE kept (id INTEGER PRIMARY KEY)');

      expect(tableExists(database, 'odd name); DROP TABLE kept; --')).toBe(true);
      expect(tableColumns(database, 'odd name); DROP TABLE kept; --')).toEqual(['first', 'second col']);
      expect(tableExists(database, 'kept')).toBe(true);
    });
  });
});

describe('inTransaction', () => {
  const withTable = (run: (database: SqliteDatabase) => void): void => {
    const database = createTrackedSqliteDatabase(new Database(':memory:') as unknown as RawSqliteDatabase);
    try {
      database.exec('CREATE TABLE rows (id TEXT PRIMARY KEY)');
      run(database);
    } finally {
      database.close();
    }
  };
  const ids = (database: SqliteDatabase): unknown[] => database.query('SELECT id FROM rows ORDER BY id').all();

  test('commits the work and returns its value', () => {
    withTable((database) => {
      const value = inTransaction(database, () => {
        database.query("INSERT INTO rows (id) VALUES ('kept')").run();
        return 'done';
      });

      expect(value).toBe('done');
      expect(database.inTransaction).toBe(false);
      expect(ids(database)).toEqual([{ id: 'kept' }]);
    });
  });

  test('a failure inside the work rolls back and leaves with its own cause', () => {
    withTable((database) => {
      const cause = new Error('the check refused the row');

      expect(() =>
        inTransaction(database, () => {
          database.query("INSERT INTO rows (id) VALUES ('dropped')").run();
          throw cause;
        }),
      ).toThrow(cause);
      expect(database.inTransaction).toBe(false);
      expect(ids(database)).toEqual([]);
    });
  });

  test('a failure after which SQLite already rolled the transaction back leaves with its own cause, and an earlier write of the work is gone', () => {
    withTable((database) => {
      database.exec(
        "CREATE TRIGGER refuse_second BEFORE INSERT ON rows WHEN NEW.id = 'second' BEGIN SELECT RAISE(ROLLBACK, 'the trigger refused the row'); END",
      );

      expect(() =>
        inTransaction(database, () => {
          database.query("INSERT INTO rows (id) VALUES ('first')").run();
          database.query("INSERT INTO rows (id) VALUES ('second')").run();
        }),
      ).toThrow('the trigger refused the row');
      expect(database.inTransaction).toBe(false);
      expect(ids(database)).toEqual([]);
    });
  });

  test('a ROLLBACK that fails while the transaction is still open leaves with the original error', () => {
    withTable((database) => {
      // Every call reaches the real connection except `ROLLBACK`, which fails and leaves the transaction open.
      const refusingRollback: SqliteDatabase = {
        clearStatements: () => database.clearStatements(),
        close: (throwOnError) => database.close(throwOnError),
        exec: (sql) => {
          if (sql === 'ROLLBACK') {
            throw new Error('the injected ROLLBACK failure');
          }
          return database.exec(sql);
        },
        get inTransaction() {
          return database.inTransaction;
        },
        query: (sql) => database.query(sql),
      };
      const cause = new Error('the work failed first');

      expect(() =>
        inTransaction(refusingRollback, () => {
          database.query("INSERT INTO rows (id) VALUES ('pending')").run();
          throw cause;
        }),
      ).toThrow(cause);
      expect(database.inTransaction).toBe(true);
    });
  });
});
