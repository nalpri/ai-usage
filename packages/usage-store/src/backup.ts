import type { Stats } from 'node:fs';
import fs from 'node:fs';
import { isRecord } from '@ai-usage/report-core/datasets';
import { Effect } from 'effect';
import {
  BackupDestinationError,
  isCurrentUser,
  isRealDirectory,
  PRIVATE_DIRECTORY_MODE,
  storeKeyOf,
  type UsageStoreBackupResult,
  writeVerifiedCopy,
} from './backup-copy';
import { withUsageStoreBackupSource } from './connections';
import { UsageStoreError, usageStoreError, usageStoreReadError } from './errors';
import { syncParentsOfCreatedBackupDirectories } from './private-storage';

interface BackupUsageStoreInput {
  readonly dbPath: string;
  /** Absent: created owner-only. Present: a real directory owned by the current user and owner-only. */
  readonly directory: string;
  readonly kind: 'manual';
  /** Creation time recorded in the manifest and the file name. Defaults to the current time. */
  readonly now?: Date;
}

const isOwnerOnlyDirectory = (stat: Stats): boolean => stat.mode % 0o1_0000 === PRIVATE_DIRECTORY_MODE;

const prepareManualBackupDirectory = (directory: string): void => {
  const stat = fs.lstatSync(directory, { throwIfNoEntry: false });
  if (stat === undefined) {
    const firstCreated = fs.mkdirSync(directory, { mode: PRIVATE_DIRECTORY_MODE, recursive: true });
    if (process.platform !== 'win32') {
      fs.chmodSync(directory, PRIVATE_DIRECTORY_MODE);
    }
    if (firstCreated !== undefined) {
      syncParentsOfCreatedBackupDirectories(firstCreated, directory);
    }
    return;
  }
  if (!isRealDirectory(stat)) {
    throw new BackupDestinationError('The backup destination is not a directory.');
  }
  if (process.platform !== 'win32' && !(isCurrentUser(stat) && isOwnerOnlyDirectory(stat))) {
    throw new BackupDestinationError('The backup destination must be owned by the current user and owner-only.');
  }
};

const nodeFileSystemErrorCode = /^E[A-Z]+$/;

// File-system failures are storage failures whatever their message says: the read classifier matches words
// such as "locked" in a message, and a file-system message carries the path.
const backupFailure = (dbPath: string, cause: unknown): UsageStoreError => {
  if (cause instanceof UsageStoreError) {
    return cause;
  }
  if (cause instanceof BackupDestinationError) {
    return usageStoreError('backupUsageStore', dbPath, cause, 'invalid-input');
  }
  if (isRecord(cause) && typeof cause.code === 'string' && nodeFileSystemErrorCode.test(cause.code)) {
    return usageStoreError('backupUsageStore', dbPath, cause, 'storage-failure');
  }
  return usageStoreReadError('backupUsageStore', dbPath, cause);
};

/**
 * Takes a store backup into `directory` while the engine runs or is stopped. The source is opened read-only
 * at any schema version and the writer lease is never taken, so it cannot contend with a running engine.
 * The copy is checked with `PRAGMA integrity_check` before its manifest is written.
 */
export const backupUsageStore = (
  input: BackupUsageStoreInput,
): Effect.Effect<UsageStoreBackupResult, UsageStoreError> =>
  Effect.try({
    try: () => {
      if (fs.lstatSync(input.dbPath, { throwIfNoEntry: false }) === undefined) {
        throw usageStoreError('backupUsageStore', input.dbPath, 'Usage store does not exist', 'store-missing');
      }
      prepareManualBackupDirectory(input.directory);
    },
    catch: (cause) => backupFailure(input.dbPath, cause),
  }).pipe(
    Effect.flatMap(() =>
      withUsageStoreBackupSource(input.dbPath, (db) =>
        Effect.try({
          try: () =>
            writeVerifiedCopy(db, {
              directory: input.directory,
              kind: input.kind,
              now: input.now ?? new Date(),
              storeKey: storeKeyOf(input.dbPath),
              verification: 'integrity_check',
            }),
          catch: (cause) => backupFailure(input.dbPath, cause),
        }),
      ),
    ),
  );
