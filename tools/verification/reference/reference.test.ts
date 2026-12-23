import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { appendFile, chmod, mkdir, mkdtemp, readdir, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { digestTree, sha256 } from '../digest';
import { VerificationRefusal } from '../refusal';
import { hostToolEnvironment, requireCommand } from '../run-command';
import { PINNED_BUN_VARIABLE } from '../toolchain';
import { compareInventories, loadRegisteredInventory } from './inventory-check';
import { digestReferenceSource, exportReferenceSource, materializeReference, verifyReferenceTree } from './materialize';
import { assertSupportedPlatform, hostPlatform, loadReferencePin, type ReferencePin } from './pin';

const EMPTY_DEPENDENCIES = sha256('');

let root = '';
let repository = '';

const git = (...args: string[]): Promise<string> =>
  requireCommand(
    ['git', '-c', 'user.name=Pin', '-c', 'user.email=pin@example.invalid', ...args],
    { cwd: repository, env: hostToolEnvironment() },
    'test.git-failed',
  );

const configuredBun = process.env[PINNED_BUN_VARIABLE];

const commitSource = async (): Promise<ReferencePin> => {
  await writeFile(path.join(repository, 'bun.lock'), 'locked\n');
  await writeFile(path.join(repository, 'source.ts'), 'export const value = 1;\n');
  await git('init', '--quiet');
  await git('add', '--', 'bun.lock', 'source.ts');
  await git('commit', '--quiet', '--no-gpg-sign', '-m', 'source');
  const commit = (await git('rev-parse', 'HEAD')).trim();
  return {
    commit,
    contains: [{ commit, pullRequest: 1 }],
    dependencySha256: EMPTY_DEPENDENCIES,
    locks: { 'bun.lock': sha256('locked\n') },
    planning: { main: commit, quotas: commit },
    platforms: [hostPlatform()],
    repository: 'https://example.invalid/repository',
    sourceSha256: (await digestReferenceSource(repository, ['.git'])).sha256,
    toolchain: { bun: Bun.version },
    tree: (await git('rev-parse', 'HEAD^{tree}')).trim(),
    version: 1,
    webBuildSha256: EMPTY_DEPENDENCIES,
  };
};

beforeEach(async () => {
  // These references are pinned to the Bun that runs the tests, whatever the operator named for the real one.
  process.env[PINNED_BUN_VARIABLE] = process.execPath;
  root = await mkdtemp(path.join(tmpdir(), 'verification-reference-'));
  repository = path.join(root, 'repository');
  await mkdir(repository);
});

afterEach(async () => {
  if (configuredBun === undefined) {
    delete process.env[PINNED_BUN_VARIABLE];
  } else {
    process.env[PINNED_BUN_VARIABLE] = configuredBun;
  }
  await rm(root, { force: true, recursive: true });
});

describe('the committed pin', () => {
  test('is a full commit that carries pull request 250 and matches the registered inventory', async () => {
    const pin = await loadReferencePin();
    expect(pin.contains.map(({ pullRequest }) => pullRequest)).toContain(250);
    expect((await loadRegisteredInventory()).commit).toBe(pin.commit);
  });

  test.each(['main', '422c15c5', 'HEAD'])('is refused when it names %s', async (commit) => {
    const file = path.join(root, 'pin.json');
    await writeFile(file, JSON.stringify({ ...(await loadReferencePin()), commit }));
    expect(loadReferencePin(file)).rejects.toMatchObject({ code: 'reference.unpinned' });
  });

  test('is refused on a platform it does not name', async () => {
    const pin = await loadReferencePin();
    expect(() => assertSupportedPlatform(pin, 'win32-x64')).toThrow('win32-x64');
  });
});

describe('the exported source', () => {
  test('is the commit, whatever the working tree holds', async () => {
    const pin = await commitSource();
    await appendFile(path.join(repository, 'source.ts'), 'uncommitted\n');
    const destination = path.join(root, 'export');
    await exportReferenceSource(pin, repository, destination);
    expect((await digestReferenceSource(destination)).sha256).toBe(pin.sourceSha256);
  });

  test('is refused under another tree, content or lockfile digest', async () => {
    const pin = await commitSource();
    const attempt = (change: Partial<ReferencePin>, name: string) =>
      exportReferenceSource({ ...pin, ...change }, repository, path.join(root, name));
    expect(attempt({ tree: '0'.repeat(40) }, 'a')).rejects.toMatchObject({ code: 'reference.tree-mismatch' });
    expect(attempt({ sourceSha256: '0'.repeat(64) }, 'b')).rejects.toMatchObject({ code: 'reference.source-mismatch' });
    expect(attempt({ locks: { 'bun.lock': '0'.repeat(64) } }, 'c')).rejects.toMatchObject({
      code: 'reference.lock-mismatch',
    });
    expect(attempt({ commit: 'f'.repeat(40) }, 'd')).rejects.toMatchObject({ code: 'reference.commit-unavailable' });
  });

  test('is refused when the pin names a tree, or misses a change it claims to contain', async () => {
    const older = await commitSource();
    await appendFile(path.join(repository, 'source.ts'), 'newer\n');
    await git('commit', '--quiet', '--no-gpg-sign', '-am', 'newer');
    const newer = (await git('rev-parse', 'HEAD')).trim();
    const attempt = (change: Partial<ReferencePin>, name: string) =>
      exportReferenceSource({ ...older, ...change }, repository, path.join(root, name));
    expect(attempt({ commit: older.tree }, 'a')).rejects.toMatchObject({ code: 'reference.not-a-commit' });
    expect(attempt({ contains: [{ commit: newer, pullRequest: 2 }] }, 'b')).rejects.toMatchObject({
      code: 'reference.not-contained',
    });
  });
});

describe('the cached reference', () => {
  const cacheWith = async (pin: ReferencePin): Promise<{ directory: string; pin: ReferencePin }> => {
    const directory = path.join(root, 'cache', 'reference', pin.commit);
    await exportReferenceSource(pin, repository, directory);
    await mkdir(path.join(directory, 'node_modules', 'dependency'), { recursive: true });
    await writeFile(path.join(directory, 'node_modules', 'dependency', 'index.js'), 'module.exports = 1;\n');
    const { sha256: dependencySha256 } = await digestTree(path.join(directory, 'node_modules'));
    return { directory, pin: { ...pin, dependencySha256 } };
  };

  test('is accepted untouched, and refused after a change to a source or to a dependency', async () => {
    const { directory, pin } = await cacheWith(await commitSource());
    const cache = path.join(root, 'cache');
    expect(await verifyReferenceTree(pin, cache)).toMatchObject({ directory });
    await appendFile(path.join(directory, 'node_modules', 'dependency', 'index.js'), '\n');
    expect(verifyReferenceTree(pin, cache)).rejects.toMatchObject({ code: 'reference.dependencies-mismatch' });
    await chmod(path.join(directory, 'source.ts'), 0o755);
    expect(verifyReferenceTree(pin, cache)).rejects.toMatchObject({ code: 'reference.source-mismatch' });
  });

  test('is refused when its dependencies are a link to an identical copy', async () => {
    const { directory, pin } = await cacheWith(await commitSource());
    await rename(path.join(directory, 'node_modules'), path.join(root, 'elsewhere'));
    await symlink(path.join(root, 'elsewhere'), path.join(directory, 'node_modules'));
    expect(verifyReferenceTree(pin, path.join(root, 'cache'))).rejects.toMatchObject({
      code: 'reference.dependencies-mismatch',
    });
  });

  test('is judged against the commit even when it is already there, and by several runs at once', async () => {
    const { pin } = await cacheWith(await commitSource());
    const options = { cacheRoot: path.join(root, 'cache'), repository };
    const runs = await Promise.all([1, 2, 3].map(() => materializeReference(pin, options)));
    expect(new Set(runs.map(({ directory }) => directory)).size).toBe(1);
    const wrongTree = { ...pin, tree: '0'.repeat(40) };
    expect(materializeReference(wrongTree, options)).rejects.toMatchObject({ code: 'reference.tree-mismatch' });
  });

  test('is refused once something was generated inside it', async () => {
    const { directory, pin } = await cacheWith(await commitSource());
    await mkdir(path.join(directory, 'packages/one/node_modules'), { recursive: true });
    await writeFile(path.join(directory, 'packages/one/node_modules/injected.js'), '1');
    expect(verifyReferenceTree(pin, path.join(root, 'cache'))).rejects.toMatchObject({
      code: 'reference.source-mismatch',
    });
  });

  test('replaces an interrupted build and leaves no lease', async () => {
    const pin = await commitSource();
    const cacheRoot = path.join(root, 'cache');
    const directory = path.join(cacheRoot, 'reference', pin.commit);
    await mkdir(`${directory}.partial-dead`, { recursive: true });
    // The synthetic package has no dependency to install, so the build stops there, after the cleanup.
    const stopped = await materializeReference(pin, { cacheRoot, repository }).catch((error: unknown) => error);
    expect(stopped).toBeInstanceOf(VerificationRefusal);
    expect(await readdir(path.join(cacheRoot, 'reference'))).toEqual([]);
  });

  test('is refused when absent', async () => {
    const pin = await commitSource();
    expect(verifyReferenceTree(pin, path.join(root, 'empty'))).rejects.toMatchObject({ code: 'reference.absent' });
  });
});

describe('the registered inventory', () => {
  test('is refused once an entry was doubled or edited by hand', async () => {
    const registered = await loadRegisteredInventory();
    const pages = registered.surfaces['web.page'];
    const file = path.join(root, 'inventory.json');
    const items = [...(pages?.items ?? []), ...(pages?.items.slice(0, 1) ?? [])];
    for (const altered of [items, items.slice(2)]) {
      const surfaces = { ...registered.surfaces, 'web.page': { count: altered.length, items: altered, sha256: 'x' } };
      await writeFile(file, JSON.stringify({ ...registered, surfaces }));
      expect(await loadRegisteredInventory(file).catch((error: unknown) => error)).toBeInstanceOf(VerificationRefusal);
    }
  });

  test('agrees with itself and names each kind of drift', async () => {
    const registered = await loadRegisteredInventory();
    expect(compareInventories(registered, registered)).toEqual([]);
    const pages = registered.surfaces['web.page'];
    if (pages === undefined) {
      throw new Error('The register lists no page.');
    }
    const items = pages.items.filter(({ id }) => id !== '/quotas');
    const shorter = { ...registered, surfaces: { ...registered.surfaces, 'web.page': { ...pages, items } } };
    expect(compareInventories(shorter, registered).map(({ code, identity }) => [code, identity])).toEqual([
      ['inventory.missing-operation', 'web.page//quotas'],
    ]);
    expect(compareInventories(registered, shorter).map(({ code, identity }) => [code, identity])).toEqual([
      ['inventory.unknown-operation', 'web.page//quotas'],
    ]);
  });
});
