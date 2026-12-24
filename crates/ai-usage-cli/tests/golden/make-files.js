/**
 * Writes what the TypeScript command line says of files that other machines exported, for the Rust one to say the same:
 * `bun crates/ai-usage-cli/tests/golden/make-files.js`.
 *
 * `files.json` holds the files, and for each line of arguments the exit code and the bytes of both outputs. `<home>` is
 * the directory of the files. Synthetic data only, in a directory made for the run and removed after it.
 */
import { mkdir, mkdtemp, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomFiles, snapshotOf } from './exported-files.js';
import { HALF, LAPTOP, NOW, REFERENCE, randomOf, run, session } from './report-stores.js';

const UNNAMED = { source: { sourceSessionId: null } };
const at = (sourcePath, changes = {}) => ({ source: { sourcePath }, ...changes });

const DESK = [
  session('one', 90, at('/synthetic/atlas')),
  session('two', 60, at('/synthetic/atlas', { harnessKey: 'claude', name: 'Read the grammar' })),
  session('three', 30, { project: 'Étude' }),
  session('four', 20, { project: 'a project with quite a long name', tokens: { cr: 9_000_000, cw: 0, in: 1, out: 1 } }),
  session('five', 10, at('/synthetic/from its path/', { project: '' })),
  session('six', 9, at('/', { project: '' })),
  session('seven', 8, { project: '' }),
  session('eight', 7, { project: '(unknown)' }),
  session('nine', 6, at(`/synthetic/${'long/'.repeat(12)}`, { project: '🦀'.repeat(11) })),
  session('ten', 5, at(`/cut/${HALF}`, { project: `cut ${HALF}` })),
];
const text = (snapshot) => ({ text: JSON.stringify(snapshot) });
const desk = (members) => text(snapshotOf(DESK.slice(0, 3), members));
const VCS = { branches: [], headCommit: null, partial: false, pullRequests: [], repository: null };
const SEGMENT = { costApprox: 0, costKnown: true, model: 'gpt-5.4', tokCr: 0, tokCw: 0, tokIn: 0, tokOut: 0 };
const WITH_MODELS = session('one', 5, { modelSegments: [SEGMENT], tokens: { cr: 0, cw: 0, in: 0, out: 0 } });
const WITH_BRANCHES = session('one', 5, { source: { vcs: VCS } });

const FILES = {
  'desk.json': text(snapshotOf(DESK)),
  'laptop.json': {
    text: `\u{feff}${JSON.stringify(snapshotOf(DESK.slice(2, 6), { machine: LAPTOP, schemaVersion: 2 }), null, 2)}\n`,
  },
  'older.json': text(
    snapshotOf(
      [
        session('one', 90, at('/synthetic/elsewhere')),
        DESK[1],
        session('eleven', 95, { project: 'only in the older one' }),
      ],
      { hoursAgo: 2, warnings: [{ harness: 'Codex', message: 'It said so.' }, { message: `Cut ${HALF}` }] },
    ),
  ),
  'as new.json': text(snapshotOf([session('one', 90, at('/synthetic/elsewhere'))])),
  // Told apart by what they say of themselves.
  'without ids.json': text(
    snapshotOf([
      session(null, 50, UNNAMED),
      session(null, 50, { ...UNNAMED, extra: { rawProject: 'another' } }),
      session(null, 50, { ...UNNAMED, models: ['gpt-5.4', 'gpt-5.4-mini'] }),
      session(null, 50, { ...UNNAMED, date: null, endDate: null }),
      session(null, 50, { ...UNNAMED, endDate: new Date(NOW) }),
      session('', 50, UNNAMED),
    ]),
  ),
  'no Sessions.json': text(snapshotOf([])),
  'first version.json': desk({ schemaVersion: 1 }),
  'first version with models.json': text(snapshotOf([WITH_MODELS], { schemaVersion: 1 })),
  'second version with models.json': text(snapshotOf([WITH_MODELS], { schemaVersion: 2 })),
  'second version with branches.json': text(snapshotOf([WITH_BRANCHES], { schemaVersion: 2 })),
  'branches.json': text(snapshotOf([WITH_BRANCHES])),
  'a version to come.json': desk({ schemaVersion: 4 }),
  'a member nobody knows.json': desk({ unheardOf: 1 }),
  'no name.json': desk({ snapshotId: '' }),
  'a moment that is none.json': desk({ generatedAt: '2026-07-15T12:00:00Z' }),
  'a machine without a name.json': desk({ machine: { id: '', label: 'Desk' } }),
  'another machine.json': {
    text: JSON.stringify(snapshotOf(DESK)).replace('"machineLabel":"Desk"', '"machineLabel":"X"'),
  },
  'another system.json': desk({ source: { appVersion: null, platform: 'plan9' } }),
  'a row without a source.json': desk({ rows: [{ ...DESK[0], source: undefined }] }),
  'a row that is wrong.json': text(snapshotOf([{ ...DESK[0], tokenTotal: 1 }])),
  'no list.json': desk({ rows: {} }),
  'a warning without words.json': desk({ warnings: [{ harness: 'codex' }] }),
  'a provider that is none.json': desk({ datasets: { providerStatus: null } }),
  'a number too large.json': { text: JSON.stringify(snapshotOf([], { facets: { far: 0 } })).replace('0}}', '1e999}}') },
  'more after it.json': { text: `${JSON.stringify(snapshotOf([]))}]` },
  'twice the rows.json': { text: JSON.stringify(snapshotOf(DESK)).replace('{', '{"rows":1,') },
  'nothing.json': { text: '' },
  'no text.json': { bytes: [0x7b, 0xff, 0x7d] },
  'a link.json': { link: 'desk.json' },
  'a directory.json': 'directory',
  ...Object.fromEntries(
    [3, 5, 8].flatMap((seed) =>
      randomFiles(randomOf(seed)).map((content, index) => [`random ${seed}.${index}.json`, { text: content }]),
    ),
  ),
};

const list = (...files) => ['projects', 'list', '--paths', ...files.map((file) => `<home>/${file}`)];
const LINES = [
  ...Object.keys(FILES).map((file) => list(file)),
  list('desk.json', 'laptop.json'),
  list('laptop.json', 'desk.json'),
  list('desk.json', 'older.json'),
  list('older.json', 'desk.json'),
  list('desk.json', 'as new.json', 'desk.json'),
  list('missing.json', 'nothing.json'),
  list('desk.json', 'nothing.json', 'missing.json'),
  ['projects', 'list', '<home>/desk.json', '--paths'],
  ['projects'],
  ['projects', ''],
  ['projects', 'lost '],
  ['projects', '--paths'],
  ['projects', 'list'],
  ['projects', 'list', '--paths'],
  ['projects', 'list', '<home>/desk.json'],
  ['projects', 'list', '--paths', '-x'],
  ['projects', 'list', '--paths', ''],
  ['projects', 'list', '--paths', '--wide', '<home>/desk.json'],
  ['projects', 'list', '--paths=<home>/desk.json'],
  ['projects', 'list', '--local'],
];

const make = (file, content) => {
  if (content === 'directory') {
    return mkdir(file);
  }
  if (content.link !== undefined) {
    return symlink(content.link, file);
  }
  return Bun.write(file, content.text ?? new Uint8Array(content.bytes));
};

const home = await mkdtemp(path.join(tmpdir(), 'cli-golden-'));
try {
  for (const [name, content] of Object.entries(FILES)) {
    await make(path.join(home, name), content);
  }
  const answers = [];
  for (const line of LINES) {
    const options = line.map((word) => word.replace('<home>', home));
    answers.push({ arguments: line, ...(await run(REFERENCE, home, options, 'UTC')) });
  }
  await Bun.write(path.join(import.meta.dir, 'files.json'), `${JSON.stringify({ now: NOW, files: FILES, answers })}\n`);
} finally {
  await rm(home, { force: true, recursive: true });
}
