import { lstat, readFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import { byCodeUnit, digestTree, sha256 } from '../digest';
import { VerificationRefusal } from '../refusal';

const transpiler = new Bun.Transpiler({ loader: 'ts' });

/** Every module `roots` reach through relative imports, relative to `directory`, type-only imports aside. */
export const moduleClosure = async (directory: string, roots: readonly string[]): Promise<string[]> => {
  const seen = new Set<string>();
  const pending = [...roots];
  while (pending.length > 0) {
    const file = pending.pop() as string;
    if (seen.has(file)) {
      continue;
    }
    seen.add(file);
    const absolutePath = path.join(directory, file);
    for (const { path: specifier } of transpiler.scanImports(await readFile(absolutePath, 'utf8'))) {
      if (!specifier.startsWith('.')) {
        continue;
      }
      const resolved = path.relative(directory, Bun.resolveSync(specifier, path.dirname(absolutePath)));
      if (resolved.startsWith('..')) {
        throw new VerificationRefusal(
          'verifier.foreign-import',
          `${file} imports ${specifier}, outside the verifier. A verifier must not run code of the tree it judges.`,
        );
      }
      pending.push(resolved);
    }
  }
  return [...seen].sort(byCodeUnit);
};

const digestDataPath = async (directory: string, dataPath: string): Promise<string> => {
  const absolutePath = path.join(directory, dataPath);
  const stats = await lstat(absolutePath).catch(() => {
    throw new VerificationRefusal('verifier.missing-data', `The packet declares ${dataPath}, which does not exist.`);
  });
  const located = path.relative(await realpath(directory), await realpath(absolutePath));
  if (stats.isSymbolicLink() || located !== path.normalize(dataPath) || located.startsWith('..')) {
    throw new VerificationRefusal('verifier.foreign-data', `${dataPath} is not a file of the verifier.`);
  }
  return stats.isDirectory() ? (await digestTree(absolutePath)).sha256 : sha256(await readFile(absolutePath));
};

const PROGRAM = '.ts';

/**
 * The content a packet's evidence rests on: change any of it and its receipts no longer apply. A program among the data
 * is started by its path instead of imported, and rests on its own imports in turn.
 */
export const digestVerifier = async (
  directory: string,
  roots: readonly string[],
  data: readonly string[],
): Promise<string> => {
  const lines: string[] = [];
  for (const dataPath of [...data].sort(byCodeUnit)) {
    lines.push(`${dataPath}\0${await digestDataPath(directory, dataPath)}`);
  }
  const programs = data.filter((dataPath) => dataPath.endsWith(PROGRAM));
  for (const file of await moduleClosure(directory, [...roots, ...programs])) {
    lines.push(`${file}\0${sha256(await readFile(path.join(directory, file)))}`);
  }
  return sha256(lines.join('\n'));
};
