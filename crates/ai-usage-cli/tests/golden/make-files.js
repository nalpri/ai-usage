/**
 * Writes what the TypeScript command line says of files that other machines exported, for the Rust one to say the same:
 * `bun crates/ai-usage-cli/tests/golden/make-files.js`.
 *
 * `files.json` holds the files, what the reference published in synthetic stores beside them, and for each line of
 * arguments the exit code and the bytes of both outputs. `<home>` is the directory of the files. Synthetic data only, in a
 * directory made for the run and removed after it.
 */
import { mkdir, mkdtemp, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomFiles, snapshotOf } from './exported-files.js';
import {
  contentOf,
  DATABASE,
  HALF,
  LAPTOP,
  MACHINE,
  NOW,
  publish,
  REFERENCE,
  randomOf,
  run,
  session,
  supportOf,
} from './report-stores.js';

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
const MINUTE = 60_000;
const status = (hoursAgo, providers) => ({
  generatedAt: new Date(Date.parse(NOW) - hoursAgo * 60 * MINUTE).toISOString(),
  providers,
  schemaVersion: 1,
});
const provider = (key, minutesAgo, members = {}) => ({
  generatedAt: new Date(Date.parse(NOW) - minutesAgo * MINUTE).toISOString(),
  key,
  label: key,
  source: 'live-api',
  state: 'ok',
  windows: [],
  ...members,
});
const desk = (members) => text(snapshotOf(DESK.slice(0, 3), members));
const VCS = { branches: [], headCommit: null, partial: false, pullRequests: [], repository: null };
const SEGMENT = { costApprox: 0, costKnown: true, model: 'gpt-5.4', tokCr: 0, tokCw: 0, tokIn: 0, tokOut: 0 };
const WITH_MODELS = session('one', 5, { modelSegments: [SEGMENT], tokens: { cr: 0, cw: 0, in: 0, out: 0 } });
const WITH_BRANCHES = session('one', 5, { source: { vcs: VCS } });
const TWO_MODELS = { ...UNNAMED, models: ['gpt-5.4', 'gpt-5.4-mini'] };
/** Lists in lists, so many of them. */
const nested = (levels) => `${'['.repeat(levels)}${']'.repeat(levels)}`;
/** With this JSON as a dataset, whose numbers and names JavaScript would write in its own way. */
const withDataset = (json) => ({
  text: JSON.stringify(snapshotOf(DESK.slice(0, 1), { datasets: { deep: 0 } })).replace('{"deep":0}', () => json),
});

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
  // Each is a campaign of its own, so nobody else has the counters of the second.
  'unmeasured without ids.json': text(
    snapshotOf([
      session(null, 10, { name: 'Measured' }),
      session(null, 20, {
        name: 'Unmeasured',
        source: { parentSourceSessionId: 'gone' },
        tokens: { cr: 0, cw: 0, in: 0, out: 0 },
        usageUnavailable: true,
      }),
    ]),
  ),
  // The same for ids that are empty.
  'unmeasured with empty ids.json': text(
    snapshotOf([
      session('', 10, { name: 'Measured' }),
      session('', 20, {
        name: 'Unmeasured',
        source: { parentSourceSessionId: 'gone' },
        tokens: { cr: 0, cw: 0, in: 0, out: 0 },
        usageUnavailable: true,
      }),
    ]),
  ),
  // The Sessions of a campaign, one of which was only read elsewhere, and what the machine said beside them.
  'a campaign.json': text(
    snapshotOf(
      [
        session('root', 90, at('/synthetic/atlas', { linesAdded: 120, linesDeleted: 30, titleSource: 'first-prompt' })),
        session('child', 60, {
          extra: { rtkCommandCount: 2, rtkInputTokens: 90, rtkOutputTokens: 30, rtkSavedTokens: 60 },
          source: { parentSourceSessionId: 'root', rootSourceSessionId: 'somebody' },
        }),
        session('grandchild', 30, { source: { parentSourceSessionId: 'child' }, project: 'tool' }),
        session('orphan', 20, { source: { parentSourceSessionId: 'gone', rootSourceSessionId: 'gone' } }),
        session('review', 10, { harnessKey: 'cursor', name: '=1+1, "quoted"', project: '' }),
        session('unmeasured', 5, {
          extra: { rtkSavedTokens: 0 },
          tokens: { cr: 0, cw: 0, in: 0, out: 0 },
          usageUnavailable: true,
        }),
        // Of a text that was cut, a pattern and the name of a directory lose the half.
        session('cut path', 4, at(`/elsewhere/${HALF}`, { project: 'whole' })),
        session('cut name', 3, at(`/nameless/${HALF}`, { project: '' })),
        // On this machine this would be the work of another repository.
        session('worktree', 2, at('/synthetic/zebra/.claude/worktrees/one', { project: 'one' })),
      ],
      {
        datasets: {
          cursorCommitAttribution: { a: 1 },
          providerStatus: status(1, [provider('codex', 2), provider('codex', 3, { machineId: MACHINE.id })]),
          zeta: { 2: 'two', 1: 'one', text: HALF },
          7: 'seven',
          // No JavaScript object keeps a member of this name.
          ['__proto__']: { a: 1 },
        },
        facets: { cursor: { kept: 1 } },
        warnings: [{ harness: 'cursor', message: 'No key.', path: '/synthetic' }],
      },
    ),
  ),
  'an older campaign.json': text(
    snapshotOf([session('root', 90), session('review', 10, { harnessKey: 'cursor' })], {
      datasets: {
        alpha: [1.5, null],
        providerStatus: status(0, [
          provider('codex', 1, { label: 'Newer' }),
          provider('codex', 3, { label: 'As new', machineId: MACHINE.id }),
          provider('claude', 9),
        ]),
        zeta: 'older',
      },
      hoursAgo: 1,
    }),
  ),
  'the same moment.json': text(snapshotOf([], { datasets: { 7: 'the last', zeta: { of: 'nobody' } } })),
  'datasets in other words.json': withDataset(
    `{"x":{"b":1.0,"2":-0,"a":{"\\u0031":1e3,"é\\/":"\\ud83e","0":"\\ud83e\\udd80"},"b":[ 1e21 , 12345678901234567890 ]},"3":null}`,
  ),
  'a deep dataset.json': withDataset(`{"deep":${nested(126)}}`),
  'a dataset too large.json': withDataset('{"far":[0,-1e999]}'),
  'datasets that are a list.json': withDataset('[]'),
  'facets that are a list.json': desk({ facets: [] }),
  'slashes at the end.json': text(
    snapshotOf([
      session('one', 9, at('/synthetic/from its path///', { project: '' })),
      session('two', 8, at('///', { project: '' })),
    ]),
  ),
  'two models.json': text(snapshotOf([session(null, 50, TWO_MODELS)])),
  'two models again.json': text(snapshotOf([session(null, 50, { ...TWO_MODELS, turns: 9 })])),
  'marked twice.json': { text: `\u{feff}\u{feff}${JSON.stringify(snapshotOf([]))}` },
  'Windows.json': desk({ source: { appVersion: '1.0.0', platform: 'windows' } }),
  'a host without a name.json': desk({ source: { appVersion: null, hostname: null, platform: 'linux' } }),
  'an empty version.json': desk({ source: { appVersion: '', platform: 'linux' } }),
  'a retired dataset.json': text(snapshotOf([], { datasets: { cursorCommitAttribution: { a: 1 } } })),
  'no Sessions.json': text(snapshotOf([], { datasets: { providerStatus: status(1, []) } })),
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
  'a provider in a state nobody knows.json': desk({
    datasets: { providerStatus: status(1, [provider('codex', 2), provider('claude', 2, { state: 'unheard of' })]) },
  }),
  'states of a moment that is none.json': desk({
    datasets: { providerStatus: { ...status(1, []), generatedAt: 'now' } },
  }),
  'states with a member nobody knows.json': desk({ datasets: { providerStatus: { ...status(1, []), unheardOf: 1 } } }),
  'states of a version to come.json': desk({ datasets: { providerStatus: { ...status(1, []), schemaVersion: 2 } } }),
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

const inHome = (files) => files.map((file) => `<home>/${file}`);
const list = (...files) => ['projects', 'list', '--paths', ...inHome(files)];
const merge = (files, ...options) => ['merge', ...inHome(files), ...options];

const VIEWS = [
  [],
  ['--color', '--wide', '--limit', '2'],
  ['--json'],
  ['--csv'],
  ['--payload-json', '--sort', 'cost', '--limit', '1'],
  // No history is read, so there is none to choose.
  ['--json', '--harness', 'claude', '--no-cursor'],
];
const ZONE = 'Europe/Paris';
const BOTH = ['a campaign.json', 'an older campaign.json'];
const FILTERS = [
  // The root of a Session that is left is not among them, and is its root all the same.
  ['--since', '1h', '--json'],
  ['--since', '1h', '--payload-json'],
  ['--since', '99999999999w'],
  ['--since', '99999999999w', '--json'],
  ['--project', 'TOOL', '--payload-json'],
  ['--project', 'nothing', '--json'],
  ['--min-tokens', '100000000', '--payload-json'],
  ['--no-color', '--color', '--limit', '1'],
];
const PAIRS = [
  ['desk.json', 'laptop.json', 'older.json'],
  ['older.json', 'desk.json'],
  ['without ids.json', 'desk.json'],
  BOTH,
  BOTH.toReversed(),
  ['no Sessions.json'],
  ['the same moment.json', 'a retired dataset.json', 'a campaign.json'],
  ['a campaign.json', 'the same moment.json'],
  ['a retired dataset.json'],
  ['unmeasured without ids.json'],
  ['unmeasured with empty ids.json'],
  ['two models.json', 'two models again.json'],
];
const DATASETS = ['datasets in other words.json', 'a deep dataset.json', 'a retired dataset.json'];
const REFUSED = [
  ['merge'],
  ['merge', '--json'],
  ['merge', '--stored', '<home>/desk.json'],
  ['merge', '--json=true'],
  ['merge', '--json', '--csv', '<home>/desk.json'],
  ['merge', '--limit', '<home>/desk.json'],
  ['merge', '--since', '--local'],
  ['merge', 'missing.json', '--unheard-of'],
  ['merge', '-x'],
  ['merge', ''],
  ['merge', '<home>/desk.json', '--since', '1h', '<home>/missing.json', '--payload-json'],
  ['merge', '<home>/desk.json', '--help'],
];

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
  ...PAIRS.flatMap((files) => VIEWS.map((view) => merge(files, ...view))),
  ...FILTERS.map((view) => merge(BOTH, ...view)),
  ...DATASETS.map((file) => merge([file], '--payload-json')),
  ...REFUSED,
];

/** Rewrites what a revision was published with that only its machine knows, and what the store says of its length. */
const rewritten = (from, to) =>
  `UPDATE served_report_local_context SET context_json = replace(context_json, '${from}', '${to}');
   UPDATE served_report_local_context SET context_bytes = length(CAST(context_json AS BLOB))`;

const SETTINGS = {
  aliases: [
    { match: ['*/ATLAS', 'étude'], name: 'Everything "atlas"' },
    { match: [`*${HALF}`], name: `Cut ${HALF}` },
    { match: ['/nowhere/*'], name: 'Nobody' },
  ],
  rows: [],
  support: supportOf({
    projectGroupConfigs: [
      { id: 'tools', name: 'Tools', sources: [{ project: 'TOOL' }, { project: 'nowhere' }, { project: 'nothing' }] },
      { id: 'laptop', name: `Laptop ${HALF}`, sources: [{ machineId: LAPTOP.id, project: 'atlas' }] },
      { id: 'long', name: 'a project', sources: [{ project: 'a project with quite a long name' }] },
      { id: 'cut', name: 'Halves', sources: [{ project: `cut ${HALF}` }] },
      { id: 'git', name: 'Git', sources: [{ gitRemote: 'somebody/atlas', project: 'unheard of' }] },
    ],
  }),
};
const damaged = (damage) => ({ ...SETTINGS, damage });

/** What is beside the files. Of a store that cannot be used, the reference uses nothing. */
const STORES = {
  settings: SETTINGS,
  'members nobody knows': damaged(rewritten('{"id":"tools",', '{"unheardOf":[1,"\\ud83e"],"id":"tools",')),
  unpublished: {},
  'no current revision': damaged('DELETE FROM served_report_current'),
  'an older version': damaged('PRAGMA user_version = 4'),
  'a newer version': damaged('PRAGMA user_version = 99'),
  'an older projection': damaged('UPDATE served_report_revisions SET projection_schema_version = 17'),
  'no context': damaged('DELETE FROM served_report_local_context'),
  'a length that is wrong': damaged('UPDATE served_report_local_context SET context_bytes = context_bytes + 1'),
  'a list in its place': damaged("UPDATE served_report_local_context SET context_json = '[]', context_bytes = 2"),
  'a member too many': damaged(rewritten('{"machine":', '{"unheardOf":1,"machine":')),
  'a member too few': damaged(rewritten('"projectAliases":', '"aliases":')),
  'a machine without an id': damaged(rewritten('{"id":"machine-1"', '{"id":""')),
  'another machine': damaged("UPDATE served_report_local_context SET machine_label = 'Portable'"),
  'aliases that are no list': damaged(
    "UPDATE served_report_local_context SET context_json = json_set(context_json, '$.projectAliases', 1);" +
      ' UPDATE served_report_local_context SET context_bytes = length(CAST(context_json AS BLOB))',
  ),
  'an alias without a name': damaged(rewritten('"name":"Nobody"', '"name":""')),
  'an empty pattern': damaged(rewritten('"/nowhere/*"', '""')),
  'a group without a name': damaged(rewritten('"name":"Tools"', '"name":""')),
  'a selector of nothing': damaged(rewritten('{"project":"nowhere"}', '{}')),
  'a group that is there twice': damaged(rewritten('"id":"long"', '"id":"tools"')),
  'groups with a source in common': damaged(
    rewritten('"project":"a project with quite a long name"', '"project":"Nowhere"'),
  ),
};
const linesBeside = (store) =>
  store === 'settings'
    ? [
        ...[['desk.json', 'laptop.json', 'older.json'], BOTH].flatMap((files) =>
          VIEWS.map((view) => merge(files, ...view)),
        ),
        merge(['desk.json', 'laptop.json'], '--project', 'EVERYTHING', '--json'),
        merge(['desk.json', 'missing.json'], '--json'),
        list('desk.json'),
      ]
    : [merge(['desk.json', 'a campaign.json'], '--payload-json')];

/** Too long to be written out: so many copies of one Session. */
const MANY = {
  copies: [50_000, 50_001],
  row: JSON.stringify(DESK[0]),
  snapshot: JSON.stringify(snapshotOf([DESK[0]])),
};

const make = (file, content) => {
  if (content === 'directory') {
    return mkdir(file);
  }
  if (content.link !== undefined) {
    return symlink(content.link, file);
  }
  return Bun.write(file, content.text ?? new Uint8Array(content.bytes));
};

const directory = await mkdtemp(path.join(tmpdir(), 'cli-golden-'));
try {
  const answers = [];
  const stores = {};
  for (const [index, [store, content]] of Object.entries({ missing: null, ...STORES }).entries()) {
    const home = path.join(directory, String(index));
    await mkdir(home, { mode: 0o700 });
    for (const [name, file] of Object.entries(FILES)) {
      await make(path.join(home, name), file);
    }
    const database = path.join(home, DATABASE);
    if (content !== null) {
      await publish(database, content);
    }
    stores[store] = content === null ? null : contentOf(database);
    for (const line of content === null ? LINES : linesBeside(store)) {
      const options = line.map((word) => word.replace('<home>', home));
      answers.push({ arguments: line, ...(await run(REFERENCE, home, options, ZONE)), store, zone: ZONE });
    }
  }
  const many = [];
  for (const copies of MANY.copies) {
    const rows = new Array(copies).fill(MANY.row).join(',');
    await Bun.write(
      path.join(directory, 'many.json'),
      MANY.snapshot.replace(MANY.row, () => rows),
    );
    const options = list('many.json').map((word) => word.replace('<home>', directory));
    many.push({
      arguments: list('many.json'),
      ...(await run(REFERENCE, directory, options, ZONE)),
      store: 'missing',
      zone: ZONE,
    });
  }
  const golden = { now: NOW, files: FILES, stores, answers, many: { ...MANY, answers: many } };
  await Bun.write(path.join(import.meta.dir, 'files.json'), `${JSON.stringify(golden)}\n`);
} finally {
  await rm(directory, { force: true, recursive: true });
}
