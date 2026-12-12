/**
 * The writer lock's recovery claims (`engine-lock.ts` is the entry point): reading, listing, creating, electing,
 * withdrawing, adopting and rolling back a claim on a stale lock, and draining the other starts' acquisition intents.
 */
import { constants, type Stats } from 'node:fs';
import { link, lstat, open, opendir, rename, unlink } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  errorHasCode,
  type FileIdentity,
  hasCurrentOwner,
  isOwnerOnly,
  readOpenedFileBounded,
  sameFileIdentity as sameIdentity,
} from '@ai-usage/usage-engine-control/node';
import {
  type AcquisitionIntent,
  assertStateDirectoryUnchanged,
  LOCK_LINK_SNAPSHOT_ATTEMPTS,
  LOCK_RECOVERY_CLAIM_PATTERN,
  LOCK_RECOVERY_POLL_MS,
  LOCK_RECOVERY_SETTLE_DEADLINE_MS,
  type LockFile,
  listAcquisitionIntents,
  lockScopeKey,
  lstatClaimPath,
  MAX_LOCK_METADATA_BYTES,
  MAX_STATE_DIRECTORY_ENTRIES,
  parseLockMetadata,
  type RecoveryClaim,
  type RecoveryClaimStepHook,
  type RecoveryOwner,
  recoveryOwnerFileSegment,
  recoveryOwnerFromMatch,
  recoveryOwnerIsAbandoned,
  removeAbandonedFile,
  removePrivateFileIfUnchanged,
  UnprovenPublishedLockRollbackError,
  UsageEngineWriterLockContendedError,
  type ValidatedStateDirectory,
} from './engine-lock-files';

const openClaimUnlessAbsent = async (claimPath: string): Promise<LockFile | undefined> => {
  try {
    // biome-ignore lint/suspicious/noBitwiseOperators: Node file-open flags are a documented bitmask API.
    return await open(claimPath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    if (errorHasCode(error, 'ENOENT')) {
      return;
    }
    throw error;
  }
};

/**
 * Reads one recovery claim. Peers withdraw, adopt (rename) and remove claims while others scan, so a claim whose name
 * is gone when it is inspected, or whose name stopped naming the file while it was read (the file itself unchanged),
 * is a peer's step and reads as `undefined`. A claim that is there and wrong (not a regular owner-only file, outside
 * the size bound, replaced by another file, changed in place, content that is not this database's lock metadata) is
 * refused and preserved.
 */
const inspectRecoveryClaim = async (
  claimPath: string,
  owner: RecoveryOwner,
  databasePath: string,
  atStep: RecoveryClaimStepHook,
): Promise<RecoveryClaim | undefined> => {
  const pathStats = await lstatClaimPath(claimPath);
  if (pathStats === 'absent') {
    return;
  }
  if (pathStats === 'unreadable' || !pathStats.isFile() || pathStats.isSymbolicLink()) {
    throw new Error(`Usage engine lock recovery claim was suspicious and preserved: ${claimPath}`);
  }
  const claimFile = await openClaimUnlessAbsent(claimPath);
  if (!claimFile) {
    return;
  }
  try {
    const opened = await claimFile.stat();
    if (
      !opened.isFile() ||
      opened.size <= 0 ||
      opened.size > MAX_LOCK_METADATA_BYTES ||
      !sameIdentity(pathStats, opened) ||
      !hasCurrentOwner(opened.uid) ||
      !isOwnerOnly(opened.mode)
    ) {
      throw new Error(`Usage engine lock recovery claim was suspicious and preserved: ${claimPath}`);
    }
    const bytes = await readOpenedFileBounded(claimFile, opened.size);
    await atStep?.('opened', claimPath);
    const afterOpen = await claimFile.stat();
    const readUnchanged =
      bytes.byteLength === opened.size &&
      sameIdentity(opened, afterOpen) &&
      afterOpen.size === opened.size &&
      hasCurrentOwner(afterOpen.uid) &&
      isOwnerOnly(afterOpen.mode);
    const current = await lstatClaimPath(claimPath);
    if (current === 'absent' && readUnchanged) {
      return;
    }
    if (
      !readUnchanged ||
      afterOpen.nlink < 1 ||
      typeof current === 'string' ||
      !current.isFile() ||
      current.isSymbolicLink() ||
      current.nlink < 1 ||
      current.size !== opened.size ||
      !sameIdentity(opened, current)
    ) {
      throw new Error(`Usage engine lock recovery claim changed while it was read: ${claimPath}`);
    }
    const metadata = parseLockMetadata(bytes.toString('utf8'));
    if (!metadata || metadata.hostname !== os.hostname() || metadata.databasePath !== databasePath) {
      throw new Error(`Usage engine lock recovery claim ownership was not validated: ${claimPath}`);
    }
    return { identity: opened, metadata, owner, path: claimPath };
  } finally {
    await claimFile.close().catch(() => undefined);
  }
};

/** One pass over the claims, or `changed` as soon as a listed claim turns out withdrawn or adopted by a peer. */
const scanRecoveryClaims = async (
  lockPath: string,
  directory: ValidatedStateDirectory,
  databasePath: string,
  atStep: RecoveryClaimStepHook,
): Promise<RecoveryClaim[] | 'changed'> => {
  await assertStateDirectoryUnchanged(directory);
  const expectedScopeKey = lockScopeKey(lockPath);
  const claims: RecoveryClaim[] = [];
  let entryCount = 0;
  const entries = await opendir(directory.path);
  for await (const entry of entries) {
    entryCount++;
    if (entryCount > MAX_STATE_DIRECTORY_ENTRIES) {
      throw new Error(`Usage engine lock recovery claim scan was bounded and preserved: ${lockPath}`);
    }
    const match = LOCK_RECOVERY_CLAIM_PATTERN.exec(entry.name);
    if (!match || match[1] !== expectedScopeKey) {
      continue;
    }
    const owner = recoveryOwnerFromMatch(match);
    if (!owner) {
      throw new Error(`Usage engine lock recovery claim name was invalid and preserved: ${entry.name}`);
    }
    const claimPath = path.join(directory.path, entry.name);
    await atStep?.('listed', claimPath);
    const claim = await inspectRecoveryClaim(claimPath, owner, databasePath, atStep);
    if (!claim) {
      return 'changed';
    }
    claims.push(claim);
  }
  return claims;
};

/**
 * Lists the recovery claims of one lock. A peer's withdrawal or adoption during a pass may hide the claim's new name
 * from that pass, so the pass is taken again rather than trusted without the claim, until one pass sees no such step
 * or the settle deadline passes: claims that keep changing that long are peers in contention.
 */
export const listRecoveryClaims = async (
  lockPath: string,
  directory: ValidatedStateDirectory,
  databasePath: string,
  atStep?: RecoveryClaimStepHook,
): Promise<RecoveryClaim[]> => {
  const deadline = Date.now() + LOCK_RECOVERY_SETTLE_DEADLINE_MS;
  while (true) {
    const claims = await scanRecoveryClaims(lockPath, directory, databasePath, atStep);
    if (claims !== 'changed') {
      return claims;
    }
    if (Date.now() >= deadline) {
      throw new UsageEngineWriterLockContendedError(
        `Usage engine lock recovery claims kept changing while they were read: ${lockPath}`,
      );
    }
    await Bun.sleep(LOCK_RECOVERY_POLL_MS);
  }
};

/** This start's own claim has no peer that may withdraw or adopt it, so its absence is suspicious. */
const inspectOwnRecoveryClaim = async (
  claimPath: string,
  owner: RecoveryOwner,
  databasePath: string,
  atStep: RecoveryClaimStepHook,
): Promise<RecoveryClaim> => {
  const claim = await inspectRecoveryClaim(claimPath, owner, databasePath, atStep);
  if (!claim) {
    throw new Error(`Usage engine lock recovery claim was suspicious and preserved: ${claimPath}`);
  }
  return claim;
};

/**
 * Withdraws this start's own claim after a failure and returns the failure to throw, or an aggregate that says why the
 * claim could not be withdrawn.
 */
const withdrawFailedRecoveryClaim = async (
  claim: Pick<RecoveryClaim, 'identity' | 'path'>,
  error: unknown,
): Promise<unknown> => {
  if ((await lstatClaimPath(claim.path)) === 'absent') {
    // Already withdrawn: the election withdraws before it reports a settle failure.
    return error;
  }
  let withdrawalError: unknown;
  try {
    if (await removePrivateFileIfUnchanged(claim.path, claim.identity)) {
      return error;
    }
    withdrawalError = new Error(`Usage engine lock recovery claim changed before withdrawal: ${claim.path}`);
  } catch (removalError) {
    withdrawalError = removalError;
  }
  return new AggregateError(
    [error, withdrawalError],
    'Usage engine lock recovery failed and its claim was not withdrawn.',
  );
};

const recoveryClaimPath = (lockPath: string, directory: ValidatedStateDirectory, owner: RecoveryOwner): string =>
  path.join(
    directory.path,
    `.ai-usage-engine-recovery-${lockScopeKey(lockPath)}-${recoveryOwnerFileSegment(owner)}.claim`,
  );

export const createRecoveryClaim = async (
  lockPath: string,
  directory: ValidatedStateDirectory,
  databasePath: string,
  expectedIdentity: FileIdentity,
  owner: RecoveryOwner,
  atStep: RecoveryClaimStepHook,
): Promise<RecoveryClaim | undefined> => {
  await assertStateDirectoryUnchanged(directory);
  const claimPath = recoveryClaimPath(lockPath, directory, owner);
  try {
    await link(lockPath, claimPath);
  } catch (error) {
    if (errorHasCode(error, 'ENOENT')) {
      return;
    }
    throw error;
  }
  try {
    const claim = await inspectOwnRecoveryClaim(claimPath, owner, databasePath, atStep);
    if (!sameIdentity(expectedIdentity, claim.identity)) {
      await removePrivateFileIfUnchanged(claim.path, claim.identity);
      return;
    }
    return claim;
  } catch (error) {
    // Only the stale lock this start linked is its claim: a file that replaced it at the name is preserved.
    throw await withdrawFailedRecoveryClaim({ identity: expectedIdentity, path: claimPath }, error);
  }
};

const electRecoveryClaim = async (
  lockPath: string,
  directory: ValidatedStateDirectory,
  databasePath: string,
  claim: RecoveryClaim,
  atStep: RecoveryClaimStepHook,
): Promise<boolean> => {
  const deadline = Date.now() + LOCK_RECOVERY_SETTLE_DEADLINE_MS;
  while (true) {
    // Read before the sample, so that a refusal at the deadline rests on a sample taken wholly after it.
    const expired = Date.now() >= deadline;
    const contenders = (await listRecoveryClaims(lockPath, directory, databasePath, atStep))
      .filter((candidate) => sameIdentity(candidate.identity, claim.identity))
      .sort((left, right) => left.path.localeCompare(right.path));
    if (contenders[0]?.path !== claim.path) {
      if (!(await removePrivateFileIfUnchanged(claim.path, claim.identity))) {
        throw new Error(`Usage engine lock recovery claim changed before withdrawal: ${claim.path}`);
      }
      return false;
    }
    const [currentFinal, currentClaim] = await Promise.all([
      lstat(lockPath).catch(() => undefined),
      lstat(claim.path).catch(() => undefined),
    ]);
    if (
      currentFinal?.isFile() &&
      !currentFinal.isSymbolicLink() &&
      currentClaim?.isFile() &&
      !currentClaim.isSymbolicLink() &&
      sameIdentity(currentFinal, claim.identity) &&
      sameIdentity(currentClaim, claim.identity) &&
      currentFinal.nlink === 2 &&
      currentClaim.nlink === 2 &&
      contenders.length === 1
    ) {
      return true;
    }
    if (expired) {
      if (!(await removePrivateFileIfUnchanged(claim.path, claim.identity))) {
        throw new Error(`Usage engine lock recovery claim changed during contention: ${claim.path}`);
      }
      throw await unsettledElectionRefusal(lockPath, directory, databasePath, claim, contenders, currentFinal, atStep);
    }
    await Bun.sleep(LOCK_RECOVERY_POLL_MS);
  }
};

export const lstatUnlessAbsent = (filePath: string): Promise<Stats | undefined> =>
  lstat(filePath).catch((error: unknown): undefined => {
    if (errorHasCode(error, 'ENOENT')) {
      return;
    }
    throw error;
  });

/**
 * Whether every link of the stale lock beyond the lock path is a claim of it, read from one listing taken between two
 * `lstat`s that agree on the inode's link count and change time (a link, an unlink and a rename each move the change
 * time), so the count and the listing describe the same moment. `moved` when the lock is gone or is another file, and
 * `unsettled` when its links kept changing for every snapshot taken: both are what peers do.
 */
const staleLockLinksAreClaims = async (
  lockPath: string,
  directory: ValidatedStateDirectory,
  databasePath: string,
  identity: FileIdentity,
  atStep: RecoveryClaimStepHook,
): Promise<boolean | 'moved' | 'unsettled'> => {
  for (let attempt = 0; attempt < LOCK_LINK_SNAPSHOT_ATTEMPTS; attempt += 1) {
    const before = await lstatUnlessAbsent(lockPath);
    if (!(before && sameIdentity(before, identity))) {
      return 'moved';
    }
    const claims = (await listRecoveryClaims(lockPath, directory, databasePath, atStep)).filter((candidate) =>
      sameIdentity(candidate.identity, identity),
    );
    const after = await lstatUnlessAbsent(lockPath);
    if (!(after && sameIdentity(after, identity))) {
      return 'moved';
    }
    if (after.nlink === before.nlink && after.ctimeMs === before.ctimeMs) {
      return after.nlink <= claims.length + 1;
    }
    await Bun.sleep(LOCK_RECOVERY_POLL_MS);
  }
  return 'unsettled';
};

/**
 * The refusal of an election that did not settle by its deadline, after this start withdrew its claim. It is contention
 * when another start's validated claim stood beside this one and, in a consistent snapshot taken now, every link of the
 * stale lock beyond the lock path is a claim (or the lock moved on, or its links kept changing: peers at work). A link
 * that no claim explains is no peer's, and the refusal stays plain.
 */
const unsettledElectionRefusal = async (
  lockPath: string,
  directory: ValidatedStateDirectory,
  databasePath: string,
  claim: RecoveryClaim,
  sampled: readonly RecoveryClaim[],
  sampledFinal: Stats | undefined,
  atStep: RecoveryClaimStepHook,
): Promise<Error> => {
  const message = `Usage engine lock recovery contention did not settle: ${lockPath}`;
  if (!(sampledFinal?.isFile() && sameIdentity(sampledFinal, claim.identity) && sampled.length > 1)) {
    return new Error(message);
  }
  const explained = await staleLockLinksAreClaims(lockPath, directory, databasePath, claim.identity, atStep);
  return explained === false ? new Error(message) : new UsageEngineWriterLockContendedError(message);
};

/** Elects this start's new claim. Whatever fails, the claim is withdrawn before the failure leaves. */
export const electOrWithdrawRecoveryClaim = async (
  lockPath: string,
  directory: ValidatedStateDirectory,
  databasePath: string,
  claim: RecoveryClaim,
  atStep: RecoveryClaimStepHook,
): Promise<boolean> => {
  try {
    await atStep?.('created', claim.path);
    return await electRecoveryClaim(lockPath, directory, databasePath, claim, atStep);
  } catch (error) {
    throw await withdrawFailedRecoveryClaim(claim, error);
  }
};

/**
 * Undoes an adoption that failed after the rename, the way a failed takeover is undone: the claim is linked back at the
 * canonical lock path when that path is empty, then removed. What is at the adopted name but is not the adopted file
 * stays preserved. So does the adopted file when it no longer reads as this database's claim: it must not reach the
 * canonical lock path, and the failure says it was preserved. An adopted name that cannot be inspected at all is not
 * withdrawn either, and the failure says so with the cause.
 */
const rollBackAdoptedRecoveryClaim = async (
  lockPath: string,
  databasePath: string,
  adopted: RecoveryClaim,
  error: unknown,
): Promise<unknown> => {
  let current: Stats | undefined;
  try {
    current = await lstatUnlessAbsent(adopted.path);
  } catch (inspectionError) {
    return new AggregateError(
      [
        error,
        new Error(`Usage engine lock recovery claim could not be inspected: ${adopted.path}`, {
          cause: inspectionError,
        }),
      ],
      'Usage engine lock recovery claim adoption failed and its claim was not withdrawn.',
    );
  }
  if (
    current === undefined ||
    !current.isFile() ||
    current.isSymbolicLink() ||
    !sameIdentity(current, adopted.identity)
  ) {
    return error;
  }
  const revalidation = await inspectRecoveryClaim(adopted.path, adopted.owner, databasePath, undefined).then(
    (claim) => ({ claim, error: undefined }),
    (revalidationError: unknown) => ({ claim: undefined, error: revalidationError }),
  );
  if (!(revalidation.claim && sameIdentity(revalidation.claim.identity, adopted.identity))) {
    return new AggregateError(
      [
        error,
        new Error(`Usage engine lock recovery claim was suspicious and preserved: ${adopted.path}`, {
          cause: revalidation.error,
        }),
      ],
      'Usage engine lock recovery claim adoption failed and its claim was preserved.',
    );
  }
  try {
    await rollBackRecoveryClaim(lockPath, adopted);
    return error;
  } catch (rollbackError) {
    return new AggregateError([error, rollbackError], 'Usage engine lock recovery claim adoption rollback failed.');
  }
};

export const adoptAbandonedRecoveryClaim = async (
  lockPath: string,
  directory: ValidatedStateDirectory,
  databasePath: string,
  claims: readonly RecoveryClaim[],
  owner: RecoveryOwner,
  atStep: RecoveryClaimStepHook,
): Promise<RecoveryClaim | undefined> => {
  if (claims.length === 0) {
    return;
  }
  const identity = claims[0]?.identity;
  if (!identity || claims.some((claim) => !sameIdentity(claim.identity, identity))) {
    throw new Error(`Usage engine lock recovery claims were ambiguous and preserved: ${lockPath}`);
  }
  for (const claim of claims) {
    if (!(await recoveryOwnerIsAbandoned(claim.owner))) {
      if ((await lstatClaimPath(claim.path)) === 'absent') {
        // The live peer withdrew or moved its claim since the sample: take the attempt again from a new one.
        return;
      }
      throw new UsageEngineWriterLockContendedError(
        `Usage engine lock recovery is owned by live PID ${claim.owner.pid}: ${lockPath}`,
      );
    }
  }
  const selected = [...claims].sort((left, right) => left.path.localeCompare(right.path))[0];
  if (!selected) {
    return;
  }
  const adoptedPath = recoveryClaimPath(lockPath, directory, owner);
  try {
    await rename(selected.path, adoptedPath);
  } catch (error) {
    if (errorHasCode(error, 'ENOENT')) {
      return;
    }
    throw error;
  }
  try {
    await atStep?.('adopted', adoptedPath);
    const adopted = await inspectOwnRecoveryClaim(adoptedPath, owner, databasePath, atStep);
    if (!sameIdentity(adopted.identity, selected.identity)) {
      throw new Error(`Usage engine lock recovery claim changed during adoption: ${adoptedPath}`);
    }
    for (const claim of claims) {
      if (claim.path === selected.path) {
        continue;
      }
      if (!(await removeAbandonedFile(claim.path, claim.identity))) {
        throw new Error(`Usage engine lock recovery claim changed during adoption: ${claim.path}`);
      }
    }
    return adopted;
  } catch (error) {
    throw await rollBackAdoptedRecoveryClaim(lockPath, databasePath, { ...selected, owner, path: adoptedPath }, error);
  }
};

/** Waits until no other start's acquisition intent remains; resolves `false` as soon as `yields` says so. */
const drainForeignAcquisitionIntents = async (
  lockPath: string,
  directory: ValidatedStateDirectory,
  ownIntent: AcquisitionIntent,
  yields: () => Promise<boolean>,
): Promise<boolean> => {
  const deadline = Date.now() + LOCK_RECOVERY_SETTLE_DEADLINE_MS;
  while (true) {
    if (await yields()) {
      return false;
    }
    const foreignIntents = (await listAcquisitionIntents(lockPath, directory)).filter(
      (intent) => intent.path !== ownIntent.path,
    );
    for (const intent of foreignIntents) {
      if (
        (await recoveryOwnerIsAbandoned(intent.owner)) &&
        !(await removeAbandonedFile(intent.path, intent.identity))
      ) {
        throw new Error(`Usage engine lock acquisition intent changed during recovery: ${intent.path}`);
      }
    }
    const remaining = (await listAcquisitionIntents(lockPath, directory)).filter(
      (intent) => intent.path !== ownIntent.path,
    );
    if (remaining.length === 0) {
      return true;
    }
    if (Date.now() >= deadline) {
      throw new UsageEngineWriterLockContendedError(
        `Usage engine lock recovery could not drain live acquisition intents: ${lockPath}`,
      );
    }
    await Bun.sleep(LOCK_RECOVERY_POLL_MS);
  }
};

/**
 * Drains the other starts' acquisition intents before the claimed stale lock is touched. A start that read the stale
 * lock before this start's claim existed may link its own claim after this start was elected; when that claim's name
 * sorts first it wins, as in the election, so this start withdraws its claim (the stale lock still untouched) and
 * resolves `false`. A claim moved off the stale lock (`staleLockLinked` false) cannot gain such a peer.
 */
export const drainOrYieldRecoveryClaim = async (
  lockPath: string,
  directory: ValidatedStateDirectory,
  databasePath: string,
  ownIntent: AcquisitionIntent,
  claim: RecoveryClaim,
  staleLockLinked: boolean,
  atStep: RecoveryClaimStepHook,
): Promise<boolean> => {
  const earlierClaimLinked = async (): Promise<boolean> =>
    staleLockLinked &&
    (await listRecoveryClaims(lockPath, directory, databasePath, atStep)).some(
      (candidate) =>
        candidate.path !== claim.path &&
        sameIdentity(candidate.identity, claim.identity) &&
        candidate.path.localeCompare(claim.path) < 0,
    );
  if (await drainForeignAcquisitionIntents(lockPath, directory, ownIntent, earlierClaimLinked)) {
    return true;
  }
  if (!(await removePrivateFileIfUnchanged(claim.path, claim.identity))) {
    throw new Error(`Usage engine lock recovery claim changed before withdrawal: ${claim.path}`);
  }
  return false;
};

/** Unlinks the canonical lock while it is still the claimed stale lock; the caller then validates what remains. */
export const removeClaimedStaleFinal = async (lockPath: string, claim: RecoveryClaim): Promise<void> => {
  const [currentFinal, currentClaim] = await Promise.all([
    lstat(lockPath).catch(() => undefined),
    lstat(claim.path).catch(() => undefined),
  ]);
  if (
    !currentFinal?.isFile() ||
    currentFinal.isSymbolicLink() ||
    !currentClaim?.isFile() ||
    currentClaim.isSymbolicLink() ||
    currentFinal.nlink !== 2 ||
    currentClaim.nlink !== 2 ||
    !sameIdentity(currentFinal, claim.identity) ||
    !sameIdentity(currentClaim, claim.identity) ||
    !hasCurrentOwner(currentFinal.uid) ||
    !isOwnerOnly(currentFinal.mode)
  ) {
    throw new Error(`Usage engine stale lock changed after recovery claim: ${lockPath}`);
  }
  await unlink(lockPath);
};

/** Whether this start's claim is now the stale lock's only name, as a takeover requires. */
export const claimHoldsStaleLockAlone = async (claim: RecoveryClaim): Promise<boolean> => {
  const currentClaim = await lstat(claim.path).catch(() => undefined);
  return Boolean(
    currentClaim?.isFile() &&
      !currentClaim.isSymbolicLink() &&
      currentClaim.nlink === 1 &&
      sameIdentity(currentClaim, claim.identity),
  );
};

/**
 * Undoes a failed recovery from what is on disk now, never from what the survey saw. While the lock path still names
 * the stale lock, withdrawing this claim leaves that name: the lock path loses it only to a start that unlinks it
 * through its own claim, and that claim stays a name until its start publishes a lock or links the stale lock back.
 * Otherwise this claim may be the stale lock's last name, so it is linked back at the lock path and removed only once
 * that is proven, and kept when it cannot be. Returns the failure to throw.
 */
export const undoFailedRecovery = async (lockPath: string, claim: RecoveryClaim, error: unknown): Promise<unknown> => {
  let atLockPath: Stats | undefined;
  try {
    atLockPath = await lstatUnlessAbsent(lockPath);
  } catch (inspectionError) {
    return new AggregateError(
      [error, new Error(`Usage engine lock could not be inspected: ${lockPath}`, { cause: inspectionError })],
      'Usage engine lock recovery failed and its claim was not withdrawn.',
    );
  }
  if (atLockPath?.isFile() && !atLockPath.isSymbolicLink() && sameIdentity(atLockPath, claim.identity)) {
    return await withdrawFailedRecoveryClaim(claim, error);
  }
  try {
    await rollBackRecoveryClaim(lockPath, claim);
  } catch (rollbackError) {
    return new AggregateError([error, rollbackError], 'Usage engine stale-lock recovery rollback failed.');
  }
  return error;
};

/** Links the claim back at the canonical lock path when that path is empty, proves it is there, then removes the claim. */
export const rollBackRecoveryClaim = async (lockPath: string, claim: RecoveryClaim): Promise<void> => {
  try {
    await link(claim.path, lockPath);
  } catch (error) {
    if (!errorHasCode(error, 'EEXIST')) {
      throw error;
    }
  }
  const [currentFinal, currentClaim] = await Promise.all([
    lstat(lockPath).catch((error: unknown) => {
      if (errorHasCode(error, 'ENOENT')) {
        return;
      }
      throw error;
    }),
    lstat(claim.path).catch((error: unknown) => {
      if (errorHasCode(error, 'ENOENT')) {
        return;
      }
      throw error;
    }),
  ]);
  if (
    !currentFinal?.isFile() ||
    currentFinal.isSymbolicLink() ||
    !currentClaim?.isFile() ||
    currentClaim.isSymbolicLink() ||
    currentFinal.nlink !== 2 ||
    currentClaim.nlink !== 2 ||
    !sameIdentity(currentFinal, claim.identity) ||
    !sameIdentity(currentClaim, claim.identity) ||
    !hasCurrentOwner(currentFinal.uid) ||
    !isOwnerOnly(currentFinal.mode)
  ) {
    throw new UnprovenPublishedLockRollbackError(
      [new Error(`Usage engine recovery claim could not be restored at the canonical lock path: ${lockPath}`)],
      'Usage engine lock publication rollback could not be proven.',
    );
  }
  if (!(await removePrivateFileIfUnchanged(claim.path, claim.identity))) {
    throw new Error(`Usage engine lock recovery claim changed during rollback: ${claim.path}`);
  }
};
