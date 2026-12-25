/**
 * Writes `cursor-exports.json` from the TypeScript application: what it collects from synthetic exports of the usage of
 * Cursor, beside its databases. `bun crates/ai-usage-sources/tests/golden/make-cursor-exports.js [seed] [homes] [file]`,
 * where the last three are for other homes than the ones that are kept.
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { seedWith } from './claude-records';
import { fixedHomes, homeOf } from './cursor-exports';
import { apply, closeAll } from './database-changes';

const [seed = '163', count = '12', file = path.join(import.meta.dir, 'cursor-exports.json')] = process.argv.slice(2);
// A date without a zone is one of the machine.
process.env.TZ = 'Europe/Paris';
const root = path.resolve(import.meta.dir, '../../../..');
const collectors = path.join(root, 'packages/local-collectors');
const reference = async (name) => await import(path.join(root, 'packages', name));
const { Effect } = await import(Bun.resolveSync('effect', collectors));
const { createLocalHistoryStorage, LocalHistoryStorage } = await reference('local-machine/src/local-history.ts');
const { collectCursorResult } = await reference('local-collectors/src/collectors/cursor.ts');
const { stripProjectPath } = await reference('local-collectors/src/rtk-enrichment.ts');
const { toSerializedMergeRow } = await reference('report-core/src/merge-bundle.ts');
const { prepareMergeRow } = await reference('usage-store/src/local-rows.ts');

if (!(Number.isSafeInteger(Number(count)) && Number(count) >= 0)) {
  throw new Error(`${count} is no number of homes`);
}
seedWith(seed);
Date.now = () => 4_102_444_800_000;

const MACHINE = { id: 'machine-1', label: 'Machine one' };
const collect = async (home, { directory, files, rules, user }) => {
  rmSync(path.join(home, '.config/ai-usage'), { recursive: true, force: true });
  const placed = (name) => name.replaceAll('{home}', home);
  const wanted = {
    ...rules,
    ...(directory === undefined ? {} : { usageExportDir: placed(directory) }),
    ...(files === undefined ? {} : { usageExportPaths: files.map(placed) }),
    ...(user === undefined ? {} : { user }),
  };
  const storage = createLocalHistoryStorage(home);
  const collected = await Effect.runPromise(
    collectCursorResult(wanted).pipe(Effect.provideService(LocalHistoryStorage, storage)),
  );
  // As the engine imports it. Every home has another name.
  const prepared = (row) => {
    const { artifactPath, ...source } = row.source;
    const from = artifactPath?.replaceAll(home, '{home}');
    const named = { ...row, source: { ...source, ...(artifactPath === undefined ? {} : { artifactPath: from }) } };
    return prepareMergeRow(toSerializedMergeRow(stripProjectPath(named), MACHINE));
  };
  const { retiredSourceSessionIds, rows, sourceTurns, supersededSessionlessRows, warnings } = collected;
  if (retiredSourceSessionIds.length > 0) {
    throw new Error('A Session of Cursor was retired');
  }
  const turnOf = ({ atMs, costActual, costQuota, key, model, tokCr, tokCw, tokIn, tokOut }) =>
    JSON.stringify([
      [key, atMs, model, [tokIn, tokOut, tokCr, tokCw]],
      [costActual, costQuota],
    ]);
  const digestOf = (row) => prepared(row).row.contentHash;
  const turns = sourceTurns && {
    held: rows.map((row) => sourceTurns.holders.find((holder) => holder.row === row)?.turns.map(turnOf) ?? []),
    keyVersion: sourceTurns.keyVersion,
    leadMs: sourceTurns.sessionLeadMs,
  };
  return {
    rows: rows.map((row) => JSON.stringify(prepared(row).row)),
    told: {
      reproduced: (supersededSessionlessRows ?? []).map(({ row, supersededBy }) => [row, supersededBy].map(digestOf)),
      turns: turns ?? null,
    },
    warnings: warnings.map(({ operation, rejectedRecords }) => [operation, rejectedRecords ?? null]),
  };
};

const temporary = realpathSync(mkdtempSync(path.join(tmpdir(), 'cursor-exports-')));
const homes = [];
const seen = new Map();
const totals = { reproduced: 0, rows: 0, turns: 0 };
try {
  const fixed = fixedHomes();
  for (let index = 0; index < fixed.length + Number(count); index += 1) {
    const { name, passes } = fixed[index] ?? { name: `random ${index - fixed.length}`, ...homeOf() };
    const home = path.join(temporary, 'home');
    mkdirSync(home);
    const collected = [];
    for (const { asked, changes } of passes) {
      for (const change of changes) {
        apply(home, change);
      }
      const found = await collect(home, asked);
      totals.rows += found.rows.length;
      totals.turns += found.told.turns?.held.flat().length ?? 0;
      totals.reproduced += found.told.reproduced.length;
      for (const [operation] of found.warnings) {
        seen.set(operation, (seen.get(operation) ?? 0) + 1);
      }
      collected.push({ asked, changes, ...found });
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
process.stdout.write(`seed ${seed}: ${homes.length} homes, ${JSON.stringify(totals)}, ${told}\n`);
