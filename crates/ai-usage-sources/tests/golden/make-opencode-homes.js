/**
 * Writes `opencode-homes.json` from the TypeScript application: what it collects from synthetic databases of OpenCode.
 * `bun crates/ai-usage-sources/tests/golden/make-opencode-homes.js [seed] [homes] [file]`, where the last three are for
 * other homes than the ones that are kept.
 */
import { Database } from 'bun:sqlite';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { below, chance, maybe, pick, seedWith, several } from './claude-records';
import { fixedHomes } from './opencode-fixed-homes';
import { changesOf, databaseOf, idsOf, LIVE, OF_MACOS, STABLE } from './opencode-records';

const [seed = '163', count = '12', file = path.join(import.meta.dir, 'opencode-homes.json')] = process.argv.slice(2);
const root = path.resolve(import.meta.dir, '../../../..');
const collectors = path.join(root, 'packages/local-collectors');
const reference = async (name) => await import(path.join(root, 'packages', name));
const { Effect } = await import(Bun.resolveSync('effect', collectors));
const { createLocalHistoryStorage, LocalHistoryStorage } = await reference('local-machine/src/local-history.ts');
const { collectOpenCodeResult } = await reference('local-collectors/src/collectors/opencode.ts');
const { stripProjectPath } = await reference('local-collectors/src/rtk-enrichment.ts');
const { toSerializedMergeRow } = await reference('report-core/src/merge-bundle.ts');
const { prepareMergeRow } = await reference('usage-store/src/local-rows.ts');

if (!(Number.isSafeInteger(Number(count)) && Number(count) > 0)) {
  throw new Error(`${count} is no number of homes`);
}
seedWith(seed);
// A call without a date has the price of now.
Date.now = () => 4_102_444_800_000;

const REMOTES = ['https://github.com/example/alpha', 'git@gitlab.com:Example/Beta.git', 'ssh://git@host/x/y', 'none'];
const checkoutsOf = () =>
  several(2, () => ({
    path: `work/${pick(['alpha', 'beta'])}/.git/config`,
    text: `[core]\n[remote "${pick(['origin', 'origin', 'upstream'])}"]\r\n\tURL = ${pick(REMOTES)}\n`,
  }));

const homeOf = () => {
  const ids = idsOf();
  const places = [LIVE, ...several(1, () => STABLE), ...(chance(0.1) ? [OF_MACOS] : [])];
  const databases = places.map((place) => ({ place, ...databaseOf(ids) }));
  const made = databases.map(({ place, statements }) => ({ path: place, sql: statements.join('\n') }));
  const later = Array.from({ length: below(3) }, () => {
    const database = pick(databases);
    return pick([
      [{ path: database.place, sql: changesOf(database, ids).join('\n'), ...maybe(0.5, () => ({ isOpen: true })) }],
      [{ path: database.place, isGone: true }],
      [{ path: database.place, text: pick(['', 'no database', 'x'.repeat(5000)]) }],
      checkoutsOf(),
    ]);
  });
  // What was made of a database that is gone, or that something else took the place of, is over.
  const passes = [[...checkoutsOf(), ...made]];
  const lost = new Set();
  for (const changes of later) {
    if (changes.some((change) => lost.has(change.path))) {
      continue;
    }
    passes.push(changes);
    for (const { path: place, sql } of changes) {
      if (
        place.endsWith('.db') &&
        !(sql?.startsWith('INSERT') || sql?.startsWith('UPDATE') || sql?.startsWith('DELETE'))
      ) {
        lost.add(place);
      }
    }
  }
  return { passes };
};

/** The databases that somebody holds open, so that what was written last is only in the log. */
const open = new Map();
const close = (target) => {
  open.get(target)?.close();
  open.delete(target);
};

const apply = (home, { path: name, sql, isOpen = false, isLocked = false, text, link, isGone = false }) => {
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
    writeFileSync(target, text);
  }
};

/** What a warning says of the types that are not known. */
const TYPES = /\(types: (.*)\)/;
const MACHINE = { id: 'machine-1', label: 'Machine one' };
const collect = async (home, changes) => {
  // Its cache keeps the repository of a folder until the database changes. It is all there is of one that is locked.
  if (!changes.every(({ isLocked }) => isLocked)) {
    rmSync(path.join(home, '.config'), { recursive: true, force: true });
  }
  const storage = createLocalHistoryStorage(home);
  const collected = await Effect.runPromise(
    collectOpenCodeResult.pipe(Effect.provideService(LocalHistoryStorage, storage)),
  );
  const { retiredSourceSessionIds, rows, warnings } = collected;
  // Before the digests of the row are made, for every home has another name.
  const plain = (row) => {
    const sourcePath = row.source.sourcePath?.replace(home, '{home}') ?? null;
    return { ...row, source: { ...row.source, sourcePath } };
  };
  return {
    retired: retiredSourceSessionIds,
    // As the engine imports them.
    rows: rows
      .map(stripProjectPath)
      .map((row) => JSON.stringify(prepareMergeRow(toSerializedMergeRow(plain(row), MACHINE)).row)),
    // The ones of Skills come with what is read of them.
    warnings: warnings
      .filter(({ operation }) => !operation.startsWith('skillObservation'))
      .map(({ operation, rejectedRecords, message }) => [
        operation,
        rejectedRecords ?? null,
        TYPES.exec(message)?.[1] ?? '',
      ]),
  };
};

const temporary = mkdtempSync(path.join(tmpdir(), 'opencode-golden-'));
const homes = [];
const seen = new Map();
let sessions = 0;
try {
  const fixed = fixedHomes();
  for (let index = 0; index < fixed.length + Number(count); index += 1) {
    const { name, passes } = fixed[index] ?? { name: `random ${index - fixed.length}`, ...homeOf() };
    const home = path.join(temporary, 'home');
    mkdirSync(home);
    const collected = [];
    for (const changes of passes) {
      for (const one of changes) {
        apply(home, one);
      }
      const found = await collect(home, changes);
      sessions += found.rows.length;
      for (const [operation] of [...found.warnings, ...found.retired.map(() => ['retired'])]) {
        seen.set(operation, (seen.get(operation) ?? 0) + 1);
      }
      collected.push({ changes, ...found });
    }
    [...open.keys()].forEach(close);
    rmSync(home, { recursive: true });
    homes.push({ name, passes: collected });
  }
} finally {
  rmSync(temporary, { recursive: true });
}
await Bun.write(file, `[\n${homes.map((home) => JSON.stringify(home)).join(',\n')}\n]\n`);
const told = [...seen].map(([operation, times]) => `${operation} ${times}`).join(', ');
process.stdout.write(`seed ${seed}: ${homes.length} homes, ${sessions} rows, ${told}\n`);
