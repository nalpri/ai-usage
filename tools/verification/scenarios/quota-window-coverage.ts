import type { JsonValue } from '../digest';
import { recordOf, valueAt } from '../replay/action';
import type { Case, Scenario } from '../replay/replay';
import { effectsOfActions, pick, type Row, rowsOf } from './projections';
import { codexTool, engineRequest, machineFiles, procedureCall, quotaEvent } from './synthetic';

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

const historyPoints = (web: JsonValue): JsonValue => valueAt(web, ['responses', 0, 'body', 'json', 'points']) ?? [];

const SPANS = [
  { firstObservedAt: first, lastObservedAt: third },
  { firstObservedAt: fourth, lastObservedAt: fourth },
  { firstObservedAt: fifth, lastObservedAt: fifth },
  { firstObservedAt: last, lastObservedAt: last },
] as const;

const feedState = (action: string, state: string): Case => ({
  expected: { exitCode: 0, observedAt: last, provider: 'codex:synthetic-account', state, usedPercent: 20 },
  id: `quota.window-coverage/${action}`,
  project: (observation) => {
    const { result } = recordOf(observation, action);
    const provider = (key: string): JsonValue => valueAt(result, ['stdout', 'providers', 0, key]) ?? null;
    return {
      exitCode: valueAt(result, ['exitCode']) ?? null,
      observedAt: provider('generatedAt'),
      provider: provider('key'),
      state: provider('state'),
      usedPercent: valueAt(result, ['stdout', 'providers', 0, 'windows', 0, 'usedPercent']) ?? null,
    };
  },
});

const STORED_READS = ['feed-at-fifteen-minutes', 'feed-one-millisecond-later'];
const STORED_FEED = { arguments: ['quota', '--stored', '--json'], kind: 'cli' } as const;

export const quotaWindowCoverage: Scenario = {
  cases: [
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
      expected: { events: 6, result: { coalesced: 0, inserted: 0, unchanged: 6 }, rows: 4 },
      id: 'quota.window-coverage/replayed-keys',
      project: (observation) => ({
        events: rowsOf(observation, 'store-after-replay', 'provider_quota_source_events').length,
        result: recordOf(observation, 'replay').result,
        rows: rowsOf(observation, 'store-after-replay', 'provider_quota_observations').length,
      }),
    },
    {
      expected: SPANS.map((span) => ({ ...span, resetAt: RESETS_AT, usedPercent: 20 })),
      id: 'quota.window-coverage/history',
      project: (observation) =>
        (historyPoints(recordOf(observation, 'history').result) as readonly Row[]).map((point) =>
          pick(point, ['firstObservedAt', 'lastObservedAt', 'resetAt', 'usedPercent']),
        ),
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
      expected: STORED_READS.map(() => ({ calls: 0, files: [] })),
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
    await play('store-after-replay', { kind: 'store' }, AFTER_THE_LAST);
    const requests = [procedureCall('POST', 'quota.history', RANGE)];
    const history = await play('history', { kind: 'web', requests }, AFTER_THE_LAST);
    const points = historyPoints(history);
    await play('plot', { kind: 'plot', points, window: RANGE }, AFTER_THE_LAST);
    await play('feed-at-fifteen-minutes', STORED_FEED, FIFTEEN_MINUTES_AFTER);
    await play('feed-one-millisecond-later', STORED_FEED, ONE_MILLISECOND_MORE);
  },
};
