import { Database } from 'bun:sqlite';
import { describe, expect, test } from 'bun:test';
import { booleanColumn, booleanFromColumn } from './sqlite-database';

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
