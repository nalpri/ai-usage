/** Run through the ignored Rust comparison. Both readers open the same synthetic homes. */
import { Database } from 'bun:sqlite';
import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { apply as applyDatabase, closeAll } from './database-changes';
import { apply, homeOf as claudeHome } from './make-claude-homes';
import { homeOf as codexHome, writeHome } from './make-codex-sessions';
import { databaseOf, idsOf, LIVE } from './opencode-records';

const { readLocalSessionAnalysis } = await import(
  path.resolve(import.meta.dir, '../../../..', 'packages/local-machine/src/session-detail')
);
const [, count, root] = process.argv.slice(2);
const golden = async (name) => await Bun.file(path.join(import.meta.dir, name)).json();
const cases = [];
const home = () => {
  const directory = path.join(root, String(cases.length));
  mkdirSync(directory);
  return directory;
};
const check = async (homePath, harnessKey, ids, locked = []) => {
  const expected = [];
  for (const sourceSessionId of new Set(ids)) {
    if (!sourceSessionId) {
      continue;
    }
    try {
      const value = await readLocalSessionAnalysis({ homePath, harnessKey, sourceSessionId });
      if (value) {
        value.detail.observedAt = '1970-01-01T00:00:00.000Z';
      }
      expected.push([sourceSessionId, value]);
    } catch {
      expected.push([sourceSessionId, 'unreadable']);
    }
  }
  cases.push({ tool: harnessKey, expected, locked });
};

const ROLLOUT = /([a-f0-9-]{36})\.jsonl/u;
const rolloutId = ({ id, text, path: name }) => {
  if (id) {
    return id;
  }
  for (const line of text.split('\n')) {
    try {
      const event = JSON.parse(line);
      if (event.type === 'session_meta' && typeof event.payload.id === 'string') {
        return event.payload.id.trim();
      }
    } catch {
      // A damaged record does not identify a session.
    }
  }
  return name.match(ROLLOUT)?.[1];
};
for (const data of [
  ...(await golden('codex-sessions.json')).homes,
  ...Array.from({ length: Number(count) }, codexHome),
]) {
  const directory = home();
  writeHome(directory, data);
  await check(directory, 'codex', data.files.map(rolloutId));
}
for (const { passes } of [
  ...(await golden('claude-homes.json')),
  ...Array.from({ length: Number(count) }, claudeHome),
]) {
  const changes = [];
  for (const pass of passes) {
    changes.push(...pass.changes);
    const directory = home();
    // An id outside the reader's alphabet can never match, and some file systems cannot create it.
    for (const change of changes) {
      if (change.path.endsWith('.jsonl') && !/^[a-z0-9._-]+$/iu.test(path.basename(change.path))) {
        continue;
      }
      if (change.path.includes('projects') || change.path === '.claude') {
        apply(directory, change);
      }
    }
    await check(
      directory,
      'claude',
      changes
        .filter((c) => c.path.endsWith('.jsonl') && c.path.includes('projects'))
        .map((c) => path.basename(c.path, '.jsonl')),
    );
  }
}

// Collection needs fewer columns than detail. Exercise the original schema and the same rows with the chronology columns.
const addIds = (target, extend, ids) => {
  let db;
  let tables;
  try {
    db = new Database(target, { readwrite: true });
    tables = db
      .query("SELECT name FROM sqlite_master WHERE type='table'")
      .all()
      .map((row) => row.name);
  } catch {
    db?.close();
    return;
  }
  try {
    for (const table of ['session', 'session_v2']) {
      if (tables.includes(table)) {
        ids.push(
          ...db
            .query(`SELECT id FROM ${table}`)
            .all()
            .map((row) => row.id)
            .filter((id) => typeof id === 'string'),
        );
        if (extend) {
          db.exec(
            `ALTER TABLE ${table} ADD COLUMN time_created INTEGER DEFAULT 0; ALTER TABLE ${table} ADD COLUMN time_updated INTEGER DEFAULT 0;`,
          );
        }
      }
    }
    if (extend && tables.includes('session_message')) {
      db.exec('ALTER TABLE session_message ADD COLUMN seq INTEGER DEFAULT 0');
    }
  } finally {
    db.close();
  }
};
const openCode = async (changes, extend) => {
  const directory = home();
  const databases = new Set();
  const locked = new Set();
  for (const change of changes) {
    if (change.isLocked) {
      locked.add(change.path);
      continue;
    }
    locked.delete(change.path);
    applyDatabase(directory, { ...change, modified: undefined });
    if (!change.sql) {
      databases.delete(path.join(directory, change.path));
    }
    if (change.path.endsWith('.db') && change.sql?.includes('CREATE TABLE session')) {
      databases.add(path.join(directory, change.path));
    }
  }
  closeAll();
  const ids = [];
  for (const target of databases) {
    if (!existsSync(target)) {
      continue;
    }
    addIds(target, extend, ids);
  }
  try {
    for (const name of locked) {
      applyDatabase(directory, { path: name, isLocked: true });
    }
    await check(directory, 'opencode', ids.length ? ids : ['missing'], [...locked]);
  } finally {
    closeAll();
  }
};
for (const { passes } of await golden('opencode-homes.json')) {
  const changes = [];
  for (const pass of passes) {
    changes.push(...pass.changes);
    await openCode(changes, false);
    if (changes.some((c) => c.sql?.includes('CREATE TABLE session'))) {
      await openCode(changes, true);
    }
  }
}
for (let i = 0; i < Number(count); i += 1) {
  await openCode([{ path: LIVE, sql: databaseOf(idsOf()).statements.join('\n') }], true);
}
await Bun.write(path.join(root, 'analysis.json'), JSON.stringify(cases));
