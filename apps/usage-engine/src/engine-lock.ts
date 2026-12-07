// biome-ignore-all lint/style/noExcessiveLinesPerFile: legacy, plan 127
import { createHash, randomUUID } from 'node:crypto';
import { constants, type Stats } from 'node:fs';
import { chmod, link, lstat, mkdir, open, opendir, realpath, rename, unlink } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parseUsageEngineInstanceId, type UsageEngineInstanceId } from '@ai-usage/usage-engine-control';
import {
  errorHasCode,
  type FileIdentity,
  hasCurrentOwner,
  isOwnerOnly,
  isProcessStartTimeTicks,
  loadStaleUsageEngineRendezvousOwner,
  processIsAlive,
  readProcessStartTimeTicks as processStartTimeTicks,
  readOpenedFileBounded,
  sameFileIdentity as sameIdentity,
} from '@ai-usage/usage-engine-control/node';
import { createStoreDirectories } from './created-store-directories';

const LOCK_FILE_SUFFIX = '.engine.lock';
const RENDEZVOUS_FILE_NAME = 'rendezvous.json';
const LOCK_METADATA_VERSION = 1;
const MAX_LOCK_METADATA_BYTES = 4096;
const LOCK_INITIALIZATION_DEADLINE_MS = 250;
const LOCK_INITIALIZATION_POLL_MS = 10;
const LOCK_ACQUISITION_ATTEMPTS = 8;
const LOCK_RECOVERY_POLL_MS = 10;
const LOCK_RECOVERY_SETTLE_DEADLINE_MS = 500;
const LOCK_LINK_SNAPSHOT_ATTEMPTS = 3;
const RENDEZVOUS_TEMPORARY_FILE_PATTERN =
  /^\.rendezvous-(\d+)-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.tmp$/;
const LOCK_TEMPORARY_FILE_PATTERN =
  /^\.ai-usage-engine-lock-(\d+)-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.tmp$/;
const LOCK_ACQUISITION_INTENT_PATTERN =
  /^\.ai-usage-engine-acquire-([0-9a-f]{16})-(\d+)-(none|\d+)-(\d{1,16})-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.intent$/;
const LOCK_RECOVERY_CLAIM_PATTERN =
  /^\.ai-usage-engine-recovery-([0-9a-f]{16})-(\d+)-(none|\d+)-(\d{1,16})-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.claim$/;
const MAX_STATE_DIRECTORY_ENTRIES = 4096;

interface ValidatedStateDirectory {
  readonly identity: FileIdentity;
  readonly path: string;
}

interface RecoveryOwner {
  readonly createdAtMs: number;
  readonly pid: number;
  readonly processStartTimeTicks: string | null;
}

interface AcquisitionIntent {
  readonly identity: FileIdentity;
  readonly owner: RecoveryOwner;
  readonly path: string;
}

interface UsageEngineLockMetadata {
  readonly createdAt: string;
  readonly databasePath: string;
  readonly hostname: string;
  readonly instanceId: UsageEngineInstanceId;
  readonly ownerId: string;
  readonly pid: number;
  readonly processStartTimeTicks: string | null;
  readonly stateDirectory: string;
  readonly version: typeof LOCK_METADATA_VERSION;
}

interface RecoveryClaim {
  readonly identity: FileIdentity;
  readonly metadata: UsageEngineLockMetadata;
  readonly owner: RecoveryOwner;
  readonly path: string;
}

class UnprovenPublishedLockRollbackError extends AggregateError {
  override readonly name = 'UnprovenPublishedLockRollbackError';
}

export class UsageEngineWriterLockContendedError extends Error {
  override readonly name = 'UsageEngineWriterLockContendedError';
}

export interface UsageEngineLock {
  readonly path: string;
  readonly release: () => Promise<void>;
}

type RecoveryClaimStep = 'adopted' | 'created' | 'elected' | 'listed' | 'opened' | 'surveyed' | 'unlinked';
type RecoveryClaimStepHook = ((step: RecoveryClaimStep, claimPath: string) => Promise<void>) | undefined;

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

const validateStateDirectoryStat = (directoryPath: string, stats: Stats): void => {
  if (stats.isSymbolicLink() || !stats.isDirectory() || !hasCurrentOwner(stats.uid) || !isOwnerOnly(stats.mode)) {
    throw new Error(`Usage engine state directory must be an owned directory: ${directoryPath}`);
  }
};

const ensurePrivateStateDirectory = async (directoryPath: string): Promise<ValidatedStateDirectory> => {
  const absolutePath = path.resolve(directoryPath);
  try {
    await mkdir(absolutePath, { mode: 0o700, recursive: true });
  } catch (error) {
    if (!errorHasCode(error, 'EEXIST')) {
      throw error;
    }
  }
  const before = await lstat(absolutePath);
  if (before.isSymbolicLink() || !before.isDirectory() || !hasCurrentOwner(before.uid)) {
    throw new Error(`Usage engine state directory must be an owned directory: ${absolutePath}`);
  }
  if (process.platform !== 'win32') {
    await chmod(absolutePath, 0o700);
  }
  const after = await lstat(absolutePath);
  validateStateDirectoryStat(absolutePath, after);
  if (!sameIdentity(before, after)) {
    throw new Error(`Usage engine state directory changed during validation: ${absolutePath}`);
  }
  const canonicalPath = await realpath(absolutePath);
  if (canonicalPath !== absolutePath) {
    throw new Error(`Usage engine state directory must be canonical: ${absolutePath}`);
  }
  return { identity: after, path: canonicalPath };
};

const inspectPrivateStateDirectory = async (directoryPath: string): Promise<ValidatedStateDirectory | undefined> => {
  const absolutePath = path.resolve(directoryPath);
  const stats = await lstat(absolutePath).catch((error: unknown) => {
    if (errorHasCode(error, 'ENOENT')) {
      return;
    }
    throw error;
  });
  if (!stats) {
    return;
  }
  validateStateDirectoryStat(absolutePath, stats);
  const canonicalPath = await realpath(absolutePath);
  if (canonicalPath !== absolutePath) {
    throw new Error(`Usage engine state directory must be canonical: ${absolutePath}`);
  }
  return { identity: stats, path: canonicalPath };
};

const assertStateDirectoryUnchanged = async (directory: ValidatedStateDirectory): Promise<void> => {
  const current = await lstat(directory.path).catch(() => undefined);
  if (!current) {
    throw new Error(`Usage engine state directory disappeared during use: ${directory.path}`);
  }
  validateStateDirectoryStat(directory.path, current);
  if (!sameIdentity(directory.identity, current)) {
    throw new Error(`Usage engine state directory changed during use: ${directory.path}`);
  }
};

interface ValidatedDatabaseLockTarget {
  readonly databasePath: string;
  readonly directory: ValidatedStateDirectory;
  readonly lockPath: string;
}

const validateDatabaseCandidate = (databasePath: string, stats: Stats | undefined): void => {
  if (stats && (stats.isSymbolicLink() || !stats.isFile() || stats.nlink > 1 || !hasCurrentOwner(stats.uid))) {
    throw new Error(`Usage engine database path is unsafe: ${databasePath}`);
  }
};

const DATABASE_DIRECTORY_UNPREPARED = 'Usage engine database directory could not be prepared for writer exclusion.';

interface StoreDirectoryCreation {
  readonly afterStoreDirectoryCreated: ((directory: string) => Promise<void>) | undefined;
  readonly beforeCreatedDirectoriesRecorded: ((directory: string) => Promise<void>) | undefined;
  readonly syncDirectory: ((directory: string) => void) | undefined;
}

// The creation rule is `created-store-directories.ts`'s. A refusal for a failed record comes after the safety
// checks, so a safety rejection stays first.
const createDatabaseLockTarget = async (
  absoluteDatabasePath: string,
  creation: StoreDirectoryCreation,
): Promise<ValidatedDatabaseLockTarget | undefined> => {
  const directoryPath = path.dirname(absoluteDatabasePath);
  const created = await createStoreDirectories(directoryPath, creation.beforeCreatedDirectoriesRecorded);
  if (!created) {
    return inspectDatabaseLockTarget(absoluteDatabasePath);
  }
  try {
    await creation.afterStoreDirectoryCreated?.(directoryPath);
    const target = await inspectDatabaseLockTarget(absoluteDatabasePath);
    created.assertRecorded();
    if (!target) {
      throw new Error(DATABASE_DIRECTORY_UNPREPARED);
    }
    created.assertStore(target.directory);
    created.syncParents(creation.syncDirectory);
    return target;
  } catch (error) {
    throw await created.refuse(error);
  }
};

const resolveDatabaseLockTarget = (
  databasePathValue: string,
  creation: StoreDirectoryCreation | undefined,
): Promise<ValidatedDatabaseLockTarget | undefined> => {
  const absoluteDatabasePath = path.resolve(databasePathValue);
  return creation
    ? createDatabaseLockTarget(absoluteDatabasePath, creation)
    : inspectDatabaseLockTarget(absoluteDatabasePath);
};

/**
 * An existing database's own name is resolved because a filesystem may answer to several spellings of it, and the
 * lock path must be the same for all of them.
 */
const inspectDatabaseLockTarget = async (
  absoluteDatabasePath: string,
): Promise<ValidatedDatabaseLockTarget | undefined> => {
  const directoryPath = path.dirname(absoluteDatabasePath);
  const directoryStats = await lstat(directoryPath).catch((error: unknown): Stats | undefined => {
    if (errorHasCode(error, 'ENOENT')) {
      return;
    }
    throw error;
  });
  if (!directoryStats) {
    return;
  }
  const canonicalDirectoryPath = await realpath(directoryPath);
  const directory = await inspectPrivateStateDirectory(canonicalDirectoryPath);
  if (!directory) {
    return;
  }
  const databaseStats = await lstat(absoluteDatabasePath).catch((error: unknown): Stats | undefined => {
    if (errorHasCode(error, 'ENOENT')) {
      return;
    }
    throw error;
  });
  validateDatabaseCandidate(absoluteDatabasePath, databaseStats);
  const databasePath = databaseStats
    ? await realpath(absoluteDatabasePath)
    : path.join(directory.path, path.basename(absoluteDatabasePath));
  return {
    databasePath,
    directory,
    lockPath: `${databasePath}${LOCK_FILE_SUFFIX}`,
  };
};

const recoveryOwnerIsLive = async (owner: Pick<RecoveryOwner, 'pid' | 'processStartTimeTicks'>): Promise<boolean> => {
  if (!processIsAlive(owner.pid)) {
    return false;
  }
  const currentStartTime = await processStartTimeTicks(owner.pid);
  return (
    owner.processStartTimeTicks === null ||
    currentStartTime === null ||
    owner.processStartTimeTicks === currentStartTime
  );
};

const lockScopeKey = (lockPath: string): string =>
  createHash('sha256').update(lockPath, 'utf8').digest('hex').slice(0, 16);

const recoveryOwnerFromMatch = (match: RegExpExecArray): RecoveryOwner | undefined => {
  const pid = Number(match[2]);
  const startTimeTicks = match[3] === 'none' ? null : match[3];
  const createdAtMs = Number(match[4]);
  if (
    !Number.isSafeInteger(pid) ||
    pid <= 0 ||
    !Number.isSafeInteger(createdAtMs) ||
    createdAtMs < 0 ||
    startTimeTicks === undefined
  ) {
    return;
  }
  return { createdAtMs, pid, processStartTimeTicks: startTimeTicks };
};

const recoveryOwnerFileSegment = (owner: RecoveryOwner): string =>
  `${owner.pid}-${owner.processStartTimeTicks ?? 'none'}-${owner.createdAtMs}-${randomUUID()}`;

/**
 * The one rule for every file a start names after itself (acquisition intent, recovery claim, lock temporary file):
 * it is abandoned as soon as its owner is proven dead, whatever the file's age. Proof is a PID with no process, or a
 * PID whose process started at another time than the owner recorded. An owner that cannot be proven dead (its PID is
 * alive and no start time tells it apart) is live for as long as that lasts.
 */
const recoveryOwnerIsAbandoned = async (
  owner: Pick<RecoveryOwner, 'pid' | 'processStartTimeTicks'>,
): Promise<boolean> => !(await recoveryOwnerIsLive(owner));

const hasExactKeys = (value: Record<string, unknown>, keys: readonly string[]): boolean => {
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  return actual.length === expected.length && actual.every((key, index) => key === expected[index]);
};

const parseLockMetadata = (text: string): UsageEngineLockMetadata | undefined => {
  try {
    const value: unknown = JSON.parse(text);
    if (
      typeof value !== 'object' ||
      value === null ||
      Array.isArray(value) ||
      !hasExactKeys(value as Record<string, unknown>, [
        'createdAt',
        'databasePath',
        'hostname',
        'instanceId',
        'ownerId',
        'pid',
        'processStartTimeTicks',
        'stateDirectory',
        'version',
      ])
    ) {
      return;
    }
    const record = value as Record<string, unknown>;
    if (
      record.version !== LOCK_METADATA_VERSION ||
      typeof record.createdAt !== 'string' ||
      Number.isNaN(Date.parse(record.createdAt)) ||
      typeof record.hostname !== 'string' ||
      typeof record.databasePath !== 'string' ||
      typeof record.ownerId !== 'string' ||
      typeof record.stateDirectory !== 'string' ||
      !(typeof record.pid === 'number' && Number.isSafeInteger(record.pid) && record.pid > 0) ||
      !(record.processStartTimeTicks === null || isProcessStartTimeTicks(record.processStartTimeTicks))
    ) {
      return;
    }
    return {
      createdAt: record.createdAt,
      databasePath: record.databasePath,
      hostname: record.hostname,
      instanceId: parseUsageEngineInstanceId(record.instanceId),
      ownerId: record.ownerId,
      pid: record.pid,
      processStartTimeTicks: record.processStartTimeTicks,
      stateDirectory: record.stateDirectory,
      version: LOCK_METADATA_VERSION,
    };
  } catch {
    // Unparseable lock metadata reads as absent.
  }
};

const removeLockIfUnchanged = async (lockPath: string, identity: FileIdentity): Promise<boolean> => {
  const current = await lstat(lockPath).catch(() => undefined);
  if (!(current?.isFile() && !current.isSymbolicLink() && sameIdentity(current, identity))) {
    return false;
  }
  try {
    await unlink(lockPath);
    return true;
  } catch (error) {
    if (errorHasCode(error, 'ENOENT')) {
      return false;
    }
    throw error;
  }
};

const removePrivateFileIfUnchanged = async (filePath: string, identity: FileIdentity): Promise<boolean> => {
  const current = await lstat(filePath).catch(() => undefined);
  if (
    !current?.isFile() ||
    current.isSymbolicLink() ||
    !sameIdentity(current, identity) ||
    !hasCurrentOwner(current.uid) ||
    !isOwnerOnly(current.mode)
  ) {
    return false;
  }
  return await removeLockIfUnchanged(filePath, identity);
};

const createAcquisitionIntent = async (
  lockPath: string,
  directory: ValidatedStateDirectory,
  owner: RecoveryOwner,
): Promise<AcquisitionIntent> => {
  await assertStateDirectoryUnchanged(directory);
  const intentPath = path.join(
    directory.path,
    `.ai-usage-engine-acquire-${lockScopeKey(lockPath)}-${recoveryOwnerFileSegment(owner)}.intent`,
  );
  const intentFile = await open(intentPath, 'wx', 0o600);
  try {
    const stats = await intentFile.stat();
    if (
      !stats.isFile() ||
      stats.nlink !== 1 ||
      stats.size !== 0 ||
      !hasCurrentOwner(stats.uid) ||
      !isOwnerOnly(stats.mode)
    ) {
      throw new Error(`Usage engine lock acquisition intent is unsafe: ${intentPath}`);
    }
    return { identity: stats, owner, path: intentPath };
  } catch (error) {
    await removeLockIfUnchanged(intentPath, await intentFile.stat()).catch(() => undefined);
    throw error;
  } finally {
    await intentFile.close().catch(() => undefined);
  }
};

const listAcquisitionIntents = async (
  lockPath: string,
  directory: ValidatedStateDirectory,
): Promise<AcquisitionIntent[]> => {
  await assertStateDirectoryUnchanged(directory);
  const expectedScopeKey = lockScopeKey(lockPath);
  const intents: AcquisitionIntent[] = [];
  let entryCount = 0;
  const entries = await opendir(directory.path);
  for await (const entry of entries) {
    entryCount++;
    if (entryCount > MAX_STATE_DIRECTORY_ENTRIES) {
      throw new Error(`Usage engine lock acquisition intent scan was bounded and preserved: ${lockPath}`);
    }
    const match = LOCK_ACQUISITION_INTENT_PATTERN.exec(entry.name);
    if (!match || match[1] !== expectedScopeKey) {
      continue;
    }
    const owner = recoveryOwnerFromMatch(match);
    if (!owner) {
      throw new Error(`Usage engine lock acquisition intent name was invalid and preserved: ${entry.name}`);
    }
    const intentPath = path.join(directory.path, entry.name);
    const stats = await lstatClaimPath(intentPath);
    if (typeof stats === 'string') {
      // A losing acquirer may remove its own validated intent between readdir and lstat.
      continue;
    }
    if (
      !stats.isFile() ||
      stats.isSymbolicLink() ||
      stats.nlink !== 1 ||
      stats.size !== 0 ||
      !hasCurrentOwner(stats.uid) ||
      !isOwnerOnly(stats.mode)
    ) {
      throw new Error(`Usage engine lock acquisition intent was suspicious and preserved: ${intentPath}`);
    }
    intents.push({ identity: stats, owner, path: intentPath });
  }
  return intents;
};

const scavengeAbandonedAcquisitionIntents = async (
  lockPath: string,
  directory: ValidatedStateDirectory,
  ownIntent: AcquisitionIntent,
): Promise<void> => {
  const intents = await listAcquisitionIntents(lockPath, directory);
  for (const intent of intents) {
    if (
      intent.path !== ownIntent.path &&
      (await recoveryOwnerIsAbandoned(intent.owner)) &&
      !(await removeAbandonedFile(intent.path, intent.identity))
    ) {
      throw new Error(`Usage engine abandoned acquisition intent changed during scavenging: ${intent.path}`);
    }
  }
};

/**
 * `absent` when the path names nothing, `unreadable` when it could not be inspected for another reason. An `lstat` that
 * races the file's `unlink` can report the inode with no link left: that name is being removed, so it is absent too.
 */
const lstatClaimPath = (claimPath: string): Promise<Stats | 'absent' | 'unreadable'> =>
  lstat(claimPath).then(
    (stats) => (stats.nlink === 0 ? 'absent' : stats),
    (error: unknown) => (errorHasCode(error, 'ENOENT') ? 'absent' : 'unreadable'),
  );

/** Removes an abandoned owner's file. One already gone was removed by a peer that found the same owner dead. */
const removeAbandonedFile = async (filePath: string, identity: FileIdentity): Promise<boolean> =>
  (await removePrivateFileIfUnchanged(filePath, identity)) || (await lstatClaimPath(filePath)) === 'absent';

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
const listRecoveryClaims = async (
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

const createRecoveryClaim = async (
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

const lstatUnlessAbsent = (filePath: string): Promise<Stats | undefined> =>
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
const electOrWithdrawRecoveryClaim = async (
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

const adoptAbandonedRecoveryClaim = async (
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
const drainOrYieldRecoveryClaim = async (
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
const removeClaimedStaleFinal = async (lockPath: string, claim: RecoveryClaim): Promise<void> => {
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
const claimHoldsStaleLockAlone = async (claim: RecoveryClaim): Promise<boolean> => {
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
const undoFailedRecovery = async (lockPath: string, claim: RecoveryClaim, error: unknown): Promise<unknown> => {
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
const rollBackRecoveryClaim = async (lockPath: string, claim: RecoveryClaim): Promise<void> => {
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

const scavengeAbandonedLockTemporaryFiles = async (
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

const inspectExistingLock = async (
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

const lockOwnerIsLive = async (metadata: UsageEngineLockMetadata): Promise<boolean> => {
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

const recoverStaleLock = async (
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

type LockFile = Awaited<ReturnType<typeof open>>;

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
