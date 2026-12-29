/**
 * Run with Bun to record the three answers over the same store. With a seed and a number of
 * homes, print other stores and inventories for the ignored Rust test instead.
 */
import { Database } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const root = path.resolve(import.meta.dir, '../../../..');
const reference = (file) => import(path.join(root, file));
const [
  { importSkillObservations, querySkillObservations },
  { querySkillObservationDataset },
  { joinSkillObservations },
  { completeSkillObservationCollection },
  { runPromise },
] = await Promise.all([
  reference('packages/usage-store/src/skill-observation-store.ts'),
  reference('packages/report-data/src/skill-observation-read.ts'),
  reference('apps/web/src/server/skill-observation-join.ts'),
  reference('packages/report-core/src/skill-observation.ts'),
  reference('node_modules/effect/dist/Effect.js'),
]);

const [seed, homes = '20'] = process.argv.slice(2);
let state = seed ?? '1';
const below = (limit) => {
  state = createHash('sha256').update(state).digest('hex');
  return Math.floor((Number.parseInt(state.slice(0, 12), 16) / 2 ** 48) * limit);
};
const pick = (items) => items[below(items.length)];
const some = (items) => items.filter(() => below(2));
const now = '2026-02-01T10:00:00.000Z';
const later = '2026-02-01T10:00:00.001Z';
const producers = ['claude', 'codex', 'opencode'];
const local = { machineId: 'one', expectedProducerHarnessKeys: producers, minimumProducerCollectedAt: now };
const limits = { maximumBytes: 2 ** 21, maximumObservations: 100, maximumSkills: 4096 };
const tiers = ['declared', 'inferred', 'exposed'];
const skill = (name, enabled = true, validationStatus = 'valid') => ({ name, enabled, validationStatus });
const inventory = {
  skills: [skill('alpha'), skill('empty'), skill('off', false), skill('bad', true, 'invalid')],
  targets: [
    { id: 'target', enabled: true },
    { id: 'disabled', enabled: false },
  ],
  projections: ['alpha', 'empty', 'off', 'bad'].map((skillName) => ({
    skillName,
    targetId: 'target',
    state: 'linked',
  })),
  projectPathPrefixes: ['/a/pro'],
  projectSkillNames: ['project', 'both'],
  unmanagedEntryNames: ['both', 'alone'],
};
const observation = (harnessKey, skillName, tier, resolvedPath = null, observedAt = now) => ({
  harnessKey,
  skillName,
  tier,
  resolvedPath,
  observedAt,
  sessionId: 'session',
  projectPath: null,
  success: tier === 'declared' ? true : null,
  argsPresent: false,
});
const batch = (harnessKey, observations, changes = {}) => ({
  collection: { harnessKey, completeness: { ...completeSkillObservationCollection(), ...changes } },
  machineId: 'one',
  importedAt: new Date(now),
  observations,
});

// SQLite writes its own literals. The two tables are the entire input of the reader.
const inserts = (db, table, order) => {
  const columns = db
    .query(`PRAGMA table_info(${table})`)
    .all()
    .map(({ name }) => `quote(${name})`);
  const rows = db.query(`SELECT ${columns.join(',')} FROM ${table} ORDER BY ${order}`).values();
  return rows.map((row) => `INSERT INTO ${table} VALUES(${row.join(',')});`).join('\n');
};

const plans = [];
const examples = [];
const directory = await mkdtemp(path.join(tmpdir(), 'observation-read-'));
const record = async (batches, queries, facts, damage = '') => {
  const dbPath = path.join(directory, String(examples.length), 'usage-store.sqlite');
  for (const [index, input] of batches.entries()) {
    const observations = input.observations.map((row, id) => ({ ...row, observationKey: `${index}-${id}` }));
    await runPromise(importSkillObservations({ ...input, observations, dbPath }));
  }
  const db = new Database(dbPath);
  try {
    if (damage) {
      db.exec(damage);
    }
    const sql = [
      inserts(db, 'skill_observations', 'id'),
      inserts(db, 'skill_observation_collection_state', 'machine_id, harness_key'),
    ].join('\n');
    const answers = [];
    for (const options of queries) {
      const query = { ...limits, ...options };
      const traces = [];
      const page = await runPromise(querySkillObservations({ ...query, dbPath, trace: (entry) => traces.push(entry) }));
      if (!seed && examples.length === 1 && query.machineId && !query.tier && !query.harnessKey && plans.length === 0) {
        for (const entry of traces) {
          plans.push(
            db
              .query(`EXPLAIN QUERY PLAN ${entry.sql}`)
              .all(...entry.params)
              .map(({ detail }) => detail),
          );
        }
      }
      const dataset = await runPromise(querySkillObservationDataset({ ...query, dbPath }));
      const joined = joinSkillObservations({ ...facts, observations: dataset });
      answers.push({
        query,
        page: JSON.stringify(page),
        dataset: JSON.stringify(dataset),
        joined: JSON.stringify(joined),
      });
    }
    examples.push({ sql, inventory: facts, answers });
  } finally {
    db.close(true);
  }
};

const fixed = async () => {
  await record([{ machineId: 'one', importedAt: new Date(now), observations: [] }], [{}, local], inventory);
  const passes = [
    batch('claude', [
      observation('claude', 'alpha', 'declared'),
      observation('claude', 'Alpha', 'inferred', '/a/projet'),
      observation('claude', 'inside', 'exposed', '/a/pro/skill', later),
    ]),
    batch('codex', [
      observation('codex', 'alpha', 'inferred'),
      observation('codex', 'alpha', 'exposed'),
      observation('codex', 'half\ud800', 'exposed'),
    ]),
    batch('opencode', []),
    {
      machineId: 'two',
      importedAt: new Date(now),
      observations: [observation('claude', 'legacy', 'declared'), observation('other', 'été 🖥', 'inferred')],
    },
  ];
  await record(
    passes,
    [
      local,
      {},
      { ...local, maximumObservations: 3 },
      { ...local, maximumObservations: 2 },
      { ...local, maximumSkills: 1 },
      { ...local, maximumBytes: 1400 },
      { ...local, minimumProducerCollectedAt: later },
      { ...local, incompleteProducerHarnessKeys: ['codex'] },
      { ...local, harnessKey: 'claude', tier: 'declared', skillName: 'alpha', from: now, to: now },
      { harnessKey: 'cursor' },
      { tier: 'exposed', maximumObservations: 1 },
    ],
    inventory,
  );
  await record(
    [
      batch('codex', [
        observation('codex', 'bad\u0085name', 'exposed'),
        observation('codex', 'x', 'declared'),
        observation('codex', 'y', 'inferred'),
        observation('codex', 'z', 'exposed'),
        observation('codex', 'a\nb', 'declared'),
      ]),
    ],
    [{ harnessKey: 'codex' }, { ...local, maximumObservations: 2 }],
    inventory,
    "UPDATE skill_observations SET skill_name=' ' WHERE skill_name IN ('y','z')",
  );
  await record(
    [
      batch('codex', [], { exposure: { rejected: 1, truncated: false } }),
      batch('claude', [], { invocation: { rejected: 0, truncated: true } }),
      batch('opencode', []),
    ],
    [local, { ...local, harnessKey: 'codex' }],
    { ...inventory, targets: [] },
  );
};

const randomHome = async () => {
  const names = ['alpha', 'Alpha', 'é', 'é', '🖥', '\ue000', 'quote"', 'bad\u007fkey', 'unknown', 'one', 'two'];
  const keys = [...producers, 'new', 'New', 'cursor'];
  const rows = Array.from({ length: below(45) }, () =>
    observation(
      pick(keys),
      pick(names),
      pick(tiers),
      pick([null, '/a/projet', '/a/pro/x', '/a/pro', '/é']),
      pick([now, later]),
    ),
  );
  const passes = some(producers).map((key) =>
    batch(key, [], { [pick(['invocation', 'exposure'])]: { rejected: below(2), truncated: below(5) === 0 } }),
  );
  passes.push({ machineId: pick(['one', 'one', 'two']), importedAt: new Date(now), observations: rows });
  const targets = ['t', 'u'].map((id) => ({ id, enabled: below(3) > 0 }));
  const facts = {
    ...inventory,
    targets,
    skills: some(names).map((name) => skill(name, below(3) > 0, pick(['valid', 'invalid', 'warning']))),
    projectSkillNames: some(names),
    unmanagedEntryNames: some(names),
    projections: targets.flatMap(({ id }) =>
      some(names).map((skillName) => ({ skillName, targetId: id, state: pick(['linked', 'missing']) })),
    ),
  };
  await record(
    passes,
    [
      {},
      {
        ...local,
        maximumSkills: below(9),
        maximumBytes: below(2500),
        maximumObservations: 1 + below(30),
        incompleteProducerHarnessKeys: some(producers),
        harnessKey: pick([...keys, undefined]),
        tier: pick([...tiers, undefined]),
      },
    ],
    facts,
  );
};

try {
  if (seed === undefined) {
    await fixed();
    await Bun.write(
      path.join(root, 'crates/ai-usage-store/tests/golden/skill-plans.json'),
      `${JSON.stringify(plans, null, 2)}\n`,
    );
  } else {
    for (let index = 0; index < Number(homes); index++) {
      await randomHome();
    }
  }
  const text = `[\n${examples.map((example) => JSON.stringify(example)).join(',\n')}\n]\n`;
  await Bun.write(seed === undefined ? path.join(import.meta.dir, 'skills.json') : Bun.stdout, text);
} finally {
  await rm(directory, { force: true, recursive: true });
}
