import { Database } from 'bun:sqlite';
import { describe, expect, test } from 'bun:test';
import {
  booleanColumn,
  booleanFromColumn,
  createTrackedSqliteDatabase,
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
