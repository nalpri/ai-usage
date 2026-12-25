/**
 * What the TypeScript engine and its store do with the Skill observations of random passes, for `src/skills/tests.rs`:
 * the answer to each pass, and the rows after it. `docs/development.md` has the commands.
 *
 * - `bun make-skills.js` writes `skills.json`.
 * - `bun make-skills.js <seed> <steps>` prints other ones.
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
const [
  { importSkillObservations, retainSkillObservations },
  { initializeUsageStore },
  { prepareSkillObservationImport },
  { SKILL_OBSERVATION_EXPOSURE_RETENTION_MS: RETENTION_MS },
  { runPromise },
] = await Promise.all([
  load('packages/usage-store/src/writer.ts'),
  load('packages/usage-store/src/testing.ts'),
  load('packages/usage-engine-runtime/src/session-sources.ts'),
  load('packages/report-core/src/skill-observation.ts'),
  load('node_modules/effect/dist/Effect.js'),
]);

const [seed = '1', count = '40'] = process.argv.slice(2);
let state = seed;
const random = () => {
  state = createHash('sha256').update(state).digest('hex');
  return Number.parseInt(state.slice(0, 12), 16) / 2 ** 48;
};
const below = (limit) => Math.floor(random() * limit);
const pick = (values) => values[below(values.length)];
const several = (limit, make) => Array.from({ length: below(limit + 1) }, make);

const NOW = Date.UTC(2026, 6, 15, 10);
const DAY_MS = 24 * 60 * 60 * 1000;
/** The passes are a day apart. So some of these exposures become too old for the next pass, or for this one. */
const dates = (now) => {
  const oldest = NOW - RETENTION_MS;
  const instants = [now - RETENTION_MS, now - RETENTION_MS - 1, now, NOW, NOW, NOW + 1, oldest, oldest + 5 * DAY_MS];
  return [
    ...instants.map((ms) => new Date(ms).toISOString()),
    '+010000-01-01T00:00:00.000Z',
    '-000001-01-01T00:00:00.000Z',
  ];
};
const observation = (now) => ({
  session_id: pick(['one', 'one', 'two', 'été 🖥️']),
  tier: pick(['declared', 'inferred', 'exposed', 'exposed', 'exposed']),
  key: pick(['toolu-1', 'toolu-1', 'toolu-2', 'catalogue:deploy']),
  skill: pick(['deploy', 'deploy', 'deploy', 'review']),
  at: pick(dates(now)),
  project_path: pick([null, '/work/alpha', '/work/alpha', '/work/été']),
  resolved_path: pick([null, null, '/skills/deploy']),
  has_arguments: pick([null, true, false]),
  has_succeeded: pick([null, true, false]),
});
const missed = () => [pick([0, 0, 0, 1, 7]), pick([false, false, false, true])];

/** One observation, of which one thing changes at a time, and nothing the last time. */
const corrected = () => {
  const changes = [
    {},
    { skill: 'other' },
    { at: new Date(NOW + 1).toISOString() },
    { project_path: '/work/other' },
    { project_path: null },
    { resolved_path: '/skills/other' },
    { resolved_path: null },
    { has_arguments: true },
    { has_arguments: false },
    { has_arguments: null },
    { has_succeeded: true },
    { has_succeeded: false },
    { has_succeeded: null },
    {},
  ];
  let known = { ...observation(NOW), session_id: 'corrected', tier: 'declared', at: new Date(NOW).toISOString() };
  return changes.map((change) => {
    known = { ...known, ...change };
    return { observations: [known], invocations: [0, false], exposures: [0, false] };
  });
};
/** One use that a Session tells in two ways, so each pass writes it twice. */
const ambiguous = () => {
  const known = { ...observation(NOW), session_id: 'ambiguous', tier: 'declared', at: new Date(NOW).toISOString() };
  const later = { ...known, at: new Date(NOW + 1).toISOString() };
  return [1, 2].map(() => ({ observations: [known, later], invocations: [0, false], exposures: [0, false] }));
};
/** What was missed changes, one number at a time, and nothing the last time. */
const incomplete = () =>
  [
    [0, false, 0, false],
    [1, false, 0, false],
    [1, true, 0, false],
    [1, true, 2, false],
    [1, true, 2, true],
    [1, true, 2, true],
  ].map((counts) => ({ observations: [], invocations: counts.slice(0, 2), exposures: counts.slice(2) }));

const referenceOf = (harnessKey, { session_id, tier, key, skill, at, ...rest }) => ({
  harnessKey,
  sessionId: session_id,
  tier,
  observationKey: key,
  skillName: skill,
  observedAt: at,
  projectPath: rest.project_path,
  resolvedPath: rest.resolved_path,
  argsPresent: rest.has_arguments,
  success: rest.has_succeeded,
});
const missedOf = ([rejected, truncated]) => ({ rejected, truncated });

/** As the engine does it. `most` is how many observations of a pass it stores. */
const record = async (dbPath, { machine_id, harness_key, most, now, evidence }) => {
  const minimumExposureObservedAt = new Date(Date.parse(now) - RETENTION_MS).toISOString();
  const { completeness, observations } = prepareSkillObservationImport({
    completeness: { invocation: missedOf(evidence.invocations), exposure: missedOf(evidence.exposures) },
    maximumObservations: most,
    minimumExposureObservedAt,
    observations: evidence.observations.map((one) => referenceOf(harness_key, one)),
  });
  const { inserted, rejected, stateChanged, updated } = await runPromise(
    importSkillObservations({
      collection: { completeness, harnessKey: harness_key },
      dbPath,
      importedAt: new Date(now),
      machineId: machine_id,
      minimumExposureObservedAt,
      observations,
    }),
  );
  if (rejected > 0) {
    throw new Error('The Rust store is given no observation that makes no sense');
  }
  return inserted + updated > 0 || stateChanged;
};

const steps = [];
const home = await mkdtemp(path.join(tmpdir(), 'skills-'));
try {
  const dbPath = path.join(home, 'store', 'usage-store.sqlite');
  await runPromise(initializeUsageStore({ dbPath }));
  const passes = Array.from({ length: Number(count) }, (_, day) => {
    const evidence = {
      observations: several(8, () => observation(NOW + day * DAY_MS)),
      invocations: missed(),
      exposures: missed(),
    };
    return {
      machine_id: pick(['machine-one', 'machine-one', 'machine-one', 'machine-two']),
      harness_key: pick(['claude', 'codex', 'codex']),
      most: pick([100_000, 100_000, 4, 2]),
      evidence: random() < 0.15 ? null : evidence,
    };
  });
  const alone = [...corrected(), ...incomplete(), ...ambiguous()].map((evidence) => ({
    machine_id: 'machine-three',
    harness_key: 'claude',
    most: 100_000,
    evidence,
  }));
  for (const [day, passed] of [...passes, ...alone].entries()) {
    const pass = { ...passed, now: new Date(NOW + day * DAY_MS).toISOString() };
    const retained = () => runPromise(retainSkillObservations({ dbPath, now: Date.parse(pass.now) }));
    // Without evidence, it is the start of an engine.
    const answer = pass.evidence === null ? (await retained()).deleted : await record(dbPath, pass);
    const database = new Database(dbPath, { readonly: true });
    const rows = (query) => database.query(query).values();
    steps.push({
      ...pass,
      answer,
      observations: rows('SELECT * FROM skill_observations ORDER BY id'),
      passes: rows('SELECT * FROM skill_observation_collection_state ORDER BY machine_id, harness_key'),
      generation: rows("SELECT value FROM usage_store_metadata WHERE key = 'generation'")[0][0],
    });
    database.close(true);
  }
} finally {
  await rm(home, { force: true, recursive: true });
}
const text = `[\n${steps.map((step) => JSON.stringify(step)).join(',\n')}\n]\n`;
await (process.argv.length > 2
  ? Bun.write(Bun.stdout, text)
  : Bun.write(path.join(import.meta.dir, 'skills.json'), text));
