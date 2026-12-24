/**
 * Synthetic stores with a published report, made by the TypeScript application, and its command line to read them with.
 * `make-report.js` and `compare-report.js` use them. Synthetic data only.
 */
import { Database } from 'bun:sqlite';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';

export const root = path.resolve(import.meta.dir, '../../../..');
const load = (file) => import(path.join(root, file));
const [{ publishServedReportRevision, updateUsageMachineLabel }, { normalizeUsageRow }, { serializeUsageRow }, effect] =
  await Promise.all([
    load('packages/usage-store/src/testing.ts'),
    load('packages/report-core/src/usage-row.ts'),
    load('packages/report-core/src/report-data.ts'),
    load('node_modules/effect/dist/Effect.js'),
  ]);

export const NOW = '2026-07-15T12:00:00.000Z';
export const MACHINE = { id: 'machine-1', label: 'Desk' };
export const LAPTOP = { id: 'machine-2', label: 'Portable 🦀' };
const MINUTE = 60_000;
const PRIVATE = 0o700;
export const DATABASE = '.config/ai-usage/usage-store.sqlite';

const ago = (minutes) => new Date(Date.parse(NOW) - minutes * MINUTE);

const LABELS = { claude: 'Claude Code', codex: 'Codex', cursor: 'Cursor', opencode: 'OpenCode' };

/** One row as the engine publishes it. `changes` are members of `normalizeUsageRow`, `extra` those that come after it. */
export const session = (
  id,
  minutes,
  { extra = {}, harnessKey = 'codex', machine = MACHINE, source = {}, ...changes } = {},
) => {
  const row = normalizeUsageRow({
    calls: 3,
    cost: { _tag: 'ApproximateApiCost' },
    date: ago(minutes + 30),
    endDate: ago(minutes),
    harness: LABELS[harnessKey] ?? harnessKey,
    model: 'gpt-5.4',
    name: `Session ${id}`,
    project: 'atlas',
    provider: 'OpenAI',
    tokens: { cr: 4000, cw: 0, in: 1200, out: 800 },
    tools: 4,
    turns: 2,
    ...changes,
  });
  return serializeUsageRow({
    ...row,
    ...extra,
    source: { harnessKey, machineId: machine.id, machineLabel: machine.label, sourceSessionId: id, ...source },
  });
};

const ANALYTICS = {
  averageDurationMs: null,
  byHarness: [],
  byModel: [],
  byProvider: [],
  costPer100Lines: null,
  durationMs: 0,
  durationRows: 0,
  lineCount: 0,
  linesA: 0,
  linesD: 0,
  meanCost: 0,
  medianCost: 0,
  pricedCount: 0,
  recentSessions: 0,
  sessionCount: 0,
  tools: 0,
  totalCost: 0,
  turns: 0,
  unpricedCount: 0,
};

export const supportOf = (changes = {}) => ({
  analytics: ANALYTICS,
  filters: { limit: null, minTokens: 0, project: null, since: null, sort: 'date' },
  generatedAt: ago(3).toISOString(),
  omittedRows: 0,
  timeZone: 'Europe/Paris',
  ...changes,
});

const groupOf = (id, sources) => ({
  cache: 0,
  cost: 0,
  fresh: 0,
  grouped: true,
  id,
  linesAdded: 0,
  linesDeleted: 0,
  name: `Group ${id}`,
  priced: 0,
  sessions: 0,
  sources: sources.map((source) => ({
    gitRemote: '',
    id: source,
    machineId: MACHINE.id,
    machineLabel: MACHINE.label,
    project: 'raw',
    sessions: 0,
    sourcePath: '/synthetic',
    tokens: 0,
  })),
  tokens: 0,
  tools: 0,
  turns: 0,
});

export const groupsOf = (groups) => Object.entries(groups).map(([id, sources]) => groupOf(id, sources));

/** Has a revision say of its rows how long they are now. */
export const MEASURED = `UPDATE served_report_revisions SET rows_bytes = (
  SELECT max(2, 1 + COUNT(*) + TOTAL(length(CAST(source_row_json AS BLOB)))) FROM served_report_rows)`;

/** Published rows need not say where they were read. These no longer do. */
export const withoutSource = (rows) =>
  `UPDATE served_report_rows SET source_row_json = json_remove(source_row_json, '$.source') WHERE ${rows}; ${MEASURED}`;

/** The first Session says that it has other tokens than its parts have. */
export const WRONG_TOTAL = `UPDATE served_report_rows
  SET source_row_json = json_set(source_row_json, '$.tokenTotal', 1) WHERE ordinal = 0; ${MEASURED}`;

/** Publishes the rows as the one revision of a new store. */
export const publish = async (dbPath, { aliases = [], authorities, damage, rows, support = supportOf() }) => {
  await mkdir(path.dirname(dbPath), { mode: PRIVATE, recursive: true });
  await effect.runPromise(updateUsageMachineLabel({ dbPath, machine: MACHINE, updatedAt: new Date(NOW) }));
  if (rows !== undefined) {
    await effect.runPromise(
      publishServedReportRevision({
        assemble: () => ({
          configFingerprint: 'c'.repeat(64),
          generatedAt: support.generatedAt,
          projectAliases: aliases,
          projectGroupConfigs: support.projectGroupConfigs ?? [],
          rows,
          sourceAuthorities: authorities ?? rows.map(() => 'local-observed'),
          support,
        }),
        dbPath,
        now: Date.parse(NOW),
        revision: 'revision-1',
        ttlMs: 300_000,
      }),
    );
  }
  if (damage !== undefined) {
    const database = new Database(dbPath);
    database.run(damage);
    database.close();
  }
};

/** Whether the reference publishes this store. It refuses a review whose Session is nowhere, which chance can make. */
export const isPublished = async (dbPath, store) => {
  try {
    await publish(dbPath, store);
    return true;
  } catch (error) {
    if (String(error).includes('has no resolvable parent session')) {
      return false;
    }
    throw error;
  }
};

/** What the reference left in the tables of its reports, as statements for a store of the same version. */
export const contentOf = (file) => {
  const database = new Database(file, { readonly: true });
  try {
    const [{ user_version: version }] = database.query('PRAGMA user_version').all();
    const tables = database
      .query("SELECT name FROM sqlite_schema WHERE type = 'table' AND name GLOB 'served_*' ORDER BY name")
      .all();
    const statements = tables.flatMap(({ name }) => {
      const columns = database.query('SELECT name FROM pragma_table_info(?) ORDER BY cid').all(name);
      const values = columns.map((column) => `quote("${column.name}")`).join(" || ',' || ");
      const rows = database.query(`SELECT ${values} AS row FROM "${name}"`).all();
      return rows.map(({ row }) => `INSERT INTO "${name}" VALUES (${row})`);
    });
    return { statements, version };
  } finally {
    database.close();
  }
};

/** The PATH holds nothing, so that no command line of a provider can be started. */
export const environmentOf = (home, zone) => ({
  AI_USAGE_LOG_DIR: path.join(home, 'logs'),
  AI_USAGE_ROOT_DIR: path.join(home, 'installation'),
  AI_USAGE_VERIFICATION_CLOCK: `frozen:${Date.parse(NOW)}`,
  HOME: home,
  PATH: path.join(home, 'programs'),
  TMPDIR: home,
  TZ: zone,
});

export const REFERENCE = [
  process.execPath,
  '--no-env-file',
  '--config=/dev/null',
  '--preload',
  path.join(root, 'tools/verification/sandbox/clock.ts'),
  path.join(root, 'apps/cli/src/main.ts'),
];

/** Two texts are the same only when their bytes are. Bytes that are no text are refused. */
const textOf = async (stream) =>
  new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await new Response(stream).arrayBuffer());

/** The exit code and the bytes of both outputs of one command line. */
export const run = async (program, home, options, zone) => {
  const child = Bun.spawn([...program, ...options], {
    cwd: home,
    env: environmentOf(home, zone),
    stderr: 'pipe',
    stdout: 'pipe',
  });
  const [stdout, stderr, code] = await Promise.all([textOf(child.stdout), textOf(child.stderr), child.exited]);
  return { code, stderr: stderr.replaceAll(home, '<home>'), stdout };
};

const EXCERPT = 160;

/** Where two answers begin to differ, or nothing. */
export const differenceOf = (expected, actual) => {
  for (const name of ['code', 'stderr', 'stdout', 'written']) {
    const [left, right] = [String(expected[name]), String(actual[name])];
    if (left !== right) {
      let at = 0;
      while (left[at] === right[at]) {
        at += 1;
      }
      const excerpt = (text) => JSON.stringify(text.slice(Math.max(0, at - EXCERPT / 2), at + EXCERPT));
      return `${name} at ${at}\n  expected ${excerpt(left)}\n  actual   ${excerpt(right)}`;
    }
  }
};

/** Numbers that are the same for the same seed, as Park and Miller make them. */
export const randomOf = (seed) => {
  const modulus = 2_147_483_647;
  let state = (seed * 7919) % modulus;
  const next = () => {
    state = (state * 48_271) % modulus;
    return state / modulus;
  };
  // The first ones of neighbouring seeds are alike.
  for (let skipped = 0; skipped < 4; skipped += 1) {
    next();
  }
  const below = (limit) => Math.floor(next() * limit);
  return { below, chance: (share) => next() < share, next, pick: (items) => items[below(items.length)] };
};

/** What a cut in the middle of a character leaves. */
export const HALF = '🦀'.slice(0, 1);

const NAMES = [
  'Fix the parser',
  '=SUM(A1:A9)',
  '-minus first',
  '@at, with a comma',
  'a "quoted" title',
  'two\nlines\tand a tab',
  '\ttab first',
  '',
  'Très long intitulé qui dépasse de loin la colonne des sessions',
  '🦀'.repeat(20),
  '修复解析器的错误',
  `${'x'.repeat(32)}🦀 cut in two`,
  `half ${HALF}`,
  'e\u0301 combined \u200d joined',
];
const MODELS = [
  'gpt-5.4',
  'gpt-5.4-codex',
  'claude-opus-4-6',
  'claude-opus-4-6-20260115',
  'claude-sonnet-4-5',
  'anthropic/claude-sonnet-4-5',
  'unheard-of-1',
  'local/llama 🦙',
];
const PROVIDERS = [
  'OpenAI',
  'OpenAI API',
  'Anthropic',
  'Anthropic API',
  'Zed Éditeur',
  'API',
  'a very long provider name',
];
const PROJECTS = [
  'atlas',
  'Atlas Web',
  '',
  'ÉTUDE',
  '=project',
  'one, two',
  'projet-au-nom-très-long',
  '🦀🦀🦀🦀🦀🦀🦀🦀',
];
const HARNESSES = ['claude', 'codex', 'codex', 'cursor', 'opencode', 'gemini'];

const countOf = (random) =>
  random.pick([0, 1, random.below(1000), random.below(100_000), random.below(5_000_000), random.below(3_000_000_000)]);

const tokensOf = (random) => ({ cr: countOf(random), cw: countOf(random), in: countOf(random), out: countOf(random) });

const segmentOf = (random, model) => {
  const { cr, cw, in: input, out } = tokensOf(random);
  return {
    costApprox: random.pick([0, random.next(), random.next() * 40]),
    costKnown: random.chance(0.7),
    model,
    tokCr: cr,
    tokCw: cw,
    tokIn: input,
    tokOut: out,
  };
};

const workOf = (random) => {
  if (random.chance(0.12)) {
    // A Session without counters, and among them the fork whose root counts for it.
    return {
      cost: { _tag: 'ActualCost', amount: 0 },
      costApprox: 0,
      costKnown: true,
      tokens: { cr: 0, cw: 0, in: 0, out: 0 },
      usageUnavailable: true,
    };
  }
  const models = [...new Set(Array.from({ length: 1 + random.below(4) }, () => random.pick(MODELS)))];
  if (random.chance(0.4)) {
    return { model: random.pick(models), modelSegments: models.map((model) => segmentOf(random, model)), models };
  }
  return { model: models[0], tokens: tokensOf(random), ...(random.chance(0.3) ? { models } : {}) };
};

const flagsOf = (random) =>
  Object.fromEntries(
    ['subagent', 'partial', 'ambiguous'].flatMap((flag) => (random.chance(0.15) ? [[flag, random.chance(0.8)]] : [])),
  );

const savingsOf = (random) => {
  if (random.chance(0.6)) {
    return {};
  }
  const input = random.pick([0, 10, random.below(100_000)]);
  const saved = random.below(input + 1);
  const shown = { rtkInputTokens: input, rtkSavedTokens: saved };
  return random.chance(0.8) ? { rtkCommandCount: random.below(9), rtkOutputTokens: input - saved, ...shown } : shown;
};

export const randomRow = (random, index, count) => {
  // Few moments, so that many Sessions have the same.
  const minutes = random.pick([random.below(8), random.below(3000), random.below(60) * 1440, 500]);
  const isDated = random.chance(0.95);
  const parent = random.chance(0.35) ? `s${random.below(count)}` : undefined;
  const isReview = random.chance(0.08);
  const lines = () => random.pick([null, 0, random.below(50), random.below(40_000)]);
  const { usageUnavailable, ...work } = workOf(random);
  const group = random.pick([undefined, 'a', 'b', 'gone']);
  return session(random.chance(0.05) ? null : `s${index}`, minutes, {
    ...work,
    ...flagsOf(random),
    ...(usageUnavailable ? { usageUnavailable } : {}),
    ...(random.chance(0.2) ? { costQuota: random.pick([null, random.next()]) } : {}),
    ...(random.chance(0.6) ? { origin: isReview ? 'classifier' : random.pick(['human', 'subagent']) } : {}),
    calls: random.below(40),
    ...(isDated ? {} : { date: null }),
    ...(isDated && random.chance(0.85) ? {} : { endDate: null }),
    durationMs: random.pick([null, 0, random.next() * 90_000, random.below(6_000_000), random.below(90_000_000)]),
    extra: {
      ...savingsOf(random),
      rawProject: 'raw',
      ...(group === undefined
        ? {}
        : { projectGroupId: `group:${group}`, projectSourceId: `source:${random.below(3)}` }),
    },
    harnessKey: random.pick(HARNESSES),
    linesAdded: lines(),
    linesDeleted: lines(),
    machine: random.chance(0.75) ? MACHINE : LAPTOP,
    name: random.pick(NAMES),
    project: random.pick(PROJECTS),
    provider: random.pick(PROVIDERS),
    source: {
      ...(parent === undefined || isReview ? {} : { parentSourceSessionId: parent }),
      ...(random.chance(0.3) ? { rootSourceSessionId: parent ?? `s${index}` } : {}),
      ...(random.chance(0.3) ? { sourcePath: `/synthetic/${index}` } : {}),
    },
    tools: random.below(300),
    turns: random.below(90),
  });
};

/** Options that say which Sessions are shown, and how. */
export const randomView = (random) => {
  const line = [];
  const maybe = (share, ...options) => {
    if (random.chance(share)) {
      line.push(...options);
    }
  };
  maybe(0.6, random.pick(['--json', '--csv', '--payload-json']));
  maybe(0.3, '--sort', random.pick(['date', 'tokens', 'cost']));
  maybe(0.25, '--limit', String(1 + random.below(40)));
  maybe(0.2, '--min-tokens', String(random.pick([1, 500, 100_000, 5_000_000])));
  maybe(0.2, '--since', random.pick(['5h', '30d', '3w', '1d', '0h', '900w']));
  maybe(0.2, '--project', random.pick(['atlas', 'ATLAS', 'étude', '=', '🦀', 'nothing']));
  maybe(0.2, '--harness', random.pick(['claude', 'codex', 'opencode', 'CURSOR']));
  maybe(0.15, '--no-cursor');
  maybe(0.4, random.pick(['--color', '--no-color']));
  maybe(0.3, '--wide');
  return line;
};

const WARNINGS = [
  { message: 'Something about nobody.' },
  { harness: 'codex', message: 'Codex said so.', operation: 'codex.sessions' },
  { harness: 'Cursor', message: 'Cursor said "no", é 🦀.' },
  { harness: 'RTK', message: 'No key.' },
  { harness: 'claude', message: `A name that was cut: ${HALF}` },
];

/** A store of any shape that the reference accepts. */
export const randomStore = (random) => {
  const count = random.pick([0, 1, 2, 8, 30, 90]);
  const rows = Array.from({ length: count }, (_, index) => randomRow(random, index, count));
  return {
    rows,
    support: supportOf({
      timeZone: random.pick(['Europe/Paris', 'America/St_Johns', 'UTC']),
      ...(random.chance(0.5) ? { warnings: WARNINGS.filter(() => random.chance(0.5)) } : {}),
      ...(random.chance(0.6)
        ? { projectGroups: groupsOf({ 'group:a': ['source:0', 'source:1'], 'group:b': ['source:2'], 'group:c': [] }) }
        : {}),
      ...(random.chance(0.4)
        ? {
            datasets: random.pick([
              {},
              { cursorCommitAttribution: { a: 1 } },
              { cursorCommitAttribution: 1, other: { b: [1.5, HALF] } },
            ]),
          }
        : {}),
      ...(random.chance(0.4)
        ? {
            facets: random.pick([
              {},
              { cursor: { commitAttribution: 1 } },
              { cursor: { commitAttribution: 1, kept: `é ${HALF}` }, last: null },
              { cursor: { commitAttribution: 1 }, last: [] },
            ]),
          }
        : {}),
    }),
  };
};
