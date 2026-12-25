import { Database } from 'bun:sqlite';
import type { Fixture } from '../sandbox/fixture';

/** Bytes are a text that may be none. */
type Cell = number | string | Uint8Array | null;

const literal = (value: Cell): string => {
  if (value instanceof Uint8Array) {
    return `CAST(X'${Buffer.from(value).toString('hex')}' AS TEXT)`;
  }
  return typeof value === 'string' ? `'${value.replaceAll("'", "''")}'` : String(value);
};

export const insert = (table: string, row: Readonly<Record<string, Cell>>): string =>
  `INSERT INTO ${table} (${Object.keys(row).join(', ')}) VALUES (${Object.values(row).map(literal).join(', ')});`;

/** A database that nobody has open, and that never had a log. */
export const databaseOf = (statements: string): Uint8Array => {
  const database = new Database(':memory:');
  database.exec(statements);
  const bytes = database.serialize();
  database.close();
  return bytes;
};

export const databaseFile = (file: string, bytes: Uint8Array, modifiedAt: string): Fixture['files'] => ({
  [file]: { content: Buffer.from(bytes).toString('base64'), encoding: 'base64', modifiedAt },
});
