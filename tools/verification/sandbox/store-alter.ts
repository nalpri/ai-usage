/**
 * Changes a store by the hand of the harness: `bun store-alter.ts <database>`, with the statements on standard input.
 * Nothing of the application runs meanwhile. The store ends as the application leaves one, with nothing beside it.
 */
import { Database } from 'bun:sqlite';

const [store = ''] = process.argv.slice(2);
const database = new Database(store, { create: false, readwrite: true });
try {
  database.run(await Bun.stdin.text());
  database.run('PRAGMA wal_checkpoint(TRUNCATE)');
} finally {
  database.close();
}
