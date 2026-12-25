/**
 * Writes `cursor-homes.json` from the TypeScript application: what it collects from synthetic databases of Cursor.
 * `bun crates/ai-usage-sources/tests/golden/make-cursor-homes.js [seed] [homes] [file]`, where the last three are for
 * other homes than the ones that are kept.
 */
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chance, pick, seedWith, several } from './claude-records';
import { fixedHomes } from './cursor-fixed-homes';
import { databaseOf, entriesOf, foldersOf, idsOf, STATE } from './cursor-records';
import { apply, closeAll } from './database-changes';

const [seed = '163', count = '12', file = path.join(import.meta.dir, 'cursor-homes.json')] = process.argv.slice(2);
const root = path.resolve(import.meta.dir, '../../../..');
const collectors = path.join(root, 'packages/local-collectors');
const reference = async (name) => await import(path.join(root, 'packages', name));
const { Effect } = await import(Bun.resolveSync('effect', collectors));
const { createLocalHistoryStorage, LocalHistoryStorage } = await reference('local-machine/src/local-history.ts');
const { collectCursorResult } = await reference('local-collectors/src/collectors/cursor.ts');
const { stripProjectPath } = await reference('local-collectors/src/rtk-enrichment.ts');
const { toSerializedMergeRow } = await reference('report-core/src/merge-bundle.ts');
const { prepareMergeRow } = await reference('usage-store/src/local-rows.ts');

if (!(Number.isSafeInteger(Number(count)) && Number(count) > 0)) {
  throw new Error(`${count} is no number of homes`);
}
seedWith(seed);
// A conversation without a date has the price of now.
Date.now = () => 4_102_444_800_000;

const homeOf = () => {
  const ids = idsOf();
  const passes = [[...foldersOf(ids), databaseOf(ids)]];
  // Nothing comes after what another file took the place of.
  const later = several(2, () =>
    pick([
      [
        {
          path: STATE,
          sql: `${entriesOf(ids).join('\n')}\nPRAGMA user_version = 1;`,
          ...(chance(0.5) ? { isOpen: true } : {}),
        },
      ],
      [{ path: STATE, sql: `DELETE FROM cursorDiskKV WHERE rowid % 3 = ${pick([0, 1, 2])};` }],
    ]),
  );
  passes.push(...later);
  if (chance(0.2)) {
    passes.push([{ path: STATE, ...pick([{ isGone: true }, { text: pick(['', 'no database']) }]) }]);
  }
  return { passes };
};

const MACHINE = { id: 'machine-1', label: 'Machine one' };
const collect = async (home, changes) => {
  // Its cache is kept only for a database that is locked, of which it is all there is.
  if (!changes.every(({ isLocked }) => isLocked)) {
    rmSync(path.join(home, '.config/ai-usage'), { recursive: true, force: true });
  }
  const storage = createLocalHistoryStorage(home);
  const collected = await Effect.runPromise(
    collectCursorResult().pipe(Effect.provideService(LocalHistoryStorage, storage)),
  );
  const { retiredSourceSessionIds, rows, warnings } = collected;
  if (retiredSourceSessionIds.length > 0) {
    throw new Error('A Session of Cursor was retired');
  }
  return {
    // As the engine imports them.
    rows: rows
      .map(stripProjectPath)
      .map((row) => JSON.stringify(prepareMergeRow(toSerializedMergeRow(row, MACHINE)).row)),
    warnings: warnings.map(({ operation, rejectedRecords }) => [operation, rejectedRecords ?? null]),
  };
};

const temporary = mkdtempSync(path.join(tmpdir(), 'cursor-golden-'));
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
      for (const [operation] of found.warnings) {
        seen.set(operation, (seen.get(operation) ?? 0) + 1);
      }
      collected.push({ changes, ...found });
    }
    closeAll();
    rmSync(home, { recursive: true });
    homes.push({ name, passes: collected });
  }
} finally {
  rmSync(temporary, { recursive: true });
}
await Bun.write(file, `[\n${homes.map((home) => JSON.stringify(home)).join(',\n')}\n]\n`);
const told = [...seen].map(([operation, times]) => `${operation} ${times}`).join(', ');
process.stdout.write(`seed ${seed}: ${homes.length} homes, ${sessions} rows, ${told}\n`);
