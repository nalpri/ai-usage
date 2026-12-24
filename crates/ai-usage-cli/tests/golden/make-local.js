/**
 * Writes `local.json`: what the reference says of the Sessions of this machine, alone and beside files of other machines,
 * and the files that it exports them to. An engine that runs answers it, which reads no history. Synthetic data only.
 *
 * Run it with `bun crates/ai-usage-cli/tests/golden/make-local.js` at the commit that the port follows.
 */
import { Database } from 'bun:sqlite';
import { mkdir, mkdtemp, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { snapshotOf } from './exported-files.js';
import {
  contentOf,
  DATABASE,
  groupsOf,
  HALF,
  LAPTOP,
  MEASURED,
  NOW,
  publish,
  REFERENCE,
  session,
  supportOf,
  WRONG_TOTAL,
  withoutSource,
} from './report-stores.js';
import { outcomeOf, runForFile, startEngine } from './stand-in-engine.js';

const ZONE = 'Europe/Paris';
const at = (sourcePath, options) => ({ ...options, source: { ...options?.source, sourcePath } });
// None is so new that the table says it: the program under test has the clock of its machine.
const WHOLE_SOURCE = {
  artifactPath: '/synthetic/é.jsonl',
  delegatedSessions: [{ harness: 'codex', sourceSessionId: 'delegated' }],
  launchMode: 'exec',
  parentSourceSessionId: null,
  rootSourceSessionId: null,
  vcs: { branches: [], headCommit: null, partial: true, pullRequests: [], repository: null },
};
const LOCAL = [
  session('atlas', 8, at('/synthetic/atlas')),
  // Everything that a source can say, in a row that an older version published.
  session('whole', 9, at('/synthetic/atlas', { partial: true, source: WHOLE_SOURCE })),
  session('worktree', 15, at('/synthetic/atlas/.claude/worktrees/one/inner', { project: 'one' })),
  session('of the root', 20, at('/.claude/worktrees/of the root', { project: 'nameless' })),
  session('claude', 25, at('/synthetic/tool', { harnessKey: 'claude', project: 'tool', extra: { rawProject: 'raw' } })),
  session('cursor', 35, at('/synthetic/étude', { harnessKey: 'cursor', project: 'étude' })),
  session('cut', 45, at(`/cut/${HALF}`, { name: `Cut ${HALF} here`, project: `cut ${HALF}` })),
  session('nowhere', 60 * 24 * 40, { project: 'atlas' }),
];
const OTHERS = [
  session('laptop', 10, at('/synthetic/atlas/.claude/worktrees/one', { machine: LAPTOP })),
  session('imported', 30, at('/synthetic/imported', { project: 'imported' })),
  // Of this machine, but it came back from another one.
  session('returned', 5, at('/synthetic/atlas')),
];
const WARNINGS = [
  { harness: 'Codex', message: 'Codex said "no", é 🦀.', path: '/synthetic', sql: 'SELECT 1' },
  { harness: 'Cursor', message: 'Cursor was not read.' },
  { message: `Of nobody ${HALF}.` },
  ...['broad-selector', 'legacy-alias', 'partial-group', 'unmatched-group', undefined].map((reason) => ({
    groupId: 'tools',
    groupName: 'Tools',
    message: `Tools (${reason}) matched /synthetic/tool.`,
    operation: 'projectGrouping',
    ...(reason === undefined ? {} : { reason }),
    selectors: [{ sourcePath: '/synthetic/tool' }],
  })),
];
const PROVIDER = { generatedAt: NOW, key: 'codex', label: 'Codex', source: 'live-api', state: 'ok', windows: [] };
const providerStatus = (state) => ({ generatedAt: NOW, providers: [{ ...PROVIDER, state }], schemaVersion: 1 });
const BOTH = [...LOCAL, ...OTHERS];

const storeOf = ({ aliases = [{ match: ['*/tool'], name: 'Renamed' }], rows = BOTH, ...support } = {}) => ({
  aliases,
  authorities: rows.map((row) => (OTHERS.includes(row) ? 'portable-opaque' : 'local-observed')),
  rows,
  support: supportOf({
    projectGroupConfigs: [
      { id: 'tools', name: 'Tools', sources: [{ project: 'tool' }, { project: 'nowhere' }] },
      { id: 'atlas', name: 'Everything atlas', sources: [{ project: 'atlas' }] },
    ],
    projectGroups: groupsOf({ 'group:a': ['source:0'] }),
    warnings: WARNINGS,
    ...support,
  }),
});
/** Older versions added signs to the label. */
const OLD_LABEL = `UPDATE served_report_rows
  SET source_row_json = json_set(source_row_json, '$.sessionLabel', json_extract(source_row_json, '$.name') || ' ~')
  WHERE json_extract(source_row_json, '$.partial') = 1; ${MEASURED}`;
/** Stands for the directory of a machine, where `linked` is a worktree of `repository`. */
const HOME = '<home>';
const LINKED = [
  session('linked', 10, at(`${HOME}/linked`, { project: 'linked' })),
  session('repository', 20, at(`${HOME}/repository`, { project: 'repository' })),
];
const STORES = {
  published: {
    ...storeOf({
      datasets: { kept: { b: [1.5, HALF] }, providerStatus: providerStatus('ok') },
      facets: { cursor: { commitAttribution: 1, kept: `é ${HALF}` }, last: null },
    }),
    damage: OLD_LABEL,
  },
  'no Sessions': storeOf({ rows: [] }),
  'Sessions of others': storeOf({ rows: OTHERS, warnings: [] }),
  'a provider that is none': storeOf({ datasets: { kept: 1, providerStatus: providerStatus('unheard of') } }),
  'a linked worktree': storeOf({ rows: LINKED, warnings: [] }),
  'a row without a source': { ...storeOf(), damage: withoutSource('ordinal = 0') },
  'a row that is wrong': { ...storeOf(), damage: WRONG_TOTAL },
  // The Sessions that are added are none, so the message tells whether they were counted or read first.
  'as many Sessions as a file has': { ...storeOf(), sessions: 50_000 },
  'more Sessions than a file has': { ...storeOf(), sessions: 50_001 },
};

/** A statement that adds rows which are no Sessions, until there are so many of this machine. */
const growing = (file, sessions) => {
  const database = new Database(file, { readonly: true });
  try {
    const changed = { ordinal: 'number', row_id: "'added ' || number", source_row_json: "'{}'" };
    const columns = database.query("SELECT name FROM pragma_table_info('served_report_rows') ORDER BY cid").all();
    const values = columns.map(({ name }) => changed[name] ?? `"${name}"`);
    return `WITH RECURSIVE numbers(number) AS (SELECT 100 UNION ALL SELECT number + 1 FROM numbers LIMIT ${sessions - LOCAL.length})
      INSERT INTO served_report_rows SELECT ${values.join(', ')} FROM numbers, served_report_rows WHERE ordinal = 0; ${MEASURED};
      UPDATE served_report_revisions SET row_count = (SELECT COUNT(*) FROM served_report_rows)`;
  } finally {
    database.close();
  }
};

const FILES = {
  'laptop.json': snapshotOf([session('elsewhere', 12), session('atlas', 6)], { machine: LAPTOP }),
  // The same machine, before and after what the store has of it.
  'older.json': snapshotOf([session('atlas', 500), session('gone', 600)], { hoursAgo: 9, warnings: WARNINGS }),
  'newer.json': snapshotOf([session('atlas', 7, { name: 'To come' })], { hoursAgo: -9 }),
  'nothing.json': '',
  // From before the last look of this machine at its histories.
  'past.json': snapshotOf([...LINKED, session('gone', 700, at(`${HOME}/linked`, { project: 'linked' }))], {
    hoursAgo: 9,
  }),
};

/** Sources that were not read, or not all of them. */
const FAILED = { lastOutcome: 'failed', reason: { code: 'run-failed', message: 'It could not be read, é 🦀.' } };
const CHANGES = { 'codex.sessions': FAILED, 'claude.sessions': { policy: 'disabled' } };
const VIEWS = [
  [],
  ['--json'],
  ['--csv'],
  ['--payload-json'],
  ['--sort', 'cost', '--limit', '2'],
  ['--project', 'atlas', '--json'],
];
const HISTORIES = [['--harness', 'claude'], ['--harness', 'cursor', '--no-cursor'], ['--no-cursor']];
const SNAPSHOT = ['snapshot', '--out', 'out.json'];
const LIST = ['projects', 'list', '--local', '--paths'];

const cases = [
  ...VIEWS.map((view) => ({ line: ['merge', '--local', ...view] })),
  ...VIEWS.map((view) => ({ line: ['merge', 'laptop.json', '--local', 'older.json', ...view] })),
  { line: ['merge', '--local', 'newer.json', '--payload-json'] },
  { line: ['merge', '--local', 'older.json', '--harness', 'claude', '--json'] },
  { line: ['merge', '--local', 'nothing.json'] },
  { line: LIST },
  { line: [...LIST, 'laptop.json', 'older.json'] },
  { line: SNAPSHOT },
  ...HISTORIES.map((options) => ({ line: [...SNAPSHOT, ...options] })),
  ...[
    'new/directory/out.json',
    './/new/../out.json',
    'fresh/./out.json',
    'fresh/deep/.//./out.json',
    'missing/./../out.json',
    // The link is replaced, and what it leads to stays as it is.
    'link.json',
    'laptop.json/out.json',
    'laptop.json/new/directory/out.json',
    'laptop.json/./out.json',
    'dangling/./out.json',
    'dangling/out.json',
    'dangling/new/out.json',
    'dangling/new/deep/out.json',
    'locked/out.json',
    'locked/one/out.json',
    'locked/one/two/three/out.json',
    'locked/./one/./two/out.json',
    'directory',
    'other/',
    '.',
    '..',
    `${'long'.repeat(70)}.json`,
    `directory/${'long'.repeat(70)}/out.json`,
    // The messages name the temporary file as Node joins its path.
    `directory/../${'long'.repeat(70)}.json`,
    `../../${'long'.repeat(70)}.json`,
    `/../${'long'.repeat(70)}.json`,
  ].map((out) => ({ line: ['snapshot', '--out', out] })),
  ...[['merge', '--local', '--json'], LIST, SNAPSHOT].map((line) => ({ changes: CHANGES, line })),
  // Whatever names a directory of the machine is left out: it is another one each time.
  ...Object.keys(STORES)
    .filter((store) => !['published', 'a linked worktree'].includes(store))
    .flatMap((store) =>
      [['merge', '--local', '--payload-json'], ['merge', '--local', 'laptop.json'], LIST, SNAPSHOT].map((line) => ({
        line,
        store,
      })),
    ),
  ...[
    ['merge', '--local'],
    ['merge', '--local', 'past.json'],
    ['merge', 'past.json'],
    ['merge', '--local', 'past.json', '--project', 'repository'],
  ].map((line) => ({
    line,
    store: 'a linked worktree',
  })),
  ...[
    ['snapshot'],
    ['snapshot', '--out'],
    ['snapshot', '--out', '--no-cursor'],
    ['snapshot', '--out', ''],
    ['snapshot', '--out', 'out.json', '--harness'],
    ['snapshot', '--out', 'out.json', '--harness', 'vim'],
    ['snapshot', '--out', 'out.json', '--json'],
    ['snapshot', 'out.json'],
    ['snapshot', '--help'],
    ['projects', 'list', '--paths', '--local', '--json'],
  ].map((line) => ({ line })),
];

const directory = await mkdtemp(path.join(tmpdir(), 'cli-golden-'));
try {
  const homes = {};
  const stores = {};
  for (const [index, [store, content]] of Object.entries(STORES).entries()) {
    const home = path.join(directory, String(index));
    homes[store] = home;
    await mkdir(home, { mode: 0o700 });
    for (const [name, file] of Object.entries(FILES)) {
      await Bun.write(path.join(home, name), file === '' ? '' : JSON.stringify(file).replaceAll(HOME, home));
    }
    await mkdir(path.join(home, 'directory'));
    await mkdir(path.join(home, 'locked'), { mode: 0o500 });
    const own = path.join(home, 'repository/.git/worktrees/linked');
    await Bun.write(path.join(own, 'commondir'), '../..\n');
    await Bun.write(path.join(home, 'linked/.git'), `gitdir: ${own}\n`);
    await symlink('nowhere', path.join(home, 'dangling'));
    await symlink('laptop.json', path.join(home, 'link.json'));
    await publish(path.join(home, DATABASE), content);
    stores[store] = contentOf(path.join(home, DATABASE));
    if (content.rows === LINKED) {
      const database = new Database(path.join(home, DATABASE));
      database.run(`UPDATE served_report_rows SET source_row_json = replace(source_row_json, '${HOME}', '${home}');
        ${MEASURED}`);
      database.close();
    }
    if (content.sessions !== undefined) {
      const statement = growing(path.join(home, DATABASE), content.sessions);
      stores[store].statements.push(statement);
      const database = new Database(path.join(home, DATABASE));
      database.run(statement);
      database.close();
    }
  }
  const answers = [];
  for (const { changes, line, store = 'published' } of cases) {
    // Without a command, nothing was asked of the engine.
    let command = null;
    const dispose = await startEngine(homes[store], changes, (asked) => {
      command = asked;
    });
    const answer = await runForFile(REFERENCE, homes[store], line, ZONE);
    await dispose();
    const outcome = command && outcomeOf(command, changes);
    answers.push({ arguments: line, ...answer, command, outcome, store, zone: ZONE });
  }
  const files = Object.fromEntries(
    Object.entries(FILES).map(([name, file]) => [name, file === '' ? '' : JSON.stringify(file)]),
  );
  await Bun.write(
    path.join(import.meta.dir, 'local.json'),
    `${JSON.stringify({ answers, files, now: NOW, stores })}\n`,
  );
} finally {
  await rm(directory, { force: true, recursive: true });
}
