import { backupUsageStore } from '@ai-usage/usage-engine-runtime/recovery';
import { UsageStoreError } from '@ai-usage/usage-store/reader';
import { Effect } from 'effect';
import type { UsageEngineBackupReport, UsageEngineProcessPaths } from './process';

/**
 * The engine's `backup --to <directory>` mode (ADR 0094): a store backup taken while the engine runs or is
 * stopped. It opens the store read-only and never takes the writer lease. A typed store failure is reported
 * by its reason only; anything else is a defect and fails the process.
 */
export const backupUsageEngineStore = async (
  paths: UsageEngineProcessPaths,
  directory: string,
): Promise<UsageEngineBackupReport> => {
  try {
    const { file, manifest } = await Effect.runPromise(
      backupUsageStore({ dbPath: paths.databasePath, directory, kind: 'manual' }),
    );
    return { file, manifest, ok: true };
  } catch (error) {
    if (error instanceof UsageStoreError) {
      return { ok: false, reason: error.reason };
    }
    throw error;
  }
};
