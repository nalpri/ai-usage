import type { Stats } from 'node:fs';
import fs from 'node:fs';
import path from 'node:path';

const privateDirectoryMode = 0o700;
const privateFileMode = 0o600;
// biome-ignore lint/suspicious/noBitwiseOperators: Node file-open flags are a documented bitmask API.
const createNewFileFlags = fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY;

interface PrivateStorePathIdentity {
  readonly device: number;
  readonly inode: number;
}

export interface PrivateStoreConfirmationIdentity {
  readonly database: PrivateStorePathIdentity;
  readonly directory: PrivateStorePathIdentity;
}

const pathIdentity = (stat: Stats): PrivateStorePathIdentity => ({
  device: stat.dev,
  inode: stat.ino,
});

const assertOwnerOnly = (stat: Stats, candidate: string, expectedMode: number): void => {
  if (process.platform === 'win32') {
    return;
  }
  const currentUserId = typeof process.getuid === 'function' ? process.getuid() : undefined;
  if (currentUserId !== undefined && stat.uid !== currentUserId) {
    throw new Error(`usage-store path is not owned by the current user: ${candidate}`);
  }
  if (stat.mode % 0o1_0000 !== expectedMode) {
    throw new Error(`usage-store path is not owner-only: ${candidate}`);
  }
};

export const inspectPrivateStoreForConfirmation = (filePath: string): PrivateStoreConfirmationIdentity => {
  const directory = path.dirname(filePath);
  const directoryStat = fs.lstatSync(directory, { throwIfNoEntry: false });
  if (!(directoryStat?.isDirectory() && !directoryStat.isSymbolicLink())) {
    throw new Error(`usage-store directory is unsafe for confirmation: ${directory}`);
  }
  assertOwnerOnly(directoryStat, directory, privateDirectoryMode);

  let databaseIdentity: PrivateStorePathIdentity | undefined;
  for (const [candidate, required] of [
    [filePath, true],
    [`${filePath}-wal`, false],
    [`${filePath}-shm`, false],
  ] as const) {
    const stat = fs.lstatSync(candidate, { throwIfNoEntry: false });
    if (!stat) {
      if (required) {
        throw new Error('usage-store database is unavailable for confirmation');
      }
      continue;
    }
    if (stat.isSymbolicLink() || !stat.isFile() || stat.nlink > 1) {
      throw new Error(`usage-store file is unsafe for confirmation: ${candidate}`);
    }
    assertOwnerOnly(stat, candidate, privateFileMode);
    if (candidate === filePath) {
      databaseIdentity = pathIdentity(stat);
    }
  }
  if (!databaseIdentity) {
    throw new Error('usage-store database is unavailable for confirmation');
  }
  return { database: databaseIdentity, directory: pathIdentity(directoryStat) };
};

export const revalidatePrivateStoreForConfirmation = (
  filePath: string,
  expected: PrivateStoreConfirmationIdentity,
): void => {
  const current = inspectPrivateStoreForConfirmation(filePath);
  if (process.platform === 'win32') {
    return;
  }
  // Device/inode checks narrow accidental replacement around open/BEGIN. The token binds semantic state, not
  // filesystem identity, and this does not claim protection from a hostile same-UID actor performing an ABA swap.
  if (
    current.directory.device !== expected.directory.device ||
    current.directory.inode !== expected.directory.inode ||
    current.database.device !== expected.database.device ||
    current.database.inode !== expected.database.inode
  ) {
    throw new Error('usage-store identity changed during confirmation');
  }
};

export const syncPath = (target: string): void => {
  const descriptor = fs.openSync(target, 'r');
  try {
    fs.fsyncSync(descriptor);
  } finally {
    fs.closeSync(descriptor);
  }
};

// Windows cannot open a directory for fsync; there the files' own syncs are all that is available.
export const syncDirectory = (directory: string, platform: NodeJS.Platform = process.platform): void => {
  if (platform !== 'win32') {
    syncPath(directory);
  }
};

// A directory this process may not open for reading is the Windows case again: the files' own syncs are all that
// is available. Only the open's EACCES or EPERM is skipped; a failed fsync, or any other failed open, still fails.
const cannotBeOpened = (error: unknown): boolean =>
  typeof error === 'object' &&
  error !== null &&
  'syscall' in error &&
  error.syscall === 'open' &&
  'code' in error &&
  (error.code === 'EACCES' || error.code === 'EPERM');

const syncEachParentOfCreatedDirectories = (
  firstCreated: string,
  directory: string,
  sync: (directory: string) => void,
): void => {
  const first = path.resolve(firstCreated);
  for (let created = path.resolve(directory); ; created = path.dirname(created)) {
    const parent = path.dirname(created);
    sync(parent);
    if (created === first || parent === created) {
      return;
    }
  }
};

// A directory's entry lives in its parent, so the parent of every directory created for the store is synced: a
// power loss must not drop the directory that holds the store. A parent this process may not open is skipped, as
// on Windows. `mkdirSync` with `recursive` returns the first directory it created; every one from there down to
// `directory` is new.
export const syncParentsOfCreatedDirectories = (
  firstCreated: string,
  directory: string,
  sync: (directory: string) => void = syncDirectory,
): void => {
  syncEachParentOfCreatedDirectories(firstCreated, directory, (parent) => {
    try {
      sync(parent);
    } catch (error) {
      if (!cannotBeOpened(error)) {
        throw error;
      }
    }
  });
};

// A backup is reported committed only once the directory that holds it is durable, so here a parent that cannot be
// opened fails the backup instead of being skipped.
export const syncParentsOfCreatedBackupDirectories = (
  firstCreated: string,
  directory: string,
  sync: (directory: string) => void = syncDirectory,
): void => {
  syncEachParentOfCreatedDirectories(firstCreated, directory, sync);
};

export const preparePrivateStoreFile = (
  filePath: string,
  sync: (directory: string) => void = (directory) => syncDirectory(directory),
): void => {
  const directory = path.dirname(filePath);
  const directoryStat = fs.lstatSync(directory, { throwIfNoEntry: false });
  if (directoryStat?.isSymbolicLink() || (directoryStat && !directoryStat.isDirectory())) {
    throw new Error(`usage-store directory is unsafe: ${directory}`);
  }
  const firstCreated = fs.mkdirSync(directory, { mode: privateDirectoryMode, recursive: true });
  if (process.platform !== 'win32') {
    fs.chmodSync(directory, privateDirectoryMode);
  }
  if (firstCreated !== undefined) {
    syncParentsOfCreatedDirectories(firstCreated, directory, sync);
  }
  for (const candidate of [filePath, `${filePath}-wal`, `${filePath}-shm`]) {
    const stat = fs.lstatSync(candidate, { throwIfNoEntry: false });
    if (!stat) {
      continue;
    }
    if (stat.isSymbolicLink() || !stat.isFile() || stat.nlink > 1) {
      throw new Error(`usage-store file is unsafe: ${candidate}`);
    }
    if (process.platform !== 'win32') {
      fs.chmodSync(candidate, privateFileMode);
    }
  }
  if (!fs.existsSync(filePath)) {
    fs.closeSync(fs.openSync(filePath, createNewFileFlags, privateFileMode));
    // The new file's name lives in the store directory: it is durable only once that directory is synced.
    sync(directory);
  }
};
