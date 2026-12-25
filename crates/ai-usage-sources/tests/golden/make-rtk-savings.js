/**
 * Writes `rtk-savings.json` from the TypeScript application: which Sessions it gives the commands of RTK to, for
 * synthetic histories of RTK.
 * `bun crates/ai-usage-sources/tests/golden/make-rtk-savings.js [seed] [histories] [file]`, where the last three are for
 * other histories than the ones that are kept.
 */
import { Database } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const [seed = '163', count = '25', file = path.join(import.meta.dir, 'rtk-savings.json')] = process.argv.slice(2);
const root = path.resolve(import.meta.dir, '../../../..');
const reference = async (name) => await import(path.join(root, 'packages', name));
const { Effect } = await import(Bun.resolveSync('effect', path.join(root, 'packages/local-collectors')));
const { createLocalHistoryStorage, LocalHistoryStorage } = await reference('local-machine/src/local-history.ts');
const { matchRtkSavingsWindows, rtkRowWindow } = await reference('local-collectors/src/rtk-enrichment.ts');

/** The same numbers for the same seed. */
let state = Number(seed);
const random = () => {
  state = (state + 0x6d_2b_79_f5) % 0x1_00_00_00_00;
  return createHash('sha256').update(String(state)).digest().readUIntBE(0, 6) / 2 ** 48;
};
const below = (limit) => Math.floor(random() * limit);
const pick = (values) => values[below(values.length)];
const chance = (likelihood) => random() < likelihood;
const several = (limit, make) => Array.from({ length: below(limit + 1) }, make);

const MINUTE = 60_000;
const BEGINNING = Date.parse('2026-06-01T09:00:00.000Z');
const DIRECTORIES = [
  '/work/alpha',
  '/work/alpha',
  '/work/alpha/',
  '/work/alpha/src',
  '/work//alpha/./src',
  '/work/alphabet',
  '/work/beta/../alpha',
  '/work/beta',
  '/work',
  '/work/..',
  '/',
  '//',
  'relative/delta',
  './relative',
  'relative/..',
  '/work/é/😀',
  '',
];
const COUNTS = ['0', '1', '5.0', '5.5', '-3', "'7'", "'many'", 'NULL', '9007199254740991', '9007199254740992', '1e300'];

/** Their names end with bytes that are no text. */
const BYTES = ['/work/alpha/\xff', '/work/alpha\xc3', '\xf0\x9f'].map(
  (name) => `CAST(X'${Buffer.from(name, 'latin1').toString('hex')}' AS TEXT)`,
);
const isoAt = (ms) => new Date(ms).toISOString();
const someMinute = () => BEGINNING + below(600) * MINUTE;
const sessionOf = () => {
  const start = someMinute();
  // Most are short, some take the whole day, and a clock that was set back ends one before it began.
  const end = start + pick([0, 1, 5, 5, 30, 30, 600, -5]) * MINUTE;
  return {
    directory: chance(0.05) ? null : pick(DIRECTORIES),
    start: chance(0.05) ? null : isoAt(start),
    end: chance(0.1) ? null : isoAt(end),
  };
};

/** RTK writes them with nanoseconds and an offset. */
const timeOf = (sessions) => {
  const { start, end } = sessions.length > 0 ? pick(sessions) : {};
  const edges = [start, end]
    .filter(Boolean)
    .flatMap((edge) =>
      [-2 * MINUTE - 1, -2 * MINUTE, 0, 2 * MINUTE, 2 * MINUTE + 1].map((after) => Date.parse(edge) + after),
    );
  const at = edges.length > 0 && chance(0.5) ? pick(edges) : someMinute();
  return pick([
    () => isoAt(at),
    () => isoAt(at).replace('Z', '123456+00:00'),
    () => isoAt(at + 120 * MINUTE).replace('Z', '+02:00'),
    // As a program prints it that does not write ISO 8601.
    () =>
      isoAt(at + 120 * MINUTE)
        .replace('T', ' ')
        .replace('Z', pick(['456789 +02:00', ' +0200', ' +02', '+02', '456789+02:00'])),
    () =>
      isoAt(at)
        .replace('T', ' ')
        .replace('Z', pick([' UTC', '456789 UTC', ' Z', 'Z'])),
    () => (chance(0.1) ? pick(['yesterday', '', '2026-06-01', '2026-06-01T09:00:00.000+99:00']) : isoAt(at)),
  ])();
};
const countOf = () => (chance(0.06) ? pick(COUNTS) : String(1 + below(5000)));
const commandOf = (sessions) => {
  const directory = chance(0.06) ? pick(['NULL', ...BYTES]) : `'${pick(DIRECTORIES)}'`;
  const time = chance(0.02) ? pick(['NULL', '1780304400000']) : `'${timeOf(sessions)}'`;
  return `INSERT INTO commands VALUES (${[time, directory, countOf(), countOf(), countOf()].join(', ')});`;
};

/** RTK gives the counts a type too. Without one, every count that SQLite can hold is tried. */
const TABLE = 'CREATE TABLE commands (timestamp TEXT, project_path TEXT, input_tokens, output_tokens, saved_tokens);';
const historyOf = () => {
  const sessions = several(12, sessionOf);
  const script = [TABLE, ...several(60, () => commandOf(sessions))].join('\n');
  return { sessions, script, isDatabase: true };
};
const someSession = { directory: '/work/alpha', start: isoAt(BEGINNING), end: isoAt(BEGINNING) };
/** Commands of the one Session above, by the tokens of their input, their output and what was saved. */
const commandsOf = (...counts) => ({
  sessions: [someSession],
  script: [
    TABLE,
    ...counts.map((of) => `INSERT INTO commands VALUES ('${isoAt(BEGINNING)}', '/work/alpha', ${of.join(', ')});`),
  ].join('\n'),
  isDatabase: true,
});
const LARGEST = Number.MAX_SAFE_INTEGER;
const FIXED = [
  // The first of two that are as long gets the command, wherever they ran.
  {
    ...commandsOf([1, 1, 5]),
    sessions: [{ ...someSession, directory: '/work' }, someSession, { ...someSession, directory: '/work/alpha/src' }],
  },
  // A directory in the one of the Session, whose name is no text.
  {
    sessions: [{ ...someSession, directory: '/work' }],
    script: `${TABLE} INSERT INTO commands VALUES ('${isoAt(BEGINNING)}', ${BYTES[0]}, 9, 4, 5);`,
    isDatabase: true,
  },
  // The second one does not fit into the sum any more, and the third one does.
  commandsOf([1, 1, LARGEST - 5], [1, 1, 6], [1, 1, 5]),
  commandsOf([LARGEST, 1, 1], [1, 1, 1], [0, 1, 1]),
  commandsOf([1, 1, 7.5], [1.5, 1, 7], [1, 1, 7]),
  { sessions: [], script: 'no database, and no Session that needs one', isDatabase: false },
  { sessions: [someSession], script: 'no database, but long enough to be read as one'.repeat(20), isDatabase: false },
  { sessions: [someSession], script: '', isDatabase: false },
  { sessions: [someSession], script: 'CREATE TABLE other (id);', isDatabase: true },
  { sessions: [someSession], script: 'CREATE TABLE commands (timestamp, saved_tokens);', isDatabase: true },
];

const match = async (home, { sessions, script, isDatabase }) => {
  const target = path.join(home, '.local/share/rtk/history.db');
  mkdirSync(path.dirname(target), { recursive: true });
  if (isDatabase) {
    const db = new Database(target, { create: true });
    db.exec(`PRAGMA synchronous = OFF;\n${script}`);
    db.close();
  } else {
    writeFileSync(target, script);
  }
  const windows = sessions.map(({ directory, start, end }) =>
    rtkRowWindow({
      date: start === null ? null : new Date(start),
      endDate: end === null ? null : new Date(end),
      projectPath: directory,
    }),
  );
  const storage = createLocalHistoryStorage(home);
  return await Effect.runPromise(
    matchRtkSavingsWindows(windows).pipe(Effect.provideService(LocalHistoryStorage, storage)),
  );
};

const temporary = mkdtempSync(path.join(tmpdir(), 'rtk-golden-'));
const histories = [];
try {
  while (histories.length < Number(count)) {
    const history = FIXED[histories.length] ?? historyOf();
    const { totals, warnings } = await match(path.join(temporary, String(histories.length)), history);
    histories.push({
      ...history,
      savings: [...totals]
        .sort(([left], [right]) => left - right)
        .map(([place, { commands, input, output, saved }]) => [
          place,
          { rtkCommandCount: commands, rtkInputTokens: input, rtkOutputTokens: output, rtkSavedTokens: saved },
        ]),
      warnings: warnings.map(({ operation }) => operation),
    });
  }
} finally {
  rmSync(temporary, { recursive: true });
}
await Bun.write(file, `[\n${histories.map((history) => JSON.stringify(history)).join(',\n')}\n]\n`);
const matched = histories.reduce((sum, { savings }) => sum + savings.length, 0);
process.stdout.write(`seed ${seed}: ${histories.length} histories, ${matched} Sessions with savings\n`);
