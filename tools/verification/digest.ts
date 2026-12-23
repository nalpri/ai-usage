import { createHash } from 'node:crypto';
import { lstat, readdir, readFile, readlink } from 'node:fs/promises';
import path from 'node:path';

export type JsonValue = boolean | null | number | string | readonly JsonValue[] | { readonly [key: string]: JsonValue };

export const sha256 = (content: string | Uint8Array): string => createHash('sha256').update(content).digest('hex');

/** Code-unit order: identical in every locale, so a digest never depends on the host's collation. */
export const byCodeUnit = (left: string, right: string): number => {
  if (left === right) {
    return 0;
  }
  return left < right ? -1 : 1;
};

/** JSON with object keys in code-unit order. Two values with the same meaning have the same text. */
export const canonicalJson = (value: unknown): string => {
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item === undefined ? null : item)).join(',')}]`;
  }
  if (typeof value === 'object' && value !== null) {
    const entries = Object.entries(value)
      .filter(([, item]) => item !== undefined)
      .sort(([left], [right]) => byCodeUnit(left, right));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(',')}}`;
  }
  return JSON.stringify(value);
};

export const digestJson = (value: unknown): string => sha256(canonicalJson(value));

export type TreeEntryKind = 'directory' | 'file' | 'other' | 'symlink';

export interface TreeEntry {
  /** The device and the number of the file on it, as the host tells files apart. */
  readonly identity: string;
  readonly kind: TreeEntryKind;
  readonly mode: number;
  readonly modifiedMs: number;
  /** Relative to the walked root, with `/` separators. */
  readonly path: string;
  readonly size: number;
}

const kindOf = (stats: Awaited<ReturnType<typeof lstat>>): TreeEntryKind => {
  if (stats.isSymbolicLink()) {
    return 'symlink';
  }
  if (stats.isDirectory()) {
    return 'directory';
  }
  return stats.isFile() ? 'file' : 'other';
};

/** Every entry below `root` in code-unit path order. Symlinks are listed, never followed. */
export const walkTree = async (root: string, skip: (relativePath: string) => boolean = () => false) => {
  const entries: TreeEntry[] = [];
  const visit = async (relativeDirectory: string): Promise<void> => {
    const names = (await readdir(path.join(root, relativeDirectory))).sort(byCodeUnit);
    for (const name of names) {
      const relativePath = relativeDirectory === '' ? name : `${relativeDirectory}/${name}`;
      if (skip(relativePath)) {
        continue;
      }
      const stats = await lstat(path.join(root, relativePath));
      const kind = kindOf(stats);
      const size = kind === 'file' ? stats.size : 0;
      const identity = `${stats.dev}:${stats.ino}`;
      const mode = stats.mode % 0o1000;
      entries.push({ identity, kind, mode, modifiedMs: stats.mtimeMs, path: relativePath, size });
      if (kind === 'directory') {
        await visit(relativePath);
      }
    }
  };
  await visit('');
  return entries;
};

/** SHA-256 over the path, kind, executable bit and content of every file and symlink below `root`. */
export const digestTree = async (
  root: string,
  skip?: (relativePath: string) => boolean,
): Promise<{ readonly entries: number; readonly sha256: string }> => {
  const hash = createHash('sha256');
  let count = 0;
  for (const entry of await walkTree(root, skip)) {
    if (entry.kind === 'directory') {
      continue;
    }
    count++;
    const absolutePath = path.join(root, entry.path);
    const executable = Math.floor(entry.mode / 0o100) % 2 === 1;
    const content = entry.kind === 'symlink' ? await readlink(absolutePath) : await readFile(absolutePath);
    hash.update(`${entry.path}\0${entry.kind}\0${executable ? 'x' : '-'}\0${sha256(content)}\n`);
  }
  return { entries: count, sha256: hash.digest('hex') };
};
