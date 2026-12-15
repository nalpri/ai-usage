import type { ProviderQuotaHistoryRequest, ProviderQuotaHistoryResult } from '@ai-usage/report-core/provider-quota';
import type { WebContractClient } from '@ai-usage/web-contract';
import { queryOptions } from '@tanstack/svelte-query';
import { rangeBounds } from '../../features/report/range/report-range-model';
import {
  type DashboardDateRangeSearch,
  serializeDashboardDateRange,
} from '../../foundation/dashboard/dashboard-search';
import { collectionSwrKey, finiteSwrKey } from '../keys';
import { webQueryPolicies } from '../policies';
import type { QuotaQueryClient } from './quota';

// A single dense region may need more than four levels. Limit the total
// amount of work to the initial request plus 15 pairs of child reads.
const MAX_SPLITS = 15;
const MAX_DEPTH = 8;
const EPOCH = new Date(0).toISOString();

export function quotaBounds(range: DashboardDateRangeSearch, now: Date) {
  const bounds = rangeBounds(range, now);
  const from = bounds.from?.getTime() ?? 0;
  const stop = bounds.to?.getTime() ?? now.getTime();
  const to = Math.max(from + 1, Math.min(stop, now.getTime()));
  return { from: new Date(from).toISOString(), to: new Date(to).toISOString() };
}

// Re-read only overflowing intervals, keeping the original account scope. Each child also
// carries the last observation before its lower bound. Discard those duplicate anchors.
export async function readQuotaPeriod(
  client: QuotaQueryClient,
  request: ProviderQuotaHistoryRequest,
  signal: AbortSignal,
): Promise<ProviderQuotaHistoryResult> {
  return await readInterval(client, request, signal, { remaining: MAX_SPLITS }, 0);
}

async function readInterval(
  client: QuotaQueryClient,
  request: ProviderQuotaHistoryRequest,
  signal: AbortSignal,
  budget: { remaining: number },
  depth: number,
): Promise<ProviderQuotaHistoryResult> {
  signal.throwIfAborted();
  const result = await client.getProviderQuotaHistory(request, { signal });
  if (!result.truncated || depth >= MAX_DEPTH || !budget.remaining) {
    return result;
  }
  // The first bounded read preserves the oldest observation. With an open start,
  // split the populated span instead of spending the budget on empty decades.
  const first = request.from === EPOCH ? result.points[0]?.firstObservedAt : undefined;
  const start = first && first < request.to ? first : request.from;
  const middle = Math.floor((Date.parse(start) + Date.parse(request.to)) / 2);
  if (middle >= Date.parse(request.to)) {
    return result;
  }
  budget.remaining--;
  const left = await readInterval(
    client,
    { ...request, to: new Date(middle).toISOString() },
    signal,
    budget,
    depth + 1,
  );
  const right = await readInterval(
    client,
    { ...request, from: new Date(middle + 1).toISOString() },
    signal,
    budget,
    depth + 1,
  );
  return {
    ...result,
    latest: right.latest,
    generatedAt: right.generatedAt,
    points: left.points.concat(right.points.filter((point) => Date.parse(point.firstObservedAt) > middle)),
    skipped: Math.max(result.skipped, left.skipped, right.skipped),
    truncated: left.truncated || right.truncated,
  };
}

// The storage contract scopes a scan to one machine. Never spend the budget
// of selected machines on omitted ones, including their skipped-row counters.
export async function readMachineSelection(
  client: QuotaQueryClient,
  request: ProviderQuotaHistoryRequest,
  machines: readonly string[],
  signal: AbortSignal,
) {
  const selected = [...new Set(machines)].sort();
  if (!selected.length) {
    return await readQuotaPeriod(client, request, signal);
  }
  const budget = { remaining: MAX_SPLITS };
  const readings: ProviderQuotaHistoryResult[] = [];
  for (const machineId of selected) {
    const data = await readInterval(client, { ...request, machineId }, signal, budget, 0);
    readings.push(data);
  }
  return {
    generatedAt: readings.at(-1)!.generatedAt,
    latest: readings.flatMap((r) => r.latest),
    points: readings.flatMap((r) => r.points),
    coverage: readings.flatMap((r) => r.coverage),
    skipped: readings.reduce((total, r) => total + r.skipped, 0),
    truncated: readings.some((r) => r.truncated),
  };
}

export const quotaPageOptions = (
  client: QuotaQueryClient,
  providerKey: string,
  range: DashboardDateRangeSearch,
  machines: readonly string[],
  enabled: boolean,
) =>
  queryOptions({
    ...webQueryPolicies.collectionFactsSwr,
    enabled,
    queryKey: collectionSwrKey(
      'quota',
      'page',
      providerKey,
      serializeDashboardDateRange(range),
      JSON.stringify(machines.toSorted()),
    ),
    queryFn: ({ signal }) => {
      const bounds = quotaBounds(range, new Date());
      return readMachineSelection(
        client,
        {
          ...bounds,
          providerKey,
          maximumPoints: 2000,
        },
        machines,
        signal,
      );
    },
  });

export const announcementOptions = (rpc: WebContractClient | undefined, enabled: boolean) =>
  queryOptions({
    ...webQueryPolicies.finiteSwr,
    enabled,
    queryKey: finiteSwrKey('quota', 'announcements'),
    queryFn: ({ signal }) => {
      if (!rpc) {
        throw new Error('The shared browser RPC context is unavailable.');
      }
      return rpc.quota.announcements({}, { signal });
    },
  });
