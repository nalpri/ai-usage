import { afterEach, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { claimsAt, parseParityClaims, withdrawnClaims } from './check-rust-parity-claims';

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((directory) => rm(directory, { force: true, recursive: true })));
});

const git = async (repository: string, ...args: readonly string[]): Promise<void> => {
  const child = Bun.spawn(['git', '-c', 'user.name=Claims', '-c', 'user.email=claims@example.invalid', ...args], {
    cwd: repository,
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
    stderr: 'inherit',
    stdout: 'ignore',
  });
  const exitCode = await child.exited;
  if (exitCode !== 0) {
    throw new Error(`git ${args.join(' ')} exited ${exitCode}.`);
  }
};

/** A repository whose commits hold these texts of the claims file, oldest first; `null` commits without the file. */
const repositoryOf = async (...claims: readonly (string | null)[]): Promise<string> => {
  const repository = await mkdtemp(path.join(tmpdir(), 'ai-usage-claims-'));
  temporaryDirectories.push(repository);
  await git(repository, 'init', '--quiet');
  await mkdir(path.join(repository, 'crates'));
  for (const text of claims) {
    if (text !== null) {
      await writeFile(path.join(repository, 'crates/parity.json'), text);
      await git(repository, 'add', '--', 'crates/parity.json');
    }
    await git(repository, 'commit', '--quiet', '--no-gpg-sign', '--allow-empty', '-m', 'claims');
  }
  return repository;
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
    expect(await claimsAt(repository, 'HEAD~2')).toEqual([]);
    expect(await claimsAt(repository, 'HEAD^1')).toEqual(['store.missing']);
    expect(claimsAt(repository, 'nowhere')).rejects.toThrow('nowhere is not a commit');
  });
});
