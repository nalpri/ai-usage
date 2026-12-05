import { afterEach, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { findWorkspaceRootProblems } from './check-workspace-root';

const temporaryDirectories = new Set<string>();
const scriptPath = path.join(import.meta.dir, 'check-workspace-root.ts');

afterEach(async () => {
  await Promise.all([...temporaryDirectories].map((directory) => rm(directory, { force: true, recursive: true })));
  temporaryDirectories.clear();
});

const createTemporaryDirectory = async (): Promise<string> => {
  const directory = await mkdtemp(path.join(tmpdir(), 'ai-usage-workspace-root-'));
  temporaryDirectories.add(directory);
  return directory;
};

const writePackage = async (directory: string, name: string): Promise<void> => {
  await mkdir(directory, { recursive: true });
  await writeFile(path.join(directory, 'package.json'), `${JSON.stringify({ name, private: true })}\n`);
};

/** A checkout with one app and one package, optionally installed with workspace links. */
const createCheckout = async (root: string, options: { linked: boolean }): Promise<void> => {
  await writePackage(path.join(root, 'apps/app'), '@fixture/app');
  await writePackage(path.join(root, 'packages/lib'), '@fixture/lib');
  if (!options.linked) {
    return;
  }
  await mkdir(path.join(root, 'node_modules/@fixture'), { recursive: true });
  await symlink(path.join('..', '..', 'apps', 'app'), path.join(root, 'node_modules/@fixture/app'), 'dir');
  await symlink(path.join('..', '..', 'packages', 'lib'), path.join(root, 'node_modules/@fixture/lib'), 'dir');
};

describe('findWorkspaceRootProblems', () => {
  test('accepts a checkout whose workspace links resolve inside it', async () => {
    const root = await createTemporaryDirectory();
    await createCheckout(root, { linked: true });

    expect(await findWorkspaceRootProblems(root)).toEqual([]);
  });

  test('reports a checkout without node_modules once', async () => {
    const root = await createTemporaryDirectory();
    await createCheckout(root, { linked: false });

    expect(await findWorkspaceRootProblems(root)).toEqual([{ packageName: undefined, reason: 'node-modules-missing' }]);
  });

  test('reports a link that resolves to a same-named package in another checkout', async () => {
    const fixture = await createTemporaryDirectory();
    const root = path.join(fixture, 'checkout');
    const sibling = path.join(fixture, 'sibling');
    await createCheckout(root, { linked: true });
    await writePackage(path.join(sibling, 'packages/lib'), '@fixture/lib');
    await rm(path.join(root, 'node_modules/@fixture/lib'));
    await symlink(path.join(sibling, 'packages/lib'), path.join(root, 'node_modules/@fixture/lib'), 'dir');

    expect(await findWorkspaceRootProblems(root)).toEqual([
      {
        packageName: '@fixture/lib',
        reason: 'link-outside-checkout',
        resolvedPath: await realpath(path.join(sibling, 'packages/lib')),
      },
    ]);
  });

  test('ignores a leftover workspace directory without package.json and extra node_modules entries', async () => {
    const root = await createTemporaryDirectory();
    await createCheckout(root, { linked: true });
    await mkdir(path.join(root, 'packages/leftover/.turbo'), { recursive: true });
    await symlink(
      path.join('..', '..', 'packages', 'removed'),
      path.join(root, 'node_modules/@fixture/removed'),
      'dir',
    );

    expect(await findWorkspaceRootProblems(root)).toEqual([]);
  });

  test('reports a workspace package without a link', async () => {
    const root = await createTemporaryDirectory();
    await createCheckout(root, { linked: true });
    await rm(path.join(root, 'node_modules/@fixture/app'));

    expect(await findWorkspaceRootProblems(root)).toEqual([{ packageName: '@fixture/app', reason: 'link-missing' }]);
  });
});

describe('check-workspace-root script', () => {
  test('exits 1 and names the install remedy when node_modules is missing', async () => {
    const root = await createTemporaryDirectory();
    await createCheckout(root, { linked: false });

    const child = Bun.spawn([process.execPath, scriptPath], { cwd: root, stderr: 'pipe', stdout: 'pipe' });
    const [exitCode, stdout, stderr] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);

    expect(exitCode).toBe(1);
    expect(stdout).toBe('');
    expect(stderr).toContain(`run "bun install --frozen-lockfile --ignore-scripts" in ${root}`);
    expect(stderr).toContain('@ai-usage/* resolves to another checkout');
  });

  test('exits 0 without output on an installed checkout', async () => {
    const root = await createTemporaryDirectory();
    await createCheckout(root, { linked: true });

    const child = Bun.spawn([process.execPath, scriptPath], { cwd: root, stderr: 'pipe', stdout: 'pipe' });
    const [exitCode, stdout, stderr] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);

    expect({ exitCode, stderr, stdout }).toEqual({ exitCode: 0, stderr: '', stdout: '' });
  });
});
