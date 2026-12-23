import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { appendFile, chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { digestTree, sha256 } from '../digest';
import { hostToolEnvironment, requireCommand } from '../run-command';
import { compareInventories, loadRegisteredInventory } from './inventory-check';
import { digestReferenceSource, exportReferenceSource, verifyReferenceTree } from './materialize';
import { assertSupportedPlatform, hostPlatform, loadReferencePin, type ReferencePin } from './pin';

let root = '';
let repository = '';

const git = (...args: string[]): Promise<string> =>
  requireCommand(
    ['git', '-c', 'user.name=Pin', '-c', 'user.email=pin@example.invalid', ...args],
    { cwd: repository, env: hostToolEnvironment() },
    'test.git-failed',
  );

const commitSource = async (): Promise<ReferencePin> => {
  await writeFile(path.join(repository, 'bun.lock'), 'locked\n');
  await writeFile(path.join(repository, 'source.ts'), 'export const value = 1;\n');
  await git('init', '--quiet');
  await git('add', '--', 'bun.lock', 'source.ts');
  await git('commit', '--quiet', '--no-gpg-sign', '-m', 'source');
  const commit = (await git('rev-parse', 'HEAD')).trim();
  return {
    commit,
    contains: [],
    locks: { 'bun.lock': sha256('locked\n') },
    planning: { main: commit, quotas: commit },
    platforms: [hostPlatform()],
    repository: 'https://example.invalid/repository',
    sourceSha256: (await digestReferenceSource(repository)).sha256,
    toolchain: { bun: Bun.version },
    tree: (await git('rev-parse', 'HEAD^{tree}')).trim(),
    version: 1,
  };
};

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'verification-reference-'));
  repository = path.join(root, 'repository');
  await mkdir(repository);
});

afterEach(() => rm(root, { force: true, recursive: true }));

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
});

describe('the cached reference', () => {
  const cacheWith = async (pin: ReferencePin): Promise<string> => {
    const directory = path.join(root, 'cache', 'reference', pin.commit);
    await exportReferenceSource(pin, repository, directory);
    await mkdir(path.join(directory, 'node_modules', 'dependency'), { recursive: true });
    await writeFile(path.join(directory, 'node_modules', 'dependency', 'index.js'), 'module.exports = 1;\n');
    const { entries, sha256: digest } = await digestTree(path.join(directory, 'node_modules'));
    const receipt = {
      bun: Bun.version,
      commit: pin.commit,
      entries,
      platform: hostPlatform(),
      sha256: digest,
      version: 1,
    };
    await writeFile(`${directory}.dependencies.json`, JSON.stringify(receipt));
    return directory;
  };

  test('is accepted untouched, and refused after a change to a source or to a dependency', async () => {
    const pin = await commitSource();
    const directory = await cacheWith(pin);
    const cache = path.join(root, 'cache');
    expect(await verifyReferenceTree(pin, cache)).toMatchObject({ directory });
    await appendFile(path.join(directory, 'node_modules', 'dependency', 'index.js'), '\n');
    expect(verifyReferenceTree(pin, cache)).rejects.toMatchObject({ code: 'reference.dependencies-mismatch' });
    await chmod(path.join(directory, 'source.ts'), 0o755);
    expect(verifyReferenceTree(pin, cache)).rejects.toMatchObject({ code: 'reference.source-mismatch' });
  });

  test('is refused when absent', async () => {
    const pin = await commitSource();
    expect(verifyReferenceTree(pin, path.join(root, 'empty'))).rejects.toMatchObject({ code: 'reference.absent' });
  });
});

describe('the registered inventory', () => {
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
