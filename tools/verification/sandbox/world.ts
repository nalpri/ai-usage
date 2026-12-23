import { chmod, lstat, mkdir, readdir, readFile, readlink, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { sha256, type TreeEntry, walkTree } from '../digest';
import { VerificationRefusal } from '../refusal';

/** Host directories of one sandbox. Everything the product may write sits below `work`. */
export interface World {
  /** Where the runner receives the calls of the fake tools. Read-only for the product. */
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

/** Refuses, without touching the file system, a path that is absolute or climbs out of its root. */
export const assertRelativePath = (relativePath: string): string => {
  const normalized = path.normalize(relativePath);
  if (normalized === '.' || path.isAbsolute(relativePath) || normalized === '..' || normalized.startsWith('../')) {
    throw pathEscape(relativePath);
  }
  return normalized;
};

/**
 * Writes from the host, so only where the product cannot have placed a link: anywhere before its first process, and
 * in `tools` at any time. Its own directory is written from inside, by `Sandbox.write`.
 */
export const writeFixture = async (
  base: string,
  relativePath: string,
  content: string | Uint8Array,
  mode = 0o600,
): Promise<string> => {
  const target = path.join(base, assertRelativePath(relativePath));
  await mkdir(path.dirname(target), { mode: OWNER_ONLY, recursive: true });
  // Replaced by rename: a running process keeps the file it opened, and a read-only one can be rewritten.
  const staged = `${target}.staged`;
  await writeFile(staged, content, { flag: 'wx', mode });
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

export interface CapturedTree {
  /** The path of each entry, by what the host tells it apart with. */
  readonly identities: ReadonlyMap<string, string>;
  readonly manifest: Manifest;
  /** When each entry was last written, in milliseconds. */
  readonly modified: ReadonlyMap<string, number>;
}

/** One walk, so that no entry is reached through a directory that became a link. */
export const captureTree = async (
  directory: string,
  skip?: (relativePath: string) => boolean,
): Promise<CapturedTree> => {
  const manifest = new Map<string, string>();
  const modified = new Map<string, number>();
  const identities = new Map<string, string>();
  for (const entry of await walkTree(directory, skip)) {
    manifest.set(entry.path, await describeEntry(directory, entry));
    modified.set(entry.path, entry.modifiedMs);
    identities.set(entry.identity, entry.path);
  }
  return { identities, manifest, modified };
};

export const captureManifest = async (directory: string): Promise<Manifest> => (await captureTree(directory)).manifest;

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

/** Links are never followed: only a real directory is opened up. */
const unlockDirectories = async (directory: string): Promise<void> => {
  await chmod(directory, OWNER_ONLY);
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      await unlockDirectories(path.join(directory, entry.name));
    }
  }
};

/** Removes a directory whatever modes the product left in it, once none of its processes runs. */
export const removeTree = async (directory: string): Promise<void> => {
  const stats = await lstat(directory).catch(() => undefined);
  if (stats?.isDirectory()) {
    await unlockDirectories(directory);
  }
  await rm(directory, { force: true, recursive: true });
};

export const removeWorld = (world: World): Promise<void> => removeTree(world.root);
