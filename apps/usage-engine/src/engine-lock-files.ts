/**
 * The writer lock's shared ground (`engine-lock.ts` is the entry point): its constants and record types, the private
 * state directory, the database lock target, the owners named in a start's own files, the lock metadata, the removal of
 * a file only while it is unchanged, and the acquisition intents.
 */
import { createHash, randomUUID } from 'node:crypto';
import type { Stats } from 'node:fs';
import { chmod, lstat, mkdir, open, opendir, realpath, unlink } from 'node:fs/promises';
import path from 'node:path';
import { parseUsageEngineInstanceId, type UsageEngineInstanceId } from '@ai-usage/usage-engine-control';
import {
  errorHasCode,
  type FileIdentity,
  hasCurrentOwner,
  isOwnerOnly,
  isProcessStartTimeTicks,
  processIsAlive,
  readProcessStartTimeTicks as processStartTimeTicks,
  sameFileIdentity as sameIdentity,
} from '@ai-usage/usage-engine-control/node';
import { createStoreDirectories } from './created-store-directories';

export const LOCK_FILE_SUFFIX = '.engine.lock';
export const RENDEZVOUS_FILE_NAME = 'rendezvous.json';
export const LOCK_METADATA_VERSION = 1;
export const MAX_LOCK_METADATA_BYTES = 4096;
export const LOCK_INITIALIZATION_DEADLINE_MS = 250;
export const LOCK_INITIALIZATION_POLL_MS = 10;
export const LOCK_ACQUISITION_ATTEMPTS = 8;
export const LOCK_RECOVERY_POLL_MS = 10;
export const LOCK_RECOVERY_SETTLE_DEADLINE_MS = 500;
export const LOCK_LINK_SNAPSHOT_ATTEMPTS = 3;
export const RENDEZVOUS_TEMPORARY_FILE_PATTERN =
  /^\.rendezvous-(\d+)-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.tmp$/;
export const LOCK_TEMPORARY_FILE_PATTERN =
  /^\.ai-usage-engine-lock-(\d+)-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.tmp$/;
const LOCK_ACQUISITION_INTENT_PATTERN =
  /^\.ai-usage-engine-acquire-([0-9a-f]{16})-(\d+)-(none|\d+)-(\d{1,16})-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.intent$/;
export const LOCK_RECOVERY_CLAIM_PATTERN =
  /^\.ai-usage-engine-recovery-([0-9a-f]{16})-(\d+)-(none|\d+)-(\d{1,16})-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.claim$/;
export const MAX_STATE_DIRECTORY_ENTRIES = 4096;

export interface ValidatedStateDirectory {
  readonly identity: FileIdentity;
  readonly path: string;
}

export interface RecoveryOwner {
  readonly createdAtMs: number;
  readonly pid: number;
  readonly processStartTimeTicks: string | null;
}

export interface AcquisitionIntent {
  readonly identity: FileIdentity;
  readonly owner: RecoveryOwner;
  readonly path: string;
}

export interface UsageEngineLockMetadata {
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

export interface RecoveryClaim {
  readonly identity: FileIdentity;
  readonly metadata: UsageEngineLockMetadata;
  readonly owner: RecoveryOwner;
  readonly path: string;
}

export class UnprovenPublishedLockRollbackError extends AggregateError {
  override readonly name = 'UnprovenPublishedLockRollbackError';
}

export class UsageEngineWriterLockContendedError extends Error {
  override readonly name = 'UsageEngineWriterLockContendedError';
}

export type RecoveryClaimStep = 'adopted' | 'created' | 'elected' | 'listed' | 'opened' | 'surveyed' | 'unlinked';
export type RecoveryClaimStepHook = ((step: RecoveryClaimStep, claimPath: string) => Promise<void>) | undefined;

export type LockFile = Awaited<ReturnType<typeof open>>;

const validateStateDirectoryStat = (directoryPath: string, stats: Stats): void => {
  if (stats.isSymbolicLink() || !stats.isDirectory() || !hasCurrentOwner(stats.uid) || !isOwnerOnly(stats.mode)) {
    throw new Error(`Usage engine state directory must be an owned directory: ${directoryPath}`);
  }
};

export const ensurePrivateStateDirectory = async (directoryPath: string): Promise<ValidatedStateDirectory> => {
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

export const inspectPrivateStateDirectory = async (
  directoryPath: string,
): Promise<ValidatedStateDirectory | undefined> => {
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

export const assertStateDirectoryUnchanged = async (directory: ValidatedStateDirectory): Promise<void> => {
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

export const DATABASE_DIRECTORY_UNPREPARED =
  'Usage engine database directory could not be prepared for writer exclusion.';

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

export const resolveDatabaseLockTarget = (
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

export const lockScopeKey = (lockPath: string): string =>
  createHash('sha256').update(lockPath, 'utf8').digest('hex').slice(0, 16);

export const recoveryOwnerFromMatch = (match: RegExpExecArray): RecoveryOwner | undefined => {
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

export const recoveryOwnerFileSegment = (owner: RecoveryOwner): string =>
  `${owner.pid}-${owner.processStartTimeTicks ?? 'none'}-${owner.createdAtMs}-${randomUUID()}`;

/**
 * The one rule for every file a start names after itself (acquisition intent, recovery claim, lock temporary file):
 * it is abandoned as soon as its owner is proven dead, whatever the file's age. Proof is a PID with no process, or a
 * PID whose process started at another time than the owner recorded. An owner that cannot be proven dead (its PID is
 * alive and no start time tells it apart) is live for as long as that lasts.
 */
export const recoveryOwnerIsAbandoned = async (
  owner: Pick<RecoveryOwner, 'pid' | 'processStartTimeTicks'>,
): Promise<boolean> => !(await recoveryOwnerIsLive(owner));

const hasExactKeys = (value: Record<string, unknown>, keys: readonly string[]): boolean => {
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  return actual.length === expected.length && actual.every((key, index) => key === expected[index]);
};

export const parseLockMetadata = (text: string): UsageEngineLockMetadata | undefined => {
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

export const removeLockIfUnchanged = async (lockPath: string, identity: FileIdentity): Promise<boolean> => {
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

export const removePrivateFileIfUnchanged = async (filePath: string, identity: FileIdentity): Promise<boolean> => {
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

export const createAcquisitionIntent = async (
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

export const listAcquisitionIntents = async (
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

export const scavengeAbandonedAcquisitionIntents = async (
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
export const lstatClaimPath = (claimPath: string): Promise<Stats | 'absent' | 'unreadable'> =>
  lstat(claimPath).then(
    (stats) => (stats.nlink === 0 ? 'absent' : stats),
    (error: unknown) => (errorHasCode(error, 'ENOENT') ? 'absent' : 'unreadable'),
  );

/** Removes an abandoned owner's file. One already gone was removed by a peer that found the same owner dead. */
export const removeAbandonedFile = async (filePath: string, identity: FileIdentity): Promise<boolean> =>
  (await removePrivateFileIfUnchanged(filePath, identity)) || (await lstatClaimPath(filePath)) === 'absent';
