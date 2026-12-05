import { readdir, readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';

/**
 * A checkout is self-contained when its own `node_modules` links every live
 * workspace package back into the checkout. Without it, Bun resolves
 * `@ai-usage/*` through the parent directories, so a worktree nested in
 * another checkout silently compiles and tests against that checkout's
 * sources. Only `node:` modules are imported here: this preflight must work
 * precisely when `@ai-usage/*` resolves to the wrong place.
 */

const WORKSPACE_GROUPS = ['apps', 'packages'] as const;

export interface WorkspaceRootProblem {
  /** `undefined` when `node_modules` itself is missing. */
  readonly packageName: string | undefined;
  readonly reason: 'node-modules-missing' | 'link-missing' | 'link-outside-checkout';
  readonly resolvedPath?: string;
}

interface WorkspacePackage {
  readonly directory: string;
  readonly name: string;
}

const isMissingPathError = (error: unknown): boolean =>
  error instanceof Error && 'code' in error && (error.code === 'ENOENT' || error.code === 'ENOTDIR');

const readPackageName = async (directory: string): Promise<string | undefined> => {
  let source: string;
  try {
    source = await readFile(path.join(directory, 'package.json'), 'utf8');
  } catch (error) {
    if (isMissingPathError(error)) {
      return;
    }
    throw error;
  }
  const manifest: unknown = JSON.parse(source);
  if (typeof manifest === 'object' && manifest !== null && 'name' in manifest && typeof manifest.name === 'string') {
    return manifest.name;
  }
};

/** Workspace packages under `apps/*` and `packages/*`; a directory without `package.json` is not a package. */
const listWorkspacePackages = async (root: string): Promise<WorkspacePackage[]> => {
  const packages: WorkspacePackage[] = [];
  for (const group of WORKSPACE_GROUPS) {
    const entries = await readdir(path.join(root, group), { withFileTypes: true });
    const directories = entries
      .filter((entry) => entry.isDirectory())
      .map((entry) => path.join(root, group, entry.name))
      .sort();
    for (const directory of directories) {
      const name = await readPackageName(directory);
      if (name !== undefined) {
        packages.push({ directory, name });
      }
    }
  }
  return packages;
};

const pathExists = async (target: string): Promise<boolean> => {
  try {
    await stat(target);
    return true;
  } catch (error) {
    if (isMissingPathError(error)) {
      return false;
    }
    throw error;
  }
};

const resolveLink = async (link: string): Promise<string | undefined> => {
  try {
    return await realpath(link);
  } catch (error) {
    if (isMissingPathError(error)) {
      return;
    }
    throw error;
  }
};

export const findWorkspaceRootProblems = async (root: string): Promise<readonly WorkspaceRootProblem[]> => {
  const packages = await listWorkspacePackages(root);
  if (!(await pathExists(path.join(root, 'node_modules')))) {
    return [{ packageName: undefined, reason: 'node-modules-missing' }];
  }
  const problems: WorkspaceRootProblem[] = [];
  for (const workspacePackage of packages) {
    const resolvedPath = await resolveLink(path.join(root, 'node_modules', workspacePackage.name));
    if (resolvedPath === undefined) {
      problems.push({ packageName: workspacePackage.name, reason: 'link-missing' });
    } else if (resolvedPath !== (await realpath(workspacePackage.directory))) {
      problems.push({ packageName: workspacePackage.name, reason: 'link-outside-checkout', resolvedPath });
    }
  }
  return problems;
};

const describeProblem = (root: string, problem: WorkspaceRootProblem): string => {
  switch (problem.reason) {
    case 'node-modules-missing':
      return `${path.join(root, 'node_modules')} is missing`;
    case 'link-missing':
      return `node_modules/${problem.packageName} is missing`;
    case 'link-outside-checkout':
      return `node_modules/${problem.packageName} resolves to ${problem.resolvedPath}, outside this checkout`;
    default:
      return problem.reason satisfies never;
  }
};

if (import.meta.main) {
  const root = process.cwd();
  const problems = await findWorkspaceRootProblems(root);
  if (problems.length > 0) {
    for (const problem of problems) {
      console.error(describeProblem(root, problem));
    }
    console.error(
      `run "bun install --frozen-lockfile --ignore-scripts" in ${root}; without it @ai-usage/* resolves to another checkout`,
    );
    process.exitCode = 1;
  }
}
