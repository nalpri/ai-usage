import { existsSync } from 'node:fs';
import { readFile, realpath } from 'node:fs/promises';
import path from 'node:path';

interface Manifest {
  readonly dependencies?: Readonly<Record<string, string>>;
  readonly peerDependencies?: Readonly<Record<string, string>>;
}

/**
 * The packages that a production install of some applications holds: what they depend on, what that depends on, and so
 * on, by name, each at the place its link leads to. Optional ones and those that nobody installed are left out.
 */
export const productionPackages = async (
  root: string,
  applications: readonly string[],
): Promise<ReadonlyMap<string, string>> => {
  const found = new Map<string, string>();
  const visited = new Set<string>();
  const visit = async (directory: string): Promise<void> => {
    if (visited.has(directory)) {
      return;
    }
    visited.add(directory);
    const text = await readFile(path.join(directory, 'package.json'), 'utf8');
    const { dependencies = {}, peerDependencies = {} } = JSON.parse(text) as Manifest;
    for (const name of new Set([...Object.keys(dependencies), ...Object.keys(peerDependencies)])) {
      const own = path.join(directory, 'node_modules', name);
      const shared = path.join(root, 'node_modules', name);
      if (existsSync(own)) {
        // It comes along with the package that has it. What it needs in turn may not.
        await visit(own);
      } else if (existsSync(shared)) {
        const located = await realpath(shared);
        found.set(name, located);
        await visit(located);
      }
    }
  };
  for (const application of applications) {
    await visit(path.join(root, application));
  }
  return found;
};
