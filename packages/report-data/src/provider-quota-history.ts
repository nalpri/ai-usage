import {
  downsampleProviderQuotaHistoryPoints,
  type ProviderQuotaCoverage,
  type ProviderQuotaHistoryPoint,
  type ProviderQuotaHistoryRequest,
  type ProviderQuotaHistoryResult,
  parseProviderQuotaHistoryRequest,
  projectLatestProviderQuotaObservation,
} from '@ai-usage/report-core/provider-quota';
import type { ProviderStatus } from '@ai-usage/report-core/provider-status';
import {
  queryLatestLocalProviderQuotaObservations,
  queryLatestProviderQuotaObservations,
  queryProviderQuotaObservations,
  type StoredProviderQuotaObservation,
  type UsageStoreError,
} from '@ai-usage/usage-store/reader';
import { Effect } from 'effect';

export interface QueryProviderQuotaHistoryInput extends ProviderQuotaHistoryRequest {
  readonly dbPath: string;
  readonly now?: () => Date;
}

export interface QueryCurrentProviderQuotaHeadsInput {
  readonly dbPath: string;
  /** `local` is the store's own machine, `all` every machine, `{ id }` one named machine. */
  readonly machine: 'all' | 'local' | { readonly id: string };
  readonly maximumObservations?: number;
  readonly providerKey?: string;
}

export interface CurrentProviderQuotaHeads {
  readonly heads: ProviderStatus[];
  /** Head rows that no longer parse; a caller that reports partial reads must keep this count. */
  readonly skipped: number;
}

/**
 * The one read of the current quota heads outside the engine: the latest stored observation per
 * provider stream, projected to a provider status dated by its last confirmation.
 */
export const queryCurrentProviderQuotaHeads = (
  input: QueryCurrentProviderQuotaHeadsInput,
): Effect.Effect<CurrentProviderQuotaHeads, UsageStoreError> => {
  const bounds = {
    dbPath: input.dbPath,
    ...(input.maximumObservations === undefined ? {} : { maximumObservations: input.maximumObservations }),
    ...(input.providerKey === undefined ? {} : { providerKey: input.providerKey }),
  };
  const read =
    input.machine === 'local'
      ? queryLatestLocalProviderQuotaObservations(bounds)
      : queryLatestProviderQuotaObservations({
          ...bounds,
          ...(input.machine === 'all' ? {} : { machineId: input.machine.id }),
        });
  return Effect.map(read, (latest) => ({
    heads: latest.observations.map(projectLatestProviderQuotaObservation),
    skipped: latest.skipped,
  }));
};

/** One point per limit window of each stored observation: the shape the web drawer and the CLI trend read. */
export const flattenProviderQuotaHistoryPoints = (
  observations: readonly Pick<StoredProviderQuotaObservation, 'firstObservedAt' | 'lastObservedAt' | 'observation'>[],
): ProviderQuotaHistoryPoint[] =>
  observations.flatMap(({ firstObservedAt, lastObservedAt, observation }) =>
    observation.windows.map((window) => ({
      accountScope: observation.accountScope,
      blocked: window.blocked,
      firstObservedAt,
      group: window.group,
      lastObservedAt,
      limitSeconds: window.limitSeconds,
      machineId: observation.machineId,
      machineLabel: observation.machineLabel,
      providerKey: observation.providerKey,
      providerLabel: observation.providerLabel,
      resetAt: window.resetsAt,
      source: observation.source,
      usedPercent: window.usedPercent,
      windowId: window.id,
      windowLabel: window.label,
    })),
  );

const coverageForPoints = (points: ProviderQuotaHistoryPoint[]): ProviderQuotaCoverage[] => {
  const groups = new Map<string, ProviderQuotaHistoryPoint[]>();
  for (const point of points) {
    const key = `${point.providerKey}|${point.machineId}|${point.accountScope ?? ''}|${point.source.key}|${point.windowId}`;
    const rows = groups.getOrInsertComputed(key, () => []);
    rows.push(point);
  }
  return [...groups.values()].map((rows) => {
    rows.sort((left, right) => left.firstObservedAt.localeCompare(right.firstObservedAt));
    const first = rows[0];
    const last = rows.at(-1);
    if (!(first && last)) {
      throw new Error('Provider quota coverage group is empty.');
    }
    let largestGapMs = 0;
    for (let index = 1; index < rows.length; index++) {
      const previous = rows[index - 1];
      const current = rows[index];
      if (previous && current) {
        largestGapMs = Math.max(
          largestGapMs,
          Date.parse(current.firstObservedAt) - Date.parse(previous.lastObservedAt),
        );
      }
    }
    return {
      accountScope: first.accountScope,
      firstObservedAt: first.firstObservedAt,
      lastObservedAt: last.lastObservedAt,
      largestGapMs,
      machineId: first.machineId,
      pointCount: rows.length,
      providerKey: first.providerKey,
      sourceConfidence: first.source.confidence,
      sourceKey: first.source.key,
      windowId: first.windowId,
    };
  });
};

export const queryProviderQuotaHistory = (
  input: QueryProviderQuotaHistoryInput,
): Effect.Effect<ProviderQuotaHistoryResult, UsageStoreError> =>
  Effect.gen(function* () {
    const request = parseProviderQuotaHistoryRequest({
      from: input.from,
      ...(input.machineId === undefined ? {} : { machineId: input.machineId }),
      ...(input.maximumPoints === undefined ? {} : { maximumPoints: input.maximumPoints }),
      ...(input.providerKey === undefined ? {} : { providerKey: input.providerKey }),
      to: input.to,
    });
    const stored = yield* queryProviderQuotaObservations({
      dbPath: input.dbPath,
      from: request.from,
      ...(request.machineId === undefined ? {} : { machineId: request.machineId }),
      maximumObservations: (request.maximumPoints ?? 1000) * 4,
      ...(request.providerKey === undefined ? {} : { providerKey: request.providerKey }),
      to: request.to,
    });
    const points = flattenProviderQuotaHistoryPoints(stored.observations);
    const reduced = downsampleProviderQuotaHistoryPoints(points, request.maximumPoints ?? 1000);
    const latest = yield* queryCurrentProviderQuotaHeads({
      dbPath: input.dbPath,
      machine: request.machineId === undefined ? 'all' : { id: request.machineId },
      ...(request.providerKey === undefined ? {} : { providerKey: request.providerKey }),
    });
    return {
      coverage: coverageForPoints(points),
      generatedAt: (input.now?.() ?? new Date()).toISOString(),
      latest: latest.heads,
      points: reduced.points,
      skipped: stored.skipped + latest.skipped,
      truncated: stored.truncated || reduced.truncated,
    };
  });
