import { afterEach, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { ProviderQuotaObservation } from '@ai-usage/report-core/provider-quota';
import { importProviderQuotaBatch, initializeUsageStore } from '@ai-usage/usage-store/testing';
import { Effect } from 'effect';
import { getProviderQuotaHistoryForServer } from './provider-quota.server';

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { force: true, recursive: true })));
});

const observation: ProviderQuotaObservation = {
  accountScope: null,
  machineId: 'machine-a',
  machineLabel: 'Laptop',
  observedAt: '2026-07-30T10:00:00.000Z',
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
      resetsAt: '2026-07-30T15:00:00.000Z',
      scope: 'provider',
      usedPercent: 25,
    },
  ],
};

test('reads provider quota history directly from an isolated query-only store', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'wave4-web-provider-quota-'));
  roots.push(root);
  const dbPath = path.join(root, 'usage.sqlite');
  await Effect.runPromise(initializeUsageStore({ dbPath }));
  await Effect.runPromise(
    importProviderQuotaBatch({
      checkpointUpdates: [],
      dbPath,
      importedAt: new Date('2026-07-30T10:00:00.000Z'),
      items: [{ observation }],
    }),
  );

  const result = await getProviderQuotaHistoryForServer(
    {
      from: '2026-07-30T09:00:00.000Z',
      machineId: 'machine-a',
      maximumPoints: 10,
      providerKey: 'codex',
      to: '2026-07-30T11:00:00.000Z',
    },
    { dbPath, now: () => new Date('2026-07-30T12:00:00.000Z') },
  );

  expect(result).toMatchObject({
    generatedAt: '2026-07-30T12:00:00.000Z',
    latest: [{ key: 'codex' }],
    points: [{ machineId: 'machine-a', usedPercent: 25 }],
  });
});

test('does not create a missing store or expose its private path', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'wave4-web-provider-quota-missing-'));
  roots.push(root);
  const dbPath = path.join(root, 'missing', 'usage.sqlite');

  try {
    await getProviderQuotaHistoryForServer(
      { from: '2026-07-30T09:00:00.000Z', to: '2026-07-30T11:00:00.000Z' },
      { dbPath },
    );
    throw new Error('Expected provider quota history to be unavailable.');
  } catch (error) {
    expect(error).toBeInstanceOf(Error);
    expect(error instanceof Error ? error.message : '').toBe('Provider quota history is unavailable.');
    expect(error instanceof Error ? error.message : '').not.toContain(root);
  }
  expect(await Bun.file(dbPath).exists()).toBe(false);
});

test('the direct reader validates its input before cancellation and store access', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'web-quota-invalid-'));
  roots.push(root);
  const dbPath = path.join(root, 'missing.sqlite');
  const range = { from: observation.observedAt, to: observation.observedAt };
  const signal = AbortSignal.abort();
  for (const invalid of [
    { ...range, to: 'invalid' },
    { ...range, maximumPoints: 1.5 },
  ]) {
    await expect(getProviderQuotaHistoryForServer(invalid, { dbPath, signal })).rejects.toMatchObject({
      name: 'ProviderQuotaValidationError',
    });
  }
  await expect(getProviderQuotaHistoryForServer(range, { dbPath, signal })).rejects.toMatchObject({
    name: 'AbortError',
  });
  expect(await Bun.file(dbPath).exists()).toBe(false);
});

test('filters a quota stream before sampling it and keeps its pre-range anchor', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'web-quota-stream-'));
  roots.push(root);
  const dbPath = path.join(root, 'usage.sqlite');
  const stream = [25, 30, 35, 40].map((usedPercent, minute) => ({
    ...observation,
    observedAt: new Date(Date.parse(observation.observedAt) + minute * 60_000).toISOString(),
    windows: observation.windows.map((window) => ({ ...window, remainingPercent: 100 - usedPercent, usedPercent })),
  }));
  const items = [...stream, { ...observation, providerKey: 'other' }, { ...observation, machineId: 'other' }];
  await Effect.runPromise(
    importProviderQuotaBatch({
      checkpointUpdates: [],
      dbPath,
      items: items.map((item, index) => ({ observation: item, sourceEventKey: `sample-${index}` })),
    }),
  );

  const request = {
    from: '2026-07-30T10:01:00.000Z',
    machineId: ' machine-a ',
    providerKey: ' codex ',
    to: '2026-07-30T10:03:00.000Z',
  };
  const history = await getProviderQuotaHistoryForServer(request, { dbPath });
  expect(history.points.map(({ usedPercent }) => usedPercent)).toEqual([25, 30, 35, 40]);
  expect(history.latest).toMatchObject([{ key: 'codex', machineId: 'machine-a' }]);
  const sampled = await getProviderQuotaHistoryForServer(
    { ...request, from: observation.observedAt, maximumPoints: 2 },
    { dbPath },
  );
  expect(sampled.points.map(({ usedPercent }) => usedPercent)).toEqual([25, 40]);
  expect(sampled.coverage).toMatchObject([{ pointCount: 4 }]);
  expect(sampled.truncated).toBe(true);
  expect(sampled.skipped).toBe(0);
  const empty = await getProviderQuotaHistoryForServer({ ...request, providerKey: 'missing' }, { dbPath });
  expect(empty).toMatchObject({ coverage: [], latest: [], points: [], skipped: 0, truncated: false });
});
