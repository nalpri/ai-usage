/**
 * Compares `report --stored` of the two command lines over random stores and arguments, byte for byte:
 * `bun crates/ai-usage-cli/tests/golden/compare-report.js <Rust program> [pairs] [seed]`.
 *
 * The Rust program is one with the seams of the verification, which take the clock from the environment:
 * `cargo build --features ai-usage-platform/verification -p ai-usage-cli`. Synthetic data only, in a directory made for the
 * run and removed after it.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DATABASE, publish, REFERENCE, randomOf, randomStore, run, withoutSource } from './report-stores.js';

const LINES_OF_A_STORE = 12;
const MAX_SHOWN = 5;
const EXCERPT = 160;
const ZONES = ['Europe/Paris', 'America/St_Johns', 'UTC', 'Asia/Kathmandu'];

const [program, pairs = '1000', firstSeed = '1'] = process.argv.slice(2);
if (program === undefined) {
  throw new Error('Usage: compare-report.js <Rust program> [pairs] [seed]');
}

const linesOf = (random) => {
  const line = ['--stored'];
  const maybe = (share, ...options) => {
    if (random.chance(share)) {
      line.push(...options);
    }
  };
  maybe(0.6, random.pick(['--json', '--csv', '--payload-json']));
  maybe(0.3, '--sort', random.pick(['date', 'tokens', 'cost']));
  maybe(0.25, '--limit', String(1 + random.below(40)));
  maybe(0.2, '--min-tokens', String(random.pick([1, 500, 100_000, 5_000_000])));
  maybe(0.2, '--since', random.pick(['5h', '30d', '3w', '1d', '0h', '900w']));
  maybe(0.2, '--project', random.pick(['atlas', 'ATLAS', 'étude', '=', '🦀', 'nothing']));
  maybe(0.2, '--harness', random.pick(['claude', 'codex', 'opencode', 'CURSOR']));
  maybe(0.15, '--no-cursor');
  maybe(0.4, random.pick(['--color', '--no-color']));
  maybe(0.3, '--wide');
  return random.chance(0.5) ? ['report', ...line] : line;
};

/** Whether the reference publishes this store. It refuses a review whose Session is nowhere, which chance can make. */
const isPublished = async (file, store) => {
  try {
    await publish(file, store);
    return true;
  } catch (error) {
    if (String(error).includes('has no resolvable parent session')) {
      return false;
    }
    throw error;
  }
};

const differenceOf = (expected, actual) => {
  for (const name of ['code', 'stderr', 'stdout']) {
    const [left, right] = [String(expected[name]), String(actual[name])];
    if (left !== right) {
      let at = 0;
      while (left[at] === right[at]) {
        at += 1;
      }
      const excerpt = (text) => JSON.stringify(text.slice(Math.max(0, at - EXCERPT / 2), at + EXCERPT));
      return `${name} at ${at}\n  expected ${excerpt(left)}\n  actual   ${excerpt(right)}`;
    }
  }
};

const directory = await mkdtemp(path.join(tmpdir(), 'compare-report-'));
let compared = 0;
let different = 0;
let characters = 0;
try {
  for (let seed = Number(firstSeed); compared < Number(pairs); seed += 1) {
    const random = randomOf(seed);
    const home = path.join(directory, String(seed));
    const zone = random.pick(ZONES);
    const store = randomStore(random);
    const damage = random.chance(0.3) ? withoutSource(`ordinal % ${2 + random.below(5)} = 0`) : undefined;
    const isUsable = await isPublished(path.join(home, DATABASE), { ...store, damage });
    const lines = Array.from({ length: isUsable ? LINES_OF_A_STORE : 0 }, () => linesOf(random));
    const answers = await Promise.all(
      lines.map(async (line) => [line, await run(REFERENCE, home, line, zone), await run([program], home, line, zone)]),
    );
    for (const [line, expected, actual] of answers) {
      compared += 1;
      characters += expected.stdout.length;
      const difference = differenceOf(expected, actual);
      if (difference !== undefined) {
        different += 1;
        if (different <= MAX_SHOWN) {
          process.stdout.write(`seed ${seed}, ${zone}: ${line.join(' ')}\n  ${difference}\n`);
        }
      }
    }
    await rm(home, { recursive: true });
  }
} finally {
  await rm(directory, { force: true, recursive: true });
}
process.stdout.write(`${compared} pairs, ${characters} characters, ${different} different\n`);
process.exitCode = different === 0 ? 0 : 1;
