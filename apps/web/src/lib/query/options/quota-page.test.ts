import { expect, test } from 'bun:test';
import type {
  ProviderQuotaHistoryPoint,
  ProviderQuotaHistoryRequest,
  ProviderQuotaHistoryResult,
} from '@ai-usage/report-core/provider-quota';
import { quotaBounds, readMachineSelection, readQuotaPeriod } from './quota-page';

const stamp = (n: number) => new Date(Date.UTC(2026, 6, 1) + n).toISOString();
const request: ProviderQuotaHistoryRequest = { providerKey: 'codex', from: stamp(0), to: stamp(120), maximumPoints: 2 };
const point = (at: number): ProviderQuotaHistoryPoint => ({
  accountScope: null,
  blocked: false,
  firstObservedAt: stamp(at),
  lastObservedAt: stamp(at),
  providerKey: 'codex',
  providerLabel: 'Codex',
  source: { key: 'test', mode: 'poll', confidence: 'authoritative' },
  group: 'weekly',
  windowId: 'test',
  windowLabel: 'Weekly',
  machineId: 'test',
  machineLabel: null,
  limitSeconds: 604_800,
  usedPercent: 0,
  resetAt: null,
});
const result = (times: number[], truncated = false): ProviderQuotaHistoryResult => ({
  coverage: [],
  generatedAt: stamp(120),
  latest: [],
  points: times.map(point),
  skipped: 0,
  truncated,
});
test('reads only selected machines before applying point and error budgets', async () => {
  const calls: string[] = [];
  const read = await readMachineSelection(
    {
      getProviderQuotaHistory: (input) => {
        calls.push(input.machineId ?? 'global');
        return Promise.resolve(
          input.machineId
            ? { ...result([]), points: [{ ...point(10), machineId: input.machineId }] }
            : { ...result([], true), skipped: 2 },
        );
      },
    },
    request,
    ['b', 'a', 'b'],
    new AbortController().signal,
  );
  expect(calls).toEqual(['a', 'b']);
  expect(read.points.map((p) => p.machineId)).toEqual(['a', 'b']);
  expect(read.skipped).toBe(0);
  expect(read.truncated).toBe(false);
});
test('uses the report calendar, including open and custom bounds', () => {
  const now = new Date(2026, 6, 15, 12);
  expect(quotaBounds({ mode: 'all' }, now)).toEqual({ from: new Date(0).toISOString(), to: now.toISOString() });
  expect(quotaBounds({ mode: '90d' }, now).from).toBe(new Date(2026, 3, 16).toISOString());
  expect(quotaBounds({ mode: 'today' }, now).from).toBe(new Date(2026, 6, 15).toISOString());
  expect(quotaBounds({ mode: 'custom', to: '2025-05-07' }, now).to).toBe(
    new Date(2025, 4, 7, 23, 59, 59, 999).toISOString(),
  );
});
test('splits all time around populated dates instead of empty decades', async () => {
  const seen: ProviderQuotaHistoryRequest[] = [];
  const data = await readQuotaPeriod(
    {
      getProviderQuotaHistory: (input) => {
        seen.push(input);
        if (seen.length === 1) {
          return Promise.resolve(result([60, 119], true));
        }
        return Promise.resolve(result(seen.length === 2 ? [60, 70] : [70, 115, 119]));
      },
    },
    { ...request, from: new Date(0).toISOString() },
    new AbortController().signal,
  );
  expect(seen[1]?.to).toBe(stamp(90));
  expect(data.points.map((p) => p.firstObservedAt)).toEqual([60, 70, 115, 119].map(stamp));
});
test('recovers dense provider history, removing only the internal anchor', async () => {
  const requests: ProviderQuotaHistoryRequest[] = [];
  const read = await readQuotaPeriod(
    {
      getProviderQuotaHistory: (input) => {
        requests.push(input);
        if (input.to === stamp(60)) {
          return Promise.resolve(result([-1, 60]));
        }
        if (input.from === stamp(61)) {
          return Promise.resolve(result([60, 61, 119]));
        }
        return Promise.resolve(result([60, 119], true));
      },
    },
    request,
    new AbortController().signal,
  );
  expect(read.points.map((p) => p.firstObservedAt)).toEqual([-1, 60, 61, 119].map(stamp));
  expect(requests).toHaveLength(3);
  expect(requests.every((r) => r.providerKey === 'codex')).toBe(true);
  expect(read.truncated).toBe(false);
});
test('bounds a permanently truncated read and preserves cancellation', async () => {
  let count = 0;
  const controller = new AbortController();
  const client = {
    getProviderQuotaHistory: () => {
      count++;
      return Promise.resolve(result([5], true));
    },
  };
  const data = await readQuotaPeriod(client, request, controller.signal);
  expect(data.truncated).toBe(true);
  expect(count).toBe(31);
  controller.abort();
  await expect(readQuotaPeriod(client, request, controller.signal)).rejects.toThrow();
  expect(count).toBe(31);
});
