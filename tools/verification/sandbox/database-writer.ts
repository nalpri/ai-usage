/**
 * Writes to a database as OpenCode and RTK do, and stays with it open: `bun database-writer.ts` with what to do as JSON
 * on standard input. It returns once that is done, and leaves the process that did it behind, whose number it tells.
 *
 * SIGTERM closes the database, which copies the log into it and takes the log away. SIGKILL leaves the two as they are.
 */
import { Database } from 'bun:sqlite';
import { mkdirSync, utimesSync } from 'node:fs';
import path from 'node:path';

interface Work {
  /** Lets nobody else read the database until it is closed. */
  readonly alone?: true;
  /** What it has begun to write and does not end. It keeps the lock for that, and nobody else sees any of it. */
  readonly begun?: string;
  /** Copies the log into the database then, and leaves it. Whoever writes next begins the log again from its start. */
  readonly copied?: true;
  readonly file: string;
  /** The date that the database has once it is closed. */
  readonly modifiedAt: string;
  readonly statements: string;
}

const STAYS = 'stays';

const stay = async (): Promise<void> => {
  const { alone, begun, copied, file, modifiedAt, statements } = JSON.parse(await Bun.stdin.text()) as Work;
  mkdirSync(path.dirname(file), { mode: 0o700, recursive: true });
  // The database belongs to its owner alone, and SQLite gives what it makes beside it the same mode.
  process.umask(0o077);
  const database = new Database(file, { create: true, strict: true });
  database.exec(`${alone === undefined ? '' : 'PRAGMA locking_mode = EXCLUSIVE;'} PRAGMA journal_mode = WAL;`);
  database.exec(`BEGIN; ${statements}; COMMIT;`);
  if (copied !== undefined) {
    database.exec('PRAGMA wal_checkpoint(PASSIVE)');
  }
  if (begun !== undefined) {
    database.exec(`BEGIN IMMEDIATE; ${begun};`);
  }
  process.on('SIGTERM', () => {
    if (begun !== undefined) {
      database.exec('ROLLBACK');
    }
    database.close(true);
    utimesSync(file, new Date(modifiedAt), new Date(modifiedAt));
    process.exit(0);
  });
  // Until a signal comes.
  setInterval(() => undefined, 60_000);
  process.stdout.write('done\n');
};

const leaveBehind = async (): Promise<number> => {
  const child = Bun.spawn([process.execPath, import.meta.path, STAYS], {
    detached: true,
    stderr: 'pipe',
    stdin: new Blob([await Bun.stdin.text()]),
    stdout: 'pipe',
  });
  const { value } = await child.stdout.getReader().read();
  if (value !== undefined) {
    process.stdout.write(`${child.pid}\n`);
    return 0;
  }
  process.stderr.write(await new Response(child.stderr).text());
  return 1;
};

if (process.argv.includes(STAYS)) {
  await stay();
} else {
  process.exit(await leaveBehind());
}
