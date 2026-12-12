/**
 * Stale writer lock recovery (`engine-lock.ts` is the entry point): abandoned lock temporaries, interrupted lock and
 * rendezvous publications, the reading of an existing lock, and the takeover of a stale lock through a recovery claim.
 */
import { constants, type Stats } from 'node:fs';
import { lstat, open, opendir, unlink } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { UsageEngineInstanceId } from '@ai-usage/usage-engine-control';
import {
  errorHasCode,
  type FileIdentity,
  hasCurrentOwner,
  isOwnerOnly,
  loadStaleUsageEngineRendezvousOwner,
  processIsAlive,
  readProcessStartTimeTicks as processStartTimeTicks,
  readOpenedFileBounded,
  sameFileIdentity as sameIdentity,
} from '@ai-usage/usage-engine-control/node';
import {
  adoptAbandonedRecoveryClaim,
  claimHoldsStaleLockAlone,
  createRecoveryClaim,
  drainOrYieldRecoveryClaim,
  electOrWithdrawRecoveryClaim,
  listRecoveryClaims,
  lstatUnlessAbsent,
  removeClaimedStaleFinal,
  undoFailedRecovery,
} from './engine-lock-claims';
import {
  type AcquisitionIntent,
  assertStateDirectoryUnchanged,
  inspectPrivateStateDirectory,
  LOCK_INITIALIZATION_DEADLINE_MS,
  LOCK_INITIALIZATION_POLL_MS,
  LOCK_TEMPORARY_FILE_PATTERN,
  lstatClaimPath,
  MAX_LOCK_METADATA_BYTES,
  MAX_STATE_DIRECTORY_ENTRIES,
  parseLockMetadata,
  RENDEZVOUS_FILE_NAME,
  RENDEZVOUS_TEMPORARY_FILE_PATTERN,
  type RecoveryClaim,
  type RecoveryClaimStepHook,
  type RecoveryOwner,
  recoveryOwnerIsAbandoned,
  removeAbandonedFile,
  removeLockIfUnchanged,
  type UsageEngineLockMetadata,
  UsageEngineWriterLockContendedError,
  type ValidatedStateDirectory,
} from './engine-lock-files';

export const scavengeAbandonedLockTemporaryFiles = async (
  directory: ValidatedStateDirectory,
  afterListed: ((temporaryPath: string) => Promise<void>) | undefined,
): Promise<void> => {
  await assertStateDirectoryUnchanged(directory);
  let entryCount = 0;
  const entries = await opendir(directory.path);
  for await (const entry of entries) {
    entryCount++;
    if (entryCount > MAX_STATE_DIRECTORY_ENTRIES) {
      throw new Error(`Usage engine lock temporary scan was bounded and preserved: ${directory.path}`);
    }
    const match = LOCK_TEMPORARY_FILE_PATTERN.exec(entry.name);
    const pid = Number(match?.[1]);
    if (!Number.isSafeInteger(pid)) {
      continue;
    }
    const candidatePath = path.join(directory.path, entry.name);
    await afterListed?.(candidatePath);
    const stats = await lstatClaimPath(candidatePath);
    if (stats === 'absent') {
      // A winner unlinks its temporary file once its lock is published: a gone file is a peer's step.
      continue;
    }
    if (stats !== 'unreadable' && stats.isFile() && !stats.isSymbolicLink() && stats.nlink === 2) {
      // The final-path recovery below owns exact two-link publication repair.
      continue;
    }
    if (
      stats === 'unreadable' ||
      !stats.isFile() ||
      stats.isSymbolicLink() ||
      stats.nlink !== 1 ||
      !hasCurrentOwner(stats.uid) ||
      !isOwnerOnly(stats.mode)
    ) {
      throw new Error(`Usage engine lock temporary file was suspicious and preserved: ${candidatePath}`);
    }
    // A temporary file's name records no start time, so only a PID with no process proves its owner dead.
    if (!(await recoveryOwnerIsAbandoned({ pid, processStartTimeTicks: null }))) {
      continue;
    }
    await removeLockIfUnchanged(candidatePath, stats);
  }
};

const repairInterruptedLockPublication = async (
  lockPath: string,
  directory: ValidatedStateDirectory,
): Promise<void> => {
  const lockStats = await lstat(lockPath).catch(() => undefined);
  if (lockStats?.nlink !== 2) {
    return;
  }
  await assertStateDirectoryUnchanged(directory);
  let candidate: { readonly path: string; readonly stats: Stats } | undefined;
  let entryCount = 0;
  const entries = await opendir(directory.path);
  for await (const entry of entries) {
    entryCount++;
    if (entryCount > MAX_STATE_DIRECTORY_ENTRIES) {
      throw new Error(`Usage engine interrupted lock scan was bounded and preserved: ${lockPath}`);
    }
    if (!LOCK_TEMPORARY_FILE_PATTERN.test(entry.name)) {
      continue;
    }
    const candidatePath = path.join(directory.path, entry.name);
    const stats = await lstat(candidatePath).catch(() => undefined);
    if (
      !stats?.isFile() ||
      stats.isSymbolicLink() ||
      stats.nlink !== 2 ||
      !sameIdentity(lockStats, stats) ||
      !hasCurrentOwner(stats.uid) ||
      !isOwnerOnly(stats.mode) ||
      candidate
    ) {
      throw new Error(`Usage engine interrupted lock publication was ambiguous and preserved: ${lockPath}`);
    }
    candidate = { path: candidatePath, stats };
  }
  if (!candidate) {
    throw new Error(`Usage engine lock must be owner-only and singly linked: ${lockPath}`);
  }
  await unlink(candidate.path);
  const repaired = await lstat(lockPath).catch(() => undefined);
  if (
    !repaired?.isFile() ||
    repaired.isSymbolicLink() ||
    repaired.nlink !== 1 ||
    !sameIdentity(candidate.stats, repaired) ||
    !hasCurrentOwner(repaired.uid) ||
    !isOwnerOnly(repaired.mode)
  ) {
    throw new Error(`Usage engine interrupted lock repair could not be validated: ${lockPath}`);
  }
};

export const inspectExistingLock = async (
  lockPath: string,
  directory: ValidatedStateDirectory,
  databasePath: string,
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: legacy, plan 127
): Promise<{ readonly identity: FileIdentity; readonly metadata: UsageEngineLockMetadata }> => {
  const initializationDeadline = Date.now() + LOCK_INITIALIZATION_DEADLINE_MS;
  let expectedIdentity: FileIdentity | undefined;
  while (true) {
    await assertStateDirectoryUnchanged(directory);
    const pathStats = await lstat(lockPath).catch(() => undefined);
    if (pathStats?.isSymbolicLink()) {
      throw new Error(`Usage engine lock must not be a symlink: ${lockPath}`);
    }
    if (pathStats && !pathStats.isFile()) {
      throw new Error(`Usage engine lock must be a bounded regular file: ${lockPath}`);
    }
    let lockFile: Awaited<ReturnType<typeof open>>;
    try {
      // biome-ignore lint/suspicious/noBitwiseOperators: Node file-open flags are a documented bitmask API.
      lockFile = await open(lockPath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    } catch (error) {
      throw new Error(`Unable to validate usage engine lock: ${lockPath}`, { cause: error });
    }
    try {
      const opened = await lockFile.stat();
      if (!(opened.isFile() && opened.size <= MAX_LOCK_METADATA_BYTES)) {
        throw new Error(`Usage engine lock must be a bounded regular file: ${lockPath}`);
      }
      const privateOwnedFile =
        process.platform === 'win32' || (hasCurrentOwner(opened.uid) && isOwnerOnly(opened.mode));
      const stableIdentity =
        pathStats !== undefined &&
        sameIdentity(pathStats, opened) &&
        (expectedIdentity === undefined || sameIdentity(expectedIdentity, opened));
      const transientPublicationLink =
        opened.nlink === 2 && privateOwnedFile && stableIdentity && Date.now() < initializationDeadline;
      if (transientPublicationLink) {
        expectedIdentity = opened;
      } else {
        if (!(opened.nlink === 1 && privateOwnedFile && stableIdentity)) {
          throw new Error(`Usage engine lock must be owner-only and singly linked: ${lockPath}`);
        }
        expectedIdentity = opened;
        const bytes = await readOpenedFileBounded(lockFile, opened.size);
        const afterOpen = await lockFile.stat();
        const current = await lstat(lockPath).catch(() => undefined);
        if (
          bytes.byteLength !== opened.size ||
          !sameIdentity(opened, afterOpen) ||
          afterOpen.size !== opened.size ||
          afterOpen.nlink !== opened.nlink ||
          !current?.isFile() ||
          current.isSymbolicLink() ||
          current.size !== opened.size ||
          !sameIdentity(opened, current)
        ) {
          throw new Error(`Usage engine lock changed while it was read: ${lockPath}`);
        }
        const text = bytes.toString('utf8');
        const metadata = parseLockMetadata(text);
        if (metadata) {
          if (metadata.hostname !== os.hostname() || metadata.databasePath !== databasePath) {
            throw new Error(`Usage engine lock ownership could not be validated and was preserved: ${lockPath}`);
          }
          return { identity: opened, metadata };
        }
        if (text.endsWith('\n') || Date.now() >= initializationDeadline) {
          throw new Error(`Usage engine lock has invalid metadata and was preserved: ${lockPath}`);
        }
      }
    } finally {
      await lockFile.close().catch(() => undefined);
    }
    await Bun.sleep(LOCK_INITIALIZATION_POLL_MS);
  }
};

export const lockOwnerIsLive = async (metadata: UsageEngineLockMetadata): Promise<boolean> => {
  const pidIsLive = processIsAlive(metadata.pid);
  const currentStartTime = pidIsLive ? await processStartTimeTicks(metadata.pid) : null;
  return (
    pidIsLive &&
    (metadata.processStartTimeTicks === null ||
      currentStartTime === null ||
      metadata.processStartTimeTicks === currentStartTime)
  );
};

const repairInterruptedRendezvousPublication = async (
  directory: ValidatedStateDirectory,
  rendezvousPath: string,
  stalePid: number,
  rendezvousStats: Stats,
): Promise<Stats> => {
  if (rendezvousStats.nlink !== 2) {
    return rendezvousStats;
  }
  await assertStateDirectoryUnchanged(directory);
  let candidate: { readonly path: string; readonly stats: Stats } | undefined;
  let entryCount = 0;
  const entries = await opendir(directory.path);
  for await (const entry of entries) {
    entryCount++;
    if (entryCount > MAX_STATE_DIRECTORY_ENTRIES) {
      throw new Error(`Usage engine stale rendezvous directory scan was bounded and preserved: ${directory.path}`);
    }
    const match = RENDEZVOUS_TEMPORARY_FILE_PATTERN.exec(entry.name);
    if (Number(match?.[1]) !== stalePid) {
      continue;
    }
    const candidatePath = path.join(directory.path, entry.name);
    const stats = await lstat(candidatePath).catch(() => undefined);
    if (
      !stats?.isFile() ||
      stats.isSymbolicLink() ||
      stats.nlink !== 2 ||
      !sameIdentity(rendezvousStats, stats) ||
      !hasCurrentOwner(stats.uid) ||
      !isOwnerOnly(stats.mode) ||
      candidate
    ) {
      throw new Error(`Usage engine interrupted rendezvous publication was ambiguous and preserved: ${rendezvousPath}`);
    }
    candidate = { path: candidatePath, stats };
  }
  if (!candidate) {
    throw new Error(`Usage engine hard-linked stale rendezvous was preserved: ${rendezvousPath}`);
  }
  await unlink(candidate.path);
  const repaired = await lstat(rendezvousPath).catch(() => undefined);
  if (
    !repaired?.isFile() ||
    repaired.isSymbolicLink() ||
    repaired.nlink !== 1 ||
    !sameIdentity(candidate.stats, repaired) ||
    !hasCurrentOwner(repaired.uid) ||
    !isOwnerOnly(repaired.mode)
  ) {
    throw new Error(`Usage engine interrupted rendezvous repair could not be validated: ${rendezvousPath}`);
  }
  return repaired;
};

const removeValidatedStaleRendezvous = async (
  directory: ValidatedStateDirectory,
  lockInstanceId: UsageEngineInstanceId,
  stalePid: number,
): Promise<void> => {
  const rendezvousPath = path.join(directory.path, RENDEZVOUS_FILE_NAME);
  let rendezvousStats = await lstat(rendezvousPath).catch((error: unknown) => {
    if (errorHasCode(error, 'ENOENT')) {
      return;
    }
    throw error;
  });
  if (!rendezvousStats) {
    return;
  }
  rendezvousStats = await repairInterruptedRendezvousPublication(directory, rendezvousPath, stalePid, rendezvousStats);
  // Recovery proves ownership only: the dead engine may have spoken an earlier protocol, so its
  // version must not block the takeover that the strict live-client loader would refuse.
  let rendezvousOwner: UsageEngineInstanceId;
  try {
    rendezvousOwner = await loadStaleUsageEngineRendezvousOwner(rendezvousPath);
  } catch (error) {
    throw new Error(
      `Usage engine stale rendezvous ownership could not be validated and was preserved: ${rendezvousPath}`,
      { cause: error },
    );
  }
  if (rendezvousOwner !== lockInstanceId) {
    throw new Error(`Usage engine stale lock and rendezvous identities differ and were preserved: ${directory.path}`);
  }
  const current = await lstat(rendezvousPath).catch(() => undefined);
  if (
    !current?.isFile() ||
    current.isSymbolicLink() ||
    !sameIdentity(rendezvousStats, current) ||
    current.nlink !== 1 ||
    !hasCurrentOwner(current.uid) ||
    !isOwnerOnly(current.mode)
  ) {
    throw new Error(`Usage engine stale rendezvous changed during recovery and was preserved: ${rendezvousPath}`);
  }
  if (!(await removeLockIfUnchanged(rendezvousPath, current))) {
    throw new Error(`Usage engine stale rendezvous changed during recovery and was preserved: ${rendezvousPath}`);
  }
};

/**
 * Whether the stale lock that recovery surveyed without claims is no longer as surveyed: gone, another file, another
 * link count, or a recovery claim appeared since. Each of these is a peer's recovery step.
 */
const surveyedStaleLockMoved = async (
  lockPath: string,
  directory: ValidatedStateDirectory,
  databasePath: string,
  surveyed: Stats,
  atStep: RecoveryClaimStepHook,
): Promise<boolean> => {
  const current = await lstat(lockPath).catch((error: unknown) => {
    if (errorHasCode(error, 'ENOENT')) {
      return;
    }
    throw error;
  });
  if (!(current && sameIdentity(current, surveyed)) || current.nlink !== surveyed.nlink) {
    return true;
  }
  return (await listRecoveryClaims(lockPath, directory, databasePath, atStep)).length > 0;
};

/**
 * Repairs and reads the stale lock that recovery surveyed without claims. When that fails because a peer moved the
 * lock since the survey, this start takes the attempt again from a new survey (`undefined`), where the peer's claim or
 * lock refuses it as contended. A failure on a lock that is still as surveyed stands.
 */
const inspectSurveyedStaleLock = async (
  lockPath: string,
  directory: ValidatedStateDirectory,
  databasePath: string,
  surveyed: Stats,
  atStep: RecoveryClaimStepHook,
): Promise<Awaited<ReturnType<typeof inspectExistingLock>> | undefined> => {
  try {
    await repairInterruptedLockPublication(lockPath, directory);
    return await inspectExistingLock(lockPath, directory, databasePath);
  } catch (error) {
    let moved: boolean;
    try {
      moved = await surveyedStaleLockMoved(lockPath, directory, databasePath, surveyed, atStep);
    } catch (checkError) {
      throw new AggregateError(
        [error, checkError],
        'Usage engine stale lock was refused and its change could not be checked.',
      );
    }
    if (moved) {
      return;
    }
    throw error;
  }
};

/**
 * Whether a detached claim whose owner may be alive is where a peer's own steps leave one: gone (completed, withdrawn
 * or adopted since the scan), singly linked (the peer removed the stale lock and published its new one), or linked
 * back at the canonical path (the peer's failed publication restored it). A detached claim linked anywhere else is
 * no peer's.
 */
const detachedClaimIsPeerStep = async (lockPath: string, detached: RecoveryClaim): Promise<boolean> => {
  const current = await lstatClaimPath(detached.path);
  if (current === 'absent') {
    return true;
  }
  if (current === 'unreadable' || !sameIdentity(current, detached.identity)) {
    return false;
  }
  if (current.nlink === 1) {
    return true;
  }
  const final = await lstatUnlessAbsent(lockPath);
  return current.nlink === 2 && final !== undefined && sameIdentity(final, detached.identity);
};

/**
 * Removes the abandoned claims that no longer name the lock at the canonical path and returns the claims that do. A
 * detached claim whose owner may still be alive is a peer between publishing its new lock and removing its claim, so
 * this start is refused as contended, unless the claim is linked where no peer's step leaves it: then it is preserved.
 * An abandoned one that cannot be removed unchanged is preserved.
 */
const removeAbandonedDetachedClaims = async (
  lockPath: string,
  claims: readonly RecoveryClaim[],
  finalStats: Stats,
): Promise<RecoveryClaim[]> => {
  for (const detached of claims.filter((listedClaim) => !sameIdentity(listedClaim.identity, finalStats))) {
    if (!(await recoveryOwnerIsAbandoned(detached.owner))) {
      if (!(await detachedClaimIsPeerStep(lockPath, detached))) {
        throw new Error(`Usage engine detached recovery claim was preserved: ${detached.path}`);
      }
      throw new UsageEngineWriterLockContendedError(
        `Usage engine lock recovery is owned by live PID ${detached.owner.pid}: ${lockPath}`,
      );
    }
    if (!(await removeAbandonedFile(detached.path, detached.identity))) {
      throw new Error(`Usage engine detached recovery claim was preserved: ${detached.path}`);
    }
  }
  return claims.filter((listedClaim) => sameIdentity(listedClaim.identity, finalStats));
};

export const recoverStaleLock = async (
  lockPath: string,
  directory: ValidatedStateDirectory,
  databasePath: string,
  owner: RecoveryOwner,
  ownIntent: AcquisitionIntent,
  atStep: RecoveryClaimStepHook,
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: legacy, plan 127
): Promise<RecoveryClaim | undefined> => {
  const finalStats = await lstat(lockPath).catch(() => undefined);
  let claims = await listRecoveryClaims(lockPath, directory, databasePath, atStep);
  await atStep?.('surveyed', lockPath);
  if (finalStats) {
    claims = await removeAbandonedDetachedClaims(lockPath, claims, finalStats);
  }

  let claim: RecoveryClaim | undefined;
  if (claims.length > 0) {
    const firstClaim = claims[0];
    if (!firstClaim) {
      return;
    }
    if (claims.some(({ metadata }) => metadata.ownerId !== firstClaim.metadata.ownerId)) {
      throw new Error(`Usage engine lock recovery claims disagreed and were preserved: ${lockPath}`);
    }
    if (await lockOwnerIsLive(firstClaim.metadata)) {
      throw new UsageEngineWriterLockContendedError(
        `Usage engine lock ${lockPath} is owned by live PID ${firstClaim.metadata.pid}.`,
      );
    }
    claim = await adoptAbandonedRecoveryClaim(lockPath, directory, databasePath, claims, owner, atStep);
    if (!claim) {
      return;
    }
  } else {
    if (!finalStats) {
      return;
    }
    const inspected = await inspectSurveyedStaleLock(lockPath, directory, databasePath, finalStats, atStep);
    if (!inspected) {
      return;
    }
    if (await lockOwnerIsLive(inspected.metadata)) {
      throw new UsageEngineWriterLockContendedError(
        `Usage engine lock ${lockPath} is owned by live PID ${inspected.metadata.pid}.`,
      );
    }
    claim = await createRecoveryClaim(lockPath, directory, databasePath, inspected.identity, owner, atStep);
    if (!(claim && (await electOrWithdrawRecoveryClaim(lockPath, directory, databasePath, claim, atStep)))) {
      return;
    }
  }

  try {
    await atStep?.('elected', claim.path);
    // Read again now that the claim is this start's: a start that died after it unlinked the lock path may have left
    // the claim this start adopted as the stale lock's only name, whatever the survey saw.
    const atLockPath = await lstatUnlessAbsent(lockPath);
    const staleLockLinked = atLockPath !== undefined && sameIdentity(atLockPath, claim.identity);
    if (
      !(await drainOrYieldRecoveryClaim(lockPath, directory, databasePath, ownIntent, claim, staleLockLinked, atStep))
    ) {
      return;
    }
    if (staleLockLinked) {
      await removeClaimedStaleFinal(lockPath, claim);
      await atStep?.('unlinked', claim.path);
      if (!(await claimHoldsStaleLockAlone(claim))) {
        throw new Error(`Usage engine stale lock removal could not be validated: ${lockPath}`);
      }
    } else if (!(await claimHoldsStaleLockAlone(claim))) {
      throw new Error(`Usage engine detached recovery claim changed before takeover: ${claim.path}`);
    }
    const staleStateDirectory = await inspectPrivateStateDirectory(claim.metadata.stateDirectory);
    if (staleStateDirectory) {
      await removeValidatedStaleRendezvous(staleStateDirectory, claim.metadata.instanceId, claim.metadata.pid);
    }
  } catch (error) {
    throw await undoFailedRecovery(lockPath, claim, error);
  }
  return claim;
};
