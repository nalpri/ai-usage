import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { chmod, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { digestTree } from '../digest';
import type { ProductTree } from '../sandbox/namespace';
import { quotaProviderPoll } from '../scenarios/quota-provider-poll';
import { SCENARIOS } from '../scenarios/scenarios';
import { storeMissing } from '../scenarios/store-missing';
import { heldToByPort } from '../traceability/approved-behaviours';
import { type Judgement, outcomeOf } from './judge';
import { makeKept, requestedOf } from './request';
import { copySnapshot } from './snapshot';
import { openCandidate } from './tree';

const RECORD = { binaries: ['ai-usage'], commit: null, profile: 'release', verification: true, version: 1 };
const CONFIGURATION = { cursor: { clusterGapMs: 300_000 } };

let directory: string;
let repository: string;
/** What it is compared with. */
let reference: ProductTree;
beforeEach(async () => {
  directory = await mkdtemp(path.join(tmpdir(), 'candidate-'));
  repository = path.join(directory, 'repository');
  await mkdir(repository);
  reference = { bun: process.execPath, directory: path.join(directory, 'reference') };
  await mkdir(reference.directory);
  await writeFile(
    path.join(reference.directory, 'ai-usage.config.ts'),
    `const config: object = ${JSON.stringify(CONFIGURATION)};\nexport default config;\n`,
  );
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

  test('leaves them in a new directory that only its owner can open', async () => {
    const kept = path.join(directory, 'new', 'kept');
    await makeKept(kept, repository);
    expect((await stat(kept)).mode % 0o1000).toBe(0o700);
    await expect(makeKept(kept, repository)).rejects.toThrow('a new directory only');
    await symlink(repository, path.join(directory, 'elsewhere'));
    await expect(makeKept(path.join(directory, 'elsewhere'), '/nowhere')).rejects.toThrow('a new directory only');
    await expect(makeKept(path.join(repository, 'kept'), repository)).rejects.toThrow('not kept in the reference');
  });

  test('is refused when it is not understood', async () => {
    await expect(requestedOf(['/product', storeMissing.id, storeMissing.id], repository)).rejects.toThrow(
      'asked for twice',
    );
    for (const options of [[], ['/product', '--keep'], ['--keep', '/kept'], ['/product', '--all']]) {
      await expect(requestedOf(options, repository)).rejects.toThrow('Give the directory');
    }
    await expect(requestedOf(['/product', 'store.none'], repository)).rejects.toThrow('no scenario store.none');
  });
});

let copies = 0;
/** Opens it in a new directory each time. */
const open = (candidate: string) => {
  copies += 1;
  return openCandidate(candidate, reference, path.join(directory, `copy-${copies}`));
};

describe('a candidate', () => {
  test('may lack a program, and says which one and which of them are no native ones', async () => {
    const candidate = await candidateWith();
    await writeFile(path.join(candidate, 'bin', 'ai-usage'), '#!/bin/sh\n');
    await writeFile(path.join(candidate, 'bin', 'ai-usage-web'), await readFile('/proc/self/exe'));
    expect(await open(candidate)).toMatchObject({
      absent: ['bin/ai-usage-engine', 'bin/ai-usage-mcp', 'bin/ai-usage-seams', 'seams/plot.js', 'web'],
      interpreted: ['bin/ai-usage'],
    });
  });

  test('is refused without a record that says what it is', async () => {
    await expect(open(path.join(directory, 'none'))).rejects.toThrow('no candidate');
    await expect(open(repository)).rejects.toThrow('The record of the candidate');
    const plain = await candidateWith({ ...RECORD, verification: false });
    await expect(open(plain)).rejects.toThrow('without the seams');
    await rm(path.join(plain, 'candidate.json'));
    await mkdir(path.join(plain, 'candidate.json'));
    await expect(open(plain)).rejects.toThrow('is a directory');
  });

  test('is judged as it was when it was opened, whatever becomes of it', async () => {
    const candidate = await candidateWith();
    const program = path.join(candidate, 'bin', 'ai-usage');
    await writeFile(program, 'first', { mode: 0o755 });
    const { directory: copy, implementation, sha256 } = await open(candidate);
    await writeFile(program, 'newer');
    expect(implementation.tree.directory).toBe(copy);
    expect(await readFile(path.join(copy, 'bin', 'ai-usage'), 'utf8')).toBe('first');
    // The configuration of the installation is no part of what was built.
    await rm(path.join(copy, 'ai-usage.config.json'));
    expect((await digestTree(copy)).sha256).toBe(sha256);
  });

  test('is configured like the reference, in the file a port reads', async () => {
    const { directory: copy } = await open(await candidateWith());
    expect(JSON.parse(await readFile(path.join(copy, 'ai-usage.config.json'), 'utf8'))).toEqual(CONFIGURATION);
    expect(await Bun.file(path.join(copy, 'ai-usage.config.ts')).exists()).toBe(false);
    expect(await Bun.file(path.join(reference.directory, 'ai-usage.config.json')).exists()).toBe(false);
  });

  test('is not configured by its build, nor judged without a configuration', async () => {
    const candidate = await candidateWith();
    for (const file of ['ai-usage.config.json', 'ai-usage.config.ts']) {
      await writeFile(path.join(candidate, file), '{}');
      await expect(open(candidate)).rejects.toThrow(`brings ${file}`);
      await rm(path.join(candidate, file));
    }
    await writeFile(path.join(reference.directory, 'ai-usage.config.ts'), 'export default { cursor: { gap: 1 } };');
    await expect(open(candidate)).rejects.toThrow('could not be exported');
  });
});

describe('the copy of a candidate', () => {
  const copyOf = (candidate: string, limits?: Parameters<typeof copySnapshot>[2]) => {
    copies += 1;
    const copy = path.join(directory, `copy-${copies}`);
    return copySnapshot(candidate, copy, limits).then(() => copy);
  };

  test('holds the same files, their owner alone can open them, and what ran still runs', async () => {
    const candidate = await candidateWith();
    await writeFile(path.join(candidate, 'bin', 'ai-usage'), Buffer.alloc(3 * 1024 * 1024, 'a'), { mode: 0o755 });
    await mkdir(path.join(candidate, 'web', 'deep'), { recursive: true });
    await writeFile(path.join(candidate, 'web', 'deep', 'empty.js'), '');
    const copy = await copyOf(candidate);
    expect(await digestTree(copy)).toEqual(await digestTree(candidate));
    expect((await stat(path.join(copy, 'bin', 'ai-usage'))).mode % 0o1000).toBe(0o700);
    expect((await stat(path.join(copy, 'candidate.json'))).mode % 0o1000).toBe(0o600);
  });

  test('is refused with anything in it that is neither a file nor a directory, wherever it is', async () => {
    const outside = path.join(directory, 'outside');
    await mkdir(outside);
    await writeFile(path.join(outside, 'candidate.json'), JSON.stringify(RECORD));
    const entries: Readonly<Record<string, (at: string) => unknown>> = {
      'a directory elsewhere': (at) => symlink(outside, at),
      'a file elsewhere': (at) => symlink(path.join(outside, 'candidate.json'), at),
      'a link to nothing': (at) => symlink('nowhere', at),
      'a link within': (at) => symlink('candidate.json', at),
      'a pipe nobody writes to': (at) => Bun.spawnSync(['mkfifo', at]),
    };
    for (const [name, place] of Object.entries(entries)) {
      for (const at of ['bin/ai-usage', 'candidate.json', 'web']) {
        const candidate = await candidateWith();
        await rm(path.join(candidate, at), { force: true, recursive: true });
        await place(path.join(candidate, at));
        await expect(copyOf(candidate)).rejects.toThrow('no plain file and no directory');
        await rm(candidate, { recursive: true });
      }
      expect(name).toBeTruthy();
    }
  });

  test('is refused beyond a size, a number of files and a file that says it is larger than it is', async () => {
    const candidate = await candidateWith();
    await writeFile(path.join(candidate, 'bin', 'ai-usage'), 'x'.repeat(100));
    const roomy = { bytes: 10_000, entries: 100, fileBytes: 10_000 };
    await copyOf(candidate, roomy);
    for (const limits of [
      { ...roomy, bytes: 150 },
      { ...roomy, entries: 2 },
      { ...roomy, fileBytes: 99 },
    ]) {
      await expect(copyOf(candidate, limits)).rejects.toMatchObject({ code: 'candidate.too-large' });
    }
    // A hundred gigabytes that take no room on the disk.
    Bun.spawnSync(['truncate', '--size=100G', path.join(candidate, 'bin', 'ai-usage-web')]);
    await expect(copyOf(candidate, roomy)).rejects.toThrow('more than a candidate');
  });

  test('is refused when a file cannot be read', async () => {
    const candidate = await candidateWith();
    await chmod(path.join(candidate, 'candidate.json'), 0);
    await expect(copyOf(candidate)).rejects.toThrow('cannot be read');
  });
});

describe('the verdict about a candidate', () => {
  const requested = [storeMissing, quotaProviderPoll];
  const judged = (verdicts: readonly Judgement['verdict'][]): Judgement[] =>
    requested.map(heldToByPort).map(({ cases, id }, index) => ({
      cases: cases.map((stated) => stated.id),
      rejections: [],
      scenario: id,
      verdict: verdicts[index] ?? 'pass',
    }));

  test('is a failure when one scenario fails, and none when one has no verdict', () => {
    expect(outcomeOf(judged(['pass', 'pass']), requested)).toBe('pass');
    expect(outcomeOf(judged(['pass', 'invalid']), requested)).toBe('invalid');
    expect(outcomeOf(judged(['invalid', 'fail']), requested)).toBe('fail');
  });

  test('is none without every scenario that was asked for, once, with every case it states', () => {
    const whole = judged(['pass', 'pass']);
    const [one, other] = whole as [Judgement, Judgement];
    expect(outcomeOf([], [])).toBe('invalid');
    for (const judgements of [[], [one], [one, one], [one, other, other], [one, { ...other, scenario: 'another' }]]) {
      expect(outcomeOf(judgements, requested)).toBe('invalid');
    }
    // The case that only a port is held to is the last one of its scenario.
    const lacking = { ...other, cases: other.cases.slice(0, -1) };
    expect(outcomeOf([one, lacking], requested)).toBe('invalid');
  });
});
