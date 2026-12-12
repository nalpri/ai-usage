import { querySessionRowsBySourceSessionIds, usageStoreErrorReasonFrom } from '@ai-usage/usage-store/reader';
import { Effect } from 'effect';

/**
 * Native session ids of launched executors → served Session row ids, for the "Open session detail"
 * link that review attempts and delegation jobs both show. The worker reports its own harness
 * session id at launch; the report holds a row for it once a collection has read that session into
 * the current served revision. Shared by `work-attempts.server.ts` and `delegation.server.ts`.
 */

/** The executor harnesses that launch a worker session the report can collect. */
export type ExecutorHarnessForRows = 'claude-code' | 'codex';

/** The harness key a launched executor's own session is collected under. */
export const COLLECTED_HARNESS_KEY: Readonly<Record<ExecutorHarnessForRows, 'claude' | 'codex'>> = {
  'claude-code': 'claude',
  codex: 'codex',
};

/** Native session ids → served Session row ids at the current revision, for one machine and harness. */
export type ResolveSessionRows = (input: {
  readonly harnessKey: string;
  readonly machineId: string;
  readonly sourceSessionIds: readonly string[];
}) => Promise<ReadonlyMap<string, string>>;

export interface NativeSessionItem {
  readonly executorHarness: ExecutorHarnessForRows | null;
  readonly machineId: string;
  readonly nativeSessionId: string | null;
}

/**
 * The served Session row id per item index; `null` when the item has no harness or session id, or
 * when no row is served for it. One `resolve` call per `(machineId, harnessKey)` group; a failure of
 * `resolve` propagates to the caller, which classifies it.
 */
export const resolveNativeSessionRowIds = async (
  items: readonly NativeSessionItem[],
  resolve: ResolveSessionRows,
): Promise<readonly (string | null)[]> => {
  const targets = items.map((item) => {
    if (item.executorHarness === null || item.nativeSessionId === null) {
      return null;
    }
    const harnessKey = COLLECTED_HARNESS_KEY[item.executorHarness];
    return {
      group: JSON.stringify([item.machineId, harnessKey]),
      harnessKey,
      machineId: item.machineId,
      sourceSessionId: item.nativeSessionId,
    };
  });
  const groups = new Map<string, { harnessKey: string; machineId: string; sourceSessionIds: Set<string> }>();
  for (const target of targets) {
    if (target !== null) {
      const group = groups.get(target.group) ?? {
        harnessKey: target.harnessKey,
        machineId: target.machineId,
        sourceSessionIds: new Set<string>(),
      };
      group.sourceSessionIds.add(target.sourceSessionId);
      groups.set(target.group, group);
    }
  }
  const resolved = new Map<string, ReadonlyMap<string, string>>();
  for (const [key, group] of groups) {
    resolved.set(
      key,
      await resolve({
        harnessKey: group.harnessKey,
        machineId: group.machineId,
        sourceSessionIds: [...group.sourceSessionIds],
      }),
    );
  }
  return targets.map((target) =>
    target === null ? null : (resolved.get(target.group)?.get(target.sourceSessionId) ?? null),
  );
};

/**
 * The store-backed resolver: reads the current complete served revision through a query-only
 * connection. No store yet, or no served revision, resolves nothing; every other store failure is
 * thrown for the caller to classify.
 */
export const createResolveSessionRows =
  (databasePath: string): ResolveSessionRows =>
  async (input) => {
    if (input.sourceSessionIds.length === 0) {
      return new Map();
    }
    const outcome = await Effect.runPromise(
      Effect.result(querySessionRowsBySourceSessionIds({ dbPath: databasePath, ...input })),
    );
    if (outcome._tag === 'Success') {
      return new Map(outcome.success.rows.map((row) => [row.sourceSessionId, row.rowId] as const));
    }
    if (usageStoreErrorReasonFrom(outcome.failure) === 'store-missing') {
      return new Map();
    }
    throw outcome.failure;
  };
