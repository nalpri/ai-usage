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

// SQLite writes its own literals. The two tables are the entire input of the reader, and `damage` is done to them on
// both sides: Bun would read the bytes of a damaged text as another one.
const inserts = (db, table, order) => {
  const columns = db
    .query(`PRAGMA table_info(${table})`)
    .all()
    .map(({ name }) => `quote(${name})`);
  const rows = db.query(`SELECT ${columns.join(',')} FROM ${table} ORDER BY ${order}`).values();
  return rows.map((row) => `INSERT INTO ${table} VALUES(${row.join(',')});`).join('\n');
};

/** The bytes of no character. A use counts all the same, for the text is still one. */
const DAMAGED_TEXTS = [
  'project_path',
  'resolved_path',
  'session_id',
  'observation_key',
  'skill_name',
  'first_observed_at',
  'last_observed_at',
].map((column) => `UPDATE skill_observations SET ${column}=CAST(x'2FFF' AS TEXT)||id`);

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
    const sql = [
      inserts(db, 'skill_observations', 'id'),
      inserts(db, 'skill_observation_collection_state', 'machine_id, harness_key'),
      damage,
    ].join('\n');
    if (damage) {
      db.exec(damage);
    }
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
  // One loss at a time, for another one would hide it. The first two homes have none.
  const others = [batch('codex', []), batch('opencode', [])];
  for (const [observations, changes, damage] of [
    [[observation('claude', 'alpha', 'exposed')]],
    // Two names that look the same. One of them was used.
    [[observation('claude', '\u00e9', 'declared'), observation('claude', 'e\u0301', 'exposed')]],
    [[], { invocation: { rejected: 1, truncated: false } }],
    [[], { exposure: { rejected: 0, truncated: true } }],
    // Nobody can show such a name, and it was used.
    [[observation('claude', 'a\nb', 'declared')]],
    [[], {}, 'UPDATE skill_observation_collection_state SET invocation_rejected=0.5'],
    [[], {}, 'UPDATE skill_observation_collection_state SET invocation_rejected=9e999'],
    ...DAMAGED_TEXTS.map((statement) => [[observation('claude', 'alpha', 'declared', '/a')], {}, statement]),
  ]) {
    await record([batch('claude', observations, changes), ...others], [local], inventory, damage);
  }
};

// Two of them look the same.
const NAMES = ['alpha', 'Alpha', '\u00e9', 'e\u0301', '🖥', '\ue000', 'quote"', 'unknown', 'one', 'two'];
const PATHS = [null, '/a/projet', '/a/pro', '/é', ...Array.from({ length: 12 }, (_, index) => `/a/pro/${index}`)];
const earlier = '2026-02-01T09:59:59.999Z';
/** One home in two lost nothing, for only such a one shows that a Skill was never used. */
const randomHome = async (index) => {
  const isWhole = index % 2 === 0;
  // Few names have many paths each.
  const names = some(NAMES).slice(0, 1 + below(NAMES.length));
  if (!isWhole && below(3) === 0) {
    names.push('bad\u007fkey');
  }
  const keys = [...producers, 'new', 'New', 'cursor'];
  // In some of these homes, Skills are only offered.
  const seen = isWhole && below(2) === 0 ? ['exposed'] : tiers;
  const rows = Array.from({ length: names.length === 0 ? 0 : below(isWhole ? 15 : 45) }, () =>
    observation(pick(keys), pick(names), pick(seen), pick(PATHS), pick([now, later])),
  );
  const passes = (isWhole ? producers : producers.filter(() => below(6) > 0)).map((key) => {
    const lost = { [pick(['invocation', 'exposure'])]: { rejected: below(2), truncated: below(2) === 0 } };
    return {
      ...batch(key, [], isWhole || below(3) > 0 ? {} : lost),
      importedAt: new Date(isWhole ? now : pick([earlier, now, now, now, later])),
      machineId: isWhole || below(6) > 0 ? 'one' : 'two',
    };
  });
  passes.push({ machineId: pick(['one', 'one', 'two']), importedAt: new Date(now), observations: rows });
  const targets = ['t', 'u'].map((id) => ({ id, enabled: below(3) > 0 }));
  const facts = {
    ...inventory,
    targets,
    skills: (isWhole ? NAMES : some(NAMES)).map((name) =>
      skill(name, below(4) > 0, pick(['valid', 'valid', 'warning', 'invalid'])),
    ),
    projectSkillNames: some(NAMES),
    unmanagedEntryNames: some(NAMES),
    projections: targets.flatMap(({ id }) =>
      NAMES.map((skillName) => ({ skillName, targetId: id, state: below(4) > 0 ? 'linked' : 'missing' })),
    ),
  };
  const aFifth = `WHERE id % 5 = ${below(5)}`;
  const damage = pick([
    '',
    '',
    ...DAMAGED_TEXTS.map((statement) => `${statement} ${aFifth}`),
    `UPDATE skill_observations SET observed_at='some day' ${aFifth}`,
    `UPDATE skill_observations SET skill_name=' ' ${aFifth}`,
    'UPDATE skill_observation_collection_state SET exposure_rejected=0.5',
  ]);
  await record(
    passes,
    [
      {},
      local,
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
    isWhole ? '' : damage,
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
      await randomHome(index);
    }
  }
  const text = `[\n${examples.map((example) => JSON.stringify(example)).join(',\n')}\n]\n`;
  await Bun.write(seed === undefined ? path.join(import.meta.dir, 'skills.json') : Bun.stdout, text);
} finally {
  await rm(directory, { force: true, recursive: true });
}
