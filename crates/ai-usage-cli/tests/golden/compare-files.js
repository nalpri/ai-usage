/**
 * Compares what the two command lines say of files of other machines and of the Sessions of this one, over random files and
 * stores, byte for byte: `bun crates/ai-usage-cli/tests/golden/compare-files.js <Rust program> [pairs] [seed]`.
 *
 * Synthetic data only, in a directory made for the run and removed after it.
 */
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { makeWorktrees, randomFiles, randomLocalStore, randomSettings } from './exported-files.js';
import { DATABASE, differenceOf, isPublished, publish, REFERENCE, randomOf, randomView, run } from './report-stores.js';
import { runForFile, startEngine } from './stand-in-engine.js';

const AT_ONCE = 12;
/** So far from a seed is the one that takes its place when nothing can be made of it. */
const ANOTHER = 1_000_000;
const MAX_SHOWN = 5;
const ZONES = ['Europe/Paris', 'America/St_Johns', 'UTC', 'Asia/Kathmandu'];

const [program, pairs = '1000', firstSeed = '1'] = process.argv.slice(2);
if (program === undefined) {
  throw new Error('Usage: compare-files.js <Rust program> [pairs] [seed]');
}

const directory = await mkdtemp(path.join(tmpdir(), 'compare-files-'));

/** Writes the files, and gives their names. */
const write = async (home, texts) => {
  const names = texts.map((_, index) => `${index}.json`);
  await Promise.all(texts.map((text, index) => Bun.write(path.join(home, `${index}.json`), text)));
  return names;
};

const lineOf = async (random, home) => {
  const names = await write(home, randomFiles(random));
  const files = random.chance(0.1) ? [...names, random.pick([...names, 'missing.json'])] : names;
  if (random.chance(0.3)) {
    return ['projects', 'list', '--paths', ...files];
  }
  const line = ['merge', ...files, ...randomView(random)];
  if (random.chance(0.6)) {
    await publish(path.join(home, DATABASE), randomSettings(random));
  }
  return line;
};

const STATES = [
  { lastOutcome: 'failed', reason: { code: 'run-failed', message: 'It could not be read, é 🦀.' } },
  { lastOutcome: 'timed-out' },
  { policy: 'disabled', reason: { code: 'policy-disabled' } },
  {
    lastOutcome: 'warning',
    warnings: [{ code: 'partial-results', message: 'One "file" was left out.' }, { code: 'other' }],
  },
];
const SOURCES = ['claude.sessions', 'codex.sessions', 'cursor.sessions', 'opencode.sessions', 'rtk.savings'];

/** A line for the Sessions of this machine, and what the engine says of their sources. */
const localLineOf = async (random, home) => {
  const store = randomLocalStore(random, await makeWorktrees(home));
  if (!(await isPublished(path.join(home, DATABASE), store))) {
    return;
  }
  const states = SOURCES.filter(() => random.chance(0.2)).map((source) => [source, random.pick(STATES)]);
  const changes = Object.fromEntries(states);
  const files = random.chance(0.8) ? await write(home, randomFiles(random, store.rows)) : [];
  switch (random.pick(['merge', 'merge', 'projects', 'snapshot'])) {
    case 'merge':
      return { changes, line: ['merge', '--local', ...files, ...randomView(random)] };
    case 'projects':
      return { changes, line: ['projects', 'list', '--local', '--paths', ...files] };
    default:
      return {
        changes,
        line: [
          'snapshot',
          '--out',
          random.pick(['out.json', 'new/directory/out.json', path.join(home, 'out.json')]),
          ...(random.chance(0.4) ? ['--harness', random.pick(['claude', 'codex', 'opencode', 'CURSOR'])] : []),
          ...(random.chance(0.3) ? ['--no-cursor'] : []),
        ],
      };
  }
};

const pairOf = async (seed) => {
  const random = randomOf(seed);
  const home = path.join(directory, String(seed));
  await mkdir(home, { mode: 0o700 });
  const zone = random.pick(ZONES);
  if (random.chance(0.5)) {
    const line = await lineOf(random, home);
    const answers = await Promise.all([REFERENCE, [program]].map((one) => run(one, home, line, zone)));
    await rm(home, { recursive: true });
    return { answers, line, seed };
  }
  const asked = await localLineOf(random, home);
  if (asked === undefined) {
    await rm(home, { recursive: true });
    return pairOf(seed + ANOTHER);
  }
  const { changes, line } = asked;
  const dispose = await startEngine(home, changes);
  const answers = [];
  for (const one of [REFERENCE, [program]]) {
    answers.push(await runForFile(one, home, line, zone));
  }
  await dispose();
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
      characters += expected.stdout.length + (expected.written ?? '').length;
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
