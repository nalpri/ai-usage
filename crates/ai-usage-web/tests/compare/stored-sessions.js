/**
 * Stores with the Sessions of a machine, as its collectors write them, and with what older versions, other machines and
 * accidents leave there. The functions of the application write them, and SQL what those refuse to write.
 */
import { Database } from 'bun:sqlite';
import path from 'node:path';

import { makeSessions, TITLES } from '../golden/sessions.js';

const root = path.resolve(import.meta.dir, '../../../..');
const load = (file) => import(path.join(root, file));
const [{ createUsageMergeBundle, usageContentHash }, stores, { enrichmentContentHash }, { runPromise }] =
  await Promise.all([
    load('packages/report-core/src/merge-bundle.ts'),
    load('packages/usage-store/src/testing.ts'),
    load('packages/usage-store/src/rtk-savings.ts'),
    load('node_modules/effect/dist/Effect.js'),
  ]);

const HERE = { id: 'machine-here', label: 'Machine here' };
const ELSEWHERE = { id: 'machine-elsewhere', label: 'Machine elsewhere' };
const NOW = new Date('2026-07-15T10:00:00.000Z');
const LONGEST_LABEL = 100;

const TEXTS = [
  ...TITLES,
  'cut \ud83d',
  '\ufdd0\ud800x',
  '\udc00',
  '\u2028 and \u2029',
  '__proto__',
  '1',
  '\\ud800',
  '\u007f\u0080',
  'a'.repeat(3000),
];
const SAVINGS = { rtkCommandCount: 3, rtkInputTokens: 900, rtkOutputTokens: 100, rtkSavedTokens: 800 };
/** What a store can hold as savings. Only the first two are any. */
const STORED_SAVINGS = [
  SAVINGS,
  { rtkCommandCount: 1, rtkInputTokens: 2, rtkOutputTokens: 0, rtkSavedTokens: 4 },
  { ...SAVINGS, rtkSavedTokens: 0 },
  { ...SAVINGS, more: 1 },
  { ...SAVINGS, rtkInputTokens: 2 ** 53 },
  [],
  null,
];

/** What can have become of a stored Session. Its digest is made again, so nothing but this is wrong with it. */
const CHANGES = [
  () => ({ status: 'superseded' }),
  () => ({ status: 'deleted' }),
  (_, { pick }) => ({ projectGroupId: pick(TEXTS), projectSourceId: 'given here', rawProject: pick(TEXTS) }),
  (_, { below }) => ({ ...SAVINGS, rtkSavedTokens: below(9) }),
  ({ source }, { pick }) => ({ source: { ...source, machineLabel: pick(TEXTS) } }),
  ({ source }) => ({ source: Object.fromEntries(Object.entries(source).reverse()) }),
  () => ({ unknown: 1 }),
  () => ({ tools: 1.5 }),
  () => ({ calls: -0 }),
  (_, { pick }) => ({ durationMs: pick([0.1, 1e21, 5e-7, null, 123_456_789.125]) }),
  (_, { pick }) => ({ costActual: pick([null, 1e-7, 0.300_000_000_000_000_04]) }),
  (_, { pick }) => ({ titleSource: pick(['ai', 'id', 'nobody']) }),
];
const COLUMNS = [
  'active_date = NULL',
  "active_date = ''",
  "active_date = '2026-07-01T00:00:00.000Z'",
  "source_authority = 'portable-opaque'",
  `origin_machine_id = '${HERE.id}'`,
  `origin_machine_id = '${ELSEWHERE.id}'`,
];

/** No import takes savings of nothing. */
const importable = ({ rtkCommandCount, rtkInputTokens, rtkOutputTokens, rtkSavedTokens, ...session }) => session;

const sessionsOf = (seed, { below, chance, pick }) =>
  makeSessions({ count: 1 + below(30), seed }).map((session, index) => ({
    ...importable(session),
    ...(chance(20) ? { ...SAVINGS, rtkSavedTokens: 1 + below(9) } : {}),
    name: chance(33) ? pick(TEXTS) : session.name,
    project: chance(16) ? pick(TEXTS) : session.project,
    source: {
      ...session.source,
      ...(chance(50) ? { sourcePath: pick([null, ...TEXTS]) } : {}),
      ...(chance(20) ? { artifactPath: pick([null, ...TEXTS]) } : {}),
      sourceSessionId: chance(8) ? `${pick(TEXTS)}${index}` : `session-${index}`,
    },
  }));

/** The members in another order, which an older version may have written. */
const shuffled = (row, { below }) =>
  Object.fromEntries(
    Object.entries(row)
      .map((entry) => [below(1000), entry])
      .sort(([left], [right]) => left - right)
      .map(([, entry]) => entry),
  );

const damage = (database, random) => {
  const { chance, pick } = random;
  const change = database.query('UPDATE usage_rows SET row_json = ?, status = ? WHERE row_key = ?');
  const save = database.query('INSERT OR REPLACE INTO usage_row_enrichments VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
  for (const [key, json] of database.query('SELECT row_key, row_json FROM usage_rows ORDER BY rowid').values()) {
    if (chance(33)) {
      const { contentHash: _, ...stored } = JSON.parse(json);
      const content = shuffled({ ...stored, ...pick(CHANGES)(stored, random) }, random);
      const written = JSON.stringify({ ...content, contentHash: usageContentHash(content) });
      const status = content.status ?? 'active';
      change.run(chance(4) ? written.replace('"turns":', '"turns": ') : written, status, key);
    }
    if (chance(12)) {
      const savings = pick(STORED_SAVINGS);
      const digest = chance(90) ? enrichmentContentHash(savings) : 'of something else';
      save.run(key, 'rtk.savings', chance(90) ? 1 : 2, digest, JSON.stringify(savings), 'then', 'then', 'then');
    }
    if (chance(5)) {
      database.query(`UPDATE usage_rows SET ${pick(COLUMNS)} WHERE row_key = ?`).run(key);
    }
  }
};

/** Makes the store `dbPath`. What is in it depends on `seed` and `random` alone. */
export const storeSessions = async (dbPath, seed, random) => {
  const { chance, pick } = random;
  const sessions = sessionsOf(seed, random);
  await runPromise(stores.importLocalRows({ dbPath, importedAt: NOW, machine: HERE, rows: sessions }));
  if (chance(50)) {
    const bundle = createUsageMergeBundle({ generatedAt: NOW, machine: ELSEWHERE, rows: sessions.slice(0, 3) });
    await runPromise(stores.importPeerMergeBundle({ bundle, dbPath, importedAt: NOW, localMachineId: HERE.id }));
  }
  const label = chance(33) ? pick(TEXTS).slice(0, LONGEST_LABEL) : HERE.label;
  await runPromise(stores.updateUsageMachineLabel({ dbPath, machine: { ...HERE, label }, updatedAt: NOW }));
  const database = new Database(dbPath);
  damage(database, random);
  database.close(true);
};
