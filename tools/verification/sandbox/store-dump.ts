/**
 * The logical content of a SQLite store, read by the harness and not by the product:
 * `bun store-dump.ts <database>`. The store must be quiescent. A copy is opened, so that reading creates no
 * shared-memory file beside the original and holds no lock on it.
 */
import { Database } from 'bun:sqlite';
import { copyFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

interface SchemaObject {
  readonly name: string;
  readonly sql: string | null;
  readonly type: string;
}

const [source = ''] = process.argv.slice(2);

/** Integers beyond the range JavaScript holds exactly, and bytes, keep a spelling of their own. */
const exact = (value: unknown): unknown => {
  if (typeof value === 'bigint') {
    return Number.isSafeInteger(Number(value)) ? Number(value) : { integer: value.toString() };
  }
  return value instanceof Uint8Array ? { hex: Buffer.from(value).toString('hex') } : value;
};

const readTables = (database: Database) => {
  const objects = database
    .query<SchemaObject, []>(
      "SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name",
    )
    .all();
  const tables = objects.filter(({ type }) => type === 'table');
  return {
    objects: objects.map(({ name, sql, type }) => ({ name, sql, type })),
    tables: Object.fromEntries(
      tables.map(({ name }) => [
        name,
        database
          .query<Record<string, unknown>, []>(`SELECT * FROM "${name.replaceAll('"', '""')}"`)
          .all()
          .map((row) => Object.fromEntries(Object.entries(row).map(([column, value]) => [column, exact(value)]))),
      ]),
    ),
  };
};

const dump = () => {
  if (!existsSync(source)) {
    return { exists: false };
  }
  const directory = mkdtempSync(path.join(tmpdir(), 'store-dump-'));
  try {
    const copy = path.join(directory, 'store.sqlite');
    copyFileSync(source, copy);
    if (existsSync(`${source}-wal`)) {
      copyFileSync(`${source}-wal`, `${copy}-wal`);
    }
    const database = new Database(copy, { safeIntegers: true });
    try {
      const { integrity_check: integrity } = database.query('PRAGMA integrity_check').get() as Record<string, string>;
      const { user_version: userVersion } = database.query('PRAGMA user_version').get() as Record<string, bigint>;
      return { exists: true, integrity, userVersion: Number(userVersion), ...readTables(database) };
    } finally {
      database.close();
    }
  } finally {
    rmSync(directory, { force: true, recursive: true });
  }
};

process.stdout.write(`${JSON.stringify(dump())}\n`);
