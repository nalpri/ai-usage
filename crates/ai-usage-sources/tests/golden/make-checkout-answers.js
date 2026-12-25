/**
 * What the TypeScript reader makes of answers of `git status --porcelain=v2 --branch`, for the tests of
 * `../../src/checkouts.rs`. `docs/development.md` has the commands.
 *
 * - `bun make-checkout-answers.js` writes `checkout-answers.json`.
 * - `bun make-checkout-answers.js <seed> <answers>` prints random ones.
 */
import { createHash } from 'node:crypto';
import path from 'node:path';

const root = path.resolve(import.meta.dir, '../../../..');
const { parsePorcelainV2 } = await import(path.join(root, 'packages/local-collectors/src/checkout-status.ts'));

const SHORT = 'a1'.repeat(20);
const LONG = '0f'.repeat(32);
const HEAD = [`# branch.oid ${SHORT}`, '# branch.head main'];
const file = (kind, columns) => `${kind} ${columns} N... 100644 100644 100644 ${SHORT} ${SHORT} a file.md`;

/** One answer or more for each rule, as lines. */
const FIXED = [
  HEAD,
  [],
  [HEAD[0]],
  [HEAD[1]],
  ['# branch.oid (initial)', '# branch.head main'],
  [`# branch.oid ${LONG}`, '# branch.head (detached)'],
  ...[`${SHORT}0`, SHORT.toUpperCase(), SHORT.slice(1), '', `${SHORT} `].map((oid) => [`# branch.oid ${oid}`, HEAD[1]]),
  ...['', 'été', ' ', 'a b', '(initial)'].map((name) => [HEAD[0], `# branch.head ${name}`]),
  [HEAD[0], '# branch.head'],
  [...HEAD, '# branch.head other', `# branch.oid ${LONG}`],
  ...['origin/main', '', ' '].map((name) => [...HEAD, `# branch.upstream ${name}`]),
  ...['+0 -0', '+12 -3', '+1 -', '-1 +1', '+1 -1 ', ' +1 -1', '+١ -1', '+01 -1', '+1-1', ''].map((distance) => [
    ...HEAD,
    `# branch.ab ${distance}`,
  ]),
  [...HEAD, '# stash 2', '# '],
  ...['#', '#x', '#branch.oid x', '\t', ' ', 'x', '1', '2', 'u', '?', '!'].map((line) => [...HEAD, line]),
  ...['.M', 'M.', 'MM', '..', 'M', 'MMM', '', '🌱', 'é.', '.é', '. '].flatMap((columns) => [
    [...HEAD, file('1', columns)],
    [...HEAD, file('2', columns)],
  ]),
  [...HEAD, '1 .M', '2 R.', '1 '],
  [...HEAD, file('u', 'UU'), 'u ', '? new.md', '? ', '! ignored', '! '],
  ['? before', ...HEAD],
];
/** JavaScript rounds a larger one. Neither application stores it, so no other answer has one with so many digits. */
const FARTHEST = [...HEAD, '# branch.ab +9007199254740991 -1'];

const [seed, amount = '0'] = process.argv.slice(2);
let state = seed ?? '';
const random = () => {
  state = createHash('sha256').update(state).digest('hex');
  return Number.parseInt(state.slice(0, 12), 16) / 2 ** 48;
};
const pick = (values) => values[Math.floor(random() * values.length)];
const LINES = [...new Set(FIXED.flat())];
const GOOD = LINES.filter((line) => parsePorcelainV2([...HEAD, line].join('\n')) !== null);
const spoilt = (line) => {
  const letters = [...line];
  const at = Math.floor(random() * (letters.length + 1));
  letters.splice(at, pick([0, 1]), pick(['', ' ', '.', '\r', '0', '\u2028']));
  return letters.join('');
};
const randomLines = () => {
  const lines = [...HEAD, ...Array.from({ length: Math.floor(random() * 8) }, () => pick(GOOD))];
  return random() < 0.5 ? lines : lines.map((line) => (random() < 0.2 ? spoilt(line) : line));
};
const ENDS = ['\n', '\r\n', '\r', '\r\r\n', '\n\n', '\u2028'];
const texts =
  seed === undefined
    ? [
        ...[...FIXED, FARTHEST].map((lines) => lines.map((line) => `${line}\n`).join('')),
        ...ENDS.flatMap((end) => [[...HEAD, '? a'].join(end), [...HEAD, '? a', ''].join(end)]),
      ]
    : Array.from({ length: Number(amount) }, () => {
        const end = pick([...ENDS, '\n', '\n', '\n', '\r\n']);
        return randomLines().join(end) + pick(['', end]);
      });
const text = `[\n${texts.map((answer) => JSON.stringify([answer, parsePorcelainV2(answer)])).join(',\n')}\n]\n`;
await (seed === undefined
  ? Bun.write(path.join(import.meta.dir, 'checkout-answers.json'), text)
  : Bun.write(Bun.stdout, text));
