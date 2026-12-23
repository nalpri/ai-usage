import { afterEach, describe, expect, test } from 'bun:test';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parseParityClaims, withdrawnClaims } from './check-rust-parity-claims';
import { fixtureEnvironment, fixtureGit } from './git-fixture.test-helper';
import { workflowScript, workflowShell } from './workflow-script.test-helper';

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((directory) => rm(directory, { force: true, recursive: true })));
});

const CHECKER = 'tools/check-rust-parity-claims.ts';
const claiming = (...scenarios: readonly string[]): string => JSON.stringify({ scenarios, version: 1 });

/**
 * Runs the step of the Rust Parity job as GitHub does, in a checkout of the last of these commits. Each names the files
 * it changes; the checker is the one of this repository unless a commit brings its own.
 */
const runClaimsStep = async (...commits: readonly Readonly<Record<string, string>>[]) => {
  const root = await mkdtemp(path.join(tmpdir(), 'ai-usage-claims-step-'));
  temporaryDirectories.push(root);
  const repository = path.join(root, 'repository');
  await mkdir(path.join(repository, 'tools'), { recursive: true });
  await mkdir(path.join(repository, 'crates'));
  await fixtureGit(repository, 'init', '--quiet');
  for (const files of commits) {
    for (const [file, text] of Object.entries(files)) {
      await writeFile(path.join(repository, file), text);
    }
    await fixtureGit(repository, 'add', '--all');
    await fixtureGit(repository, 'commit', '--quiet', '--no-gpg-sign', '--allow-empty', '-m', 'change');
  }
  const output = path.join(root, 'github-output');
  await writeFile(output, '');
  const child = Bun.spawn([...workflowShell(await workflowScript('rust-parity', 'claims'))], {
    cwd: repository,
    env: fixtureEnvironment({ GITHUB_OUTPUT: output, RUNNER_TEMP: root }),
    stderr: 'pipe',
    stdout: 'ignore',
  });
  const [exitCode, stderr] = await Promise.all([child.exited, new Response(child.stderr).text()]);
  return { exitCode, output: await readFile(output, 'utf8'), stderr };
};

/** A repository whose commits hold these texts of the claims file, oldest first; `null` commits without the file. */
const repositoryOf = async (...claims: readonly (string | null)[]): Promise<string> => {
  const repository = await mkdtemp(path.join(tmpdir(), 'ai-usage-claims-'));
  temporaryDirectories.push(repository);
  await fixtureGit(repository, 'init', '--quiet');
  await mkdir(path.join(repository, 'crates'));
  for (const text of claims) {
    if (text !== null) {
      await writeFile(path.join(repository, 'crates/parity.json'), text);
      await fixtureGit(repository, 'add', '--', 'crates/parity.json');
    }
    await fixtureGit(repository, 'commit', '--quiet', '--no-gpg-sign', '--allow-empty', '-m', 'claims');
  }
  return repository;
};

/** Runs the checker of this repository on two revisions of another. */
const check = async (repository: string, reviewed: string, revision: string) => {
  await mkdir(path.join(repository, 'tools'), { recursive: true });
  await copyFile(path.join(import.meta.dir, '..', CHECKER), path.join(repository, CHECKER));
  const child = Bun.spawn([process.execPath, CHECKER, reviewed, revision], {
    cwd: repository,
    env: fixtureEnvironment(),
    stderr: 'pipe',
    stdout: 'pipe',
  });
  const [exitCode, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  return { exitCode, stderr, stdout };
};

describe('the scenarios the Rust candidate claims', () => {
  test('are read in the order they are written', () => {
    expect(parseParityClaims('{ "version": 1, "scenarios": ["store.missing", "quota.provider-poll"] }')).toEqual([
      'store.missing',
      'quota.provider-poll',
    ]);
  });

  test.each([
    '[]',
    '{ "scenarios": [] }',
    '{ "version": 2, "scenarios": [] }',
    '{ "version": 1, "scenarios": [1] }',
    '{ "version": 1, "scenarios": ["--all"] }',
    '{ "version": 1, "scenarios": ["store.missing", "store.missing"] }',
  ])('are refused as %s', (text) => {
    expect(() => parseParityClaims(text)).toThrow('crates/parity.json');
  });

  test('can only be added to', () => {
    expect(withdrawnClaims(['a', 'b'], ['b', 'c', 'a'])).toEqual([]);
    expect(withdrawnClaims(['a', 'b'], ['b', 'c'])).toEqual(['a']);
  });

  test('of the base are those of its commit', async () => {
    const repository = await repositoryOf(
      null,
      '{ "version": 1, "scenarios": ["store.missing"] }',
      '{ "version": 1, "scenarios": [] }',
    );
    expect(await check(repository, 'HEAD~2', 'HEAD~2')).toMatchObject({ exitCode: 0, stdout: '\n' });
    expect(await check(repository, 'HEAD~2', 'HEAD^1')).toMatchObject({ exitCode: 0, stdout: 'store.missing\n' });
    expect((await check(repository, 'nowhere', 'HEAD')).stderr).toContain('nowhere is not a commit');
  });

  test('are kept by the workflow for the comparison', async () => {
    const checker = await readFile(path.join(import.meta.dir, '..', CHECKER), 'utf8');
    const added = await runClaimsStep(
      { [CHECKER]: checker, 'crates/parity.json': claiming('store.missing') },
      { 'crates/parity.json': claiming('store.missing', 'quota.provider-poll') },
    );
    expect(added).toMatchObject({ exitCode: 0, output: 'scenarios=store.missing quota.provider-poll\n' });
    // The change that brings the checker is judged by its own.
    const first = await runClaimsStep({}, { [CHECKER]: checker, 'crates/parity.json': claiming() });
    expect(first).toMatchObject({ exitCode: 0, output: 'scenarios=\n' });
  });

  test('are judged by the checker of the reviewed revision', async () => {
    const checker = await readFile(path.join(import.meta.dir, '..', CHECKER), 'utf8');
    const { exitCode, output, stderr } = await runClaimsStep(
      { [CHECKER]: checker, 'crates/parity.json': claiming('store.missing') },
      { [CHECKER]: 'process.exit(0);\n', 'crates/parity.json': claiming() },
    );
    expect(exitCode).not.toBe(0);
    expect(stderr).toContain('store.missing is claimed by the reviewed revision and withdrawn by this one.');
    expect(output).toBe('');
  });
});
