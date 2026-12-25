/**
 * Writes `quota-events.json`: what the TypeScript command line tells the log of events of `quota`, for engines that answer
 * in different ways: `bun crates/ai-usage-cli/tests/golden/make-events.js`.
 *
 * Synthetic data only, in a directory made for the run and removed after it.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const root = path.resolve(import.meta.dir, '../../../..');
const load = (file) => import(path.join(root, file));
const [
  { app },
  { CliRuntime },
  { makeCaptureWideEventSink, makeTestWideEventSinkLayer },
  { parseUsageEngineCommandCompletion },
  { importProviderQuotaBatch, initializeUsageStore, updateUsageMachineLabel },
  { collectionSourceDefinitions },
  Effect,
] = await Promise.all([
  load('apps/cli/src/app.ts'),
  load('apps/cli/src/runtime.ts'),
  load('packages/effect-runtime/src/index.ts'),
  load('packages/usage-engine-control/src/contracts.ts'),
  load('packages/usage-store/src/testing.ts'),
  load('packages/report-core/src/source-control.ts'),
  load('node_modules/effect/dist/Effect.js'),
]);

const NOW = '2026-07-29T12:00:00.000Z';
const SOURCES = ['codex.usage-limits', 'claude.usage-limits', 'opencode.usage-limits'].map((id) =>
  collectionSourceDefinitions.find((source) => source.id === id),
);

const sourcesOf = (changes) =>
  SOURCES.map(({ cadenceMs, id, label }, index) => ({
    availability: 'detected',
    cadenceMs,
    id,
    label,
    lastOutcome: 'success',
    lifecycle: 'dormant',
    policy: 'enabled',
    reason: { code: 'none' },
    warnings: [],
    ...changes[index],
  }));

const PAUSED = { lifecycle: 'dormant', policy: 'disabled' };
const ended = (lastOutcome, code = 'none') => ({ lastOutcome, reason: { code } });
const warned = (...codes) => ({ warnings: codes.map((code) => ({ code })) });

/** What changes in each of the three sources, and whether a reading is stored. */
const CASES = [
  [[], true],
  [[], false],
  [[ended('failed', 'run-failed')], true],
  [[ended('failed', 'run-failed')], false],
  [[{}, ended('failed')], true],
  [[ended('timed-out', 'timed-out'), ended('failed', 'run-failed')], true],
  [[ended('timed-out', 'timed-out')], false],
  [[ended('warning', 'partial-results')], true],
  [[ended('skipped', 'input-missing'), ended('not-run', 'run-unavailable')], true],
  [[ended('not-run', 'run-unavailable')], true],
  [[{}, ended('not-run', 'input-missing')], true],
  [[PAUSED], true],
  [[{ ...PAUSED, ...ended('failed', 'policy-disabled') }], true],
  [[{}, PAUSED, PAUSED], false],
  [[PAUSED, PAUSED, PAUSED], true],
  [[warned('zeta', 'alpha'), warned('alpha', 'Beta', '_x', '9.9', '-')], true],
  [[warned('i', 'h', 'g', 'f', 'e'), warned('d', 'c', 'b', 'a')], true],
  [[{ ...ended('warning', 'partial-results'), ...warned('part') }, ended('failed', 'run-failed')], true],
];

const STORED = {
  observation: {
    accountScope: null,
    machineId: 'machine-1',
    machineLabel: 'Desk',
    observedAt: NOW,
    plan: 'pro',
    providerGeneratedAt: null,
    providerKey: 'codex',
    providerLabel: 'Codex',
    source: { confidence: 'authoritative', key: 'codex-app-server', mode: 'poll' },
    state: 'ok',
    windows: [
      {
        blocked: false,
        group: '5h',
        id: 'primary',
        label: '5h',
        limitSeconds: 18_000,
        remainingPercent: null,
        resetsAt: null,
        scope: 'provider',
        usedPercent: 20,
      },
    ],
  },
};

const directory = await mkdtemp(path.join(tmpdir(), 'cli-events-'));
const databaseOf = async (items) => {
  const dbPath = path.join(directory, String(items.length), 'usage.sqlite');
  await Effect.runPromise(initializeUsageStore({ dbPath }));
  await Effect.runPromise(updateUsageMachineLabel({ dbPath, machine: { id: 'machine-1', label: 'Desk' } }));
  await Effect.runPromise(importProviderQuotaBatch({ checkpointUpdates: [], dbPath, items }));
  return dbPath;
};

/** The event of one refresh. Its answer is written nowhere. */
const eventOf = async (databasePath, sources) => {
  const sink = makeCaptureWideEventSink();
  const completion = parseUsageEngineCommandCompletion({
    command: 'collect-fresh-quota',
    commandId: 'command-1',
    completedAt: NOW,
    output: { kind: 'collection', publication: { publishedAt: NOW, revision: 'revision-1' }, sources },
    state: 'succeeded',
  });
  const program = app.pipe(
    Effect.provideService(CliRuntime, {
      argv: ['quota', '--json'],
      paths: {
        configCwd: directory,
        databasePath,
        homeDirectory: directory,
        operatorCwd: directory,
        stateDirectory: directory,
        temporaryRoot: directory,
      },
      signal: new AbortController().signal,
      stdoutIsTTY: false,
      usageEngine: { execute: () => Promise.resolve({ completion, mode: 'daemon' }) },
    }),
    Effect.provide(makeTestWideEventSinkLayer(sink)),
  );
  await Effect.runPromiseExit(program);
  const [event, ...others] = sink.events();
  if (event === undefined || others.length > 0) {
    throw new Error('A refresh is one event.');
  }
  const { annotations, boundary, error, outcome, services } = event;
  return { annotations, boundary, error, outcome, services };
};

/** Takes what the command says, and tells it that somebody has read it. */
const unheard = (_text, ...others) => {
  const isRead = others.at(-1);
  if (typeof isRead === 'function') {
    isRead();
  }
  return true;
};
const [write, writeError] = [process.stdout.write, process.stderr.write];
try {
  const databases = new Map([
    [false, await databaseOf([])],
    [true, await databaseOf([STORED])],
  ]);
  const recorded = [];
  process.stdout.write = unheard;
  process.stderr.write = unheard;
  for (const [changes, isStored] of CASES) {
    recorded.push({ changes, event: await eventOf(databases.get(isStored), sourcesOf(changes)), isStored });
  }
  await Bun.write(
    path.join(import.meta.dir, 'quota-events.json'),
    `[\n${recorded.map((each) => JSON.stringify(each)).join(',\n')}\n]\n`,
  );
} finally {
  process.stdout.write = write;
  process.stderr.write = writeError;
  await rm(directory, { force: true, recursive: true });
}
