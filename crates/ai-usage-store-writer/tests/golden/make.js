/**
 * Writes the golden files of this directory from the TypeScript store: `bun crates/ai-usage-store-writer/tests/golden/make.js`.
 * Synthetic data only, in a directory made for the run and removed after it.
 */
import { Database } from 'bun:sqlite';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const root = path.resolve(import.meta.dir, '../../../..');
const load = (file) => import(path.join(root, file));
const [{ initializeUsageStore }, { runPromise }] = await Promise.all([
  load('packages/usage-store/src/testing.ts'),
  load('node_modules/effect/dist/Effect.js'),
]);

const write = (name, value) => Bun.write(path.join(import.meta.dir, name), `${JSON.stringify(value, null, 2)}\n`);

/** What a new store holds: every object in the order it was created, and the rows made with it. */
const freshStore = async (directory) => {
  const dbPath = path.join(directory, 'fresh', 'usage-store.sqlite');
  await runPromise(initializeUsageStore({ dbPath }));
  const database = new Database(dbPath, { readonly: true });
  try {
    return {
      userVersion: database.query('PRAGMA user_version').get().user_version,
      schema: database.query('SELECT type, name, tbl_name AS "table", sql FROM sqlite_schema ORDER BY rowid').all(),
      metadata: database.query('SELECT key, value FROM usage_store_metadata ORDER BY rowid').all(),
    };
  } finally {
    database.close(true);
  }
};

const directory = await mkdtemp(path.join(tmpdir(), 'ai-usage-store-golden-'));
try {
  await write('fresh-store.json', await freshStore(directory));
} finally {
  await rm(directory, { force: true, recursive: true });
}
