/**
 * The registry of Claude Desktop on the TypeScript side: what is read of synthetic ones, and what the store holds of them
 * afterwards, look after look.
 *
 *   bun make-desktop-registries.js golden            writes `desktop-registries.jsonl`, a case for each rule
 *   bun make-desktop-registries.js compare 1 1000    says random ones: a seed, and how many
 */
import { Database } from 'bun:sqlite';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { seedWith } from '../../../ai-usage-sources/tests/golden/claude-records';
import { MINUTE, RULES, START } from './desktop-registry-cases';
import { randomSteps } from './random-desktop-registries';

const root = path.resolve(import.meta.dir, '../../../..');
const collectors = path.join(root, 'packages/local-collectors');
const reference = async (name) => await import(path.join(root, 'packages', name));
const { Effect } = await import(Bun.resolveSync('effect', collectors));
const { createLocalHistoryStorage, LocalHistoryStorage } = await reference('local-machine/src/local-history.ts');
const { collectClaudeDesktopSessions } = await reference('local-collectors/src/claude-desktop-sessions.ts');
const { importClaudeDesktopSessions, initializeUsageStore } = await reference('usage-store/src/writer.ts');

const DESK = 'desk';
const ORDERS = {
  claude_desktop_collection_state: 'machine_id',
  claude_desktop_sessions: 'id',
  claude_desktop_turn_declarations: 'machine_id, desktop_session_id, declaration_key',
};

const apply = (home, { copies, hex, isDirectory, isGone, link, mode, modifiedMs, paddedTo = 0, text, ...change }) => {
  const targets = copies
    ? Array.from({ length: copies }, (_, at) => change.path.replace('#', `${at}`.padStart(4, '0')))
    : [change.path];
  for (const target of targets.map((name) => path.join(home, name))) {
    mkdirSync(isDirectory ? target : path.dirname(target), { recursive: true });
    if (isGone && existsSync(target)) {
      unlinkSync(target);
    }
    if (link !== undefined) {
      symlinkSync(link, target);
    }
    if (hex !== undefined) {
      writeFileSync(target, Buffer.from(hex, 'hex'));
    }
    if (text !== undefined) {
      writeFileSync(target, text + ' '.repeat(Math.max(0, paddedTo - Buffer.byteLength(text))));
    }
    if (modifiedMs !== undefined) {
      // A number below zero is now, and a date has no parts of a millisecond.
      const modified = modifiedMs < 0 ? new Date(modifiedMs) : modifiedMs / 1000;
      utimesSync(target, modified, modified);
    }
    if (mode !== undefined) {
      chmodSync(target, mode);
    }
  }
};

const storedValue = (value) => (value instanceof Uint8Array ? [Buffer.from(value).toString('hex')] : value);
const heldBy = (database) =>
  Object.fromEntries(
    Object.entries(ORDERS).map(([table, order]) => [
      table,
      database
        .query(`SELECT * FROM ${table} ORDER BY ${order}`)
        .values()
        .map((row) => row.map(storedValue)),
    ]),
  );
const generationOf = (database) =>
  database.query("SELECT value FROM usage_store_metadata WHERE key = 'generation'").get().value;

/** One look, as `claude-desktop-session-source.ts` does it. */
const look = async (dbPath, home, collectedAt) => {
  const store = (observations, completeness) =>
    Effect.runPromise(
      importClaudeDesktopSessions({ collectedAt, completeness, dbPath, machineId: DESK, observations }),
    );
  await store([], { filesParsed: 0, filesSeen: 0, rejected: 0, truncated: true, unsupported: 0 });
  let collection;
  try {
    collection = await Effect.runPromise(
      collectClaudeDesktopSessions({ machineId: DESK, now: () => collectedAt }).pipe(
        Effect.provideService(LocalHistoryStorage, createLocalHistoryStorage(home)),
      ),
    );
  } catch {
    return null;
  }
  const { skipped } = await store(collection.observations, collection.completeness);
  return {
    refused: skipped,
    sessions: collection.observations.length,
    warnings: collection.warnings.map(({ operation, rejectedRecords = null }) => [operation, rejectedRecords]),
  };
};

const directory = mkdtempSync(path.join(tmpdir(), 'desktop-'));
const storePath = path.join(directory, 'store.sqlite');
await Effect.runPromise(initializeUsageStore({ dbPath: storePath }));

const run = async (name, steps) => {
  const home = mkdtempSync(path.join(directory, 'home-'));
  const database = new Database(storePath);
  database.run('PRAGMA ignore_check_constraints = ON');
  for (const table of Object.keys(ORDERS)) {
    database.run(`DELETE FROM ${table}`);
  }
  let before = heldBy(database);
  const looks = [];
  for (const [at, { changes, sql = [] }] of steps.entries()) {
    for (const change of changes) {
      apply(home, change);
    }
    for (const statement of sql) {
      database.run(statement);
    }
    const generation = generationOf(database);
    const now = new Date(START + at * 10 * MINUTE);
    const found = await look(storePath, home, now);
    const after = heldBy(database);
    looks.push({
      changes,
      found,
      hasOtherTitles: generationOf(database) !== generation,
      held: Object.fromEntries(
        Object.entries(after).filter(([table, rows]) => JSON.stringify(rows) !== JSON.stringify(before[table])),
      ),
      now: now.toISOString(),
      sql,
    });
    before = after;
  }
  database.close();
  // Some of it may be closed to everybody.
  for (const { mode, path: closed } of steps.flatMap(({ changes }) => changes)) {
    if (mode === 0) {
      chmodSync(path.join(home, closed), 0o700);
    }
  }
  rmSync(home, { recursive: true });
  return JSON.stringify({ name, looks });
};

const [what, seed, count] = process.argv.slice(2);
if (what === 'golden') {
  const lines = [];
  for (const [name, steps] of Object.entries(RULES)) {
    lines.push(await run(name, steps));
  }
  writeFileSync(path.join(import.meta.dir, 'desktop-registries.jsonl'), `${lines.join('\n')}\n`);
} else if (what === 'compare') {
  seedWith(seed);
  for (let registry = 0; registry < Number(count); registry += 1) {
    console.log(await run(`registry ${registry} of ${seed}`, randomSteps()));
  }
} else {
  throw new Error(`"${what}" is neither golden nor compare`);
}
rmSync(directory, { recursive: true });
