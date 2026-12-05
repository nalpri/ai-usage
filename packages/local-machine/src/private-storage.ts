import fs from 'node:fs';
import path from 'node:path';

const privateDirectoryMode = 0o700;

const assertOwnedDirectory = (directory: string): void => {
  const existing = fs.lstatSync(directory, { throwIfNoEntry: false });
  if (existing?.isSymbolicLink() || (existing && !existing.isDirectory())) {
    throw new Error(`ai-usage private directory is unsafe: ${directory}`);
  }
};

const syncDirectory = (directory: string): void => {
  const descriptor = fs.openSync(directory, 'r');
  try {
    fs.fsyncSync(descriptor);
  } finally {
    fs.closeSync(descriptor);
  }
};

// A directory's entry lives in its parent, so the parent of every directory created here is synced: a power
// loss must not drop the directory a durable write then lands in, such as the first-run config directory.
// `mkdirSync` with `recursive` returns the first directory it created; every one from there down is new.
const syncParentsOfCreatedDirectories = (firstCreated: string, directory: string): void => {
  const first = path.resolve(firstCreated);
  for (let created = path.resolve(directory); ; created = path.dirname(created)) {
    const parent = path.dirname(created);
    syncDirectory(parent);
    if (created === first || parent === created) {
      return;
    }
  }
};

export const ensurePrivateDirectory = (directory: string): void => {
  assertOwnedDirectory(directory);
  const firstCreated = fs.mkdirSync(directory, { mode: privateDirectoryMode, recursive: true });
  // Windows can neither chmod to owner-only nor open a directory for fsync.
  if (process.platform !== 'win32') {
    fs.chmodSync(directory, privateDirectoryMode);
    if (firstCreated !== undefined) {
      syncParentsOfCreatedDirectories(firstCreated, directory);
    }
  }
};

export const assertPrivateAuthoritativeFile = (filePath: string): void => {
  const existing = fs.lstatSync(filePath, { throwIfNoEntry: false });
  if (!existing) {
    return;
  }
  if (existing.isSymbolicLink() || !existing.isFile() || existing.nlink !== 1) {
    throw new Error(`ai-usage private authoritative file is unsafe: ${filePath}`);
  }
};
