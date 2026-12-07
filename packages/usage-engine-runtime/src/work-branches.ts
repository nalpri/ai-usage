import { readLocalDefaultBranch, readSshHostAliases } from '@ai-usage/local-machine/local-git';
import type { AiUsageConfig } from '@ai-usage/report-core/project-alias';
import {
  type ReconcileWorkBranchesResult,
  reconcileWorkBranches,
  type UsageStoreError,
  type UsageStoreWriteTarget,
} from '@ai-usage/usage-store/writer';
import type { Effect } from 'effect';

/**
 * Branch evidence (ADR 0081) with this machine's facts: `~/.ssh/config` host aliases (the config
 * may add or override some), the configured shared branches and each clone's `origin/HEAD`. The
 * store is a path (one writer connection) or the write unit of a source run.
 */
export const reconcileWorkBranchesFromHome = (
  input: {
    readonly config: AiUsageConfig;
    readonly home: string;
    readonly machineId: string;
    readonly now: Date;
  } & (
    | { readonly dbPath: string; readonly store?: never }
    | { readonly dbPath?: never; readonly store: UsageStoreWriteTarget }
  ),
): Effect.Effect<ReconcileWorkBranchesResult, UsageStoreError> =>
  reconcileWorkBranches({
    ...(input.store === undefined ? { dbPath: input.dbPath } : { store: input.store }),
    defaultBranchOf: readLocalDefaultBranch,
    hostAliases: { ...readSshHostAliases(input.home), ...input.config.github?.hostAliases },
    machineId: input.machineId,
    now: input.now.toISOString(),
    sharedBranches: input.config.github?.sharedBranches ?? [],
  });
