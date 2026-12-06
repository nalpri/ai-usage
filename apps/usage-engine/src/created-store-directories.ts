/**
 * The directories one engine start creates on its store path, and what the start owes them.
 *
 * A start creates the missing directories one non-recursive `mkdir` at a time; a directory is this start's only
 * when its own `mkdir` created it (`EEXIST` means another start did). The rule: a start that resolves has synced
 * the parent of every directory it created, or could not open that parent (skipped, as on Windows); a directory
 * another start created is durable only once that start synced its parent, so with two starts at once a crash
 * can still drop a store directory the resolved start did not create. A start refused before its store directory
 * is validated and synced (before the lock target is returned) removes what it created, deepest first, and when
 * it cannot (something else already wrote into the directory, its path changed, or it could not be recorded) the
 * refusal carries that failure as its cause; a refusal after that point is not this rule's. Later starts sync only
 * the parents of what they create themselves. An existing entry on the store path that is not a directory is not
 * created over and the start creates nothing: at the store path the lock target's checks refuse it; in place of
 * an ancestor the lookup of the path fails (`ENOTDIR`). The rule holds for crashes, refused starts and two honest
 * starts at once. It does not cover a process of the same user replacing path components during the start: such
 * a process can already read and write the store.
 */
import type { Stats } from 'node:fs';
import { lstat, mkdir, realpath, rmdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { errorHasCode, type FileIdentity, sameFileIdentity as sameIdentity } from '@ai-usage/usage-engine-control/node';
import { syncParentsOfCreatedDirectories } from '@ai-usage/usage-store/reader';

/** The store directory's entry could not be synced to disk; the start fails before any lock file is written. */
class UsageEngineStoreDirectorySyncError extends Error {
  override readonly name = 'UsageEngineStoreDirectorySyncError';
}

interface CreatedDirectory {
  readonly canonicalParent: string;
  readonly identity: Stats;
  /** The canonical path, so the removal and the sync do not go through a symlink repointed after the record. */
  readonly path: string;
  /** The path this start passed to `mkdir`. */
  readonly requested: string;
}

export interface CreatedStoreDirectories {
  /** Throws the refusal for a directory this start created and could not record. */
  readonly assertRecorded: () => void;
  /** Throws unless `directory` is the store directory this start created, when this start created it. */
  readonly assertStore: (directory: { readonly identity: FileIdentity; readonly path: string }) => void;
  /** Removes what this start created and returns `failure`, with a failed removal attached as its cause. */
  readonly refuse: (failure: unknown) => Promise<unknown>;
  /** Syncs the recorded canonical parent of every directory this start created, deepest first. */
  readonly syncParents: (sync: ((directory: string) => void) | undefined) => void;
}

const storeDirectoryChanged = (directoryPath: string): Error =>
  new Error(`Usage engine store directory changed during start; its created directories remain: ${directoryPath}`);

const storeDirectoryReplaced = (directoryPath: string): Error =>
  new Error(`Usage engine store directory was replaced during start: ${directoryPath}`);

const createdDirectoriesUnrecorded = (directoryPath: string, cause: unknown): Error =>
  new Error(`Usage engine store directories this start created could not be recorded; they remain: ${directoryPath}`, {
    cause,
  });

// The removal never replaces the error that refused the start: its failure is attached as that error's cause.
const attachRemainingCause = (failure: unknown, second: unknown): unknown => {
  if (!(failure instanceof Error)) {
    return new AggregateError([failure, second], 'Usage engine start failed and its store directories remain.');
  }
  failure.cause =
    failure.cause === undefined
      ? second
      : new AggregateError([failure.cause, second], 'Usage engine start failed and its store directories remain.');
  return failure;
};

// True only when this call's own `mkdir` created the directory; an existing directory belongs to someone else.
const makeOwnDirectory = async (directory: string): Promise<boolean> => {
  try {
    await mkdir(directory, { mode: 0o700 });
    return true;
  } catch (error) {
    if (errorHasCode(error, 'EEXIST') && (await stat(directory).catch(() => undefined))?.isDirectory()) {
      return false;
    }
    throw error;
  }
};

// Read right after the directory's own `mkdir`: its identity, and the canonical path of its parent, which must be
// `expectedParent` once this start recorded a directory above it, whoever created the directories in between.
const recordCreated = async (directory: string, expectedParent: string | undefined): Promise<CreatedDirectory> => {
  const identity = await lstat(directory);
  const canonicalParent = await realpath(path.dirname(directory));
  if (
    identity.isSymbolicLink() ||
    !identity.isDirectory() ||
    (expectedParent !== undefined && expectedParent !== canonicalParent)
  ) {
    throw storeDirectoryChanged(directory);
  }
  return {
    canonicalParent,
    identity,
    path: path.join(canonicalParent, path.basename(directory)),
    requested: directory,
  };
};

// Removes deepest first. A directory already gone counts as removed; one something else already wrote into is not
// empty. A directory whose identity or parent no longer matches the record is left, with everything above it, so
// the removal never follows a symlink swapped into the chain.
const removeCreatedDirectories = async (created: readonly CreatedDirectory[]): Promise<void> => {
  for (const directory of [...created].reverse()) {
    const current = await lstat(directory.path).catch((error: unknown) => {
      if (errorHasCode(error, 'ENOENT')) {
        return;
      }
      throw error;
    });
    if (!current) {
      continue;
    }
    if (
      current.isSymbolicLink() ||
      !current.isDirectory() ||
      !sameIdentity(directory.identity, current) ||
      (await realpath(path.dirname(directory.path))) !== directory.canonicalParent
    ) {
      throw storeDirectoryChanged(directory.path);
    }
    await rmdir(directory.path).catch((error: unknown) => {
      if (!errorHasCode(error, 'ENOENT')) {
        throw error;
      }
    });
  }
};

const removeCreatedDirectoriesAfter = async (
  failure: unknown,
  created: readonly CreatedDirectory[],
): Promise<unknown> => {
  try {
    await removeCreatedDirectories(created);
  } catch (removalError) {
    return attachRemainingCause(failure, removalError);
  }
  return failure;
};

// The directories from the deepest existing ancestor down to `directoryPath`, shallowest first.
const missingDirectories = async (directoryPath: string): Promise<readonly string[]> => {
  const missing: string[] = [];
  for (let current = directoryPath; ; current = path.dirname(current)) {
    const existing = await lstat(current).catch((error: unknown) => {
      if (errorHasCode(error, 'ENOENT')) {
        return;
      }
      throw error;
    });
    if (existing || path.dirname(current) === current) {
      return missing.reverse();
    }
    missing.push(current);
  }
};

interface Creation {
  readonly created: readonly CreatedDirectory[];
  readonly unrecorded: Error | undefined;
}

// Creates each missing directory with its own `mkdir` and records it right after. A failed record stops the
// creation: what was created is no longer known, so nothing is removed and the refusal says the directories remain.
const createMissingDirectories = async (
  directoryPath: string,
  beforeRecorded: ((directory: string) => Promise<void>) | undefined,
): Promise<Creation> => {
  const created: CreatedDirectory[] = [];
  // The canonical path the next directory's parent must have, from the first directory this start recorded down.
  let expectedParent: string | undefined;
  try {
    for (const directory of await missingDirectories(directoryPath)) {
      if (!(await makeOwnDirectory(directory))) {
        expectedParent = expectedParent === undefined ? undefined : path.join(expectedParent, path.basename(directory));
        continue;
      }
      try {
        await beforeRecorded?.(directory);
        const record = await recordCreated(directory, expectedParent);
        created.push(record);
        expectedParent = record.path;
      } catch (error) {
        return { created: [], unrecorded: createdDirectoriesUnrecorded(directoryPath, error) };
      }
    }
  } catch (error) {
    throw await removeCreatedDirectoriesAfter(error, created);
  }
  return { created, unrecorded: undefined };
};

/**
 * Creates the missing directories of `directoryPath` for one engine start. Returns `undefined` when this start
 * created none: then it owes nothing. `beforeRecorded` is test fault injection between a directory's own `mkdir`
 * and its record.
 */
export const createStoreDirectories = async (
  directoryPath: string,
  beforeRecorded?: (directory: string) => Promise<void>,
): Promise<CreatedStoreDirectories | undefined> => {
  const { created, unrecorded } = await createMissingDirectories(directoryPath, beforeRecorded);
  if (created.length === 0 && unrecorded === undefined) {
    return;
  }
  const store = created.find((directory) => directory.requested === directoryPath);
  return {
    assertRecorded: () => {
      if (unrecorded) {
        throw unrecorded;
      }
    },
    assertStore: (directory) => {
      if (store && (directory.path !== store.path || !sameIdentity(store.identity, directory.identity))) {
        throw storeDirectoryReplaced(directoryPath);
      }
    },
    refuse: (failure) => {
      if (unrecorded) {
        return Promise.resolve(failure === unrecorded ? failure : attachRemainingCause(failure, unrecorded));
      }
      return removeCreatedDirectoriesAfter(failure, created);
    },
    syncParents: (sync) => {
      try {
        for (const directory of [...created].reverse()) {
          syncParentsOfCreatedDirectories(directory.path, directory.path, sync);
        }
      } catch (syncError) {
        throw new UsageEngineStoreDirectorySyncError(
          `Usage engine store directory could not be synced to disk: ${directoryPath}`,
          { cause: syncError },
        );
      }
    },
  };
};
