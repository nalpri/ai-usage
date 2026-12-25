/**
 * Random operations on the rows of a store, what the TypeScript store answers to them, and what it holds afterwards. The
 * scripts beside this one choose from them. It needs the dependencies of the application. Its data is synthetic.
 */
import { Database } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { rowsOf } from '../golden/stores.js';

export const root = path.resolve(import.meta.dir, '../../../..');
export const load = (file) => import(path.join(root, file));
const { importLocalRows, initializeUsageStore, retireLocalRows, updateUsageMachineLabel } = await load(
  'packages/usage-store/src/testing.ts',
);
const { queryEnrichableUsageRowChanges, upsertRtkSavingsContributions } = await load(
  'packages/usage-store/src/enrichment.ts',
);
const { normalizeUsageRow } = await load('packages/report-core/src/usage-row.ts');
export const { usageContentHash } = await load('packages/report-core/src/merge-bundle.ts');
export const { runPromise } = await load('node_modules/effect/dist/Effect.js');

const digest = (text) => createHash('sha256').update(text).digest('hex');

let state = '';
const random = () => {
  state = digest(state);
  return Number.parseInt(state.slice(0, 12), 16) / 2 ** 48;
};
export const below = (limit) => Math.floor(random() * limit);
export const pick = (values) => values[below(values.length)];
export const chance = (likelihood) => random() < likelihood;
export const several = (limit, make) => Array.from({ length: below(limit + 1) }, make);
const present = (value) => Object.fromEntries(Object.entries(value).filter(([, member]) => member !== undefined));

const MACHINES = [
  { id: 'machine-a', label: 'Desk' },
  { id: 'machine-a', label: 'Desk' },
  { id: 'machine-a', label: 'Desk' },
  { id: 'machine-b', label: 'Été “2”' },
  { id: 'machine-c', label: '' },
];
const LABELS = ['Desk', 'Workshop', 'Workshop', 'Été', '', ' ', 'a "quoted"\n\u2028 name', '東京 🖥️', 'x'.repeat(400)];
const HARNESSES = [
  ['Codex', 'codex', 'OpenAI'],
  ['Codex', 'codex', 'OpenAI'],
  ['Cursor', 'cursor', 'Anthropic'],
  ['Claude Code', 'claude', 'Anthropic'],
];
const MODELS = ['gpt-5', 'claude-opus-4-1', 'no-such-model', 'gpt-5-mini'];
export const NAMES = [
  'Fix the parser',
  'Été 東京 🖥️',
  '',
  'a "quoted"\\ name\n\t\u0001',
  '\u2028',
  '\ufffd',
  '<b>&amp;</b>',
];
export const PROJECTS = ['ai-usage', '', 'naïve', '/fixture/a b', null];
const START = Date.parse('2026-06-01T10:00:00.000Z');
export const MINUTE = 60_000;

const counts = () => ({ in: below(5000), out: below(900), cr: pick([0, below(90_000)]), cw: pick([0, below(700)]) });
const segment = (model) => {
  const tokens = counts();
  return {
    costApprox: pick([0, 0.1, 1 / 3, 12.5]),
    costKnown: chance(0.8),
    model,
    tokCr: tokens.cr,
    tokCw: tokens.cw,
    tokIn: tokens.in,
    tokOut: tokens.out,
  };
};

/** A row as a collector gives it. Few Sessions, so that most rows are met again. */
export const rowOf = () => {
  const [harness, harnessKey, provider] = pick(HARNESSES);
  const begun = START + below(50) * 7 * MINUTE;
  const isUnmeasured = chance(0.15);
  const isSessionless = chance(0.15);
  return {
    ...normalizeUsageRow(
      present({
        calls: below(20),
        cost: pick([{ _tag: 'ApproximateApiCost' }, { _tag: 'ActualCost', amount: pick([null, 0, 0.25]) }]),
        costQuota: pick([undefined, null, 0.5]),
        date: chance(0.95) ? new Date(begun) : null,
        endDate: chance(0.9) ? new Date(begun + below(5) * 11 * MINUTE + below(1000)) : null,
        harness,
        linesAdded: pick([undefined, null, below(40)]),
        model: pick(MODELS),
        modelSegments: chance(0.3) ? [...new Set(several(3, () => pick(MODELS)))].map(segment) : undefined,
        name: pick(NAMES),
        origin: pick([undefined, 'human', 'subagent']),
        partial: chance(0.2) ? true : undefined,
        project: pick(PROJECTS),
        provider,
        tokens: isUnmeasured ? { cr: 0, cw: 0, in: 0, out: 0 } : counts(),
        tools: below(9),
        turns: below(9),
        usageUnavailable: isUnmeasured ? true : pick([undefined, undefined, false]),
      }),
    ),
    source: present({
      artifactPath: chance(0.2) ? pick(['/fixture/export.csv', '']) : undefined,
      harnessKey,
      parentSourceSessionId: chance(0.2) ? `session-${below(12)}` : undefined,
      sourcePath: chance(0.7) ? '/fixture/a file' : undefined,
      sourceSessionId: isSessionless ? null : `session-${below(12)}`,
    }),
    ...(chance(0.15) ? savingsOf() : {}),
  };
};
export const savingsOf = () => {
  const saved = pick([0, 1, 60, 60, 60, 60, 60, 60, 60, 60, Number.MAX_SAFE_INTEGER]);
  const [command, input] = [below(4), 100 + below(3)];
  return { rtkCommandCount: command, rtkInputTokens: input, rtkOutputTokens: 40, rtkSavedTokens: saved };
};

export const literal = (value) => (value === null ? 'NULL' : `'${String(value).replaceAll("'", "''")}'`);
export const rowsIn = (dbPath) => {
  const database = new Database(dbPath, { readonly: true });
  try {
    return database.query('SELECT * FROM usage_rows ORDER BY row_key').all();
  } finally {
    database.close();
  }
};
const turnKeys = () =>
  [...new Set(Array.from({ length: 1 + below(4) }, () => digest(`${below(40)}`).slice(0, 32)))].sort();

/** The record of the source turns of a row. Some name another content, and some are broken. */
const recordOf = (row) => {
  const keys = turnKeys();
  const { contentHash: _contentHash, ...content } = JSON.parse(row.row_json);
  const hash = chance(0.8) ? usageContentHash({ ...content, status: 'active' }) : digest('another content');
  const text = pick([keys, keys, keys, keys, [...keys].reverse(), [...keys, ...keys], ['no key']]).join('\n');
  const broken = pick([
    'none',
    'none',
    'none',
    'none',
    'none',
    'count',
    'part',
    'digest',
    'digest bytes',
    'bytes',
    'harness',
  ]);
  const values = [
    literal(row.row_key),
    literal(broken === 'harness' ? 'another' : row.harness_key),
    1 + below(2),
    literal(hash),
    text.split('\n').length + ({ count: 1, part: 0.5 }[broken] ?? 0),
    broken === 'digest bytes'
      ? `CAST(${literal(digest(text))} AS BLOB)`
      : literal(digest(broken === 'digest' ? 'other keys' : text)),
    broken === 'bytes' ? `CAST(${literal(text)} AS BLOB)` : literal(text),
    below(2),
    literal('2026-06-01T09:00:00.000Z'),
  ];
  return `INSERT OR REPLACE INTO usage_row_source_turns VALUES (${values.join(', ')})`;
};

/** What the import never writes itself, and may find: what other operations, other versions or a damage left. */
const damageOf = (row, other) => {
  const where = `WHERE row_key = ${literal(row.row_key)}`;
  const set = (values) => `UPDATE usage_rows SET ${values} ${where}`;
  const superseded = () => {
    const { contentHash: _contentHash, ...content } = { ...JSON.parse(row.row_json), status: 'superseded' };
    const contentHash = usageContentHash(content);
    const json = JSON.stringify({ ...content, contentHash });
    return set(
      `content_hash = ${literal(contentHash)}, row_json = ${literal(json)}, status = 'superseded', superseded_by = 'other'`,
    );
  };
  return pick([
    superseded,
    superseded,
    () => set("source_authority = 'portable-opaque'"),
    () => set("source_authority = 'portable-opaque'"),
    () => set(`row_json = ${literal(other.row_json)}`),
    () => set(`row_json = ${literal(other.row_json)}`),
    () => set("row_json = '{'"),
    () => set('row_json = CAST(row_json AS BLOB)'),
    () => set("row_json = json_set(row_json, '$.tokIn', -1)"),
    () => set("row_json = json_set(row_json, '$.source.harnessKey', 'another')"),
    () => set("row_json = json_set(row_json, '$.source.machineLabel', 'Another')"),
    () => set("row_json = json_set(row_json, '$.usageUnavailable', json('true'))"),
    () => set(`content_hash = ${literal(digest('another'))}`),
    () => set('content_hash = CAST(content_hash AS BLOB)'),
    () => set('last_seen_at = CAST(last_seen_at AS BLOB)'),
    () => set("last_seen_at = 'no instant'"),
    () => set("last_seen_at = '2026-06-01T08:59:59.999Z'"),
    () => set("status = 'deleted'"),
    () => set("active_date = '2026-01-01T00:00:00.000Z', machine_label = 'Desk', fleet_metadata_valid = 1"),
    () => `UPDATE usage_rows SET machine_label = 'Old name' ${where}`,
    () => `UPDATE usage_rows SET origin_machine_id = 'machine-d', machine_label = 'Desk' ${where}`,
    () => 'DELETE FROM usage_machine_fleet_order',
    () => `UPDATE usage_row_enrichments SET schema_version = 2 ${where}`,
  ])();
};

/** An operation that meets the row that a statement changed just before. */
const meeting = (row, known, at) => {
  const machine = { id: row.origin_machine_id, label: pick([row.machine_label, 'Desk', 'Workshop']) };
  const given = known.filter(
    ({ source }) => source.harnessKey === row.harness_key && source.sourceSessionId === row.source_session_id,
  );
  const kind = pick([...(given.length === 0 ? [] : ['rows', 'rows', 'rows']), 'retire', 'label', 'savings']);
  if (kind === 'rows') {
    const last = given.at(-1);
    return { at, kind, machine, rows: [pick([last, { ...last, calls: last.calls + 1 }, pick(given)])] };
  }
  if (kind === 'retire') {
    return { at, harnessKey: row.harness_key, kind, machine, sessionIds: [row.source_session_id ?? 'none'] };
  }
  return kind === 'label' ? { at, kind, machine } : { at, kind, savings: [{ rowKey: row.row_key, ...savingsOf() }] };
};

/** The next operation on a store, from what was given to it before. */
export const nextOf = (dbPath, known, at) => {
  if (known.changed !== undefined) {
    const row = known.changed;
    known.changed = undefined;
    return meeting(row, known.rows, at);
  }
  return anyOf(dbPath, known, at);
};
const anyOf = (dbPath, memory, at) => {
  const known = memory.rows;
  const machine = pick(MACHINES);
  const kind = pick(['rows', 'rows', 'rows', 'retire', 'label', 'savings', 'sql', 'sql', 'sql']);
  if (kind === 'rows') {
    const again = known.length === 0 ? [] : several(6, () => pick(known));
    const changed = again.map((old) => (chance(0.6) ? old : { ...old, calls: old.calls + 1, name: pick(NAMES) }));
    const rows = [...changed, ...several(5, rowOf)];
    known.push(...rows);
    return { at, kind, machine, rows };
  }
  if (kind === 'retire') {
    const ids = several(5, () => `session-${below(14)}`);
    return {
      at,
      harnessKey: chance(0.03) ? '' : pick(HARNESSES)[1],
      kind,
      machine,
      sessionIds: chance(0.04) ? [...ids, ''] : ids,
    };
  }
  if (kind === 'label') {
    return { at, kind, machine: chance(0.05) ? { id: '', label: 'Desk' } : { id: machine.id, label: pick(LABELS) } };
  }
  const stored = rowsIn(dbPath);
  if (kind === 'savings') {
    const rowKeys = several(4, () =>
      chance(0.1) || stored.length === 0 ? pick(['', 'no row']) : pick(stored).row_key,
    );
    return { at, kind, savings: rowKeys.map((rowKey) => ({ rowKey, ...savingsOf() })) };
  }
  const row = stored.length === 0 ? undefined : pick(stored);
  if (row === undefined) {
    return { kind, sql: 'DELETE FROM usage_machine_fleet_order' };
  }
  let isWhole = true;
  try {
    JSON.parse(row.row_json);
  } catch {
    isWhole = false;
  }
  if (!isWhole || typeof row.row_json !== 'string') {
    return { kind, sql: `DELETE FROM usage_rows WHERE row_key = ${literal(row.row_key)}` };
  }
  memory.changed = chance(0.8) ? row : undefined;
  return { kind, sql: pick([recordOf, damageOf])(row, pick(stored)) };
};

/** What the TypeScript store answers to an operation. */
export const answerTo = async (dbPath, step) => {
  if (step.kind === 'sql') {
    const database = new Database(dbPath);
    database.run(step.sql);
    database.close();
    return null;
  }
  const at = new Date(step.at);
  const { machine } = step;
  const operations = {
    label: () => updateUsageMachineLabel({ dbPath, machine, updatedAt: at }),
    retire: () =>
      retireLocalRows({
        dbPath,
        harnessKey: step.harnessKey,
        machine,
        retiredAt: at,
        sourceSessionIds: step.sessionIds,
      }),
    rows: () => importLocalRows({ dbPath, importedAt: at, machine, rows: step.rows }),
    savings: () =>
      upsertRtkSavingsContributions({
        contributions: step.savings.map(({ rowKey, ...contribution }) => ({ contribution, rowKey })),
        dbPath,
        importedAt: at,
      }),
  };
  try {
    return await runPromise(operations[step.kind]());
  } catch (error) {
    if (error.reason === undefined) {
      throw error;
    }
    return { message: error.message.replace(dbPath, '<store>'), reason: error.reason };
  }
};

/** Runs operations one after the other, and gives each with its answer, which the next choice can see. */
const run = async function* (dbPath, steps, known, clock, choices) {
  for (let step = 0; step < steps; step += 1) {
    clock.at += pick([0, 0, 1, 20, 61, 180, 1500, -5]) * MINUTE + pick([0, below(1000)]);
    const next = choices.nextOf(dbPath, known, new Date(clock.at).toISOString());
    const answer = await choices.answerTo(dbPath, next);
    known.last = { answer, step: next };
    yield known.last;
  }
};

/** The rows that a machine observed itself, with what RTK is told of each, or `null` for one that breaks a rule. */
const localRowsOf = async (dbPath) => {
  const { entries } = await runPromise(
    queryEnrichableUsageRowChanges({
      dbPath,
      knownContentHashes: new Map(),
      originMachineIds: [MACHINES[0].id],
      sourceAuthorities: ['local-observed'],
    }),
  );
  return entries.map(({ contentHash, row, rowKey }) => [
    rowKey,
    typeof contentHash === 'string' ? contentHash : '',
    row ? [row.date, row.endDate, row.source.sourcePath ?? null] : null,
  ]);
};

export const say = (value) => process.stdout.write(`${JSON.stringify(value)}\n`);
const emptyStore = async (directory) => {
  mkdirSync(directory, { mode: 0o700, recursive: true });
  const dbPath = path.join(directory, 'empty.sqlite');
  await runPromise(initializeUsageStore({ dbPath }));
  const database = new Database(dbPath);
  database.run('PRAGMA wal_checkpoint(TRUNCATE)');
  database.close();
  return dbPath;
};
const copyOf = (from, to) => {
  copyFileSync(from, to);
  chmodSync(to, 0o600);
};

const TABLES = [
  'usage_local_machine',
  'usage_machine_fleet_order',
  'usage_row_enrichments',
  'usage_row_source_turns',
  'usage_rows',
];
const digestsOf = (dbPath) => {
  const database = new Database(dbPath, { readonly: true });
  try {
    const rows = rowsOf(database);
    const counter = (key) => database.query('SELECT value FROM usage_store_metadata WHERE key = ?').get(key).value;
    return {
      ...Object.fromEntries(TABLES.map((table) => [table, digest((rows[table] ?? []).join('\n')).slice(0, 16)])),
      generation: Number(counter('generation')),
      machine_fleet_generation: Number(counter('machine_fleet_generation')),
    };
  } finally {
    database.close();
  }
};

/** How a sequence goes on. The random ones come first, then one for each script, whose operations are given. */
const planOf = (place, choices, byChance) => {
  const script = choices.scripts?.[place];
  if (script === undefined) {
    return { ...byChance, choices };
  }
  const rest = [...script];
  const scripted = { ...choices, nextOf: (_dbPath, known, at) => rest.shift()(known.last, at) };
  return { choices: scripted, filled: 0, steps: script.length };
};

/**
 * Makes stores with operations that `choices` makes, gives a copy of each to its reader, and goes on with its own. It waits
 * for a line after each operation, so that both stores can be compared.
 */
export const compare = async ([directory, seed, sequences], choices) => {
  const input = Bun.stdin.stream().getReader();
  const empty = await emptyStore(directory);
  const total = Number(sequences) + (choices.scripts?.length ?? 0);
  for (let sequence = 0; sequence < total; sequence += 1) {
    state = `${seed}:${sequence}`;
    const plan = planOf(sequence - Number(sequences), choices, { filled: 6 + below(10), steps: 8 });
    const store = path.join(directory, `typescript-${sequence}.sqlite`);
    const copy = path.join(directory, `rust-${sequence}.sqlite`);
    copyOf(empty, store);
    const known = { rows: [] };
    const clock = { at: START };
    for await (const _filled of run(store, plan.filled, known, clock, plan.choices)) {
      // Only the TypeScript store fills this one.
    }
    const database = new Database(store);
    database.run('PRAGMA wal_checkpoint(TRUNCATE)');
    database.close();
    copyOf(store, copy);
    say({ copy, sequence, store });
    await input.read();
    for await (const done of run(store, plan.steps, known, clock, plan.choices)) {
      say({ ...done, local: await localRowsOf(store) });
      await input.read();
    }
  }
  say({ outcome: 'finished' });
};

/** Writes `name` of `../golden`: sequences of operations on an empty store, and the digest of each table after each. */
export const writeGolden = async ({ name, seed, sequences, steps }, choices) => {
  const directory = mkdtempSync(path.join(tmpdir(), 'golden-rows-'));
  const empty = await emptyStore(directory);
  const lines = [];
  for (let sequence = 0; sequence < sequences + (choices.scripts?.length ?? 0); sequence += 1) {
    state = `${seed}:${sequence}`;
    const plan = planOf(sequence - sequences, choices, { steps });
    const store = path.join(directory, `${sequence}.sqlite`);
    copyOf(empty, store);
    const done = [];
    for await (const { answer, step } of run(store, plan.steps, { rows: [] }, { at: START }, plan.choices)) {
      done.push({ answer, step, tables: digestsOf(store) });
    }
    lines.push(JSON.stringify(done));
  }
  writeFileSync(path.join(import.meta.dir, '../golden', name), `${lines.join('\n')}\n`);
};
