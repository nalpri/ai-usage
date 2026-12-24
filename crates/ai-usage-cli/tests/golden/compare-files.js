/**
 * Compares what the two command lines say of files of other machines, over random files, byte for byte:
 * `bun crates/ai-usage-cli/tests/golden/compare-files.js <Rust program> [pairs] [seed]`.
 *
 * Synthetic data only, in a directory made for the run and removed after it.
 */
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomFiles } from './exported-files.js';
import { differenceOf, REFERENCE, randomOf, run } from './report-stores.js';

const AT_ONCE = 12;
const MAX_SHOWN = 5;

const [program, pairs = '1000', firstSeed = '1'] = process.argv.slice(2);
if (program === undefined) {
  throw new Error('Usage: compare-files.js <Rust program> [pairs] [seed]');
}

const directory = await mkdtemp(path.join(tmpdir(), 'compare-files-'));

const pairOf = async (seed) => {
  const random = randomOf(seed);
  const home = path.join(directory, String(seed));
  await mkdir(home, { mode: 0o700 });
  const names = [];
  for (const [index, text] of randomFiles(random).entries()) {
    names.push(`${index}.json`);
    await Bun.write(path.join(home, `${index}.json`), text);
  }
  const files = random.chance(0.1) ? [...names, random.pick([...names, 'missing.json'])] : names;
  const line = ['projects', 'list', '--paths', ...files];
  const answers = await Promise.all([REFERENCE, [program]].map((one) => run(one, home, line, 'UTC')));
  await rm(home, { recursive: true });
  return { answers, line, seed };
};

let different = 0;
let characters = 0;
let refused = 0;
try {
  for (let done = 0; done < Number(pairs); done += AT_ONCE) {
    const seeds = Array.from({ length: AT_ONCE }, (_, index) => Number(firstSeed) + done + index);
    for (const { answers, line, seed } of await Promise.all(seeds.map(pairOf))) {
      const [expected, actual] = answers;
      characters += expected.stdout.length;
      refused += expected.code === 0 ? 0 : 1;
      const difference = differenceOf(expected, actual);
      if (difference !== undefined) {
        different += 1;
        if (different <= MAX_SHOWN) {
          process.stdout.write(`seed ${seed}: ${line.join(' ')}\n  ${difference}\n`);
        }
      }
    }
  }
} finally {
  await rm(directory, { force: true, recursive: true });
}
process.stdout.write(`${pairs} pairs, ${refused} refused, ${characters} characters, ${different} different\n`);
process.exitCode = different === 0 ? 0 : 1;
