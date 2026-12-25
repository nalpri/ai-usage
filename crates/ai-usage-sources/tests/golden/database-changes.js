/** What happens to a home between two collections. `tests/databases/mod.rs` does the same with it. */
import { Database } from 'bun:sqlite';
import { mkdirSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import path from 'node:path';

/** The databases that somebody holds open, so that what was written last is only in the log. */
const open = new Map();
const close = (target) => {
  open.get(target)?.close();
  open.delete(target);
};

/** `{home}` in a text, in a link or in a statement is the home itself. */
export const apply = (
  home,
  { path: name, sql, isOpen = false, isLocked = false, text, hex, modified, link, isGone = false },
) => {
  const target = path.join(home, name);
  const placed = (value) => value.replaceAll('{home}', home);
  close(target);
  mkdirSync(path.dirname(target), { recursive: true });
  if (isLocked) {
    const database = new Database(target);
    database.exec('BEGIN EXCLUSIVE');
    open.set(target, database);
    return;
  }
  if (sql !== undefined) {
    const database = new Database(target, { create: true });
    database.exec('PRAGMA synchronous = OFF');
    database.exec(placed(sql));
    open.set(target, database);
    if (!isOpen) {
      close(target);
    }
    return;
  }
  for (const ending of ['', '-wal', '-shm']) {
    rmSync(`${target}${ending}`, { force: true });
  }
  if (link !== undefined) {
    symlinkSync(placed(link), target);
  } else if (!isGone) {
    writeFileSync(target, hex === undefined ? text : Buffer.from(hex, 'hex'));
    if (modified !== undefined) {
      utimesSync(target, modified / 1000, modified / 1000);
    }
  }
};

export const closeAll = () => [...open.keys()].forEach(close);
