/**
 * Synthetic files that a machine exported its usage to. `make-files.js` and `compare-files.js` use them. Synthetic data
 * only.
 */
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { HALF, LAPTOP, MACHINE, NOW, randomRow, randomStore, supportOf } from './report-stores.js';

const HOUR = 3_600_000;
const NEWEST = 3;

/** A snapshot as `snapshot --out` writes it, with other members in the place of its own. */
export const snapshotOf = (rows, { hoursAgo = 0, machine = MACHINE, ...members } = {}) => ({
  schemaVersion: NEWEST,
  snapshotId: 'snapshot-1',
  generatedAt: new Date(Date.parse(NOW) - hoursAgo * HOUR).toISOString(),
  machine,
  source: { appVersion: null, platform: 'linux', hostname: 'desk' },
  rows: rows.map((row) => ({
    ...row,
    source: { ...row.source, machineId: machine.id, machineLabel: machine.label },
  })),
  ...members,
});

const WARNINGS = [
  { message: 'Something about nobody.' },
  { harness: 'Cursor', message: 'Cursor said "no", é 🦀.', path: '/synthetic', sql: 'SELECT 1' },
  { message: `A name that was cut: ${HALF}`, operation: 'projectGrouping', reason: 'broad-selector' },
  { message: 'With selectors.', selectors: [{ project: 'atlas' }] },
];
/** What the grouping of projects says, with what tells the projects of this machine apart. */
const GROUPING = ['broad-selector', 'legacy-alias', 'partial-group', 'unmatched-group', undefined].map((reason) => ({
  groupId: 'a',
  groupName: 'Group "A"',
  message: 'Group "A" matched /synthetic/atlas.',
  operation: 'projectGrouping',
  ...(reason === undefined ? {} : { reason }),
  selectors: [{ sourcePath: '/synthetic/atlas' }],
}));
const PROVIDER = {
  generatedAt: NOW,
  key: 'codex',
  label: 'Codex',
  source: 'live-api',
  state: 'ok',
  windows: [],
};
const DATASETS = [
  {},
  { cursorCommitAttribution: { a: 1 } },
  { other: { b: [1.5, HALF] } },
  { providerStatus: { generatedAt: NOW, providers: [PROVIDER], schemaVersion: 1 } },
  { providerStatus: { generatedAt: NOW, providers: [{ ...PROVIDER, state: 'unheard of' }], schemaVersion: 1 } },
];
const PATHS = ['', '/', '/synthetic/atlas', '/synthetic/atlas/', '/synthetic/ÉTUDE', 'relative', `/cut/${HALF}`, null];

/** Groups that have a source in common are refused, so each of these lists tells them apart by one thing. */
const GROUPS = [
  [
    { id: 'a', name: 'Group "A"', sources: [{ project: 'ATLAS' }, { project: 'nowhere' }] },
    { id: 'b', name: `Cut ${HALF}`, sources: [{ machineId: LAPTOP.id, project: 'Atlas Web' }] },
    { id: 'c', name: 'The étude', sources: [{ project: 'étude', sourcePath: '/synthetic/ÉTUDE' }] },
    { id: 'd', name: 'Nothing', sources: [{ gitRemote: 'somebody/atlas', project: '=project' }] },
  ],
  [
    { id: 'e', name: 'atlas', sources: [{ sourcePath: '/synthetic/atlas/' }] },
    { id: 'f', name: 'Halves', sources: [{ sourcePath: `/cut/${HALF}` }, { sourcePath: '/' }] },
  ],
  [{ id: 'g', name: 'All of the laptop', sources: [{ machineId: LAPTOP.id }] }],
];
const ALIASES = [
  { match: ['*atlas*'], name: 'Everything atlas' },
  { match: ['/SYNTHETIC/*', 'one, two'], name: 'Synthetic, "quoted"' },
  { match: [`*${HALF}`, '=project'], name: `Alias ${HALF}` },
  { match: [], name: 'Nobody' },
];

/** A store of a machine that gave its projects names and groups. It has no Sessions of its own. */
export const randomSettings = (random) => ({
  aliases: ALIASES.filter(() => random.chance(0.4)),
  rows: [],
  support: supportOf({
    projectGroupConfigs: random.pick(GROUPS).filter(() => random.chance(0.6)),
  }),
});

/** Makes a repository in the home, with a linked worktree beside it. Gives the paths that a Session may have run in. */
export const makeWorktrees = async (home) => {
  const [repository, linked] = ['repository', 'linked'].map((name) => path.join(home, name));
  const own = path.join(repository, '.git/worktrees/linked');
  await mkdir(own, { recursive: true });
  await mkdir(linked);
  await Bun.write(path.join(linked, '.git'), `gitdir: ${own}\n`);
  await Bun.write(path.join(own, 'commondir'), '../..\n');
  return [
    repository,
    linked,
    `${linked}/`,
    `${repository}/.claude/worktrees/one`,
    '/.claude/worktrees/of the root',
    '/synthetic/atlas/.claude/worktrees/two/inner',
    `/cut/${HALF}/.claude/worktrees/three`,
  ];
};

/** A store with Sessions that this machine read itself, among others, in these paths and in any other. */
export const randomLocalStore = (random, paths) => {
  const settings = randomSettings(random);
  const { rows, support } = randomStore(random);
  return {
    aliases: settings.aliases,
    authorities: rows.map(() => (random.chance(0.9) ? 'local-observed' : 'portable-opaque')),
    rows: rows.map((row) => {
      const { rawProject, ...unnamed } = row;
      return {
        ...(random.chance(0.8) ? { ...row, rawProject: random.pick(['raw', '', 'atlas', `cut ${HALF}`]) } : unnamed),
        source: { ...row.source, sourcePath: random.pick(random.chance(0.6) ? paths : PATHS) },
      };
    }),
    support: {
      ...support,
      projectGroupConfigs: settings.support.projectGroupConfigs,
      warnings: [...(support.warnings ?? []), ...WARNINGS, ...GROUPING].filter(() => random.chance(0.3)),
      ...(random.chance(0.4) ? { datasets: random.pick(DATASETS) } : {}),
    },
  };
};

/** What a member may be instead of itself. */
const ODD = [
  null,
  true,
  0,
  -1,
  1.5,
  1e300,
  '',
  'text',
  '2026-07-15T12:00:00Z',
  NOW,
  HALF,
  [],
  {},
  ['text'],
  { text: 1 },
  Number.MAX_SAFE_INTEGER + 1,
];

/** The same with one member changed, wherever it is, or taken away, or with one that nobody knows. */
const damaged = (random, original) => {
  const snapshot = structuredClone(original);
  let holder = (random.chance(0.5) ? random.pick(snapshot.rows) : undefined) ?? snapshot;
  for (;;) {
    const name = random.pick(Object.keys(holder));
    const member = holder[name];
    const isEntered = typeof member === 'object' && member !== null && Object.keys(member).length > 0;
    if (isEntered && random.chance(0.8)) {
      holder = member;
      continue;
    }
    const kind = random.below(8);
    if (kind === 0 && !Array.isArray(holder)) {
      delete holder[name];
    } else if (kind === 1 && !Array.isArray(holder)) {
      holder.unheardOf = random.pick(ODD);
    } else {
      holder[name] = random.pick(ODD);
    }
    return snapshot;
  }
};

const randomSnapshot = (random, rows) => {
  const kept = rows
    .filter(() => random.chance(0.7))
    .map((row) => (random.chance(0.1) ? { ...row, costActual: random.pick([null, 1, 2.5]) } : row));
  return snapshotOf(kept, {
    hoursAgo: random.below(3),
    machine: random.chance(0.7) ? MACHINE : LAPTOP,
    ...(random.chance(0.4) ? { warnings: WARNINGS.filter(() => random.chance(0.5)) } : {}),
    ...(random.chance(0.3) ? { datasets: random.pick(DATASETS) } : {}),
    ...(random.chance(0.2) ? { facets: random.pick([{}, { cursor: { commitAttribution: 1 }, other: HALF }]) } : {}),
    ...(random.chance(0.1) ? { schemaVersion: 1 + random.below(4) } : {}),
  });
};

const written = (random, snapshot) => {
  const text = random.chance(0.5) ? JSON.stringify(snapshot) : `${JSON.stringify(snapshot, null, 2)}\n`;
  if (!random.chance(0.04)) {
    return text;
  }
  const at = random.below(text.length);
  return random.pick([
    `\u{feff}${text}`,
    `${text} {}`,
    text.slice(0, at),
    `${text.slice(0, at)}${random.pick([',', '"', '}', ' ', '\\', '0', '1e999'])}${text.slice(at)}`,
    text.replace('"rows"', '"r\\u006fws"'),
    text.replace('{', '{"rows": [1], '),
    `${text.trimEnd().slice(0, -1)}, "facets": {"far": 1e999}}`,
  ]);
};

const randomRows = (random) => {
  const count = random.pick([0, 1, 3, 12, 40]);
  return Array.from({ length: count }, (_, index) => {
    const row = randomRow(random, index, count);
    const sourcePath = random.pick(PATHS);
    return random.chance(0.7) ? { ...row, source: { ...row.source, sourcePath } } : row;
  });
};

/** The texts of some files with Sessions in common, of these or of any. */
export const randomFiles = (random, rows = randomRows(random)) =>
  Array.from({ length: 1 + random.below(3) }, () => {
    const snapshot = randomSnapshot(random, rows);
    return written(random, random.chance(0.15) ? damaged(random, snapshot) : snapshot);
  });
