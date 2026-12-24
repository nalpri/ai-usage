/**
 * Writes what the TypeScript command line says, for the Rust one to say the same:
 * `bun crates/ai-usage-cli/tests/golden/make.js`.
 *
 * `../../src/help.txt` is its help. `quota.json` holds synthetic stores, and for each line of arguments the exit code and
 * the bytes of both outputs at a stated instant. Synthetic data only, in a directory made for the run and removed after it.
 */
import { Database } from 'bun:sqlite';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const root = path.resolve(import.meta.dir, '../../../..');
const load = (file) => import(path.join(root, file));
const [{ helpText }, { importProviderQuotaBatch, initializeUsageStore, updateUsageMachineLabel }, { runPromise }] =
  await Promise.all([
    load('apps/cli/src/cli.ts'),
    load('packages/usage-store/src/testing.ts'),
    load('node_modules/effect/dist/Effect.js'),
  ]);

const NOW = '2026-07-15T12:00:00.000Z';
const MACHINE = { id: 'machine-1', label: 'Desk' };
const MINUTE = 60_000;
const ago = (minutes) => new Date(Date.parse(NOW) - minutes * MINUTE).toISOString();

const LIVE = { confidence: 'authoritative', key: 'codex-app-server', mode: 'poll' };
const ROLLOUT = { confidence: 'historical', key: 'codex-rollout', mode: 'backfill' };
const DERIVED = { confidence: 'derived', key: 'claude-status', mode: 'poll' };

const windowOf = (changes = {}) => ({
  blocked: false,
  group: '5h',
  id: 'primary',
  label: '5h',
  limitSeconds: 18_000,
  remainingPercent: null,
  resetsAt: ago(-120),
  scope: 'provider',
  usedPercent: 20,
  ...changes,
});
const WEEKLY = { group: 'weekly', id: 'weekly', label: 'Weekly', limitSeconds: 604_800, resetsAt: ago(-6000) };

const reading = (minutes, windows, changes = {}) => ({
  accountScope: null,
  machineId: MACHINE.id,
  machineLabel: MACHINE.label,
  observedAt: ago(minutes),
  plan: 'pro',
  providerGeneratedAt: null,
  providerKey: 'codex',
  providerLabel: 'Codex',
  source: LIVE,
  state: 'ok',
  windows: windows.map(windowOf),
  ...changes,
});
const used = (minutes, usedPercent, changes = {}) => reading(minutes, [{ usedPercent }], changes);
const CLAUDE = { providerKey: 'claude', providerLabel: 'Claude' };
const LAPTOP = { machineId: 'machine-2', machineLabel: 'Laptop' };

/** Every shape that a window can take in the table. */
const SHAPES = [
  ['zero', { usedPercent: 0 }],
  ['half a cell', { usedPercent: 2.5 }],
  ['below half a cell', { usedPercent: 2.4 }],
  ['a half', { usedPercent: 12.5 }],
  ['close', { usedPercent: 79.9 }],
  ['warning', { usedPercent: 80 }],
  ['whole', { usedPercent: 100 }],
  ['tiny', { usedPercent: 0.000_001 }],
  ['blocked', { blocked: true, usedPercent: 40 }],
  ['blocked, unknown', { blocked: true, usedPercent: null }],
  ['unmeasured', { usedPercent: null }],
  ['what remains', { remainingPercent: 25, usedPercent: null }],
  ['both', { remainingPercent: 70, usedPercent: 10 }],
  ['no reset', { resetsAt: null }],
  ['an offset', { resetsAt: '2026-07-15T23:30:00.25+05:30' }],
  ['last day', { resetsAt: '9999-12-31T23:59:59Z' }],
  ['an hour and a half', { limitSeconds: 5400 }],
  ['half an hour', { limitSeconds: 1800 }],
  ['a day and a half', { limitSeconds: 129_600 }],
  ['no length', { limitSeconds: null }],
  ['for ever', { limitSeconds: 1e30 }],
  ['3h', { limitSeconds: 10_800 }],
  ['Fable · Weekly, all models', WEEKLY],
  ['Réservé 🦀', { limitSeconds: null }],
];

/** Readings that change a little each time, in runs with a gap between two of them. */
const runs = (lengths, { every = 5, gap = 45 } = {}) => {
  let minutes = 0;
  return lengths
    .flatMap((length) => {
      const run = Array.from({ length }, (_, index) => minutes + index * every);
      minutes += (length - 1) * every + gap;
      return run;
    })
    .map((at, index) => used(at, 100 - ((index * 7) % 100)))
    .toReversed();
};

const PRIVATE = 0o700;

const STORES = {
  // Nothing was ever read here, not even by an engine.
  missing: null,
  unnamed: { machine: null, readings: [] },
  empty: { readings: [] },
  steady: {
    readings: [
      ...runs([4, 30, 9]),
      reading(20, [{ ...WEEKLY, usedPercent: 40 }], CLAUDE),
      reading(12, [{ ...WEEKLY, usedPercent: 40 }], CLAUDE),
      reading(11, [{ ...WEEKLY, usedPercent: 41 }], CLAUDE),
    ],
  },
  shapes: {
    readings: [
      reading(
        1,
        SHAPES.map(([label, shape], index) => ({ id: `window-${index}`, label, ...shape })),
        { plan: null },
      ),
    ],
  },
  states: {
    readings: [
      used(16, 10, { providerKey: 'one', providerLabel: 'One' }),
      used(15, 10, { providerKey: 'two', providerLabel: 'Two' }),
      used(40, 10, { providerKey: 'three', providerLabel: 'Three', source: DERIVED }),
      ...['partial', 'auth-required', 'unsupported', 'stale', 'error'].map((state, index) =>
        used(60 + index, 10, { providerKey: state, providerLabel: `In state ${state}`, state }),
      ),
      reading(2, [], { providerKey: 'none', providerLabel: 'Without a window' }),
      used(2, 10, {
        providerKey: 'credits',
        providerLabel: 'With credits',
        resetCreditSummary: {
          availableCount: 2,
          credits: [
            { expiresAt: ago(-9000), grantedAt: null, status: 'available' },
            { expiresAt: null, grantedAt: ago(9000), status: 'redeemed' },
          ],
        },
      }),
    ],
  },
  accounts: {
    readings: [
      used(50, 10, { accountScope: 'team' }),
      used(48, 70, { accountScope: 'personal' }),
      used(45, 15, { accountScope: 'team' }),
      used(43, 74, { accountScope: 'personal' }),
      // Written before the source named the account.
      used(60, 5),
      used(9, 30, { ...CLAUDE, ...LAPTOP }),
      used(8, 35, CLAUDE),
      used(7, 36, { ...CLAUDE, machineId: 'machine-3', machineLabel: null }),
    ],
  },
  'one name for two machines': {
    readings: [used(9, 30, LAPTOP), used(8, 35, { ...LAPTOP, machineId: 'machine-3' })],
  },
  'one name for two windows': {
    readings: [
      reading(12, [{ id: 'secondary', usedPercent: 60 }]),
      reading(9, [
        { id: 'secondary', usedPercent: 70 },
        { id: 'primary', usedPercent: 20 },
      ]),
      reading(4, [
        { id: 'secondary', usedPercent: 74 },
        { id: 'primary', usedPercent: null },
      ]),
    ],
  },
  sources: {
    readings: [
      used(20, 20),
      used(15, 91, { source: ROLLOUT }),
      used(15, 44),
      used(10, 92, { source: ROLLOUT }),
      used(5, 60, { plan: 'plus' }),
      used(5, 66, { source: { ...LIVE, key: 'codex-status' } }),
    ],
  },
  fragmented: { readings: Array.from({ length: 10 }, (_, index) => used((10 - index) * 1440 - 30, index * 9)) },
  'before the period': { readings: [used(3000, 90), used(2990, 95), used(20, 10)] },
  words: {
    readings: ['Zed', 'édith', 'Eve', 'abel', 'Öl', '🦀 crab', 'eve-2', '_x'].flatMap((label, index) => [
      reading(20, [{ label: `Fenêtre ${label} très longue` }, { id: 'b', label: 'a🦀'.repeat(8) }], {
        providerKey: `provider-${index}`,
        providerLabel: label,
      }),
    ]),
  },
  crowded: {
    readings: Array.from({ length: 30 }, (_, at) =>
      reading(
        300 - at * 10,
        Array.from({ length: 40 }, (__, index) => ({
          id: `w${index}`,
          label: `w${index}`,
          usedPercent: (at * index) % 101,
        })),
      ),
    ),
  },
  damaged: {
    damage: "UPDATE provider_quota_observations SET state = 'unheard of' WHERE id = 2",
    readings: [used(30, 10), used(20, 20), used(10, 30)],
  },
  'nothing left': { damage: "UPDATE provider_quota_observations SET plan = x'00'", readings: [used(30, 10)] },
  'another version': { damage: 'PRAGMA user_version = 6', readings: [] },
  'last readings of another form': {
    damage: 'ALTER TABLE provider_quota_latest_heads RENAME COLUMN machine_id TO machine',
    readings: [used(3, 10)],
  },
  'an unknown machine': { damage: "UPDATE usage_local_machine SET updated_at = 'yesterday'", readings: [used(3, 10)] },
};

const VIEWS = [
  '--stored',
  '--stored --color',
  '--stored --json',
  '--history',
  '--history 24h --color',
  '--history 30d --no-color',
];
const LINES = [
  ...['--live', '--history 1y', '--history --json', '--history --stored', '--json --history --stored', 'now', '-x'],
  ...['--history 24h 7d', '--stored --stored --json --color', '--color --no-color --stored', '--history -x', '7d'],
];

const environmentOf = (home, zone, locale) => ({
  AI_USAGE_LOG_DIR: path.join(home, 'logs'),
  AI_USAGE_ROOT_DIR: path.join(home, 'installation'),
  AI_USAGE_VERIFICATION_CLOCK: `frozen:${Date.parse(NOW)}`,
  HOME: home,
  LC_ALL: locale,
  TMPDIR: home,
  TZ: zone,
});

const run = async (home, options, zone, locale) => {
  const child = Bun.spawn(
    [
      process.execPath,
      '--no-env-file',
      '--config=/dev/null',
      '--preload',
      path.join(root, 'tools/verification/sandbox/clock.ts'),
      path.join(root, 'apps/cli/src/main.ts'),
      'quota',
      ...options,
    ],
    { cwd: home, env: environmentOf(home, zone, locale), stderr: 'pipe', stdout: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { code, stderr: stderr.replaceAll(home, '<home>'), stdout };
};

/** The same in every language: a store is sorted in one order, wherever it is read. */
const answerOf = async (home, options, zone) => {
  const [plain, french] = await Promise.all(['C', 'fr_FR.UTF-8'].map((locale) => run(home, options, zone, locale)));
  if (!Bun.deepEquals(plain, french)) {
    throw new Error(`The answer to ${options.join(' ')} depends on the language.`);
  }
  return plain;
};

const make = async (dbPath, { damage, machine = MACHINE, readings }) => {
  await mkdir(path.dirname(dbPath), { mode: PRIVATE, recursive: true });
  await runPromise(initializeUsageStore({ dbPath }));
  if (machine !== null) {
    await runPromise(updateUsageMachineLabel({ dbPath, machine }));
  }
  const items = readings.map((observation) => ({ observation }));
  await runPromise(importProviderQuotaBatch({ checkpointUpdates: [], dbPath, items }));
  if (damage !== undefined) {
    const database = new Database(dbPath);
    database.run(damage);
    database.close();
  }
};

const directory = await mkdtemp(path.join(tmpdir(), 'cli-golden-'));
try {
  const answers = [];
  for (const [index, [store, content]] of Object.entries(STORES).entries()) {
    const home = path.join(directory, String(index));
    await mkdir(home, { mode: PRIVATE });
    if (content !== null) {
      await make(path.join(home, '.config/ai-usage/usage-store.sqlite'), content);
    }
    const lines = store === 'steady' ? [...VIEWS, ...LINES] : VIEWS;
    const zone = ['Europe/Paris', 'America/St_Johns', 'UTC'][index % 3];
    for (const line of lines) {
      answers.push({ arguments: line, ...(await answerOf(home, line.split(' '), zone)), store, zone });
    }
  }
  await Bun.write(path.join(import.meta.dir, '../../src/help.txt'), helpText);
  await Bun.write(
    path.join(import.meta.dir, 'quota.json'),
    `${JSON.stringify({ machine: MACHINE, now: NOW, stores: STORES, answers })}\n`,
  );
} finally {
  await rm(directory, { force: true, recursive: true });
}
