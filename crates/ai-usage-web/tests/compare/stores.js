/**
 * Publishes synthetic Sessions with the TypeScript application, and says what is in each store:
 * `bun stores.js <directory> <seed>` makes `<directory>/<name>/usage-store.sqlite` for each, and `index.json`.
 *
 * The time is the real one, so that the servers need no other clock: an expiry is an hour away or past.
 */
import { Database } from 'bun:sqlite';
import { chmod, mkdir } from 'node:fs/promises';
import path from 'node:path';

import { DAMAGES, damaged, makeSessions, publish, TITLES } from '../golden/sessions.js';
import { quotaReadings } from './quota.js';
import { randomOf } from './random.js';
import { observeSkills, plantSkills } from './skills.js';

const root = path.resolve(import.meta.dir, '../../../..');
const load = (file) => import(path.join(root, file));
const { runPromise } = await load('node_modules/effect/dist/Effect.js');
const { importProviderQuotaBatch } = await load('packages/usage-store/src/testing.ts');
const { updateUsageMachineLabel } = await load('packages/usage-store/src/writer.ts');
const directory = path.resolve(process.argv[2]);
const seed = Number(process.argv[3]);
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const NOW = Date.now();
const CURRENT = { expiresAt: NOW + HOUR, publishedAt: NOW - MINUTE, revision: 'revision-current' };
/** The Session that a damage hits. */
const DAMAGED_ORDINAL = 3;

const fileOf = (name) => path.join(directory, name, 'usage-store.sqlite');

/** What questions name: revisions, rows, campaigns, and the values that filters choose. Nothing for a store without. */
const contentsOf = (file) => {
  const database = new Database(file, { readonly: true });
  const all = (sql) => database.query(sql).all();
  const revisions = all(
    `SELECT revision, revision = (SELECT revision FROM served_report_current) AS isCurrent
     FROM served_report_revisions ORDER BY published_at DESC`,
  );
  const rows = `served_report_rows WHERE revision = '${CURRENT.revision}'`;
  const column = (sql) => database.query(sql).values().flat();
  const distinct = (name) => column(`SELECT DISTINCT ${name} FROM ${rows} AND ${name} IS NOT NULL ORDER BY 1 LIMIT 40`);
  const contents = {
    campaigns: [
      ...column(
        `SELECT campaign_key FROM ${rows} AND campaign_total_count > 1 AND campaign_root = 1
         ORDER BY campaign_total_count DESC, ordinal LIMIT 8`,
      ),
      ...column(
        `SELECT campaign_key FROM ${rows}
         GROUP BY campaign_key HAVING SUM(campaign_root) = 0 ORDER BY MIN(ordinal) LIMIT 3`,
      ),
      ...column(`SELECT campaign_key FROM ${rows} AND COALESCE(campaign_total_count, 1) <= 1 ORDER BY ordinal LIMIT 3`),
    ],
    harnesses: distinct('harness'),
    machines: distinct('machine_id'),
    models: distinct('model_key'),
    projects: [...distinct('project_key'), ...distinct('project_label')],
    providers: [...distinct('provider'), ...distinct('provider_display')],
    revisions,
    rows: column(
      `SELECT row_id FROM ${rows} AND (ordinal = ${DAMAGED_ORDINAL}
         OR ordinal % MAX(1, (SELECT COUNT(*) FROM ${rows}) / 14) = 1) ORDER BY ordinal LIMIT 15`,
    ),
    // The ones that were read twice come first: a lookup by their source finds several rows.
    sources: all(
      `SELECT harness, machine_id AS machineId, json_extract(row_json, '$.source.sourceSessionId') AS sourceSessionId,
         json_extract(row_json, '$.source.harnessKey') AS harnessKey, MIN(row_id) AS rowId
       FROM ${rows} GROUP BY 1, 2, 3 ORDER BY COUNT(*) DESC, MIN(ordinal) LIMIT 6`,
    ),
  };
  database.close(true);
  return contents;
};
const NOTHING = {
  campaigns: [],
  harnesses: [],
  machines: [],
  models: [],
  projects: [],
  providers: [],
  revisions: [],
  rows: [],
  sources: [],
};

const index = [];
/** `kind` decides what is asked: everything of a `whole` store, less of the ones that refuse, and see `report.js`. */
const add = (name, kind, contents = contentsOf(fileOf(name))) =>
  index.push({
    file: fileOf(name),
    generatedAt: new Date(CURRENT.publishedAt).toISOString(),
    kind,
    name,
    number: index.length,
    ...contents,
  });

const published = async (name, sessions, change = {}) =>
  await publish({ dbPath: fileOf(name), sessions, ...CURRENT, ...change });

const varied = makeSessions({ count: 400, seed: seed + 20_261_224 });
/** The history of the Skills in a store, and beside it a library with the settings that both servers get. */
const withSkills = async (name, number) => {
  const isSound = number === 0;
  observeSkills(fileOf(name), randomOf(seed, 91 + number), { isSound });
  await plantSkills(path.dirname(fileOf(name)), randomOf(seed, 191 + number), { isSound });
};

await published('varied', varied);
await withSkills('varied', 0);
// The stores that are made of this one have the history too.
for (const item of quotaReadings({ now: NOW, random: randomOf(seed, -1) })) {
  await runPromise(
    importProviderQuotaBatch({
      checkpointUpdates: [],
      dbPath: fileOf('varied'),
      importedAt: new Date(NOW),
      items: [item],
    }),
  );
}
add('varied', 'whole');

// Around the two Sundays when the clocks of New York change, half an hour apart.
const SUNDAYS = ['2025-11-02T03:00:00.000Z', '2026-03-08T04:00:00.000Z'].map((from) => Date.parse(from));
await published(
  'clocks',
  makeSessions({ count: 120, seed: seed + 11 }).map((session, number) => {
    const date = new Date(SUNDAYS[number % 2] + Math.floor(number / 2) * 30 * 60_000);
    return { ...session, date, endDate: new Date(date.getTime() + 60_000) };
  }),
);
await withSkills('clocks', 1);
add('clocks', 'whole');

await published('empty', []);
await withSkills('empty', 2);
add('empty', 'whole');

const few = makeSessions({ count: 60, seed: seed + 7 });
await published('expired', few.slice(0, 20), {
  expiresAt: NOW - HOUR,
  publishedAt: NOW - 3 * HOUR,
  revision: 'revision-expired',
});
await published('expired', few.slice(0, 40), { publishedAt: NOW - HOUR, revision: 'revision-retained' });
await published('expired', few);
await withSkills('expired', 3);
add('expired', 'whole');

// The questions name what was there before the damage.
const undamaged = contentsOf(fileOf('varied'));
for (const [number, statement] of Object.values(DAMAGES).entries()) {
  const name = `damaged-${number + 1}`;
  await damaged({ from: fileOf('varied'), row: DAMAGED_ORDINAL, statement, to: fileOf(name) });
  add(name, 'refused', undamaged);
}
for (const [name, version] of [
  ['newer', 6],
  ['older', 4],
]) {
  const statement = `PRAGMA user_version = ${version}`;
  await damaged({ from: fileOf('varied'), row: DAMAGED_ORDINAL, statement, to: fileOf(name) });
  add(name, 'refused', undamaged);
}
await mkdir(path.dirname(fileOf('unpublished')), { mode: 0o700, recursive: true });
await runPromise(
  updateUsageMachineLabel({
    dbPath: fileOf('unpublished'),
    machine: { id: 'machine-a', label: 'Machine A' },
    updatedAt: new Date(NOW),
  }),
);
await chmod(fileOf('unpublished'), 0o600);
add('unpublished', 'refused', NOTHING);
await mkdir(path.dirname(fileOf('missing')), { mode: 0o700, recursive: true });
add('missing', 'refused', NOTHING);

// The lists of harnesses, machines and providers go with the support, and are cut at a number and at a size.
const random = randomOf(seed, 0);
const roots = makeSessions({ count: 900, seed: seed + 20_261_224 }).filter(
  ({ origin, source }) => origin === undefined && source.parentSourceSessionId === undefined,
);
const distinct = (length, largest) =>
  roots.slice(0, length).map((session, number) => {
    const name = () => `${random.pick(TITLES).trim()} ${random.text(1 + random.below(largest))}.`.trim();
    return {
      ...session,
      harness: `Harness ${number} ${name()}`,
      name: name(),
      provider: `Provider ${number}`,
      source: {
        ...session.source,
        machineId: `machine-${number}`,
        machineLabel: random.chance(20) ? '' : name(),
      },
    };
  });
/** What no bootstrap may leave out can be too long for one. The TypeScript application publishes no such report. */
const TOO_LONG = 'The fixed focused bootstrap fields exceed the served bootstrap byte budget';
const publishedWithNames = async (name, length, largest) => {
  try {
    await published(name, distinct(length, largest));
  } catch (error) {
    if (!String(error).includes(TOO_LONG)) {
      throw error;
    }
    await publishedWithNames(name, length, Math.ceil(largest / 2));
  }
};
await published('few-names', few);
add('few-names', 'support');
for (const [name, length, largest] of [
  ['99-names', 99, 40],
  ['101-names', 101, 40],
  ['130-names', 130, 40],
  ['long-names', 130, 3000],
  ['longer-names', 130, 9000],
  ['nine-long-names', 9, 30_000],
]) {
  await publishedWithNames(name, length, largest);
  add(name, 'support');
}

await Bun.write(path.join(directory, 'index.json'), JSON.stringify(index));
