/**
 * What the TypeScript store does with the launches of random passes, for `../launches.rs`: the answer to each pass, and
 * the rows after it. `docs/development.md` has the commands.
 *
 * - `bun make-launches.js` writes `launches.json`.
 * - `bun make-launches.js <seed> <passes>` prints other ones.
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
const [{ importSessionLaunchEvidence }, { initializeUsageStore }, { runPromise }] = await Promise.all([
  load('packages/usage-store/src/writer.ts'),
  load('packages/usage-store/src/testing.ts'),
  load('node_modules/effect/dist/Effect.js'),
]);

const [seed = '1', passes = '24'] = process.argv.slice(2);
let state = seed;
const random = () => {
  state = createHash('sha256').update(state).digest('hex');
  return Number.parseInt(state.slice(0, 12), 16) / 2 ** 48;
};
const below = (limit) => Math.floor(random() * limit);
const pick = (values) => values[below(values.length)];
const several = (limit, make) => Array.from({ length: below(limit + 1) }, make);

const PARENTS = ['parent', 'parent', 'parent', 'agent-one', 'été 🖥️', ' ', 'bell\u0007'];
const KEYS = ['toolu-1', 'toolu-1', 'toolu-2', 'toolu-3', 'toolu-3', 'tab\t'];
const CHILDREN = [null, null, 'agent-one', 'agent-two', 'agent-two', '\u0085'];
const DATES = ['2026-07-01T10:00:00.000Z', '2026-07-01T10:00:00.001Z', '-000001-01-01T00:00:00.000Z'];

/** Seldom sound when every value is taken at random, so most are taken from the good ones. */
const usually = (values, good) => (random() < 0.9 ? pick(values.slice(0, good)) : pick(values));
const session = () => ({
  parent_session_id: usually(PARENTS, 5),
  is_complete: random() < 0.7,
  launches: several(3, () => ({
    key: usually(KEYS, 5),
    kind: pick(['spawn', 'spawn', 'message']),
    at: pick(DATES),
    child_session_id: usually(CHILDREN, 5),
  })),
});
/** One launch, of which nothing else changes than the Session that it started: unknown, then known, another one, unknown. */
const NAMED = [null, 'agent-one', 'agent-two', null].map((child_session_id) => ({
  machine_id: 'machine-one',
  harness_key: 'claude',
  evidence: [
    {
      parent_session_id: 'names',
      is_complete: true,
      launches: [{ key: 'toolu-1', kind: 'spawn', at: DATES[0], child_session_id }],
    },
  ],
}));
/** The same launch again, after somebody changed a column that every pass has the same value for. */
const CORRECTED = { ...NAMED[0], before: "UPDATE session_launch_edges SET evidence = 'elsewhere'" };
const evidenceOf = ({ parent_session_id, is_complete, launches }) => ({
  complete: is_complete,
  edges: launches.map(({ key, kind, at, child_session_id }) => ({
    childSourceSessionId: child_session_id,
    evidence: 'claude-tool-call',
    kind,
    launchKey: key,
    occurredAt: at,
    parentSourceSessionId: parent_session_id,
  })),
  parentSourceSessionId: parent_session_id,
});

const TABLES = {
  session_launch_edge_sessions: 'machine_id, harness_key, parent_source_session_id',
  session_launch_edges: 'machine_id, harness_key, parent_source_session_id, launch_key',
};
const home = await mkdtemp(path.join(tmpdir(), 'launches-'));
const steps = [];
try {
  const dbPath = path.join(home, 'store', 'usage-store.sqlite');
  await runPromise(initializeUsageStore({ dbPath }));
  const inputs = Array.from({ length: Number(passes) }, () => ({
    machine_id: pick(['machine-one', 'machine-one', 'machine-two']),
    harness_key: pick(['claude', 'claude', 'codex']),
    evidence: several(4, session),
  }));
  for (const [pass, passed] of [...inputs, ...NAMED, CORRECTED].entries()) {
    const input = { ...passed, observed_at: new Date(Date.UTC(2026, 6, 15, 10, pass)).toISOString() };
    if (input.before) {
      const store = new Database(dbPath);
      store.run(input.before);
      store.close(true);
    }
    const { rejected } = await runPromise(
      importSessionLaunchEvidence({
        dbPath,
        evidence: input.evidence.map(evidenceOf),
        harnessKey: input.harness_key,
        machineId: input.machine_id,
        observedAt: input.observed_at,
      }),
    );
    const database = new Database(dbPath, { readonly: true });
    const rows = Object.entries(TABLES).map(([table, order]) => [
      table,
      database.query(`SELECT * FROM ${table} ORDER BY ${order}`).values(),
    ]);
    database.close(true);
    steps.push({ ...input, rejected, tables: Object.fromEntries(rows) });
  }
} finally {
  await rm(home, { force: true, recursive: true });
}
const text = `[\n${steps.map((step) => JSON.stringify(step)).join(',\n')}\n]\n`;
await (process.argv.length > 2
  ? Bun.write(Bun.stdout, text)
  : Bun.write(path.join(import.meta.dir, 'launches.json'), text));
