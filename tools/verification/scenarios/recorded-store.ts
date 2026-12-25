import { Database } from 'bun:sqlite';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { zstdDecompressSync } from 'node:zlib';
import type { JsonValue } from '../digest';

/**
 * A store that the pinned reference made of one synthetic Codex Session and one synthetic reading of its quota, with
 * `collect-fresh-quota` and then `collect-fresh-report`. Every implementation meets the same bytes, whatever its own
 * stores are like.
 */
const RECORDED = 'recorded-store';

export const recordedFile = (name: string): string => fileURLToPath(new URL(`${name}.db.zst`, import.meta.url));

/** Where the header of a database tells how it is written, and how it is read. */
const JOURNAL_BYTES = [18, 19];
const [ROLLBACK, WRITE_AHEAD] = [1, 2];

const journalled = (store: Uint8Array, by: number): Buffer => {
  const bytes = Buffer.from(store);
  for (const position of JOURNAL_BYTES) {
    bytes.writeUInt8(by, position);
  }
  return bytes;
};

/** Opens a copy of a store in memory, which keeps no write-ahead log. */
const withCopy = <Value>(store: Uint8Array, use: (copy: Database) => Value): Value => {
  const copy = Database.deserialize(journalled(store, ROLLBACK));
  try {
    return use(copy);
  } finally {
    copy.close();
  }
};

const recorded = (name: string): Buffer => zstdDecompressSync(readFileSync(recordedFile(name)));

/** A copy of the recorded store that these statements changed, as an engine that serves it has it on its disk. */
export const storeAfter = (statements: string, name: string = RECORDED): Buffer =>
  withCopy(recorded(name), (copy) => {
    if (statements !== '') {
      copy.run(statements);
    }
    return journalled(copy.serialize(), WRITE_AHEAD);
  });

const objectsOf = (copy: Database): string[] =>
  copy
    .query<{ readonly name: string }, []>("SELECT name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY name")
    .all()
    .map(({ name }) => name);

/** The names of its tables and indexes, in order. */
export const RECORDED_OBJECTS: readonly string[] = withCopy(recorded(RECORDED), objectsOf);

/** Everything that a store holds, by its table. */
export const rowsOf = (store: Uint8Array): Readonly<Record<string, readonly JsonValue[]>> =>
  withCopy(store, (copy) =>
    Object.fromEntries(
      copy
        .query<{ readonly name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'table'")
        .all()
        .map(({ name }) => [name, copy.query<Record<string, JsonValue>, []>(`SELECT * FROM "${name}"`).all()]),
    ),
  );
