/**
 * What the TypeScript store does with random looks at checkouts, for `../checkouts.rs`: the rows after each import.
 * `docs/development.md` has the commands.
 *
 * - `bun make-checkout-looks.js` writes `checkout-looks.json`.
 * - `bun make-checkout-looks.js <seed> <imports>` prints other ones.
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
const [{ importCheckoutStatusObservations }, { initializeUsageStore }, { runPromise }] = await Promise.all([
  load('packages/usage-store/src/writer.ts'),
  load('packages/usage-store/src/testing.ts'),
  load('node_modules/effect/dist/Effect.js'),
]);

const [seed = '1', imports = '20'] = process.argv.slice(2);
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
  minute = Math.max(0, minute + pick([0, 1, 1, 1, 1, 2, 5, 14, -2, -6, -12]));
  return new Date(Date.UTC(2026, 6, 15, 10, minute)).toISOString();
};
const WORDS = 'été 🖥️ ';
/** Longer than a store takes, or as long as it takes. */
const long = (length) =>
  WORDS.repeat(length)
    .slice(0, length - 1)
    .padEnd(pick([length, length + 1]), 'x');
/** Each count is mostly the one before, so that they change one at a time. */
const counts = new Map();
const nextCounts = (directory) => {
  const before = counts.get(directory) ?? [null, null, 0, 0, 0];
  const next = before.map((count, index) => (random() < 0.12 ? pick(index < 2 ? [null, 0, 1] : [0, 1, 2]) : count));
  counts.set(directory, next);
  return next;
};
/** Now and then a directory tells nothing for longer than its looks are kept. */
const silences = new Map();
const nextOutcome = (directory) => {
  const left = silences.get(directory) ?? 0;
  silences.set(directory, left > 0 ? left - 1 : pick([...Array.from({ length: 14 }, () => 0), 8]));
  const others = ['missing', 'timeout', 'denied', 'invalid'];
  return pick(left > 0 ? others : [...Array.from({ length: 7 }, () => 'observed'), ...others]);
};
const NOTHING = {
  ahead: null,
  behind: null,
  branch: null,
  dirty: null,
  headSha: null,
  lastCommitAt: null,
  modifiedCount: null,
  stagedCount: null,
  untrackedCount: null,
  upstream: null,
};
const look = (checkoutPath) => {
  const [ahead, behind, stagedCount, modifiedCount, untrackedCount] = nextCounts(checkoutPath);
  const outcome = nextOutcome(checkoutPath);
  const seen = {
    ahead,
    behind,
    branch: pick(['main', 'main', 'été', '', null]),
    dirty: stagedCount + modifiedCount + untrackedCount > 0,
    headSha: pick(['a'.repeat(40), 'b'.repeat(64), null]),
    lastCommitAt: pick(['2026-07-14T10:00:00.000Z', null]),
    modifiedCount,
    stagedCount,
    untrackedCount,
    upstream: pick(['origin/main', null]),
    ...(random() < 0.08 ? pick([{ branch: long(256) }, { upstream: long(256) }]) : {}),
  };
  return {
    ...(outcome === 'observed' ? seen : NOTHING),
    checkoutPath: random() < 0.04 ? pick(REFUSED) : checkoutPath,
    machineId: 'machine-one',
    observedAt: nextDate(),
    outcome,
  };
};
/**
 * The second look finds another count, and is forgotten with the first one. The later ones still know its date. Then the
 * clock is set back: to before all of them, to before that date with other counts, and to just after it. Beside it is a
 * directory that never tells anything again.
 */
const KNOWN = [
  ['10:00', 0],
  ['10:01', 1],
  ...['10:02', '10:03', '10:04', '10:05', '10:06'].map((time) => [time, 1]),
  ['09:50', 1],
  ['09:55', 2],
  ['10:01:30', 2],
].map(([time, stagedCount], index) => {
  const observedAt = new Date(`2026-07-15T${time}Z`).toISOString();
  const told = {
    ...NOTHING,
    checkoutPath: '/work/known',
    dirty: stagedCount > 0,
    machineId: 'machine-one',
    modifiedCount: 0,
    observedAt,
    outcome: 'observed',
    stagedCount,
    untrackedCount: 0,
  };
  const checkoutPath = '/work/silent';
  const silent = { ...NOTHING, checkoutPath, machineId: 'machine-one', observedAt, outcome: 'denied' };
  return [told, index === 0 ? { ...told, checkoutPath } : silent];
});
/** The file has no room for the long ones. */
const REFUSED = process.argv.length > 2 ? [' ', long(4096), long(4096)] : [' '];
const DIRECTORIES = ['/work/one', '/work/two', '/work/three'];

const home = await mkdtemp(path.join(tmpdir(), 'looks-'));
const steps = [];
try {
  const dbPath = path.join(home, 'store', 'usage-store.sqlite');
  await runPromise(initializeUsageStore({ dbPath }));
  const others = Array.from({ length: Number(imports) }, () => {
    const looks = DIRECTORIES.filter(() => random() < 0.6).map(look);
    // No engine looks at one directory twice in a run.
    return [...new Map(looks.map((one) => [one.checkoutPath, one])).values()];
  });
  for (const observations of [...KNOWN, ...others]) {
    await runPromise(importCheckoutStatusObservations({ dbPath, observations }));
    const database = new Database(dbPath, { readonly: true });
    const rows = database.query('SELECT * FROM checkout_status_observations ORDER BY id').values();
    database.close(true);
    steps.push({ observations, rows });
  }
} finally {
  await rm(home, { force: true, recursive: true });
}
const text = `[\n${steps.map((step) => JSON.stringify(step)).join(',\n')}\n]\n`;
await (process.argv.length > 2
  ? Bun.write(Bun.stdout, text)
  : Bun.write(path.join(import.meta.dir, 'checkout-looks.json'), text));
