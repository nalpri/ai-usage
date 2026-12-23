import { afterEach, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fixtureEnvironment, fixtureGit } from './git-fixture.test-helper';

const HOOK_VARIABLES = ['GIT_DIR', 'GIT_INDEX_FILE', 'GIT_WORK_TREE'] as const;
const inherited = new Map(HOOK_VARIABLES.map((name) => [name, process.env[name]]));
const temporaryDirectories: string[] = [];

afterEach(async () => {
  for (const [name, value] of inherited) {
    if (value === undefined) {
      delete process.env[name];
    } else {
      process.env[name] = value;
    }
  }
  await Promise.all(temporaryDirectories.splice(0).map((directory) => rm(directory, { force: true, recursive: true })));
});

test('a fixture made from a Git hook leaves the repository of the hook alone', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'ai-usage-git-fixture-'));
  temporaryDirectories.push(root);
  const caller = path.join(root, 'caller');
  const repository = path.join(root, 'repository');
  await Promise.all([mkdir(caller), mkdir(repository)]);
  process.env.GIT_DIR = path.join(caller, 'git');
  process.env.GIT_INDEX_FILE = path.join(caller, 'index');
  process.env.GIT_WORK_TREE = caller;

  await fixtureGit(repository, 'init', '--quiet');
  await writeFile(path.join(repository, 'file.txt'), 'content');
  await fixtureGit(repository, 'add', '--all');
  await fixtureGit(repository, 'commit', '--quiet', '--no-gpg-sign', '-m', 'content');

  expect(await fixtureGit(repository, 'ls-files')).toBe('file.txt');
  expect(await readdir(caller)).toEqual([]);
  expect(Object.keys(fixtureEnvironment({ PATH: '/bin' }))).not.toContainAnyValues([...HOOK_VARIABLES]);
});
