import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { ProviderQuotaObservation } from '@ai-usage/report-core/provider-quota';
import { importProviderQuotaBatch, updateUsageMachineLabel } from '@ai-usage/usage-store/testing';
import { Effect } from 'effect';
import {
  flattenProviderQuotaHistoryPoints,
  queryCurrentProviderQuotaHeads,
  queryProviderQuotaHistory,
} from './provider-quota-history';

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { force: true, recursive: true })));
});

const QUOTA_FIRST_SIGHTING = '2026-07-30T08:00:00.000Z';
const QUOTA_CONFIRMATION = '2026-07-30T08:20:00.000Z';
const QUOTA_READ_AT = new Date('2026-07-30T08:22:00.000Z');

const liveQuotaReading = (observedAt: string): ProviderQuotaObservation => ({
  accountScope: null,
  machineId: 'machine-a',
  machineLabel: 'Machine A',
  observedAt,
  plan: 'plus',
  providerGeneratedAt: null,
  providerKey: 'codex',
  providerLabel: 'Codex',
  source: { confidence: 'authoritative', key: 'codex-app-server', mode: 'poll' },
  state: 'ok',
  windows: [
    {
      blocked: false,
      group: '5h',
      id: 'codex:primary',
      label: '5h',
      limitSeconds: 18_000,
      remainingPercent: 75,
      resetsAt: '2026-07-30T12:00:00.000Z',
      scope: 'provider',
      usedPercent: 25,
    },
  ],
});

test('converts remaining-only windows in history like the current readout', () => {
  const reading = liveQuotaReading(QUOTA_FIRST_SIGHTING);
  const observation = { ...reading, windows: reading.windows.map((window) => ({ ...window, usedPercent: null })) };
  const rows = flattenProviderQuotaHistoryPoints([
    { observation, firstObservedAt: reading.observedAt, lastObservedAt: reading.observedAt },
  ]);
  expect(rows[0]?.usedPercent).toBe(25);
  expect(rows[0]?.plan).toBe('plus');
});

test('a credit-only observation interrupts the previous allowance even at a split read boundary', () => {
  const initial = liveQuotaReading('2026-07-30T09:55:00.000Z');
  const grant = {
    ...liveQuotaReading('2026-07-30T10:00:00.000Z'),
    plan: 'pro',
    windows: [],
    resetCreditSummary: { availableCount: 1, credits: null },
  };
  const next = liveQuotaReading('2026-07-30T10:05:00.000Z');
  const project = (observations: ProviderQuotaObservation[]) =>
    flattenProviderQuotaHistoryPoints(
      observations.map((observation) => ({
        observation,
        firstObservedAt: observation.observedAt,
        lastObservedAt: observation.observedAt,
      })),
    );
  const all = project([initial, grant, next]);
  expect(all).toHaveLength(2);
  expect(all[1]?.resumed).toBe(true);
  expect(all[1]).toEqual(project([grant, next])[0]);
  expect(project([initial, { ...grant, accountScope: 'other' }, next])[1]?.resumed).toBeUndefined();
});

const storeWithLiveQuotaReadings = async (observedAts: readonly string[]) => {
  const root = await mkdtemp(path.join(tmpdir(), 'report-data-provider-quota-history-'));
  roots.push(root);
  const dbPath = path.join(root, 'usage.sqlite');
  const imports = await Effect.runPromise(
    Effect.forEach(observedAts, (observedAt, index) =>
      importProviderQuotaBatch({
        checkpointUpdates: [],
        dbPath,
        items: [{ observation: liveQuotaReading(observedAt), sourceEventKey: `live-${index}` }],
      }),
    ),
  );
  return { dbPath, imports };
};

describe('provider quota history read', () => {
  test('accepts the largest point budget without exceeding the store observation limit', async () => {
    const { dbPath } = await storeWithLiveQuotaReadings([QUOTA_FIRST_SIGHTING]);
    const history = await Effect.runPromise(
      queryProviderQuotaHistory({
        dbPath,
        from: '2026-07-30T07:00:00.000Z',
        maximumPoints: 5000,
        to: QUOTA_READ_AT.toISOString(),
      }),
    );
    expect(history.points).toHaveLength(1);
    expect(history.truncated).toBe(false);
  });

  test('reports coverage before sampling and distinguishes a bounded read from corrupt rows', async () => {
    const times = Array.from({ length: 10 }, (_, index) => new Date(Date.UTC(2026, 6, 30, index)).toISOString());
    const { dbPath } = await storeWithLiveQuotaReadings(times);
    const history = await Effect.runPromise(
      queryProviderQuotaHistory({
        dbPath,
        from: times[0]!,
        maximumPoints: 2,
        to: times[9]!,
      }),
    );
    expect(history.points.map(({ firstObservedAt }) => firstObservedAt)).toEqual([times[0]!, times[9]!]);
    expect(history.coverage).toMatchObject([{ largestGapMs: 10_800_000, pointCount: 8 }]);
    expect(history.truncated).toBe(true);
    expect(history.skipped).toBe(0);
  });

  test('does not let an expired anchor displace the first plotted point', async () => {
    const times = ['2026-07-30T06:00:00.000Z', '2026-07-30T07:00:00.000Z', QUOTA_FIRST_SIGHTING];
    const { dbPath } = await storeWithLiveQuotaReadings(times);
    const history = await Effect.runPromise(
      queryProviderQuotaHistory({
        dbPath,
        from: '2026-07-30T07:00:00.000Z',
        maximumPoints: 2,
        to: QUOTA_READ_AT.toISOString(),
      }),
    );
    expect(history.points.map(({ firstObservedAt }) => firstObservedAt)).toEqual(times.slice(1));
    expect(history.truncated).toBe(true);
    expect(history.skipped).toBe(0);
  });

  test('dates the latest coalesced reading by its last confirmation while points keep both bounds', async () => {
    const { dbPath, imports } = await storeWithLiveQuotaReadings([QUOTA_FIRST_SIGHTING, QUOTA_CONFIRMATION]);
    // The confirmation must merge into the first sighting's row, or there is nothing to date by it.
    expect(imports).toMatchObject([{ inserted: 1 }, { coalesced: 1, inserted: 0 }]);

    const history = await Effect.runPromise(
      queryProviderQuotaHistory({
        dbPath,
        from: '2026-07-30T07:00:00.000Z',
        now: () => QUOTA_READ_AT,
        to: QUOTA_READ_AT.toISOString(),
      }),
    );

    expect(history.latest).toMatchObject([
      { generatedAt: QUOTA_CONFIRMATION, key: 'codex', source: 'live-api', state: 'ok' },
    ]);
    expect(history.points).toMatchObject([
      {
        firstObservedAt: QUOTA_FIRST_SIGHTING,
        lastObservedAt: QUOTA_CONFIRMATION,
        machineId: 'machine-a',
        providerKey: 'codex',
        windowId: 'codex:primary',
      },
    ]);
    expect(history.generatedAt).toBe(QUOTA_READ_AT.toISOString());
  });
});

const LATER_READING = '2026-07-30T09:00:00.000Z';

const storeWithTwoMachines = async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'report-data-provider-quota-heads-'));
  roots.push(root);
  const dbPath = path.join(root, 'usage.sqlite');
  await Effect.runPromise(
    importProviderQuotaBatch({
      checkpointUpdates: [],
      dbPath,
      items: [
        { observation: liveQuotaReading(QUOTA_FIRST_SIGHTING), sourceEventKey: 'local-head' },
        {
          observation: {
            ...liveQuotaReading(QUOTA_FIRST_SIGHTING),
            machineId: 'machine-b',
            machineLabel: 'Machine B',
            providerKey: 'peer-provider',
            providerLabel: 'Peer provider',
          },
          sourceEventKey: 'peer-head',
        },
      ],
    }),
  );
  await Effect.runPromise(updateUsageMachineLabel({ dbPath, machine: { id: 'machine-a', label: 'Machine A' } }));
  return dbPath;
};

const headKeys = (heads: readonly { readonly key: string }[]): string[] => heads.map(({ key }) => key).toSorted();

describe('current provider quota heads', () => {
  test('reads the local machine, every machine, or one named machine', async () => {
    const dbPath = await storeWithTwoMachines();

    const local = await Effect.runPromise(queryCurrentProviderQuotaHeads({ dbPath, machine: 'local' }));
    const all = await Effect.runPromise(queryCurrentProviderQuotaHeads({ dbPath, machine: 'all' }));
    const peer = await Effect.runPromise(queryCurrentProviderQuotaHeads({ dbPath, machine: { id: 'machine-b' } }));

    expect(headKeys(local.heads)).toEqual(['codex']);
    expect(headKeys(all.heads)).toEqual(['codex', 'peer-provider']);
    expect(headKeys(peer.heads)).toEqual(['peer-provider']);
    expect(local.heads[0]).toMatchObject({ generatedAt: QUOTA_FIRST_SIGHTING, source: 'live-api' });
    expect([local.skipped, all.skipped, peer.skipped]).toEqual([0, 0, 0]);
  });

  test('flattens each stored observation into one point per limit window', () => {
    const reading = liveQuotaReading(QUOTA_FIRST_SIGHTING);
    const secondWindow = { ...reading.windows[0]!, group: '7d', id: 'codex:secondary', label: '7d' };
    const points = flattenProviderQuotaHistoryPoints([
      {
        firstObservedAt: QUOTA_FIRST_SIGHTING,
        lastObservedAt: QUOTA_CONFIRMATION,
        observation: { ...reading, windows: [...reading.windows, secondWindow] },
      },
    ]);

    expect(points.map(({ windowId }) => windowId)).toEqual(['codex:primary', 'codex:secondary']);
    expect(points[0]).toMatchObject({
      firstObservedAt: QUOTA_FIRST_SIGHTING,
      lastObservedAt: QUOTA_CONFIRMATION,
      machineId: 'machine-a',
      providerKey: 'codex',
      resetAt: '2026-07-30T12:00:00.000Z',
      usedPercent: 25,
    });
  });

  test('counts a corrupt head row as skipped, and the history read keeps that count', async () => {
    const dbPath = await storeWithTwoMachines();
    await Effect.runPromise(
      importProviderQuotaBatch({
        checkpointUpdates: [],
        dbPath,
        items: [
          {
            observation: { ...liveQuotaReading(LATER_READING), providerKey: 'corrupt-provider' },
            sourceEventKey: 'corrupt-head',
          },
        ],
      }),
    );
    const raw = new Database(dbPath);
    raw
      .query("UPDATE provider_quota_observations SET state = 'not-a-state' WHERE provider_key = 'corrupt-provider'")
      .run();
    raw.close();

    const heads = await Effect.runPromise(queryCurrentProviderQuotaHeads({ dbPath, machine: 'all' }));
    // The corrupt row is newer than the history range, so only the heads read can have skipped it.
    const history = await Effect.runPromise(
      queryProviderQuotaHistory({
        dbPath,
        from: '2026-07-30T07:00:00.000Z',
        now: () => QUOTA_READ_AT,
        to: QUOTA_READ_AT.toISOString(),
      }),
    );

    expect(heads.skipped).toBe(1);
    expect(headKeys(heads.heads)).toEqual(['codex', 'peer-provider']);
    expect(history.skipped).toBe(1);
  });
});
