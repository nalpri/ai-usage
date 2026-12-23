import type { JsonValue } from '../digest';
import { NO_EFFECTS, type Observation, recordOf, valueAt } from '../replay/action';
import type { Scenario } from '../replay/replay';
import { answersOf, effectsOfActions, pick } from './projections';
import { sharedCases } from './shared-cases';
import { codexTool, machineFiles } from './synthetic';

const AT = '2026-07-15T10:00:00.000Z';
const RESETS_AT = '2026-07-15T13:00:00.000Z';
const DATABASE = '<home>/.config/ai-usage/usage-store.sqlite';

const read = (...words: readonly string[]) => ({ arguments: words, besideEngine: true, kind: 'cli' }) as const;

const READERS = {
  delegations: read('delegation', 'list', '--json'),
  feed: read('quota', '--stored', '--json'),
  pages: {
    calls: [
      { input: {}, procedure: 'report.revisionManifest' },
      { input: { from: '2026-07-15T08:00:00.000Z', to: AT }, procedure: 'quota.history' },
    ],
    kind: 'procedures',
  },
  report: read('report', '--stored', '--json'),
} as const;
const NAMES = Object.keys(READERS);

/** What a command said, and how often it tried the engine that it has at hand. */
const readingOf = (observation: Observation, name: string): JsonValue =>
  pick((recordOf(observation, name).result ?? {}) as Record<string, JsonValue>, [
    'engineConnections',
    'stderr',
    'stdout',
  ]);

/** Readers of a machine where nothing was ever collected. Each says so, and none makes the store it does not find. */
export const storeMissing: Scenario = {
  cases: [
    ...sharedCases('store.missing', {
      endings: ['delegations', 'report'].map((action) => ({ action, ending: 'exited 1', process: 'command' })),
    }),
    {
      expected: {
        // Nothing is known of any account, which is an answer: another program reads this feed.
        feed: {
          engineConnections: 0,
          stderr: '',
          stdout: { generatedAt: AT, providers: [], schemaVersion: 1 },
        },
        // The two others say why there is nothing to show, each in its own words.
        refused: {
          delegations: {
            engineConnections: 0,
            stderr: 'Error: No usage store exists yet; the usage engine creates it on its first run.',
            stdout: '',
          },
          report: {
            engineConnections: 0,
            stderr: `Error: openUsageStoreReader ${DATABASE}: Usage store does not exist`,
            stdout: '',
          },
        },
      },
      id: 'store.missing/commands',
      project: (observation) => ({
        feed: readingOf(observation, 'feed'),
        refused: { delegations: readingOf(observation, 'delegations'), report: readingOf(observation, 'report') },
      }),
    },
    {
      expected: [
        { failure: 'no-store', status: 200 },
        { failure: 'Unavailable', status: 500 },
      ],
      id: 'store.missing/pages',
      project: (observation) =>
        answersOf(observation, 'pages').map(({ status = null, value = null }) => ({
          failure: valueAt(value, ['error', 'reason']) ?? valueAt(value, ['code']) ?? null,
          status,
        })),
    },
    {
      // The provider's tool is installed. Nobody asks it.
      expected: NAMES.map(() => NO_EFFECTS),
      id: 'store.missing/effects',
      project: (observation) => effectsOfActions(observation, NAMES),
    },
    {
      expected: NAMES.map(() => false),
      id: 'store.missing/no-store-made',
      project: (observation) => NAMES.map((name) => recordOf(observation, name).store.exists),
    },
  ],
  fixture: { files: machineFiles, id: 'store.missing', tools: { codex: codexTool(40, RESETS_AT) }, version: 1 },
  id: 'store.missing',
  perform: async ({ play }) => {
    for (const [name, action] of Object.entries(READERS)) {
      await play(name, action, AT);
    }
  },
};
