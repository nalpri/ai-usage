import { chmod, mkdir, readFile, readlink, realpath, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { sha256, type TreeEntry, walkTree } from '../digest';
import { errorCode, VerificationRefusal } from '../refusal';

/** Host directories of one sandbox. Everything the product may write sits below `work` or `effects`. */
export interface World {
  /** Call logs of the fake tools, apart from the product's own files. */
  readonly effects: string;
  readonly root: string;
  /** Fake executables, read-only for the product. */
  readonly tools: string;
  readonly work: string;
}

export const WORLD_DIRECTORIES = ['effects', 'tools', 'work'] as const;
const OWNER_ONLY = 0o700;

export const createWorld = async (root: string): Promise<World> => {
  await mkdir(root, { mode: OWNER_ONLY });
  for (const name of [...WORLD_DIRECTORIES, 'work/home', 'work/tmp']) {
    await mkdir(path.join(root, name), { mode: OWNER_ONLY });
  }
  return {
    effects: path.join(root, 'effects'),
    root,
    tools: path.join(root, 'tools'),
    work: path.join(root, 'work'),
  };
};

const pathEscape = (relativePath: string): VerificationRefusal =>
  new VerificationRefusal('fixture.path-escape', `${JSON.stringify(relativePath)} leaves the fixture root.`);

const nearestExisting = async (absolutePath: string): Promise<string> => {
  try {
    return await realpath(absolutePath);
  } catch (error) {
    if (errorCode(error) === 'ENOENT') {
      return nearestExisting(path.dirname(absolutePath));
    }
    throw error;
  }
};

/** Refuses, without touching the file system, a path that is absolute or climbs out of its root. */
export const assertRelativePath = (relativePath: string): string => {
  const normalized = path.normalize(relativePath);
  if (normalized === '.' || path.isAbsolute(relativePath) || normalized === '..' || normalized.startsWith('../')) {
    throw pathEscape(relativePath);
  }
  return normalized;
};

/** The host path of a fixture file. A path leaving `base`, by `..` or through a symlink, is refused. */
export const containedPath = async (base: string, relativePath: string): Promise<string> => {
  const absolutePath = path.join(base, assertRelativePath(relativePath));
  const anchor = await nearestExisting(absolutePath);
  const realBase = await realpath(base);
  if (anchor !== realBase && !anchor.startsWith(`${realBase}${path.sep}`)) {
    throw pathEscape(relativePath);
  }
  return absolutePath;
};

export const writeFixture = async (
  base: string,
  relativePath: string,
  content: string | Uint8Array,
  mode = 0o600,
): Promise<string> => {
  const target = await containedPath(base, relativePath);
  await mkdir(path.dirname(target), { mode: OWNER_ONLY, recursive: true });
  // Replaced by rename: a running process keeps the file it opened, and a read-only one can be rewritten.
  const staged = `${target}.staged`;
  await writeFile(staged, content, { mode });
  await chmod(staged, mode);
  await rename(staged, target);
  return target;
};

/** Path, kind, mode and content of everything below a directory: the ground truth for "nothing was written". */
export type Manifest = ReadonlyMap<string, string>;

const describeEntry = async (directory: string, { kind, mode, path: relativePath }: TreeEntry): Promise<string> => {
  const absolutePath = path.join(directory, relativePath);
  if (kind === 'symlink') {
    return `symlink ${await readlink(absolutePath)}`;
  }
  return kind === 'file'
    ? `file ${mode.toString(8)} ${sha256(await readFile(absolutePath))}`
    : `${kind} ${mode.toString(8)}`;
};

export const captureManifest = async (directory: string): Promise<Manifest> => {
  const manifest = new Map<string, string>();
  for (const entry of await walkTree(directory)) {
    manifest.set(entry.path, await describeEntry(directory, entry));
  }
  return manifest;
};

export interface FileChange {
  readonly change: 'added' | 'modified' | 'removed';
  readonly path: string;
}

export const manifestChanges = (before: Manifest, after: Manifest): FileChange[] => {
  const paths = [...new Set([...before.keys(), ...after.keys()])].sort();
  return paths.flatMap((entry): FileChange[] => {
    const previous = before.get(entry);
    const current = after.get(entry);
    if (previous === current) {
      return [];
    }
    if (previous === undefined) {
      return [{ change: 'added', path: entry }];
    }
    return [{ change: current === undefined ? 'removed' : 'modified', path: entry }];
  });
};

export const removeWorld = (world: World): Promise<void> => rm(world.root, { force: true, recursive: true });
