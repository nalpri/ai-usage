import { expect, test } from 'bun:test';
import {
  createE2EProviderQuotaHistoryFixture,
  E2E_PROVIDER_QUOTA_FIXTURE_POINT_COUNT,
} from '../lib/features/report/composition/provider-quota-e2e-fixture';
import { resolveProviderQuotaHistoryForServer } from './provider-quota-resolver.server';

const request = {
  from: '2026-07-15T08:00:00.000Z',
  to: '2026-07-15T11:00:00.000Z',
} as const;

test('serves fresh in-memory quota fixtures in E2E without loading the live SQLite reader', async () => {
  let liveLoads = 0;
  const loadLive = () => {
    liveLoads += 1;
    return Promise.reject(new Error('The live quota reader must stay isolated.'));
  };

  const first = await resolveProviderQuotaHistoryForServer(request, 'e2e', loadLive);
  const second = await resolveProviderQuotaHistoryForServer(request, 'e2e', loadLive);

  expect(first.points).toHaveLength(E2E_PROVIDER_QUOTA_FIXTURE_POINT_COUNT);
  expect(new Set(first.points.map(({ providerKey }) => providerKey))).toEqual(
    new Set(['claude', 'codex', 'older-provider']),
  );
  expect(first).not.toBe(second);
  expect(first.points).not.toBe(second.points);
  expect(liveLoads).toBe(0);
});

test('rejects demo quota reads before loading the live adapter', async () => {
  let liveLoads = 0;

  await expect(
    resolveProviderQuotaHistoryForServer(request, 'demo', () => {
      liveLoads += 1;
      return Promise.reject(new Error('Unexpected live reader load.'));
    }),
  ).rejects.toBeInstanceOf(Response);
  expect(liveLoads).toBe(0);
});

test('delegates validated live quota requests to the query-only adapter', async () => {
  let received: unknown;
  const fixture = createE2EProviderQuotaHistoryFixture();
  const input = { ...request, machineId: ' machine-a ', providerKey: ' codex ' };
  const pending = resolveProviderQuotaHistoryForServer(input, 'live', () =>
    Promise.resolve((value) => {
      received = value;
      return Promise.resolve(fixture);
    }),
  );

  input.machineId = 'changed';
  expect(await pending).toBe(fixture);
  expect(received).toEqual({ ...request, machineId: 'machine-a', providerKey: 'codex', maximumPoints: 1000 });
});

test('validates every mode before loading a reader, unless the resolver was already cancelled', async () => {
  let loads = 0;
  const unavailable = () => {
    loads += 1;
    return Promise.reject(new Error('Live reader unavailable'));
  };
  const reversed = { from: request.to, to: request.from };
  for (const mode of ['live', 'demo', 'e2e'] as const) {
    await expect(resolveProviderQuotaHistoryForServer(reversed, mode, unavailable)).rejects.toMatchObject({
      name: 'ProviderQuotaValidationError',
      message: 'Quota history from must not be after to',
    });
    await expect(
      resolveProviderQuotaHistoryForServer(reversed, mode, unavailable, { signal: AbortSignal.abort() }),
    ).rejects.toMatchObject({ name: 'AbortError' });
  }
  expect(loads).toBe(0);
  await expect(resolveProviderQuotaHistoryForServer(request, 'live', unavailable)).rejects.toThrow(
    'Live reader unavailable',
  );
  expect(loads).toBe(1);
});

test('rejects a live answer cancelled while the reader is running', async () => {
  const controller = new AbortController();
  await expect(
    resolveProviderQuotaHistoryForServer(
      request,
      'live',
      () =>
        Promise.resolve((_value, options) => {
          expect(options?.signal).toBe(controller.signal);
          controller.abort();
          return Promise.resolve(createE2EProviderQuotaHistoryFixture());
        }),
      { signal: controller.signal },
    ),
  ).rejects.toMatchObject({ name: 'AbortError' });
});
