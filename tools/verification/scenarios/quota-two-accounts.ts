import type { JsonValue } from '../digest';
import { recordOf, valueAt } from '../replay/action';
import type { Scenario } from '../replay/replay';
import { answersOf, pick, type Row, rowsOf } from './projections';
import { sharedCases } from './shared-cases';
import { engineRequest, machineFiles, quotaEvent } from './synthetic';

const PUBLISHED = '2026-07-15T09:59:00.000Z';
const NOW = '2026-07-15T10:20:00.000Z';
const RESETS_AT = '2026-07-15T13:00:00.000Z';

/**
 * Two accounts of one provider, read in turn. Each observation confirms its own account and says nothing of the other.
 * The first account to be seen is also the last one to be confirmed.
 */
const READINGS = [
  { accountScope: 'account-a', observedAt: '2026-07-15T10:00:00.000Z', usedPercent: 20 },
  { accountScope: 'account-b', observedAt: '2026-07-15T10:01:00.000Z', usedPercent: 60 },
  { accountScope: 'account-b', observedAt: '2026-07-15T10:14:00.000Z', usedPercent: 60 },
  { accountScope: 'account-a', observedAt: '2026-07-15T10:15:00.000Z', usedPercent: 20 },
] as const;
const [firstA, firstB, lastB, lastA] = READINGS;
const RANGE = { from: firstA.observedAt, to: lastA.observedAt };

const STREAMS = [
  { accountScope: 'account-a', firstObservedAt: firstA.observedAt, lastObservedAt: lastA.observedAt, usedPercent: 20 },
  { accountScope: 'account-b', firstObservedAt: firstB.observedAt, lastObservedAt: lastB.observedAt, usedPercent: 60 },
];

export const quotaTwoAccounts: Scenario = {
  cases: [
    ...sharedCases('quota.two-accounts'),
    {
      expected: STREAMS.map(({ accountScope, firstObservedAt, lastObservedAt }) => ({
        account_scope: accountScope,
        first_observed_at: firstObservedAt,
        last_observed_at: lastObservedAt,
      })),
      id: 'quota.two-accounts/stored-rows',
      project: (observation) =>
        rowsOf(observation, 'store', 'provider_quota_observations').map((row) =>
          pick(row, ['account_scope', 'first_observed_at', 'last_observed_at']),
        ),
    },
    {
      expected: STREAMS,
      id: 'quota.two-accounts/history',
      project: (observation) => {
        const [answer] = answersOf(observation, 'history');
        const points = (valueAt(answer ?? null, ['value', 'points']) ?? []) as readonly Row[];
        return points.map((point) => pick(point, ['accountScope', 'firstObservedAt', 'lastObservedAt', 'usedPercent']));
      },
    },
    {
      // The account whose current value was seen first comes last, whenever it was last confirmed.
      expected: STREAMS.toReversed().map(({ accountScope, lastObservedAt, usedPercent }) => ({
        generatedAt: lastObservedAt,
        key: `codex:${accountScope}`,
        usedPercent,
      })),
      id: 'quota.two-accounts/feed',
      project: (observation) => {
        const providers = (valueAt(recordOf(observation, 'feed').result, ['stdout', 'providers']) ?? []) as Row[];
        return providers.map(
          (provider): JsonValue => ({
            ...pick(provider, ['generatedAt', 'key']),
            usedPercent: valueAt(provider, ['windows', 0, 'usedPercent']) ?? null,
          }),
        );
      },
    },
  ],
  fixture: { files: machineFiles, id: 'quota.two-accounts', tools: {}, version: 1 },
  id: 'quota.two-accounts',
  perform: async ({ play }) => {
    const events = READINGS.map((reading, index) =>
      quotaEvent({ ...reading, resetsAt: RESETS_AT, sequence: index + 1 }),
    );
    await play('publish', { kind: 'engine-once', request: engineRequest(1, { command: 'publish' }) }, PUBLISHED);
    await play('import', { events, importedAt: NOW, kind: 'import-quota' }, NOW);
    await play('store', { kind: 'store' }, NOW);
    await play('history', { calls: [{ input: RANGE, procedure: 'quota.history' }], kind: 'procedures' }, NOW);
    await play('feed', { arguments: ['quota', '--stored', '--json'], kind: 'cli' }, NOW);
  },
};
