/** The questions about `session.*`. */
import { TITLES } from '../golden/sessions.js';
import { asking, everyPage, refused, separately } from './questions.js';

const page = asking('session.page');
const children = asking('session.campaignChildren');
const neighbors = asking('session.neighbors');
const lookup = asking('session.lookup');

const SORT_FIELDS = [
  'date',
  'session',
  'harness',
  'machine',
  'provider',
  'project',
  'model',
  'tokIn',
  'tokOut',
  'cache',
  'tokCw',
  'fresh',
  'total',
  'rtkSaved',
  'cost',
  'actual',
  'quota',
  'duration',
  'calls',
  'turns',
  'tools',
  'lines',
  'subagent',
  'partial',
  'ambiguous',
];
export const SEARCHES = [
  ...TITLES.filter((title) => title.trim() !== ''),
  ' Refactor  THE ',
  'e\u0301',
  'É',
  'σ',
  'Σ',
  'ς',
  'İ',
  'i\u0307',
  'ı',
  'I',
  '👩',
  '"',
  "'",
  '%',
  '_',
  '\\',
  'ß',
  'SS',
  'ǅ',
  'ǆ',
  '\t',
  '\u0007',
  'again',
  'machine b',
  'moonshot · via',
  'project-0',
  'zzz-nothing',
  'a'.repeat(512),
  'İ'.repeat(256),
  'İ'.repeat(512),
  `${' '.repeat(500)}refactor`,
];
export const ALWAYS = { from: null, to: null };
export const RANGES = [
  { from: '2026-06-10T00:00:00.000Z', to: '2026-06-20T00:00:00.000Z' },
  { from: '2026-06-10T00:00:00.000Z', to: null },
  { from: null, to: '2026-06-10T00:00:00.000Z' },
  { from: '2026-06-15T04:00:00.000Z', to: '2026-06-15T04:00:00.000Z' },
  { from: '2026-07-01T00:00:00.000Z', to: '2026-07-31T23:59:59.999Z' },
  { from: '2030-01-01T00:00:00.000Z', to: null },
  { from: '0001-01-01T00:00:00.000Z', to: '9999-12-31T23:59:59.999Z' },
  { from: '+010000-01-01T00:00:00.000Z', to: null },
  { from: '-000001-01-01T00:00:00.000Z', to: null },
];
export const CELLS = [
  { hour: 0, weekday: 0 },
  { hour: 23, weekday: 6 },
  { hour: 20, weekday: 2 },
  { hour: 9, weekday: 4 },
  // On a Sunday a change of the clocks gives one of these twice, and takes the other away.
  { hour: 1, weekday: 6 },
  { hour: 2, weekday: 6 },
];
const CURSORS = [
  'nope',
  'sq1.0000000000000000.0',
  'sq1.zz.1',
  'sq1.0000000000000000.',
  'SQ1.0000000000000000.1',
  'sq2.0000000000000000.1',
  ' sq1.0000000000000000.1',
  `sq1.${'f'.repeat(16)}.${'z'.repeat(4000)}`,
  'sq1.0000000000000000.-1',
  'sq1.0000000000000000.1.5',
];
const NO_ROW = 'session-row-v1:0000000000000000';

export const filters = (change = {}) => ({ fields: {}, harness: [], machine: [], query: '', ...change });

/** Filters that each leave something out, with what a store holds. */
export const filtersOf = ({ campaigns, harnesses, machines, models, projects, providers }) => {
  const usable = (values) => values.filter((value) => value.trim() === value && value !== '').slice(0, 6);
  return [
    ...usable(harnesses).map((value) => ({ harness: [value] })),
    ...usable(machines).map((value) => ({ machine: [value] })),
    ...usable(campaigns).map((campaign) => ({ fields: { campaign } })),
    ...usable(models).map((model) => ({ fields: { model } })),
    ...usable(projects).map((project) => ({ fields: { project } })),
    ...usable(providers).map((provider) => ({ fields: { provider } })),
    ...[['human'], ['subagent'], ['classifier'], ['human', 'classifier']].map((origin) => ({ origin })),
    ...CELLS.map((localTimeCell) => ({ localTimeCell })),
    { query: 'zzz-nothing' },
  ];
};
const queryOf = (revision) => (change) => ({
  cursor: null,
  filters: filters(),
  pageSize: 25,
  range: ALWAYS,
  revision,
  sort: [{ desc: true, id: 'date' }],
  ...change,
});
const query = queryOf('revision-current');

const sorted = () => [
  ...SORT_FIELDS.flatMap((id) =>
    [false, true].map((desc) =>
      page(`by ${id}, ${desc ? 'last' : 'first'}`, query({ pageSize: 60, sort: [{ desc, id }] })),
    ),
  ),
  page('by every field', query({ sort: SORT_FIELDS.map((id, place) => ({ desc: place % 2 === 0, id })) })),
];

const filtered = (store) => {
  const lists = { harness: store.harnesses, machine: store.machines };
  const fields = { campaign: store.campaigns, model: store.models, project: store.projects, provider: store.providers };
  return [
    ...Object.entries(lists).flatMap(([name, values]) =>
      [
        ...values.map((value) => [value]),
        [],
        ['unknown'],
        // In any order, twice and with spaces around them.
        [...values.slice(0, 2).map((value) => ` ${value} `), ...values.slice(0, 1), 'unknown'],
      ].map((chosen) => page(`${name} ${chosen}`, query({ filters: filters({ [name]: chosen }) }))),
    ),
    ...Object.entries(fields).flatMap(([name, values]) => {
      const usable = values.filter((value) => value.trim() === value && value !== '');
      return [...usable, 'unknown', [...usable.slice(0, 2), ...usable.slice(0, 1), ' unknown ']].map((chosen) =>
        page(`${name} ${chosen}`, query({ filters: filters({ fields: { [name]: chosen } }) })),
      );
    }),
    ...[['human'], ['subagent'], ['classifier'], ['human', 'classifier'], [' subagent ', 'subagent'], []].map(
      (origin) => page(`origin ${origin}`, query({ filters: filters({ origin }) })),
    ),
    ...CELLS.map((localTimeCell) =>
      page(
        `at ${localTimeCell.hour} h of day ${localTimeCell.weekday}`,
        query({ filters: filters({ localTimeCell }), pageSize: 200 }),
      ),
    ),
    ...RANGES.map((range) => page(`from ${range.from} to ${range.to}`, query({ range }))),
    ...SEARCHES.map((text) =>
      page(
        `the search ${JSON.stringify(text).slice(0, 40)}`,
        query({ filters: filters({ query: text }), sort: [{ desc: false, id: 'session' }] }),
      ),
    ),
  ];
};

/** Lists that are read to their end, and cursors that belong to no page. */
const paged = () => {
  const every = (label, change) => everyPage(page, label, (cursor) => query({ ...change, cursor }));
  const foreign = function* foreign() {
    const { data } = yield page('the page that gives the cursor', query({ pageSize: 5 }));
    const cursor = data?.nextCursor;
    if (typeof cursor !== 'string') {
      return;
    }
    yield page('the cursor of another size', query({ cursor, pageSize: 6 }));
    yield page('the cursor of another order', query({ cursor, pageSize: 5, sort: [{ desc: false, id: 'cost' }] }));
    yield children('the cursor of a page', { campaignKey: 'none', query: query({ cursor, pageSize: 5 }) });
    const [name, scope] = cursor.split('.');
    for (const offset of ['0', 'zzzz', 'z'.repeat(40), 'Z', '']) {
      yield page(`the cursor at ${offset.slice(0, 8)}`, query({ cursor: `${name}.${scope}.${offset}`, pageSize: 5 }));
    }
  };
  return [
    every('all by date', { pageSize: 37 }),
    every('all by title and cost', {
      pageSize: 41,
      sort: [
        { desc: false, id: 'session' },
        { desc: true, id: 'cost' },
      ],
    }),
    every('all by values that tie', {
      pageSize: 29,
      sort: [
        { desc: true, id: 'subagent' },
        { desc: false, id: 'partial' },
        { desc: true, id: 'tokIn' },
      ],
    }),
    every('all of a search', { filters: filters({ query: 'e' }), pageSize: 9, sort: [{ desc: true, id: 'quota' }] }),
    every('all of some origins', { filters: filters({ origin: ['subagent', 'classifier'] }), pageSize: 5 }),
    foreign(),
    ...separately([
      ...[1, 2, 100, 200].map((pageSize) => page(`${pageSize} at a time`, query({ pageSize }))),
      ...CURSORS.map((cursor) => page(`the cursor ${cursor.slice(0, 32)}`, query({ cursor }))),
    ]),
  ];
};

const ofCampaigns = (campaigns) => [
  ...campaigns.map((campaignKey) =>
    everyPage(children, `all of ${campaignKey}`, (cursor) => ({ campaignKey, query: query({ cursor, pageSize: 2 }) })),
  ),
  ...separately(
    [...campaigns, 'machine-a:codex:no-such-root', (campaigns[0] ?? 'none').toUpperCase()].map((campaignKey) =>
      children(`the reviews of ${campaignKey}`, {
        campaignKey,
        query: query({ filters: filters({ origin: ['classifier'] }), sort: [{ desc: false, id: 'tokOut' }] }),
      }),
    ),
  ),
];

const ofRows = ({ rows, sources }) => [
  ...[...rows, NO_ROW].flatMap((rowId) => [
    neighbors(`around ${rowId}`, { query: query(), rowId }),
    neighbors(`around ${rowId}, by title`, { query: query({ sort: [{ desc: false, id: 'session' }] }), rowId }),
    neighbors(`around ${rowId}, not listed`, { query: query({ filters: filters({ query: 'zzz-nothing' }) }), rowId }),
    lookup(rowId, { revision: 'revision-current', rowId }),
  ]),
  ...sources.flatMap(({ harness, harnessKey, machineId, rowId, sourceSessionId }) => {
    const source = { harness, machineId, sourceSessionId };
    const bySource = (label, row, change) =>
      lookup(label, { revision: 'revision-current', rowId: row, source: { ...source, ...change } });
    return [
      bySource('a source', NO_ROW, {}),
      bySource('a source and its row', rowId, {}),
      bySource('the key of a harness', NO_ROW, { harness: harnessKey }),
      bySource('a source after a space', NO_ROW, { sourceSessionId: ` ${sourceSessionId}` }),
      bySource('no source', NO_ROW, { sourceSessionId: 'no-such-session' }),
    ];
  }),
];

const ofRevisions = ({ campaigns, revisions, rows }) => {
  const campaignKey = campaigns[0] ?? 'none';
  const rowId = rows[0] ?? 'none';
  const known = revisions.filter(({ isCurrent }) => !isCurrent).map(({ revision }) => revision);
  return [...known, 'revision-unknown', '0', 'a.b_c-d', 'r'.repeat(160), 'r'.repeat(161), '.hidden', 'ré'].flatMap(
    (revision) => [
      page(`of ${revision}`, queryOf(revision)()),
      children(`of ${revision}`, { campaignKey, query: queryOf(revision)() }),
      neighbors(`of ${revision}`, { query: queryOf(revision)(), rowId }),
      lookup(`of ${revision}`, { revision, rowId }),
    ],
  );
};

/** Several filters and sorts at once. */
const mixed = (store, count, { below, chance, pick }) => {
  const chosen = (percent, name, values, choose) => (values.length > 0 && chance(percent) ? { [name]: choose() } : {});
  return Array.from({ length: count }, (_, number) => {
    const fields = Array.from({ length: 1 + below(4) }, () => pick(SORT_FIELDS));
    const { harnesses, machines, models, projects, providers } = store;
    const change = {
      filters: filters({
        ...chosen(33, 'harness', harnesses, () => [pick(harnesses), pick(harnesses)]),
        ...chosen(33, 'machine', machines, () => [pick(machines)]),
        ...chosen(25, 'origin', ['any'], () => [pick(['human', 'subagent', 'classifier'])]),
        ...chosen(20, 'localTimeCell', ['any'], () => ({ hour: below(24), weekday: below(7) })),
        ...chosen(33, 'query', SEARCHES, () => pick(SEARCHES)),
        fields: {
          ...chosen(20, 'project', projects, () => [pick(projects), pick(projects)]),
          ...chosen(20, 'model', models, () => pick(models)),
          ...chosen(16, 'provider', providers, () => pick(providers)),
        },
      }),
      pageSize: pick([3, 10, 25, 80]),
      range: chance(33) ? pick(RANGES) : ALWAYS,
      sort: [...new Set(fields)].map((id) => ({ desc: chance(50), id })),
    };
    const label = `mixed ${number}`;
    if (chance(16) && store.rows.length > 0) {
      return separately([neighbors(label, { query: query(change), rowId: pick(store.rows) })])[0];
    }
    const [operation, request] =
      chance(20) && store.campaigns.length > 0 ? [children, { campaignKey: pick(store.campaigns) }] : [page, undefined];
    return everyPage(operation, label, (cursor) => {
      const asked = query({ ...change, cursor });
      return request === undefined ? asked : { ...request, query: asked };
    });
  });
};

/** What the contract refuses in a query, beyond what `refused` breaks. */
const refusedQueries = () => {
  const texts = (length, text) => Array.from({ length }, (_, number) => `${text}${number}`);
  const fields = ['campaign', 'model', 'project', 'provider'].flatMap((name) =>
    [[], ' padded ', '', 'a'.repeat(513), ['valid', ' ']].map((value) => ({
      filters: filters({ fields: { [name]: value } }),
    })),
  );
  const cells = [{ hour: 24, weekday: 0 }, { hour: 0, weekday: 7 }, { hour: 1 }].map((localTimeCell) => ({
    filters: filters({ localTimeCell }),
  }));
  const ranges = [
    ['2026-06-20T00:00:00.000Z', '2026-06-10T00:00:00.000Z'],
    ['2026-06-20', null],
    ['2026-06-20T00:00:00Z', null],
    ['2026-02-30T00:00:00.000Z', null],
    ['2026-06-20T00:00:00.000+02:00', null],
    [null, 'yesterday'],
  ].map(([from, to]) => ({ range: { from, to } }));
  const date = { desc: true, id: 'date' };
  const sorts = [
    [date, { desc: false, id: 'date' }],
    [{ desc: true, id: 'unknown' }],
    [...SORT_FIELDS, 'date'].map((id) => ({ desc: false, id })),
  ].map((sort) => ({ sort }));
  return [
    ...[0, 201, 200.5, 1e21, -0, 2 ** 53].map((pageSize) => ({ pageSize })),
    { cursor: 'c'.repeat(4097) },
    { filters: filters({ query: 'a'.repeat(513) }) },
    { filters: filters({ harness: texts(101, 'h') }) },
    { filters: filters({ harness: ['a'.repeat(513)] }) },
    { filters: filters({ harness: ['Codex', '  '] }) },
    { filters: filters({ origin: ['human', 'robot'] }) },
    { filters: filters({ origin: texts(101, '').map(() => 'human') }) },
    ...fields,
    ...cells,
    ...ranges,
    ...sorts,
    { cursor: 7, extra: 1, pageSize: 0, range: undefined, revision: '', sort: [] },
    {
      filters: { extra: true, fields: { campaign: '', unknown: 1 }, harness: 'Codex', localTimeCell: { hour: 99 } },
      range: { from: 'x', more: 1, to: 3 },
    },
  ].map((change) => page(`a query with ${JSON.stringify(change).slice(0, 60)}`, query(change)));
};

const refusals = ({ campaigns, rows }) => {
  const full = query({
    filters: filters({
      fields: { campaign: 'k', model: ['gpt-5.4'], project: 'zeta', provider: 'cursor' },
      harness: ['Codex'],
      localTimeCell: { hour: 3, weekday: 2 },
      machine: ['machine-a'],
      origin: ['human'],
    }),
    range: { from: '2026-06-01T00:00:00.000Z', to: null },
  });
  const campaignKey = campaigns[0] ?? 'machine-a:codex:root';
  const rowId = rows[0] ?? 'row';
  const source = { harness: 'Codex', machineId: 'machine-a', sourceSessionId: 'codex-root-0' };
  const revision = 'revision-current';
  const plain = JSON.stringify(query());
  return [
    ...refused(page, full),
    ...refused(lookup, { revision, rowId, source }),
    ...refused(children, { campaignKey, query: query() }, 2),
    ...refused(neighbors, { query: query(), rowId }, 2),
    ...refusedQueries(),
    children('a padded campaign', { campaignKey: ' key ', query: query() }),
    children('a campaign of 513', { campaignKey: 'k'.repeat(513), query: query() }),
    children('a campaign and a query', { campaignKey: '', query: { cursor: 1 } }),
    neighbors('a padded row', { query: query(), rowId: ' row ' }),
    neighbors('a row of 4097', { query: query(), rowId: 'r'.repeat(4097) }),
    neighbors('a row and a query', { extra: null, query: query({ pageSize: 0 }), rowId: 1 }),
    lookup('a padded revision', { revision: ' r ', rowId }),
    lookup('a source of 4097', { revision, rowId, source: { ...source, sourceSessionId: 's'.repeat(4097) } }),
    lookup('all of it', { more: 1, revision: '', rowId: 3, source: { extra: 2, harness: 1 } }),
    // The last of two members with one name counts, and a whole number may be written in other ways.
    ...['"pageSize":0,"pageSize":25', '"pageSize":25,"pageSize":0', '"pageSize":2.5e1', '"pageSize":25.0'].map(
      (written) => page(`the size written as ${written}`, plain.replace('"pageSize":25', written)),
    ),
    page('half of a surrogate pair', plain.replace('"query":""', '"query":"\\ud800"')),
  ];
};

export const sessionConversations = ({ store, count, random }) => {
  if (store.kind === 'support') {
    return [];
  }
  /** What repeats itself from store to store is asked in part. */
  const some = (questions) => questions.filter(() => random.chance(10));
  const answered = [...sorted(), ...filtered(store), ...ofRows(store), ...ofRevisions(store)];
  if (store.kind === 'refused') {
    return separately(some([...answered, ...refusals(store)]));
  }
  return [
    ...separately([...answered, ...(store.number === 0 ? refusals(store) : some(refusals(store)))]),
    ...paged(),
    ...ofCampaigns(store.campaigns),
    ...mixed(store, 4 * count, random),
  ];
};
