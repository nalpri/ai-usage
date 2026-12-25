/**
 * What the TypeScript store does with random observations of the installed clients, for `../executors.rs`: how many it
 * stores of each pass, and the rows after it. `docs/development.md` has the commands.
 *
 * - `bun make-executors.js` writes `executors.json`.
 * - `bun make-executors.js <seed> <passes>` prints other ones.
 *
 * Synthetic data only, in a directory made for the run and removed after it.
 */
import { Database } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const root = path.resolve(import.meta.dir, '../../../..');
const load = (file) => import(path.join(root, file));
const [{ importExecutorObservations }, { initializeUsageStore }, { runPromise }] = await Promise.all([
  load('packages/usage-store/src/writer.ts'),
  load('packages/usage-store/src/testing.ts'),
  load('node_modules/effect/dist/Effect.js'),
]);

const [seed = '1', passes = '28'] = process.argv.slice(2);
let state = seed;
const random = () => {
  state = createHash('sha256').update(state).digest('hex');
  return Number.parseInt(state.slice(0, 12), 16) / 2 ** 48;
};
const below = (limit) => Math.floor(random() * limit);
const pick = (values) => values[below(values.length)];

/** The clock goes on, stands still for a while, and is set back now and then. */
let minute = 0;
const nextDate = () => {
  minute = Math.max(0, minute + pick([0, 0, 1, 1, 1, 2, 5, -3]));
  return new Date(Date.UTC(2026, 6, 15, 10, minute)).toISOString();
};
const observation = () => ({
  accountFingerprint: pick(['0123456789abcdef', '0123456789abcdef', 'fedcba9876543210', null, null]),
  authEvidence: pick(['codex login status exit 0', 'été 🖥️', 'codex login status exit 1']),
  authMethod: pick(['chatgpt', 'claude.ai', null]),
  authState: pick(['logged-in', 'logged-out', 'unknown']),
  binaryPath: pick(['/programs/client', null]),
  harness: pick(['claude-code', 'codex']),
  machineId: pick(['machine-one', 'machine-one', 'machine-one', 'machine-two']),
  observedAt: nextDate(),
  outcome: pick(['observed', 'observed', 'unavailable', 'timeout', 'invalid']),
  version: pick(['1.2.3', '1.2.3', null]),
  ...(random() < 0.1 ? pick([{ authEvidence: ' ' }, { version: '1.2\t' }, { accountFingerprint: 'ABCDEF' }]) : {}),
});

/** The oldest one of a pass goes at once, and none of the same pass takes its number. */
const at = (minutes) => ({
  accountFingerprint: null,
  authEvidence: 'codex login status exit 0',
  authMethod: null,
  authState: 'logged-in',
  binaryPath: '/programs/client',
  harness: 'codex',
  machineId: 'machine-three',
  observedAt: new Date(Date.UTC(2026, 6, 14, 10, minutes)).toISOString(),
  outcome: 'observed',
  version: '1.2.3',
});
const FIXED = [Array.from({ length: 10 }, (_, index) => at(index + 1)), [at(0), at(20)]];

const TABLES = {
  executor_account_changes: 'machine_id, harness',
  executor_observations: 'id',
};
const home = await mkdtemp(path.join(tmpdir(), 'executors-'));
const steps = [];
try {
  const dbPath = path.join(home, 'store', 'usage-store.sqlite');
  await runPromise(initializeUsageStore({ dbPath }));
  for (let pass = 0; pass < FIXED.length + Number(passes); pass += 1) {
    const observations = FIXED[pass] ?? Array.from({ length: below(4) }, observation);
    const { inserted } = await runPromise(importExecutorObservations({ dbPath, observations }));
    const database = new Database(dbPath, { readonly: true });
    const rows = Object.entries(TABLES).map(([table, order]) => [
      table,
      database.query(`SELECT * FROM ${table} ORDER BY ${order}`).values(),
    ]);
    database.close(true);
    steps.push({ observations, inserted, tables: Object.fromEntries(rows) });
  }
} finally {
  await rm(home, { force: true, recursive: true });
}
const text = `[\n${steps.map((step) => JSON.stringify(step)).join(',\n')}\n]\n`;
await (process.argv.length > 2
  ? Bun.write(Bun.stdout, text)
  : Bun.write(path.join(import.meta.dir, 'executors.json'), text));
