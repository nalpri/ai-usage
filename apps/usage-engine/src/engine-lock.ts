import { randomUUID } from 'node:crypto';
import type { Stats } from 'node:fs';
import { link, lstat, open, unlink } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parseUsageEngineInstanceId, type UsageEngineInstanceId } from '@ai-usage/usage-engine-control';
import {
  errorHasCode,
  type FileIdentity,
  hasCurrentOwner,
  isOwnerOnly,
  readProcessStartTimeTicks as processStartTimeTicks,
  sameFileIdentity as sameIdentity,
} from '@ai-usage/usage-engine-control/node';
import { listRecoveryClaims, rollBackRecoveryClaim } from './engine-lock-claims';
import {
  type AcquisitionIntent,
  assertStateDirectoryUnchanged,
  createAcquisitionIntent,
  DATABASE_DIRECTORY_UNPREPARED,
  ensurePrivateStateDirectory,
  LOCK_ACQUISITION_ATTEMPTS,
  LOCK_FILE_SUFFIX,
  LOCK_METADATA_VERSION,
  LOCK_RECOVERY_POLL_MS,
  type LockFile,
  listAcquisitionIntents,
  MAX_LOCK_METADATA_BYTES,
  RENDEZVOUS_FILE_NAME,
  type RecoveryClaim,
  type RecoveryClaimStep,
  type RecoveryClaimStepHook,
  type RecoveryOwner,
  removeLockIfUnchanged,
  removePrivateFileIfUnchanged,
  resolveDatabaseLockTarget,
  scavengeAbandonedAcquisitionIntents,
  UnprovenPublishedLockRollbackError,
  type UsageEngineLockMetadata,
  type ValidatedStateDirectory,
} from './engine-lock-files';
import {
  inspectExistingLock,
  lockOwnerIsLive,
  recoverStaleLock,
  scavengeAbandonedLockTemporaryFiles,
} from './engine-lock-recovery';

export { UsageEngineWriterLockContendedError } from './engine-lock-files';

export interface UsageEngineLock {
  readonly path: string;
  readonly release: () => Promise<void>;
}

export interface AcquireUsageEngineLockOptions {
  /** @internal Step seam after the lock temporary file scavenger listed a temporary file, before it inspects it. */
  readonly afterLockTemporaryListed?: (temporaryPath: string) => Promise<void>;
  /** @internal Fault injection after a missing replacement final is proven. */
  readonly afterPublishedLockRollbackAbsent?: (lockPath: string) => Promise<void>;
  /** @internal Fault injection after the replacement final is linked. */
  readonly afterRecoveredLockLinked?: (lockPath: string) => Promise<void>;
  /** @internal Fault injection after this acquisition created a store path directory, before its checks. */
  readonly afterStoreDirectoryCreated?: (directory: string) => Promise<void>;
  /**
   * @internal Step seam of the recovery claims: after this start created (`created`) or adopted (`adopted`) its own
   * claim, after a scan listed a claim and before it is inspected (`listed`), after a claim was opened and read,
   * before it is checked again (`opened`), after stale-lock recovery listed the claims, before it acts on them
   * (`surveyed`, with the lock path), and after this start's claim won the election or was adopted, before the other
   * starts' intents are drained (`elected`).
   */
  readonly atRecoveryClaimStep?: (step: RecoveryClaimStep, claimPath: string) => Promise<void>;
  /** @internal Fault injection between each directory this acquisition's own `mkdir` created and its record. */
  readonly beforeCreatedDirectoriesRecorded?: (directory: string) => Promise<void>;
  /** @internal Fault injection before replacement-final rollback inspection. */
  readonly beforePublishedLockRollbackInspection?: (lockPath: string) => Promise<void>;
  /** @internal Fault injection at the post-takeover crash boundary. */
  readonly beforeRecoveredLockPublication?: () => Promise<void>;
  readonly databasePath: string;
  readonly instanceId: string;
  readonly stateDirectory: string;
  /** @internal Replaces the directory fsync that makes the store directory's entry durable. */
  readonly syncDirectory?: (directory: string) => void;
}

export type UsageEngineLockInspection =
  | { readonly path: string; readonly state: 'absent' }
  | {
      readonly instanceId: UsageEngineInstanceId;
      readonly path: string;
      readonly pid: number;
      readonly state: 'live' | 'stale';
    }
  | { readonly path: string; readonly reason: string; readonly state: 'unsafe' };

interface PreparedLock {
  readonly file: LockFile;
  readonly identity: FileIdentity;
  readonly temporaryPath: string;
}

interface LockPublicationFaults {
  readonly afterLockTemporaryListed?: ((temporaryPath: string) => Promise<void>) | undefined;
  readonly afterPublishedLockRollbackAbsent?: ((lockPath: string) => Promise<void>) | undefined;
  readonly afterRecoveredLockLinked?: ((lockPath: string) => Promise<void>) | undefined;
  readonly atRecoveryClaimStep?: RecoveryClaimStepHook;
  readonly beforePublishedLockRollbackInspection?: ((lockPath: string) => Promise<void>) | undefined;
  readonly beforeRecoveredLockPublication?: (() => Promise<void>) | undefined;
}

const serializeLockMetadata = (lockPath: string, metadata: UsageEngineLockMetadata): string => {
  const serializedMetadata = `${JSON.stringify(metadata)}\n`;
  if (Buffer.byteLength(serializedMetadata, 'utf8') > MAX_LOCK_METADATA_BYTES) {
    throw new Error(`Usage engine lock metadata exceeds its byte limit: ${lockPath}`);
  }
  return serializedMetadata;
};

const prepareTemporaryLock = async (
  directory: ValidatedStateDirectory,
  serializedMetadata: string,
): Promise<PreparedLock> => {
  const temporaryPath = path.join(directory.path, `.ai-usage-engine-lock-${process.pid}-${randomUUID()}.tmp`);
  let file: LockFile | undefined;
  try {
    file = await open(temporaryPath, 'wx+', 0o600);
    await file.writeFile(serializedMetadata, 'utf8');
    await file.sync();
    const identity = await file.stat();
    if (
      !identity.isFile() ||
      identity.nlink !== 1 ||
      identity.size <= 0 ||
      identity.size > MAX_LOCK_METADATA_BYTES ||
      !hasCurrentOwner(identity.uid) ||
      !isOwnerOnly(identity.mode)
    ) {
      throw new Error(`Usage engine lock temporary file is unsafe: ${temporaryPath}`);
    }
    return { file, identity, temporaryPath };
  } catch (error) {
    await file?.close().catch(() => undefined);
    await unlink(temporaryPath).catch(() => undefined);
    throw error;
  }
};

const discardPreparedLock = async ({ file, temporaryPath }: PreparedLock): Promise<void> => {
  await file.close().catch(() => undefined);
  await unlink(temporaryPath).catch(() => undefined);
};

const validatePublishedLock = async (lockPath: string, prepared: PreparedLock): Promise<Stats> => {
  const finalIdentity = await lstat(lockPath);
  if (
    !finalIdentity.isFile() ||
    finalIdentity.isSymbolicLink() ||
    finalIdentity.nlink !== 1 ||
    !sameIdentity(prepared.identity, finalIdentity) ||
    !hasCurrentOwner(finalIdentity.uid) ||
    !isOwnerOnly(finalIdentity.mode)
  ) {
    throw new Error(`Usage engine lock changed during publication: ${lockPath}`);
  }
  return finalIdentity;
};

const rollBackPublishedLock = async (
  lockPath: string,
  identity: FileIdentity,
  error: unknown,
  faults: LockPublicationFaults,
): Promise<void> => {
  if (await removeLockIfUnchanged(lockPath, identity)) {
    return;
  }
  let unresolvedFinal: Stats | undefined;
  try {
    await faults.beforePublishedLockRollbackInspection?.(lockPath);
    unresolvedFinal = await lstat(lockPath);
  } catch (inspectionError) {
    if (!errorHasCode(inspectionError, 'ENOENT')) {
      throw new UnprovenPublishedLockRollbackError(
        [error, inspectionError],
        'Usage engine lock publication rollback could not be proven.',
      );
    }
  }
  if (unresolvedFinal) {
    throw new UnprovenPublishedLockRollbackError(
      [error, new Error(`Usage engine published lock changed before rollback: ${lockPath}`)],
      'Usage engine lock publication rollback could not be proven.',
    );
  }
  await faults.afterPublishedLockRollbackAbsent?.(lockPath);
};

const hasRecoveryClaims = async (
  lockPath: string,
  directory: ValidatedStateDirectory,
  databasePath: string,
  atStep: RecoveryClaimStepHook,
): Promise<boolean> => (await listRecoveryClaims(lockPath, directory, databasePath, atStep)).length > 0;

const recoverLockClaim = async (
  lockPath: string,
  directory: ValidatedStateDirectory,
  databasePath: string,
  ownIntent: AcquisitionIntent,
  atStep: RecoveryClaimStepHook,
): Promise<RecoveryClaim | undefined> =>
  await recoverStaleLock(lockPath, directory, databasePath, ownIntent.owner, ownIntent, atStep);

const publishLock = async (
  lockPath: string,
  directory: ValidatedStateDirectory,
  databasePath: string,
  metadata: UsageEngineLockMetadata,
  ownIntent: AcquisitionIntent,
  faults: LockPublicationFaults,
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: legacy, plan 127
): Promise<{ readonly file: LockFile; readonly identity: FileIdentity }> => {
  const serializedMetadata = serializeLockMetadata(lockPath, metadata);
  await scavengeAbandonedLockTemporaryFiles(directory, faults.afterLockTemporaryListed);
  await scavengeAbandonedAcquisitionIntents(lockPath, directory, ownIntent);
  let recoveryClaim: RecoveryClaim | undefined;
  try {
    for (let attempt = 0; attempt < LOCK_ACQUISITION_ATTEMPTS; attempt += 1) {
      await assertStateDirectoryUnchanged(directory);
      if (!recoveryClaim && (await hasRecoveryClaims(lockPath, directory, databasePath, faults.atRecoveryClaimStep))) {
        recoveryClaim = await recoverLockClaim(
          lockPath,
          directory,
          databasePath,
          ownIntent,
          faults.atRecoveryClaimStep,
        );
        if (recoveryClaim) {
          await faults.beforeRecoveredLockPublication?.();
        }
        if (!recoveryClaim) {
          await Bun.sleep(LOCK_RECOVERY_POLL_MS);
          continue;
        }
      }
      const prepared = await prepareTemporaryLock(directory, serializedMetadata);
      let published = false;
      try {
        await assertStateDirectoryUnchanged(directory);
        if (
          !recoveryClaim &&
          (await hasRecoveryClaims(lockPath, directory, databasePath, faults.atRecoveryClaimStep))
        ) {
          await discardPreparedLock(prepared);
          recoveryClaim = await recoverLockClaim(
            lockPath,
            directory,
            databasePath,
            ownIntent,
            faults.atRecoveryClaimStep,
          );
          if (recoveryClaim) {
            await faults.beforeRecoveredLockPublication?.();
          }
          if (!recoveryClaim) {
            await Bun.sleep(LOCK_RECOVERY_POLL_MS);
          }
          continue;
        }
        await link(prepared.temporaryPath, lockPath);
        published = true;
        if (recoveryClaim) {
          await faults.afterRecoveredLockLinked?.(lockPath);
        }
        await unlink(prepared.temporaryPath).catch((error: unknown) => {
          if (!errorHasCode(error, 'ENOENT')) {
            throw error;
          }
        });
        const finalIdentity = await validatePublishedLock(lockPath, prepared);
        if (recoveryClaim && !(await removePrivateFileIfUnchanged(recoveryClaim.path, recoveryClaim.identity))) {
          throw new Error(`Usage engine lock recovery claim changed before completion: ${recoveryClaim.path}`);
        }
        return { file: prepared.file, identity: finalIdentity };
      } catch (error) {
        await discardPreparedLock(prepared);
        if (published) {
          await rollBackPublishedLock(lockPath, prepared.identity, error, faults);
        }
        if (!errorHasCode(error, 'EEXIST')) {
          throw error;
        }
        if (recoveryClaim) {
          if (!(await removePrivateFileIfUnchanged(recoveryClaim.path, recoveryClaim.identity))) {
            throw new Error(`Usage engine lock recovery claim changed after publication loss: ${recoveryClaim.path}`, {
              cause: error,
            });
          }
          recoveryClaim = undefined;
        }
        recoveryClaim = await recoverLockClaim(
          lockPath,
          directory,
          databasePath,
          ownIntent,
          faults.atRecoveryClaimStep,
        );
        if (recoveryClaim) {
          await faults.beforeRecoveredLockPublication?.();
        }
      }
    }
  } catch (error) {
    if (!recoveryClaim || error instanceof UnprovenPublishedLockRollbackError) {
      throw error;
    }
    try {
      await rollBackRecoveryClaim(lockPath, recoveryClaim);
    } catch (rollbackError) {
      throw new AggregateError([error, rollbackError], 'Usage engine recovered-lock publication rollback failed.');
    }
    throw error;
  }
  if (recoveryClaim) {
    await rollBackRecoveryClaim(lockPath, recoveryClaim);
  }
  throw new Error(`Usage engine lock changed repeatedly during acquisition: ${lockPath}`);
};

export const usageEngineLockPath = (databasePath: string): string => `${path.resolve(databasePath)}${LOCK_FILE_SUFFIX}`;

export const inspectUsageEngineLock = async (databasePathValue: string): Promise<UsageEngineLockInspection> => {
  let lockPath = usageEngineLockPath(databasePathValue);
  try {
    const target = await resolveDatabaseLockTarget(databasePathValue, undefined);
    if (!target) {
      return { path: lockPath, state: 'absent' };
    }
    lockPath = target.lockPath;
    const lockStats = await lstat(lockPath).catch((error: unknown) => {
      if (errorHasCode(error, 'ENOENT')) {
        return;
      }
      throw error;
    });
    const recoveryClaims = await listRecoveryClaims(lockPath, target.directory, target.databasePath);
    if (recoveryClaims.length > 0) {
      return {
        path: lockPath,
        reason: 'Usage engine lock recovery is in progress and was not mutated.',
        state: 'unsafe',
      };
    }
    if (!lockStats) {
      const acquisitionIntents = await listAcquisitionIntents(lockPath, target.directory);
      if (acquisitionIntents.length > 0) {
        return {
          path: lockPath,
          reason: 'Usage engine lock acquisition is in progress and was not mutated.',
          state: 'unsafe',
        };
      }
      return { path: lockPath, state: 'absent' };
    }
    const { metadata } = await inspectExistingLock(lockPath, target.directory, target.databasePath);
    return {
      instanceId: metadata.instanceId,
      path: lockPath,
      pid: metadata.pid,
      state: (await lockOwnerIsLive(metadata)) ? 'live' : 'stale',
    };
  } catch (error) {
    return {
      path: lockPath,
      reason: error instanceof Error ? error.message : 'Usage engine lock validation failed.',
      state: 'unsafe',
    };
  }
};

export const acquireUsageEngineLock = async ({
  afterLockTemporaryListed,
  afterRecoveredLockLinked,
  atRecoveryClaimStep,
  afterStoreDirectoryCreated,
  afterPublishedLockRollbackAbsent,
  beforeCreatedDirectoriesRecorded,
  beforeRecoveredLockPublication,
  beforePublishedLockRollbackInspection,
  databasePath: databasePathValue,
  instanceId: instanceIdValue,
  stateDirectory: stateDirectoryValue,
  syncDirectory,
}: AcquireUsageEngineLockOptions): Promise<UsageEngineLock> => {
  const instanceId = parseUsageEngineInstanceId(instanceIdValue);
  const target = await resolveDatabaseLockTarget(databasePathValue, {
    afterStoreDirectoryCreated,
    beforeCreatedDirectoriesRecorded,
    syncDirectory,
  });
  if (!target) {
    throw new Error(DATABASE_DIRECTORY_UNPREPARED);
  }
  const stateDirectory = await ensurePrivateStateDirectory(stateDirectoryValue);
  const lockPath = target.lockPath;
  const processStartTime = await processStartTimeTicks(process.pid);
  const recoveryOwner: RecoveryOwner = {
    createdAtMs: Date.now(),
    pid: process.pid,
    processStartTimeTicks: processStartTime,
  };
  const ownIntent = await createAcquisitionIntent(lockPath, target.directory, recoveryOwner);
  const metadata: UsageEngineLockMetadata = {
    createdAt: new Date().toISOString(),
    databasePath: target.databasePath,
    hostname: os.hostname(),
    instanceId,
    ownerId: randomUUID(),
    pid: process.pid,
    processStartTimeTicks: processStartTime,
    stateDirectory: stateDirectory.path,
    version: LOCK_METADATA_VERSION,
  };
  let acquired: Awaited<ReturnType<typeof publishLock>> | undefined;
  try {
    const [existingLock, existingRendezvous] = await Promise.all([
      lstat(lockPath).catch((error: unknown) => {
        if (errorHasCode(error, 'ENOENT')) {
          return;
        }
        throw error;
      }),
      lstat(path.join(stateDirectory.path, RENDEZVOUS_FILE_NAME)).catch((error: unknown) => {
        if (errorHasCode(error, 'ENOENT')) {
          return;
        }
        throw error;
      }),
    ]);
    if (!existingLock && existingRendezvous) {
      const claims = await listRecoveryClaims(lockPath, target.directory, target.databasePath);
      const rendezvousHasRecoveryOwner = claims.some((claim) => claim.metadata.stateDirectory === stateDirectory.path);
      if (!rendezvousHasRecoveryOwner) {
        throw new Error(`Usage engine orphan rendezvous was preserved: ${stateDirectory.path}`);
      }
    }
    acquired = await publishLock(lockPath, target.directory, target.databasePath, metadata, ownIntent, {
      afterLockTemporaryListed,
      afterPublishedLockRollbackAbsent,
      afterRecoveredLockLinked,
      atRecoveryClaimStep,
      beforePublishedLockRollbackInspection,
      beforeRecoveredLockPublication,
    });
  } catch (error) {
    if (!(await removePrivateFileIfUnchanged(ownIntent.path, ownIntent.identity))) {
      throw new AggregateError(
        [error, new Error(`Usage engine lock acquisition intent changed before cleanup: ${ownIntent.path}`)],
        'Usage engine lock acquisition and intent cleanup both failed.',
      );
    }
    throw error;
  }
  if (!(await removePrivateFileIfUnchanged(ownIntent.path, ownIntent.identity))) {
    await acquired.file.close().catch(() => undefined);
    await removeLockIfUnchanged(lockPath, acquired.identity);
    throw new Error(`Usage engine lock acquisition intent changed before completion: ${ownIntent.path}`);
  }
  const { file: lockFile, identity: lockIdentity } = acquired;
  let released = false;
  return {
    path: lockPath,
    release: async () => {
      if (released) {
        return;
      }
      released = true;
      await lockFile.close().catch(() => undefined);
      await assertStateDirectoryUnchanged(target.directory);
      if (!(await removeLockIfUnchanged(lockPath, lockIdentity))) {
        throw new Error(`Usage engine lock changed before release: ${lockPath}`);
      }
    },
  };
};
