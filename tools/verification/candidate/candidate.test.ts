import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { SCENARIOS } from '../scenarios/scenarios';
import { type Judgement, outcomeOf } from './judge';
import { requestedOf } from './request';
import { assertUnchanged, openCandidate } from './tree';

const RECORD = { binaries: ['ai-usage'], commit: null, profile: 'release', verification: true, version: 1 };
const BUN = process.execPath;

let directory: string;
let repository: string;
beforeEach(async () => {
  directory = await mkdtemp(path.join(tmpdir(), 'candidate-'));
  repository = path.join(directory, 'repository');
  await mkdir(repository);
});
afterEach(async () => {
  await rm(directory, { force: true, recursive: true });
});

const candidateWith = async (record: Readonly<Record<string, unknown>> = RECORD): Promise<string> => {
  const candidate = path.join(directory, 'product');
  await mkdir(path.join(candidate, 'bin'), { recursive: true });
  await writeFile(path.join(candidate, 'candidate.json'), JSON.stringify(record));
  return candidate;
};

describe('what is asked of the command', () => {
  test('is every scenario when none is named', async () => {
    expect((await requestedOf(['/product'], repository)).scenarios).toEqual(SCENARIOS);
    const named = await requestedOf(['/product', 'store.missing'], repository);
    expect(named.scenarios.map(({ id }) => id)).toEqual(['store.missing']);
  });

  test('leaves observations outside the repository and the candidate, through links as well', async () => {
    const outside = path.join(directory, 'kept', 'here');
    expect(await requestedOf(['/product', '--keep', outside], repository)).toMatchObject({ keep: outside });
    await symlink(repository, path.join(directory, 'link'));
    for (const inside of [repository, path.join(repository, 'a', 'b'), path.join(directory, 'link', 'a')]) {
      await expect(requestedOf(['/product', '--keep', inside], repository)).rejects.toThrow(
        'not kept in the repository',
      );
    }
    const candidate = await candidateWith();
    const within = path.join(candidate, 'kept');
    await expect(requestedOf([candidate, '--keep', within], repository)).rejects.toThrow('not kept in the candidate');
  });

  test('is refused when it is not understood', async () => {
    for (const options of [[], ['/product', '--keep'], ['--keep', '/kept'], ['/product', '--all']]) {
      await expect(requestedOf(options, repository)).rejects.toThrow('Give the directory');
    }
    await expect(requestedOf(['/product', 'store.none'], repository)).rejects.toThrow('no scenario store.none');
  });
});

describe('a candidate', () => {
  test('may lack a program, or have a link in its place', async () => {
    const candidate = await candidateWith();
    expect((await openCandidate(candidate, BUN)).directory).toBe(candidate);
    await symlink('/etc/passwd', path.join(candidate, 'bin', 'ai-usage'));
    expect((await openCandidate(candidate, BUN)).directory).toBe(candidate);
  });

  test('is refused without a record that says what it is', async () => {
    await expect(openCandidate(path.join(directory, 'none'), BUN)).rejects.toThrow('no candidate');
    await expect(openCandidate(repository, BUN)).rejects.toThrow('The record of the candidate');
    const plain = await candidateWith({ ...RECORD, verification: false });
    await expect(openCandidate(plain, BUN)).rejects.toThrow('without the seams');
  });

  test('must stay what it was while it is judged', async () => {
    const candidate = await openCandidate(await candidateWith(), BUN);
    await assertUnchanged(candidate);
    await writeFile(path.join(candidate.directory, 'bin', 'ai-usage'), 'newer');
    await expect(assertUnchanged(candidate)).rejects.toThrow('changed while');
  });
});

test('one scenario that fails fails the candidate, and one without a verdict leaves none', () => {
  const judged = (...verdicts: Judgement['verdict'][]) => verdicts.map((verdict) => ({ scenario: 'one', verdict }));
  expect(outcomeOf(judged('pass', 'pass'))).toBe('pass');
  expect(outcomeOf(judged('pass', 'invalid'))).toBe('invalid');
  expect(outcomeOf(judged('invalid', 'fail', 'pass'))).toBe('fail');
  expect(outcomeOf([])).toBe('invalid');
});
