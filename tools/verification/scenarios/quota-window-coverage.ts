import type { JsonValue } from '../digest';
import { NO_EFFECTS, recordOf, valueAt } from '../replay/action';
import type { Case, Scenario } from '../replay/replay';
import { effectsOfActions, pick, type Row, rowsOf } from './projections';
import { sharedCases } from './shared-cases';
import { codexTool, engineRequest, machineFiles, quotaEvent } from './synthetic';

/**
 * The mandatory quota case of plan 163. One account confirms one value six times. The writer keeps a row for at
 * most thirty minutes from its first observation, and the page draws a gap after more than thirty minutes without
 * a confirmation: losing the last confirmation of a row invents gaps that never were.
 */
const TIMES = [
  '2026-07-15T10:00:00.000Z',
  '2026-07-15T10:13:00.000Z',
  '2026-07-15T10:26:00.000Z',
  '2026-07-15T10:39:00.000Z',
  '2026-07-15T11:09:00.000Z',
  '2026-07-15T11:39:00.001Z',
] as const;

const [first, , third, fourth, fifth, last] = TIMES;
const RANGE = { from: first, to: last };
const AFTER_THE_LAST = '2026-07-15T11:40:00.000Z';
const FIFTEEN_MINUTES_AFTER = '2026-07-15T11:54:00.001Z';
const ONE_MILLISECOND_MORE = '2026-07-15T11:54:00.002Z';
const RESETS_AT = '2026-07-15T13:00:00.000Z';

const events = TIMES.map((observedAt, index) =>
  quotaEvent({
    accountScope: 'synthetic-account',
    observedAt,
    resetsAt: RESETS_AT,
    sequence: index + 1,
    usedPercent: 20,
  }),
);

const historyOf = (result: JsonValue, key: string): JsonValue => valueAt(result, ['answers', 0, 'value', key]) ?? null;

const SPANS = [
  { firstObservedAt: first, lastObservedAt: third },
  { firstObservedAt: fourth, lastObservedAt: fourth },
  { firstObservedAt: fifth, lastObservedAt: fifth },
  { firstObservedAt: last, lastObservedAt: last },
] as const;

const feedState = (action: string, state: string): Case => ({
  expected: { engineConnections: 0, observedAt: last, provider: 'codex:synthetic-account', state, usedPercent: 20 },
  id: `quota.window-coverage/${action}`,
  project: (observation) => {
    const { result } = recordOf(observation, action);
    const provider = (key: string): JsonValue => valueAt(result, ['stdout', 'providers', 0, key]) ?? null;
    return {
      engineConnections: valueAt(result, ['engineConnections']) ?? null,
      observedAt: provider('generatedAt'),
      provider: provider('key'),
      state: provider('state'),
      usedPercent: valueAt(result, ['stdout', 'providers', 0, 'windows', 0, 'usedPercent']) ?? null,
    };
  },
});

const STORED_READS = ['history', 'feed-at-fifteen-minutes', 'feed-one-millisecond-later'];
/** An engine is there to be found. A stored read must not look for it. */
const STORED_FEED = { arguments: ['quota', '--stored', '--json'], besideEngine: true, kind: 'cli' } as const;

export const quotaWindowCoverage: Scenario = {
  cases: [
    ...sharedCases('quota.window-coverage'),
    {
      expected: { coalesced: 2, inserted: 4, unchanged: 0 },
      id: 'quota.window-coverage/import',
      project: (observation) => recordOf(observation, 'import').result,
    },
    {
      expected: SPANS,
      id: 'quota.window-coverage/stored-rows',
      project: (observation) =>
        rowsOf(observation, 'store', 'provider_quota_observations')
          .map((row) => ({
            firstObservedAt: row.first_observed_at ?? null,
            lastObservedAt: row.last_observed_at ?? null,
          }))
          .sort((left, right) => (String(left.firstObservedAt) < String(right.firstObservedAt) ? -1 : 1)),
    },
    {
      expected: { events: 6, result: { coalesced: 0, inserted: 0, unchanged: 6 }, stored: 'unchanged' },
      id: 'quota.window-coverage/replayed-keys',
      project: (observation) => ({
        events: rowsOf(observation, 'store', 'provider_quota_source_events').length,
        result: recordOf(observation, 'replay').result,
        stored: recordOf(observation, 'replay').stored,
      }),
    },
    {
      expected: SPANS.map((span) => ({ ...span, resetAt: RESETS_AT, usedPercent: 20 })),
      id: 'quota.window-coverage/history',
      project: (observation) =>
        ((historyOf(recordOf(observation, 'history').result, 'points') ?? []) as readonly Row[]).map((point) =>
          pick(point, ['firstObservedAt', 'lastObservedAt', 'resetAt', 'usedPercent']),
        ),
    },
    {
      // Otherwise the page draws every reading apart, as it cannot tell what lies between two of them.
      expected: { skipped: 0, truncated: false },
      id: 'quota.window-coverage/complete-history',
      project: (observation) => {
        const { result } = recordOf(observation, 'history');
        return { skipped: historyOf(result, 'skipped'), truncated: historyOf(result, 'truncated') };
      },
    },
    {
      expected: { gaps: 1, points: 4, segments: 2 },
      id: 'quota.window-coverage/graph',
      project: (observation) => {
        const plot = recordOf(observation, 'plot').result as Readonly<Record<string, readonly JsonValue[]>>;
        return {
          gaps: plot.gaps?.length ?? null,
          points: plot.rows?.length ?? null,
          segments: plot.runs?.length ?? null,
        };
      },
    },
    feedState('feed-at-fifteen-minutes', 'ok'),
    feedState('feed-one-millisecond-later', 'stale'),
    {
      expected: STORED_READS.map(() => NO_EFFECTS),
      id: 'quota.window-coverage/stored-read-effects',
      project: (observation) => effectsOfActions(observation, STORED_READS),
    },
  ],
  fixture: { files: machineFiles, id: 'quota.window-coverage', tools: { codex: codexTool(90, RESETS_AT) }, version: 1 },
  id: 'quota.window-coverage',
  perform: async ({ play }) => {
    const batch = { events, importedAt: AFTER_THE_LAST, kind: 'import-quota' } as const;
    // Names this machine in the store. Every reader refuses a store without it.
    await play('publish', { kind: 'engine-once', request: engineRequest(1, { command: 'publish' }) }, first);
    await play('import', batch, AFTER_THE_LAST);
    await play('store', { kind: 'store' }, AFTER_THE_LAST);
    await play('replay', batch, AFTER_THE_LAST);
    const calls = [{ input: RANGE, procedure: 'quota.history' }];
    const history = await play('history', { calls, kind: 'procedures' }, AFTER_THE_LAST);
    // What the page passes to its chart: the readings, and whether some are missing.
    const partial = historyOf(history, 'truncated') !== false || historyOf(history, 'skipped') !== 0;
    const points = historyOf(history, 'points') ?? [];
    await play('plot', { kind: 'plot', partial, points, window: RANGE }, AFTER_THE_LAST);
    await play('feed-at-fifteen-minutes', STORED_FEED, FIFTEEN_MINUTES_AFTER);
    await play('feed-one-millisecond-later', STORED_FEED, ONE_MILLISECOND_MORE);
  },
};
